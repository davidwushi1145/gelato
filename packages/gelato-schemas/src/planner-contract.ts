import type { EvidenceBundleDigestV1, EvidenceBundleIdV1, EvidenceBundleRefV1 } from "./evidence-bundle.ts";
import {
  canonicalizeJsonV1,
  ONCOLOOP_PREF_SHA256_DIGEST_PATTERN_V1,
  sha256DigestCanonicalJsonV1,
  sortSetLikeArrayV1,
  type DigestDomainV1,
  type PrefixedSha256DigestV1,
} from "./canonical-json.ts";

export const PLANNER_CONTRACT_SCHEMA_VERSION_V1 = "planner_contract.v1" as const;
export const PLANNER_CONTEXT_SCHEMA_VERSION_V1 = "planner_context.v1" as const;
export const GOVERNED_CLAIM_MATCH_RESULT_SCHEMA_VERSION_V1 = "governed_claim_match_result.v1" as const;
export const PLANNER_CANDIDATE_PACKAGE_SCHEMA_VERSION_V1 = "planner_candidate_package.v1" as const;
export const RANK_CANDIDATES_RESULT_SCHEMA_VERSION_V1 = "rank_candidates_result.v1" as const;
export const SAFETY_FEEDBACK_SCHEMA_VERSION_V1 = "safety_feedback.v1" as const;

export const PLANNER_CANDIDATE_ID_DIGEST_DOMAIN_V1: DigestDomainV1 = {
  domain: "planner_candidate_id",
  schema_version: PLANNER_CANDIDATE_PACKAGE_SCHEMA_VERSION_V1,
  canonicalization: "oncoloop_canonical_json.v1",
  digest_algorithm: "sha-256",
  array_policy: {
    patient_evidence_refs: "set_like",
    knowledge_supports: "set_like",
    missing_information: "set_like",
  },
  excluded_fields: ["generated_at", "candidate_package_id", "package_digest"],
} as const;

export const PLANNER_CANDIDATE_PACKAGE_ID_DIGEST_DOMAIN_V1: DigestDomainV1 = {
  domain: "planner_candidate_package_id",
  schema_version: PLANNER_CANDIDATE_PACKAGE_SCHEMA_VERSION_V1,
  canonicalization: "oncoloop_canonical_json.v1",
  digest_algorithm: "sha-256",
  array_policy: {
    candidates: "set_like",
  },
  excluded_fields: ["generated_at", "candidate_package_id", "package_digest"],
} as const;

export const PLANNER_CANDIDATE_PACKAGE_DIGEST_DOMAIN_V1: DigestDomainV1 = {
  domain: "planner_candidate_package",
  schema_version: PLANNER_CANDIDATE_PACKAGE_SCHEMA_VERSION_V1,
  canonicalization: "oncoloop_canonical_json.v1",
  digest_algorithm: "sha-256",
  excluded_fields: ["package_digest"],
} as const;

export const SAFETY_FEEDBACK_DIGEST_DOMAIN_V1: DigestDomainV1 = {
  domain: "planner_safety_feedback",
  schema_version: SAFETY_FEEDBACK_SCHEMA_VERSION_V1,
  canonicalization: "oncoloop_canonical_json.v1",
  digest_algorithm: "sha-256",
} as const;

export const SAFETY_REVISION_FINGERPRINT_DIGEST_DOMAIN_V1: DigestDomainV1 = {
  domain: "planner_safety_revision_fingerprint",
  schema_version: PLANNER_CANDIDATE_PACKAGE_SCHEMA_VERSION_V1,
  canonicalization: "oncoloop_canonical_json.v1",
  digest_algorithm: "sha-256",
} as const;

export const PLANNER_EXECUTION_STATUSES_V1 = ["passed", "blocked", "failed", "unavailable"] as const;
export type PlannerExecutionStatusV1 = typeof PLANNER_EXECUTION_STATUSES_V1[number];

export const PLANNER_OUTCOMES_V1 = ["actionable_candidates", "missing_information", "reference_only", "abstain"] as const;
export type PlannerOutcomeV1 = typeof PLANNER_OUTCOMES_V1[number];

export const UPSTREAM_EVIDENCE_ROLES_V1 = ["can_drive_recommendation", "reference_only", "hypothesis_generating", "feasibility_constraint"] as const;
export type UpstreamEvidenceRoleV1 = typeof UPSTREAM_EVIDENCE_ROLES_V1[number];

export const PLANNER_CLAIM_ROLES_V1 = ["candidate_support", "prerequisite", "contraindication", "reference_only"] as const;
export type PlannerClaimRoleV1 = typeof PLANNER_CLAIM_ROLES_V1[number];

export const PLANNER_CONTEXT_PARTITION_KINDS_V1 = ["governed_claim", "reference_only", "missing_prerequisites", "excluded", "abstain"] as const;
export type PlannerContextPartitionKindV1 = typeof PLANNER_CONTEXT_PARTITION_KINDS_V1[number];

export const PATIENT_PREDICATE_STATUSES_V1 = ["satisfied", "not_satisfied", "unknown"] as const;
export type PatientPredicateStatusV1 = typeof PATIENT_PREDICATE_STATUSES_V1[number];

export const GOVERNED_CLAIM_MATCH_STATUSES_V1 = ["matched", "missing_prerequisites", "conflict", "reference_only", "abstain"] as const;
export type GovernedClaimMatchStatusV1 = typeof GOVERNED_CLAIM_MATCH_STATUSES_V1[number];

export const GOVERNED_CLINICAL_SOURCE_TYPES_V1 = ["guideline", "label", "regulatory", "local_protocol"] as const;
export type GovernedClinicalSourceTypeV1 = typeof GOVERNED_CLINICAL_SOURCE_TYPES_V1[number];

export const CANDIDATE_READINESS_BUCKET_NAMES_V1 = ["ready_for_safety_review", "blocked_by_missing_information", "reference_only", "abstain"] as const;
export type CandidateReadinessBucketNameV1 = typeof CANDIDATE_READINESS_BUCKET_NAMES_V1[number];

export const SAFETY_DECISIONS_V1 = ["allow", "warn", "block", "require_review", "abstain"] as const;
export type SafetyDecisionV1 = typeof SAFETY_DECISIONS_V1[number];

export const SAFETY_SEVERITIES_V1 = ["low", "medium", "high", "critical"] as const;
export type SafetySeverityV1 = typeof SAFETY_SEVERITIES_V1[number];

export interface PlannerRunBindingV1 {
  readonly run_id: string;
  readonly case_id: string;
  readonly patient_id: string;
  readonly snapshot_id: string;
  readonly snapshot_digest: PrefixedSha256DigestV1 | string;
  readonly evidence_bundle_id: EvidenceBundleIdV1 | string;
  readonly evidence_bundle_digest: EvidenceBundleDigestV1 | string;
  readonly objective_id: string;
  readonly objective_type: string;
  readonly objective_digest: PrefixedSha256DigestV1 | string;
  readonly treatment_region: string;
  readonly practice_region: string;
  readonly patient_state_schema_version: string;
  readonly evidence_policy_version: string;
}

export interface ResolvedPlannerInputsV1<TSnapshot = unknown, TEvidenceBundle = unknown> {
  readonly binding: PlannerRunBindingV1;
  readonly locked_snapshot: TSnapshot;
  readonly evidence_bundle: TEvidenceBundle;
  readonly resolver_attestation: {
    readonly snapshot_ref: string;
    readonly evidence_bundle_ref: EvidenceBundleRefV1 | string;
    readonly snapshot_digest: PrefixedSha256DigestV1 | string;
    readonly evidence_bundle_digest: EvidenceBundleDigestV1 | string;
    readonly resolved_by: "trusted_host";
  };
}

export type ClinicalPredicateV1 =
  | { readonly kind: "biomarker_equals"; readonly biomarker_code: string; readonly expected_value: string }
  | { readonly kind: "stage_in"; readonly allowed_stages: readonly string[] }
  | { readonly kind: "organ_function_threshold"; readonly measurement_code: string; readonly operator: ">=" | ">" | "<=" | "<"; readonly value: number; readonly unit: string };

export interface StructuredIndicationV1 {
  /** Structured clinical indication seam for final-verifier FV-1+. Free-text rationale is never authoritative. */
  readonly display: string;
  readonly code?: string;
  readonly clinical_context?: string;
  readonly source_evidence_refs: readonly string[];
}

