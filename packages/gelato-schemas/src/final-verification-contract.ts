import {
  ONCOLOOP_PREF_SHA256_DIGEST_PATTERN_V1,
  canonicalizeJsonV1,
  sha256DigestCanonicalJsonV1,
  type PrefixedSha256DigestV1,
} from "./canonical-json.ts";
import { isRfc3339UtcV1 } from "./knowledge-context.ts";
import {
  validateCandidatePackageCanonicalIdentityV1,
  type CandidatePackageV1,
  type PlannerRunBindingV1,
} from "./planner-contract.ts";

export const FINAL_VERIFICATION_CONTRACT_SCHEMA_VERSION_V1 = "final_verification_contract.v1" as const;
export const FINAL_VERIFICATION_RESULT_SCHEMA_VERSION_V1 = "final_verification_result.v1" as const;
export const FINAL_VERIFIER_PACKAGE_CONTRACT_SCHEMA_VERSION_V1 = "final_verifier_package_contract.v1" as const;
export const SOURCE_SAFETY_REVIEW_ATTESTATION_SCHEMA_VERSION_V1 = "source_safety_review_attestation.v1" as const;
export const FINAL_VERIFIER_LINEAGE_ATTESTATION_SCHEMA_VERSION_V1 = "final_verifier_lineage_attestation.v1" as const;
export const SITE_POLICY_ATTESTATION_SCHEMA_VERSION_V1 = "site_policy_attestation.v1" as const;
export const FINAL_VERIFIER_PIPELINE_HANDOFF_SCHEMA_VERSION_V1 = "final_verifier_pipeline_handoff.v1" as const;

export const SOURCE_SAFETY_ATTESTATION_DIGEST_DOMAIN_V1 = {
  namespace: "oncoloop.source_safety_attestation_digest",
  version: 1,
} as const;

export const FINAL_VERIFICATION_DECISIONS_V1 = ["allow_display", "require_revision", "block", "abstain"] as const;
export type FinalVerificationDecisionV1 = typeof FINAL_VERIFICATION_DECISIONS_V1[number];

export const FINAL_VERIFICATION_EXECUTION_STATUSES_V1 = ["passed", "blocked", "failed", "unavailable"] as const;
export type FinalVerificationExecutionStatusV1 = typeof FINAL_VERIFICATION_EXECUTION_STATUSES_V1[number];

export const FINAL_VERIFICATION_REQUIRED_SEAMS_V1 = [
  "refs_only_candidate_package_ref",
  "candidate_package_digest_binding",
  "locked_snapshot_ref",
  "evidence_bundle_ref",
  "resolver_proven_safety_review_ref",
  "safety_feedback_ref",
  "structured_action_indication_for_display",
  "candidate_package_lineage_resolver",
] as const;
export type FinalVerificationRequiredSeamV1 = typeof FINAL_VERIFICATION_REQUIRED_SEAMS_V1[number];


export const FINAL_VERIFIER_PACKAGE_KINDS_V1 = ["Recommendation", "HumanReview", "Abstention", "NeedMoreInformation", "ConflictEvidence"] as const;
export type FinalVerifierPackageKindV1 = typeof FINAL_VERIFIER_PACKAGE_KINDS_V1[number];

export interface FinalVerifierBilingualDisclaimerV1 {
  readonly en: string;
  readonly zh: string;
}

export const FINAL_VERIFIER_REQUIRED_BILINGUAL_DISCLAIMER_V1: FinalVerifierBilingualDisclaimerV1 = {
  en: "For clinician review only. Not for autonomous order entry.",
  zh: "仅供临床人员审核，不用于自动下医嘱。",
} as const;

interface FinalVerifierPackageBaseV1 {
  readonly schema_version: typeof FINAL_VERIFIER_PACKAGE_CONTRACT_SCHEMA_VERSION_V1;
  readonly package_id: string;
  readonly package_ref: string;
  readonly idempotency_fingerprint: PrefixedSha256DigestV1 | string;
  readonly generated_at: string;
  readonly package_digest: PrefixedSha256DigestV1 | string;
  readonly package_kind: FinalVerifierPackageKindV1;
  readonly source_final_verification_ref: string;
  readonly source_final_verification_digest: PrefixedSha256DigestV1 | string;
  readonly source_candidate_package_id: string;
  readonly source_candidate_package_digest: PrefixedSha256DigestV1 | string;
  readonly disclaimer: FinalVerifierBilingualDisclaimerV1;
  readonly reason_codes: readonly string[];
}

export interface FinalVerifierRecommendationPackageV1 extends FinalVerifierPackageBaseV1 {
  readonly package_kind: "Recommendation";
  readonly recommendation_items: readonly {
    readonly candidate_id: string;
    readonly action: unknown;
    readonly patient_evidence_refs: readonly string[];
    readonly knowledge_evidence_refs: readonly string[];
  }[];
}

export interface FinalVerifierHumanReviewPackageV1 extends FinalVerifierPackageBaseV1 {
  readonly package_kind: "HumanReview";
  readonly review_reason: "safety_block" | "critical_safety_block" | "revision_required" | "verification_blocked";
}

export interface FinalVerifierAbstentionPackageV1 extends FinalVerifierPackageBaseV1 {
  readonly package_kind: "Abstention";
  readonly abstention_reason: "reference_only" | "no_displayable_candidate";
}

export interface FinalVerifierNeedMoreInformationPackageV1 extends FinalVerifierPackageBaseV1 {
  readonly package_kind: "NeedMoreInformation";
  readonly missing_information: readonly string[];
}

export interface FinalVerifierConflictEvidencePackageV1 extends FinalVerifierPackageBaseV1 {
  readonly package_kind: "ConflictEvidence";
  readonly conflict_reason_codes: readonly string[];
}

export type FinalVerifierClinicianFacingPackageV1 =
  | FinalVerifierRecommendationPackageV1
  | FinalVerifierHumanReviewPackageV1
  | FinalVerifierAbstentionPackageV1
  | FinalVerifierNeedMoreInformationPackageV1
  | FinalVerifierConflictEvidencePackageV1;

