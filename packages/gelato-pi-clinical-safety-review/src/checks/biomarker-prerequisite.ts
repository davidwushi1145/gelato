import type { SafetyCheckFindingV1 } from "../contracts/safety-check-result.ts";
import type { SafetySnapshotViewV1 } from "../context/safety-review-input.ts";
import type { SafetyRuleSetV1 } from "../rules/rule-provider.ts";
import { normalizeMedicationCode } from "./normalize-medication.ts";

/** Required biomarker prerequisite unmet/unknown → require_review (needs more information). */
export function checkBiomarkerPrerequisite(
  candidateId: string,
  actionCode: string,
  snapshotView: SafetySnapshotViewV1,
  ruleSet: SafetyRuleSetV1,
): SafetyCheckFindingV1 | undefined {
  const action = normalizeMedicationCode(actionCode);
  const reasonCodes: string[] = [];
  const requestedInformation: string[] = [];
  const addedQuestions: string[] = [];
  const ruleRefs: string[] = [];
  for (const rule of ruleSet.biomarker_rules) {
    if (rule.action_code !== action) continue;
    const observed = snapshotView.biomarkers.find((entry) => entry.code === rule.required_biomarker_code);
    if (observed && observed.status === rule.required_status.toLowerCase()) continue;
    reasonCodes.push(`biomarker_prerequisite_unmet:${rule.required_biomarker_code}`);
    requestedInformation.push(rule.required_biomarker_code);
    addedQuestions.push(`Confirm ${rule.required_biomarker_code} is ${rule.required_status} before proceeding.`);
    ruleRefs.push(rule.rule_ref);
  }
  if (reasonCodes.length === 0) return undefined;
  return {
    check_id: `biomarker_prerequisite:${candidateId}`,
    check_type: "biomarker_prerequisite",
    candidate_id: candidateId,
    decision: "require_review",
    severity: "medium",
    reason_codes: reasonCodes,
    reasons: ["A governed biomarker prerequisite is unmet or unknown for this candidate."],
    structured_rule_refs: ruleRefs,
    requested_information: requestedInformation,
    added_safety_questions: addedQuestions,
  };
}
