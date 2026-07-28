import { createHmac, timingSafeEqual } from "node:crypto";
import {
  EVIDENCE_ROLES,
  PRIVACY_CLASSES,
  REGIONS,
  REPRESENTATIONS,
  SOURCE_TYPES,
  STORAGE_MODES,
  TRUST_TIERS,
  VALIDITIES,
  type EvidenceRole,
  type Freshness,
  type PrivacyClass,
  type Region,
  type Representation,
  type SourceType,
  type StorageMode,
  type TrustTier,
  type Validity,
} from "./knowledge-entry.ts";
import { canonicalizeJsonV1, sha256HexCanonicalJsonV1 } from "./canonical-json.ts";

export const KNOWLEDGE_CONTEXT_ARTIFACT_SCHEMA_VERSION_V1 = "knowledge_context_artifact.v1" as const;
export const KNOWLEDGE_CONTEXT_LIMITS_POLICY_V1 = "knowledge_context_limits.v1" as const;
export const KNOWLEDGE_CONTEXT_DIGEST_CANONICALIZATION_V1 = "rfc8785" as const;
export const KNOWLEDGE_CONTEXT_DIGEST_ALGORITHM_V1 = "sha256" as const;
export const KNOWLEDGE_CONTEXT_AUTHENTICITY_MECHANISM_V1 = "hmac-sha256" as const;
export const KNOWLEDGE_CONTEXT_HMAC_DOMAIN_SEPARATOR_V1 = "oncoloop:knowledge-context:v1" as const;
export const KNOWLEDGE_CONTEXT_PRODUCER_V1 = "pi-knowledge-warehouse" as const;
export const KNOWLEDGE_CONTEXT_ISSUER_V1 = "oncoloop-orchestrator" as const;
export const KNOWLEDGE_CONTEXT_AUDIENCE_V1 = "pi-evidence" as const;
export const SUPPORTED_KNOWLEDGE_POLICY_VERSION_V1 = "knowledge_governance.v1" as const;
export const SUPPORTED_RETRACTION_POLICY_VERSION_V1 = "retraction_policy.v1" as const;

export const KNOWLEDGE_CONTEXT_LIMITS_V1 = {
  maxItems: 64,
  maxItemContentChars: 4_000,
  maxTotalCanonicalBytes: 256 * 1024,
  maxWarningCodes: 16,
  maxCitationIdChars: 128,
  maxOpaqueIdChars: 160,
  maxTtlSeconds: 600,
  allowedClockSkewSeconds: 60,
} as const;

export const KNOWLEDGE_CONTEXT_REF_PATTERN_SOURCE_V1 = "^kwctx_v1_[A-Za-z0-9_-]{43}$" as const;
export const SAFE_ID_PATTERN_SOURCE_V1 = "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$" as const;
export const SAFE_VERSION_PATTERN_SOURCE_V1 = "^[A-Za-z0-9][A-Za-z0-9._:+-]{0,63}$" as const;
export const SAFE_BASE64URL_PATTERN_SOURCE_V1 = "^[A-Za-z0-9_-]{1,160}$" as const;
export const HEX_SHA256_PATTERN_SOURCE_V1 = "^[a-f0-9]{64}$" as const;
export const RFC3339_UTC_PATTERN_SOURCE_V1 = "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,9})?Z$" as const;
export const ISO8601_DURATION_PATTERN_SOURCE_V1 = "^P(?=\\d|T\\d)(?:\\d+D)?(?:T(?:\\d+H)?(?:\\d+M)?(?:\\d+(?:\\.\\d+)?S)?)?$" as const;

export const KNOWLEDGE_CONTEXT_REF_PATTERN_V1 = new RegExp(KNOWLEDGE_CONTEXT_REF_PATTERN_SOURCE_V1);
export const SAFE_ID_PATTERN_V1 = new RegExp(SAFE_ID_PATTERN_SOURCE_V1);
export const SAFE_VERSION_PATTERN_V1 = new RegExp(SAFE_VERSION_PATTERN_SOURCE_V1);
export const SAFE_BASE64URL_PATTERN_V1 = new RegExp(SAFE_BASE64URL_PATTERN_SOURCE_V1);
export const HEX_SHA256_PATTERN_V1 = new RegExp(HEX_SHA256_PATTERN_SOURCE_V1);
export const RFC3339_UTC_PATTERN_V1 = new RegExp(RFC3339_UTC_PATTERN_SOURCE_V1);
export const ISO8601_DURATION_PATTERN_V1 = new RegExp(ISO8601_DURATION_PATTERN_SOURCE_V1);

export type KnowledgeContextRefV1 = string;
export type SafeIdV1 = string;
export type SafeVersionV1 = string;
export type Rfc3339UtcV1 = string;
export type HexSha256V1 = string;
export type SafeBase64UrlV1 = string;
export type SupportedKnowledgePolicyVersionV1 = typeof SUPPORTED_KNOWLEDGE_POLICY_VERSION_V1;
export type SupportedRetractionPolicyVersionV1 = typeof SUPPORTED_RETRACTION_POLICY_VERSION_V1;

export const KNOWLEDGE_CONTEXT_STAGES_V1 = ["pcsb", "cip", "snapshot"] as const;
export type KnowledgeContextStageV1 = (typeof KNOWLEDGE_CONTEXT_STAGES_V1)[number];

export const KNOWLEDGE_CONTEXT_WARNING_CODES_V1 = [
  "KNOWLEDGE_CONTEXT_ALL_ITEMS_EXCLUDED",
  "KNOWLEDGE_CONTEXT_LIMITS_TRUNCATED",
  "KNOWLEDGE_CONTEXT_ITEM_DOWNGRADED",
  "KNOWLEDGE_CONTEXT_AUDIT_ONLY_ITEMS_OMITTED",
] as const;
export type KnowledgeContextWarningCodeV1 = (typeof KNOWLEDGE_CONTEXT_WARNING_CODES_V1)[number];

export const KNOWLEDGE_CONTEXT_VISIBILITIES_V1 = ["model_safe", "audit_only", "excluded"] as const;
export type KnowledgeContextVisibilityV1 = (typeof KNOWLEDGE_CONTEXT_VISIBILITIES_V1)[number];

export const KNOWLEDGE_VERIFICATION_STATUSES_V1 = ["verified", "unverified", "not_applicable"] as const;
export type KnowledgeVerificationStatusV1 = (typeof KNOWLEDGE_VERIFICATION_STATUSES_V1)[number];

export const KNOWLEDGE_RETRACTION_STATUSES_V1 = ["none_found", "unknown", "retracted", "withdrawn", "not_applicable"] as const;
export type KnowledgeRetractionStatusV1 = (typeof KNOWLEDGE_RETRACTION_STATUSES_V1)[number];

export const EVIDENCE_ALLOWED_USES_V1 = ["context_reference", "hypothesis_generation", "candidate_generation", "recommendation_support", "audit"] as const;
export type EvidenceAllowedUseV1 = (typeof EVIDENCE_ALLOWED_USES_V1)[number];