export type InterventionActionV1 =
  | { readonly kind: "medication"; readonly medication_code: string; readonly medication_name?: string; readonly intent?: string; readonly indication?: StructuredIndicationV1 }
  | { readonly kind: "diagnostic_test"; readonly test_code: string; readonly test_name?: string; readonly specimen?: string; readonly indication?: StructuredIndicationV1 }
  | { readonly kind: "procedure"; readonly procedure_code: string; readonly procedure_name?: string; readonly indication?: StructuredIndicationV1 };

export interface GovernedClinicalClaimV1 {
  readonly claim_id: string;
  readonly knowledge_source_type: GovernedClinicalSourceTypeV1;
  readonly claim_type: string;
  readonly action_payload?: InterventionActionV1;
  readonly applicability_conditions: readonly ClinicalPredicateV1[];
  readonly exclusion_conditions: readonly ClinicalPredicateV1[];
  readonly required_predicates: readonly ClinicalPredicateV1[];
  readonly region: string;
  readonly source_version: string;
  readonly conflict_group_id?: string;
  readonly upstream_evidence_role: UpstreamEvidenceRoleV1;
  readonly planner_claim_role: PlannerClaimRoleV1;
  readonly allowed_uses: readonly string[];
  readonly canonical_citation: string;
}

export interface KnowledgeSupportV1 {
  readonly evidence_ref: string;
  readonly source_type: GovernedClinicalSourceTypeV1;
  readonly trust_tier: string;
  readonly upstream_evidence_role: UpstreamEvidenceRoleV1;
  readonly planner_claim_role: PlannerClaimRoleV1;
  readonly region: string;
  readonly canonical_citation: string;
}

export interface PlannerContextSourcePartitionV1 {
  readonly partition: PlannerContextPartitionKindV1;
  readonly source_ref: string;
  readonly reason_codes: readonly string[];
  readonly source_type?: string;
  readonly planner_claim_role?: PlannerClaimRoleV1;
}

export interface PatientPredicateEvidenceV1 {
  readonly predicate: ClinicalPredicateV1;
  readonly status: PatientPredicateStatusV1;
  readonly patient_evidence_refs: readonly string[];
  readonly reason_codes: readonly string[];
}

export interface PlannerCandidateV1 {
  readonly candidate_id: string;
  readonly action?: InterventionActionV1;
  readonly candidate_category: CandidateReadinessBucketNameV1;
  readonly rationale: string;
  readonly planner_confidence: number;
  readonly patient_evidence_refs: readonly string[];
  readonly knowledge_supports: readonly KnowledgeSupportV1[];
  readonly missing_information: readonly string[];
  readonly safety_questions: readonly string[];
  readonly requires_safety_review: boolean;
}

export interface PlannerCandidateIdentityInputV1 {
  readonly binding: PlannerRunBindingV1;
  readonly planner_context_id: string;
  readonly planner_context_digest: PrefixedSha256DigestV1 | string;
  readonly candidate_category: CandidateReadinessBucketNameV1;
  readonly source_match_id?: string;
  readonly source_claim_id?: string;
  readonly action?: InterventionActionV1;
  readonly patient_evidence_refs: readonly string[];
  readonly knowledge_supports: readonly KnowledgeSupportV1[];
  readonly missing_information: readonly string[];
}

export interface CandidateReadinessBucketsV1 {
  readonly ready_for_safety_review: readonly string[];
  readonly blocked_by_missing_information: readonly string[];
  readonly reference_only: readonly string[];
  readonly abstain: readonly string[];
}

export interface PlannerContextV1 {
  readonly schema_version: typeof PLANNER_CONTEXT_SCHEMA_VERSION_V1;
  readonly binding: PlannerRunBindingV1;
  readonly planner_context_id: string;
  readonly planner_context_digest: PrefixedSha256DigestV1 | string;
  readonly governed_claims: readonly GovernedClinicalClaimV1[];
  readonly patient_evidence_refs: readonly string[];
  readonly source_partitions: readonly PlannerContextSourcePartitionV1[];
  readonly patient_predicates: readonly PatientPredicateEvidenceV1[];
  readonly missing_prerequisites: readonly string[];
  readonly warnings: readonly string[];
  readonly policy_summary: Record<string, unknown>;
}

export interface GovernedClaimMatchEntryV1 {
  readonly match_id: string;
  readonly claim_id: string;
  readonly match_status: GovernedClaimMatchStatusV1;
  readonly patient_evidence_refs: readonly string[];
  readonly knowledge_evidence_refs: readonly string[];
  readonly satisfied_predicates: readonly string[];
  readonly missing_prerequisites: readonly string[];
  readonly conflicts: readonly string[];
  readonly reason_codes: readonly string[];
}

export interface GovernedClaimMatchResultV1 {
  readonly schema_version: typeof GOVERNED_CLAIM_MATCH_RESULT_SCHEMA_VERSION_V1;
  readonly binding: PlannerRunBindingV1;
  readonly result_id: string;
  readonly planner_context_id: string;
  readonly planner_context_digest: PrefixedSha256DigestV1 | string;
  readonly result_role: "public_explanatory_non_authoritative";
  readonly authoritative_for_candidate_generation: false;
  readonly generated_from: "trusted_context_resolver" | "non_production_direct_context_compat";
  readonly matches: readonly GovernedClaimMatchEntryV1[];
  readonly missing_prerequisites: readonly GovernedClaimMatchEntryV1[];
  readonly conflicts: readonly GovernedClaimMatchEntryV1[];
  readonly reference_only: readonly GovernedClaimMatchEntryV1[];
  readonly abstain: readonly GovernedClaimMatchEntryV1[];
  readonly warnings: readonly string[];
  readonly reason_codes: readonly string[];
}

export interface CandidatePackageV1 {
  readonly schema_version: typeof PLANNER_CANDIDATE_PACKAGE_SCHEMA_VERSION_V1;
  readonly candidate_package_id: string;
  readonly package_digest: PrefixedSha256DigestV1 | string;
  readonly planner_context_id: string;
  readonly planner_context_digest: PrefixedSha256DigestV1 | string;
  readonly binding: PlannerRunBindingV1;
  readonly snapshot_digest: PrefixedSha256DigestV1 | string;
  readonly evidence_bundle_digest: EvidenceBundleDigestV1 | string;
  readonly objective_id: string;
  readonly objective_digest: PrefixedSha256DigestV1 | string;
  readonly treatment_region: string;
  readonly practice_region: string;
  readonly generated_at: string;
  readonly revision_number: number;
  readonly supersedes_package_id?: string;
  readonly candidates: readonly PlannerCandidateV1[];
  readonly readiness_buckets: CandidateReadinessBucketsV1;
  readonly policy_summary: Record<string, unknown>;
  readonly revision_metadata?: {
    readonly source_safety_review_id: string;
    /** Optional in v1 for brownfield compatibility; required by final-verifier lineage resolver policy before display. */
    readonly source_candidate_package_id?: string;
    /** Optional in v1 for brownfield compatibility; required by final-verifier lineage resolver policy before display. */
    readonly source_candidate_package_digest?: PrefixedSha256DigestV1 | string;
    readonly removed_candidate_ids: readonly string[];
    readonly block_reason_codes: readonly string[];
    readonly downgraded_candidate_ids: readonly string[];
  };
}

export type CandidatePackageIdentityInputV1 = Omit<CandidatePackageV1, "candidate_package_id" | "package_digest">;

export interface RankCandidatesResultV1 {
  readonly schema_version: typeof RANK_CANDIDATES_RESULT_SCHEMA_VERSION_V1;
  readonly binding: PlannerRunBindingV1;
  readonly source_candidate_package_id: string;
  readonly source_candidate_package_digest: PrefixedSha256DigestV1 | string;
  readonly safety_status: "unreviewed";
  readonly readiness_buckets: CandidateReadinessBucketsV1;
  readonly ranked_candidate_ids: readonly string[];
  readonly reason_codes: readonly string[];
}

export interface SafetyCandidateDecisionV1 {
  readonly candidate_id: string;
  readonly decision: SafetyDecisionV1;
  readonly severity: SafetySeverityV1;
  readonly reason_codes: readonly string[];
  readonly added_safety_questions?: readonly string[];
  readonly requested_information?: readonly string[];
}

