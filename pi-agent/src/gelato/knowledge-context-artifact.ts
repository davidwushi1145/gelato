import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  KNOWLEDGE_CONTEXT_AUTHENTICITY_MECHANISM_V1,
  KNOWLEDGE_CONTEXT_HMAC_DOMAIN_SEPARATOR_V1,
  type KnowledgeContextArtifactV1,
  type KnowledgeContextRefV1,
  type KnowledgeContextScopeV1,
  type KnowledgeContextStageV1,
  type Rfc3339UtcV1,
  type SafeIdV1,
  computeKnowledgeContextArtifactDigestV1,
  computeKnowledgeContextArtifactMacV1,
  constantTimeEqualBase64Url,
  isKnowledgeContextRefV1,
  validateKnowledgeContextArtifactV1,
} from "@gelato/schemas";

export const KNOWLEDGE_CONTEXT_LOOKUP_HASH_ALGORITHM_V1 = "hmac-sha256" as const;
export const KNOWLEDGE_CONTEXT_LOOKUP_HASH_DOMAIN_SEPARATOR_V1 = `${KNOWLEDGE_CONTEXT_HMAC_DOMAIN_SEPARATOR_V1}:lookup` as const;

export const KNOWLEDGE_CONTEXT_REDACTED_LOGGING_POLICY_V1 = {
  raw_ref: "forbidden",
  item_content: "forbidden",
  artifact_path: "forbidden",
  backend_identifier: "forbidden",
  audit_identifier: "lookup_hash_or_artifact_digest_only",
  retention_days: 30,
} as const;

export const KNOWLEDGE_CONTEXT_RESOLVE_ERROR_CODES_V1 = [
  "ARTIFACT_REF_MALFORMED",
  "ARTIFACT_REF_NOT_FOUND",
  "ARTIFACT_REF_REVOKED",
  "ARTIFACT_DIGEST_REVOKED",
  "ARTIFACT_REF_EXPIRED",
  "ARTIFACT_REF_REPLAYED",
  "ARTIFACT_SCOPE_MISMATCH",
  "ARTIFACT_SCHEMA_MISMATCH",
  "ARTIFACT_HASH_MISMATCH",
  "ARTIFACT_HMAC_MISMATCH",
  "ARTIFACT_POLICY_VERSION_MISMATCH",
  "ARTIFACT_UNSAFE_PAYLOAD",
  "ARTIFACT_INTERNAL_ERROR",
] as const;
export type KnowledgeContextResolveErrorCodeV1 = (typeof KNOWLEDGE_CONTEXT_RESOLVE_ERROR_CODES_V1)[number];

/** The normative first-failure-wins order. Keep tests and adapters derived from this table. */
export const KNOWLEDGE_CONTEXT_RESOLVE_PRECEDENCE_V1 = [
  "runtime_clock",
  "ref_format",
  "ref_lookup",
  "immutable_digest_binding",
  "schema_or_unsafe_payload",
  "artifact_digest",
  "artifact_hmac",
  "policy_version",
  "expiry",
  "runtime_scope",
  "ref_revocation",
  "artifact_revocation",
  "one_time_replay",
  "success",
] as const;
export type KnowledgeContextResolvePrecedenceStepV1 = (typeof KNOWLEDGE_CONTEXT_RESOLVE_PRECEDENCE_V1)[number];

export interface KnowledgeContextRuntimeContextV1 {
  deployment_id?: SafeIdV1;
  tenant_id?: SafeIdV1;
  workspace_id?: SafeIdV1;
  run_id: SafeIdV1;
  case_id?: SafeIdV1;
  stage: KnowledgeContextStageV1;
  snapshot_id?: SafeIdV1;
  policy_version?: string;
  now?: Rfc3339UtcV1;
}

export interface KnowledgeContextKeyringV1 {
  signingKeyId: SafeIdV1;
  hmacKeys: Readonly<Record<string, string | Uint8Array>>;
  lookupKey: string | Uint8Array;
}

/** @deprecated Use KnowledgeContextKeyringV1. */
export type KnowledgeContextHmacKeyringV1 = KnowledgeContextKeyringV1;

export interface KnowledgeContextAuditEventV1 {
  audit_event_id: SafeIdV1;
  event:
    | "knowledge_context_ref_issued"
    | "knowledge_context_ref_resolved"
    | "knowledge_context_ref_rejected"
    | "knowledge_context_ref_revoked"
    | "knowledge_context_artifact_revoked";
  at: Rfc3339UtcV1;
  ref_lookup_hash?: string;
  artifact_digest?: string;
  code?: KnowledgeContextResolveErrorCodeV1;
  message?: string;
}

