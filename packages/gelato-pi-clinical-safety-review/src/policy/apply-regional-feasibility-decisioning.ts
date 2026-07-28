import type { SafetyCandidateDecisionV1 } from "@gelato/schemas";
import type { SafetyCheckFindingV1 } from "../contracts/safety-check-result.ts";
import {
  assertCanonicalRegionalFeasibilityAuditResultsV1,
  assertVerifiedRegionalFeasibilityAuditResultsV1,
  type RegionalFeasibilityAuditResultV1,
  type VerifiedRegionalFeasibilityAuditResultsV1,
} from "./regional-feasibility-policy.ts";
import { aggregateCandidateDecision, type CandidateAggregateV1 } from "./decision-lattice.ts";

function regionalFinding(result: RegionalFeasibilityAuditResultV1): SafetyCheckFindingV1 | undefined {
  if (result.effect === "no_effect") {
    if (result.decision_applied) throw new Error("regional_feasibility_decisioning_input_rejected");
    return undefined;
  }
  if (!result.decision_applied) throw new Error("regional_feasibility_decisioning_input_rejected");
  if (result.severity === "none") throw new Error("regional_feasibility_decisioning_input_rejected");
  return {
    check_id: `regional_guideline_feasibility:${result.candidate_id}`,
    check_type: "regional_guideline_feasibility",
    candidate_id: result.candidate_id,
    decision: result.effect,
    severity: result.severity,
    reason_codes: result.reason_codes,
    reasons: [],
    ...(result.added_safety_questions.length === 0 ? {} : { added_safety_questions: result.added_safety_questions }),
    ...(result.requested_information.length === 0 ? {} : { requested_information: result.requested_information }),
  };
}

function favorableAllowDecision(
  aggregate: CandidateAggregateV1,
  result: RegionalFeasibilityAuditResultV1,
): SafetyCandidateDecisionV1 {
  if (aggregate.decision !== "allow" || result.effect !== "allow") return aggregate.dto;
  return {
    candidate_id: aggregate.candidate_id,
    decision: "allow",
    severity: "low",
    reason_codes: ["regional_feasibility_favorable"],
  };
}

/**
 * Pure, explicitly invoked decisioning adapter. Its result-set parameter must
 * come from verifyRegionalFeasibilityAuditResultsV1, which binds every claimed
 * digest to canonical assessment material. Runtime invokes it only from the
 * trusted explicit decisioning profile after mode, policy, and context gates.
 */
export function applyRegionalFeasibilityDecisioningV1(
  clinicalAggregates: readonly CandidateAggregateV1[],
  regionalResults: VerifiedRegionalFeasibilityAuditResultsV1,
): readonly CandidateAggregateV1[] {
  assertVerifiedRegionalFeasibilityAuditResultsV1(regionalResults);
  assertCanonicalRegionalFeasibilityAuditResultsV1(regionalResults);
  const resultsByCandidate = new Map(regionalResults.map((result) => [result.candidate_id, result]));
  if (resultsByCandidate.size !== clinicalAggregates.length) {
    throw new Error("regional_feasibility_decisioning_input_rejected");
  }

  const seen = new Set<string>();
  const output = clinicalAggregates.map((clinicalAggregate) => {
    if (seen.has(clinicalAggregate.candidate_id)) throw new Error("regional_feasibility_decisioning_input_rejected");
    seen.add(clinicalAggregate.candidate_id);
    const result = resultsByCandidate.get(clinicalAggregate.candidate_id);
    if (result === undefined) throw new Error("regional_feasibility_decisioning_input_rejected");
    resultsByCandidate.delete(clinicalAggregate.candidate_id);
    const finding = regionalFinding(result);
    if (finding === undefined) return clinicalAggregate;
    const aggregate = aggregateCandidateDecision(clinicalAggregate.candidate_id, [...clinicalAggregate.findings, finding]);
    const dto = favorableAllowDecision(aggregate, result);
    return dto === aggregate.dto ? aggregate : { ...aggregate, dto };
  });
  if (resultsByCandidate.size !== 0) throw new Error("regional_feasibility_decisioning_input_rejected");
  return Object.freeze(output);
}