export type FinalVerifierPackageSemanticDraftV1<T extends FinalVerifierClinicianFacingPackageV1 = FinalVerifierClinicianFacingPackageV1> =
  T extends FinalVerifierClinicianFacingPackageV1
    ? Omit<T, "package_id" | "package_ref" | "idempotency_fingerprint" | "generated_at" | "package_digest">
    : never;

const FINAL_VERIFIER_PACKAGE_ID_PATTERN_V1 = /^fvpackage_id_v1_[0-9a-f]{32}$/;
const FINAL_VERIFIER_PACKAGE_REF_PATTERN_V1 = /^fvpackage_v1_[0-9a-f]{32}$/;
const STRICT_RFC3339_UTC_PATTERN_V1 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

function packageSemanticDigestV1(domain: string, draft: FinalVerifierPackageSemanticDraftV1): PrefixedSha256DigestV1 {
  return sha256DigestCanonicalJsonV1({ digest_domain: domain, package: draft });
}

export function computeFinalVerifierPackageIdV1(draft: FinalVerifierPackageSemanticDraftV1): string {
  const digest = packageSemanticDigestV1("oncoloop.final_verifier_package_id.v1", draft);
  return `fvpackage_id_v1_${digest.slice("sha256:".length, "sha256:".length + 32)}`;
}

export function computeFinalVerifierPackageRefV1(draft: FinalVerifierPackageSemanticDraftV1): string {
  const digest = packageSemanticDigestV1("oncoloop.final_verifier_package_ref.v1", draft);
  return `fvpackage_v1_${digest.slice("sha256:".length, "sha256:".length + 32)}`;
}

export function computeFinalVerifierPackageIdempotencyFingerprintV1(draft: FinalVerifierPackageSemanticDraftV1): PrefixedSha256DigestV1 {
  return packageSemanticDigestV1("oncoloop.final_verifier_package_idempotency.v1", draft);
}

export function computeFinalVerifierPackageDigestV1(
  body: Omit<FinalVerifierClinicianFacingPackageV1, "package_digest">,
): PrefixedSha256DigestV1 {
  return sha256DigestCanonicalJsonV1({ digest_domain: "oncoloop.final_verifier_package_body.v1", package: body });
}

const PACKAGE_BASE_KEYS_V1 = [
  "schema_version", "package_id", "package_ref", "idempotency_fingerprint", "generated_at", "package_digest",
  "package_kind", "source_final_verification_ref", "source_final_verification_digest", "source_candidate_package_id",
  "source_candidate_package_digest", "disclaimer", "reason_codes",
] as const;

const PACKAGE_KIND_KEYS_V1: Record<FinalVerifierPackageKindV1, readonly string[]> = {
  Recommendation: ["recommendation_items"],
  HumanReview: ["review_reason"],
  Abstention: ["abstention_reason"],
  NeedMoreInformation: ["missing_information"],
  ConflictEvidence: ["conflict_reason_codes"],
};

function assertClosedRecordKeysV1(record: Record<string, unknown>, expected: readonly string[], code: string): void {
  const expectedSet = new Set(expected);
  if (Object.keys(record).length !== expectedSet.size) throw new Error(code);
  for (const key of Object.keys(record)) if (!expectedSet.has(key)) throw new Error(`${code}:${key}`);
  for (const key of expectedSet) if (!Object.hasOwn(record, key)) throw new Error(`${code}_missing:${key}`);
}

function assertPackageStringArrayV1(value: unknown, code: string): asserts value is readonly string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw new Error(code);
}

export function finalVerifierPackageSemanticDraftV1(
  value: FinalVerifierClinicianFacingPackageV1,
): FinalVerifierPackageSemanticDraftV1 {
  const {
    package_id: _id,
    package_ref: _ref,
    idempotency_fingerprint: _fingerprint,
    generated_at: _generatedAt,
    package_digest: _digest,
    ...draft
  } = value;
  return draft;
}