export const KNOWLEDGE_POLICY_STATUSES_V1 = ["allowed", "downgraded", "blocked"] as const;
export type KnowledgePolicyStatusV1 = (typeof KNOWLEDGE_POLICY_STATUSES_V1)[number];

export const KNOWLEDGE_GOVERNANCE_CODES_V1 = [
  "governance_checked",
  "blocked_by_policy",
  "blocked_by_retraction",
  "visibility_audit_only",
  "allowed_use_downgraded",
  "document_reference_only",
  "freshness_unknown_unverified",
  "freshness_stale_unverified",
  "retraction_unknown_unverified",
  "candidate_only_downgraded",
] as const;
export type KnowledgeGovernanceCodeV1 = (typeof KNOWLEDGE_GOVERNANCE_CODES_V1)[number];

export const MODEL_SAFE_OPAQUE_CITATION_NAMESPACES_V1 = ["warehouse-entry", "controlled-source", "external-registry"] as const;
export type ModelSafeOpaqueCitationNamespaceV1 = (typeof MODEL_SAFE_OPAQUE_CITATION_NAMESPACES_V1)[number];

export interface OpaqueCitationNamespacePolicyV1 {
  namespace: ModelSafeOpaqueCitationNamespaceV1;
  model_facing_allowed: boolean;
  identifier_stability: "stable" | "version_scoped";
  may_contain_backend_id: false;
  default_visibility: "model_safe" | "audit_only";
}

export const OPAQUE_CITATION_NAMESPACE_POLICIES_V1: readonly OpaqueCitationNamespacePolicyV1[] = [
  { namespace: "warehouse-entry", model_facing_allowed: true, identifier_stability: "version_scoped", may_contain_backend_id: false, default_visibility: "model_safe" },
  { namespace: "controlled-source", model_facing_allowed: true, identifier_stability: "stable", may_contain_backend_id: false, default_visibility: "model_safe" },
  { namespace: "external-registry", model_facing_allowed: true, identifier_stability: "stable", may_contain_backend_id: false, default_visibility: "model_safe" },
] as const;

export type KnowledgeCitationV1 =
  | {
      kind: "document_chunk";
      namespace: "document_rag";
      doc_id: SafeIdV1;
      chunk_id: SafeIdV1;
      source_id?: SafeIdV1;
      version?: SafeVersionV1;
    }
  | {
      kind: "structured_entry";
      namespace: "guideline" | "drug_label" | "clinical_rule" | "knowledge_entry";
      source_id: SafeIdV1;
      entry_id: SafeIdV1;
      version?: SafeVersionV1;
    }
  | {
      kind: "governed_fixture";
      fixture_id: SafeIdV1;
      entry_id: SafeIdV1;
      fixture_version: SafeVersionV1;
    }
  | {
      kind: "opaque";
      issuer: typeof KNOWLEDGE_CONTEXT_PRODUCER_V1;
      namespace: ModelSafeOpaqueCitationNamespaceV1;
      opaque_id: SafeIdV1;
    };

export type KnowledgeContextScopeV1 =
  | {
      kind: "single_tenant_case";
      deployment_id: SafeIdV1;
      run_id: SafeIdV1;
      case_id: SafeIdV1;
      stage: KnowledgeContextStageV1;
      snapshot_id?: SafeIdV1;
      patient_scope_hmac?: SafeBase64UrlV1;
    }
  | {
      kind: "tenant_case";
      tenant_id: SafeIdV1;
      workspace_id: SafeIdV1;
      run_id: SafeIdV1;
      case_id: SafeIdV1;
      stage: KnowledgeContextStageV1;
      snapshot_id?: SafeIdV1;
      patient_scope_hmac?: SafeBase64UrlV1;
    }
  | {
      kind: "tenant_workspace";
      tenant_id: SafeIdV1;
      workspace_id: SafeIdV1;
      run_id: SafeIdV1;
      stage: "snapshot";
      snapshot_id: SafeIdV1;
    };

export interface EvidenceGovernanceV1 {
  blocked: boolean;
  visibility: KnowledgeContextVisibilityV1;
  verification_status: KnowledgeVerificationStatusV1;
  retraction_status: KnowledgeRetractionStatusV1;
  allowed_uses: EvidenceAllowedUseV1[];
  policy_status: KnowledgePolicyStatusV1;
  policy_codes: KnowledgeGovernanceCodeV1[];
}

export interface KnowledgeContextItemDigestV1 {
  algorithm: typeof KNOWLEDGE_CONTEXT_DIGEST_ALGORITHM_V1;
  canonicalization: typeof KNOWLEDGE_CONTEXT_DIGEST_CANONICALIZATION_V1;
  value: HexSha256V1;
}

export interface StrictEvidenceBundleInputV1 {
  entry_id: SafeIdV1;
  source_id?: SafeIdV1;
  source_type: SourceType;
  trust_tier: TrustTier;
  freshness: Freshness;
  privacy_class: PrivacyClass;
  evidence_role: EvidenceRole;
  representation: Representation;
  region: Region;
  validity: Validity;
  citation: KnowledgeCitationV1;
  content: string;
  governance: EvidenceGovernanceV1;
  item_digest: KnowledgeContextItemDigestV1;
}

export interface KnowledgeContextArtifactDigestV1 {
  algorithm: typeof KNOWLEDGE_CONTEXT_DIGEST_ALGORITHM_V1;
  canonicalization: typeof KNOWLEDGE_CONTEXT_DIGEST_CANONICALIZATION_V1;
  covers: "artifact_without_digest_and_authenticity";
  value: HexSha256V1;
}

export interface KnowledgeContextArtifactAuthenticityV1 {
  mechanism: typeof KNOWLEDGE_CONTEXT_AUTHENTICITY_MECHANISM_V1;
  key_id: SafeIdV1;
  mac: SafeBase64UrlV1;
}

export type KnowledgeContextReplayV1 = { mode: "one_time" } | { mode: "idempotent"; idempotency_key: SafeIdV1 };

