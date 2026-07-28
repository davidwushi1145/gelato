import type { Pool, PoolClient, QueryResultRow } from "pg";
import { canonicalizeJsonV1, type KnowledgeContextArtifactV1, type Rfc3339UtcV1 } from "@gelato/schemas";
import {
  assertKnowledgeContextEffectSetV1,
  type KnowledgeContextAuditEventV1,
  type KnowledgeContextEffectV1,
  type KnowledgeContextPersistenceV1,
  type KnowledgeContextResolutionSnapshotV1,
  type KnowledgeContextStoreResolveResultV1,
  type KnowledgeContextTransitionV1,
  type PersistedKnowledgeContextArtifactV1,
  type PersistedKnowledgeContextRefRecordV1,
} from "@earendil-works/pi-agent-core/gelato";

const RETRYABLE_TRANSACTION_CODES = new Set(["40001", "40P01"]);
const AMBIGUOUS_COMMIT_CODES = new Set(["08000", "08001", "08003", "08004", "08006", "08007", "08P01"]);
const MAX_TRANSACTION_RETRIES = 2;

interface RefRow extends QueryResultRow {
  ref_lookup_hash: string;
  artifact_digest: string;
  issued_at: Date;
  expires_at: Date;
  replay_reserved_at: Date | null;
}

interface ArtifactRow extends QueryResultRow {
  artifact_digest: string;
  canonical_body: KnowledgeContextArtifactV1;
}

interface AuditRow extends QueryResultRow {
  audit_event_id: string;
  event_name: KnowledgeContextAuditEventV1["event"];
  occurred_at: Date;
  ref_lookup_hash: string | null;
  artifact_digest: string | null;
  closed_code: KnowledgeContextAuditEventV1["code"] | null;
  safe_message: string | null;
}

export interface PostgresKnowledgeContextPersistenceOptionsV1 {
  readonly beforeCommit?: (input: { readonly effects: readonly KnowledgeContextEffectV1[]; readonly attempt: number }) => void | Promise<void>;
  readonly afterCommit?: (input: { readonly effects: readonly KnowledgeContextEffectV1[]; readonly attempt: number }) => void | Promise<void>;
  readonly onAuditCommitted?: (event: KnowledgeContextAuditEventV1) => void | Promise<void>;
}

function pgCode(error: unknown): string | undefined {
  return typeof (error as { code?: unknown } | undefined)?.code === "string"
    ? (error as { code: string }).code
    : undefined;
}

function iso(value: Date): Rfc3339UtcV1 {
  return value.toISOString() as Rfc3339UtcV1;
}

function sameTime(left: Date | string, right: Date | string): boolean {
  return Date.parse(left instanceof Date ? left.toISOString() : left) === Date.parse(right instanceof Date ? right.toISOString() : right);
}

function auditEffect(effects: readonly KnowledgeContextEffectV1[]): Extract<KnowledgeContextEffectV1, { kind: "append_redacted_audit" }> {
  const effect = effects.find((candidate) => candidate.kind === "append_redacted_audit");
  if (effect?.kind !== "append_redacted_audit") throw new Error("knowledge_context_audit_effect_missing");
  return effect;
}

function sameJson(left: unknown, right: unknown): boolean {
  return canonicalizeJsonV1(left) === canonicalizeJsonV1(right);
}

function sameAudit(row: AuditRow, event: KnowledgeContextAuditEventV1): boolean {
  return row.audit_event_id === event.audit_event_id
    && row.event_name === event.event
    && sameTime(row.occurred_at, event.at)
    && row.ref_lookup_hash === (event.ref_lookup_hash ?? null)
    && row.artifact_digest === (event.artifact_digest ?? null)
    && row.closed_code === (event.code ?? null)
    && row.safe_message === (event.message ?? null);
}

function assertReasonCode(value: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value)) throw new Error("knowledge_context_revocation_reason_invalid");
}

export class PostgresKnowledgeContextPersistenceV1 implements KnowledgeContextPersistenceV1 {
  private readonly pool: Pool;
  private readonly options: PostgresKnowledgeContextPersistenceOptionsV1;

  constructor(pool: Pool, options: PostgresKnowledgeContextPersistenceOptionsV1 = {}) {
    this.pool = pool;
    this.options = options;
  }