export interface SafetyFeedbackV1 {
  readonly schema_version: typeof SAFETY_FEEDBACK_SCHEMA_VERSION_V1;
  readonly safety_review_id: string;
  readonly source_candidate_package_id: string;
  readonly source_candidate_package_digest: PrefixedSha256DigestV1 | string;
  readonly snapshot_digest: PrefixedSha256DigestV1 | string;
  readonly planner_context_digest: PrefixedSha256DigestV1 | string;
  readonly safety_policy_version: string;
  readonly decisions: readonly SafetyCandidateDecisionV1[];
}

export interface SafetyFeedbackAggregateV1 {
  readonly decision: SafetyDecisionV1;
  readonly severity: SafetySeverityV1;
}

const SAFETY_DECISION_PRECEDENCE_V1: Record<SafetyDecisionV1, number> = {
  allow: 0,
  abstain: 1,
  warn: 2,
  require_review: 3,
  block: 4,
};

const SAFETY_SEVERITY_PRECEDENCE_V1: Record<SafetySeverityV1, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

export function aggregateSafetyFeedbackDecisionsV1(
  decisions: readonly SafetyCandidateDecisionV1[],
): SafetyFeedbackAggregateV1 {
  if (decisions.length === 0) return { decision: "abstain", severity: "low" };

  let decision: SafetyDecisionV1 = "allow";
  let severity: SafetySeverityV1 = "low";
  for (const candidate of decisions) {
    if (SAFETY_DECISION_PRECEDENCE_V1[candidate.decision] > SAFETY_DECISION_PRECEDENCE_V1[decision]) {
      decision = candidate.decision;
    }
    if (SAFETY_SEVERITY_PRECEDENCE_V1[candidate.severity] > SAFETY_SEVERITY_PRECEDENCE_V1[severity]) {
      severity = candidate.severity;
    }
  }
  return { decision, severity };
}

export interface SafetyRevisionFingerprintInputV1 {
  readonly source_candidate_package_id: string;
  readonly source_candidate_package_digest: PrefixedSha256DigestV1 | string;
  readonly safety_review_id: string;
  readonly safety_feedback_digest: PrefixedSha256DigestV1 | string;
  readonly safety_policy_version: string;
  readonly revision_policy_version: string;
}

export interface PlannerToolResultV1<TDetails = unknown> {
  readonly execution_status: PlannerExecutionStatusV1;
  readonly planning_outcome?: PlannerOutcomeV1;
  readonly details?: TDetails;
  readonly warnings: readonly string[];
  readonly reason_codes: readonly string[];
}