export function assertFinalVerifierClinicianFacingPackageV1(value: unknown): FinalVerifierClinicianFacingPackageV1 {
  const record = requireRecord(value, "final_verifier_package_expected_object");
  const kind = record.package_kind;
  if (typeof kind !== "string" || !FINAL_VERIFIER_PACKAGE_KINDS_V1.includes(kind as FinalVerifierPackageKindV1)) throw new Error("final_verifier_package_kind_invalid");
  assertClosedRecordKeysV1(record, [...PACKAGE_BASE_KEYS_V1, ...PACKAGE_KIND_KEYS_V1[kind as FinalVerifierPackageKindV1]], "final_verifier_package_invalid_fields");
  if (record.schema_version !== FINAL_VERIFIER_PACKAGE_CONTRACT_SCHEMA_VERSION_V1) throw new Error("final_verifier_package_schema_version_invalid");
  if (typeof record.package_id !== "string" || !FINAL_VERIFIER_PACKAGE_ID_PATTERN_V1.test(record.package_id)) throw new Error("final_verifier_package_id_invalid");
  if (typeof record.package_ref !== "string" || !FINAL_VERIFIER_PACKAGE_REF_PATTERN_V1.test(record.package_ref)) throw new Error("final_verifier_package_ref_invalid");
  if (typeof record.idempotency_fingerprint !== "string" || !ONCOLOOP_PREF_SHA256_DIGEST_PATTERN_V1.test(record.idempotency_fingerprint)) throw new Error("final_verifier_package_fingerprint_invalid");
  if (typeof record.generated_at !== "string" || !STRICT_RFC3339_UTC_PATTERN_V1.test(record.generated_at) || !isRfc3339UtcV1(record.generated_at)) throw new Error("final_verifier_package_generated_at_invalid");
  for (const field of ["package_digest", "source_final_verification_digest", "source_candidate_package_digest"] as const) {
    if (typeof record[field] !== "string" || !ONCOLOOP_PREF_SHA256_DIGEST_PATTERN_V1.test(record[field] as string)) throw new Error(`final_verifier_package_${field}_invalid`);
  }
  for (const field of ["source_final_verification_ref", "source_candidate_package_id"] as const) if (typeof record[field] !== "string" || record[field].length === 0) throw new Error(`final_verifier_package_${field}_invalid`);
  const disclaimer = requireRecord(record.disclaimer, "final_verifier_package_disclaimer_invalid");
  assertClosedRecordKeysV1(disclaimer, ["en", "zh"], "final_verifier_package_disclaimer_invalid_fields");
  if (disclaimer.en !== FINAL_VERIFIER_REQUIRED_BILINGUAL_DISCLAIMER_V1.en
    || disclaimer.zh !== FINAL_VERIFIER_REQUIRED_BILINGUAL_DISCLAIMER_V1.zh) {
    throw new Error("final_verifier_package_disclaimer_invalid");
  }
  assertPackageStringArrayV1(record.reason_codes, "final_verifier_package_reason_codes_invalid");
  if (kind === "Recommendation") {
    if (!Array.isArray(record.recommendation_items)) throw new Error("final_verifier_package_recommendation_items_invalid");
    for (const itemValue of record.recommendation_items) {
      const item = requireRecord(itemValue, "final_verifier_package_recommendation_item_invalid");
      assertClosedRecordKeysV1(item, ["candidate_id", "action", "patient_evidence_refs", "knowledge_evidence_refs"], "final_verifier_package_recommendation_item_invalid_fields");
      if (typeof item.candidate_id !== "string" || item.candidate_id.length === 0) throw new Error("final_verifier_package_candidate_id_invalid");
      assertPackageStringArrayV1(item.patient_evidence_refs, "final_verifier_package_patient_refs_invalid");
      assertPackageStringArrayV1(item.knowledge_evidence_refs, "final_verifier_package_knowledge_refs_invalid");
    }
  } else if (kind === "HumanReview" && !["safety_block", "critical_safety_block", "revision_required", "verification_blocked"].includes(String(record.review_reason))) throw new Error("final_verifier_package_review_reason_invalid");
  else if (kind === "Abstention" && !["reference_only", "no_displayable_candidate"].includes(String(record.abstention_reason))) throw new Error("final_verifier_package_abstention_reason_invalid");
  else if (kind === "NeedMoreInformation") assertPackageStringArrayV1(record.missing_information, "final_verifier_package_missing_information_invalid");
  else if (kind === "ConflictEvidence") assertPackageStringArrayV1(record.conflict_reason_codes, "final_verifier_package_conflict_reason_codes_invalid");

  const typed = record as unknown as FinalVerifierClinicianFacingPackageV1;
  const draft = finalVerifierPackageSemanticDraftV1(typed);
  if (record.package_id !== computeFinalVerifierPackageIdV1(draft)) throw new Error("final_verifier_package_id_mismatch");
  if (record.package_ref !== computeFinalVerifierPackageRefV1(draft)) throw new Error("final_verifier_package_ref_mismatch");
  if (record.idempotency_fingerprint !== computeFinalVerifierPackageIdempotencyFingerprintV1(draft)) throw new Error("final_verifier_package_fingerprint_mismatch");
  const { package_digest: _digest, ...body } = typed;
  if (record.package_digest !== computeFinalVerifierPackageDigestV1(body)) throw new Error("final_verifier_package_digest_mismatch");
  canonicalizeJsonV1(typed);
  return typed;
}

export interface FinalVerifierVerifyContractV1 {
  readonly schema_version: typeof FINAL_VERIFICATION_CONTRACT_SCHEMA_VERSION_V1;
  readonly binding: PlannerRunBindingV1;
  readonly candidate_package_ref: string;
  readonly candidate_package_digest: PrefixedSha256DigestV1 | string;
  readonly locked_snapshot_ref: string;
  readonly evidence_bundle_ref: string;
  readonly safety_review_ref: string;
  readonly safety_feedback_ref: string;
}

export interface SourceSafetyReviewAttestationV1 {
  readonly schema_version: typeof SOURCE_SAFETY_REVIEW_ATTESTATION_SCHEMA_VERSION_V1;
  readonly safety_review_ref: string;
  readonly safety_review_id: string;
  readonly safety_feedback_ref: string;
  readonly binding_digest: PrefixedSha256DigestV1 | string;
  readonly source_candidate_package_id: string;
  readonly source_candidate_package_digest: PrefixedSha256DigestV1 | string;
  readonly snapshot_digest: PrefixedSha256DigestV1 | string;
  readonly evidence_bundle_digest: PrefixedSha256DigestV1 | string;
  readonly safety_policy_version: string;
  readonly aggregate_decision: "allow" | "warn" | "require_review" | "block" | "abstain";
  readonly aggregate_severity: "low" | "medium" | "high" | "critical";
  readonly review_completed_at: string;
  readonly producer_attestation: {
    readonly produced_by: "pi_clinical_safety_review.site_check";
    readonly package_name: "@gelato/pi-clinical-safety-review";
    readonly policy_id: "oncoloop-pi-clinical-safety-review-v1";
  };
}

export interface SourceSafetyReviewAttestationResolverV1 {
  readonly resolveSourceSafetyReviewAttestationV1: (input: {
    readonly safety_review_ref: string;
    readonly safety_feedback_ref: string;
    readonly binding: PlannerRunBindingV1;
  }) => Promise<SourceSafetyReviewAttestationV1> | SourceSafetyReviewAttestationV1;
}

export function computeSourceSafetyAttestationDigestV1(
  attestation: SourceSafetyReviewAttestationV1,
): PrefixedSha256DigestV1 {
  return sha256DigestCanonicalJsonV1({
    digest_domain: SOURCE_SAFETY_ATTESTATION_DIGEST_DOMAIN_V1,
    source_safety_attestation: attestation,
  });
}