  applyIssueTransition(transition: KnowledgeContextTransitionV1<unknown>): Promise<void> {
    assertKnowledgeContextEffectSetV1(transition.effects, "insert_issue");
    return this.commitEffects(transition.effects, async (client) => {
      const effect = transition.effects.find((candidate) => candidate.kind === "insert_issue");
      if (effect?.kind !== "insert_issue") throw new Error("knowledge_context_issue_effect_missing");
      const artifact = effect.artifact.artifact;
      await client.query(
        `INSERT INTO oncoloop_knowledge_context_artifacts (
           artifact_digest, schema_version, canonical_body, authenticity_metadata
         ) VALUES ($1, $2, $3::jsonb, $4::jsonb)
         ON CONFLICT (artifact_digest) DO NOTHING`,
        [effect.artifact.artifact_digest, artifact.schema_version, canonicalizeJsonV1(artifact), canonicalizeJsonV1(artifact.authenticity)],
      );
      const storedArtifact = await client.query<ArtifactRow>(
        "SELECT artifact_digest, canonical_body FROM oncoloop_knowledge_context_artifacts WHERE artifact_digest = $1 FOR SHARE",
        [effect.artifact.artifact_digest],
      );
      if (storedArtifact.rows[0] === undefined || !sameJson(storedArtifact.rows[0].canonical_body, artifact)) {
        throw new Error("knowledge_context_artifact_immutable_conflict");
      }
      await client.query(
        `INSERT INTO oncoloop_knowledge_context_refs (
           ref_lookup_hash, artifact_digest, issued_at, expires_at, replay_mode, idempotency_key
         ) VALUES ($1, $2, $3::timestamptz, $4::timestamptz, $5, $6)
         ON CONFLICT (ref_lookup_hash) DO NOTHING`,
        [
          effect.ref_record.ref_lookup_hash,
          effect.ref_record.artifact_digest,
          effect.ref_record.issued_at,
          effect.ref_record.expires_at,
          artifact.replay.mode,
          artifact.replay.mode === "idempotent" ? artifact.replay.idempotency_key : null,
        ],
      );
      const storedRef = await client.query<RefRow>(
        `SELECT ref_lookup_hash, artifact_digest, issued_at, expires_at, replay_reserved_at
         FROM oncoloop_knowledge_context_refs WHERE ref_lookup_hash = $1 FOR UPDATE`,
        [effect.ref_record.ref_lookup_hash],
      );
      const row = storedRef.rows[0];
      if (row === undefined
        || row.artifact_digest !== effect.ref_record.artifact_digest
        || !sameTime(row.issued_at, effect.ref_record.issued_at)
        || !sameTime(row.expires_at, effect.ref_record.expires_at)
        || row.replay_reserved_at !== null) {
        throw new Error("knowledge_context_ref_immutable_conflict");
      }
    });
  }

