import { describe, expect, it } from "vitest";
import {
  REGIONAL_FEASIBILITY_ASSESSMENTS_DIGEST_DOMAIN_V1,
  REGIONAL_FEASIBILITY_ASSESSMENT_DIGEST_DOMAIN_V1,
  SAFETY_CONTEXT_DIGEST_DOMAIN_V1,
  SAFETY_CONTEXT_SCHEMA_VERSION_V1,
  canonicalizeJsonV1,
  canonicalizeRegionalFeasibilityAssessmentV1,
  canonicalizeRegionalFeasibilityAssessmentsV1,
  canonicalizeSafetyContextPayloadV1,
  computeRegionalFeasibilityAssessmentDigestV1,
  computeRegionalFeasibilityAssessmentsDigestV1,
  computeSafetyContextDigestV1,
  deriveSafetyContextRefV1,
  isSafetyContextIdV1,
  isSafetyContextRefV1,
  sha256DigestCanonicalJsonV1,
  validateCanonicalSafetyContextArtifactV1,
  validateSafetyContextArtifactV1,
  validateTrustedSafetyContextResolutionV1,
  validateTrustedSafetyContextResolverArgsV1,
  type RegionalFeasibilityAssessmentV1,
  type RegionalResourceConstraintV1,
  type SafetyContextArtifactV1,
  type SafetyContextDigestInputV1,
  type TrustedSafetyContextResolverV1,
} from "../src/index.ts";

const resource: RegionalResourceConstraintV1 = {
  resource_type: "diagnostic_capability",
  resource_code: "her2-testing",
  requirement: "required",
  site_attestation_required: true,
  evidence_refs: ["resource-evidence-1", "resource-evidence-2"],
  description: "Governed diagnostic capability requirement.",
};

const assessment: RegionalFeasibilityAssessmentV1 = {
  candidate_id: "cand-1",
  evaluation_status: "evaluated",
  guideline_applicability: "applicable",
  regional_feasibility: "favorable",
  evidence_conflict_status: "none",
  feasibility_requirement: "site_verification_required",
  claim_ids: ["claim-1", "claim-2"],
  evidence_refs: ["evidence-1", "evidence-2"],
  resource_constraints: [resource],
};

const digestInput: SafetyContextDigestInputV1 = {
  schema_version: SAFETY_CONTEXT_SCHEMA_VERSION_V1,
  context_id: "safety_context_v1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  binding: {
    source_candidate_package_id: "candidate_package_v1_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    source_candidate_package_digest: `sha256:${"1".repeat(64)}`,
    snapshot_digest: `sha256:${"2".repeat(64)}`,
    evidence_bundle_digest: `sha256:${"3".repeat(64)}`,
    planner_context_digest: `sha256:${"4".repeat(64)}`,
    objective_digest: `sha256:${"5".repeat(64)}`,
    treatment_region: "US",
    practice_region: "US",
  },
  regional_feasibility: {
    schema_version: "regional_feasibility_context.v1",
    policy_version: "regional_feasibility_policy.v1",
    access_scope: "regional_guideline_proxy",
    site_verification_status: "not_performed",
    objective_site_requirement: "regional_proxy_sufficient",
    assessments: [assessment],
  },
  as_of: "2026-07-01T00:00:00.000Z",
  expires_at: "2026-08-01T00:00:00.000Z",
};

function artifact(input: SafetyContextDigestInputV1 = digestInput): SafetyContextArtifactV1 {
  const canonical = canonicalizeSafetyContextPayloadV1(input);
  return { ...canonical, context_digest: computeSafetyContextDigestV1(canonical) };
}