export interface KnowledgeContextArtifactV1 {
  schema_version: typeof KNOWLEDGE_CONTEXT_ARTIFACT_SCHEMA_VERSION_V1;
  producer: typeof KNOWLEDGE_CONTEXT_PRODUCER_V1;
  issuer: typeof KNOWLEDGE_CONTEXT_ISSUER_V1;
  audience: typeof KNOWLEDGE_CONTEXT_AUDIENCE_V1;
  scope: KnowledgeContextScopeV1;
  policy_version: SupportedKnowledgePolicyVersionV1;
  governance_checked_at: Rfc3339UtcV1;
  governance_epoch: SafeVersionV1;
  retraction_policy_version: SupportedRetractionPolicyVersionV1;
  issued_at: Rfc3339UtcV1;
  expires_at: Rfc3339UtcV1;
  replay: KnowledgeContextReplayV1;
  digest: KnowledgeContextArtifactDigestV1;
  authenticity: KnowledgeContextArtifactAuthenticityV1;
  limits_policy: typeof KNOWLEDGE_CONTEXT_LIMITS_POLICY_V1;
  items: StrictEvidenceBundleInputV1[];
  warning_codes: KnowledgeContextWarningCodeV1[];
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface ValidationIssueV1 {
  path: string;
  code: string;
  message: string;
}

export type ValidationResultV1<T> = { ok: true; value: T } | { ok: false; errors: ValidationIssueV1[] };

export const RFC8785_DEPENDENCY_DECISION_V1 = {
  decision: "implemented_without_external_dependency",
  rationale: "@gelato/schemas is a shared contract package; a local JSON-value canonicalizer avoids adding a transitive runtime dependency while golden digest and HMAC vectors lock behavior.",
  scope: "JSON primitives, arrays, and plain objects accepted by JSON.stringify; non-finite numbers and non-JSON values are rejected.",
} as const;

export const KNOWLEDGE_CONTEXT_REF_V1_SCHEMA = {
  type: "string",
  pattern: KNOWLEDGE_CONTEXT_REF_PATTERN_SOURCE_V1,
  minLength: 52,
  maxLength: 52,
} as const;

export const EVIDENCE_GOVERNANCE_V1_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["blocked", "visibility", "verification_status", "retraction_status", "allowed_uses", "policy_status", "policy_codes"],
  properties: {
    blocked: { type: "boolean" },
    visibility: { enum: KNOWLEDGE_CONTEXT_VISIBILITIES_V1 },
    verification_status: { enum: KNOWLEDGE_VERIFICATION_STATUSES_V1 },
    retraction_status: { enum: KNOWLEDGE_RETRACTION_STATUSES_V1 },
    allowed_uses: { type: "array", items: { enum: EVIDENCE_ALLOWED_USES_V1 }, uniqueItems: true },
    policy_status: { enum: KNOWLEDGE_POLICY_STATUSES_V1 },
    policy_codes: { type: "array", items: { enum: KNOWLEDGE_GOVERNANCE_CODES_V1 }, uniqueItems: true },
  },
} as const;

export const KNOWLEDGE_CITATION_V1_SCHEMA = {
  oneOf: [
    { type: "object", additionalProperties: false, required: ["kind", "namespace", "doc_id", "chunk_id"] },
    { type: "object", additionalProperties: false, required: ["kind", "namespace", "source_id", "entry_id"] },
    { type: "object", additionalProperties: false, required: ["kind", "fixture_id", "entry_id", "fixture_version"] },
    { type: "object", additionalProperties: false, required: ["kind", "issuer", "namespace", "opaque_id"] },
  ],
} as const;

export const STRICT_EVIDENCE_BUNDLE_INPUT_V1_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["entry_id", "source_type", "trust_tier", "freshness", "privacy_class", "evidence_role", "representation", "region", "validity", "citation", "content", "governance", "item_digest"],
} as const;

export const KNOWLEDGE_CONTEXT_ARTIFACT_V1_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "producer", "issuer", "audience", "scope", "policy_version", "governance_checked_at", "governance_epoch", "retraction_policy_version", "issued_at", "expires_at", "replay", "digest", "authenticity", "limits_policy", "items", "warning_codes"],
} as const;

const ARTIFACT_KEYS = ["schema_version", "producer", "issuer", "audience", "scope", "policy_version", "governance_checked_at", "governance_epoch", "retraction_policy_version", "issued_at", "expires_at", "replay", "digest", "authenticity", "limits_policy", "items", "warning_codes"] as const;
const ITEM_KEYS = ["entry_id", "source_id", "source_type", "trust_tier", "freshness", "privacy_class", "evidence_role", "representation", "region", "validity", "citation", "content", "governance", "item_digest"] as const;
const GOVERNANCE_KEYS = ["blocked", "visibility", "verification_status", "retraction_status", "allowed_uses", "policy_status", "policy_codes"] as const;
const FRESHNESS_KEYS = ["freshness_sla", "as_of", "storage_mode"] as const;
const DIGEST_KEYS = ["algorithm", "canonicalization", "value"] as const;
const ARTIFACT_DIGEST_KEYS = ["algorithm", "canonicalization", "covers", "value"] as const;
const AUTHENTICITY_KEYS = ["mechanism", "key_id", "mac"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function pushIssue(errors: ValidationIssueV1[], path: string, code: string, message: string): void {
  errors.push({ path, code, message });
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[], path: string, errors: ValidationIssueV1[]): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) pushIssue(errors, `${path}.${key}`, "unexpected_property", "property is not allowed in the v1 model-safe schema");
  }
}

function requireKeys(value: Record<string, unknown>, required: readonly string[], path: string, errors: ValidationIssueV1[]): void {
  for (const key of required) {
    if (!(key in value)) pushIssue(errors, `${path}.${key}`, "missing_property", "required property is missing");
  }
}

function requireRecord(value: unknown, path: string, errors: ValidationIssueV1[]): value is Record<string, unknown> {
  if (!isRecord(value)) {
    pushIssue(errors, path, "invalid_object", "expected a non-array object");
    return false;
  }
  return true;
}

function requireString(value: unknown, path: string, errors: ValidationIssueV1[]): value is string {
  if (typeof value !== "string") {
    pushIssue(errors, path, "invalid_string", "expected string");
    return false;
  }
  return true;
}

function requireBoolean(value: unknown, path: string, errors: ValidationIssueV1[]): value is boolean {
  if (typeof value !== "boolean") {
    pushIssue(errors, path, "invalid_boolean", "expected boolean");
    return false;
  }
  return true;
}

function requireArray(value: unknown, path: string, errors: ValidationIssueV1[]): value is unknown[] {
  if (!Array.isArray(value)) {
    pushIssue(errors, path, "invalid_array", "expected array");
    return false;
  }
  return true;
}

function validatePattern(value: unknown, pattern: RegExp, path: string, code: string, errors: ValidationIssueV1[]): value is string {
  if (!requireString(value, path, errors)) return false;
  if (!pattern.test(value)) {
    pushIssue(errors, path, code, "string does not match the v1 contract pattern");
    return false;
  }
  return true;
}

function validateEnum<T extends string>(value: unknown, allowed: readonly T[], path: string, code: string, errors: ValidationIssueV1[]): value is T {
  if (!requireString(value, path, errors)) return false;
  if (!(allowed as readonly string[]).includes(value)) {
    pushIssue(errors, path, code, `unsupported enum value: ${value}`);
    return false;
  }
  return true;
}

