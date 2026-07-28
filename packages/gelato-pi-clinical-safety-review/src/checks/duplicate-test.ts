import type { SafetyCheckFindingV1 } from "../contracts/safety-check-result.ts";
import type { SafetySnapshotViewV1 } from "../context/safety-review-input.ts";
import type { SafetyRuleSetV1 } from "../rules/rule-provider.ts";
import { normalizeMedicationCode } from "./normalize-medication.ts";

/**
 * Redundant diagnostic test: a governed test already has a recent result on file
 * (snapshot observation channel) → warn. Coarse audit bucket: biomarker_prerequisite.
 */
export function checkDuplicateTest(
  candidateId: string,
  testCode: string,
  snapshotView: SafetySnapshotViewV1,
  ruleSet: SafetyRuleSetV1,
): SafetyCheckFindingV1 | undefined {
  const test = normalizeMedicationCode(testCode);
  const rule = ruleSet.duplicate_test_rules.find((entry) => entry.test_code === test);
  const onFile = snapshotView.biomarkers.some((entry) => entry.code === test);
  if (!rule || !onFile) return undefined;
  return {
    check_id: `duplicate_test:${candidateId}`,
    check_type: "biomarker_prerequisite",
    candidate_id: candidateId,
    decision: "warn",
    severity: "low",
    reason_codes: [`duplicate_test:${test}`],
    reasons: ["A recent result for this diagnostic test already exists on file."],
    structured_rule_refs: [rule.rule_ref],
    added_safety_questions: ["Confirm whether the existing result is sufficient before repeating the test."],
  };
}
