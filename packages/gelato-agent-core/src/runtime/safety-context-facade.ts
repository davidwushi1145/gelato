import {
  SAFETY_CONTEXT_SCHEMA_VERSION_V1,
  canonicalizeRegionalFeasibilityContextV1,
  canonicalizeJsonV1,
  canonicalizeSafetyContextPayloadV1,
  compareStrictRfc3339UtcV1,
  computeSafetyContextDigestV1,
  deriveSafetyContextRefV1 as deriveSharedSafetyContextRefV1,
  isSafetyContextRefV1,
  sha256DigestCanonicalJsonV1,
  validateCanonicalSafetyContextArtifactV1,
  validateRegionalGuidelineFeasibilityClaimAuthorityV1,
  validateTrustedSafetyContextResolverArgsV1,
  type SafetyContextArtifactV1,
  type SafetyContextBindingV1,
  type RegionalFeasibilityContextV1,
  type RegionalGuidelineFeasibilityClaimAuthorityV1,
  type RegionalGuidelineFeasibilityClaimV1,
  type RegionalResourceConstraintV1,
  type TrustedSafetyContextResolverV1,
} from "@gelato/schemas";
import type { PostgresExactArtifactFacade } from "../adapters/package-store-facades.js";
import { PersistenceError } from "./errors.js";

const SAFETY_CONTEXT_ARTIFACT_KIND_V1 = "safety_context";
export interface BuildRegionalFeasibilityContextFromClaimsInputV1 {
  readonly candidates: readonly {
    readonly candidate_id: string;
    readonly intervention_code: string;
  }[];
  readonly claims: readonly unknown[];
  readonly authority: RegionalGuidelineFeasibilityClaimAuthorityV1;
  readonly objective_site_requirement?: "regional_proxy_sufficient" | "site_operational_verification_required";
}

function actionableRegionalClaim(claim: RegionalGuidelineFeasibilityClaimV1): boolean {
  return claim.applicability_status === "not_applicable"
    || claim.regional_accessibility_signal !== "not_stated"
    || claim.resource_constraints.length > 0;
}

function mergeRegionalResources(claims: readonly RegionalGuidelineFeasibilityClaimV1[]): {
  readonly resources: readonly RegionalResourceConstraintV1[];
  readonly materialConflict: boolean;
} {
  const resources = new Map<string, RegionalResourceConstraintV1>();
  let materialConflict = false;
  for (const resource of claims.flatMap((claim) => [...claim.resource_constraints])) {
    const identity = `${resource.resource_type}\u0000${resource.resource_code}`;
    const existing = resources.get(identity);
    if (existing === undefined) {
      resources.set(identity, {
        resource_type: resource.resource_type,
        resource_code: resource.resource_code,
        requirement: resource.requirement,
        site_attestation_required: resource.site_attestation_required,
        evidence_refs: [...resource.evidence_refs],
      });
      continue;
    }
    if (existing.requirement !== resource.requirement
      || existing.site_attestation_required !== resource.site_attestation_required) materialConflict = true;
    resources.set(identity, {
      resource_type: resource.resource_type,
      resource_code: resource.resource_code,
      requirement: existing.requirement === "required" || resource.requirement === "required" ? "required" : "conditional",
      site_attestation_required: existing.site_attestation_required || resource.site_attestation_required,
      evidence_refs: [...new Set([...existing.evidence_refs, ...resource.evidence_refs])],
    });
  }
  return { resources: [...resources.values()], materialConflict };
}

/** Host-owned authority filter and deterministic claim-to-context projection.
 * Invalid, stale, wrong-region, audit-only, RAG-shaped, blocked/extra-field, or
 * grade/reimbursement-only claims never reach the decisioning context. */
