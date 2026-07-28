import { randomBytes } from "node:crypto";
import { isRfc3339UtcV1, type KnowledgeContextArtifactV1, type KnowledgeContextRefV1, type Rfc3339UtcV1 } from "@gelato/schemas";
import {
  type IssuedKnowledgeContextRefV1,
  type KnowledgeContextAuditEventV1,
  type KnowledgeContextEffectV1,
  type KnowledgeContextKeyringV1,
  type KnowledgeContextResolutionSnapshotV1,
  type KnowledgeContextRuntimeContextV1,
  type KnowledgeContextStoreResolveResultV1,
  type KnowledgeContextTransitionV1,
  type PersistedKnowledgeContextArtifactV1,
  type PersistedKnowledgeContextRefRecordV1,
  computeKnowledgeContextRefLookupHashV1,
  createKnowledgeContextArtifactDraftV1,
  generateKnowledgeContextAuditEventIdV1,
  generateKnowledgeContextRefV1,
  redactKnowledgeContextAuditEventV1,
  transitionKnowledgeContextIssueV1,
  transitionKnowledgeContextArtifactRevocationV1,
  transitionKnowledgeContextPersistenceFailureV1,
  transitionKnowledgeContextRefRevocationV1,
  transitionKnowledgeContextResolutionV1,
} from "./knowledge-context-artifact.ts";
import { assertKnowledgeContextEffectSetV1, type KnowledgeContextPersistenceV1 } from "./knowledge-context-persistence.ts";

export interface KnowledgeContextAuditSinkV1 {
  emit(event: KnowledgeContextAuditEventV1): void | Promise<void>;
}

export class MemoryKnowledgeContextAuditSinkV1 implements KnowledgeContextAuditSinkV1 {
  readonly events: KnowledgeContextAuditEventV1[] = [];

  emit(event: KnowledgeContextAuditEventV1): void {
    this.events.push(structuredClone(event));
  }
}

export interface IssueKnowledgeContextArtifactInputV1 {
  readonly artifact: Omit<KnowledgeContextArtifactV1, "digest" | "authenticity"> | Record<string, unknown>;
  /** @deprecated Production callers must inject randomBytes instead of supplying a ref. */
  readonly ref?: KnowledgeContextRefV1;
  readonly now?: Rfc3339UtcV1;
}

export interface KnowledgeContextArtifactStoreV1 {
  issueArtifact(input: IssueKnowledgeContextArtifactInputV1): Promise<IssuedKnowledgeContextRefV1>;
  resolveArtifact(ref: KnowledgeContextRefV1 | string, runtime: KnowledgeContextRuntimeContextV1): Promise<KnowledgeContextStoreResolveResultV1>;
  revokeRef(ref: KnowledgeContextRefV1 | string, at?: Rfc3339UtcV1, reason?: string): Promise<void>;
  revokeArtifactDigest(artifactDigest: string, at?: Rfc3339UtcV1, reason?: string): Promise<void>;
}

export interface CreateKnowledgeContextArtifactStoreOptionsV1 extends KnowledgeContextKeyringV1 {
  readonly persistence: KnowledgeContextPersistenceV1;
  readonly now?: () => Rfc3339UtcV1;
  readonly randomBytes?: (size: number) => Uint8Array;
  readonly auditEventId?: () => string;
}

export function createKnowledgeContextArtifactStoreV1(options: CreateKnowledgeContextArtifactStoreOptionsV1): KnowledgeContextArtifactStoreV1 {
  return new CanonicalKnowledgeContextArtifactStoreV1(options);
}

class CanonicalKnowledgeContextArtifactStoreV1 implements KnowledgeContextArtifactStoreV1 {
  private readonly nowFn: () => Rfc3339UtcV1;
  private readonly randomBytesFn: (size: number) => Uint8Array;
  private readonly options: CreateKnowledgeContextArtifactStoreOptionsV1;

  constructor(options: CreateKnowledgeContextArtifactStoreOptionsV1) {
    this.options = options;
    this.nowFn = options.now ?? (() => new Date().toISOString() as Rfc3339UtcV1);
    this.randomBytesFn = options.randomBytes ?? ((size) => randomBytes(size));
    if (!options.hmacKeys[options.signingKeyId]) throw new Error("Knowledge context signing key is missing from hmacKeys");
  }

