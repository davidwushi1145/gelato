import type {
  RegionalFeasibilityAssessmentV1,
  SafetyContextArtifactV1,
  SafetyCandidateDecisionV1,
  FinalVerifierPipelineHandoffV1,
  PlannerRunBindingV1,
  SafetyDecisionV1,
  SafetyFeedbackV1,
  SafetySeverityV1,
  SourceSafetyReviewAttestationV1,
} from "@gelato/schemas";
import { canonicalizeJsonV1, sha256DigestCanonicalJsonV1 } from "@gelato/schemas";
import type { SafetyCheckResultV1 } from "./safety-check-result.ts";
import type { SafetyCheckFindingV1, SafetyCheckTypeV1 } from "./safety-check-result.ts";
import type { ActiveRegionalFeasibilityModeV1, RegionalFeasibilityAuditResultV1 } from "../policy/regional-feasibility-policy.ts";

export const CLINICAL_SAFETY_REVIEW_PACKAGE_SCHEMA_VERSION_V1 = "clinical_safety_review_package.v1" as const;

export interface CanonicalClinicalFindingProjectionV1 {
  readonly check_id: string;
  readonly check_type: SafetyCheckTypeV1;
  readonly candidate_id: string;
  readonly decision: SafetyCheckFindingV1["decision"];
  readonly severity: SafetyCheckFindingV1["severity"];
  readonly reason_codes: readonly string[];
  readonly added_safety_questions?: readonly string[];
  readonly requested_information?: readonly string[];
}

export interface ClinicalDecisionProjectionV1 {
  readonly schema_version: "clinical_decision_projection.v1";
  readonly candidate_ids: readonly string[];
  readonly findings: readonly CanonicalClinicalFindingProjectionV1[];
  readonly decisions: readonly SafetyCandidateDecisionV1[];
  readonly projection_digest: string;
}

export interface RegionalFeasibilitySummaryV1 {
  readonly mode: ActiveRegionalFeasibilityModeV1;
  readonly evaluated_candidate_count: number;
  readonly require_review_count: number;
  readonly warning_count: number;
  readonly site_verification_status: "not_performed";
}

export interface RegionalFeasibilityAuditV1 {
  readonly schema_version: "regional_feasibility_audit.v1";
  readonly mode: ActiveRegionalFeasibilityModeV1;
  readonly context_status: "absent" | "resolved";
  readonly context_ref?: string;
  readonly context_id?: string;
  readonly context_digest: string;
  readonly regional_policy_version: string;
  readonly access_scope: "regional_guideline_proxy";
  readonly site_verification_status: "not_performed";
  readonly normalized_context?: SafetyContextArtifactV1;
  readonly normalized_assessments: readonly RegionalFeasibilityAssessmentV1[];
  readonly assessment_digest: string;
  readonly clinical_decision_projection: ClinicalDecisionProjectionV1;
  readonly results: readonly RegionalFeasibilityAuditResultV1[];
  readonly summary: RegionalFeasibilitySummaryV1;
  readonly applied_feedback_decisions_digest?: string;
}

export function deriveRegionalFeasibilitySummaryV1(input: {
  readonly mode: ActiveRegionalFeasibilityModeV1;
  readonly assessments: readonly RegionalFeasibilityAssessmentV1[];
  readonly results: readonly RegionalFeasibilityAuditResultV1[];
}): RegionalFeasibilitySummaryV1 {
  return Object.freeze({
    mode: input.mode,
    evaluated_candidate_count: input.assessments.filter((assessment) => assessment.evaluation_status === "evaluated").length,
    require_review_count: input.results.filter((result) => result.effect === "require_review").length,
    warning_count: input.results.filter((result) => result.effect === "warn").length,
    site_verification_status: "not_performed",
  });
}

/**
 * Persisted "fat" review artifact. It embeds the exact planner feedback DTO,
 * canonical source-only attestation, internal check results, and policy summary.
 * AgentToolResult details carry only its canonical ref and handoff metadata.
 */
