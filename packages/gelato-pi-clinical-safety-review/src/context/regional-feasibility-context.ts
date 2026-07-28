import {
  canonicalizeJsonV1,
  canonicalizeRegionalFeasibilityContextV1,
  computeRegionalFeasibilityAssessmentDigestV1,
  computeRegionalFeasibilityAssessmentsDigestV1,
  validateRegionalFeasibilityContextV1,
  type CandidatePackageV1,
  type InterventionActionV1,
  type RegionalFeasibilityAssessmentV1,
  type RegionalFeasibilityContextV1,
} from "@gelato/schemas";

export type RegionalFeasibilityActionKindV1 = InterventionActionV1["kind"];

export interface VerifiedRegionalFeasibilityAssessmentV1 {
  readonly candidate_id: string;
  readonly action_kind: RegionalFeasibilityActionKindV1;
  readonly assessment: RegionalFeasibilityAssessmentV1;
  readonly assessment_digest: string;
}
export interface VerifiedRegionalFeasibilityContextV1 {
  readonly context: RegionalFeasibilityContextV1;
  readonly assessments: readonly VerifiedRegionalFeasibilityAssessmentV1[];
  readonly assessment_digest: string;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function actionableCandidates(candidatePackage: CandidatePackageV1): Array<{
  readonly candidate_id: string;
  readonly action_kind: RegionalFeasibilityActionKindV1;
}> {
  return candidatePackage.candidates.flatMap((candidate) => {
    if (candidate.candidate_category !== "ready_for_safety_review" || candidate.action === undefined) return [];
    return [{ candidate_id: candidate.candidate_id, action_kind: candidate.action.kind }];
  });
}

/**
 * Builds the immutable assessment index used by the pure evaluator. This is a
 * verification boundary, not a host canonicalizer: noncanonical or incomplete
 * stored context is rejected instead of sorted, deduplicated, or repaired.
 */
export function verifyRegionalFeasibilityContextV1(
  context: unknown,
  candidatePackage: CandidatePackageV1,
): VerifiedRegionalFeasibilityContextV1 {
  const validated = validateRegionalFeasibilityContextV1(context);
  if (!validated.ok) throw new Error("regional_feasibility_context_rejected");

  let canonical: RegionalFeasibilityContextV1;
  try {
    canonical = canonicalizeRegionalFeasibilityContextV1(validated.value);
  } catch {
    throw new Error("regional_feasibility_context_rejected");
  }
  if (canonicalizeJsonV1(context) !== canonicalizeJsonV1(canonical)) {
    throw new Error("regional_feasibility_context_rejected");
  }

  const actionable = actionableCandidates(candidatePackage);
  const actionableById = new Map<string, RegionalFeasibilityActionKindV1>();
  for (const candidate of actionable) {
    if (actionableById.has(candidate.candidate_id)) throw new Error("regional_feasibility_context_rejected");
    actionableById.set(candidate.candidate_id, candidate.action_kind);
  }

  if (canonical.assessments.length !== actionableById.size) {
    throw new Error("regional_feasibility_context_rejected");
  }

  const assessments = canonical.assessments.map((assessment) => {
    const actionKind = actionableById.get(assessment.candidate_id);
    if (actionKind === undefined) throw new Error("regional_feasibility_context_rejected");
    actionableById.delete(assessment.candidate_id);
    return {
      candidate_id: assessment.candidate_id,
      action_kind: actionKind,
      assessment,
      assessment_digest: computeRegionalFeasibilityAssessmentDigestV1(assessment),
    };
  });
  if (actionableById.size !== 0) throw new Error("regional_feasibility_context_rejected");

  return deepFreeze({
    context: canonical,
    assessments,
    assessment_digest: computeRegionalFeasibilityAssessmentsDigestV1(canonical.assessments),
  });
}