export interface PlannerContractValidationIssueV1 {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

function canonicalCandidateIdentityPayloadV1(input: PlannerCandidateIdentityInputV1): Record<string, unknown> {
  return {
    digest_domain: PLANNER_CANDIDATE_ID_DIGEST_DOMAIN_V1,
    binding: {
      run_id: input.binding.run_id,
      case_id: input.binding.case_id,
      patient_id: input.binding.patient_id,
      snapshot_id: input.binding.snapshot_id,
      snapshot_digest: input.binding.snapshot_digest,
      evidence_bundle_id: input.binding.evidence_bundle_id,
      evidence_bundle_digest: input.binding.evidence_bundle_digest,
      objective_id: input.binding.objective_id,
      objective_type: input.binding.objective_type,
      objective_digest: input.binding.objective_digest,
      treatment_region: input.binding.treatment_region,
      practice_region: input.binding.practice_region,
      patient_state_schema_version: input.binding.patient_state_schema_version,
      evidence_policy_version: input.binding.evidence_policy_version,
    },
    planner_context_id: input.planner_context_id,
    planner_context_digest: input.planner_context_digest,
    candidate_category: input.candidate_category,
    source_match_id: input.source_match_id,
    source_claim_id: input.source_claim_id,
    action: input.action,
    patient_evidence_refs: sortSetLikeArrayV1([...input.patient_evidence_refs]),
    knowledge_supports: sortSetLikeArrayV1([...input.knowledge_supports]),
    missing_information: sortSetLikeArrayV1([...input.missing_information]),
  };
}

export function computePlannerCandidateIdV1(input: PlannerCandidateIdentityInputV1): string {
  const digest = sha256DigestCanonicalJsonV1(canonicalCandidateIdentityPayloadV1(input));
  return `planner_candidate_v1_${digest.slice("sha256:".length, "sha256:".length + 32)}`;
}

function candidatePackageIdPayloadV1(packageValue: CandidatePackageIdentityInputV1 | CandidatePackageV1): Record<string, unknown> {
  const {
    candidate_package_id: _candidatePackageId,
    package_digest: _packageDigest,
    generated_at: _generatedAt,
    candidates,
    ...semanticPackage
  } = packageValue as CandidatePackageV1;
  return {
    digest_domain: PLANNER_CANDIDATE_PACKAGE_ID_DIGEST_DOMAIN_V1,
    package: {
      ...semanticPackage,
      candidates: sortSetLikeArrayV1([...(candidates ?? [])]),
    },
  };
}

export function canonicalizeCandidatePackageReplayV1(packageValue: CandidatePackageIdentityInputV1 | CandidatePackageV1): string {
  return canonicalizeJsonV1(candidatePackageIdPayloadV1(packageValue));
}

export function computeCandidatePackageIdV1(packageValue: CandidatePackageIdentityInputV1 | CandidatePackageV1): string {
  const digest = sha256DigestCanonicalJsonV1(candidatePackageIdPayloadV1(packageValue));
  return `candidate_package_v1_${digest.slice("sha256:".length, "sha256:".length + 32)}`;
}

export function computeCandidatePackageDigestV1(
  packageValue: CandidatePackageV1 | (CandidatePackageIdentityInputV1 & { readonly candidate_package_id: string; readonly package_digest?: PrefixedSha256DigestV1 | string }),
): PrefixedSha256DigestV1 {
  const { package_digest: _packageDigest, ...packageWithoutDigest } = packageValue as CandidatePackageV1;
  return sha256DigestCanonicalJsonV1({
    digest_domain: PLANNER_CANDIDATE_PACKAGE_DIGEST_DOMAIN_V1,
    package: packageWithoutDigest,
  });
}

export function stampCandidatePackageIdentityV1(packageValue: CandidatePackageIdentityInputV1): CandidatePackageV1 {
  const candidate_package_id = computeCandidatePackageIdV1(packageValue);
  const packageWithoutDigest = { ...packageValue, candidate_package_id };
  const package_digest = computeCandidatePackageDigestV1(packageWithoutDigest);
  return { ...packageWithoutDigest, package_digest };
}

export function computeSafetyFeedbackDigestV1(value: SafetyFeedbackV1): PrefixedSha256DigestV1 {
  return sha256DigestCanonicalJsonV1({
    digest_domain: SAFETY_FEEDBACK_DIGEST_DOMAIN_V1,
    safety_feedback: value,
  });
}

export function computeSafetyRevisionFingerprintV1(input: SafetyRevisionFingerprintInputV1): PrefixedSha256DigestV1 {
  return sha256DigestCanonicalJsonV1({
    digest_domain: SAFETY_REVISION_FINGERPRINT_DIGEST_DOMAIN_V1,
    revision: input,
  });
}

export type PlannerContractValidationResultV1<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: PlannerContractValidationIssueV1[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function push(errors: PlannerContractValidationIssueV1[], path: string, code: string, message: string): void {
  errors.push({ path, code, message });
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isPrefixedSha256Digest(value: unknown): value is PrefixedSha256DigestV1 {
  return typeof value === "string" && ONCOLOOP_PREF_SHA256_DIGEST_PATTERN_V1.test(value);
}

function isEnumValue<T extends readonly string[]>(value: unknown, allowed: T): value is T[number] {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

const PLANNER_RUN_BINDING_KEYS_V1 = [
  "run_id",
  "case_id",
  "patient_id",
  "snapshot_id",
  "snapshot_digest",
  "evidence_bundle_id",
  "evidence_bundle_digest",
  "objective_id",
  "objective_type",
  "objective_digest",
  "treatment_region",
  "practice_region",
  "patient_state_schema_version",
  "evidence_policy_version",
] as const;

const PLANNER_RUN_BINDING_DIGEST_KEYS_V1 = new Set<keyof PlannerRunBindingV1>([
  "snapshot_digest",
  "evidence_bundle_digest",
  "objective_digest",
]);

const CLINICAL_PREDICATE_KINDS_V1 = ["biomarker_equals", "stage_in", "organ_function_threshold"] as const;
const INTERVENTION_ACTION_KINDS_V1 = ["medication", "diagnostic_test", "procedure"] as const;

const GOVERNED_CLINICAL_CLAIM_KEYS_V1 = [
  "claim_id",
  "knowledge_source_type",
  "claim_type",
  "action_payload",
  "applicability_conditions",
  "exclusion_conditions",
  "required_predicates",
  "region",
  "source_version",
  "conflict_group_id",
  "upstream_evidence_role",
  "planner_claim_role",
  "allowed_uses",
  "canonical_citation",
] as const;

const PLANNER_CONTEXT_SOURCE_PARTITION_KEYS_V1 = ["partition", "source_ref", "reason_codes", "source_type", "planner_claim_role"] as const;
const PATIENT_PREDICATE_EVIDENCE_KEYS_V1 = ["predicate", "status", "patient_evidence_refs", "reason_codes"] as const;
const PLANNER_CONTEXT_KEYS_V1 = [
  "schema_version",
  "binding",
  "planner_context_id",
  "planner_context_digest",
  "governed_claims",
  "patient_evidence_refs",
  "source_partitions",
  "patient_predicates",
  "missing_prerequisites",
  "warnings",
  "policy_summary",
] as const;

const KNOWLEDGE_SUPPORT_KEYS_V1 = [
  "evidence_ref",
  "source_type",
  "trust_tier",
  "upstream_evidence_role",
  "planner_claim_role",
  "region",
  "canonical_citation",
] as const;

const PLANNER_CANDIDATE_KEYS_V1 = [
  "candidate_id",
  "action",
  "candidate_category",
  "rationale",
  "planner_confidence",
  "patient_evidence_refs",
  "knowledge_supports",
  "missing_information",
  "safety_questions",
  "requires_safety_review",
] as const;

const CANDIDATE_READINESS_BUCKET_KEYS_V1 = [
  "ready_for_safety_review",
  "blocked_by_missing_information",
  "reference_only",
  "abstain",
] as const;

const STRUCTURED_INDICATION_KEYS_V1 = ["display", "code", "clinical_context", "source_evidence_refs"] as const;

const CANDIDATE_PACKAGE_REVISION_METADATA_KEYS_V1 = [
  "source_safety_review_id",
  "source_candidate_package_id",
  "source_candidate_package_digest",
  "removed_candidate_ids",
  "block_reason_codes",
  "downgraded_candidate_ids",
] as const;

const CANDIDATE_PACKAGE_KEYS_V1 = [
  "schema_version",
  "candidate_package_id",
  "package_digest",
  "planner_context_id",
  "planner_context_digest",
  "binding",
  "snapshot_digest",
  "evidence_bundle_digest",
  "objective_id",
  "objective_digest",
  "treatment_region",
  "practice_region",
  "generated_at",
  "revision_number",
  "supersedes_package_id",
  "candidates",
  "readiness_buckets",
  "policy_summary",
  "revision_metadata",
] as const;

const RANK_CANDIDATES_RESULT_KEYS_V1 = [
  "schema_version",
  "binding",
  "source_candidate_package_id",
  "source_candidate_package_digest",
  "safety_status",
  "readiness_buckets",
  "ranked_candidate_ids",
  "reason_codes",
] as const;

const SAFETY_FEEDBACK_KEYS_V1 = [
  "schema_version",
  "safety_review_id",
  "source_candidate_package_id",
  "source_candidate_package_digest",
  "snapshot_digest",
  "planner_context_digest",
  "safety_policy_version",
  "decisions",
] as const;

const SAFETY_CANDIDATE_DECISION_KEYS_V1 = [
  "candidate_id",
  "decision",
  "severity",
  "reason_codes",
  "added_safety_questions",
  "requested_information",
] as const;

const GOVERNED_CLAIM_MATCH_ENTRY_KEYS_V1 = [
  "match_id",
  "claim_id",
  "match_status",
  "patient_evidence_refs",
  "knowledge_evidence_refs",
  "satisfied_predicates",
  "missing_prerequisites",
  "conflicts",
  "reason_codes",
] as const;

const GOVERNED_CLAIM_MATCH_RESULT_KEYS_V1 = [
  "schema_version",
  "binding",
  "result_id",
  "planner_context_id",
  "planner_context_digest",
  "result_role",
  "authoritative_for_candidate_generation",
  "generated_from",
  "matches",
  "missing_prerequisites",
  "conflicts",
  "reference_only",
  "abstain",
  "warnings",
  "reason_codes",
] as const;

function requireStringField(errors: PlannerContractValidationIssueV1[], record: Record<string, unknown>, key: string, path: string): void {
  if (!isNonEmptyString(record[key])) push(errors, path, "missing_required_string", `${key} is required`);
}

function requireDigestField(errors: PlannerContractValidationIssueV1[], record: Record<string, unknown>, key: string, path: string): void {
  if (!isNonEmptyString(record[key])) {
    push(errors, path, "missing_required_string", `${key} is required`);
    return;
  }
  if (!isPrefixedSha256Digest(record[key])) push(errors, path, "invalid_digest", `${key} must match sha256:<64 lowercase hex chars>`);
}

function requireStringArrayField(errors: PlannerContractValidationIssueV1[], record: Record<string, unknown>, key: string, path: string): void {
  if (!Array.isArray(record[key]) || !(record[key] as unknown[]).every(isNonEmptyString)) push(errors, path, "invalid_string_array", `${key} must be an array of non-empty strings`);
}

function requireBooleanField(errors: PlannerContractValidationIssueV1[], record: Record<string, unknown>, key: string, path: string): void {
  if (typeof record[key] !== "boolean") push(errors, path, "invalid_boolean", `${key} must be a boolean`);
}

function rejectUnknownKeys(errors: PlannerContractValidationIssueV1[], record: Record<string, unknown>, allowed: readonly string[], path: string, code = "unknown_key"): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) push(errors, `${path}.${key}`, code, `${key} is not allowed`);
  }
}

function validateClinicalPredicateInto(value: unknown, path: string, errors: PlannerContractValidationIssueV1[]): void {
  if (!isRecord(value)) {
    push(errors, path, "invalid_predicate", "predicate must be a structured clinical predicate object");
    return;
  }
  if (!isEnumValue(value.kind, CLINICAL_PREDICATE_KINDS_V1)) {
    push(errors, `${path}.kind`, "invalid_predicate_kind", "predicate.kind must be biomarker_equals, stage_in, or organ_function_threshold");
    return;
  }
  if (value.kind === "biomarker_equals") {
    rejectUnknownKeys(errors, value, ["kind", "biomarker_code", "expected_value"], path);
    requireStringField(errors, value, "biomarker_code", `${path}.biomarker_code`);
    requireStringField(errors, value, "expected_value", `${path}.expected_value`);
    return;
  }
  if (value.kind === "stage_in") {
    rejectUnknownKeys(errors, value, ["kind", "allowed_stages"], path);
    requireStringArrayField(errors, value, "allowed_stages", `${path}.allowed_stages`);
    return;
  }
  rejectUnknownKeys(errors, value, ["kind", "measurement_code", "operator", "value", "unit"], path);
  requireStringField(errors, value, "measurement_code", `${path}.measurement_code`);
  if (!isEnumValue(value.operator, [">=", ">", "<=", "<"] as const)) push(errors, `${path}.operator`, "invalid_operator", "operator must be >=, >, <=, or <");
  if (typeof value.value !== "number" || !Number.isFinite(value.value)) push(errors, `${path}.value`, "invalid_threshold_value", "value must be a finite number");
  requireStringField(errors, value, "unit", `${path}.unit`);
}

function validateStructuredIndicationInto(value: unknown, path: string, errors: PlannerContractValidationIssueV1[]): void {
  if (!isRecord(value)) {
    push(errors, path, "invalid_structured_indication", "indication must be a structured indication object");
    return;
  }
  rejectUnknownKeys(errors, value, STRUCTURED_INDICATION_KEYS_V1, path, "unknown_structured_indication_key");
  requireStringField(errors, value, "display", `${path}.display`);
  requireStringArrayField(errors, value, "source_evidence_refs", `${path}.source_evidence_refs`);
  if (Array.isArray(value.source_evidence_refs) && value.source_evidence_refs.length === 0) push(errors, `${path}.source_evidence_refs`, "missing_indication_evidence_refs", "structured indication requires at least one source evidence ref");
  if ("code" in value && value.code !== undefined) requireStringField(errors, value, "code", `${path}.code`);
  if ("clinical_context" in value && value.clinical_context !== undefined) requireStringField(errors, value, "clinical_context", `${path}.clinical_context`);
}

function validateInterventionActionInto(value: unknown, path: string, errors: PlannerContractValidationIssueV1[]): void {
  if (!isRecord(value)) {
    push(errors, path, "invalid_action", "action must be a structured intervention action object");
    return;
  }
  if (!isEnumValue(value.kind, INTERVENTION_ACTION_KINDS_V1)) {
    push(errors, `${path}.kind`, "invalid_action_kind", "action.kind must be medication, diagnostic_test, or procedure");
    return;
  }
  if (value.kind === "medication") {
    rejectUnknownKeys(errors, value, ["kind", "medication_code", "medication_name", "intent", "indication"], path);
    requireStringField(errors, value, "medication_code", `${path}.medication_code`);
    if ("indication" in value && value.indication !== undefined && value.indication !== null) validateStructuredIndicationInto(value.indication, `${path}.indication`, errors);
    return;
  }
  if (value.kind === "diagnostic_test") {
    rejectUnknownKeys(errors, value, ["kind", "test_code", "test_name", "specimen", "indication"], path);
    requireStringField(errors, value, "test_code", `${path}.test_code`);
    if ("indication" in value && value.indication !== undefined && value.indication !== null) validateStructuredIndicationInto(value.indication, `${path}.indication`, errors);
    return;
  }
  rejectUnknownKeys(errors, value, ["kind", "procedure_code", "procedure_name", "indication"], path);
  requireStringField(errors, value, "procedure_code", `${path}.procedure_code`);
  if ("indication" in value && value.indication !== undefined && value.indication !== null) validateStructuredIndicationInto(value.indication, `${path}.indication`, errors);
}

function validateKnowledgeSupportsInto(value: unknown, path: string, errors: PlannerContractValidationIssueV1[]): void {
  if (!Array.isArray(value)) {
    push(errors, path, "invalid_knowledge_supports", "knowledge_supports must be an array");
    return;
  }
  value.forEach((support, index) => {
    const supportPath = `${path}[${index}]`;
    if (!isRecord(support)) {
      push(errors, supportPath, "invalid_knowledge_support", "knowledge support must be an object");
      return;
    }
    rejectUnknownKeys(errors, support, KNOWLEDGE_SUPPORT_KEYS_V1, supportPath, "unknown_knowledge_support_key");
    for (const key of ["evidence_ref", "trust_tier", "region", "canonical_citation"] as const) {
      requireStringField(errors, support, key, `${supportPath}.${key}`);
    }
    if (!isEnumValue(support.source_type, GOVERNED_CLINICAL_SOURCE_TYPES_V1)) push(errors, `${supportPath}.source_type`, "invalid_source_type", "invalid governed clinical source type");
    if (!isEnumValue(support.upstream_evidence_role, UPSTREAM_EVIDENCE_ROLES_V1)) push(errors, `${supportPath}.upstream_evidence_role`, "invalid_upstream_evidence_role", "invalid upstream evidence role");
    if (!isEnumValue(support.planner_claim_role, PLANNER_CLAIM_ROLES_V1)) push(errors, `${supportPath}.planner_claim_role`, "invalid_planner_claim_role", "invalid planner claim role");
  });
}

function validatePredicateArrayInto(value: unknown, path: string, errors: PlannerContractValidationIssueV1[]): void {
  if (!Array.isArray(value)) {
    push(errors, path, "invalid_predicate_array", "predicate field must be an array");
    return;
  }
  value.forEach((predicate, index) => validateClinicalPredicateInto(predicate, `${path}[${index}]`, errors));
}

function validateGovernedClinicalClaimInto(value: unknown, path: string, errors: PlannerContractValidationIssueV1[]): void {
  if (!isRecord(value)) {
    push(errors, path, "invalid_governed_claim", "governed claim must be an object");
    return;
  }
  rejectUnknownKeys(errors, value, GOVERNED_CLINICAL_CLAIM_KEYS_V1, path);
  for (const key of ["claim_id", "claim_type", "region", "source_version", "canonical_citation"] as const) {
    requireStringField(errors, value, key, `${path}.${key}`);
  }
  if (!isEnumValue(value.knowledge_source_type, GOVERNED_CLINICAL_SOURCE_TYPES_V1)) push(errors, `${path}.knowledge_source_type`, "invalid_source_type", "invalid governed clinical source type");
  if (!isEnumValue(value.upstream_evidence_role, UPSTREAM_EVIDENCE_ROLES_V1)) push(errors, `${path}.upstream_evidence_role`, "invalid_upstream_evidence_role", "invalid upstream evidence role");
  if (!isEnumValue(value.planner_claim_role, PLANNER_CLAIM_ROLES_V1)) push(errors, `${path}.planner_claim_role`, "invalid_planner_claim_role", "invalid planner claim role");
  requireStringArrayField(errors, value, "allowed_uses", `${path}.allowed_uses`);
  validatePredicateArrayInto(value.applicability_conditions, `${path}.applicability_conditions`, errors);
  validatePredicateArrayInto(value.exclusion_conditions, `${path}.exclusion_conditions`, errors);
  validatePredicateArrayInto(value.required_predicates, `${path}.required_predicates`, errors);
  if ("action_payload" in value && value.action_payload !== undefined && value.action_payload !== null) validateInterventionActionInto(value.action_payload, `${path}.action_payload`, errors);
}

function validateContextSourcePartitionInto(value: unknown, path: string, errors: PlannerContractValidationIssueV1[]): void {
  if (!isRecord(value)) {
    push(errors, path, "invalid_source_partition", "source partition must be an object");
    return;
  }
  rejectUnknownKeys(errors, value, PLANNER_CONTEXT_SOURCE_PARTITION_KEYS_V1, path);
  if (!isEnumValue(value.partition, PLANNER_CONTEXT_PARTITION_KINDS_V1)) push(errors, `${path}.partition`, "invalid_partition", "invalid context partition");
  requireStringField(errors, value, "source_ref", `${path}.source_ref`);
  requireStringArrayField(errors, value, "reason_codes", `${path}.reason_codes`);
  if ("source_type" in value && value.source_type !== undefined) requireStringField(errors, value, "source_type", `${path}.source_type`);
  if ("planner_claim_role" in value && value.planner_claim_role !== undefined && !isEnumValue(value.planner_claim_role, PLANNER_CLAIM_ROLES_V1)) push(errors, `${path}.planner_claim_role`, "invalid_planner_claim_role", "invalid planner claim role");
}

function validatePatientPredicateEvidenceInto(value: unknown, path: string, errors: PlannerContractValidationIssueV1[]): void {
  if (!isRecord(value)) {
    push(errors, path, "invalid_patient_predicate", "patient predicate evidence must be an object");
    return;
  }
  rejectUnknownKeys(errors, value, PATIENT_PREDICATE_EVIDENCE_KEYS_V1, path);
  validateClinicalPredicateInto(value.predicate, `${path}.predicate`, errors);
  if (!isEnumValue(value.status, PATIENT_PREDICATE_STATUSES_V1)) push(errors, `${path}.status`, "invalid_patient_predicate_status", "invalid patient predicate status");
  requireStringArrayField(errors, value, "patient_evidence_refs", `${path}.patient_evidence_refs`);
  requireStringArrayField(errors, value, "reason_codes", `${path}.reason_codes`);
}

export function validatePlannerRunBindingV1(value: unknown): PlannerContractValidationResultV1<PlannerRunBindingV1> {
  const errors: PlannerContractValidationIssueV1[] = [];
  if (!isRecord(value)) return { ok: false, errors: [{ path: "$", code: "expected_object", message: "binding must be an object" }] };
  const allowed = new Set<string>(PLANNER_RUN_BINDING_KEYS_V1);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) push(errors, `$.${key}`, "unknown_binding_key", `${key} is not allowed in PlannerRunBindingV1`);
  }
  for (const key of PLANNER_RUN_BINDING_KEYS_V1) {
    if (PLANNER_RUN_BINDING_DIGEST_KEYS_V1.has(key)) requireDigestField(errors, value, key, `$.${key}`);
    else requireStringField(errors, value, key, `$.${key}`);
  }
  if (errors.length > 0) return { ok: false, errors };
  const sanitized = Object.fromEntries(PLANNER_RUN_BINDING_KEYS_V1.map((key) => [key, value[key]])) as unknown as PlannerRunBindingV1;
  return { ok: true, value: sanitized };
}

