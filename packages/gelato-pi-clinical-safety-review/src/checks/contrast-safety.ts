import type { SafetyCheckFindingV1 } from "../contracts/safety-check-result.ts";
import type { SafetySnapshotViewV1 } from "../context/safety-review-input.ts";
import type { SafetyRuleSetV1 } from "../rules/rule-provider.ts";
import { normalizeMedicationCode } from "./normalize-medication.ts";

/**
 * Contrast renal-risk safety for a contrast-bearing diagnostic test. Renal
 * function is read from the snapshot observation channel (biomarkers) as a
 * categorical status. An impaired status drives require_review or block; absent
 * or non-matching renal evidence requires review because the rule model has no
 * explicit "safe" status vocabulary in P0. Coarse audit bucket: dose_range.
 */
export function checkContrastSafety(
  candidateId: string,
  testCode: string,
  snapshotView: SafetySnapshotViewV1,
  ruleSet: SafetyRuleSetV1,
): SafetyCheckFindingV1 | undefined {
  const test = normalizeMedicationCode(testCode);
  let decision: "require_review" | "block" | undefined;
  const reasonCodes: string[] = [];
  const ruleRefs: string[] = [];
  const renalCodes = new Set<string>();
  const rulesByRenalCode = new Map<string, typeof ruleSet.contrast_safety_rules>();
  for (const rule of ruleSet.contrast_safety_rules) {
    if (rule.test_code !== test) continue;
    rulesByRenalCode.set(rule.renal_function_code, [...(rulesByRenalCode.get(rule.renal_function_code) ?? []), rule]);
  }
  for (const [renalCode, rules] of rulesByRenalCode) {
    renalCodes.add(renalCode);
    const observedStatuses = snapshotView.biomarkers.filter((entry) => entry.code === renalCode).map((entry) => entry.status);
    const matchedRules = rules.filter((rule) => observedStatuses.includes(rule.impaired_status));
    if (matchedRules.length === 0) {
      ruleRefs.push(...rules.map((rule) => rule.rule_ref));
      reasonCodes.push(`contrast_renal_risk_unverified:${renalCode}`);
      if (decision !== "block") decision = "require_review";
      continue;
    }
    for (const rule of matchedRules) {
      ruleRefs.push(rule.rule_ref);
      reasonCodes.push(`${rule.decision === "block" ? "contrast_renal_risk_block" : "contrast_renal_risk_review"}:${renalCode}`);
      if (rule.decision === "block") decision = "block";
      else if (decision !== "block") decision = "require_review";
    }
  }
  if (!decision) return undefined;
  return {
    check_id: `contrast_safety:${candidateId}`,
    check_type: "dose_range",
    candidate_id: candidateId,
    decision,
    severity: decision === "block" ? "high" : "medium",
    reason_codes: reasonCodes,
    reasons: ["Renal function is impaired or unverified for contrast administration."],
    structured_rule_refs: ruleRefs,
    ...(decision === "require_review"
      ? { added_safety_questions: ["Confirm renal function supports contrast administration."], requested_information: [...renalCodes] }
      : { suggested_revision: "Use a non-contrast protocol or mitigate renal risk before administering contrast." }),
  };
}
