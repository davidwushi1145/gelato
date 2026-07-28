import {
  KNOWLEDGE_CONTEXT_ARTIFACT_SCHEMA_VERSION_V1,
  KNOWLEDGE_CONTEXT_AUDIENCE_V1,
  KNOWLEDGE_CONTEXT_ISSUER_V1,
  KNOWLEDGE_CONTEXT_LIMITS_POLICY_V1,
  KNOWLEDGE_CONTEXT_PRODUCER_V1,
  SUPPORTED_KNOWLEDGE_POLICY_VERSION_V1,
  SUPPORTED_RETRACTION_POLICY_VERSION_V1,
  canonicalizeJsonV1,
  sha256HexCanonicalJsonV1,
  sha256HexV1,
  type KnowledgeContextArtifactV1,
  type KnowledgeContextScopeV1,
  type Rfc3339UtcV1,
  type SafeIdV1,
  type StrictEvidenceBundleInputV1,
} from "@gelato/schemas";
import type {
  IssuedKnowledgeContextRefV1,
  IssueKnowledgeContextArtifactInputV1,
} from "@earendil-works/pi-agent-core/gelato";
import { createKnowledgeContextArtifactDraftV1 } from "@earendil-works/pi-agent-core/gelato";

const REPLAY_DOMAIN = "oncoloop:knowledge-context-replay:v1\0";
const RAW_CAPABILITY = Symbol("oncoloop.execution-only-knowledge-capability.v1");

export interface KnowledgeHmacKeyRegistry {
  readonly activeKeyId: SafeIdV1;
  readonly keyVersion: string;
  readonly lookupKey: string | Uint8Array;
  readonly verificationKeyIds?: readonly SafeIdV1[];
  getKey(keyId: string): string | Uint8Array | undefined;
}

export interface PrepareKnowledgeContextArtifactInputV1 {
  readonly stableStageKey: string;
  readonly scope: KnowledgeContextScopeV1;
  readonly governanceEpoch: string;
  readonly successfulBuildContextResult: unknown;
  readonly issuedAt: string;
  readonly ttlSeconds?: number;
  readonly replayMode?: "one_time" | "idempotent";
  readonly keys: KnowledgeHmacKeyRegistry;
}

export interface PreparedKnowledgeContextArtifactV1 {
  readonly artifact: KnowledgeContextArtifactV1;
  readonly artifact_digest: string;
  readonly issued_at: Rfc3339UtcV1;
}

export interface ExecutionOnlyKnowledgeCapabilityV1 {
  readonly kind: "execution_only_knowledge_capability.v1";
  readonly ref_lookup_hash: string;
  readonly artifact_digest: string;
  readonly [RAW_CAPABILITY]: IssuedKnowledgeContextRefV1["ref"];
  toJSON(): never;
}

function record(value: unknown, code: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(code);
  return value as Record<string, unknown>;
}

function successfulGovernedItems(result: unknown): StrictEvidenceBundleInputV1[] {
  const envelope = record(result, "knowledge_context_build_result_expected_object");
  const details = record(envelope.details, "knowledge_context_build_result_details_expected_object");
  if (details.status !== "passed") throw new Error("knowledge_context_build_result_not_passed");
  if (!Array.isArray(details.governed_items)) throw new Error("knowledge_context_build_result_governed_items_missing");
  return structuredClone(details.governed_items) as StrictEvidenceBundleInputV1[];
}

function iso(value: string): Rfc3339UtcV1 {
  if (Number.isNaN(Date.parse(value)) || !value.endsWith("Z")) throw new Error("knowledge_context_clock_invalid");
  return value as Rfc3339UtcV1;
}

function replayKey(stableStageKey: string): SafeIdV1 {
  return `kwreplay_${sha256HexCanonicalJsonV1({ domain: REPLAY_DOMAIN, stable_stage_key: stableStageKey })}` as SafeIdV1;
}

export function prepareKnowledgeContextArtifactV1(input: PrepareKnowledgeContextArtifactInputV1): PreparedKnowledgeContextArtifactV1 {
  const ttlSeconds = input.ttlSeconds ?? 600;
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 600) throw new Error("knowledge_context_ttl_invalid");
  const issuedAt = iso(input.issuedAt);
  const expiresAt = iso(new Date(Date.parse(issuedAt) + ttlSeconds * 1000).toISOString());
  const replay = input.replayMode === "one_time"
    ? { mode: "one_time" as const }
    : { mode: "idempotent" as const, idempotency_key: replayKey(input.stableStageKey) };
  const body: Omit<KnowledgeContextArtifactV1, "digest" | "authenticity"> = {
    schema_version: KNOWLEDGE_CONTEXT_ARTIFACT_SCHEMA_VERSION_V1,
    producer: KNOWLEDGE_CONTEXT_PRODUCER_V1,
    issuer: KNOWLEDGE_CONTEXT_ISSUER_V1,
    audience: KNOWLEDGE_CONTEXT_AUDIENCE_V1,
    scope: input.scope,
    policy_version: SUPPORTED_KNOWLEDGE_POLICY_VERSION_V1,
    governance_checked_at: issuedAt,
    governance_epoch: input.governanceEpoch as KnowledgeContextArtifactV1["governance_epoch"],
    retraction_policy_version: SUPPORTED_RETRACTION_POLICY_VERSION_V1,
    issued_at: issuedAt,
    expires_at: expiresAt,
    replay,
    limits_policy: KNOWLEDGE_CONTEXT_LIMITS_POLICY_V1,
    items: successfulGovernedItems(input.successfulBuildContextResult),
    warning_codes: [],
  };
  const signingKey = input.keys.getKey(input.keys.activeKeyId);
  if (signingKey === undefined) throw new Error("knowledge_context_active_key_missing");
  const artifact = createKnowledgeContextArtifactDraftV1({
    artifact: body,
    signing_key_id: input.keys.activeKeyId,
    signing_key: signingKey,
  });
  return Object.freeze({ artifact, artifact_digest: artifact.digest.value, issued_at: issuedAt });
}