function validateUniqueStringArray<T extends string>(value: unknown, allowed: readonly T[], maxItems: number, path: string, code: string, errors: ValidationIssueV1[]): value is T[] {
  if (!requireArray(value, path, errors)) return false;
  if (value.length > maxItems) pushIssue(errors, path, "too_many_items", `array exceeds v1 maximum of ${maxItems}`);
  const seen = new Set<string>();
  value.forEach((item, index) => {
    if (validateEnum(item, allowed, `${path}[${index}]`, code, errors)) {
      if (seen.has(item)) pushIssue(errors, `${path}[${index}]`, "duplicate_item", "array items must be unique");
      seen.add(item);
    }
  });
  return true;
}

export function isKnowledgeContextRefV1(value: unknown): value is KnowledgeContextRefV1 {
  return typeof value === "string" && KNOWLEDGE_CONTEXT_REF_PATTERN_V1.test(value);
}

export function validateKnowledgeContextRefV1(value: unknown): ValidationResultV1<KnowledgeContextRefV1> {
  const errors: ValidationIssueV1[] = [];
  validatePattern(value, KNOWLEDGE_CONTEXT_REF_PATTERN_V1, "$", "invalid_knowledge_context_ref", errors);
  return errors.length === 0 ? { ok: true, value: value as KnowledgeContextRefV1 } : { ok: false, errors };
}

export function isSafeIdV1(value: unknown): value is SafeIdV1 {
  return typeof value === "string" && SAFE_ID_PATTERN_V1.test(value);
}

export function isSafeVersionV1(value: unknown): value is SafeVersionV1 {
  return typeof value === "string" && SAFE_VERSION_PATTERN_V1.test(value);
}

export function isRfc3339UtcV1(value: unknown): value is Rfc3339UtcV1 {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/.exec(value);
  if (!match) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fractionText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const millisecond = fractionText ? Number(fractionText.slice(0, 3).padEnd(3, "0")) : 0;
  const parsed = new Date(0);
  parsed.setUTCFullYear(year, month - 1, day);
  parsed.setUTCHours(hour, minute, second, millisecond);
  return Number.isFinite(parsed.getTime())
    && parsed.getUTCFullYear() === year
    && parsed.getUTCMonth() === month - 1
    && parsed.getUTCDate() === day
    && parsed.getUTCHours() === hour
    && parsed.getUTCMinutes() === minute
    && parsed.getUTCSeconds() === second
    && parsed.getUTCMilliseconds() === millisecond;
}

export function isIso8601DurationV1(value: unknown): value is string {
  return typeof value === "string" && ISO8601_DURATION_PATTERN_V1.test(value);
}

function validateSafeId(value: unknown, path: string, errors: ValidationIssueV1[]): value is SafeIdV1 {
  return validatePattern(value, SAFE_ID_PATTERN_V1, path, "invalid_safe_id", errors);
}

function validateOptionalSafeId(value: unknown, path: string, errors: ValidationIssueV1[]): value is SafeIdV1 | undefined {
  if (value === undefined) return true;
  return validateSafeId(value, path, errors);
}

function validateSafeVersion(value: unknown, path: string, errors: ValidationIssueV1[]): value is SafeVersionV1 {
  return validatePattern(value, SAFE_VERSION_PATTERN_V1, path, "invalid_safe_version", errors);
}

function validateOptionalSafeVersion(value: unknown, path: string, errors: ValidationIssueV1[]): value is SafeVersionV1 | undefined {
  if (value === undefined) return true;
  return validateSafeVersion(value, path, errors);
}

function validateSafeBase64Url(value: unknown, path: string, errors: ValidationIssueV1[]): value is SafeBase64UrlV1 {
  return validatePattern(value, SAFE_BASE64URL_PATTERN_V1, path, "invalid_base64url", errors);
}

function validateRfc3339Utc(value: unknown, path: string, errors: ValidationIssueV1[]): value is Rfc3339UtcV1 {
  if (!validatePattern(value, RFC3339_UTC_PATTERN_V1, path, "invalid_rfc3339_utc", errors)) return false;
  if (!isRfc3339UtcV1(value)) {
    pushIssue(errors, path, "invalid_rfc3339_utc", "timestamp must be a parseable canonical UTC Z string");
    return false;
  }
  return true;
}

function validateHexSha256(value: unknown, path: string, errors: ValidationIssueV1[]): value is HexSha256V1 {
  return validatePattern(value, HEX_SHA256_PATTERN_V1, path, "invalid_sha256", errors);
}

export function validateKnowledgeCitationV1(value: unknown): ValidationResultV1<KnowledgeCitationV1> {
  const errors: ValidationIssueV1[] = [];
  validateKnowledgeCitationInto(value, "$", errors);
  return errors.length === 0 ? { ok: true, value: value as KnowledgeCitationV1 } : { ok: false, errors };
}

function validateKnowledgeCitationInto(value: unknown, path: string, errors: ValidationIssueV1[]): value is KnowledgeCitationV1 {
  if (!requireRecord(value, path, errors)) return false;
  const kind = value.kind;
  if (kind === "document_chunk") {
    hasOnlyKeys(value, ["kind", "namespace", "doc_id", "chunk_id", "source_id", "version"], path, errors);
    requireKeys(value, ["kind", "namespace", "doc_id", "chunk_id"], path, errors);
    validateEnum(value.namespace, ["document_rag"], `${path}.namespace`, "invalid_citation_namespace", errors);
    validateSafeId(value.doc_id, `${path}.doc_id`, errors);
    validateSafeId(value.chunk_id, `${path}.chunk_id`, errors);
    validateOptionalSafeId(value.source_id, `${path}.source_id`, errors);
    validateOptionalSafeVersion(value.version, `${path}.version`, errors);
    return true;
  }
  if (kind === "structured_entry") {
    hasOnlyKeys(value, ["kind", "namespace", "source_id", "entry_id", "version"], path, errors);
    requireKeys(value, ["kind", "namespace", "source_id", "entry_id"], path, errors);
    validateEnum(value.namespace, ["guideline", "drug_label", "clinical_rule", "knowledge_entry"], `${path}.namespace`, "invalid_citation_namespace", errors);
    validateSafeId(value.source_id, `${path}.source_id`, errors);
    validateSafeId(value.entry_id, `${path}.entry_id`, errors);
    validateOptionalSafeVersion(value.version, `${path}.version`, errors);
    return true;
  }
  if (kind === "governed_fixture") {
    hasOnlyKeys(value, ["kind", "fixture_id", "entry_id", "fixture_version"], path, errors);
    requireKeys(value, ["kind", "fixture_id", "entry_id", "fixture_version"], path, errors);
    validateSafeId(value.fixture_id, `${path}.fixture_id`, errors);
    validateSafeId(value.entry_id, `${path}.entry_id`, errors);
    validateSafeVersion(value.fixture_version, `${path}.fixture_version`, errors);
    return true;
  }
  if (kind === "opaque") {
    hasOnlyKeys(value, ["kind", "issuer", "namespace", "opaque_id"], path, errors);
    requireKeys(value, ["kind", "issuer", "namespace", "opaque_id"], path, errors);
    validateEnum(value.issuer, [KNOWLEDGE_CONTEXT_PRODUCER_V1], `${path}.issuer`, "invalid_citation_issuer", errors);
    validateEnum(value.namespace, MODEL_SAFE_OPAQUE_CITATION_NAMESPACES_V1, `${path}.namespace`, "unregistered_opaque_namespace", errors);
    validateSafeId(value.opaque_id, `${path}.opaque_id`, errors);
    return true;
  }
  pushIssue(errors, `${path}.kind`, "invalid_citation_kind", "unsupported citation kind");
  return false;
}