describe("safety context shared contract and digest ownership", () => {
  it("derives a canonical hierarchical ref without narrowing context_id", () => {
    const hierarchical = artifact({ ...digestInput, context_id: "tenant/a" });
    const ref = deriveSafetyContextRefV1(hierarchical);
    expect(ref).toBe(`safety_context/tenant/a/${hierarchical.context_digest.slice(7, 39)}`);
    expect(isSafetyContextRefV1(ref)).toBe(true);
  });
  it("keeps every valid context id inside the canonical 240-character ref domain", () => {
    const maxLengthId = "a".repeat(192);
    const maxLengthArtifact = artifact({ ...digestInput, context_id: maxLengthId });
    const maxLengthRef = deriveSafetyContextRefV1(maxLengthArtifact);
    expect(maxLengthRef).toHaveLength(240);
    expect(isSafetyContextIdV1(maxLengthId)).toBe(true);
    expect(isSafetyContextRefV1(maxLengthRef)).toBe(true);

    for (const invalidId of ["/a", "a/", "a//b", "/", "a".repeat(193)]) {
      expect(isSafetyContextIdV1(invalidId)).toBe(false);
      expect(validateCanonicalSafetyContextArtifactV1(artifact({ ...digestInput, context_id: invalidId }))).toMatchObject({ ok: false });
      expect(() => deriveSafetyContextRefV1(artifact({ ...digestInput, context_id: invalidId }))).toThrow("safety_context_artifact_invalid");
    }
  });
  it("uses exactly the three schemas-owned digest domains and payload wrappers", () => {
    expect(SAFETY_CONTEXT_DIGEST_DOMAIN_V1).toEqual({ namespace: "oncoloop.safety_context", version: 1 });
    expect(REGIONAL_FEASIBILITY_ASSESSMENT_DIGEST_DOMAIN_V1).toEqual({ namespace: "oncoloop.regional_feasibility.assessment", version: 1 });
    expect(REGIONAL_FEASIBILITY_ASSESSMENTS_DIGEST_DOMAIN_V1).toEqual({ namespace: "oncoloop.regional_feasibility.assessments", version: 1 });

    expect(computeSafetyContextDigestV1(digestInput)).toBe(sha256DigestCanonicalJsonV1({
      digest_domain: SAFETY_CONTEXT_DIGEST_DOMAIN_V1,
      safety_context: canonicalizeSafetyContextPayloadV1(digestInput),
    }));
    expect(computeRegionalFeasibilityAssessmentDigestV1(assessment)).toBe(sha256DigestCanonicalJsonV1({
      digest_domain: REGIONAL_FEASIBILITY_ASSESSMENT_DIGEST_DOMAIN_V1,
      assessment: canonicalizeRegionalFeasibilityAssessmentV1(assessment),
    }));
    expect(computeRegionalFeasibilityAssessmentsDigestV1([assessment])).toBe(sha256DigestCanonicalJsonV1({
      digest_domain: REGIONAL_FEASIBILITY_ASSESSMENTS_DIGEST_DOMAIN_V1,
      assessments: canonicalizeRegionalFeasibilityAssessmentsV1([assessment]),
    }));
    expect(computeSafetyContextDigestV1(digestInput)).toBe("sha256:a3f5b38d3242f014383c590678c0e9f5318e5c12e3f5d504e38737dbd845a7cc");
    expect(computeRegionalFeasibilityAssessmentDigestV1(assessment)).toBe("sha256:7d2086a16d5ae294c7b4d3e59de24277c3bacda1941cec2d2cd51456beac300c");
    expect(computeRegionalFeasibilityAssessmentsDigestV1([assessment])).toBe("sha256:91d53bb892853503459590030feff2af8dce559ab0960d4c7d12fd68136bae07");
    expect(computeRegionalFeasibilityAssessmentsDigestV1([])).toBe("sha256:ead79c2042a4a4d7cfe4f7fe19d1d384261265851c1171c938becf036fca35de");
    expect(computeRegionalFeasibilityAssessmentsDigestV1([])).not.toBe(computeRegionalFeasibilityAssessmentDigestV1(assessment));
  });

  it("includes every context field and excludes only context_digest", () => {
    const baseline = computeSafetyContextDigestV1(digestInput);
    const mutations: SafetyContextDigestInputV1[] = [
      { ...digestInput, schema_version: "safety_context.v2" as never },
      { ...digestInput, context_id: `${digestInput.context_id}-changed` },
      { ...digestInput, binding: { ...digestInput.binding, source_candidate_package_id: `${digestInput.binding.source_candidate_package_id}-changed` } },
      { ...digestInput, binding: { ...digestInput.binding, source_candidate_package_digest: `sha256:${"6".repeat(64)}` } },
      { ...digestInput, binding: { ...digestInput.binding, snapshot_digest: `sha256:${"7".repeat(64)}` } },
      { ...digestInput, binding: { ...digestInput.binding, evidence_bundle_digest: `sha256:${"8".repeat(64)}` } },
      { ...digestInput, binding: { ...digestInput.binding, planner_context_digest: `sha256:${"9".repeat(64)}` } },
      { ...digestInput, binding: { ...digestInput.binding, objective_digest: `sha256:${"6".repeat(64)}` } },
      { ...digestInput, binding: { ...digestInput.binding, treatment_region: "CA" } },
      { ...digestInput, binding: { ...digestInput.binding, practice_region: "CA" } },
      { ...digestInput, regional_feasibility: { ...digestInput.regional_feasibility!, schema_version: "regional_feasibility_context.v2" as never } },
      { ...digestInput, regional_feasibility: { ...digestInput.regional_feasibility!, policy_version: "regional_feasibility_policy.v2" as never } },
      { ...digestInput, regional_feasibility: { ...digestInput.regional_feasibility!, access_scope: "site_operational" as never } },
      { ...digestInput, regional_feasibility: { ...digestInput.regional_feasibility!, site_verification_status: "performed" as never } },
      { ...digestInput, regional_feasibility: { ...digestInput.regional_feasibility!, objective_site_requirement: "site_operational_verification_required" } },
      { ...digestInput, regional_feasibility: { ...digestInput.regional_feasibility!, assessments: [{ ...assessment, candidate_id: "cand-2" }] } },
      { ...digestInput, as_of: "2026-07-02T00:00:00.000Z" },
      { ...digestInput, expires_at: "2026-08-02T00:00:00.000Z" },
    ];
    for (const mutation of mutations) expect(computeSafetyContextDigestV1(mutation)).not.toBe(baseline);
    expect(Object.keys(canonicalizeSafetyContextPayloadV1(digestInput))).toEqual([
      "schema_version",
      "context_id",
      "binding",
      "regional_feasibility",
      "as_of",
      "expires_at",
    ]);
  });

  it("mutates every included assessment and resource field under the individual digest domain", () => {
    const baseline = computeRegionalFeasibilityAssessmentDigestV1(assessment);
    const assessmentMutations: RegionalFeasibilityAssessmentV1[] = [
      { ...assessment, candidate_id: "cand-2" },
      { ...assessment, evaluation_status: "not_evaluated" },
      { ...assessment, guideline_applicability: "uncertain" },
      { ...assessment, regional_feasibility: "limited" },
      { ...assessment, evidence_conflict_status: "unresolved" },
      { ...assessment, feasibility_requirement: "regional_proxy_sufficient" },
      { ...assessment, claim_ids: [...assessment.claim_ids, "claim-3"] },
      { ...assessment, evidence_refs: [...assessment.evidence_refs, "evidence-3"] },
      { ...assessment, resource_constraints: [] },
      { ...assessment, resource_constraints: [{ ...resource, resource_type: "equipment" }] },
      { ...assessment, resource_constraints: [{ ...resource, resource_code: "alternate-code" }] },
      { ...assessment, resource_constraints: [{ ...resource, requirement: "conditional" }] },
      { ...assessment, resource_constraints: [{ ...resource, site_attestation_required: false }] },
      { ...assessment, resource_constraints: [{ ...resource, evidence_refs: [...resource.evidence_refs, "resource-evidence-3"] }] },
      { ...assessment, resource_constraints: [{ ...resource, description: "Changed audit description." }] },
    ];
    for (const mutation of assessmentMutations) expect(computeRegionalFeasibilityAssessmentDigestV1(mutation)).not.toBe(baseline);
  });

  it("validates closed artifacts and separately rejects noncanonical stored arrays", () => {
    const canonical = artifact();
    expect(validateSafetyContextArtifactV1(canonical)).toMatchObject({ ok: true });
    expect(validateCanonicalSafetyContextArtifactV1(canonical)).toMatchObject({ ok: true });

    const noncanonicalInput: SafetyContextDigestInputV1 = {
      ...digestInput,
      regional_feasibility: {
        ...digestInput.regional_feasibility!,
        assessments: [{ ...assessment, claim_ids: ["claim-2", "claim-1", "claim-1"] }],
      },
    };
    const noncanonical = { ...noncanonicalInput, context_digest: computeSafetyContextDigestV1(noncanonicalInput) };
    expect(validateSafetyContextArtifactV1(noncanonical)).toMatchObject({ ok: true });
    expect(validateCanonicalSafetyContextArtifactV1(noncanonical)).toMatchObject({ ok: false });
    expect(validateSafetyContextArtifactV1({ ...canonical, raw_context: {} })).toMatchObject({ ok: false });
    expect(validateSafetyContextArtifactV1({ ...canonical, context_digest: `sha256:${"0".repeat(64)}` })).toMatchObject({ ok: false });
  });

  it("accepts the unified artifact core without a regional section", () => {
    const { regional_feasibility: _omitted, ...core } = digestInput;
    expect(validateCanonicalSafetyContextArtifactV1(artifact(core))).toMatchObject({ ok: true });
  });

  it("rejects impossible RFC3339 UTC calendar values while preserving 1-9 fractional digits", () => {
    for (const [field, timestamp] of [
      ["as_of", "2026-02-30T00:00:00Z"],
      ["as_of", "2025-02-29T00:00:00Z"],
      ["as_of", "2026-13-01T00:00:00Z"],
      ["as_of", "2026-01-01T24:00:00Z"],
      ["expires_at", "2026-04-31T00:00:00Z"],
      ["expires_at", "2026-08-01T00:60:00Z"],
      ["expires_at", "2026-08-01T00:00:60Z"],
    ] as const) {
      expect(validateSafetyContextArtifactV1(artifact({ ...digestInput, [field]: timestamp }))).toMatchObject({ ok: false });
    }

    expect(validateSafetyContextArtifactV1(artifact({ ...digestInput, as_of: "2026-07-01T00:00:00.1Z" }))).toMatchObject({ ok: true });
    expect(validateSafetyContextArtifactV1(artifact({ ...digestInput, as_of: "2026-07-01T00:00:00.123456789Z" }))).toMatchObject({ ok: true });
    expect(validateSafetyContextArtifactV1(artifact({
      ...digestInput,
      as_of: "2026-07-01T00:00:00.123456788Z",
      expires_at: "2026-07-01T00:00:00.123456789Z",
    }))).toMatchObject({ ok: true });
    expect(validateSafetyContextArtifactV1(artifact({ ...digestInput, as_of: "2024-02-29T00:00:00Z" }))).toMatchObject({ ok: true });
  });

  it("freezes the exact dedicated resolver args/result/function algebra", async () => {
    const args = {
      safety_context_ref: "safety-context-ref-1",
      binding: {
        run_id: "run-1",
        case_id: "case-1",
        patient_id: "patient-1",
        snapshot_id: "snapshot-1",
        snapshot_digest: `sha256:${"2".repeat(64)}`,
        evidence_bundle_id: "evidence-bundle-1",
        evidence_bundle_digest: `sha256:${"3".repeat(64)}`,
        objective_id: "objective-1",
        objective_type: "systemic_therapy",
        objective_digest: `sha256:${"5".repeat(64)}`,
        treatment_region: "US",
        practice_region: "US",
        patient_state_schema_version: "patient_state.v1",
        evidence_policy_version: "evidence_policy.v1",
      },
      source_candidate_package_id: "candidate-package-1",
      source_candidate_package_digest: `sha256:${"1".repeat(64)}`,
      planner_context_digest: `sha256:${"4".repeat(64)}`,
    };
    expect(validateTrustedSafetyContextResolverArgsV1(args)).toMatchObject({ ok: true });
    expect(validateTrustedSafetyContextResolverArgsV1({ ...args, extra: true })).toMatchObject({ ok: false });
    const { planner_context_digest: _missingPlannerDigest, ...withoutPlannerDigest } = args;
    expect(validateTrustedSafetyContextResolverArgsV1(withoutPlannerDigest)).toMatchObject({ ok: false });
    expect(validateTrustedSafetyContextResolverArgsV1({ ...args, planner_context_digest: "sha256:bad" })).toMatchObject({ ok: false });
    expect(validateTrustedSafetyContextResolutionV1({ status: "resolved", artifact: artifact() })).toMatchObject({ ok: true });
    for (const reason_code of ["not_found", "store_unavailable", "transient_failure"] as const) {
      expect(validateTrustedSafetyContextResolutionV1({ status: "unavailable", reason_code })).toMatchObject({ ok: true });
    }
    for (const reason_code of ["integrity_rejected", "binding_rejected"] as const) {
      expect(validateTrustedSafetyContextResolutionV1({ status: "rejected", reason_code })).toMatchObject({ ok: true });
    }
    expect(validateTrustedSafetyContextResolutionV1({ status: "unavailable", reason_code: "secret_backend_error" })).toMatchObject({ ok: false });
    expect(validateTrustedSafetyContextResolutionV1({ status: "rejected", reason_code: "secret_backend_error" })).toMatchObject({ ok: false });
    expect(validateTrustedSafetyContextResolutionV1({ status: "resolved", artifact: {}, message: "leak" })).toMatchObject({ ok: false });
    expect(validateTrustedSafetyContextResolutionV1({ status: "unknown" })).toMatchObject({ ok: false });

    const resolver: TrustedSafetyContextResolverV1 = (input) => ({ status: "resolved", artifact: { ref: input.safety_context_ref } });
    expect(await resolver(args)).toEqual({ status: "resolved", artifact: { ref: "safety-context-ref-1" } });
    expect(canonicalizeJsonV1(args)).not.toContain("candidate_package_ref");
  });
});
