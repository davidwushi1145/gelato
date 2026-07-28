import type { SafetyCheckFindingV1 } from "../contracts/safety-check-result.ts";
import type { SafetySnapshotViewV1 } from "../context/safety-review-input.ts";
import type { SafetyRuleSetV1 } from "../rules/rule-provider.ts";
import { normalizeMedicationCode } from "./normalize-medication.ts";

/**
 * Therapeutic duplication: the same drug is already active, or another active
 * drug shares the same governed therapeutic class. warn or block per the rule.
 * Coarse audit bucket: drug_interaction.
 */
export function checkDuplicateTherapy(
  candidateId: string,
  medicationCode: string,
  snapshotView: SafetySnapshotViewV1,
  ruleSet: SafetyRuleSetV1,
): SafetyCheckFindingV1 | undefined {
  const med = normalizeMedicationCode(medicationCode);
  const active = new Set(snapshotView.active_medication_codes);
  const classByMed = new Map<string, string>();
  for (const rule of ruleSet.duplicate_therapy_rules) classByMed.set(rule.medication_code, rule.class_code);

  let decision: "warn" | "block" | undefined;
  const reasonCodes: string[] = [];
  const ruleRefs: string[] = [];
  for (const rule of ruleSet.duplicate_therapy_rules) {
    if (rule.medication_code !== med) continue;
    const exactDuplicate = active.has(med);
    const classDuplicate = [...active].some((code) => code !== med && classByMed.get(code) === rule.class_code);
    if (!exactDuplicate && !classDuplicate) continue;
    ruleRefs.push(rule.rule_ref);
    reasonCodes.push(`${rule.decision === "block" ? "duplicate_therapy_block" : "duplicate_therapy_warn"}:${rule.class_code}`);
    if (rule.decision === "block") decision = "block";
    else if (decision !== "block") decision = "warn";
  }
  if (!decision) return undefined;
  return {
    check_id: `duplicate_therapy:${candidateId}`,
    check_type: "drug_interaction",
    candidate_id: candidateId,
    decision,
    severity: decision === "block" ? "high" : "medium",
    reason_codes: reasonCodes,
    reasons: ["Candidate medication duplicates an active therapy or therapeutic class."],
    structured_rule_refs: ruleRefs,
    ...(decision === "warn"
      ? { added_safety_questions: ["Confirm the duplicate therapy is intentional before proceeding."] }
      : { suggested_revision: "Remove the duplicate agent or consolidate therapy." }),
  };
}
