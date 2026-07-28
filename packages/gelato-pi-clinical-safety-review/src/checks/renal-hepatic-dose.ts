import type { SafetyCheckFindingV1 } from "../contracts/safety-check-result.ts";
import type { SafetySnapshotViewV1 } from "../context/safety-review-input.ts";
import type { SafetyRuleSetV1 } from "../rules/rule-provider.ts";
import { normalizeMedicationCode } from "./normalize-medication.ts";

/**
 * Organ-function-conditioned dosing safety. Organ function is read from the
 * snapshot observation channel (biomarkers) as a categorical status. A governed
 * impaired status drives require_review or block; absent or non-matching organ
 * evidence requires review because the rule model has no explicit "safe" status
 * vocabulary in P0. Coarse audit bucket: dose_range.
 */
export function checkRenalHepaticDose(
  candidateId: string,
  medicationCode: string,
  snapshotView: SafetySnapshotViewV1,
  ruleSet: SafetyRuleSetV1,
): SafetyCheckFindingV1 | undefined {
  const med = normalizeMedicationCode(medicationCode);
  let decision: "require_review" | "block" | undefined;
  const reasonCodes: string[] = [];
  const ruleRefs: string[] = [];
  const organCodes = new Set<string>();
  const rulesByOrgan = new Map<string, typeof ruleSet.renal_hepatic_dose_rules>();
  for (const rule of ruleSet.renal_hepatic_dose_rules) {
    if (rule.medication_code !== med) continue;
    rulesByOrgan.set(rule.organ_function_code, [...(rulesByOrgan.get(rule.organ_function_code) ?? []), rule]);
  }
  for (const [organCode, rules] of rulesByOrgan) {
    organCodes.add(organCode);
    const observedStatuses = snapshotView.biomarkers.filter((entry) => entry.code === organCode).map((entry) => entry.status);
    const matchedRules = rules.filter((rule) => observedStatuses.includes(rule.impaired_status));
    if (matchedRules.length === 0) {
      ruleRefs.push(...rules.map((rule) => rule.rule_ref));
      reasonCodes.push(`organ_function_dose_unverified:${organCode}`);
      if (decision !== "block") decision = "require_review";
      continue;
    }
    for (const rule of matchedRules) {
      ruleRefs.push(rule.rule_ref);
      reasonCodes.push(`${rule.decision === "block" ? "organ_function_dose_block" : "organ_function_dose_review"}:${organCode}`);
      if (rule.decision === "block") decision = "block";
      else if (decision !== "block") decision = "require_review";
    }
  }
  if (!decision) return undefined;
  return {
    check_id: `renal_hepatic_dose:${candidateId}`,
    check_type: "dose_range",
    candidate_id: candidateId,
    decision,
    severity: decision === "block" ? "high" : "medium",
    reason_codes: reasonCodes,
    reasons: ["Organ function is impaired or unverified for this medication, so organ-function-adjusted dosing must be reviewed."],
    structured_rule_refs: ruleRefs,
    ...(decision === "require_review"
      ? { added_safety_questions: ["Confirm organ-function-adjusted dosing before proceeding."], requested_information: [...organCodes] }
      : { suggested_revision: "Adjust dosing for organ function or select an alternative agent." }),
  };
}