export function validateEvidenceGovernanceV1(value: unknown): ValidationResultV1<EvidenceGovernanceV1> {
  const errors: ValidationIssueV1[] = [];
  validateEvidenceGovernanceInto(value, "$", errors);
  return errors.length === 0 ? { ok: true, value: value as EvidenceGovernanceV1 } : { ok: false, errors };
}

function validateEvidenceGovernanceInto(value: unknown, path: string, errors: ValidationIssueV1[]): value is EvidenceGovernanceV1 {
  if (!requireRecord(value, path, errors)) return false;
  hasOnlyKeys(value, GOVERNANCE_KEYS, path, errors);
  requireKeys(value, GOVERNANCE_KEYS, path, errors);
  requireBoolean(value.blocked, `${path}.blocked`, errors);
  validateEnum(value.visibility, KNOWLEDGE_CONTEXT_VISIBILITIES_V1, `${path}.visibility`, "invalid_visibility", errors);
  validateEnum(value.verification_status, KNOWLEDGE_VERIFICATION_STATUSES_V1, `${path}.verification_status`, "invalid_verification_status", errors);
  validateEnum(value.retraction_status, KNOWLEDGE_RETRACTION_STATUSES_V1, `${path}.retraction_status`, "invalid_retraction_status", errors);
  validateUniqueStringArray(value.allowed_uses, EVIDENCE_ALLOWED_USES_V1, EVIDENCE_ALLOWED_USES_V1.length, `${path}.allowed_uses`, "invalid_allowed_use", errors);
  validateEnum(value.policy_status, KNOWLEDGE_POLICY_STATUSES_V1, `${path}.policy_status`, "invalid_policy_status", errors);
  validateUniqueStringArray(value.policy_codes, KNOWLEDGE_GOVERNANCE_CODES_V1, KNOWLEDGE_GOVERNANCE_CODES_V1.length, `${path}.policy_codes`, "invalid_policy_code", errors);
  if (value.blocked === true && Array.isArray(value.allowed_uses) && value.allowed_uses.length > 0) {
    pushIssue(errors, `${path}.allowed_uses`, "blocked_item_has_allowed_uses", "blocked governance must not retain allowed uses");
  }
  if ((value.retraction_status === "none_found" || value.retraction_status === "unknown") && value.verification_status !== "unverified") {
    pushIssue(errors, `${path}.verification_status`, "retraction_status_requires_unverified", "none_found/unknown retraction status must map to unverified");
  }
  return true;
}

function validateFreshnessInto(value: unknown, path: string, errors: ValidationIssueV1[]): value is Freshness {
  if (!requireRecord(value, path, errors)) return false;
  hasOnlyKeys(value, FRESHNESS_KEYS, path, errors);
  requireKeys(value, FRESHNESS_KEYS, path, errors);
  if (!requireString(value.freshness_sla, `${path}.freshness_sla`, errors) || !isIso8601DurationV1(value.freshness_sla)) {
    pushIssue(errors, `${path}.freshness_sla`, "invalid_iso8601_duration", "freshness_sla must be an ISO 8601 duration such as P30D or PT24H");
  }
  validateRfc3339Utc(value.as_of, `${path}.as_of`, errors);
  validateEnum(value.storage_mode, STORAGE_MODES, `${path}.storage_mode`, "invalid_storage_mode", errors);
  return true;
}

function validateItemDigestInto(value: unknown, path: string, errors: ValidationIssueV1[]): value is KnowledgeContextItemDigestV1 {
  if (!requireRecord(value, path, errors)) return false;
  hasOnlyKeys(value, DIGEST_KEYS, path, errors);
  requireKeys(value, DIGEST_KEYS, path, errors);
  validateEnum(value.algorithm, [KNOWLEDGE_CONTEXT_DIGEST_ALGORITHM_V1], `${path}.algorithm`, "invalid_digest_algorithm", errors);
  validateEnum(value.canonicalization, [KNOWLEDGE_CONTEXT_DIGEST_CANONICALIZATION_V1], `${path}.canonicalization`, "invalid_canonicalization", errors);
  validateHexSha256(value.value, `${path}.value`, errors);
  return true;
}

function validateArtifactDigestInto(value: unknown, path: string, errors: ValidationIssueV1[]): value is KnowledgeContextArtifactDigestV1 {
  if (!requireRecord(value, path, errors)) return false;
  hasOnlyKeys(value, ARTIFACT_DIGEST_KEYS, path, errors);
  requireKeys(value, ARTIFACT_DIGEST_KEYS, path, errors);
  validateEnum(value.algorithm, [KNOWLEDGE_CONTEXT_DIGEST_ALGORITHM_V1], `${path}.algorithm`, "invalid_digest_algorithm", errors);
  validateEnum(value.canonicalization, [KNOWLEDGE_CONTEXT_DIGEST_CANONICALIZATION_V1], `${path}.canonicalization`, "invalid_canonicalization", errors);
  validateEnum(value.covers, ["artifact_without_digest_and_authenticity"], `${path}.covers`, "invalid_digest_coverage", errors);
  validateHexSha256(value.value, `${path}.value`, errors);
  return true;
}

function validateAuthenticityInto(value: unknown, path: string, errors: ValidationIssueV1[]): value is KnowledgeContextArtifactAuthenticityV1 {
  if (!requireRecord(value, path, errors)) return false;
  hasOnlyKeys(value, AUTHENTICITY_KEYS, path, errors);
  requireKeys(value, AUTHENTICITY_KEYS, path, errors);
  validateEnum(value.mechanism, [KNOWLEDGE_CONTEXT_AUTHENTICITY_MECHANISM_V1], `${path}.mechanism`, "invalid_authenticity_mechanism", errors);
  validateSafeId(value.key_id, `${path}.key_id`, errors);
  validateSafeBase64Url(value.mac, `${path}.mac`, errors);
  return true;
}

export function validateStrictEvidenceBundleInputV1(value: unknown): ValidationResultV1<StrictEvidenceBundleInputV1> {
  const errors: ValidationIssueV1[] = [];
  validateStrictEvidenceBundleInputInto(value, "$", errors);
  return errors.length === 0 ? { ok: true, value: value as StrictEvidenceBundleInputV1 } : { ok: false, errors };
}