export interface PersistedKnowledgeContextArtifactV1 {
  readonly artifact_digest: string;
  readonly artifact: KnowledgeContextArtifactV1;
}

export interface PersistedKnowledgeContextRefRecordV1 {
  readonly ref_lookup_hash: string;
  readonly artifact_digest: string;
  readonly issued_at: Rfc3339UtcV1;
  readonly expires_at: Rfc3339UtcV1;
  readonly replay_reserved_at?: Rfc3339UtcV1;
}

/** @deprecated Use PersistedKnowledgeContextRefRecordV1. */
export type KnowledgeContextRefRecordV1 = PersistedKnowledgeContextRefRecordV1;

export interface KnowledgeContextResolutionSnapshotV1 {
  readonly ref_record?: PersistedKnowledgeContextRefRecordV1;
  readonly artifact_record?: PersistedKnowledgeContextArtifactV1;
  readonly ref_revoked_at?: Rfc3339UtcV1;
  readonly artifact_revoked_at?: Rfc3339UtcV1;
}

export type KnowledgeContextEffectV1 =
  | { readonly kind: "insert_issue"; readonly artifact: PersistedKnowledgeContextArtifactV1; readonly ref_record: PersistedKnowledgeContextRefRecordV1 }
  | { readonly kind: "reserve_one_time_replay"; readonly ref_lookup_hash: string; readonly reserved_at: Rfc3339UtcV1 }
  | { readonly kind: "revoke_ref"; readonly ref_lookup_hash: string; readonly revoked_at: Rfc3339UtcV1; readonly reason_code: string }
  | { readonly kind: "revoke_artifact"; readonly artifact_digest: string; readonly revoked_at: Rfc3339UtcV1; readonly reason_code: string }
  | { readonly kind: "append_redacted_audit"; readonly event: KnowledgeContextAuditEventV1 };

export interface IssuedKnowledgeContextRefV1 {
  readonly ref: KnowledgeContextRefV1;
  readonly ref_lookup_hash: string;
  readonly artifact_digest: string;
  readonly artifact: KnowledgeContextArtifactV1;
}

export type KnowledgeContextStoreResolveResultV1 =
  | { readonly ok: true; readonly ref_lookup_hash: string; readonly artifact_digest: string; readonly artifact: KnowledgeContextArtifactV1 }
  | { readonly ok: false; readonly code: KnowledgeContextResolveErrorCodeV1; readonly ref_lookup_hash?: string; readonly artifact_digest?: string; readonly audit_message: string };

export interface KnowledgeContextTransitionV1<TResult> {
  readonly result: TResult;
  readonly effects: readonly KnowledgeContextEffectV1[];
}

export interface CreateKnowledgeContextArtifactDraftInputV1 {
  readonly artifact: Omit<KnowledgeContextArtifactV1, "digest" | "authenticity"> | Record<string, unknown>;
  readonly signing_key_id: SafeIdV1;
  readonly signing_key: string | Uint8Array;
}

export function createKnowledgeContextArtifactDraftV1(input: CreateKnowledgeContextArtifactDraftInputV1): KnowledgeContextArtifactV1 {
  const digest = computeKnowledgeContextArtifactDigestV1(input.artifact);
  const mac = computeKnowledgeContextArtifactMacV1(input.artifact, input.signing_key_id, input.signing_key);
  return immutableCopy({
    ...input.artifact,
    digest,
    authenticity: {
      mechanism: KNOWLEDGE_CONTEXT_AUTHENTICITY_MECHANISM_V1,
      key_id: input.signing_key_id,
      mac,
    },
  } as KnowledgeContextArtifactV1);
}

export interface TransitionKnowledgeContextIssueInputV1 {
  readonly ref: KnowledgeContextRefV1;
  readonly ref_lookup_hash: string;
  readonly artifact: KnowledgeContextArtifactV1;
  readonly now: Rfc3339UtcV1;
  readonly audit_event_id: SafeIdV1;
  readonly hmac_keys: Readonly<Record<string, string | Uint8Array>>;
}

