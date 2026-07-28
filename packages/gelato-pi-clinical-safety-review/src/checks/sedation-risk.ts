import type { SafetyCheckFindingV1 } from "../contracts/safety-check-result.ts";
import type { SafetySnapshotViewV1 } from "../context/safety-review-input.ts";
import type { SafetyRuleSetV1 } from "../rules/rule-provider.ts";
import { normalizeMedicationCode } from "./normalize-medication.ts";

/**
 * Sedation/anesthesia assessment requirement for a sedation-bearing test or
 * procedure → require_review. Shared by diagnostic_test and procedure dispatch.
 * Coarse audit bucket: biomarker_prerequisite.
 */
export function checkSedationRisk(
  candidateId: string,
  actionCode: string,
  _snapshotView: SafetySnapshotViewV1,
  ruleSet: SafetyRuleSetV1,
): SafetyCheckFindingV1 | undefined {
  const action = normalizeMedicationCode(actionCode);
  const rule = ruleSet.sedation_risk_rules.find((entry) => entry.action_code === action);
  if (!rule) return undefined;
  return {
    check_id: `sedation_risk:${candidateId}`,
    check_type: "biomarker_prerequisite",
    candidate_id: candidateId,
    decision: "require_review",
    severity: "medium",
    reason_codes: [`sedation_risk_review:${action}`],
    reasons: ["This action involves sedation and requires an anesthesia/sedation assessment."],
    structured_rule_refs: [rule.rule_ref],
    added_safety_questions: ["Confirm sedation/anesthesia assessment before proceeding."],
    requested_information: ["sedation_anesthesia_assessment"],
  };
}
