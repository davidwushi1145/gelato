import {
  compareStrictRfc3339UtcV1,
  computeRegionalFeasibilityAssessmentsDigestV1,
  deriveSafetyContextRefV1,
  validateCanonicalSafetyContextArtifactV1,
  validateTrustedSafetyContextResolverArgsV1,
  validateTrustedSafetyContextResolutionV1,
  type CandidatePackageV1,
  type SafetyContextArtifactV1,
  type TrustedSafetyContextResolverV1,
} from "@gelato/schemas";
import {
  verifyRegionalFeasibilityContextV1,
  type VerifiedRegionalFeasibilityContextV1,
} from "./regional-feasibility-context.ts";

export const REGIONAL_FEASIBILITY_CONTEXT_REJECTED = "REGIONAL_FEASIBILITY_CONTEXT_REJECTED" as const;
export const REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE = "REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE" as const;

export interface VerifiedCanonicalSafetyContextV1 {
  readonly artifact: SafetyContextArtifactV1;
  readonly trusted_now: string;
  readonly context_digest: string;
  readonly assessment_digest: string;
  readonly regional_feasibility?: VerifiedRegionalFeasibilityContextV1;
}

export type TrustedSafetyContextConsumerResultV1 =
  | { readonly status: "resolved"; readonly value: VerifiedCanonicalSafetyContextV1 }
  | { readonly status: "unavailable"; readonly code: typeof REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE }
  | { readonly status: "rejected"; readonly code: typeof REGIONAL_FEASIBILITY_CONTEXT_REJECTED };

export interface VerifySafetyContextInputV1 {
  readonly artifact: unknown;
  readonly candidate_package: CandidatePackageV1;
  readonly trusted_now: string | Date;
  readonly require_regional_feasibility?: boolean;
}