export interface FinalVerifierPipelineHandoffV1 {
  readonly schema_version: typeof FINAL_VERIFIER_PIPELINE_HANDOFF_SCHEMA_VERSION_V1;
  readonly candidate_package_ref: string;
  readonly candidate_package_digest: PrefixedSha256DigestV1 | string;
  readonly safety_review_ref: string;
  readonly safety_feedback_ref: string;
  readonly package_path: "Recommendation" | "HumanReview" | "Abstention" | "NeedMoreInformation" | "ConflictEvidence";
  readonly critical_safety_block: boolean;
  /** Critical blocks stop auto-display/model continuation, but must not suppress HumanReview package construction. */
  readonly terminate_before_final_verifier: false;
}

export interface FinalVerifierLineageAttestationV1 {
  readonly schema_version: typeof FINAL_VERIFIER_LINEAGE_ATTESTATION_SCHEMA_VERSION_V1;
  readonly binding_digest: PrefixedSha256DigestV1 | string;
  readonly requested_candidate_package_ref: string;
  readonly expected_current_candidate_package_digest: PrefixedSha256DigestV1 | string;
  readonly resolved_current_candidate_package_id: string;
  readonly resolved_current_candidate_package_digest: PrefixedSha256DigestV1 | string;
  readonly source_safety_review_ref: string;
  readonly source_safety_review_id: string;
  readonly source_safety_feedback_ref: string;
  readonly source_safety_attestation_digest: PrefixedSha256DigestV1 | string;
  readonly source_safety_policy_version: string;
  readonly source_candidate_package_id: string;
  readonly source_candidate_package_digest: PrefixedSha256DigestV1 | string;
  readonly resolver_attestation: {
    readonly resolved_by: "trusted_host";
    readonly resolver_id: string;
    readonly requested_candidate_package_ref: string;
    readonly requested_safety_review_ref: string;
    readonly resolved_at: string;
  };
}

export interface FinalVerifierLineageResolutionV1<TPackage extends CandidatePackageV1 = CandidatePackageV1> {
  readonly current_package: TPackage;
  readonly source_package?: TPackage;
  readonly source_safety_attestation: SourceSafetyReviewAttestationV1;
  readonly lineage_attestation: FinalVerifierLineageAttestationV1;
}

export interface FinalVerifierLineageResolverV1<TPackage extends CandidatePackageV1 = CandidatePackageV1> {
  readonly resolveFinalVerifierLineageV1: (input: {
    readonly binding: PlannerRunBindingV1;
    readonly candidate_package_ref: string;
    readonly expected_current_candidate_package_digest: PrefixedSha256DigestV1 | string;
    readonly safety_review_ref: string;
    readonly safety_feedback_ref: string;
  }) => Promise<FinalVerifierLineageResolutionV1<TPackage>> | FinalVerifierLineageResolutionV1<TPackage>;
}

export interface SitePolicyAttestationV1 {
  readonly schema_version: typeof SITE_POLICY_ATTESTATION_SCHEMA_VERSION_V1;
  readonly site_id: string;
  readonly policy_id: string;
  readonly policy_version: string;
  readonly evidence_bundle_ref: string;
  readonly evidence_bundle_digest: PrefixedSha256DigestV1 | string;
  readonly evidence_ref: string;
  readonly source_id: string;
  readonly source_digest: PrefixedSha256DigestV1 | string;
  readonly effective_from: string;
  readonly effective_until: string;
  readonly allowed_uses: readonly string[];
  readonly status: "active";
  readonly resolver_attestation: {
    readonly resolved_by: "trusted_host";
    readonly resolver_id: string;
    readonly requested_site_id: string;
    readonly requested_policy_id: string;
    readonly requested_evidence_ref: string;
    readonly requested_source_id: string;
    readonly requested_source_digest: PrefixedSha256DigestV1 | string;
    readonly resolved_at: string;
  };
}

const SOURCE_SAFETY_ATTESTATION_KEYS_V1 = new Set([
  "schema_version",
  "safety_review_ref",
  "safety_review_id",
  "safety_feedback_ref",
  "binding_digest",
  "source_candidate_package_id",
  "source_candidate_package_digest",
  "snapshot_digest",
  "evidence_bundle_digest",
  "safety_policy_version",
  "aggregate_decision",
  "aggregate_severity",
  "review_completed_at",
  "producer_attestation",
]);
const PRODUCER_ATTESTATION_KEYS_V1 = new Set(["produced_by", "package_name", "policy_id"]);
const LINEAGE_ATTESTATION_KEYS_V1 = new Set([
  "schema_version",
  "binding_digest",
  "requested_candidate_package_ref",
  "expected_current_candidate_package_digest",
  "resolved_current_candidate_package_id",
  "resolved_current_candidate_package_digest",
  "source_safety_review_ref",
  "source_safety_review_id",
  "source_safety_feedback_ref",
  "source_safety_attestation_digest",
  "source_safety_policy_version",
  "source_candidate_package_id",
  "source_candidate_package_digest",
  "resolver_attestation",
]);
const LINEAGE_RESOLVER_ATTESTATION_KEYS_V1 = new Set([
  "resolved_by",
  "resolver_id",
  "requested_candidate_package_ref",
  "requested_safety_review_ref",
  "resolved_at",
]);
const LINEAGE_RESOLUTION_KEYS_V1 = new Set([
  "current_package",
  "source_package",
  "source_safety_attestation",
  "lineage_attestation",
]);
const SITE_POLICY_ATTESTATION_KEYS_V1 = new Set([
  "schema_version",
  "site_id",
  "policy_id",
  "policy_version",
  "evidence_bundle_ref",
  "evidence_bundle_digest",
  "evidence_ref",
  "source_id",
  "source_digest",
  "effective_from",
  "effective_until",
  "allowed_uses",
  "status",
  "resolver_attestation",
]);
const SITE_POLICY_RESOLVER_ATTESTATION_KEYS_V1 = new Set([
  "resolved_by",
  "resolver_id",
  "requested_site_id",
  "requested_policy_id",
  "requested_evidence_ref",
  "requested_source_id",
  "requested_source_digest",
  "resolved_at",
]);

