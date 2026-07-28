import type { SafetyCheckFindingV1 } from "../contracts/safety-check-result.ts";
import type { SafetySnapshotViewV1 } from "../context/safety-review-input.ts";
import type { SafetyRuleSetV1 } from "../rules/rule-provider.ts";
import { normalizeMedicationCode } from "./normalize-medication.ts";

/** Drug-drug interaction against the active medication list → warn or block per rule. */
export function checkDrugInteraction(
  candidateId: string,
  medicationCode: string,
  snapshotView: SafetySnapshotViewV1,
  ruleSet: SafetyRuleSetV1,
): SafetyCheckFindingV1 | undefined {
  const med = normalizeMedicationCode(medicationCode);
  const active = new Set(snapshotView.active_medication_codes);
  let decision: "warn" | "block" | undefined;
  const ruleRefs: string[] = [];
  for (const rule of ruleSet.interaction_rules) {
    const forward = rule.medication_code === med && rule.interacts_with.some((code) => active.has(code));
    const reverse = active.has(rule.medication_code) && rule.interacts_with.includes(med);
    if (!forward && !reverse) continue;
    ruleRefs.push(rule.rule_ref);
    if (rule.decision === "block") decision = "block";
    else if (decision !== "block") decision = "warn";
  }
  // Fail closed: the snapshot carried active-medication facts that could not be
  // resolved to codes, so a drug-drug interaction cannot be ruled out. This
  // escalation also dominates a coded `warn` (require_review > warn) — a monitorable
  // interaction must not mask an unreadable active-medication list — but never
  // downgrades a coded `block`.
  if (decision !== "block" && snapshotView.unresolved_active_medication_facts) {
    return {
      check_id: `drug_interaction:${candidateId}`,
      check_type: "drug_interaction",
      candidate_id: candidateId,
      decision: "require_review",
      severity: "medium",
      reason_codes: decision === "warn" ? ["drug_interaction_monitor", "drug_interaction_unresolved_medication_list"] : ["drug_interaction_unresolved_medication_list"],
      reasons: ["The patient's active medications could not be fully resolved to codes, so a drug-drug interaction cannot be ruled out."],
      structured_rule_refs: ruleRefs.length > 0 ? ruleRefs : ["intrinsic:unresolved_medication_list"],
      requested_information: ["coded_active_medication_list"],
      added_safety_questions: ["Confirm the patient's coded active medication list before proceeding."],
    };
  }
  if (!decision) return undefined;
  return {
    check_id: `drug_interaction:${candidateId}`,
    check_type: "drug_interaction",
    candidate_id: candidateId,
    decision,
    severity: decision === "block" ? "high" : "medium",
    reason_codes: [decision === "block" ? "drug_interaction_contraindication" : "drug_interaction_monitor"],
    reasons: ["Candidate medication interacts with an active medication."],
    structured_rule_refs: ruleRefs,
    ...(decision === "warn" ? { added_safety_questions: ["Confirm interaction monitoring plan for concomitant therapy."] } : {}),
  };
}