  async withResolutionSnapshot(
    refLookupHash: string,
    transitionFn: (snapshot: KnowledgeContextResolutionSnapshotV1) => KnowledgeContextTransitionV1<KnowledgeContextStoreResolveResultV1>,
  ): Promise<KnowledgeContextStoreResolveResultV1> {
    let result: KnowledgeContextStoreResolveResultV1 | undefined;
    await this.transaction(async (client) => {
      const refResult = await client.query<RefRow>(
        `SELECT ref_lookup_hash, artifact_digest, issued_at, expires_at, replay_reserved_at
         FROM oncoloop_knowledge_context_refs WHERE ref_lookup_hash = $1 FOR UPDATE`,
        [refLookupHash],
      );
      const refRow = refResult.rows[0];
      let artifactRecord: PersistedKnowledgeContextArtifactV1 | undefined;
      let refRevokedAt: Rfc3339UtcV1 | undefined;
      let artifactRevokedAt: Rfc3339UtcV1 | undefined;
      if (refRow !== undefined) {
        const artifactResult = await client.query<ArtifactRow>(
          "SELECT artifact_digest, canonical_body FROM oncoloop_knowledge_context_artifacts WHERE artifact_digest = $1 FOR SHARE",
          [refRow.artifact_digest],
        );
        const refRevocation = await client.query<{ revoked_at: Date }>(
          "SELECT revoked_at FROM oncoloop_knowledge_context_ref_revocations WHERE ref_lookup_hash = $1 FOR SHARE",
          [refLookupHash],
        );
        const artifactRevocation = await client.query<{ revoked_at: Date }>(
          "SELECT revoked_at FROM oncoloop_knowledge_context_artifact_revocations WHERE artifact_digest = $1 FOR SHARE",
          [refRow.artifact_digest],
        );
        const artifactRow = artifactResult.rows[0];
        if (artifactRow !== undefined) artifactRecord = { artifact_digest: artifactRow.artifact_digest, artifact: artifactRow.canonical_body };
        if (refRevocation.rows[0] !== undefined) refRevokedAt = iso(refRevocation.rows[0].revoked_at);
        if (artifactRevocation.rows[0] !== undefined) artifactRevokedAt = iso(artifactRevocation.rows[0].revoked_at);
      }
      const refRecord: PersistedKnowledgeContextRefRecordV1 | undefined = refRow === undefined ? undefined : {
        ref_lookup_hash: refRow.ref_lookup_hash,
        artifact_digest: refRow.artifact_digest,
        issued_at: iso(refRow.issued_at),
        expires_at: iso(refRow.expires_at),
        ...(refRow.replay_reserved_at === null ? {} : { replay_reserved_at: iso(refRow.replay_reserved_at) }),
      };
      const transition = transitionFn({
        ref_record: refRecord,
        artifact_record: artifactRecord,
        ref_revoked_at: refRevokedAt,
        artifact_revoked_at: artifactRevokedAt,
      });
      const reservation = transition.effects.find((effect) => effect.kind === "reserve_one_time_replay");
      assertKnowledgeContextEffectSetV1(transition.effects, reservation ? "reserve_one_time_replay" : undefined);
      if (reservation?.kind === "reserve_one_time_replay") {
        const update = await client.query(
          `UPDATE oncoloop_knowledge_context_refs
           SET replay_reserved_at = $2::timestamptz
           WHERE ref_lookup_hash = $1 AND replay_mode = 'one_time' AND replay_reserved_at IS NULL`,
          [reservation.ref_lookup_hash, reservation.reserved_at],
        );
        if (update.rowCount !== 1) throw new Error("knowledge_context_replay_reservation_conflict");
      }
      await this.insertAudit(client, auditEffect(transition.effects).event);
      result = transition.result;
      return transition.effects;
    });
    if (result === undefined) throw new Error("knowledge_context_resolution_transaction_missing_result");
    return result;
  }

  applyRefRevocationTransition(transition: KnowledgeContextTransitionV1<unknown>): Promise<void> {
    assertKnowledgeContextEffectSetV1(transition.effects, "revoke_ref");
    return this.commitEffects(transition.effects, async (client) => {
      const effect = transition.effects.find((candidate) => candidate.kind === "revoke_ref");
      if (effect?.kind !== "revoke_ref") throw new Error("knowledge_context_ref_revocation_effect_missing");
      assertReasonCode(effect.reason_code);
      const target = await client.query("SELECT ref_lookup_hash FROM oncoloop_knowledge_context_refs WHERE ref_lookup_hash = $1 FOR UPDATE", [effect.ref_lookup_hash]);
      if (target.rowCount !== 1) throw new Error("knowledge_context_ref_revocation_target_missing");
      await client.query(
        `INSERT INTO oncoloop_knowledge_context_ref_revocations (ref_lookup_hash, revoked_at, reason_code)
         VALUES ($1, $2::timestamptz, $3) ON CONFLICT (ref_lookup_hash) DO NOTHING`,
        [effect.ref_lookup_hash, effect.revoked_at, effect.reason_code],
      );
      const row = await client.query<{ revoked_at: Date; reason_code: string }>(
        "SELECT revoked_at, reason_code FROM oncoloop_knowledge_context_ref_revocations WHERE ref_lookup_hash = $1 FOR UPDATE",
        [effect.ref_lookup_hash],
      );
      if (row.rows[0] === undefined) throw new Error("knowledge_context_ref_revocation_conflict");
    });
  }

