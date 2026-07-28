import type { SafetyCheckFindingV1 } from "../contracts/safety-check-result.ts";
import type { SafetySnapshotViewV1 } from "../context/safety-review-input.ts";
import type { SafetyRuleSetV1 } from "../rules/rule-provider.ts";
import { normalizeMedicationCode } from "./normalize-medication.ts";

/**
 * Statuses that are NOT a completed result. A required test observed with one of
 * these (or absent entirely) is treated as not on file — a pending order or the
 * unreadable-status sentinel must never satisfy a baseline requirement (fail closed).
 */
const NON_RESULT_STATUSES = new Set(["unknown", "pending"]);

/**
 * Required baseline test missing for this action → require_review. The
 * completed-test channel is the snapshot observation list (biomarkers); a
 * required test absent from that list — or present without a completed result
 * (pending/unknown status) — is treated as not on file. Coarse audit
 * bucket: biomarker_prerequisite.
 */
export function checkBaselineTestRequirement(
  candidateId: string,
  actionCode: string,
  snapshotView: SafetySnapshotViewV1,
  ruleSet: SafetyRuleSetV1,
): SafetyCheckFindingV1 | undefined {
  const action = normalizeMedicationCode(actionCode);
  const onFile = new Set(snapshotView.biomarkers.filter((entry) => !NON_RESULT_STATUSES.has(entry.status)).map((entry) => entry.code));
  const reasonCodes: string[] = [];
  const requestedInformation: string[] = [];
  const addedQuestions: string[] = [];
  const ruleRefs: string[] = [];
  for (const rule of ruleSet.baseline_test_rules) {
    if (rule.action_code !== action) continue;
    if (onFile.has(rule.required_test_code)) continue;
    reasonCodes.push(`baseline_test_required:${rule.required_test_code}`);
    requestedInformation.push(rule.required_test_code);
    addedQuestions.push(`Confirm ${rule.required_test_code} result before proceeding.`);
    ruleRefs.push(rule.rule_ref);
  }
  if (reasonCodes.length === 0) return undefined;
  return {
    check_id: `baseline_test_requirement:${candidateId}`,
    check_type: "biomarker_prerequisite",
    candidate_id: candidateId,
    decision: "require_review",
    severity: "medium",
    reason_codes: reasonCodes,
    reasons: ["A required baseline test result is missing for this action."],
    structured_rule_refs: ruleRefs,
    requested_information: requestedInformation,
    added_safety_questions: addedQuestions,
  };
}
