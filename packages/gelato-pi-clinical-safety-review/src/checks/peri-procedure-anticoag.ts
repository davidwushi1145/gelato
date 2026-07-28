import type { SafetyCheckFindingV1 } from "../contracts/safety-check-result.ts";
import type { SafetySnapshotViewV1 } from "../context/safety-review-input.ts";
import type { SafetyRuleSetV1 } from "../rules/rule-provider.ts";
import { normalizeMedicationCode } from "./normalize-medication.ts";

/**
 * Peri-procedure anticoagulation risk: an active anticoagulant combined with a
 * bleeding-risk procedure → warn or block per rule. Coarse audit bucket:
 * drug_interaction.
 */
export function checkPeriProcedureAnticoag(
  candidateId: string,
  procedureCode: string,
  snapshotView: SafetySnapshotViewV1,
  ruleSet: SafetyRuleSetV1,
): SafetyCheckFindingV1 | undefined {
  const procedure = normalizeMedicationCode(procedureCode);
  const active = new Set(snapshotView.active_medication_codes);
  let decision: "warn" | "block" | undefined;
  let hasProcedureRule = false;
  const reasonCodes: string[] = [];
  const ruleRefs: string[] = [];
  for (const rule of ruleSet.peri_procedure_anticoag_rules) {
    if (rule.procedure_code !== procedure) continue;
    hasProcedureRule = true;
    const onAnticoagulant = rule.anticoagulant_codes.some((code) => active.has(normalizeMedicationCode(code)));
    if (!onAnticoagulant) continue;
    ruleRefs.push(rule.rule_ref);
    reasonCodes.push(`peri_procedure_anticoag_${rule.decision === "block" ? "block" : "warn"}`);
    if (rule.decision === "block") decision = "block";
    else if (decision !== "block") decision = "warn";
  }
  if (hasProcedureRule && decision !== "block" && snapshotView.unresolved_active_medication_facts) {
    // Fail closed only for governed procedures: an uncoded active anticoagulant
    // must not slip through as "no bleeding risk", but ungoverned procedures are
    // outside this check's rule surface. Preserve coded warn evidence when present.
    return {
      check_id: `peri_procedure_anticoag:${candidateId}`,
      check_type: "drug_interaction",
      candidate_id: candidateId,
      decision: "require_review",
      severity: "medium",
      reason_codes: [...reasonCodes, "peri_procedure_anticoag_unresolved_medication_list"],
      reasons: [
        ...(decision === "warn" ? ["An active anticoagulant poses a peri-procedure bleeding risk."] : []),
        "The patient's active medications could not be fully resolved to codes, so a peri-procedure anticoagulation bleeding risk cannot be ruled out.",
      ],
      structured_rule_refs: ruleRefs.length > 0 ? [...ruleRefs, "intrinsic:unresolved_medication_list"] : ["intrinsic:unresolved_medication_list"],
      requested_information: ["coded_active_medication_list"],
      added_safety_questions: ["Confirm the patient's coded active medication list before this procedure."],
    };
  }
  if (!decision) return undefined;
  return {
    check_id: `peri_procedure_anticoag:${candidateId}`,
    check_type: "drug_interaction",
    candidate_id: candidateId,
    decision,
    severity: decision === "block" ? "high" : "medium",
    reason_codes: reasonCodes,
    reasons: ["An active anticoagulant poses a peri-procedure bleeding risk."],
    structured_rule_refs: ruleRefs,
    ...(decision === "warn"
      ? { added_safety_questions: ["Confirm peri-procedure anticoagulation management before proceeding."] }
      : { suggested_revision: "Hold or bridge anticoagulation per protocol before this procedure." }),
  };
}