export function buildRegionalFeasibilityContextFromClaimsV1(
  input: BuildRegionalFeasibilityContextFromClaimsInputV1,
): RegionalFeasibilityContextV1 {
  const objective = input.objective_site_requirement ?? "regional_proxy_sufficient";
  const eligibleClaims = input.claims.flatMap((claim) => {
    const validated = validateRegionalGuidelineFeasibilityClaimAuthorityV1(claim, input.authority);
    return validated.ok && actionableRegionalClaim(validated.value) ? [validated.value] : [];
  });
  const assessments = input.candidates.map((candidate) => {
    const claims = eligibleClaims.filter((claim) => claim.intervention_code === candidate.intervention_code);
    if (claims.length === 0) {
      return {
        candidate_id: candidate.candidate_id,
        evaluation_status: "not_evaluated" as const,
        guideline_applicability: "not_evaluated" as const,
        regional_feasibility: "unknown" as const,
        evidence_conflict_status: "none" as const,
        feasibility_requirement: objective === "site_operational_verification_required"
          ? "site_verification_required" as const
          : "regional_proxy_sufficient" as const,
        claim_ids: [] as string[],
        evidence_refs: [] as string[],
        resource_constraints: [] as RegionalResourceConstraintV1[],
      };
    }
    const applicability = new Set(claims.map((claim) => claim.applicability_status));
    const accessibility = new Set(claims.map((claim) => claim.regional_accessibility_signal));
    const resourceMerge = mergeRegionalResources(claims.filter((claim) => claim.applicability_status !== "not_applicable"));
    const resourceConstraints = resourceMerge.resources;
    const accessibilityConflict = accessibility.has("regionally_favorable") && accessibility.has("regionally_limited");
    const applicabilityConflict = applicability.has("applicable") && applicability.has("not_applicable");
    const evidenceConflict = accessibilityConflict || applicabilityConflict || resourceMerge.materialConflict;
    const guidelineApplicability = applicabilityConflict
      ? "uncertain" as const
      : applicability.has("not_applicable")
        ? "not_applicable" as const
        : applicability.has("uncertain")
          ? "uncertain" as const
          : "applicable" as const;
    const regionalFeasibility = evidenceConflict
      || guidelineApplicability !== "applicable"
      || accessibility.has("unknown")
      ? "unknown" as const
      : accessibility.has("regionally_limited")
        ? "limited" as const
        : accessibility.has("regionally_favorable")
          ? "favorable" as const
          : "unknown" as const;
    return {
      candidate_id: candidate.candidate_id,
      evaluation_status: "evaluated" as const,
      guideline_applicability: guidelineApplicability,
      regional_feasibility: regionalFeasibility,
      evidence_conflict_status: evidenceConflict ? "unresolved" as const : "none" as const,
      feasibility_requirement: objective === "site_operational_verification_required"
        || resourceConstraints.some((resource) => resource.requirement === "required" && resource.site_attestation_required)
        ? "site_verification_required" as const
        : "regional_proxy_sufficient" as const,
      claim_ids: [...new Set(claims.map((claim) => claim.claim_id))],
      evidence_refs: [...new Set(claims.flatMap((claim) => [...claim.evidence_refs]))],
      resource_constraints: resourceConstraints,
    };
  });
  return canonicalizeRegionalFeasibilityContextV1({
    schema_version: "regional_feasibility_context.v1",
    policy_version: "regional_feasibility_policy.v1",
    access_scope: "regional_guideline_proxy",
    site_verification_status: "not_performed",
    objective_site_requirement: objective,
    assessments,
  });
}

function cloneFrozen<T>(value: T): T {
  const clone = structuredClone(value);
  const freeze = (candidate: unknown): void => {
    if (candidate === null || typeof candidate !== "object" || Object.isFrozen(candidate)) return;
    for (const child of Object.values(candidate)) freeze(child);
    Object.freeze(candidate);
  };
  freeze(clone);
  return clone;
}

function assertCanonicalArtifact(value: unknown): SafetyContextArtifactV1 {
  const validated = validateCanonicalSafetyContextArtifactV1(value);
  if (!validated.ok) throw new Error("safety_context_artifact_invalid");
  return validated.value;
}

function isSafetyContextIntegrityError(error: unknown): boolean {
  return error instanceof PersistenceError
    ? error.code === "ARTIFACT_INTEGRITY_ERROR" || error.code === "ARTIFACT_INTEGRITY_CONFLICT"
    : error instanceof Error && (
      error.message === "artifact_facade_resolution_mismatch"
      || /safety_context_(?:artifact_invalid|store_integrity_error)/.test(error.message)
    );
}

export type BuildSafetyContextArtifactInputV1 = Omit<SafetyContextArtifactV1, "schema_version" | "context_digest">;