  applyArtifactRevocationTransition(transition: KnowledgeContextTransitionV1<unknown>): Promise<void> {
    assertKnowledgeContextEffectSetV1(transition.effects, "revoke_artifact");
    return this.commitEffects(transition.effects, async (client) => {
      const effect = transition.effects.find((candidate) => candidate.kind === "revoke_artifact");
      if (effect?.kind !== "revoke_artifact") throw new Error("knowledge_context_artifact_revocation_effect_missing");
      assertReasonCode(effect.reason_code);
      const target = await client.query("SELECT artifact_digest FROM oncoloop_knowledge_context_artifacts WHERE artifact_digest = $1 FOR UPDATE", [effect.artifact_digest]);
      if (target.rowCount !== 1) throw new Error("knowledge_context_artifact_revocation_target_missing");
      await client.query(
        `INSERT INTO oncoloop_knowledge_context_artifact_revocations (artifact_digest, revoked_at, reason_code)
         VALUES ($1, $2::timestamptz, $3) ON CONFLICT (artifact_digest) DO NOTHING`,
        [effect.artifact_digest, effect.revoked_at, effect.reason_code],
      );
      const row = await client.query<{ revoked_at: Date; reason_code: string }>(
        "SELECT revoked_at, reason_code FROM oncoloop_knowledge_context_artifact_revocations WHERE artifact_digest = $1 FOR UPDATE",
        [effect.artifact_digest],
      );
      if (row.rows[0] === undefined) throw new Error("knowledge_context_artifact_revocation_conflict");
    });
  }

  async appendStandaloneRejectionAudit(
    transition: KnowledgeContextTransitionV1<KnowledgeContextStoreResolveResultV1>,
  ): Promise<KnowledgeContextStoreResolveResultV1> {
    assertKnowledgeContextEffectSetV1(transition.effects);
    await this.commitEffects(transition.effects, async () => undefined);
    return transition.result;
  }

  async listAuditEvents(): Promise<readonly KnowledgeContextAuditEventV1[]> {
    const result = await this.pool.query<AuditRow>(
      `SELECT audit_event_id, event_name, occurred_at, ref_lookup_hash, artifact_digest, closed_code, safe_message
       FROM oncoloop_knowledge_context_audit ORDER BY created_at, audit_event_id`,
    );
    return result.rows.map((row) => ({
      audit_event_id: row.audit_event_id,
      event: row.event_name,
      at: iso(row.occurred_at),
      ...(row.ref_lookup_hash === null ? {} : { ref_lookup_hash: row.ref_lookup_hash }),
      ...(row.artifact_digest === null ? {} : { artifact_digest: row.artifact_digest }),
      ...(row.closed_code === null ? {} : { code: row.closed_code }),
      ...(row.safe_message === null ? {} : { message: row.safe_message }),
    }));
  }

  private async commitEffects(
    effects: readonly KnowledgeContextEffectV1[],
    mutation: (client: PoolClient) => void | Promise<void>,
  ): Promise<void> {
    await this.transaction(async (client) => {
      await mutation(client);
      await this.insertAudit(client, auditEffect(effects).event);
      return effects;
    });
  }

  private async transaction(
    operation: (client: PoolClient) => Promise<readonly KnowledgeContextEffectV1[]>,
  ): Promise<void> {
    for (let attempt = 0; attempt <= MAX_TRANSACTION_RETRIES; attempt += 1) {
      const client = await this.pool.connect();
      let effects: readonly KnowledgeContextEffectV1[] | undefined;
      let commitStarted = false;
      try {
        await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
        effects = await operation(client);
        await this.options.beforeCommit?.({ effects, attempt });
        commitStarted = true;
        await client.query("COMMIT");
        await this.options.afterCommit?.({ effects, attempt });
        await this.options.onAuditCommitted?.(auditEffect(effects).event);
        return;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        const code = pgCode(error);
        if (commitStarted && effects !== undefined && code !== undefined && AMBIGUOUS_COMMIT_CODES.has(code)) {
          if (await this.effectsCommitted(effects)) {
            await this.options.onAuditCommitted?.(auditEffect(effects).event);
            return;
          }
        }
        if (code !== undefined && RETRYABLE_TRANSACTION_CODES.has(code) && attempt < MAX_TRANSACTION_RETRIES) continue;
        throw error;
      } finally {
        client.release();
      }
    }
  }