export function validateGovernedClinicalClaimV1(value: unknown): PlannerContractValidationResultV1<GovernedClinicalClaimV1> {
  const errors: PlannerContractValidationIssueV1[] = [];
  validateGovernedClinicalClaimInto(value, "$", errors);
  return errors.length === 0 ? { ok: true, value: value as unknown as GovernedClinicalClaimV1 } : { ok: false, errors };
}

export function validatePlannerContextV1(value: unknown): PlannerContractValidationResultV1<PlannerContextV1> {
  const errors: PlannerContractValidationIssueV1[] = [];
  if (!isRecord(value)) return { ok: false, errors: [{ path: "$", code: "expected_object", message: "planner context must be an object" }] };
  rejectUnknownKeys(errors, value, PLANNER_CONTEXT_KEYS_V1, "$", "unknown_planner_context_key");
  if (value.schema_version !== PLANNER_CONTEXT_SCHEMA_VERSION_V1) push(errors, "$.schema_version", "invalid_schema_version", "invalid planner context schema version");
  requireStringField(errors, value, "planner_context_id", "$.planner_context_id");
  requireDigestField(errors, value, "planner_context_digest", "$.planner_context_digest");
  const binding = validatePlannerRunBindingV1(value.binding);
  if (!binding.ok) errors.push(...binding.errors.map((error) => ({ ...error, path: `$.binding${error.path.slice(1)}` })));

  if (!Array.isArray(value.governed_claims)) push(errors, "$.governed_claims", "invalid_governed_claims", "governed_claims must be an array");
  else value.governed_claims.forEach((claim, index) => validateGovernedClinicalClaimInto(claim, `$.governed_claims[${index}]`, errors));

  requireStringArrayField(errors, value, "patient_evidence_refs", "$.patient_evidence_refs");

  if (!Array.isArray(value.source_partitions)) push(errors, "$.source_partitions", "invalid_source_partitions", "source_partitions must be an array");
  else value.source_partitions.forEach((partition, index) => validateContextSourcePartitionInto(partition, `$.source_partitions[${index}]`, errors));

  if (!Array.isArray(value.patient_predicates)) push(errors, "$.patient_predicates", "invalid_patient_predicates", "patient_predicates must be an array");
  else value.patient_predicates.forEach((predicate, index) => validatePatientPredicateEvidenceInto(predicate, `$.patient_predicates[${index}]`, errors));

  requireStringArrayField(errors, value, "missing_prerequisites", "$.missing_prerequisites");
  requireStringArrayField(errors, value, "warnings", "$.warnings");
  if (!isRecord(value.policy_summary)) push(errors, "$.policy_summary", "invalid_policy_summary", "policy_summary must be an object");
  return errors.length === 0 ? { ok: true, value: value as unknown as PlannerContextV1 } : { ok: false, errors };
}