function validateStrictEvidenceBundleInputInto(value: unknown, path: string, errors: ValidationIssueV1[]): value is StrictEvidenceBundleInputV1 {
  if (!requireRecord(value, path, errors)) return false;
  hasOnlyKeys(value, ITEM_KEYS, path, errors);
  requireKeys(value, STRICT_EVIDENCE_BUNDLE_INPUT_V1_SCHEMA.required, path, errors);
  validateSafeId(value.entry_id, `${path}.entry_id`, errors);
  validateOptionalSafeId(value.source_id, `${path}.source_id`, errors);
  validateEnum(value.source_type, SOURCE_TYPES, `${path}.source_type`, "invalid_source_type", errors);
  validateEnum(value.trust_tier, TRUST_TIERS, `${path}.trust_tier`, "invalid_trust_tier", errors);
  validateFreshnessInto(value.freshness, `${path}.freshness`, errors);
  validateEnum(value.privacy_class, PRIVACY_CLASSES, `${path}.privacy_class`, "invalid_privacy_class", errors);
  validateEnum(value.evidence_role, EVIDENCE_ROLES, `${path}.evidence_role`, "invalid_evidence_role", errors);
  validateEnum(value.representation, REPRESENTATIONS, `${path}.representation`, "invalid_representation", errors);
  validateEnum(value.region, REGIONS, `${path}.region`, "invalid_region", errors);
  validateEnum(value.validity, VALIDITIES, `${path}.validity`, "invalid_validity", errors);
  validateKnowledgeCitationInto(value.citation, `${path}.citation`, errors);
  if (!requireString(value.content, `${path}.content`, errors) || value.content.length > KNOWLEDGE_CONTEXT_LIMITS_V1.maxItemContentChars) {
    pushIssue(errors, `${path}.content`, "content_too_large", `content exceeds ${KNOWLEDGE_CONTEXT_LIMITS_V1.maxItemContentChars} characters or is not a string`);
  }
  validateEvidenceGovernanceInto(value.governance, `${path}.governance`, errors);
  validateItemDigestInto(value.item_digest, `${path}.item_digest`, errors);
  if (isRecord(value.item_digest) && typeof value.item_digest.value === "string") {
    const actualDigest = computeKnowledgeContextItemDigestV1(value).value;
    if (actualDigest !== value.item_digest.value) pushIssue(errors, `${path}.item_digest.value`, "item_digest_mismatch", "item digest does not match canonical model-safe item body");
  }
  if (value.validity === "blocked") pushIssue(errors, `${path}.validity`, "blocked_item_not_model_safe", "blocked item text must not enter StrictEvidenceBundleInputV1");
  if (value.evidence_role === "candidate_only" && isRecord(value.governance) && Array.isArray(value.governance.allowed_uses) && value.governance.allowed_uses.includes("recommendation_support")) {
    pushIssue(errors, `${path}.governance.allowed_uses`, "candidate_only_recommendation_support", "candidate_only maps to hypothesis generation only");
  }
  return true;
}

function validateScopeInto(value: unknown, path: string, errors: ValidationIssueV1[]): value is KnowledgeContextScopeV1 {
  if (!requireRecord(value, path, errors)) return false;
  const kind = value.kind;
  if (kind === "single_tenant_case") {
    hasOnlyKeys(value, ["kind", "deployment_id", "run_id", "case_id", "stage", "snapshot_id", "patient_scope_hmac"], path, errors);
    requireKeys(value, ["kind", "deployment_id", "run_id", "case_id", "stage"], path, errors);
    validateSafeId(value.deployment_id, `${path}.deployment_id`, errors);
    validateSafeId(value.run_id, `${path}.run_id`, errors);
    validateSafeId(value.case_id, `${path}.case_id`, errors);
    validateEnum(value.stage, KNOWLEDGE_CONTEXT_STAGES_V1, `${path}.stage`, "invalid_stage", errors);
    validateOptionalSafeId(value.snapshot_id, `${path}.snapshot_id`, errors);
    if (value.patient_scope_hmac !== undefined) validateSafeBase64Url(value.patient_scope_hmac, `${path}.patient_scope_hmac`, errors);
    return true;
  }
  if (kind === "tenant_case") {
    hasOnlyKeys(value, ["kind", "tenant_id", "workspace_id", "run_id", "case_id", "stage", "snapshot_id", "patient_scope_hmac"], path, errors);
    requireKeys(value, ["kind", "tenant_id", "workspace_id", "run_id", "case_id", "stage"], path, errors);
    validateSafeId(value.tenant_id, `${path}.tenant_id`, errors);
    validateSafeId(value.workspace_id, `${path}.workspace_id`, errors);
    validateSafeId(value.run_id, `${path}.run_id`, errors);
    validateSafeId(value.case_id, `${path}.case_id`, errors);
    validateEnum(value.stage, KNOWLEDGE_CONTEXT_STAGES_V1, `${path}.stage`, "invalid_stage", errors);
    validateOptionalSafeId(value.snapshot_id, `${path}.snapshot_id`, errors);
    if (value.patient_scope_hmac !== undefined) validateSafeBase64Url(value.patient_scope_hmac, `${path}.patient_scope_hmac`, errors);
    return true;
  }
  if (kind === "tenant_workspace") {
    hasOnlyKeys(value, ["kind", "tenant_id", "workspace_id", "run_id", "stage", "snapshot_id"], path, errors);
    requireKeys(value, ["kind", "tenant_id", "workspace_id", "run_id", "stage", "snapshot_id"], path, errors);
    validateSafeId(value.tenant_id, `${path}.tenant_id`, errors);
    validateSafeId(value.workspace_id, `${path}.workspace_id`, errors);
    validateSafeId(value.run_id, `${path}.run_id`, errors);
    validateEnum(value.stage, ["snapshot"], `${path}.stage`, "invalid_stage", errors);
    validateSafeId(value.snapshot_id, `${path}.snapshot_id`, errors);
    return true;
  }
  pushIssue(errors, `${path}.kind`, "invalid_scope_kind", "unsupported scope kind");
  return false;
}

function validateReplayInto(value: unknown, path: string, errors: ValidationIssueV1[]): value is KnowledgeContextReplayV1 {
  if (!requireRecord(value, path, errors)) return false;
  if (value.mode === "one_time") {
    hasOnlyKeys(value, ["mode"], path, errors);
    return true;
  }
  if (value.mode === "idempotent") {
    hasOnlyKeys(value, ["mode", "idempotency_key"], path, errors);
    requireKeys(value, ["mode", "idempotency_key"], path, errors);
    validateSafeId(value.idempotency_key, `${path}.idempotency_key`, errors);
    return true;
  }
  pushIssue(errors, `${path}.mode`, "invalid_replay_mode", "unsupported replay mode");
  return false;
}

export interface KnowledgeContextArtifactValidationOptionsV1 {
  now?: Rfc3339UtcV1;
  verifyDigest?: boolean;
  hmacKeys?: Readonly<Record<string, string | Uint8Array>>;
}