function requireRecord(value: unknown, code: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(code);
  return value as Record<string, unknown>;
}

function assertExactKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>, code: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`${code}:${key}`);
  }
  for (const key of allowed) {
    if (!Object.hasOwn(value, key)) throw new Error(`${code}_missing:${key}`);
  }
}

function assertNonEmptyString(value: unknown, code: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0) throw new Error(code);
}

function assertDigest(value: unknown, code: string): asserts value is PrefixedSha256DigestV1 {
  if (typeof value !== "string" || !ONCOLOOP_PREF_SHA256_DIGEST_PATTERN_V1.test(value)) throw new Error(code);
}

function assertTimestamp(value: unknown, code: string): asserts value is string {
  if (!isRfc3339UtcV1(value)) throw new Error(code);
}

function assertEqual(actual: unknown, expected: unknown, code: string): void {
  if (actual !== expected) throw new Error(code);
}

export function assertSourceSafetyReviewAttestationV1(input: {
  readonly attestation: unknown;
  readonly binding_digest?: PrefixedSha256DigestV1 | string;
  readonly safety_review_ref: string;
  readonly safety_review_id?: string;
  readonly safety_feedback_ref: string;
  readonly source_candidate_package_id: string;
  readonly source_candidate_package_digest: PrefixedSha256DigestV1 | string;
  readonly snapshot_digest?: PrefixedSha256DigestV1 | string;
  readonly evidence_bundle_digest?: PrefixedSha256DigestV1 | string;
  readonly safety_policy_version?: string;
  readonly aggregate_decision?: SourceSafetyReviewAttestationV1["aggregate_decision"];
  readonly aggregate_severity?: SourceSafetyReviewAttestationV1["aggregate_severity"];
}): SourceSafetyReviewAttestationV1 {
  const attestation = requireRecord(input.attestation, "source_safety_attestation_expected_object");
  assertExactKeys(attestation, SOURCE_SAFETY_ATTESTATION_KEYS_V1, "source_safety_attestation_invalid_fields");
  assertEqual(attestation.schema_version, SOURCE_SAFETY_REVIEW_ATTESTATION_SCHEMA_VERSION_V1, "source_safety_attestation_schema_version_mismatch");
  for (const field of ["safety_review_ref", "safety_review_id", "safety_feedback_ref", "source_candidate_package_id", "safety_policy_version"] as const) {
    assertNonEmptyString(attestation[field], `source_safety_attestation_${field}_missing`);
  }
  for (const field of ["binding_digest", "source_candidate_package_digest", "snapshot_digest", "evidence_bundle_digest"] as const) {
    assertDigest(attestation[field], `source_safety_attestation_${field}_invalid`);
  }
  if (!["allow", "warn", "require_review", "block", "abstain"].includes(attestation.aggregate_decision as string)) throw new Error("source_safety_attestation_aggregate_decision_invalid");
  if (!["low", "medium", "high", "critical"].includes(attestation.aggregate_severity as string)) throw new Error("source_safety_attestation_aggregate_severity_invalid");
  assertTimestamp(attestation.review_completed_at, "source_safety_attestation_review_completed_at_invalid");
  const producer = requireRecord(attestation.producer_attestation, "source_safety_attestation_producer_expected_object");
  assertExactKeys(producer, PRODUCER_ATTESTATION_KEYS_V1, "source_safety_attestation_producer_invalid_fields");
  assertEqual(producer.produced_by, "pi_clinical_safety_review.site_check", "source_safety_attestation_producer_mismatch");
  assertEqual(producer.package_name, "@gelato/pi-clinical-safety-review", "source_safety_attestation_package_name_mismatch");
  assertEqual(producer.policy_id, "oncoloop-pi-clinical-safety-review-v1", "source_safety_attestation_producer_policy_mismatch");

  assertEqual(attestation.safety_review_ref, input.safety_review_ref, "source_safety_attestation_ref_mismatch");
  assertEqual(attestation.safety_feedback_ref, input.safety_feedback_ref, "source_safety_attestation_feedback_ref_mismatch");
  assertEqual(attestation.source_candidate_package_id, input.source_candidate_package_id, "source_safety_attestation_source_package_id_mismatch");
  assertEqual(attestation.source_candidate_package_digest, input.source_candidate_package_digest, "source_safety_attestation_source_package_digest_mismatch");
  if (input.binding_digest !== undefined) assertEqual(attestation.binding_digest, input.binding_digest, "source_safety_attestation_binding_digest_mismatch");
  if (input.safety_review_id !== undefined) assertEqual(attestation.safety_review_id, input.safety_review_id, "source_safety_attestation_review_id_mismatch");
  if (input.snapshot_digest !== undefined) assertEqual(attestation.snapshot_digest, input.snapshot_digest, "source_safety_attestation_snapshot_digest_mismatch");
  if (input.evidence_bundle_digest !== undefined) assertEqual(attestation.evidence_bundle_digest, input.evidence_bundle_digest, "source_safety_attestation_evidence_bundle_digest_mismatch");
  if (input.safety_policy_version !== undefined) assertEqual(attestation.safety_policy_version, input.safety_policy_version, "source_safety_attestation_policy_version_mismatch");
  if (input.aggregate_decision !== undefined) assertEqual(attestation.aggregate_decision, input.aggregate_decision, "source_safety_attestation_decision_mismatch");
  if (input.aggregate_severity !== undefined) assertEqual(attestation.aggregate_severity, input.aggregate_severity, "source_safety_attestation_severity_mismatch");
  return attestation as unknown as SourceSafetyReviewAttestationV1;
}