  async issueArtifact(input: IssueKnowledgeContextArtifactInputV1): Promise<IssuedKnowledgeContextRefV1> {
    const now = input.now ?? this.nowFn();
    const ref = input.ref ?? generateKnowledgeContextRefV1(this.randomBytesFn);
    const refLookupHash = computeKnowledgeContextRefLookupHashV1(ref, this.options.lookupKey);
    const signingKey = this.options.hmacKeys[this.options.signingKeyId];
    if (!signingKey) throw new Error("Knowledge context signing key is unavailable");
    const artifact = createKnowledgeContextArtifactDraftV1({ artifact: input.artifact, signing_key_id: this.options.signingKeyId, signing_key: signingKey });
    const transition = transitionKnowledgeContextIssueV1({
      ref,
      ref_lookup_hash: refLookupHash,
      artifact,
      now,
      audit_event_id: this.nextAuditEventId(),
      hmac_keys: this.options.hmacKeys,
    });
    await this.options.persistence.applyIssueTransition(transition);
    return transition.result;
  }

  async resolveArtifact(ref: KnowledgeContextRefV1 | string, runtime: KnowledgeContextRuntimeContextV1): Promise<KnowledgeContextStoreResolveResultV1> {
    const now = runtime.now ?? this.nowFn();
    if (!isRfc3339UtcV1(now)) return transitionKnowledgeContextPersistenceFailureV1(now);
    const auditEventId = this.nextAuditEventId();
    const base = { ref, lookup_key: this.options.lookupKey, hmac_keys: this.options.hmacKeys, runtime, now, audit_event_id: auditEventId } as const;
    try {
      if (!/^kwctx_v1_[A-Za-z0-9_-]{43}$/.test(ref)) {
        return await this.options.persistence.appendStandaloneRejectionAudit(transitionKnowledgeContextResolutionV1(base));
      }
      const refLookupHash = computeKnowledgeContextRefLookupHashV1(ref, this.options.lookupKey);
      return await this.options.persistence.withResolutionSnapshot(refLookupHash, (snapshot) => transitionKnowledgeContextResolutionV1({ ...base, snapshot }));
    } catch {
      return transitionKnowledgeContextPersistenceFailureV1(now);
    }
  }

  async revokeRef(ref: KnowledgeContextRefV1 | string, at: Rfc3339UtcV1 = this.nowFn(), reason = "unspecified"): Promise<void> {
    const refLookupHash = computeKnowledgeContextRefLookupHashV1(ref, this.options.lookupKey);
    const transition = transitionKnowledgeContextRefRevocationV1({ ref_lookup_hash: refLookupHash, revoked_at: at, reason_code: reason, audit_event_id: this.nextAuditEventId() });
    await this.options.persistence.applyRefRevocationTransition(transition);
  }

  async revokeArtifactDigest(artifactDigest: string, at: Rfc3339UtcV1 = this.nowFn(), reason = "unspecified"): Promise<void> {
    const transition = transitionKnowledgeContextArtifactRevocationV1({ artifact_digest: artifactDigest, revoked_at: at, reason_code: reason, audit_event_id: this.nextAuditEventId() });
    await this.options.persistence.applyArtifactRevocationTransition(transition);
  }

  private nextAuditEventId(): string {
    return this.options.auditEventId?.() ?? generateKnowledgeContextAuditEventIdV1();
  }
}

interface InMemoryStateV1 {
  artifactsByDigest: Map<string, PersistedKnowledgeContextArtifactV1>;
  refsByLookupHash: Map<string, PersistedKnowledgeContextRefRecordV1>;
  revokedRefs: Map<string, Rfc3339UtcV1>;
  revokedArtifacts: Map<string, Rfc3339UtcV1>;
  auditEventIds: Set<string>;
}

export class InMemoryKnowledgeContextPersistenceV1 implements KnowledgeContextPersistenceV1 {
  private state: InMemoryStateV1 = emptyState();
  private queue: Promise<void> = Promise.resolve();
  private readonly auditSink: KnowledgeContextAuditSinkV1 | undefined;

  constructor(auditSink?: KnowledgeContextAuditSinkV1) {
    this.auditSink = auditSink;
  }