export function validateKnowledgeContextArtifactV1(value: unknown, options: KnowledgeContextArtifactValidationOptionsV1 = {}): ValidationResultV1<KnowledgeContextArtifactV1> {
  const errors: ValidationIssueV1[] = [];
  if (requireRecord(value, "$", errors)) {
    hasOnlyKeys(value, ARTIFACT_KEYS, "$", errors);
    requireKeys(value, KNOWLEDGE_CONTEXT_ARTIFACT_V1_SCHEMA.required, "$", errors);
    validateEnum(value.schema_version, [KNOWLEDGE_CONTEXT_ARTIFACT_SCHEMA_VERSION_V1], "$.schema_version", "invalid_schema_version", errors);
    validateEnum(value.producer, [KNOWLEDGE_CONTEXT_PRODUCER_V1], "$.producer", "invalid_producer", errors);
    validateEnum(value.issuer, [KNOWLEDGE_CONTEXT_ISSUER_V1], "$.issuer", "invalid_issuer", errors);
    validateEnum(value.audience, [KNOWLEDGE_CONTEXT_AUDIENCE_V1], "$.audience", "invalid_audience", errors);
    validateScopeInto(value.scope, "$.scope", errors);
    validateEnum(value.policy_version, [SUPPORTED_KNOWLEDGE_POLICY_VERSION_V1], "$.policy_version", "invalid_policy_version", errors);
    validateRfc3339Utc(value.governance_checked_at, "$.governance_checked_at", errors);
    validateSafeVersion(value.governance_epoch, "$.governance_epoch", errors);
    validateEnum(value.retraction_policy_version, [SUPPORTED_RETRACTION_POLICY_VERSION_V1], "$.retraction_policy_version", "invalid_retraction_policy_version", errors);
    validateRfc3339Utc(value.issued_at, "$.issued_at", errors);
    validateRfc3339Utc(value.expires_at, "$.expires_at", errors);
    validateReplayInto(value.replay, "$.replay", errors);
    validateArtifactDigestInto(value.digest, "$.digest", errors);
    validateAuthenticityInto(value.authenticity, "$.authenticity", errors);
    validateEnum(value.limits_policy, [KNOWLEDGE_CONTEXT_LIMITS_POLICY_V1], "$.limits_policy", "invalid_limits_policy", errors);
    if (requireArray(value.items, "$.items", errors)) {
      if (value.items.length > KNOWLEDGE_CONTEXT_LIMITS_V1.maxItems) pushIssue(errors, "$.items", "too_many_items", `items exceeds maxItems ${KNOWLEDGE_CONTEXT_LIMITS_V1.maxItems}`);
      value.items.forEach((item, index) => validateStrictEvidenceBundleInputInto(item, `$.items[${index}]`, errors));
    }
    validateUniqueStringArray(value.warning_codes, KNOWLEDGE_CONTEXT_WARNING_CODES_V1, KNOWLEDGE_CONTEXT_LIMITS_V1.maxWarningCodes, "$.warning_codes", "invalid_warning_code", errors);
    validateArtifactTimes(value, errors, options.now);
    try {
      const canonicalBytes = Buffer.byteLength(canonicalizeRfc8785(artifactBodyForDigestV1(value)), "utf8");
      if (canonicalBytes > KNOWLEDGE_CONTEXT_LIMITS_V1.maxTotalCanonicalBytes) pushIssue(errors, "$", "artifact_too_large", `canonical artifact body exceeds ${KNOWLEDGE_CONTEXT_LIMITS_V1.maxTotalCanonicalBytes} bytes`);
    } catch (error) {
      pushIssue(errors, "$", "invalid_canonical_json", error instanceof Error ? error.message : "artifact body cannot be canonicalized");
    }
    if (options.verifyDigest !== false && isRecord(value.digest) && typeof value.digest.value === "string") {
      const actualDigest = computeKnowledgeContextArtifactDigestV1(value).value;
      if (actualDigest !== value.digest.value) pushIssue(errors, "$.digest.value", "digest_mismatch", "artifact digest does not match canonical artifact body");
    }
    if (options.hmacKeys && isRecord(value.authenticity) && typeof value.authenticity.key_id === "string" && typeof value.authenticity.mac === "string") {
      const key = options.hmacKeys[value.authenticity.key_id];
      if (!key) {
        pushIssue(errors, "$.authenticity.key_id", "unknown_hmac_key", "no active HMAC key is available for this key_id");
      } else {
        const actualMac = computeKnowledgeContextArtifactMacV1(value, value.authenticity.key_id, key);
        if (!constantTimeEqualBase64Url(actualMac, value.authenticity.mac)) pushIssue(errors, "$.authenticity.mac", "mac_mismatch", "artifact HMAC does not match canonical artifact body");
      }
    }
  }
  return errors.length === 0 ? { ok: true, value: value as KnowledgeContextArtifactV1 } : { ok: false, errors };
}

function validateArtifactTimes(value: Record<string, unknown>, errors: ValidationIssueV1[], nowValue: Rfc3339UtcV1 | undefined): void {
  if (typeof value.governance_checked_at !== "string" || typeof value.issued_at !== "string" || typeof value.expires_at !== "string") return;
  const governanceCheckedAt = Date.parse(value.governance_checked_at);
  const issuedAt = Date.parse(value.issued_at);
  const expiresAt = Date.parse(value.expires_at);
  const skewMs = KNOWLEDGE_CONTEXT_LIMITS_V1.allowedClockSkewSeconds * 1000;
  const ttlMs = KNOWLEDGE_CONTEXT_LIMITS_V1.maxTtlSeconds * 1000;
  if (Number.isFinite(governanceCheckedAt) && Number.isFinite(issuedAt) && governanceCheckedAt > issuedAt + skewMs) pushIssue(errors, "$.governance_checked_at", "governance_checked_after_issue_skew", "governance_checked_at exceeds issued_at plus allowed skew");
  if (Number.isFinite(expiresAt) && Number.isFinite(issuedAt)) {
    if (expiresAt <= issuedAt) pushIssue(errors, "$.expires_at", "expires_not_after_issue", "expires_at must be after issued_at");
    if (expiresAt - issuedAt > ttlMs) pushIssue(errors, "$.expires_at", "ttl_too_long", `expires_at - issued_at exceeds ${KNOWLEDGE_CONTEXT_LIMITS_V1.maxTtlSeconds} seconds`);
  }
  if (nowValue !== undefined && isRfc3339UtcV1(nowValue) && Number.isFinite(issuedAt) && Number.isFinite(expiresAt)) {
    const now = Date.parse(nowValue);
    if (issuedAt > now + skewMs) pushIssue(errors, "$.issued_at", "issued_in_future", "issued_at exceeds now plus allowed skew");
    if (now > expiresAt + skewMs) pushIssue(errors, "$.expires_at", "artifact_expired", "now exceeds expires_at plus allowed skew");
  }
}