export function assertFinalVerifierLineageAttestationV1(input: {
  readonly attestation: unknown;
  readonly binding_digest: PrefixedSha256DigestV1 | string;
  readonly candidate_package_ref: string;
  readonly expected_current_candidate_package_digest: PrefixedSha256DigestV1 | string;
  readonly safety_review_ref: string;
  readonly safety_feedback_ref: string;
  readonly current_package: CandidatePackageV1;
  readonly source_safety_attestation: SourceSafetyReviewAttestationV1;
}): FinalVerifierLineageAttestationV1 {
  const attestation = requireRecord(input.attestation, "final_verifier_lineage_attestation_expected_object");
  assertExactKeys(attestation, LINEAGE_ATTESTATION_KEYS_V1, "final_verifier_lineage_attestation_invalid_fields");
  assertEqual(attestation.schema_version, FINAL_VERIFIER_LINEAGE_ATTESTATION_SCHEMA_VERSION_V1, "final_verifier_lineage_attestation_schema_version_mismatch");
  for (const field of ["requested_candidate_package_ref", "resolved_current_candidate_package_id", "source_safety_review_ref", "source_safety_review_id", "source_safety_feedback_ref", "source_safety_policy_version", "source_candidate_package_id"] as const) {
    assertNonEmptyString(attestation[field], `final_verifier_lineage_attestation_${field}_missing`);
  }
  for (const field of ["binding_digest", "expected_current_candidate_package_digest", "resolved_current_candidate_package_digest", "source_safety_attestation_digest", "source_candidate_package_digest"] as const) {
    assertDigest(attestation[field], `final_verifier_lineage_attestation_${field}_invalid`);
  }
  const resolver = requireRecord(attestation.resolver_attestation, "final_verifier_lineage_resolver_attestation_expected_object");
  assertExactKeys(resolver, LINEAGE_RESOLVER_ATTESTATION_KEYS_V1, "final_verifier_lineage_resolver_attestation_invalid_fields");
  assertEqual(resolver.resolved_by, "trusted_host", "final_verifier_lineage_resolver_not_trusted_host");
  assertNonEmptyString(resolver.resolver_id, "final_verifier_lineage_resolver_id_missing");
  assertTimestamp(resolver.resolved_at, "final_verifier_lineage_resolved_at_invalid");

  const source = input.source_safety_attestation;
  assertEqual(attestation.binding_digest, input.binding_digest, "final_verifier_lineage_binding_digest_mismatch");
  assertEqual(attestation.requested_candidate_package_ref, input.candidate_package_ref, "final_verifier_lineage_requested_ref_mismatch");
  assertEqual(attestation.expected_current_candidate_package_digest, input.expected_current_candidate_package_digest, "final_verifier_lineage_expected_current_digest_mismatch");
  assertEqual(attestation.resolved_current_candidate_package_id, input.current_package.candidate_package_id, "final_verifier_lineage_current_package_id_mismatch");
  assertEqual(attestation.resolved_current_candidate_package_digest, input.current_package.package_digest, "final_verifier_lineage_current_package_digest_mismatch");
  assertEqual(attestation.source_safety_review_ref, source.safety_review_ref, "final_verifier_lineage_source_review_ref_mismatch");
  assertEqual(attestation.source_safety_review_id, source.safety_review_id, "final_verifier_lineage_source_review_id_mismatch");
  assertEqual(attestation.source_safety_feedback_ref, input.safety_feedback_ref, "final_verifier_lineage_source_feedback_ref_mismatch");
  assertEqual(attestation.source_safety_feedback_ref, source.safety_feedback_ref, "final_verifier_lineage_source_attestation_feedback_ref_mismatch");
  assertEqual(attestation.source_safety_attestation_digest, computeSourceSafetyAttestationDigestV1(source), "final_verifier_lineage_source_attestation_digest_mismatch");
  assertEqual(attestation.source_safety_policy_version, source.safety_policy_version, "final_verifier_lineage_source_policy_mismatch");
  assertEqual(attestation.source_candidate_package_id, source.source_candidate_package_id, "final_verifier_lineage_source_package_id_mismatch");
  assertEqual(attestation.source_candidate_package_digest, source.source_candidate_package_digest, "final_verifier_lineage_source_package_digest_mismatch");
  assertEqual(resolver.requested_candidate_package_ref, input.candidate_package_ref, "final_verifier_lineage_resolver_requested_ref_mismatch");
  assertEqual(resolver.requested_safety_review_ref, input.safety_review_ref, "final_verifier_lineage_resolver_requested_review_ref_mismatch");
  assertEqual(source.safety_review_ref, input.safety_review_ref, "final_verifier_lineage_source_review_request_mismatch");
  return attestation as unknown as FinalVerifierLineageAttestationV1;
}

