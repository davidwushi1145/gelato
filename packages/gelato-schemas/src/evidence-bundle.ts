import type { EvidenceRole, Freshness, PrivacyClass, Provenance, Region, Representation, SourceType, TrustTier, Validity } from "./knowledge-entry.ts";
import {
  ONCOLOOP_CANONICAL_JSON_VERSION_V1,
  ONCOLOOP_DIGEST_ALGORITHM_V1,
  canonicalizeJsonV1,
  sha256DigestCanonicalJsonV1,
  sha256HexCanonicalJsonV1,
  type DigestDomainV1,
  type PrefixedSha256DigestV1,
} from "./canonical-json.ts";
import { validateStrictEvidenceBundleInputV1, type StrictEvidenceBundleInputV1 } from "./knowledge-context.ts";

export interface Citation {
  citation: string;
  source_id?: string;
  entry_id?: string;
  knowledge_id?: string;
  chunk_id?: string;
}

export interface EvidenceBundleInput {
  entry_id: string;
  source_id?: string;
  source_type: SourceType;
  trust_tier: TrustTier;
  freshness: Freshness;
  privacy_class: PrivacyClass;
  evidence_role: EvidenceRole;
  representation: Representation;
  region: Region;
  validity: Validity;
  citation: string;
  content: string;
  provenance: Provenance;
  score?: number | null;
  metadata?: Record<string, unknown>;
}

export const EVIDENCE_BUNDLE_ARTIFACT_SCHEMA_VERSION_V1 = "evidence_bundle_artifact.v1" as const;
export const EVIDENCE_BUNDLE_REF_PREFIX_V1 = "evbundle_v1_" as const;
export const EVIDENCE_BUNDLE_ID_PREFIX_V1 = "evidence_bundle_v1_" as const;

export type EvidenceBundleRefV1 = `${typeof EVIDENCE_BUNDLE_REF_PREFIX_V1}${string}`;
export type EvidenceBundleIdV1 = `${typeof EVIDENCE_BUNDLE_ID_PREFIX_V1}${string}`;
export type EvidenceBundleDigestV1 = PrefixedSha256DigestV1;

export interface EvidenceBundleArtifactIdentityV1 {
  readonly evidence_bundle_id: EvidenceBundleIdV1;
  readonly evidence_bundle_ref: EvidenceBundleRefV1;
  readonly evidence_bundle_digest: EvidenceBundleDigestV1;
}

export interface EvidenceBundleArtifactV1<TBundle = unknown> extends EvidenceBundleArtifactIdentityV1 {
  readonly schema_version: typeof EVIDENCE_BUNDLE_ARTIFACT_SCHEMA_VERSION_V1;
  readonly bundle: TBundle;
  readonly digest_domain: DigestDomainV1;
  readonly resolver_attestation: {
    readonly resolved_by: "trusted_host";
    readonly evidence_bundle_ref: EvidenceBundleRefV1;
    readonly evidence_bundle_digest: EvidenceBundleDigestV1;
  };
}

export type EvidenceBundleArtifactInputBoundaryV1 = "trusted_host_closure" | "caller_json";