export function canonicalizeRfc8785(value: unknown): string {
  return canonicalizeJsonV1(value);
}

export function sha256HexRfc8785(value: unknown): HexSha256V1 {
  return sha256HexCanonicalJsonV1(value) as HexSha256V1;
}

export function artifactBodyForDigestV1(artifact: Partial<KnowledgeContextArtifactV1> | Record<string, unknown>): Record<string, unknown> {
  const source = artifact as Record<string, unknown>;
  const { digest: _digest, authenticity: _authenticity, ...body } = source;
  return body;
}

export function computeKnowledgeContextArtifactDigestV1(artifact: Partial<KnowledgeContextArtifactV1> | Record<string, unknown>): KnowledgeContextArtifactDigestV1 {
  return {
    algorithm: KNOWLEDGE_CONTEXT_DIGEST_ALGORITHM_V1,
    canonicalization: KNOWLEDGE_CONTEXT_DIGEST_CANONICALIZATION_V1,
    covers: "artifact_without_digest_and_authenticity",
    value: sha256HexRfc8785(artifactBodyForDigestV1(artifact)),
  };
}

export function computeKnowledgeContextItemDigestV1(item: Partial<StrictEvidenceBundleInputV1> | Record<string, unknown>): KnowledgeContextItemDigestV1 {
  const source = item as Record<string, unknown>;
  const { item_digest: _itemDigest, ...body } = source;
  return {
    algorithm: KNOWLEDGE_CONTEXT_DIGEST_ALGORITHM_V1,
    canonicalization: KNOWLEDGE_CONTEXT_DIGEST_CANONICALIZATION_V1,
    value: sha256HexRfc8785(body),
  };
}

export function hmacInputForKnowledgeContextArtifactV1(artifact: Partial<KnowledgeContextArtifactV1> | Record<string, unknown>, keyId: SafeIdV1): string {
  return `${KNOWLEDGE_CONTEXT_HMAC_DOMAIN_SEPARATOR_V1}${keyId}${canonicalizeRfc8785(artifactBodyForDigestV1(artifact))}`;
}

export function computeKnowledgeContextArtifactMacV1(artifact: Partial<KnowledgeContextArtifactV1> | Record<string, unknown>, keyId: SafeIdV1, key: string | Uint8Array): SafeBase64UrlV1 {
  return createHmac("sha256", key).update(hmacInputForKnowledgeContextArtifactV1(artifact, keyId), "utf8").digest("base64url") as SafeBase64UrlV1;
}

export function constantTimeEqualBase64Url(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  if (leftBytes.length !== rightBytes.length) return false;
  return timingSafeEqual(leftBytes, rightBytes);
}

export function verificationStatusForRetractionStatusV1(status: KnowledgeRetractionStatusV1): KnowledgeVerificationStatusV1 {
  if (status === "not_applicable") return "not_applicable";
  return "unverified";
}

export function intersectAllowedUsesV1(...sets: readonly EvidenceAllowedUseV1[][]): EvidenceAllowedUseV1[] {
  if (sets.length === 0) return [];
  return EVIDENCE_ALLOWED_USES_V1.filter((use) => sets.every((set) => set.includes(use)));
}

export type KnowledgeContextFreshnessStatusV1 = "fresh" | "stale" | "unknown";
export type KnowledgeContextFinalSupportV1 = "stage_allowed_recommendation_support" | "reference_only" | "unverified_reference_only" | "hard_excluded";

export interface KnowledgeContextSupportDecisionInputV1 {
  freshness_status: KnowledgeContextFreshnessStatusV1;
  retraction_status: KnowledgeRetractionStatusV1;
  representation: Representation;
  source_type: SourceType;
  governance: EvidenceGovernanceV1;
  stage_allowed_uses?: EvidenceAllowedUseV1[];
  runtime_allowed_uses?: EvidenceAllowedUseV1[];
  evidence_policy_allowed_uses?: EvidenceAllowedUseV1[];
}

export interface KnowledgeContextSupportDecisionV1 {
  final_support: KnowledgeContextFinalSupportV1;
  allowed_uses: EvidenceAllowedUseV1[];
  visibility: KnowledgeContextVisibilityV1;
  policy_codes: KnowledgeGovernanceCodeV1[];
}

export function decideKnowledgeContextSupportV1(input: KnowledgeContextSupportDecisionInputV1): KnowledgeContextSupportDecisionV1 {
  const policyCodes = new Set<KnowledgeGovernanceCodeV1>(input.governance.policy_codes);
  if (input.governance.blocked || input.governance.policy_status === "blocked" || input.retraction_status === "retracted" || input.retraction_status === "withdrawn") {
    policyCodes.add(input.retraction_status === "retracted" || input.retraction_status === "withdrawn" ? "blocked_by_retraction" : "blocked_by_policy");
    return { final_support: "hard_excluded", allowed_uses: [], visibility: "excluded", policy_codes: [...policyCodes] };
  }

  let allowedUses = input.governance.allowed_uses.slice();
  const intersections = [input.stage_allowed_uses, input.runtime_allowed_uses, input.evidence_policy_allowed_uses].filter((set): set is EvidenceAllowedUseV1[] => Array.isArray(set));
  if (intersections.length > 0) {
    allowedUses = intersectAllowedUsesV1(allowedUses, ...intersections);
    policyCodes.add("allowed_use_downgraded");
  }

  const documentLike = input.representation === "document_rag" || input.source_type === "literature" || input.source_type === "document";
  if (documentLike) {
    allowedUses = allowedUses.filter((use) => use !== "recommendation_support");
    policyCodes.add("document_reference_only");
  }
  if (input.freshness_status === "stale" || input.freshness_status === "unknown") {
    allowedUses = allowedUses.filter((use) => use !== "recommendation_support");
    policyCodes.add(input.freshness_status === "stale" ? "freshness_stale_unverified" : "freshness_unknown_unverified");
    return { final_support: "unverified_reference_only", allowed_uses: allowedUses, visibility: input.governance.visibility === "model_safe" ? "audit_only" : input.governance.visibility, policy_codes: [...policyCodes] };
  }
  if (input.retraction_status === "none_found" || input.retraction_status === "unknown") {
    allowedUses = allowedUses.filter((use) => use !== "recommendation_support");
    policyCodes.add("retraction_unknown_unverified");
    return { final_support: "unverified_reference_only", allowed_uses: allowedUses, visibility: input.governance.visibility === "model_safe" ? "audit_only" : input.governance.visibility, policy_codes: [...policyCodes] };
  }
  if (allowedUses.includes("recommendation_support")) {
    return { final_support: "stage_allowed_recommendation_support", allowed_uses: allowedUses, visibility: input.governance.visibility, policy_codes: [...policyCodes] };
  }
  return { final_support: "reference_only", allowed_uses: allowedUses, visibility: input.governance.visibility, policy_codes: [...policyCodes] };
}