export function assertFinalVerifierLineageResolutionV1<TPackage extends CandidatePackageV1 = CandidatePackageV1>(input: {
  readonly resolution: unknown;
  readonly binding_digest: PrefixedSha256DigestV1 | string;
  readonly candidate_package_ref: string;
  readonly expected_current_candidate_package_digest: PrefixedSha256DigestV1 | string;
  readonly safety_review_ref: string;
  readonly safety_feedback_ref: string;
}): FinalVerifierLineageResolutionV1<TPackage> {
  assertDigest(input.binding_digest, "final_verifier_lineage_binding_digest_invalid");
  assertDigest(input.expected_current_candidate_package_digest, "final_verifier_lineage_expected_current_digest_invalid");
  const resolution = requireRecord(input.resolution, "final_verifier_lineage_resolution_expected_object");
  const allowedResolutionKeys = resolution.source_package === undefined
    ? new Set([...LINEAGE_RESOLUTION_KEYS_V1].filter((key) => key !== "source_package"))
    : LINEAGE_RESOLUTION_KEYS_V1;
  assertExactKeys(resolution, allowedResolutionKeys, "final_verifier_lineage_resolution_invalid_fields");

  const currentValidation = validateCandidatePackageCanonicalIdentityV1(resolution.current_package);
  if (!currentValidation.ok) throw new Error("final_verifier_lineage_current_package_canonical_identity_invalid");
  assertEqual(currentValidation.value.package_digest, input.expected_current_candidate_package_digest, "final_verifier_lineage_current_package_expected_digest_mismatch");

  const rawSourceAttestation = requireRecord(resolution.source_safety_attestation, "source_safety_attestation_expected_object");
  const sourceAttestation = assertSourceSafetyReviewAttestationV1({
    attestation: rawSourceAttestation,
    binding_digest: input.binding_digest,
    safety_review_ref: input.safety_review_ref,
    safety_feedback_ref: input.safety_feedback_ref,
    source_candidate_package_id: String(rawSourceAttestation.source_candidate_package_id ?? ""),
    source_candidate_package_digest: String(rawSourceAttestation.source_candidate_package_digest ?? ""),
  });
  const lineageAttestation = assertFinalVerifierLineageAttestationV1({
    attestation: resolution.lineage_attestation,
    binding_digest: input.binding_digest,
    candidate_package_ref: input.candidate_package_ref,
    expected_current_candidate_package_digest: input.expected_current_candidate_package_digest,
    safety_review_ref: input.safety_review_ref,
    safety_feedback_ref: input.safety_feedback_ref,
    current_package: currentValidation.value,
    source_safety_attestation: sourceAttestation,
  });

  const hasRevisionNumberMarker = currentValidation.value.revision_number > 0;
  const hasSupersedesMarker = currentValidation.value.supersedes_package_id !== undefined;
  const hasRevisionMetadataMarker = currentValidation.value.revision_metadata !== undefined;
  let validatedSourcePackage: CandidatePackageV1 | undefined;
  let hasDistinctSourceMarker = false;
  if (resolution.source_package !== undefined) {
    const sourceValidation = validateCandidatePackageCanonicalIdentityV1(resolution.source_package);
    if (!sourceValidation.ok) throw new Error("final_verifier_lineage_source_package_canonical_identity_invalid");
    validatedSourcePackage = sourceValidation.value;
    hasDistinctSourceMarker = sourceValidation.value.candidate_package_id !== currentValidation.value.candidate_package_id
      || sourceValidation.value.package_digest !== currentValidation.value.package_digest;
  }
  const revisionMarkerCount = [hasRevisionNumberMarker, hasSupersedesMarker, hasRevisionMetadataMarker, hasDistinctSourceMarker]
    .filter(Boolean).length;

  if (revisionMarkerCount !== 0 && revisionMarkerCount !== 4) {
    throw new Error("final_verifier_lineage_revision_markers_incomplete");
  }

  const unrevised = revisionMarkerCount === 0;

  if (unrevised) {
    assertEqual(sourceAttestation.snapshot_digest, currentValidation.value.snapshot_digest, "final_verifier_lineage_source_snapshot_digest_mismatch");
    assertEqual(sourceAttestation.evidence_bundle_digest, currentValidation.value.evidence_bundle_digest, "final_verifier_lineage_source_evidence_bundle_digest_mismatch");
    assertEqual(sourceAttestation.source_candidate_package_id, currentValidation.value.candidate_package_id, "final_verifier_lineage_unrevised_source_package_id_mismatch");
    assertEqual(sourceAttestation.source_candidate_package_digest, currentValidation.value.package_digest, "final_verifier_lineage_unrevised_source_package_digest_mismatch");
    if (validatedSourcePackage !== undefined) {
      if (validatedSourcePackage.candidate_package_id !== currentValidation.value.candidate_package_id
        || validatedSourcePackage.package_digest !== currentValidation.value.package_digest) {
        throw new Error("final_verifier_lineage_unrevised_source_package_mismatch");
      }
    }
  } else {
    if (!validatedSourcePackage || !currentValidation.value.revision_metadata) throw new Error("final_verifier_lineage_revision_markers_incomplete");
    if (currentValidation.value.supersedes_package_id !== validatedSourcePackage.candidate_package_id) throw new Error("final_verifier_lineage_supersedes_package_id_mismatch");
    if (currentValidation.value.revision_number !== validatedSourcePackage.revision_number + 1) throw new Error("final_verifier_lineage_revision_number_mismatch");
    assertEqual(sourceAttestation.source_candidate_package_id, validatedSourcePackage.candidate_package_id, "final_verifier_lineage_source_package_id_mismatch");
    assertEqual(sourceAttestation.source_candidate_package_digest, validatedSourcePackage.package_digest, "final_verifier_lineage_source_package_digest_mismatch");
    assertEqual(sourceAttestation.snapshot_digest, validatedSourcePackage.snapshot_digest, "final_verifier_lineage_source_snapshot_digest_mismatch");
    assertEqual(sourceAttestation.evidence_bundle_digest, validatedSourcePackage.evidence_bundle_digest, "final_verifier_lineage_source_evidence_bundle_digest_mismatch");
    assertEqual(currentValidation.value.revision_metadata.source_candidate_package_id, validatedSourcePackage.candidate_package_id, "final_verifier_lineage_revision_metadata_source_id_mismatch");
    assertEqual(currentValidation.value.revision_metadata.source_candidate_package_digest, validatedSourcePackage.package_digest, "final_verifier_lineage_revision_metadata_source_digest_mismatch");
    assertEqual(currentValidation.value.revision_metadata.source_safety_review_id, sourceAttestation.safety_review_id, "final_verifier_lineage_revision_metadata_review_id_mismatch");
  }

  return {
    current_package: currentValidation.value as TPackage,
    ...(resolution.source_package === undefined ? {} : { source_package: resolution.source_package as TPackage }),
    source_safety_attestation: sourceAttestation,
    lineage_attestation: lineageAttestation,
  };
}

