import type { SafetyCheckFindingV1 } from "../contracts/safety-check-result.ts";
import type { SafetySnapshotViewV1 } from "../context/safety-review-input.ts";
import type { SafetyRuleSetV1 } from "../rules/rule-provider.ts";
import { normalizeMedicationCode } from "./normalize-medication.ts";

/** Absolute contraindication: prescribing a drug the patient is allergic to → critical block. */
export function checkDrugAllergy(
  candidateId: string,
  medicationCode: string,
  snapshotView: SafetySnapshotViewV1,
  ruleSet: SafetyRuleSetV1,
): SafetyCheckFindingV1 | undefined {
  const med = normalizeMedicationCode(medicationCode);
  const allergenCodes = new Set<string>([med]);
  const ruleRefs: string[] = [];
  for (const rule of ruleSet.allergy_rules) {
    if (rule.medication_code !== med) continue;
    for (const allergen of rule.allergen_codes) allergenCodes.add(allergen);
    ruleRefs.push(rule.rule_ref);
  }
  const conflict = snapshotView.allergy_codes.some((code) => allergenCodes.has(code));
  if (conflict) {
    return {
      check_id: `drug_allergy:${candidateId}`,
      check_type: "drug_allergy",
      candidate_id: candidateId,
      decision: "block",
      severity: "critical",
      reason_codes: ["drug_allergy_contraindication"],
      reasons: ["Candidate medication conflicts with a recorded patient allergy."],
      structured_rule_refs: ruleRefs.length > 0 ? ruleRefs : ["intrinsic:self_allergen"],
      suggested_revision: "Select an alternative agent without the contraindicated allergen.",
    };
  }
  // Fail closed: the snapshot carried allergy facts that could not be resolved to a
  // code, so a contraindication cannot be ruled out — require review rather than
  // silently allow the candidate.
  if (snapshotView.unresolved_allergy_facts) {
    return {
      check_id: `drug_allergy:${candidateId}`,
      check_type: "drug_allergy",
      candidate_id: candidateId,
      decision: "require_review",
      severity: "medium",
      reason_codes: ["drug_allergy_unresolved_allergy_history"],
      reasons: ["The patient has recorded allergy facts that could not be resolved to codes, so an allergy contraindication cannot be ruled out."],
      structured_rule_refs: ["intrinsic:unresolved_allergy_history"],
      requested_information: ["coded_allergy_list"],
      added_safety_questions: ["Confirm the patient's coded allergy list before proceeding."],
    };
  }
  return undefined;
}