export interface EvidenceBundleArtifactValidationIssueV1 {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export type EvidenceBundleArtifactValidationResultV1<TBundle = unknown> =
  | { readonly ok: true; readonly value: EvidenceBundleArtifactV1<TBundle> }
  | { readonly ok: false; readonly errors: EvidenceBundleArtifactValidationIssueV1[] };

const EVIDENCE_BUNDLE_IDENTITY_FIELDS_V1 = new Set(["evidence_bundle_id", "evidence_bundle_ref", "evidence_bundle_digest", "evidence_bundle_artifact", "resolver_attestation"]);

export const EVIDENCE_BUNDLE_DIGEST_DOMAIN_V1: DigestDomainV1 = {
  domain: "evidence_bundle",
  schema_version: EVIDENCE_BUNDLE_ARTIFACT_SCHEMA_VERSION_V1,
  canonicalization: ONCOLOOP_CANONICAL_JSON_VERSION_V1,
  digest_algorithm: ONCOLOOP_DIGEST_ALGORITHM_V1,
  excluded_fields: ["evidence_bundle_id", "evidence_bundle_ref", "evidence_bundle_digest", "evidence_bundle_artifact", "resolver_attestation"],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function evidenceBundleBodyForDigestV1(bundle: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(bundle).filter(([key, value]) => value !== undefined && !EVIDENCE_BUNDLE_IDENTITY_FIELDS_V1.has(key)));
}

export function computeEvidenceBundleDigestV1(bundle: Record<string, unknown>): EvidenceBundleDigestV1 {
  return sha256DigestCanonicalJsonV1({
    digest_domain: EVIDENCE_BUNDLE_DIGEST_DOMAIN_V1,
    bundle: evidenceBundleBodyForDigestV1(bundle),
  }) as EvidenceBundleDigestV1;
}

export function computeEvidenceBundleArtifactIdentityV1(bundle: Record<string, unknown>): EvidenceBundleArtifactIdentityV1 {
  const digest = computeEvidenceBundleDigestV1(bundle);
  const hex = digest.slice("sha256:".length);
  return {
    evidence_bundle_id: `${EVIDENCE_BUNDLE_ID_PREFIX_V1}${hex.slice(0, 32)}`,
    evidence_bundle_ref: `${EVIDENCE_BUNDLE_REF_PREFIX_V1}${hex.slice(0, 43)}`,
    evidence_bundle_digest: digest,
  };
}

export function createEvidenceBundleArtifactV1<TBundle extends Record<string, unknown>>(bundle: TBundle): EvidenceBundleArtifactV1<TBundle> {
  const identity = computeEvidenceBundleArtifactIdentityV1(bundle);
  return {
    schema_version: EVIDENCE_BUNDLE_ARTIFACT_SCHEMA_VERSION_V1,
    ...identity,
    bundle,
    digest_domain: EVIDENCE_BUNDLE_DIGEST_DOMAIN_V1,
    resolver_attestation: {
      resolved_by: "trusted_host",
      evidence_bundle_ref: identity.evidence_bundle_ref,
      evidence_bundle_digest: identity.evidence_bundle_digest,
    },
  };
}

export function validateTrustedEvidenceBundleArtifactV1<TBundle = unknown>(
  artifact: unknown,
  options: { readonly inputBoundary: EvidenceBundleArtifactInputBoundaryV1 },
): EvidenceBundleArtifactValidationResultV1<TBundle> {
  const errors: EvidenceBundleArtifactValidationIssueV1[] = [];
  if (options.inputBoundary !== "trusted_host_closure") {
    errors.push({
      path: "$",
      code: "untrusted_evidence_bundle_artifact_boundary",
      message: "caller-submitted evidence bundle artifact identity is not trusted in production",
    });
  }
  if (!isRecord(artifact)) {
    errors.push({ path: "$", code: "expected_object", message: "artifact must be an object" });
    return { ok: false, errors };
  }
  if (!isRecord(artifact.bundle)) errors.push({ path: "$.bundle", code: "expected_bundle_object", message: "artifact.bundle must be an object" });
  if (artifact.schema_version !== EVIDENCE_BUNDLE_ARTIFACT_SCHEMA_VERSION_V1) errors.push({ path: "$.schema_version", code: "invalid_schema_version", message: "unsupported evidence bundle artifact schema version" });
  if (typeof artifact.evidence_bundle_id !== "string" || !artifact.evidence_bundle_id.startsWith(EVIDENCE_BUNDLE_ID_PREFIX_V1)) errors.push({ path: "$.evidence_bundle_id", code: "invalid_evidence_bundle_id", message: "invalid evidence bundle id" });
  if (typeof artifact.evidence_bundle_ref !== "string" || !artifact.evidence_bundle_ref.startsWith(EVIDENCE_BUNDLE_REF_PREFIX_V1)) errors.push({ path: "$.evidence_bundle_ref", code: "invalid_evidence_bundle_ref", message: "invalid evidence bundle ref" });
  if (typeof artifact.evidence_bundle_digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(artifact.evidence_bundle_digest)) errors.push({ path: "$.evidence_bundle_digest", code: "invalid_evidence_bundle_digest", message: "invalid evidence bundle digest" });
  if (canonicalizeJsonV1(artifact.digest_domain) !== canonicalizeJsonV1(EVIDENCE_BUNDLE_DIGEST_DOMAIN_V1)) errors.push({ path: "$.digest_domain", code: "invalid_digest_domain", message: "artifact digest domain must match evidence bundle v1 domain" });
  const attestation = artifact.resolver_attestation;
  if (!isRecord(attestation)) {
    errors.push({ path: "$.resolver_attestation", code: "invalid_resolver_attestation", message: "resolver attestation must be an object" });
  } else {
    if (attestation.resolved_by !== "trusted_host") errors.push({ path: "$.resolver_attestation.resolved_by", code: "invalid_resolved_by", message: "resolver attestation must be produced by trusted_host" });
    if (attestation.evidence_bundle_ref !== artifact.evidence_bundle_ref) errors.push({ path: "$.resolver_attestation.evidence_bundle_ref", code: "attestation_ref_mismatch", message: "attestation ref must match artifact ref" });
    if (attestation.evidence_bundle_digest !== artifact.evidence_bundle_digest) errors.push({ path: "$.resolver_attestation.evidence_bundle_digest", code: "attestation_digest_mismatch", message: "attestation digest must match artifact digest" });
  }
  if (isRecord(artifact.bundle) && typeof artifact.evidence_bundle_digest === "string") {
    const actualIdentity = computeEvidenceBundleArtifactIdentityV1(artifact.bundle);
    if (actualIdentity.evidence_bundle_digest !== artifact.evidence_bundle_digest) errors.push({ path: "$.evidence_bundle_digest", code: "digest_mismatch", message: "artifact digest does not match canonical bundle body" });
    if (actualIdentity.evidence_bundle_id !== artifact.evidence_bundle_id) errors.push({ path: "$.evidence_bundle_id", code: "identity_id_mismatch", message: "artifact id does not match canonical bundle body" });
    if (actualIdentity.evidence_bundle_ref !== artifact.evidence_bundle_ref) errors.push({ path: "$.evidence_bundle_ref", code: "identity_ref_mismatch", message: "artifact ref does not match canonical bundle body" });
  }
  return errors.length === 0 ? { ok: true, value: artifact as unknown as EvidenceBundleArtifactV1<TBundle> } : { ok: false, errors };
}

export function canonicalEvidenceBundleArtifactBodyV1(bundle: Record<string, unknown>): string {
  return canonicalizeJsonV1({
    digest_domain: EVIDENCE_BUNDLE_DIGEST_DOMAIN_V1,
    bundle: evidenceBundleBodyForDigestV1(bundle),
  });
}

export function evidenceBundleArtifactHexDigestV1(bundle: Record<string, unknown>): string {
  return sha256HexCanonicalJsonV1({
    digest_domain: EVIDENCE_BUNDLE_DIGEST_DOMAIN_V1,
    bundle: evidenceBundleBodyForDigestV1(bundle),
  });
}

export const EVIDENCE_BUNDLE_CONTAINER_SCHEMA_VERSION_V2 = "evidence_bundle_container.v2" as const;
export const CASE_EVENT_EVIDENCE_SCHEMA_VERSION_V1 = "case_event_evidence.v1" as const;
export const CASE_EVENT_ALLOWED_USES_SCHEMA_VERSION_V1 = "case_event_allowed_uses.v1" as const;
export const CASE_EVENT_ALLOWED_USE_VALUES_V1 = ["patient_context", "recommendation_support"] as const;

export const CASE_EVENT_EVIDENCE_DIGEST_DOMAIN_V1 = {
  domain: "oncoloop.case_event_evidence",
  schema_version: CASE_EVENT_EVIDENCE_SCHEMA_VERSION_V1,
  canonicalization: ONCOLOOP_CANONICAL_JSON_VERSION_V1,
  digest_algorithm: ONCOLOOP_DIGEST_ALGORITHM_V1,
  excluded_fields: ["item_digest"],
} as const;

export const CASE_EVENT_CANONICAL_ID_DOMAIN_V1 = {
  domain: "oncoloop.case_event_evidence_id",
  schema_version: CASE_EVENT_EVIDENCE_SCHEMA_VERSION_V1,
  canonicalization: ONCOLOOP_CANONICAL_JSON_VERSION_V1,
  digest_algorithm: ONCOLOOP_DIGEST_ALGORITHM_V1,
  excluded_fields: [],
} as const;

export type CaseEventAllowedUseV1 = (typeof CASE_EVENT_ALLOWED_USE_VALUES_V1)[number];
export type CaseEventDispositionV1 = "included" | "excluded";
export type EvidenceBundleCanonicalBranchV2 = "knowledge" | "case_events";
export type CaseEventCanonicalIdV1 = `caseevent_v1_${string}`;

export interface CaseEventAllowedUsesV1 {
  readonly schema_version: typeof CASE_EVENT_ALLOWED_USES_SCHEMA_VERSION_V1;
  readonly values: readonly CaseEventAllowedUseV1[];
}

export interface CanonicalCaseEventSemanticFeatureV1 {
  readonly domain: "medication";
  readonly concept_system: "ATC";
  readonly vocab_id?: number | string;
  readonly vocab_token: string;
  readonly feature_count: number;
  readonly presence: boolean;
  readonly source_event_count: number;
  readonly unknown_bucket_applied: boolean;
}

export interface CanonicalClinicalEventSourceV1 {
  readonly case_id: string;
  readonly landmark_id: string;
  readonly event_ref: string;
  readonly event_index: number;
  readonly relative_time: string;
  readonly seconds_from_landmark?: number | null;
  readonly source_event_table: string;
  readonly domain: string;
  readonly domain_decision: string;
  readonly model_facing_allowed: boolean;
  readonly report_only: boolean;
  readonly blocked_reason?: string | null;
  readonly unsupported_reason?: string | null;
  readonly payload_summary: string;
  readonly audit_note?: string | null;
  readonly model_facing_semantics: readonly CanonicalCaseEventSemanticFeatureV1[];
}

export interface CanonicalCaseEventEvidenceV1 {
  readonly schema_version: typeof CASE_EVENT_EVIDENCE_SCHEMA_VERSION_V1;
  readonly canonical_id: CaseEventCanonicalIdV1;
  readonly branch: "case_events";
  readonly disposition: CaseEventDispositionV1;
  readonly legacy_index: number;
  readonly case_id: string;
  readonly event_ref: string;
  readonly source_authority: string;
  readonly canonical_citation: string;
  readonly policy_status: "model_facing" | "audit_only" | "report_only" | "blocked";
  readonly allowed_uses: CaseEventAllowedUsesV1;
  readonly original_event: CanonicalClinicalEventSourceV1;
  readonly item_digest: PrefixedSha256DigestV1;
}

export interface EvidenceBundleLegacyItemV2 {
  readonly source_type: string;
  readonly case_id?: string | null;
  readonly event_ref?: string | null;
  readonly doc_id?: string | null;
  readonly chunk_id?: string | null;
  readonly text: string;
  readonly score?: number | null;
  readonly policy_status: string;
  readonly citation: string;
  readonly metadata: object;
}

export interface EvidenceBundleLegacyExcludedItemV2 {
  readonly source_type: string;
  readonly case_id?: string | null;
  readonly event_ref?: string | null;
  readonly doc_id?: string | null;
  readonly chunk_id?: string | null;
  readonly policy_status: string;
  readonly citation: string;
  readonly reason: string;
}

export interface EvidenceBundleProjectionBindingV2 {
  readonly disposition: CaseEventDispositionV1;
  readonly index: number;
  readonly branch: EvidenceBundleCanonicalBranchV2;
  readonly canonical_id: string;
}

export interface EvidenceBundleContainerV2 {
  readonly schema_version: typeof EVIDENCE_BUNDLE_CONTAINER_SCHEMA_VERSION_V2;
  readonly query: string;
  readonly case_id: string | null;
  readonly items: readonly EvidenceBundleLegacyItemV2[];
  readonly excluded_items: readonly EvidenceBundleLegacyExcludedItemV2[];
  readonly warnings: readonly string[];
  readonly policy_summary: Readonly<Record<string, unknown>>;
  readonly canonical: {
    readonly knowledge: { readonly included: readonly StrictEvidenceBundleInputV1[]; readonly excluded: readonly StrictEvidenceBundleInputV1[] };
    readonly case_events: { readonly included: readonly CanonicalCaseEventEvidenceV1[]; readonly excluded: readonly CanonicalCaseEventEvidenceV1[] };
  };
  readonly projection: readonly EvidenceBundleProjectionBindingV2[];
}

export interface EvidenceBundleContainerValidationIssueV2 {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export type EvidenceBundleContainerValidationResultV2 =
  | { readonly ok: true; readonly value: EvidenceBundleContainerV2 }
  | { readonly ok: false; readonly errors: readonly EvidenceBundleContainerValidationIssueV2[] };

export type CanonicalCaseEventEvidenceValidationResultV1 =
  | { readonly ok: true; readonly value: CanonicalCaseEventEvidenceV1 }
  | { readonly ok: false; readonly errors: readonly EvidenceBundleContainerValidationIssueV2[] };

const CASE_ROW_KEYS = ["schema_version", "canonical_id", "branch", "disposition", "legacy_index", "case_id", "event_ref", "source_authority", "canonical_citation", "policy_status", "allowed_uses", "original_event", "item_digest"] as const;
const ORIGINAL_EVENT_KEYS = ["case_id", "landmark_id", "event_ref", "event_index", "relative_time", "seconds_from_landmark", "source_event_table", "domain", "domain_decision", "model_facing_allowed", "report_only", "blocked_reason", "unsupported_reason", "payload_summary", "audit_note", "model_facing_semantics"] as const;
const SEMANTIC_FEATURE_KEYS = ["domain", "concept_system", "vocab_id", "vocab_token", "feature_count", "presence", "source_event_count", "unknown_bucket_applied"] as const;
const CONTAINER_KEYS = ["schema_version", "query", "case_id", "items", "excluded_items", "warnings", "policy_summary", "canonical", "projection"] as const;
const LEGACY_ITEM_KEYS = ["source_type", "case_id", "event_ref", "doc_id", "chunk_id", "text", "score", "policy_status", "citation", "metadata"] as const;
const LEGACY_EXCLUDED_ITEM_KEYS = ["source_type", "case_id", "event_ref", "doc_id", "chunk_id", "policy_status", "citation", "reason"] as const;

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function issue(errors: EvidenceBundleContainerValidationIssueV2[], path: string, code: string, message: string): void {
  errors.push({ path, code, message });
}

export function computeCaseEventCanonicalIdV1(identity: { readonly case_id: string; readonly event_ref: string; readonly source_authority: string }): CaseEventCanonicalIdV1 {
  const digest = sha256DigestCanonicalJsonV1({ digest_domain: CASE_EVENT_CANONICAL_ID_DOMAIN_V1, identity });
  return `caseevent_v1_${digest.slice("sha256:".length)}`;
}

export function caseEventEvidenceBodyForDigestV1(row: Record<string, unknown>): Record<string, unknown> {
  const { item_digest: _itemDigest, ...body } = row;
  return body;
}

export function computeCaseEventEvidenceItemDigestV1(row: Record<string, unknown>): PrefixedSha256DigestV1 {
  return sha256DigestCanonicalJsonV1({
    digest_domain: CASE_EVENT_EVIDENCE_DIGEST_DOMAIN_V1,
    item: caseEventEvidenceBodyForDigestV1(row),
  });
}

export function canonicalKnowledgeEvidenceIdV2(row: StrictEvidenceBundleInputV1): string {
  return `knowledge_v1_${row.item_digest.value}`;
}

export function validateCanonicalCaseEventEvidenceV1(value: unknown): CanonicalCaseEventEvidenceValidationResultV1 {
  const errors: EvidenceBundleContainerValidationIssueV2[] = [];
  if (!isRecord(value)) return { ok: false, errors: [{ path: "$", code: "case_event_expected_object", message: "case event evidence must be an object" }] };
  if (!exactKeys(value, CASE_ROW_KEYS) || CASE_ROW_KEYS.some((key) => !(key in value))) issue(errors, "$", "case_event_invalid_fields", "case event evidence fields must be exact");
  if (value.schema_version !== CASE_EVENT_EVIDENCE_SCHEMA_VERSION_V1) issue(errors, "$.schema_version", "case_event_schema_version_invalid", "invalid case event schema version");
  if (value.branch !== "case_events") issue(errors, "$.branch", "case_event_branch_invalid", "case event branch must be case_events");
  if (value.disposition !== "included" && value.disposition !== "excluded") issue(errors, "$.disposition", "case_event_disposition_invalid", "invalid case event disposition");
  if (!Number.isSafeInteger(value.legacy_index) || (value.legacy_index as number) < 0) issue(errors, "$.legacy_index", "case_event_legacy_index_invalid", "legacy index must be a non-negative integer");
  for (const field of ["case_id", "event_ref", "source_authority", "canonical_citation"] as const) if (typeof value[field] !== "string" || value[field].length === 0) issue(errors, `$.${field}`, `case_event_${field}_invalid`, `${field} must be non-empty`);
  if (!["model_facing", "audit_only", "report_only", "blocked"].includes(value.policy_status as string)) issue(errors, "$.policy_status", "case_event_policy_status_invalid", "invalid case event policy status");
  if (!isRecord(value.allowed_uses) || !exactKeys(value.allowed_uses, ["schema_version", "values"]) || value.allowed_uses.schema_version !== CASE_EVENT_ALLOWED_USES_SCHEMA_VERSION_V1 || !Array.isArray(value.allowed_uses.values)) {
    issue(errors, "$.allowed_uses", "case_event_allowed_uses_invalid", "allowed uses must be the closed v1 object");
  } else {
    const uses = value.allowed_uses.values;
    if (uses.some((entry) => !CASE_EVENT_ALLOWED_USE_VALUES_V1.includes(entry as CaseEventAllowedUseV1)) || new Set(uses).size !== uses.length || [...uses].sort().some((entry, index) => entry !== uses[index])) issue(errors, "$.allowed_uses.values", "case_event_allowed_uses_values_invalid", "allowed uses must be sorted, unique, and known");
    if (value.disposition === "included" && value.policy_status === "model_facing" && !uses.includes("patient_context")) issue(errors, "$.allowed_uses.values", "case_event_patient_context_missing", "included model-facing case evidence requires patient_context");
    if ((value.disposition !== "included" || value.policy_status !== "model_facing") && uses.includes("recommendation_support")) issue(errors, "$.allowed_uses.values", "case_event_recommendation_support_ineligible", "excluded or non-model-facing case evidence cannot support recommendations");
  }
  const originalEvent = value.original_event;
  if (!isRecord(originalEvent) || !exactKeys(originalEvent, ORIGINAL_EVENT_KEYS) || ORIGINAL_EVENT_KEYS.filter((key) => !["seconds_from_landmark", "blocked_reason", "unsupported_reason", "audit_note"].includes(key)).some((key) => !(key in originalEvent))) {
    issue(errors, "$.original_event", "case_event_original_event_invalid", "original event must use the closed source shape");
  } else {
    const event = originalEvent;
    if (event.case_id !== value.case_id || event.event_ref !== value.event_ref) issue(errors, "$.original_event", "case_event_source_identity_mismatch", "original event identity must match row identity");
    for (const field of ["case_id", "landmark_id", "event_ref", "relative_time", "source_event_table", "domain", "domain_decision", "payload_summary"] as const) if (typeof event[field] !== "string" || event[field].length === 0) issue(errors, `$.original_event.${field}`, "case_event_original_field_invalid", `${field} must be non-empty`);
    if (!Number.isSafeInteger(event.event_index) || (event.seconds_from_landmark !== undefined && event.seconds_from_landmark !== null && typeof event.seconds_from_landmark !== "number") || typeof event.model_facing_allowed !== "boolean" || typeof event.report_only !== "boolean") issue(errors, "$.original_event", "case_event_original_field_invalid", "original event scalar fields are invalid");
    if (!Array.isArray(event.model_facing_semantics) || event.model_facing_semantics.some((feature) => !isRecord(feature) || !exactKeys(feature, SEMANTIC_FEATURE_KEYS))) issue(errors, "$.original_event.model_facing_semantics", "case_event_semantics_invalid", "original event semantics must be closed");
  }
  if (typeof value.case_id === "string" && typeof value.event_ref === "string" && typeof value.source_authority === "string") {
    const expected = computeCaseEventCanonicalIdV1({ case_id: value.case_id, event_ref: value.event_ref, source_authority: value.source_authority });
    if (value.canonical_id !== expected) issue(errors, "$.canonical_id", "case_event_canonical_id_mismatch", "canonical id does not match frozen identity formula");
    const expectedCitation = `case_event/${value.source_authority}/case:${value.case_id}/${value.event_ref}`;
    if (value.canonical_citation !== expectedCitation) issue(errors, "$.canonical_citation", "case_event_citation_mismatch", "canonical citation does not match source lineage");
  }
  if (typeof value.item_digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(value.item_digest)) issue(errors, "$.item_digest", "case_event_item_digest_invalid", "case event item digest is invalid");
  else if (computeCaseEventEvidenceItemDigestV1(value) !== value.item_digest) issue(errors, "$.item_digest", "case_event_item_digest_mismatch", "case event item digest does not match exact row body");
  return errors.length === 0 ? { ok: true, value: value as unknown as CanonicalCaseEventEvidenceV1 } : { ok: false, errors };
}

function validateLegacyCaseContent(legacy: Record<string, unknown>, row: CanonicalCaseEventEvidenceV1, disposition: CaseEventDispositionV1): boolean {
  if (legacy.source_type !== "case_event" || legacy.case_id !== row.case_id || legacy.event_ref !== row.event_ref || legacy.policy_status !== row.policy_status || legacy.citation !== `case:${row.case_id}/${row.event_ref}`) return false;
  if (disposition === "excluded") return typeof legacy.reason === "string";
  if (legacy.text !== row.original_event.payload_summary || !isRecord(legacy.metadata)) return false;
  return legacy.metadata.relative_time === row.original_event.relative_time
    && legacy.metadata.domain === row.original_event.domain
    && legacy.metadata.domain_decision === row.original_event.domain_decision
    && canonicalizeJsonV1(legacy.metadata.model_facing_semantics) === canonicalizeJsonV1(row.original_event.model_facing_semantics.map((feature) => feature.vocab_token));
}

function validateLegacyKnowledgeContent(legacy: Record<string, unknown>, row: StrictEvidenceBundleInputV1, disposition: CaseEventDispositionV1): boolean {
  let citation: string;
  switch (row.citation.kind) {
    case "document_chunk":
      citation = `doc:${row.citation.doc_id}/${row.citation.chunk_id}`;
      break;
    case "structured_entry":
      citation = `structured:${row.citation.namespace}/${row.citation.source_id}/${row.citation.entry_id}`;
      break;
    case "governed_fixture":
      citation = `fixture:${row.citation.fixture_id}/${row.citation.entry_id}`;
      break;
    case "opaque":
      citation = `opaque:${row.citation.issuer}/${row.citation.namespace}/${row.citation.opaque_id}`;
      break;
  }
  if (legacy.citation !== citation) return false;
  if (disposition === "excluded") return typeof legacy.reason === "string";
  return legacy.text === row.content && (legacy.source_type === "knowledge_context" || legacy.source_type === "knowledge_chunk");
}

export function validateEvidenceBundleContainerV2(value: unknown): EvidenceBundleContainerValidationResultV2 {
  const errors: EvidenceBundleContainerValidationIssueV2[] = [];
  if (!isRecord(value)) return { ok: false, errors: [{ path: "$", code: "container_expected_object", message: "evidence bundle container must be an object" }] };
  if (!exactKeys(value, CONTAINER_KEYS) || CONTAINER_KEYS.some((key) => !(key in value))) issue(errors, "$", "container_invalid_fields", "container fields must be exact");
  if (value.schema_version !== EVIDENCE_BUNDLE_CONTAINER_SCHEMA_VERSION_V2) issue(errors, "$.schema_version", "container_schema_version_invalid", "invalid evidence bundle container schema version");
  if (typeof value.query !== "string" || !(value.case_id === null || typeof value.case_id === "string") || !Array.isArray(value.items) || !Array.isArray(value.excluded_items) || !Array.isArray(value.warnings) || !isRecord(value.policy_summary) || !Array.isArray(value.projection)) issue(errors, "$", "container_legacy_surface_invalid", "legacy top-level surface is invalid");
  if (Array.isArray(value.items)) value.items.forEach((row, index) => {
    if (!isRecord(row) || !exactKeys(row, LEGACY_ITEM_KEYS) || !["source_type", "text", "policy_status", "citation", "metadata"].every((key) => key in row) || !isRecord(row.metadata)) issue(errors, `$.items[${index}]`, "legacy_item_invalid", "legacy included row fields must be exact");
  });
  if (Array.isArray(value.excluded_items)) value.excluded_items.forEach((row, index) => {
    if (!isRecord(row) || !exactKeys(row, LEGACY_EXCLUDED_ITEM_KEYS) || !["source_type", "policy_status", "citation", "reason"].every((key) => key in row)) issue(errors, `$.excluded_items[${index}]`, "legacy_excluded_item_invalid", "legacy excluded row fields must be exact");
  });
  if (!isRecord(value.canonical) || !exactKeys(value.canonical, ["knowledge", "case_events"]) || !isRecord(value.canonical.knowledge) || !isRecord(value.canonical.case_events)) {
    issue(errors, "$.canonical", "container_canonical_invalid", "canonical branches are invalid");
    return { ok: false, errors };
  }
  const knowledge = value.canonical.knowledge;
  const cases = value.canonical.case_events;
  if (!exactKeys(knowledge, ["included", "excluded"]) || !Array.isArray(knowledge.included) || !Array.isArray(knowledge.excluded) || !exactKeys(cases, ["included", "excluded"]) || !Array.isArray(cases.included) || !Array.isArray(cases.excluded)) {
    issue(errors, "$.canonical", "container_canonical_dispositions_invalid", "canonical dispositions are invalid");
    return { ok: false, errors };
  }
  for (const [disposition, rows] of [["included", knowledge.included], ["excluded", knowledge.excluded]] as const) rows.forEach((row, index) => {
    const result = validateStrictEvidenceBundleInputV1(row);
    if (!result.ok) issue(errors, `$.canonical.knowledge.${disposition}[${index}]`, "knowledge_row_invalid", result.errors.map((entry) => entry.code).join(","));
  });
  for (const [disposition, rows] of [["included", cases.included], ["excluded", cases.excluded]] as const) rows.forEach((row, index) => {
    const result = validateCanonicalCaseEventEvidenceV1(row);
    if (!result.ok) issue(errors, `$.canonical.case_events.${disposition}[${index}]`, "case_event_row_invalid", result.errors.map((entry) => entry.code).join(","));
    if (isRecord(row) && row.disposition !== disposition) issue(errors, `$.canonical.case_events.${disposition}[${index}].disposition`, "case_event_disposition_branch_mismatch", "case event disposition must match canonical branch");
  });

  const seenLegacy = new Set<string>();
  const seenCanonical = new Set<string>();
  const projection = Array.isArray(value.projection) ? value.projection : [];
  for (let projectionIndex = 0; projectionIndex < projection.length; projectionIndex++) {
    const binding = projection[projectionIndex];
    const path = `$.projection[${projectionIndex}]`;
    if (!isRecord(binding) || !exactKeys(binding, ["disposition", "index", "branch", "canonical_id"]) || !["included", "excluded"].includes(binding.disposition as string) || !["knowledge", "case_events"].includes(binding.branch as string) || !Number.isSafeInteger(binding.index) || (binding.index as number) < 0 || typeof binding.canonical_id !== "string") {
      issue(errors, path, "projection_binding_invalid", "projection binding must be closed and well formed");
      continue;
    }
    const disposition = binding.disposition as CaseEventDispositionV1;
    const legacyRows = disposition === "included" ? value.items as unknown[] : value.excluded_items as unknown[];
    const legacyKey = `${disposition}:${binding.index}`;
    if (seenLegacy.has(legacyKey)) issue(errors, path, "projection_duplicate_legacy_index", "legacy row is projected more than once");
    seenLegacy.add(legacyKey);
    if (seenCanonical.has(binding.canonical_id)) issue(errors, path, "projection_duplicate_canonical_id", "canonical row is projected more than once");
    seenCanonical.add(binding.canonical_id);
    const legacy = legacyRows[binding.index as number];
    if (!isRecord(legacy)) { issue(errors, path, "projection_index_out_of_range", "projection legacy index is out of range"); continue; }
    if (binding.branch === "case_events") {
      const rows = disposition === "included" ? cases.included : cases.excluded;
      const row = rows.find((candidate) => isRecord(candidate) && candidate.canonical_id === binding.canonical_id) as CanonicalCaseEventEvidenceV1 | undefined;
      if (!row) { issue(errors, path, "projection_case_event_orphan", "projection does not resolve to a canonical case row"); continue; }
      if (row.disposition !== disposition || row.legacy_index !== binding.index) issue(errors, path, "projection_case_event_binding_mismatch", "case row disposition/index does not match projection");
      if (!validateLegacyCaseContent(legacy, row, disposition)) issue(errors, path, "projection_case_event_content_mismatch", "legacy case row does not match canonical source row");
    } else {
      const rows = disposition === "included" ? knowledge.included : knowledge.excluded;
      const row = rows.find((candidate) => canonicalKnowledgeEvidenceIdV2(candidate as StrictEvidenceBundleInputV1) === binding.canonical_id) as StrictEvidenceBundleInputV1 | undefined;
      if (!row) { issue(errors, path, "projection_knowledge_orphan", "projection does not resolve to canonical knowledge"); continue; }
      if (!validateLegacyKnowledgeContent(legacy, row, disposition)) issue(errors, path, "projection_knowledge_content_mismatch", "legacy knowledge row does not match canonical source row");
    }
  }
  const expectedLegacyCount = (Array.isArray(value.items) ? value.items.length : 0) + (Array.isArray(value.excluded_items) ? value.excluded_items.length : 0);
  const expectedCanonicalCount = knowledge.included.length + knowledge.excluded.length + cases.included.length + cases.excluded.length;
  if (seenLegacy.size !== expectedLegacyCount || projection.length !== expectedLegacyCount) issue(errors, "$.projection", "projection_legacy_not_one_to_one", "every legacy row requires exactly one projection");
  if (seenCanonical.size !== expectedCanonicalCount || projection.length !== expectedCanonicalCount) issue(errors, "$.projection", "projection_canonical_not_one_to_one", "every canonical row requires exactly one projection");
  return errors.length === 0 ? { ok: true, value: value as unknown as EvidenceBundleContainerV2 } : { ok: false, errors };
}

export function assertEvidenceBundleContainerV2(value: unknown): asserts value is EvidenceBundleContainerV2 {
  const result = validateEvidenceBundleContainerV2(value);
  if (!result.ok) throw new Error(`evidence_bundle_container_v2_invalid:${result.errors.map((entry) => entry.code).join(",")}`);
}