  private async insertAudit(client: PoolClient, event: KnowledgeContextAuditEventV1): Promise<void> {
    await client.query(
      `INSERT INTO oncoloop_knowledge_context_audit (
         audit_event_id, event_name, occurred_at, ref_lookup_hash, artifact_digest, closed_code, safe_message
       ) VALUES ($1, $2, $3::timestamptz, $4, $5, $6, $7)`,
      [event.audit_event_id, event.event, event.at, event.ref_lookup_hash ?? null, event.artifact_digest ?? null, event.code ?? null, event.message ?? null],
    );
  }

  private async effectsCommitted(effects: readonly KnowledgeContextEffectV1[]): Promise<boolean> {
    const expectedAudit = auditEffect(effects).event;
    const audit = await this.pool.query<AuditRow>(
      `SELECT audit_event_id, event_name, occurred_at, ref_lookup_hash, artifact_digest, closed_code, safe_message
       FROM oncoloop_knowledge_context_audit WHERE audit_event_id = $1`,
      [expectedAudit.audit_event_id],
    );
    const auditRow = audit.rows[0];
    let mutationPresent = false;
    if (auditRow !== undefined && !sameAudit(auditRow, expectedAudit)) throw new Error("knowledge_context_ambiguous_commit_audit_conflict");
    for (const effect of effects) {
      if (effect.kind === "append_redacted_audit") continue;
      if (effect.kind === "insert_issue") {
        const [artifact, ref] = await Promise.all([
          this.pool.query<ArtifactRow>(
            "SELECT artifact_digest, canonical_body FROM oncoloop_knowledge_context_artifacts WHERE artifact_digest = $1",
            [effect.artifact.artifact_digest],
          ),
          this.pool.query<RefRow>(
            `SELECT ref_lookup_hash, artifact_digest, issued_at, expires_at, replay_reserved_at
             FROM oncoloop_knowledge_context_refs WHERE ref_lookup_hash = $1`,
            [effect.ref_record.ref_lookup_hash],
          ),
        ]);
        if (ref.rows[0] === undefined) {
          if (auditRow !== undefined) throw new Error("knowledge_context_ambiguous_commit_partial_issue");
          return false;
        }
        if (artifact.rows[0] === undefined
          || !sameJson(artifact.rows[0].canonical_body, effect.artifact.artifact)
          || ref.rows[0].artifact_digest !== effect.ref_record.artifact_digest) {
          throw new Error("knowledge_context_ambiguous_commit_partial_issue");
        }
        mutationPresent = true;
      } else if (effect.kind === "reserve_one_time_replay") {
        const row = await this.pool.query<{ replay_reserved_at: Date | null }>(
          "SELECT replay_reserved_at FROM oncoloop_knowledge_context_refs WHERE ref_lookup_hash = $1",
          [effect.ref_lookup_hash],
        );
        if (row.rows[0]?.replay_reserved_at === null || row.rows[0]?.replay_reserved_at === undefined) {
          if (auditRow !== undefined) throw new Error("knowledge_context_ambiguous_commit_partial_replay");
          return false;
        }
        if (!sameTime(row.rows[0].replay_reserved_at, effect.reserved_at)) {
          throw new Error("knowledge_context_ambiguous_commit_partial_replay");
        }
        mutationPresent = true;
      } else if (effect.kind === "revoke_ref") {
        const row = await this.pool.query<{ revoked_at: Date; reason_code: string }>(
          "SELECT revoked_at, reason_code FROM oncoloop_knowledge_context_ref_revocations WHERE ref_lookup_hash = $1",
          [effect.ref_lookup_hash],
        );
        if (row.rows[0] === undefined) {
          if (auditRow !== undefined) throw new Error("knowledge_context_ambiguous_commit_partial_ref_revocation");
          return false;
        }
        mutationPresent = true;
      } else if (effect.kind === "revoke_artifact") {
        const row = await this.pool.query<{ revoked_at: Date; reason_code: string }>(
          "SELECT revoked_at, reason_code FROM oncoloop_knowledge_context_artifact_revocations WHERE artifact_digest = $1",
          [effect.artifact_digest],
        );
        if (row.rows[0] === undefined) {
          if (auditRow !== undefined) throw new Error("knowledge_context_ambiguous_commit_partial_artifact_revocation");
          return false;
        }
        mutationPresent = true;
      }
    }
    if (auditRow === undefined) {
      if (mutationPresent) throw new Error("knowledge_context_ambiguous_commit_partial_effect_set");
      return false;
    }
    return true;
  }
}