function validateGovernedClaimMatchEntryInto(value: unknown, path: string, errors: PlannerContractValidationIssueV1[], expectedStatus?: GovernedClaimMatchStatusV1): void {
  if (!isRecord(value)) {
    push(errors, path, "invalid_match_entry", "match entry must be an object");
    return;
  }
  rejectUnknownKeys(errors, value, GOVERNED_CLAIM_MATCH_ENTRY_KEYS_V1, path);
  requireStringField(errors, value, "match_id", `${path}.match_id`);
  requireStringField(errors, value, "claim_id", `${path}.claim_id`);
  if (!isEnumValue(value.match_status, GOVERNED_CLAIM_MATCH_STATUSES_V1)) {
    push(errors, `${path}.match_status`, "invalid_match_status", "invalid governed claim match status");
  } else if (expectedStatus && value.match_status !== expectedStatus) {
    push(errors, `${path}.match_status`, "match_status_bucket_mismatch", `entry in this bucket must have ${expectedStatus} status`);
  }
  requireStringArrayField(errors, value, "patient_evidence_refs", `${path}.patient_evidence_refs`);
  requireStringArrayField(errors, value, "knowledge_evidence_refs", `${path}.knowledge_evidence_refs`);
  requireStringArrayField(errors, value, "satisfied_predicates", `${path}.satisfied_predicates`);
  requireStringArrayField(errors, value, "missing_prerequisites", `${path}.missing_prerequisites`);
  requireStringArrayField(errors, value, "conflicts", `${path}.conflicts`);
  requireStringArrayField(errors, value, "reason_codes", `${path}.reason_codes`);
}

export function validateGovernedClaimMatchResultV1(value: unknown): PlannerContractValidationResultV1<GovernedClaimMatchResultV1> {
  const errors: PlannerContractValidationIssueV1[] = [];
  if (!isRecord(value)) return { ok: false, errors: [{ path: "$", code: "expected_object", message: "governed claim match result must be an object" }] };
  rejectUnknownKeys(errors, value, GOVERNED_CLAIM_MATCH_RESULT_KEYS_V1, "$", "unknown_governed_claim_match_result_key");
  if (value.schema_version !== GOVERNED_CLAIM_MATCH_RESULT_SCHEMA_VERSION_V1) push(errors, "$.schema_version", "invalid_schema_version", "invalid governed claim match result schema version");
  const binding = validatePlannerRunBindingV1(value.binding);
  if (!binding.ok) errors.push(...binding.errors.map((error) => ({ ...error, path: `$.binding${error.path.slice(1)}` })));
  requireStringField(errors, value, "result_id", "$.result_id");
  requireStringField(errors, value, "planner_context_id", "$.planner_context_id");
  requireDigestField(errors, value, "planner_context_digest", "$.planner_context_digest");
  if (value.result_role !== "public_explanatory_non_authoritative") push(errors, "$.result_role", "invalid_result_role", "result_role must mark public explanatory non-authoritative output");
  if (value.authoritative_for_candidate_generation !== false) push(errors, "$.authoritative_for_candidate_generation", "invalid_authority_flag", "public match output must not be candidate-generation authority");
  if (!isEnumValue(value.generated_from, ["trusted_context_resolver", "non_production_direct_context_compat"] as const)) push(errors, "$.generated_from", "invalid_generated_from", "invalid match result provenance");
  for (const [key, expected] of [
    ["matches", "matched"],
    ["missing_prerequisites", "missing_prerequisites"],
    ["conflicts", "conflict"],
    ["reference_only", "reference_only"],
    ["abstain", "abstain"],
  ] as const) {
    const bucket = value[key];
    if (!Array.isArray(bucket)) {
      push(errors, `$.${key}`, "invalid_match_bucket", `${key} must be an array`);
      continue;
    }
    bucket.forEach((entry, index) => validateGovernedClaimMatchEntryInto(entry, `$.${key}[${index}]`, errors, expected));
  }
  requireStringArrayField(errors, value, "warnings", "$.warnings");
  requireStringArrayField(errors, value, "reason_codes", "$.reason_codes");
  return errors.length === 0 ? { ok: true, value: value as unknown as GovernedClaimMatchResultV1 } : { ok: false, errors };
}