export function buildSafetyContextArtifactV1(input: BuildSafetyContextArtifactInputV1): SafetyContextArtifactV1 {
  const governedInput = {
    schema_version: SAFETY_CONTEXT_SCHEMA_VERSION_V1,
    context_id: input.context_id,
    binding: structuredClone(input.binding),
    ...(input.regional_feasibility === undefined ? {} : { regional_feasibility: structuredClone(input.regional_feasibility) }),
    as_of: input.as_of,
    expires_at: input.expires_at,
  } as const;
  const payload = canonicalizeSafetyContextPayloadV1(governedInput);
  return cloneFrozen(assertCanonicalArtifact({ ...payload, context_digest: computeSafetyContextDigestV1(payload) }));
}

export function deriveSafetyContextRefV1(artifact: SafetyContextArtifactV1): string {
  return deriveSharedSafetyContextRefV1(artifact);
}

export interface SafetyContextArtifactStoreV1 {
  put(artifact: SafetyContextArtifactV1, expectedRef?: string): Promise<{
    readonly status: "created" | "replayed";
    readonly safety_context_ref: string;
  }>;
  resolve(safetyContextRef: string): Promise<SafetyContextArtifactV1 | undefined>;
}

export function createInMemorySafetyContextArtifactStoreV1(): SafetyContextArtifactStoreV1 {
  const records = new Map<string, SafetyContextArtifactV1>();
  return Object.freeze({
    async put(value: SafetyContextArtifactV1, expectedRef?: string) {
      const artifact = assertCanonicalArtifact(value);
      const ref = deriveSafetyContextRefV1(artifact);
      if (expectedRef !== undefined && expectedRef !== ref) throw new Error("safety_context_ref_collision");
      const existing = records.get(ref);
      if (existing !== undefined) {
        if (canonicalizeJsonV1(existing) !== canonicalizeJsonV1(artifact)) throw new Error("safety_context_ref_collision");
        return { status: "replayed" as const, safety_context_ref: ref };
      }
      records.set(ref, cloneFrozen(artifact));
      return { status: "created" as const, safety_context_ref: ref };
    },
    async resolve(ref: string) {
      if (!isSafetyContextRefV1(ref)) return undefined;
      const artifact = records.get(ref);
      return artifact === undefined ? undefined : cloneFrozen(artifact);
    },
  });
}

export function createPostgresSafetyContextArtifactStoreV1(facade: PostgresExactArtifactFacade): SafetyContextArtifactStoreV1 {
  return Object.freeze({
    async put(value: SafetyContextArtifactV1, expectedRef?: string) {
      const artifact = assertCanonicalArtifact(value);
      const ref = deriveSafetyContextRefV1(artifact);
      if (expectedRef !== undefined && expectedRef !== ref) throw new Error("safety_context_ref_collision");
      const status = await facade.putExact({
        artifactRef: ref,
        artifactKind: SAFETY_CONTEXT_ARTIFACT_KIND_V1,
        schemaVersion: artifact.schema_version,
        semanticDigest: artifact.context_digest,
        bindingDigest: computeSafetyContextBindingDigestV1(artifact.binding),
        value: artifact,
        outputSlot: "safety_context",
      });
      if (status === "conflict") throw new Error("safety_context_ref_collision");
      return { status, safety_context_ref: ref };
    },
    async resolve(ref: string) {
      if (!isSafetyContextRefV1(ref)) return undefined;
      const value = await facade.resolveExact<SafetyContextArtifactV1>({
        artifactRef: ref,
        artifactKind: SAFETY_CONTEXT_ARTIFACT_KIND_V1,
        schemaVersion: SAFETY_CONTEXT_SCHEMA_VERSION_V1,
      });
      if (value === undefined) return undefined;
      const artifact = assertCanonicalArtifact(value);
      if (deriveSafetyContextRefV1(artifact) !== ref) throw new Error("safety_context_store_integrity_error");
      return cloneFrozen(artifact);
    },
  });
}

export function computeSafetyContextBindingDigestV1(binding: SafetyContextBindingV1): string {
  return sha256DigestCanonicalJsonV1(binding);
}

function bindingMatches(artifact: SafetyContextArtifactV1, input: Parameters<TrustedSafetyContextResolverV1>[0]): boolean {
  const binding = artifact.binding;
  return binding.source_candidate_package_id === input.source_candidate_package_id
    && binding.source_candidate_package_digest === input.source_candidate_package_digest
    && binding.snapshot_digest === input.binding.snapshot_digest
    && binding.evidence_bundle_digest === input.binding.evidence_bundle_digest
    && binding.objective_digest === input.binding.objective_digest
    && binding.treatment_region === input.binding.treatment_region
    && binding.practice_region === input.binding.practice_region
    && binding.planner_context_digest === input.planner_context_digest;
}

