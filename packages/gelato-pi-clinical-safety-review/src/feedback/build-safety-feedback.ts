import {
  SAFETY_FEEDBACK_SCHEMA_VERSION_V1,
  validateSafetyFeedbackV1,
  type CandidatePackageV1,
  type SafetyCandidateDecisionV1,
  type SafetyFeedbackV1,
} from "@gelato/schemas";

export interface BuildSafetyFeedbackInputV1 {
  readonly candidatePackage: CandidatePackageV1;
  readonly safetyReviewId: string;
  readonly safetyPolicyVersion: string;
  readonly decisions: readonly SafetyCandidateDecisionV1[];
}

/**
 * Build the EXACT planner-facing SafetyFeedbackV1 (requirement A/B/C). Lineage is
 * read off the resolved CandidatePackageV1; the key set is precisely the imported
 * schema (no safety_feedback_id / digest / created_at / suggested_revision /
 * action). The digest is NOT embedded — it lives in the store envelope. The
 * result is asserted against `validateSafetyFeedbackV1` and fails closed.
 */
export function buildSafetyFeedback(input: BuildSafetyFeedbackInputV1): SafetyFeedbackV1 {
  const feedback: SafetyFeedbackV1 = {
    schema_version: SAFETY_FEEDBACK_SCHEMA_VERSION_V1,
    safety_review_id: input.safetyReviewId,
    source_candidate_package_id: input.candidatePackage.candidate_package_id,
    source_candidate_package_digest: input.candidatePackage.package_digest,
    snapshot_digest: input.candidatePackage.snapshot_digest,
    planner_context_digest: input.candidatePackage.planner_context_digest,
    safety_policy_version: input.safetyPolicyVersion,
    decisions: input.decisions,
  };
  const validation = validateSafetyFeedbackV1(feedback, input.candidatePackage);
  if (!validation.ok) throw new Error(`safety_feedback_invalid:${validation.errors.map((error) => error.code).join(",")}`);
  return validation.value;
}