export function transitionKnowledgeContextIssueV1(input: TransitionKnowledgeContextIssueInputV1): KnowledgeContextTransitionV1<IssuedKnowledgeContextRefV1> {
  if (!isKnowledgeContextRefV1(input.ref)) throw new Error("Knowledge context issue transition requires a valid v1 ref");
  const validation = validateKnowledgeContextArtifactV1(input.artifact, { now: input.now, hmacKeys: input.hmac_keys });
  if (!validation.ok) throw new Error(`Knowledge context artifact failed v1 validation: ${validation.errors.map((error) => `${error.path}:${error.code}`).join(",")}`);
  const artifact = immutableCopy(input.artifact);
  const artifactDigest = artifact.digest.value;
  const result = immutableCopy({ ref: input.ref, ref_lookup_hash: input.ref_lookup_hash, artifact_digest: artifactDigest, artifact });
  return immutableCopy({
    result,
    effects: [
      {
        kind: "insert_issue",
        artifact: { artifact_digest: artifactDigest, artifact },
        ref_record: {
          ref_lookup_hash: input.ref_lookup_hash,
          artifact_digest: artifactDigest,
          issued_at: artifact.issued_at,
          expires_at: artifact.expires_at,
        },
      },
      {
        kind: "append_redacted_audit",
        event: redactKnowledgeContextAuditEventV1({
          audit_event_id: input.audit_event_id,
          event: "knowledge_context_ref_issued",
          at: input.now,
          ref_lookup_hash: input.ref_lookup_hash,
          artifact_digest: artifactDigest,
        }),
      },
    ],
  });
}

export interface TransitionKnowledgeContextResolutionInputV1 {
  readonly ref: KnowledgeContextRefV1 | string;
  readonly lookup_key: string | Uint8Array;
  readonly hmac_keys: Readonly<Record<string, string | Uint8Array>>;
  readonly runtime: KnowledgeContextRuntimeContextV1;
  readonly now: Rfc3339UtcV1;
  readonly audit_event_id: SafeIdV1;
  readonly snapshot?: KnowledgeContextResolutionSnapshotV1;
}

export interface RevokeKnowledgeContextRefInputV1 {
  readonly ref_lookup_hash: string;
  readonly revoked_at: Rfc3339UtcV1;
  readonly reason_code: string;
  readonly audit_event_id: SafeIdV1;
}

export interface RevokeKnowledgeContextArtifactInputV1 {
  readonly artifact_digest: string;
  readonly revoked_at: Rfc3339UtcV1;
  readonly reason_code: string;
  readonly audit_event_id: SafeIdV1;
}

export type KnowledgeContextRevocationResultV1 =
  | { readonly ok: true; readonly kind: "ref"; readonly ref_lookup_hash: string }
  | { readonly ok: true; readonly kind: "artifact"; readonly artifact_digest: string };

export function transitionKnowledgeContextRefRevocationV1(input: RevokeKnowledgeContextRefInputV1): KnowledgeContextTransitionV1<KnowledgeContextRevocationResultV1> {
  return immutableCopy({
    result: { ok: true, kind: "ref", ref_lookup_hash: input.ref_lookup_hash },
    effects: [
      { kind: "revoke_ref", ref_lookup_hash: input.ref_lookup_hash, revoked_at: input.revoked_at, reason_code: input.reason_code },
      {
        kind: "append_redacted_audit",
        event: redactKnowledgeContextAuditEventV1({
          audit_event_id: input.audit_event_id,
          event: "knowledge_context_ref_revoked",
          at: input.revoked_at,
          ref_lookup_hash: input.ref_lookup_hash,
        }),
      },
    ],
  });
}

export function transitionKnowledgeContextArtifactRevocationV1(input: RevokeKnowledgeContextArtifactInputV1): KnowledgeContextTransitionV1<KnowledgeContextRevocationResultV1> {
  return immutableCopy({
    result: { ok: true, kind: "artifact", artifact_digest: input.artifact_digest },
    effects: [
      { kind: "revoke_artifact", artifact_digest: input.artifact_digest, revoked_at: input.revoked_at, reason_code: input.reason_code },
      {
        kind: "append_redacted_audit",
        event: redactKnowledgeContextAuditEventV1({
          audit_event_id: input.audit_event_id,
          event: "knowledge_context_artifact_revoked",
          at: input.revoked_at,
          artifact_digest: input.artifact_digest,
        }),
      },
    ],
  });
}