export function knowledgeContextKeyringV1(registry: KnowledgeHmacKeyRegistry): {
  signingKeyId: SafeIdV1;
  hmacKeys: Readonly<Record<string, string | Uint8Array>>;
  lookupKey: string | Uint8Array;
} {
  const keyIds = new Set([registry.activeKeyId, ...(registry.verificationKeyIds ?? [])]);
  const hmacKeys: Record<string, string | Uint8Array> = {};
  for (const keyId of keyIds) {
    const key = registry.getKey(keyId);
    if (key === undefined) throw new Error("knowledge_context_verification_key_missing");
    hmacKeys[keyId] = key;
  }
  return Object.freeze({
    signingKeyId: registry.activeKeyId,
    hmacKeys: Object.freeze(hmacKeys),
    lookupKey: registry.lookupKey,
  });
}

export function createExecutionOnlyKnowledgeCapabilityV1(issued: IssuedKnowledgeContextRefV1): ExecutionOnlyKnowledgeCapabilityV1 {
  const envelope = {
    kind: "execution_only_knowledge_capability.v1" as const,
    ref_lookup_hash: issued.ref_lookup_hash,
    artifact_digest: issued.artifact_digest,
    [RAW_CAPABILITY]: issued.ref,
    toJSON(): never {
      throw new Error("execution_only_knowledge_capability_not_serializable");
    },
  };
  return Object.freeze(envelope);
}

function unwrapExecutionOnlyKnowledgeCapabilityV1(envelope: ExecutionOnlyKnowledgeCapabilityV1): IssuedKnowledgeContextRefV1["ref"] {
  const ref = envelope[RAW_CAPABILITY];
  if (typeof ref !== "string") throw new Error("execution_only_knowledge_capability_invalid");
  return ref;
}

export async function invokeEvidenceWithKnowledgeCapabilityV1<T>(input: {
  readonly envelope: ExecutionOnlyKnowledgeCapabilityV1;
  readonly safeEvidenceArgs: Readonly<Record<string, unknown>>;
  readonly invoke: (args: Readonly<Record<string, unknown>>) => Promise<T> | T;
}): Promise<T> {
  const ref = unwrapExecutionOnlyKnowledgeCapabilityV1(input.envelope);
  return input.invoke({ ...input.safeEvidenceArgs, knowledge_context_ref: ref });
}

export function projectSafeEvidenceInvocationResultV1(value: unknown, forbiddenRawRef?: string): unknown {
  const forbiddenForms = forbiddenRawRef === undefined ? [] : [
    forbiddenRawRef,
    Buffer.from(forbiddenRawRef, "utf8").toString("base64"),
    Buffer.from(forbiddenRawRef, "utf8").toString("hex"),
    sha256HexV1(forbiddenRawRef),
    `sha256:${sha256HexV1(forbiddenRawRef)}`,
    encodeURIComponent(forbiddenRawRef),
    JSON.stringify(forbiddenRawRef).slice(1, -1),
    forbiddenRawRef.slice(0, 16),
    forbiddenRawRef.slice(-16),
  ];
  const project = (candidate: unknown): unknown => {
    if (typeof candidate === "string") {
      if (forbiddenForms.some((form) => form.length >= 8 && candidate.includes(form))) return "[redacted-capability]";
      return candidate;
    }
    if (Array.isArray(candidate)) return candidate.map(project);
    if (typeof candidate !== "object" || candidate === null) return candidate;
    const projected: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(candidate)) {
      if (key === "knowledge_context_ref" || key === "raw_ref" || key === "capability_ref") continue;
      projected[key] = project(entry);
    }
    return projected;
  };
  const result = record(value, "evidence_invocation_result_expected_object");
  const details = typeof result.details === "object" && result.details !== null && !Array.isArray(result.details)
    ? result.details as Record<string, unknown>
    : {};
  const allowedDetailFields = new Set([
    "policyId", "packageName", "toolName", "status", "code", "policyTags", "reason",
    "case_id", "items", "excluded_items", "policy_summary", "evidence_bundle_id",
    "evidence_bundle_ref", "evidence_bundle_digest", "warnings", "query",
  ]);
  return {
    ...(Array.isArray(result.content) ? { content: project(result.content) } : {}),
    details: project(Object.fromEntries(Object.entries(details).filter(([key]) => allowedDetailFields.has(key)))),
  };
}

export function stableEvidenceKnowledgeBindingV1(input: {
  readonly evidenceArgs: Readonly<Record<string, unknown>>;
  readonly artifactDigest: string;
}): Readonly<Record<string, unknown>> {
  const safeArgs = projectSafeEvidenceInvocationResultV1(input.evidenceArgs) as Record<string, unknown>;
  return Object.freeze({
    evidence_args: safeArgs,
    artifact_digest: input.artifactDigest,
    stable_identity_digest: sha256HexCanonicalJsonV1({ evidence_args: safeArgs, artifact_digest: input.artifactDigest }),
  });
}
