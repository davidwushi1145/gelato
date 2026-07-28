import type { SafetyCheckFindingV1 } from "../contracts/safety-check-result.ts";
import type { SafetySnapshotViewV1 } from "../context/safety-review-input.ts";
import type { SafetyRuleSetV1 } from "../rules/rule-provider.ts";
import { normalizeMedicationCode } from "./normalize-medication.ts";

/** Planned dose outside the governed safe range → block. No planned dose → not applicable. */
export function checkDoseRange(
  candidateId: string,
  medicationCode: string,
  snapshotView: SafetySnapshotViewV1,
  ruleSet: SafetyRuleSetV1,
): SafetyCheckFindingV1 | undefined {
  const med = normalizeMedicationCode(medicationCode);
  const planned = snapshotView.planned_doses.filter((dose) => dose.medication_code === med);
  const rule = ruleSet.dose_rules.find((entry) => entry.medication_code === med);
  if (planned.length === 0 || !rule) return undefined;
  const ruleUnit = rule.unit.trim().toLowerCase();
  // EVERY planned dose for this medication is evaluated, not just the first: a
  // later out-of-range or incomparable entry must not be masked by an earlier
  // safe one. Block dominates require_review dominates allow.
  let overMax = false;
  let underMin = false;
  let incomparable = false;
  for (const dose of planned) {
    const plannedUnit = dose.unit?.trim().toLowerCase();
    // A planned dose whose numeric dose or unit is unreadable — or whose unit does
    // not match the governed unit (no P0 unit converter) — cannot be compared
    // safely; escalate instead of treating it as "no planned dose" (fail closed).
    if (dose.dose === undefined || plannedUnit === undefined || plannedUnit.length === 0 || plannedUnit !== ruleUnit) {
      incomparable = true;
      continue;
    }
    if (rule.max_dose !== undefined && dose.dose > rule.max_dose) overMax = true;
    if (rule.min_dose !== undefined && dose.dose < rule.min_dose) underMin = true;
  }
  if (overMax || underMin) {
    return {
      check_id: `dose_range:${candidateId}`,
      check_type: "dose_range",
      candidate_id: candidateId,
      decision: "block",
      severity: "high",
      reason_codes: [
        ...(overMax ? ["dose_above_safe_maximum"] : []),
        ...(underMin ? ["dose_below_safe_minimum"] : []),
      ],
      reasons: ["Planned dose is outside the governed safe range for this medication."],
      structured_rule_refs: [rule.rule_ref],
      suggested_revision: "Adjust the planned dose to the governed safe range.",
    };
  }
  if (incomparable) {
    return {
      check_id: `dose_range:${candidateId}`,
      check_type: "dose_range",
      candidate_id: candidateId,
      decision: "require_review",
      severity: "medium",
      reason_codes: ["dose_incomparable_requires_review"],
      reasons: ["A planned dose for this medication could not be compared to the governed safe range (unreadable dose/unit or a unit mismatch with no available conversion); manual dose review is required."],
      structured_rule_refs: [rule.rule_ref],
      added_safety_questions: [`Confirm the planned dose for ${med} against the governed safe range expressed in ${rule.unit}.`],
      suggested_revision: "Express the planned dose as a numeric value in the governed unit and re-check the safe range.",
    };
  }
  return undefined;
}