export function transitionKnowledgeContextResolutionV1(input: TransitionKnowledgeContextResolutionInputV1): KnowledgeContextTransitionV1<KnowledgeContextStoreResolveResultV1> {
  if (!isKnowledgeContextRefV1(input.ref)) return rejectResolution(input, "ARTIFACT_REF_MALFORMED");
  const refLookupHash = computeKnowledgeContextRefLookupHashV1(input.ref, input.lookup_key);
  const record = input.snapshot?.ref_record;
  if (!record) return rejectResolution(input, "ARTIFACT_REF_NOT_FOUND", refLookupHash);
  const artifactRecord = input.snapshot?.artifact_record;
  if (!artifactRecord || !constantTimeEqualText(record.artifact_digest, artifactRecord.artifact_digest) || !constantTimeEqualText(record.artifact_digest, artifactRecord.artifact.digest.value)) {
    return rejectResolution(input, "ARTIFACT_HASH_MISMATCH", refLookupHash, record.artifact_digest);
  }
  const artifact = artifactRecord.artifact;
  const compatibilityCode = schemaCompatibilityCodeV1(artifact);
  if (compatibilityCode) return rejectResolution(input, compatibilityCode, refLookupHash, record.artifact_digest);
  const recomputedDigest = computeKnowledgeContextArtifactDigestV1(artifact).value;
  if (!constantTimeEqualText(recomputedDigest, artifact.digest.value)) return rejectResolution(input, "ARTIFACT_HASH_MISMATCH", refLookupHash, record.artifact_digest);
  if (!artifactHmacMatchesV1(artifact, input.hmac_keys)) return rejectResolution(input, "ARTIFACT_HMAC_MISMATCH", refLookupHash, record.artifact_digest);
  if (!policyVersionMatchesV1(artifact, input.runtime)) return rejectResolution(input, "ARTIFACT_POLICY_VERSION_MISMATCH", refLookupHash, record.artifact_digest);
  if (artifactIsExpiredV1(artifact, input.now)) return rejectResolution(input, "ARTIFACT_REF_EXPIRED", refLookupHash, record.artifact_digest);
  if (!knowledgeContextScopeMatchesRuntime(artifact.scope, input.runtime)) return rejectResolution(input, "ARTIFACT_SCOPE_MISMATCH", refLookupHash, record.artifact_digest);
  if (input.snapshot?.ref_revoked_at) return rejectResolution(input, "ARTIFACT_REF_REVOKED", refLookupHash, record.artifact_digest);
  if (input.snapshot?.artifact_revoked_at) return rejectResolution(input, "ARTIFACT_DIGEST_REVOKED", refLookupHash, record.artifact_digest);
  if (artifact.replay.mode === "one_time" && record.replay_reserved_at) return rejectResolution(input, "ARTIFACT_REF_REPLAYED", refLookupHash, record.artifact_digest);

  const result: KnowledgeContextStoreResolveResultV1 = immutableCopy({ ok: true, ref_lookup_hash: refLookupHash, artifact_digest: record.artifact_digest, artifact });
  const effects: KnowledgeContextEffectV1[] = [];
  if (artifact.replay.mode === "one_time") effects.push({ kind: "reserve_one_time_replay", ref_lookup_hash: refLookupHash, reserved_at: input.now });
  effects.push({
    kind: "append_redacted_audit",
    event: redactKnowledgeContextAuditEventV1({
      audit_event_id: input.audit_event_id,
      event: "knowledge_context_ref_resolved",
      at: input.now,
      ref_lookup_hash: refLookupHash,
      artifact_digest: record.artifact_digest,
      message: "knowledge context ref resolved",
    }),
  });
  return immutableCopy({ result, effects });
}

function rejectResolution(
  input: TransitionKnowledgeContextResolutionInputV1,
  code: KnowledgeContextResolveErrorCodeV1,
  refLookupHash?: string,
  artifactDigest?: string,
): KnowledgeContextTransitionV1<KnowledgeContextStoreResolveResultV1> {
  const auditMessage = redactedResolveMessageV1(code);
  return immutableCopy({
    result: { ok: false, code, ref_lookup_hash: refLookupHash, artifact_digest: artifactDigest, audit_message: auditMessage },
    effects: [{
      kind: "append_redacted_audit",
      event: redactKnowledgeContextAuditEventV1({
        audit_event_id: input.audit_event_id,
        event: "knowledge_context_ref_rejected",
        at: input.now,
        ref_lookup_hash: refLookupHash,
        artifact_digest: artifactDigest,
        code,
        message: auditMessage,
      }),
    }],
  });
}

export function transitionKnowledgeContextPersistenceFailureV1(now: Rfc3339UtcV1): KnowledgeContextStoreResolveResultV1 {
  return { ok: false, code: "ARTIFACT_INTERNAL_ERROR", audit_message: redactedResolveMessageV1("ARTIFACT_INTERNAL_ERROR") };
}