export function validateCandidateReadinessBucketsV1(value: unknown): PlannerContractValidationResultV1<CandidateReadinessBucketsV1> {
  const errors: PlannerContractValidationIssueV1[] = [];
  if (!isRecord(value)) return { ok: false, errors: [{ path: "$", code: "expected_object", message: "readiness buckets must be an object" }] };
  rejectUnknownKeys(errors, value, CANDIDATE_READINESS_BUCKET_KEYS_V1, "$", "unknown_readiness_bucket_key");
  const seen = new Map<string, string>();
  for (const bucket of CANDIDATE_READINESS_BUCKET_NAMES_V1) {
    const ids = value[bucket];
    if (!Array.isArray(ids) || !ids.every(isNonEmptyString)) {
      push(errors, `$.${bucket}`, "invalid_bucket_ids", "bucket must be an array of candidate ids");
      continue;
    }
    for (const id of ids) {
      const previous = seen.get(id);
      if (previous) push(errors, `$.${bucket}`, "candidate_in_multiple_buckets", `${id} also appears in ${previous}`);
      seen.set(id, bucket);
    }
  }
  return errors.length === 0 ? { ok: true, value: value as unknown as CandidateReadinessBucketsV1 } : { ok: false, errors };
}

function validateCandidatePackageRevisionMetadataInto(value: unknown, path: string, errors: PlannerContractValidationIssueV1[]): void {
  if (!isRecord(value)) {
    push(errors, path, "invalid_revision_metadata", "revision_metadata must be an object");
    return;
  }
  rejectUnknownKeys(errors, value, CANDIDATE_PACKAGE_REVISION_METADATA_KEYS_V1, path, "unknown_revision_metadata_key");
  requireStringField(errors, value, "source_safety_review_id", `${path}.source_safety_review_id`);
  if ("source_candidate_package_id" in value && value.source_candidate_package_id !== undefined) requireStringField(errors, value, "source_candidate_package_id", `${path}.source_candidate_package_id`);
  if ("source_candidate_package_digest" in value && value.source_candidate_package_digest !== undefined) requireDigestField(errors, value, "source_candidate_package_digest", `${path}.source_candidate_package_digest`);
  requireStringArrayField(errors, value, "removed_candidate_ids", `${path}.removed_candidate_ids`);
  requireStringArrayField(errors, value, "block_reason_codes", `${path}.block_reason_codes`);
  requireStringArrayField(errors, value, "downgraded_candidate_ids", `${path}.downgraded_candidate_ids`);
}

export function validateCandidatePackageV1(value: unknown): PlannerContractValidationResultV1<CandidatePackageV1> {
  const errors: PlannerContractValidationIssueV1[] = [];
  if (!isRecord(value)) return { ok: false, errors: [{ path: "$", code: "expected_object", message: "candidate package must be an object" }] };
  rejectUnknownKeys(errors, value, CANDIDATE_PACKAGE_KEYS_V1, "$", "unknown_candidate_package_key");
  if (value.schema_version !== PLANNER_CANDIDATE_PACKAGE_SCHEMA_VERSION_V1) push(errors, "$.schema_version", "invalid_schema_version", "invalid candidate package schema version");
  for (const key of ["candidate_package_id", "planner_context_id", "objective_id", "treatment_region", "practice_region", "generated_at"] as const) {
    requireStringField(errors, value, key, `$.${key}`);
  }
  for (const key of ["package_digest", "planner_context_digest", "snapshot_digest", "evidence_bundle_digest", "objective_digest"] as const) {
    requireDigestField(errors, value, key, `$.${key}`);
  }
  if (typeof value.revision_number !== "number" || !Number.isInteger(value.revision_number) || value.revision_number < 0) push(errors, "$.revision_number", "invalid_revision_number", "revision_number must be a non-negative integer");
  if ("supersedes_package_id" in value && value.supersedes_package_id !== undefined) requireStringField(errors, value, "supersedes_package_id", "$.supersedes_package_id");
  if (!isRecord(value.policy_summary)) push(errors, "$.policy_summary", "invalid_policy_summary", "policy_summary must be an object");
  if ("revision_metadata" in value && value.revision_metadata !== undefined) validateCandidatePackageRevisionMetadataInto(value.revision_metadata, "$.revision_metadata", errors);
  const binding = validatePlannerRunBindingV1(value.binding);
  if (!binding.ok) errors.push(...binding.errors.map((error) => ({ ...error, path: `$.binding${error.path.slice(1)}` })));
  else {
    for (const [topLevelKey, bindingKey] of [
      ["snapshot_digest", "snapshot_digest"],
      ["evidence_bundle_digest", "evidence_bundle_digest"],
      ["objective_id", "objective_id"],
      ["objective_digest", "objective_digest"],
      ["treatment_region", "treatment_region"],
      ["practice_region", "practice_region"],
    ] as const) {
      if (value[topLevelKey] !== binding.value[bindingKey]) push(errors, `$.${topLevelKey}`, "binding_mismatch", `${topLevelKey} must equal binding.${bindingKey}`);
    }
  }
  const buckets = validateCandidateReadinessBucketsV1(value.readiness_buckets);
  if (!buckets.ok) errors.push(...buckets.errors.map((error) => ({ ...error, path: `$.readiness_buckets${error.path.slice(1)}` })));
  const bucketById = new Map<string, CandidateReadinessBucketNameV1>();
  if (buckets.ok) {
    for (const bucket of CANDIDATE_READINESS_BUCKET_NAMES_V1) {
      for (const id of buckets.value[bucket]) bucketById.set(id, bucket);
    }
  }
  if (!Array.isArray(value.candidates)) push(errors, "$.candidates", "invalid_candidates", "candidates must be an array");
  else {
    const candidateCategoryById = new Map<string, CandidateReadinessBucketNameV1>();
    for (const [index, candidate] of value.candidates.entries()) {
      if (!isRecord(candidate)) {
        push(errors, `$.candidates[${index}]`, "invalid_candidate", "candidate must be an object");
        continue;
      }
      rejectUnknownKeys(errors, candidate, PLANNER_CANDIDATE_KEYS_V1, `$.candidates[${index}]`, "unknown_planner_candidate_key");
      if (!isNonEmptyString(candidate.candidate_id)) push(errors, `$.candidates[${index}].candidate_id`, "missing_candidate_id", "candidate id is required");
      if (!isEnumValue(candidate.candidate_category, CANDIDATE_READINESS_BUCKET_NAMES_V1)) push(errors, `$.candidates[${index}].candidate_category`, "invalid_candidate_category", "invalid candidate category");
      if (typeof candidate.planner_confidence !== "number" || candidate.planner_confidence < 0 || candidate.planner_confidence > 1) push(errors, `$.candidates[${index}].planner_confidence`, "invalid_planner_confidence", "planner_confidence must be in [0,1]");
      requireStringField(errors, candidate, "rationale", `$.candidates[${index}].rationale`);
      requireStringArrayField(errors, candidate, "patient_evidence_refs", `$.candidates[${index}].patient_evidence_refs`);
      validateKnowledgeSupportsInto(candidate.knowledge_supports, `$.candidates[${index}].knowledge_supports`, errors);
      requireStringArrayField(errors, candidate, "missing_information", `$.candidates[${index}].missing_information`);
      requireStringArrayField(errors, candidate, "safety_questions", `$.candidates[${index}].safety_questions`);
      requireBooleanField(errors, candidate, "requires_safety_review", `$.candidates[${index}].requires_safety_review`);
      if ("action" in candidate && candidate.action !== undefined && candidate.action !== null) validateInterventionActionInto(candidate.action, `$.candidates[${index}].action`, errors);
      if (candidate.candidate_category === "ready_for_safety_review") {
        if (!isRecord(candidate.action)) push(errors, `$.candidates[${index}].action`, "missing_action", "ready_for_safety_review candidates must include a structured action");
        if (candidate.requires_safety_review !== true) push(errors, `$.candidates[${index}].requires_safety_review`, "actionable_requires_safety_review", "ready_for_safety_review candidates must require safety review");
        if (!Array.isArray(candidate.knowledge_supports) || candidate.knowledge_supports.length === 0) push(errors, `$.candidates[${index}].knowledge_supports`, "missing_candidate_support", "ready_for_safety_review candidates require governed knowledge support");
        if (!Array.isArray(candidate.patient_evidence_refs) || candidate.patient_evidence_refs.length === 0) push(errors, `$.candidates[${index}].patient_evidence_refs`, "missing_patient_evidence_ref", "ready_for_safety_review candidates require patient evidence refs");
      } else if (candidate.requires_safety_review === true) {
        push(errors, `$.candidates[${index}].requires_safety_review`, "non_actionable_must_not_require_safety_review", "only ready_for_safety_review candidates may require safety review");
      }
      if (isNonEmptyString(candidate.candidate_id)) {
        if (candidateCategoryById.has(candidate.candidate_id)) push(errors, `$.candidates[${index}].candidate_id`, "duplicate_candidate_id", "candidate ids must be unique");
        if (isEnumValue(candidate.candidate_category, CANDIDATE_READINESS_BUCKET_NAMES_V1)) candidateCategoryById.set(candidate.candidate_id, candidate.candidate_category);
        const bucket = bucketById.get(candidate.candidate_id);
        if (buckets.ok && !bucket) push(errors, `$.candidates[${index}].candidate_id`, "candidate_missing_bucket", "candidate must appear in exactly one readiness bucket");
        if (bucket && isEnumValue(candidate.candidate_category, CANDIDATE_READINESS_BUCKET_NAMES_V1) && bucket !== candidate.candidate_category) push(errors, `$.candidates[${index}].candidate_category`, "candidate_bucket_mismatch", "candidate_category must match its readiness bucket");
      }
    }
    if (buckets.ok) {
      for (const [bucket, ids] of CANDIDATE_READINESS_BUCKET_NAMES_V1.map((bucket) => [bucket, buckets.value[bucket]] as const)) {
        for (const id of ids) {
          if (!candidateCategoryById.has(id)) push(errors, `$.readiness_buckets.${bucket}`, "unknown_bucket_candidate_id", `${id} does not exist in candidates`);
        }
      }
    }
  }
  return errors.length === 0 ? { ok: true, value: value as unknown as CandidatePackageV1 } : { ok: false, errors };
}

