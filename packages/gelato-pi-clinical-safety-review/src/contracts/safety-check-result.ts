import type { SafetyDecisionV1, SafetySeverityV1 } from "@gelato/schemas";

export const CLINICAL_SAFETY_CHECK_RESULT_SCHEMA_VERSION_V1 = "clinical_safety_check_result.v1" as const;

export type SafetyCheckTypeV1 =
  | "drug_allergy"
  | "drug_interaction"
  | "dose_range"
  | "biomarker_prerequisite";

/** Transient decisioning-adapter only; never valid in persisted check_results. */
export type SafetyCheckFindingTypeV1 = SafetyCheckTypeV1 | "regional_guideline_feasibility";

/**
 * Internal/audit per-check result. This artifact may carry free-text reasons and
 * an internal `suggested_revision`; it NEVER becomes part of the planner-facing
 * SafetyFeedbackV1 DTO. Canonical question/request arrays are persisted so an
 * audit projection can be checked independently against the original clinical
 * material. `suggested_revision` stays internal only and is never forwarded.
 */
export interface SafetyCheckResultV1 {
  readonly schema_version: typeof CLINICAL_SAFETY_CHECK_RESULT_SCHEMA_VERSION_V1;
  readonly check_id: string;
  readonly check_type: SafetyCheckTypeV1;
  readonly candidate_id: string;
  readonly decision: SafetyDecisionV1;
  readonly severity: SafetySeverityV1;
  readonly reason_codes: readonly string[];
  readonly reasons: readonly string[];
  readonly patient_evidence_refs: readonly string[];
  readonly knowledge_evidence_refs: readonly string[];
  readonly structured_rule_refs: readonly string[];
  readonly added_safety_questions?: readonly string[];
  readonly requested_information?: readonly string[];
  readonly requires_human_review: boolean;
  readonly allowed_for_clinician_display: boolean;
  /** Internal only: a human/UI-facing hint, never forwarded to planner feedback. */
  readonly suggested_revision?: string;
}

export interface SafetyCheckFindingV1 {
  readonly check_id: string;
  readonly check_type: SafetyCheckFindingTypeV1;
  readonly candidate_id: string;
  readonly decision: SafetyDecisionV1;
  readonly severity: SafetySeverityV1;
  readonly reason_codes: readonly string[];
  readonly reasons: readonly string[];
  readonly structured_rule_refs?: readonly string[];
  readonly added_safety_questions?: readonly string[];
  readonly requested_information?: readonly string[];
  readonly suggested_revision?: string;
}

export function makeSafetyCheckResult(finding: SafetyCheckFindingV1): SafetyCheckResultV1 {
  if (finding.check_type === "regional_guideline_feasibility") {
    throw new Error("regional_feasibility_finding_cannot_be_persisted_as_clinical_check_result");
  }
  return {
    schema_version: CLINICAL_SAFETY_CHECK_RESULT_SCHEMA_VERSION_V1,
    check_id: finding.check_id,
    check_type: finding.check_type,
    candidate_id: finding.candidate_id,
    decision: finding.decision,
    severity: finding.severity,
    reason_codes: [...finding.reason_codes],
    reasons: [...finding.reasons],
    patient_evidence_refs: [],
    knowledge_evidence_refs: [],
    structured_rule_refs: [...(finding.structured_rule_refs ?? [])],
    ...(finding.added_safety_questions !== undefined && finding.added_safety_questions.length > 0
      ? { added_safety_questions: [...finding.added_safety_questions] }
      : {}),
    ...(finding.requested_information !== undefined && finding.requested_information.length > 0
      ? { requested_information: [...finding.requested_information] }
      : {}),
    requires_human_review: finding.decision === "require_review" || finding.decision === "block",
    allowed_for_clinician_display: true,
    ...(finding.suggested_revision !== undefined ? { suggested_revision: finding.suggested_revision } : {}),
  };
}