export interface SafetyReviewPackageV1 {
  readonly schema_version: typeof CLINICAL_SAFETY_REVIEW_PACKAGE_SCHEMA_VERSION_V1;
  readonly safety_review_id: string;
  readonly binding: PlannerRunBindingV1;

  readonly source_candidate_package_id: string;
  readonly source_candidate_package_digest: string;
  /** Private audit-only authority association; omitted from legacy/no-audit packages. */
  readonly source_candidate_package_ref?: string;
  readonly planner_context_id: string;
  readonly planner_context_digest: string;
  readonly snapshot_digest: string;
  readonly evidence_bundle_digest: string;

  readonly safety_policy_version: string;
  readonly generated_at: string;

  readonly aggregate_decision: SafetyDecisionV1;
  readonly aggregate_severity: SafetySeverityV1;
  readonly check_results: readonly SafetyCheckResultV1[];

  readonly regional_feasibility_audit?: RegionalFeasibilityAuditV1;

  readonly planner_feedback: SafetyFeedbackV1;
  readonly source_safety_attestation: SourceSafetyReviewAttestationV1;
  readonly policy_summary: {
    readonly clinical_safety_review_only: true;
    readonly no_order_entry: true;
    readonly no_final_recommendation: true;
    readonly downstream_final_verifier_required: true;
    readonly critical_block_terminates: boolean;
    readonly regional_feasibility_proxy?: {
      readonly mode: ActiveRegionalFeasibilityModeV1;
      readonly decisioning_applied: boolean;
      readonly site_operational_verification_performed: false;
    };
  };
}

/** Canonical replay comparison excludes only trusted-clock completion timestamps. */
export function canonicalizeSafetyReviewReplayV1(artifact: SafetyReviewPackageV1): string {
  return canonicalizeJsonV1({
    ...artifact,
    generated_at: "<trusted-clock>",
    source_safety_attestation: {
      ...artifact.source_safety_attestation,
      review_completed_at: "<trusted-clock>",
    },
  });
}

export function deriveCanonicalSafetyReviewRefV1(input: {
  readonly safety_review_id: string;
  readonly source_candidate_package_digest: string;
}): string {
  const digest = sha256DigestCanonicalJsonV1({
    digest_domain: { namespace: "oncoloop.clinical_safety_review_ref", version: 1 },
    safety_review_id: input.safety_review_id,
    source_candidate_package_digest: input.source_candidate_package_digest,
  });
  return `safetyreview_v1_${digest.slice("sha256:".length, "sha256:".length + 32)}`;
}

export function finalVerifierPackagePathForSafetyDecision(decision: SafetyDecisionV1): FinalVerifierPipelineHandoffV1["package_path"] {
  switch (decision) {
    case "allow": return "Recommendation";
    case "warn":
    case "require_review":
    case "block": return "HumanReview";
    case "abstain": return "Abstention";
  }
}

export function buildFinalVerifierSafetyHandoffV1(input: {
  readonly candidate_package_ref: string;
  readonly candidate_package_digest: string;
  readonly safety_review_ref: string;
  readonly safety_feedback_ref: string;
  readonly aggregate_decision: SafetyDecisionV1;
  readonly aggregate_severity: SafetySeverityV1;
}): FinalVerifierPipelineHandoffV1 {
  return {
    schema_version: "final_verifier_pipeline_handoff.v1",
    candidate_package_ref: input.candidate_package_ref,
    candidate_package_digest: input.candidate_package_digest,
    safety_review_ref: input.safety_review_ref,
    safety_feedback_ref: input.safety_feedback_ref,
    package_path: finalVerifierPackagePathForSafetyDecision(input.aggregate_decision),
    critical_safety_block: input.aggregate_decision === "block" && input.aggregate_severity === "critical",
    terminate_before_final_verifier: false,
  };
}