export function generateKnowledgeContextRefV1(randomBytesFn: (size: number) => Uint8Array = (size) => randomBytes(size)): KnowledgeContextRefV1 {
  const bytes = randomBytesFn(32);
  if (bytes.byteLength !== 32) throw new Error("Knowledge context ref generation requires exactly 32 random bytes");
  const ref = `kwctx_v1_${Buffer.from(bytes).toString("base64url")}`;
  if (!isKnowledgeContextRefV1(ref)) throw new Error("CSPRNG knowledge context ref did not satisfy v1 format");
  return ref;
}

export function generateKnowledgeContextAuditEventIdV1(randomBytesFn: (size: number) => Uint8Array = (size) => randomBytes(size)): SafeIdV1 {
  const bytes = randomBytesFn(16);
  if (bytes.byteLength !== 16) throw new Error("Knowledge context audit event id generation requires exactly 16 random bytes");
  return `kcaud_v1_${Buffer.from(bytes).toString("base64url")}`;
}

export function computeKnowledgeContextRefLookupHashV1(ref: KnowledgeContextRefV1, lookupKey: string | Uint8Array): string {
  if (!isKnowledgeContextRefV1(ref)) throw new Error("Cannot compute lookup hash for malformed knowledge context ref");
  const digest = createHmac("sha256", lookupKey).update(`${KNOWLEDGE_CONTEXT_LOOKUP_HASH_DOMAIN_SEPARATOR_V1}${ref}`, "utf8").digest("hex");
  return `${KNOWLEDGE_CONTEXT_LOOKUP_HASH_ALGORITHM_V1}:${digest}`;
}

export function redactKnowledgeContextAuditEventV1(event: KnowledgeContextAuditEventV1): KnowledgeContextAuditEventV1 {
  return immutableCopy({
    audit_event_id: event.audit_event_id,
    event: event.event,
    at: event.at,
    ref_lookup_hash: event.ref_lookup_hash,
    artifact_digest: event.artifact_digest,
    code: event.code,
    message: redactedAuditMessageForEventV1(event),
  });
}

function redactedAuditMessageForEventV1(event: KnowledgeContextAuditEventV1): string | undefined {
  if (event.event === "knowledge_context_ref_revoked") return "knowledge context ref revoked";
  if (event.event === "knowledge_context_artifact_revoked") return "knowledge context artifact revoked";
  if (event.event === "knowledge_context_ref_issued") return "knowledge context ref issued";
  if (event.event === "knowledge_context_ref_resolved") return "knowledge context ref resolved";
  return event.code ? redactedResolveMessageV1(event.code) : "knowledge context ref rejected";
}

export function redactedResolveMessageV1(code: KnowledgeContextResolveErrorCodeV1): string {
  const messages: Record<KnowledgeContextResolveErrorCodeV1, string> = {
    ARTIFACT_REF_MALFORMED: "knowledge context ref is malformed",
    ARTIFACT_REF_NOT_FOUND: "knowledge context ref was not found",
    ARTIFACT_REF_REVOKED: "knowledge context ref is revoked",
    ARTIFACT_DIGEST_REVOKED: "knowledge context artifact digest is revoked",
    ARTIFACT_REF_EXPIRED: "knowledge context ref is expired",
    ARTIFACT_REF_REPLAYED: "knowledge context one-time ref has already been reserved",
    ARTIFACT_SCOPE_MISMATCH: "knowledge context scope does not match runtime",
    ARTIFACT_SCHEMA_MISMATCH: "knowledge context artifact schema is unsupported",
    ARTIFACT_HASH_MISMATCH: "knowledge context artifact integrity check failed",
    ARTIFACT_HMAC_MISMATCH: "knowledge context artifact authenticity check failed",
    ARTIFACT_POLICY_VERSION_MISMATCH: "knowledge context policy version is unsupported",
    ARTIFACT_UNSAFE_PAYLOAD: "knowledge context artifact payload is unsafe",
    ARTIFACT_INTERNAL_ERROR: "knowledge context persistence is unavailable",
  };
  return messages[code];
}

