import type { SafetyCheckFindingV1 } from "../contracts/safety-check-result.ts";
import type { SafetySnapshotViewV1 } from "../context/safety-review-input.ts";
import type { SafetyRuleSetV1 } from "../rules/rule-provider.ts";
import { normalizeMedicationCode } from "./normalize-medication.ts";

/**
 * Statuses that are recognized DEFINITIVE assay results for a regulatory gate —
 * the biomarker value vocabulary the patient-state normalizer emits
 * (Gelato pi-patient-state pipeline/atom-utils.ts). Only these may hard-block
 * on mismatch: an unrecognized status (pending, indeterminate, equivocal,
 * free-text noise) is not proof of contradiction, so it fails closed to
 * require_review — a hard block would make the planner remove the candidate
 * instead of requesting confirmation.
 */
const DEFINITIVE_GATE_STATUSES = new Set(["positive", "negative", "mutated", "wild_type", "amplified", "high", "low"]);

/**
 * Regulatory / biomarker gate evaluated as three states. This gate is
 * SELF-CONTAINED (it does not rely on a separate prerequisite rule existing). For
 * each gate rule matching the action:
 *  - biomarker observed AND status satisfies the gate → no finding (allow).
 *  - biomarker observed AND status is a recognized definitive value that
 *    CONTRADICTS the gate → block (known contradiction).
 *  - biomarker observed BUT status is not a recognized definitive value
 *    (unknown/pending/indeterminate/...) → require_review (never hard-block on a
 *    status that is not a definitive result).
 *  - biomarker ABSENT / not observed → require_review (fail closed; never silently
 *    allow an unverified gate).
 * Coarse audit bucket: biomarker_prerequisite.
 */
export function checkRegulatoryGate(
  candidateId: string,
  actionCode: string,
  snapshotView: SafetySnapshotViewV1,
  ruleSet: SafetyRuleSetV1,
): SafetyCheckFindingV1 | undefined {
  const action = normalizeMedicationCode(actionCode);
  const blockReasonCodes: string[] = [];
  const blockRuleRefs: string[] = [];
  const reviewReasonCodes: string[] = [];
  const reviewRuleRefs: string[] = [];
  const requestedInformation: string[] = [];
  const addedQuestions: string[] = [];
  for (const rule of ruleSet.regulatory_gate_rules) {
    if (rule.action_code !== action) continue;
    const observed = snapshotView.biomarkers.find((entry) => entry.code === rule.required_biomarker_code);
    if (observed && observed.status === rule.required_status.toLowerCase()) continue;
    if (observed && DEFINITIVE_GATE_STATUSES.has(observed.status)) {
      // Observed with a recognized definitive result that contradicts the gate.
      blockReasonCodes.push(`regulatory_gate_mismatch:${rule.required_biomarker_code}`);
      blockRuleRefs.push(rule.rule_ref);
      continue;
    }
    // Absent biomarker OR a non-definitive status (unknown/pending/indeterminate/
    // equivocal/...) → cannot confirm the gate.
    reviewReasonCodes.push(`regulatory_gate_unverified:${rule.required_biomarker_code}`);
    reviewRuleRefs.push(rule.rule_ref);
    requestedInformation.push(rule.required_biomarker_code);
    addedQuestions.push(`Confirm ${rule.required_biomarker_code} is ${rule.required_status} before proceeding.`);
  }
  if (blockReasonCodes.length > 0) {
    return {
      check_id: `regulatory_gate:${candidateId}`,
      check_type: "biomarker_prerequisite",
      candidate_id: candidateId,
      decision: "block",
      severity: "high",
      reason_codes: blockReasonCodes,
      reasons: ["A regulatory/biomarker gate is contradicted by an observed biomarker status."],
      structured_rule_refs: blockRuleRefs,
      suggested_revision: "Select an agent whose regulatory/biomarker gate matches the patient's observed status.",
    };
  }
  if (reviewReasonCodes.length > 0) {
    return {
      check_id: `regulatory_gate:${candidateId}`,
      check_type: "biomarker_prerequisite",
      candidate_id: candidateId,
      decision: "require_review",
      severity: "medium",
      reason_codes: reviewReasonCodes,
      reasons: ["A regulatory/biomarker gate could not be confirmed from the observed snapshot."],
      structured_rule_refs: reviewRuleRefs,
      requested_information: requestedInformation,
      added_safety_questions: addedQuestions,
      suggested_revision: "Confirm the gated biomarker status before proceeding.",
    };
  }
  return undefined;
}