  applyIssueTransition(transition: KnowledgeContextTransitionV1<unknown>): Promise<void> {
    return this.exclusive(async () => {
      assertKnowledgeContextEffectSetV1(transition.effects, "insert_issue");
      const next = cloneState(this.state);
      const insert = transition.effects.find((effect) => effect.kind === "insert_issue");
      if (!insert) throw new Error("Missing issue insert effect");
      if (next.refsByLookupHash.has(insert.ref_record.ref_lookup_hash)) throw new Error("Knowledge context ref lookup hash already exists; write-once invariant would be violated");
      const existing = next.artifactsByDigest.get(insert.artifact.artifact_digest);
      if (existing && JSON.stringify(existing.artifact) !== JSON.stringify(insert.artifact.artifact)) throw new Error("Knowledge context digest collision conflicts with immutable artifact content");
      next.artifactsByDigest.set(insert.artifact.artifact_digest, structuredClone(insert.artifact));
      next.refsByLookupHash.set(insert.ref_record.ref_lookup_hash, structuredClone(insert.ref_record));
      await this.commit(next, transition.effects);
    });
  }

  withResolutionSnapshot(
    refLookupHash: string,
    transitionFn: (snapshot: KnowledgeContextResolutionSnapshotV1) => KnowledgeContextTransitionV1<KnowledgeContextStoreResolveResultV1>,
  ): Promise<KnowledgeContextStoreResolveResultV1> {
    return this.exclusive(async () => {
      const record = this.state.refsByLookupHash.get(refLookupHash);
      const snapshot: KnowledgeContextResolutionSnapshotV1 = {
        ref_record: record ? structuredClone(record) : undefined,
        artifact_record: record ? structuredClone(this.state.artifactsByDigest.get(record.artifact_digest)) : undefined,
        ref_revoked_at: this.state.revokedRefs.get(refLookupHash),
        artifact_revoked_at: record ? this.state.revokedArtifacts.get(record.artifact_digest) : undefined,
      };
      const transition = transitionFn(snapshot);
      const reservation = transition.effects.find((effect) => effect.kind === "reserve_one_time_replay");
      assertKnowledgeContextEffectSetV1(transition.effects, reservation ? "reserve_one_time_replay" : undefined);
      const next = cloneState(this.state);
      if (reservation) {
        const current = next.refsByLookupHash.get(reservation.ref_lookup_hash);
        if (!current || current.replay_reserved_at) throw new Error("Knowledge context replay reservation conflicts with current snapshot");
        next.refsByLookupHash.set(reservation.ref_lookup_hash, { ...current, replay_reserved_at: reservation.reserved_at });
      }
      await this.commit(next, transition.effects);
      return transition.result;
    });
  }

  applyRefRevocationTransition(transition: KnowledgeContextTransitionV1<unknown>): Promise<void> {
    return this.applyRevocation(transition, "revoke_ref");
  }

  applyArtifactRevocationTransition(transition: KnowledgeContextTransitionV1<unknown>): Promise<void> {
    return this.applyRevocation(transition, "revoke_artifact");
  }

  appendStandaloneRejectionAudit(transition: KnowledgeContextTransitionV1<KnowledgeContextStoreResolveResultV1>): Promise<KnowledgeContextStoreResolveResultV1> {
    return this.exclusive(async () => {
      assertKnowledgeContextEffectSetV1(transition.effects);
      await this.commit(cloneState(this.state), transition.effects);
      return transition.result;
    });
  }

  redactedSnapshotForTest(): { ref_records: PersistedKnowledgeContextRefRecordV1[]; artifact_digests: string[] } {
    return {
      ref_records: [...this.state.refsByLookupHash.values()].map((record) => structuredClone(record)),
      artifact_digests: [...this.state.artifactsByDigest.keys()],
    };
  }

  unsafeMutateArtifactForTest(artifactDigest: string, mutator: (artifact: KnowledgeContextArtifactV1) => KnowledgeContextArtifactV1): void {
    const current = this.state.artifactsByDigest.get(artifactDigest);
    if (!current) throw new Error("Cannot mutate missing test artifact");
    const artifact = mutator(structuredClone(current.artifact));
    const nextDigest = artifact.digest.value;
    this.state.artifactsByDigest.delete(artifactDigest);
    this.state.artifactsByDigest.set(nextDigest, { artifact_digest: nextDigest, artifact });
    if (nextDigest !== artifactDigest) {
      for (const [lookupHash, record] of this.state.refsByLookupHash) {
        if (record.artifact_digest === artifactDigest) this.state.refsByLookupHash.set(lookupHash, { ...record, artifact_digest: nextDigest });
      }
    }
  }