export interface ConsumeTrustedSafetyContextInputV1 {
  readonly safety_context_ref: string;
  readonly candidate_package: CandidatePackageV1;
  readonly resolver?: TrustedSafetyContextResolverV1;
  readonly trusted_runtime_clock: () => string | Date;
  readonly require_regional_feasibility?: boolean;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function normalizeTrustedNow(value: string | Date): string | undefined {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : undefined;
  return typeof value === "string" ? value : undefined;
}

function bindingMatches(artifact: SafetyContextArtifactV1, candidatePackage: CandidatePackageV1): boolean {
  const expected = candidatePackage.binding;
  const actual = artifact.binding;
  return actual.source_candidate_package_id === candidatePackage.candidate_package_id
    && actual.source_candidate_package_digest === candidatePackage.package_digest
    && actual.snapshot_digest === expected.snapshot_digest
    && actual.evidence_bundle_digest === expected.evidence_bundle_digest
    && actual.planner_context_digest === candidatePackage.planner_context_digest
    && actual.objective_digest === expected.objective_digest
    && actual.treatment_region === expected.treatment_region
    && actual.practice_region === expected.practice_region;
}

/** Validates an already-stored artifact without repairing any representation. */
export function verifySafetyContextArtifactV1(
  input: VerifySafetyContextInputV1,
): VerifiedCanonicalSafetyContextV1 {
  const validated = validateCanonicalSafetyContextArtifactV1(input.artifact);
  if (!validated.ok) throw new Error("regional_feasibility_context_rejected");

  const trustedNow = normalizeTrustedNow(input.trusted_now);
  if (trustedNow === undefined) throw new Error("regional_feasibility_context_rejected");
  try {
    if (compareStrictRfc3339UtcV1(validated.value.as_of, trustedNow) > 0
      || compareStrictRfc3339UtcV1(trustedNow, validated.value.expires_at) >= 0) {
      throw new Error("regional_feasibility_context_rejected");
    }
  } catch {
    throw new Error("regional_feasibility_context_rejected");
  }
  if (!bindingMatches(validated.value, input.candidate_package)) {
    throw new Error("regional_feasibility_context_rejected");
  }
  if (input.require_regional_feasibility && validated.value.regional_feasibility === undefined) {
    throw new Error("regional_feasibility_context_rejected");
  }

  const regional = validated.value.regional_feasibility === undefined
    ? undefined
    : verifyRegionalFeasibilityContextV1(validated.value.regional_feasibility, input.candidate_package);
  const artifact = deepFreeze(structuredClone(validated.value));
  return deepFreeze({
    artifact,
    trusted_now: trustedNow,
    context_digest: artifact.context_digest,
    assessment_digest: regional?.assessment_digest ?? computeRegionalFeasibilityAssessmentsDigestV1([]),
    ...(regional === undefined ? {} : { regional_feasibility: regional }),
  });
}

/**
 * Calls only the dedicated host resolver. All errors collapse into a closed,
 * PHI-safe status/code algebra; resolver text and thrown messages are discarded.
 */
export async function consumeTrustedSafetyContextV1(
  input: ConsumeTrustedSafetyContextInputV1,
): Promise<TrustedSafetyContextConsumerResultV1> {
  let resolver: TrustedSafetyContextResolverV1 | undefined;
  try {
    resolver = input.resolver;
  } catch {
    return { status: "rejected", code: REGIONAL_FEASIBILITY_CONTEXT_REJECTED };
  }
  if (resolver === undefined) {
    return { status: "unavailable", code: REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE };
  }

  let trustedNow: string | Date;
  try {
    trustedNow = input.trusted_runtime_clock();
  } catch {
    return { status: "unavailable", code: REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE };
  }

  let resolverArgs: ReturnType<typeof validateTrustedSafetyContextResolverArgsV1>;
  try {
    resolverArgs = validateTrustedSafetyContextResolverArgsV1({
      safety_context_ref: input.safety_context_ref,
      binding: input.candidate_package.binding,
      source_candidate_package_id: input.candidate_package.candidate_package_id,
      source_candidate_package_digest: input.candidate_package.package_digest,
      planner_context_digest: input.candidate_package.planner_context_digest,
    });
  } catch {
    return { status: "rejected", code: REGIONAL_FEASIBILITY_CONTEXT_REJECTED };
  }
  if (!resolverArgs.ok) return { status: "rejected", code: REGIONAL_FEASIBILITY_CONTEXT_REJECTED };
  let rawResolution: unknown;
  try {
    rawResolution = await resolver(resolverArgs.value);
  } catch {
    return { status: "unavailable", code: REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE };
  }

  let resolvedArtifact: unknown;
  try {
    const resolution = validateTrustedSafetyContextResolutionV1(rawResolution);
    if (!resolution.ok) return { status: "rejected", code: REGIONAL_FEASIBILITY_CONTEXT_REJECTED };
    if (resolution.value.status === "unavailable") {
      return { status: "unavailable", code: REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE };
    }
    if (resolution.value.status === "rejected") {
      return { status: "rejected", code: REGIONAL_FEASIBILITY_CONTEXT_REJECTED };
    }
    resolvedArtifact = resolution.value.artifact;
  } catch {
    return { status: "rejected", code: REGIONAL_FEASIBILITY_CONTEXT_REJECTED };
  }

  try {
    const canonical = validateCanonicalSafetyContextArtifactV1(resolvedArtifact);
    if (!canonical.ok || deriveSafetyContextRefV1(canonical.value) !== input.safety_context_ref) {
      return { status: "rejected", code: REGIONAL_FEASIBILITY_CONTEXT_REJECTED };
    }
  } catch {
    return { status: "rejected", code: REGIONAL_FEASIBILITY_CONTEXT_REJECTED };
  }

  try {
    return {
      status: "resolved",
      value: verifySafetyContextArtifactV1({
        artifact: resolvedArtifact,
        candidate_package: input.candidate_package,
        trusted_now: trustedNow,
        require_regional_feasibility: input.require_regional_feasibility,
      }),
    };
  } catch {
    return { status: "rejected", code: REGIONAL_FEASIBILITY_CONTEXT_REJECTED };
  }
}
