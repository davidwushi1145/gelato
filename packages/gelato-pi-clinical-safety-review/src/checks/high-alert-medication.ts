import type { SafetyCheckFindingV1 } from "../contracts/safety-check-result.ts";
import type { SafetySnapshotViewV1 } from "../context/safety-review-input.ts";
import type { SafetyRuleSetV1 } from "../rules/rule-provider.ts";
import { normalizeMedicationCode } from "./normalize-medication.ts";

/**
 * High-alert medication flag: candidate appears on the governed high-alert list →
 * warn or require_review per rule (e.g., independent double-check required).
 * Coarse audit bucket: drug_interaction.
 */
export function checkHighAlertMedication(
  candidateId: string,
  medicationCode: string,
  _snapshotView: SafetySnapshotViewV1,
  ruleSet: SafetyRuleSetV1,
): SafetyCheckFindingV1 | undefined {
  const med = normalizeMedicationCode(medicationCode);
  const rule = ruleSet.high_alert_medication_rules.find((entry) => entry.medication_code === med);
  if (!rule) return undefined;
  return {
    check_id: `high_alert_medication:${candidateId}`,
    check_type: "drug_interaction",
    candidate_id: candidateId,
    decision: rule.decision,
    severity: rule.decision === "require_review" ? "medium" : "low",
    reason_codes: [`high_alert_medication_${rule.decision === "require_review" ? "review" : "warn"}`],
    reasons: ["Candidate is a high-alert medication requiring additional safeguards."],
    structured_rule_refs: [rule.rule_ref],
    added_safety_questions: ["Confirm high-alert medication safeguards (independent double-check)."],
  };
}