  private applyRevocation(transition: KnowledgeContextTransitionV1<unknown>, kind: "revoke_ref" | "revoke_artifact"): Promise<void> {
    return this.exclusive(async () => {
      assertKnowledgeContextEffectSetV1(transition.effects, kind);
      const next = cloneState(this.state);
      const effect = transition.effects.find((candidate) => candidate.kind === kind);
      if (!effect) throw new Error("Missing revocation effect");
      if (effect.kind === "revoke_ref") next.revokedRefs.set(effect.ref_lookup_hash, next.revokedRefs.get(effect.ref_lookup_hash) ?? effect.revoked_at);
      if (effect.kind === "revoke_artifact") next.revokedArtifacts.set(effect.artifact_digest, next.revokedArtifacts.get(effect.artifact_digest) ?? effect.revoked_at);
      await this.commit(next, transition.effects);
    });
  }

  private async commit(next: InMemoryStateV1, effects: readonly KnowledgeContextEffectV1[]): Promise<void> {
    const audit = effects.find((effect) => effect.kind === "append_redacted_audit");
    if (!audit || audit.kind !== "append_redacted_audit") throw new Error("Missing audit effect");
    if (next.auditEventIds.has(audit.event.audit_event_id)) throw new Error("Duplicate knowledge context audit event id");
    await this.auditSink?.emit(audit.event);
    next.auditEventIds.add(audit.event.audit_event_id);
    this.state = next;
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }
}

export interface InMemoryKnowledgeContextArtifactStoreOptionsV1 extends KnowledgeContextKeyringV1 {
  readonly auditSink?: KnowledgeContextAuditSinkV1;
  readonly now?: () => Rfc3339UtcV1;
  readonly randomBytes?: (size: number) => Uint8Array;
  readonly auditEventId?: () => string;
}

export class InMemoryKnowledgeContextArtifactStoreV1 implements KnowledgeContextArtifactStoreV1 {
  private readonly persistence: InMemoryKnowledgeContextPersistenceV1;
  private readonly delegate: KnowledgeContextArtifactStoreV1;

  constructor(options: InMemoryKnowledgeContextArtifactStoreOptionsV1) {
    this.persistence = new InMemoryKnowledgeContextPersistenceV1(options.auditSink);
    this.delegate = createKnowledgeContextArtifactStoreV1({ ...options, persistence: this.persistence });
  }

  issueArtifact(input: IssueKnowledgeContextArtifactInputV1): Promise<IssuedKnowledgeContextRefV1> { return this.delegate.issueArtifact(input); }
  resolveArtifact(ref: KnowledgeContextRefV1 | string, runtime: KnowledgeContextRuntimeContextV1): Promise<KnowledgeContextStoreResolveResultV1> { return this.delegate.resolveArtifact(ref, runtime); }
  revokeRef(ref: KnowledgeContextRefV1 | string, at?: Rfc3339UtcV1, reason?: string): Promise<void> { return this.delegate.revokeRef(ref, at, reason); }
  revokeArtifactDigest(artifactDigest: string, at?: Rfc3339UtcV1, reason?: string): Promise<void> { return this.delegate.revokeArtifactDigest(artifactDigest, at, reason); }
  redactedSnapshotForTest(): { ref_records: PersistedKnowledgeContextRefRecordV1[]; artifact_digests: string[] } { return this.persistence.redactedSnapshotForTest(); }
  unsafeMutateArtifactForTest(artifactDigest: string, mutator: (artifact: KnowledgeContextArtifactV1) => KnowledgeContextArtifactV1): void { this.persistence.unsafeMutateArtifactForTest(artifactDigest, mutator); }
}

function emptyState(): InMemoryStateV1 {
  return { artifactsByDigest: new Map(), refsByLookupHash: new Map(), revokedRefs: new Map(), revokedArtifacts: new Map(), auditEventIds: new Set() };
}

function cloneState(state: InMemoryStateV1): InMemoryStateV1 {
  return {
    artifactsByDigest: new Map([...state.artifactsByDigest].map(([key, value]) => [key, structuredClone(value)])),
    refsByLookupHash: new Map([...state.refsByLookupHash].map(([key, value]) => [key, structuredClone(value)])),
    revokedRefs: new Map(state.revokedRefs),
    revokedArtifacts: new Map(state.revokedArtifacts),
    auditEventIds: new Set(state.auditEventIds),
  };
}