export function knowledgeContextScopeMatchesRuntime(scope: KnowledgeContextScopeV1, runtime: KnowledgeContextRuntimeContextV1): boolean {
  if (!constantTimeEqualText(scope.run_id, runtime.run_id) || !constantTimeEqualText(scope.stage, runtime.stage)) return false;
  if (scope.kind === "single_tenant_case") {
    return Boolean(runtime.deployment_id && constantTimeEqualText(scope.deployment_id, runtime.deployment_id)
      && runtime.case_id && constantTimeEqualText(scope.case_id, runtime.case_id)
      && (!scope.snapshot_id || Boolean(runtime.snapshot_id && constantTimeEqualText(scope.snapshot_id, runtime.snapshot_id))));
  }
  if (scope.kind === "tenant_case") {
    return Boolean(runtime.tenant_id && constantTimeEqualText(scope.tenant_id, runtime.tenant_id)
      && runtime.workspace_id && constantTimeEqualText(scope.workspace_id, runtime.workspace_id)
      && runtime.case_id && constantTimeEqualText(scope.case_id, runtime.case_id)
      && (!scope.snapshot_id || Boolean(runtime.snapshot_id && constantTimeEqualText(scope.snapshot_id, runtime.snapshot_id))));
  }
  return Boolean(runtime.tenant_id && constantTimeEqualText(scope.tenant_id, runtime.tenant_id)
    && runtime.workspace_id && constantTimeEqualText(scope.workspace_id, runtime.workspace_id)
    && runtime.snapshot_id && constantTimeEqualText(scope.snapshot_id, runtime.snapshot_id));
}

export function constantTimeEqualText(left: string, right: string): boolean {
  return constantTimeEqualBase64Url(left, right) || constantTimeEqualUtf8(left, right);
}

function constantTimeEqualUtf8(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  if (leftBytes.length !== rightBytes.length) return false;
  return timingSafeEqual(leftBytes, rightBytes);
}

function schemaCompatibilityCodeV1(artifact: KnowledgeContextArtifactV1): KnowledgeContextResolveErrorCodeV1 | undefined {
  const validation = validateKnowledgeContextArtifactV1(artifact, { verifyDigest: false });
  if (validation.ok) return undefined;
  const deferredCodes = new Set([
    "digest_mismatch", "item_digest_mismatch", "invalid_sha256", "invalid_policy_version", "invalid_retraction_policy_version",
    "artifact_expired", "ttl_too_long", "expires_not_after_issue", "issued_in_future", "governance_checked_after_issue_skew",
    "unknown_hmac_key", "mac_mismatch", "invalid_base64url",
  ]);
  const immediate = validation.errors.filter((error) => !deferredCodes.has(error.code) && !error.path.startsWith("$.digest") && !error.path.startsWith("$.authenticity") && !error.path.includes("policy_version") && !error.path.endsWith("_at"));
  if (immediate.some((error) => error.code === "invalid_schema_version")) return "ARTIFACT_SCHEMA_MISMATCH";
  if (immediate.length > 0) return "ARTIFACT_UNSAFE_PAYLOAD";
  return undefined;
}

function artifactHmacMatchesV1(artifact: KnowledgeContextArtifactV1, hmacKeys: Readonly<Record<string, string | Uint8Array>>): boolean {
  if (artifact.authenticity?.mechanism !== KNOWLEDGE_CONTEXT_AUTHENTICITY_MECHANISM_V1 || typeof artifact.authenticity.key_id !== "string" || typeof artifact.authenticity.mac !== "string") return false;
  const key = hmacKeys[artifact.authenticity.key_id];
  if (!key) return false;
  const actualMac = computeKnowledgeContextArtifactMacV1(artifact, artifact.authenticity.key_id, key);
  return constantTimeEqualBase64Url(actualMac, artifact.authenticity.mac);
}

function policyVersionMatchesV1(artifact: KnowledgeContextArtifactV1, runtime: KnowledgeContextRuntimeContextV1): boolean {
  const validation = validateKnowledgeContextArtifactV1(artifact, { verifyDigest: false });
  if (!validation.ok && validation.errors.some((error) => error.code === "invalid_policy_version" || error.code === "invalid_retraction_policy_version")) return false;
  return !runtime.policy_version || constantTimeEqualText(artifact.policy_version, runtime.policy_version);
}

function artifactIsExpiredV1(artifact: KnowledgeContextArtifactV1, now: Rfc3339UtcV1): boolean {
  const validation = validateKnowledgeContextArtifactV1(artifact, { now, verifyDigest: false });
  return !validation.ok && validation.errors.some((error) => error.code === "artifact_expired" || error.code === "ttl_too_long" || error.code === "expires_not_after_issue" || error.code === "issued_in_future");
}

function immutableCopy<T>(value: T): T {
  return deepFreeze(structuredClone(value));
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested);
  }
  return value;
}