export function validateCandidatePackageCanonicalIdentityV1(value: unknown): PlannerContractValidationResultV1<CandidatePackageV1> {
  const base = validateCandidatePackageV1(value);
  if (!base.ok) return base;
  const errors: PlannerContractValidationIssueV1[] = [];
  const expectedPackageId = computeCandidatePackageIdV1(base.value);
  if (base.value.candidate_package_id !== expectedPackageId) {
    push(errors, "$.candidate_package_id", "candidate_package_id_mismatch", "candidate_package_id must equal the canonical V1 package identity");
  }
  const expectedPackageDigest = computeCandidatePackageDigestV1(base.value);
  if (base.value.package_digest !== expectedPackageDigest) {
    push(errors, "$.package_digest", "package_digest_mismatch", "package_digest must equal the canonical digest of the complete package excluding package_digest itself");
  }
  return errors.length === 0 ? base : { ok: false, errors };
}

export function validateRankCandidatesResultV1(value: unknown): PlannerContractValidationResultV1<RankCandidatesResultV1> {
  const errors: PlannerContractValidationIssueV1[] = [];
  if (!isRecord(value)) return { ok: false, errors: [{ path: "$", code: "expected_object", message: "rank result must be an object" }] };
  rejectUnknownKeys(errors, value, RANK_CANDIDATES_RESULT_KEYS_V1, "$", "unknown_rank_candidates_result_key");
  if (value.schema_version !== RANK_CANDIDATES_RESULT_SCHEMA_VERSION_V1) push(errors, "$.schema_version", "invalid_schema_version", "invalid rank result schema version");
  requireStringField(errors, value, "source_candidate_package_id", "$.source_candidate_package_id");
  requireDigestField(errors, value, "source_candidate_package_digest", "$.source_candidate_package_digest");
  requireStringArrayField(errors, value, "ranked_candidate_ids", "$.ranked_candidate_ids");
  requireStringArrayField(errors, value, "reason_codes", "$.reason_codes");
  if (value.safety_status !== "unreviewed") push(errors, "$.safety_status", "invalid_safety_status", "rank output must remain unreviewed before safety review");
  const binding = validatePlannerRunBindingV1(value.binding);
  if (!binding.ok) errors.push(...binding.errors.map((error) => ({ ...error, path: `$.binding${error.path.slice(1)}` })));
  const buckets = validateCandidateReadinessBucketsV1(value.readiness_buckets);
  if (!buckets.ok) errors.push(...buckets.errors.map((error) => ({ ...error, path: `$.readiness_buckets${error.path.slice(1)}` })));
  return errors.length === 0 ? { ok: true, value: value as unknown as RankCandidatesResultV1 } : { ok: false, errors };
}

export function validateSafetyFeedbackV1(
  value: unknown,
  sourceCandidatePackage?: CandidatePackageV1,
): PlannerContractValidationResultV1<SafetyFeedbackV1> {
  const errors: PlannerContractValidationIssueV1[] = [];
  if (!isRecord(value)) return { ok: false, errors: [{ path: "$", code: "expected_object", message: "safety feedback must be an object" }] };
  rejectUnknownKeys(errors, value, SAFETY_FEEDBACK_KEYS_V1, "$", "unknown_safety_feedback_key");
  if (value.schema_version !== SAFETY_FEEDBACK_SCHEMA_VERSION_V1) push(errors, "$.schema_version", "invalid_schema_version", "invalid safety feedback schema version");
  for (const key of ["safety_review_id", "source_candidate_package_id", "safety_policy_version"]) {
    requireStringField(errors, value, key, `$.${key}`);
  }
  for (const key of ["source_candidate_package_digest", "snapshot_digest", "planner_context_digest"]) {
    requireDigestField(errors, value, key, `$.${key}`);
  }
  if (!Array.isArray(value.decisions)) push(errors, "$.decisions", "missing_decisions", "per-candidate decisions are required");
  else {
    for (const [index, decision] of value.decisions.entries()) {
      if (!isRecord(decision)) {
        push(errors, `$.decisions[${index}]`, "invalid_decision", "decision must be an object");
        continue;
      }
      if ("action" in decision || "action_payload" in decision) push(errors, `$.decisions[${index}]`, "safety_feedback_must_not_introduce_action", "safety feedback cannot introduce clinical actions");
      rejectUnknownKeys(errors, decision, SAFETY_CANDIDATE_DECISION_KEYS_V1, `$.decisions[${index}]`, "unknown_safety_decision_key");
      if (!isNonEmptyString(decision.candidate_id)) push(errors, `$.decisions[${index}].candidate_id`, "missing_candidate_id", "candidate id is required");
      if (!isEnumValue(decision.decision, SAFETY_DECISIONS_V1)) push(errors, `$.decisions[${index}].decision`, "invalid_decision_vocabulary", "invalid safety decision");
      if (!isEnumValue(decision.severity, SAFETY_SEVERITIES_V1)) push(errors, `$.decisions[${index}].severity`, "invalid_severity", "invalid safety severity");
      if (!Array.isArray(decision.reason_codes) || !decision.reason_codes.every(isNonEmptyString)) push(errors, `$.decisions[${index}].reason_codes`, "invalid_reason_codes", "reason_codes must be non-empty strings");
      if ("added_safety_questions" in decision && decision.added_safety_questions !== undefined) requireStringArrayField(errors, decision, "added_safety_questions", `$.decisions[${index}].added_safety_questions`);
      if ("requested_information" in decision && decision.requested_information !== undefined) requireStringArrayField(errors, decision, "requested_information", `$.decisions[${index}].requested_information`);
    }
    if (sourceCandidatePackage) {
      const actionable = new Set(sourceCandidatePackage.readiness_buckets.ready_for_safety_review);
      if (actionable.size === 0 && value.decisions.length > 0) {
        push(errors, "$.decisions", "non_actionable_decisions_forbidden", "zero-actionable safety feedback must use canonical empty decisions");
      }
      if (actionable.size > 0 && value.decisions.length === 0) {
        push(errors, "$.decisions", "missing_decisions", "ready_for_safety_review candidates require per-candidate decisions");
      }
      for (const [index, decision] of value.decisions.entries()) {
        if (isRecord(decision) && isNonEmptyString(decision.candidate_id) && !actionable.has(decision.candidate_id)) {
          push(errors, `$.decisions[${index}].candidate_id`, "non_actionable_decision", "safety decisions may only target ready_for_safety_review candidates");
        }
      }
      for (const candidateId of actionable) {
        if (!value.decisions.some((decision) => isRecord(decision) && decision.candidate_id === candidateId)) {
          push(errors, "$.decisions", "missing_candidate_decision", `${candidateId} requires a safety decision`);
        }
      }
    }
  }
  return errors.length === 0 ? { ok: true, value: value as unknown as SafetyFeedbackV1 } : { ok: false, errors };
}