export function assertSitePolicyAttestationV1(input: {
  readonly attestation: unknown;
  readonly evidence_bundle_ref: string;
  readonly evidence_bundle_digest: PrefixedSha256DigestV1 | string;
  readonly evidence_ref: string;
  readonly source_id: string;
  readonly source_digest: PrefixedSha256DigestV1 | string;
  readonly expected_site_id: string;
  readonly expected_policy_id: string;
  readonly required_allowed_use: "recommendation_support";
}): SitePolicyAttestationV1 {
  const attestation = requireRecord(input.attestation, "site_policy_attestation_expected_object");
  assertExactKeys(attestation, SITE_POLICY_ATTESTATION_KEYS_V1, "site_policy_attestation_invalid_fields");
  assertEqual(attestation.schema_version, SITE_POLICY_ATTESTATION_SCHEMA_VERSION_V1, "site_policy_attestation_schema_version_mismatch");
  for (const field of ["site_id", "policy_id", "policy_version", "evidence_bundle_ref", "evidence_ref", "source_id"] as const) {
    assertNonEmptyString(attestation[field], `site_policy_attestation_${field}_missing`);
  }
  assertDigest(attestation.evidence_bundle_digest, "site_policy_attestation_evidence_bundle_digest_invalid");
  assertDigest(attestation.source_digest, "site_policy_attestation_source_digest_invalid");
  assertTimestamp(attestation.effective_from, "site_policy_attestation_effective_from_invalid");
  assertTimestamp(attestation.effective_until, "site_policy_attestation_effective_until_invalid");
  if (!Array.isArray(attestation.allowed_uses) || !attestation.allowed_uses.every((use) => typeof use === "string" && use.length > 0)) throw new Error("site_policy_attestation_allowed_uses_invalid");
  assertEqual(attestation.status, "active", "site_policy_attestation_status_invalid");
  const resolver = requireRecord(attestation.resolver_attestation, "site_policy_resolver_attestation_expected_object");
  assertExactKeys(resolver, SITE_POLICY_RESOLVER_ATTESTATION_KEYS_V1, "site_policy_resolver_attestation_invalid_fields");
  assertEqual(resolver.resolved_by, "trusted_host", "site_policy_resolver_not_trusted_host");
  assertNonEmptyString(resolver.resolver_id, "site_policy_resolver_id_missing");
  assertTimestamp(resolver.resolved_at, "site_policy_resolved_at_invalid");

  assertEqual(attestation.site_id, input.expected_site_id, "site_policy_attestation_site_id_mismatch");
  assertEqual(attestation.policy_id, input.expected_policy_id, "site_policy_attestation_policy_id_mismatch");
  assertEqual(attestation.evidence_bundle_ref, input.evidence_bundle_ref, "site_policy_attestation_evidence_bundle_ref_mismatch");
  assertEqual(attestation.evidence_bundle_digest, input.evidence_bundle_digest, "site_policy_attestation_evidence_bundle_digest_mismatch");
  assertEqual(attestation.evidence_ref, input.evidence_ref, "site_policy_attestation_evidence_ref_mismatch");
  assertEqual(attestation.source_id, input.source_id, "site_policy_attestation_source_id_mismatch");
  assertEqual(attestation.source_digest, input.source_digest, "site_policy_attestation_source_digest_mismatch");
  assertEqual(resolver.requested_site_id, input.expected_site_id, "site_policy_resolver_requested_site_id_mismatch");
  assertEqual(resolver.requested_policy_id, input.expected_policy_id, "site_policy_resolver_requested_policy_id_mismatch");
  assertEqual(resolver.requested_evidence_ref, input.evidence_ref, "site_policy_resolver_requested_evidence_ref_mismatch");
  assertEqual(resolver.requested_source_id, input.source_id, "site_policy_resolver_requested_source_id_mismatch");
  assertEqual(resolver.requested_source_digest, input.source_digest, "site_policy_resolver_requested_source_digest_mismatch");
  if (!attestation.allowed_uses.includes(input.required_allowed_use)) throw new Error("site_policy_attestation_required_allowed_use_missing");
  const resolvedAt = Date.parse(resolver.resolved_at as string);
  if (resolvedAt < Date.parse(attestation.effective_from as string) || resolvedAt > Date.parse(attestation.effective_until as string)) throw new Error("site_policy_attestation_not_effective_at_resolution");
  return attestation as unknown as SitePolicyAttestationV1;
}

export interface FinalVerificationResultContractV1 {
  readonly schema_version: typeof FINAL_VERIFICATION_RESULT_SCHEMA_VERSION_V1;
  readonly final_verification_ref: string;
  readonly final_verification_digest: PrefixedSha256DigestV1 | string;
  readonly source_candidate_package_id: string;
  readonly source_candidate_package_digest: PrefixedSha256DigestV1 | string;
  readonly execution_status: FinalVerificationExecutionStatusV1;
  readonly decision?: FinalVerificationDecisionV1;
  readonly display_allowed: boolean;
  readonly required_seams_checked: readonly FinalVerificationRequiredSeamV1[];
  readonly reason_codes?: readonly string[];
  readonly check_results?: readonly {
    readonly check_id: string;
    readonly status: "pass" | "fail" | "warn";
    readonly reason_code: string;
  }[];
  readonly idempotency_key?: string;
}

export const FINAL_VERIFIER_STRUCTURED_INDICATION_POLICY_V1 = {
  policy_id: "final_verifier_structured_indication_required.v1",
  effect: "fail_closed_without_structured_action_indication",
  authoritative_source: "candidate.action.indication",
  forbidden_source: "candidate.rationale_free_text",
} as const;

export function actionHasStructuredIndicationV1(action: unknown): boolean {
  if (!action || typeof action !== "object" || Array.isArray(action)) return false;
  const indication = (action as Record<string, unknown>).indication;
  if (!indication || typeof indication !== "object" || Array.isArray(indication)) return false;
  const record = indication as Record<string, unknown>;
  return typeof record.display === "string" && record.display.length > 0
    && Array.isArray(record.source_evidence_refs)
    && record.source_evidence_refs.length > 0
    && record.source_evidence_refs.every((ref) => typeof ref === "string" && ref.length > 0);
}