export interface SafetyContextHostFacadeV1 {
  readonly store: SafetyContextArtifactStoreV1;
  readonly resolver: TrustedSafetyContextResolverV1;
  resolveStrict(input: Parameters<TrustedSafetyContextResolverV1>[0]): Promise<SafetyContextHostStrictResolutionV1>;
  build(input: BuildSafetyContextArtifactInputV1): SafetyContextArtifactV1;
  storeArtifact(artifact: SafetyContextArtifactV1): Promise<{ readonly status: "created" | "replayed"; readonly safety_context_ref: string }>;
}

export type SafetyContextHostStrictResolutionV1 =
  | { readonly status: "resolved"; readonly artifact: SafetyContextArtifactV1 }
  | { readonly status: "rejected"; readonly reason_code: "integrity_rejected" | "binding_rejected" | "ttl_rejected"; readonly artifact?: SafetyContextArtifactV1 }
  | { readonly status: "unavailable"; readonly reason_code: "not_found" | "store_unavailable" };

type SafetyContextHostIntegrityResolutionV1 =
  | { readonly status: "resolved"; readonly artifact: SafetyContextArtifactV1 }
  | { readonly status: "rejected"; readonly reason_code: "integrity_rejected" | "binding_rejected"; readonly artifact?: SafetyContextArtifactV1 }
  | { readonly status: "unavailable"; readonly reason_code: "not_found" | "store_unavailable" };

export function createSafetyContextHostFacadeV1(input: {
  readonly store: SafetyContextArtifactStoreV1;
  readonly clock: { now(): string };
}): SafetyContextHostFacadeV1 {
  const resolveIntegrity = async (rawArgs: Parameters<TrustedSafetyContextResolverV1>[0]): Promise<SafetyContextHostIntegrityResolutionV1> => {
    let args: ReturnType<typeof validateTrustedSafetyContextResolverArgsV1>;
    try {
      args = validateTrustedSafetyContextResolverArgsV1(rawArgs);
    } catch {
      return { status: "unavailable", reason_code: "not_found" };
    }
    if (!args.ok) return { status: "unavailable", reason_code: "not_found" };
    let artifact: SafetyContextArtifactV1 | undefined;
    try {
      artifact = await input.store.resolve(args.value.safety_context_ref);
    } catch (error) {
      if (isSafetyContextIntegrityError(error)) {
        return { status: "rejected", reason_code: "integrity_rejected" };
      }
      return { status: "unavailable", reason_code: "store_unavailable" };
    }
    if (artifact === undefined) return { status: "unavailable", reason_code: "not_found" };
    try {
      const canonical = assertCanonicalArtifact(artifact);
      if (deriveSafetyContextRefV1(canonical) !== args.value.safety_context_ref) return { status: "rejected", reason_code: "integrity_rejected", artifact: cloneFrozen(canonical) };
      if (!bindingMatches(canonical, args.value)) return { status: "rejected", reason_code: "binding_rejected", artifact: cloneFrozen(canonical) };
      return { status: "resolved", artifact: cloneFrozen(canonical) };
    } catch {
      return { status: "rejected", reason_code: "integrity_rejected" };
    }
  };
  const resolveStrict = async (rawArgs: Parameters<TrustedSafetyContextResolverV1>[0]): Promise<SafetyContextHostStrictResolutionV1> => {
    const resolution = await resolveIntegrity(rawArgs);
    if (resolution.status !== "resolved") return resolution;
    try {
      const now = input.clock.now();
      if (compareStrictRfc3339UtcV1(resolution.artifact.as_of, now) > 0
        || compareStrictRfc3339UtcV1(now, resolution.artifact.expires_at) >= 0) {
        return { status: "rejected", reason_code: "ttl_rejected", artifact: resolution.artifact };
      }
      return resolution;
    } catch {
      return { status: "rejected", reason_code: "integrity_rejected" };
    }
  };
  const resolver: TrustedSafetyContextResolverV1 = async (rawArgs) => {
    const resolution = await resolveIntegrity(rawArgs);
    if (resolution.status !== "rejected") return resolution;
    return { status: "rejected", reason_code: resolution.reason_code };
  };
  return Object.freeze({
    store: input.store,
    resolver,
    resolveStrict,
    build: buildSafetyContextArtifactV1,
    storeArtifact: (artifact: SafetyContextArtifactV1) => input.store.put(artifact),
  });
}
