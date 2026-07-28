import type { CandidatePackageV1 } from "@gelato/schemas";
import type { VerifiedRegionalFeasibilityContextV1 } from "../context/regional-feasibility-context.ts";
import {
  evaluateRegionalFeasibilityPolicyV1,
  verifyRegionalFeasibilityAuditResultsV1,
  type ActiveRegionalFeasibilityModeV1,
  type VerifiedRegionalFeasibilityAuditResultsV1,
} from "../policy/regional-feasibility-policy.ts";

export interface EvaluateRegionalGuidelineFeasibilityInputV1 {
  readonly candidate_package: CandidatePackageV1;
  readonly context: VerifiedRegionalFeasibilityContextV1;
  readonly mode: ActiveRegionalFeasibilityModeV1;
}

/** Evaluates medication, diagnostic-test, and procedure candidates identically. */
export function evaluateRegionalGuidelineFeasibilityV1(
  input: EvaluateRegionalGuidelineFeasibilityInputV1,
): VerifiedRegionalFeasibilityAuditResultsV1 {
  const actionableKinds = new Map(
    input.candidate_package.candidates.flatMap((candidate) => {
      if (candidate.candidate_category !== "ready_for_safety_review" || candidate.action === undefined) return [];
      return [[candidate.candidate_id, candidate.action.kind] as const];
    }),
  );
  if (actionableKinds.size !== input.context.assessments.length) {
    throw new Error("regional_feasibility_evaluation_input_rejected");
  }

  const results = input.context.assessments.map((entry) => {
    if (actionableKinds.get(entry.candidate_id) !== entry.action_kind) {
      throw new Error("regional_feasibility_evaluation_input_rejected");
    }
    actionableKinds.delete(entry.candidate_id);
    return evaluateRegionalFeasibilityPolicyV1({
      assessment: entry.assessment,
      objective_site_requirement: input.context.context.objective_site_requirement,
      mode: input.mode,
    });
  });
  if (actionableKinds.size !== 0) throw new Error("regional_feasibility_evaluation_input_rejected");
  return verifyRegionalFeasibilityAuditResultsV1(
    results,
    input.context.assessments.map((entry) => entry.assessment),
  );
}
