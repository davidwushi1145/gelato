import { CLINICAL_SAFETY_REVIEW_PACKAGE_NAME, CLINICAL_SAFETY_REVIEW_POLICY_ID, type ClinicalSafetyReviewToolDetails, type ClinicalSafetyReviewToolName, type ClinicalSafetyReviewToolResult, type ClinicalSafetyReviewToolStatus } from "./types.ts";
import { finalizeDetails, makeSafeText } from "./redaction.ts";

export const DEFAULT_CLINICAL_SAFETY_REVIEW_POLICY_TAGS = [
  "clinical-safety-review",
  "candidate-safety-check-only",
  "no-order-entry",
  "no-final-recommendation",
  "fail-closed",
] as const;

export const CLINICAL_SAFETY_REVIEW_FIXED_NON_PASSED_TEXT_V1: Readonly<Record<Exclude<ClinicalSafetyReviewToolStatus, "passed">, string>> = Object.freeze({
  blocked: "blocked: clinical safety review blocked one or more candidates",
  failed: "failed: clinical safety review could not complete",
  unavailable: "unavailable: clinical safety review inputs are not available",
});

export const CLINICAL_SAFETY_REVIEW_CLOSED_REASON_BY_CODE_V1: Readonly<Record<string, string>> = Object.freeze({
  CLINICAL_SAFETY_REVIEW_ARGS_INVALID: "Clinical safety review arguments failed validation.",
  CLINICAL_SAFETY_REVIEW_CANDIDATE_PACKAGE_BLOCKED: "The candidate package failed trusted resolution.",
  CLINICAL_SAFETY_REVIEW_EVALUATION_FAILED: "Clinical safety evaluation could not complete.",
  CLINICAL_SAFETY_REVIEW_FEEDBACK_BUILD_FAILED: "Clinical safety feedback could not be constructed.",
  CLINICAL_SAFETY_REVIEW_INPUT_BLOCKED: "Trusted safety review inputs failed validation.",
  CLINICAL_SAFETY_REVIEW_INPUT_UNAVAILABLE: "Trusted safety review inputs are unavailable.",
  CLINICAL_SAFETY_REVIEW_PERSISTENCE_UNAVAILABLE: "Trusted safety review persistence is unavailable.",
  CLINICAL_SAFETY_REVIEW_PERSISTENCE_INTEGRITY_BLOCKED: "Trusted safety review persistence failed integrity validation.",
  CLINICAL_SAFETY_REVIEW_PERSISTENCE_PACKAGE_FAILED: "The safety review persistence package could not be constructed.",
  CLINICAL_SAFETY_REVIEW_RESULT_REJECTED: "The finalized clinical safety review result failed validation.",
  CLINICAL_SAFETY_REVIEW_RULES_UNAVAILABLE: "Clinical safety rules are unavailable.",
  CLINICAL_SAFETY_REVIEW_STRICT_SAFETY_CONTEXT_REQUIRED: "Strict safety context is required.",
  CLINICAL_SAFETY_REVIEW_STRICT_SAFETY_CONTEXT_UNRESOLVED: "The dedicated strict safety context could not be resolved.",
  REGIONAL_FEASIBILITY_CONTEXT_REQUIRED: "A resolver-proven regional feasibility context is required.",
  REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE: "Trusted regional feasibility context is unavailable.",
  REGIONAL_FEASIBILITY_CONTEXT_REJECTED: "Trusted regional feasibility context failed integrity validation.",
});

/** Closed code/status authority. A code is meaningful only in its single
 * production status; consumers must reject any cross-status substitution. */
export const CLINICAL_SAFETY_REVIEW_CLOSED_STATUS_BY_CODE_V1: Readonly<Record<string, ClinicalSafetyReviewToolStatus>> = Object.freeze({
  CLINICAL_SAFETY_REVIEW_ARGS_INVALID: "failed",
  CLINICAL_SAFETY_REVIEW_CANDIDATE_PACKAGE_BLOCKED: "blocked",
  CLINICAL_SAFETY_REVIEW_EVALUATION_FAILED: "failed",
  CLINICAL_SAFETY_REVIEW_FEEDBACK_BUILD_FAILED: "failed",
  CLINICAL_SAFETY_REVIEW_INPUT_BLOCKED: "blocked",
  CLINICAL_SAFETY_REVIEW_INPUT_UNAVAILABLE: "unavailable",
  CLINICAL_SAFETY_REVIEW_PERSISTENCE_UNAVAILABLE: "unavailable",
  CLINICAL_SAFETY_REVIEW_PERSISTENCE_INTEGRITY_BLOCKED: "blocked",
  CLINICAL_SAFETY_REVIEW_PERSISTENCE_PACKAGE_FAILED: "failed",
  CLINICAL_SAFETY_REVIEW_RESULT_REJECTED: "unavailable",
  CLINICAL_SAFETY_REVIEW_RULES_UNAVAILABLE: "unavailable",
  CLINICAL_SAFETY_REVIEW_STRICT_SAFETY_CONTEXT_REQUIRED: "unavailable",
  CLINICAL_SAFETY_REVIEW_STRICT_SAFETY_CONTEXT_UNRESOLVED: "unavailable",
  REGIONAL_FEASIBILITY_CONTEXT_REQUIRED: "blocked",
  REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE: "unavailable",
  REGIONAL_FEASIBILITY_CONTEXT_REJECTED: "blocked",
  CLINICAL_SAFETY_REVIEW_PASSED: "passed",
  CLINICAL_SAFETY_REVIEW_BLOCKED: "blocked",
});

/**
 * Build a model-safe AgentToolResult. Only a `passed` review returns its own
 * model-facing text; every non-passed status returns a fixed non-sensitive
 * string and keeps all structured data inside `details`. A critical block sets
 * `terminate: true` only when there is no resolver-proven downstream final
 * verifier handoff; critical safety blocks must still continue into HumanReview
 * package construction.
 */
export function makeClinicalSafetyReviewResult(
  toolName: ClinicalSafetyReviewToolName,
  status: ClinicalSafetyReviewToolStatus,
  text: string,
  details: Partial<ClinicalSafetyReviewToolDetails> = {},
  policyTags: string[] = [...DEFAULT_CLINICAL_SAFETY_REVIEW_POLICY_TAGS],
  terminate = false,
): ClinicalSafetyReviewToolResult {
  const modelFacingText = status === "passed" ? text : CLINICAL_SAFETY_REVIEW_FIXED_NON_PASSED_TEXT_V1[status];
  const safeText = makeSafeText(modelFacingText);
  const reason = details.code === undefined ? details.reason : CLINICAL_SAFETY_REVIEW_CLOSED_REASON_BY_CODE_V1[details.code] ?? details.reason;
  return {
    content: [{ type: "text", text: safeText }],
    details: finalizeDetails({
      ...details,
      ...(reason === undefined ? {} : { reason }),
      policyId: CLINICAL_SAFETY_REVIEW_POLICY_ID,
      packageName: CLINICAL_SAFETY_REVIEW_PACKAGE_NAME,
      toolName,
      status,
      policyTags,
    }, safeText),
    ...(terminate ? { terminate: true } : {}),
  };
}
