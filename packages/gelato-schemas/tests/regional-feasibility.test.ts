import { describe, expect, it } from "vitest";
import {
  REGIONAL_FEASIBILITY_ACCESS_SCOPE_V1,
  REGIONAL_FEASIBILITY_CONTEXT_SCHEMA_VERSION_V1,
  REGIONAL_FEASIBILITY_POLICY_VERSION_V1,
  REGIONAL_FEASIBILITY_SITE_VERIFICATION_STATUS_V1,
  canonicalizeRegionalFeasibilityAssessmentV1,
  canonicalizeRegionalFeasibilityAssessmentsV1,
  canonicalizeRegionalFeasibilityContextV1,
  canonicalizeRegionalGuidelineFeasibilityClaimV1,
  validateRegionalFeasibilityAssessmentV1,
  validateRegionalFeasibilityContextV1,
  validateRegionalGuidelineFeasibilityClaimAuthorityV1,
  type RegionalFeasibilityAssessmentV1,
  type RegionalFeasibilityContextV1,
  type RegionalGuidelineFeasibilityClaimV1,
  type RegionalResourceConstraintV1,
} from "../src/index.ts";

const requiredResource: RegionalResourceConstraintV1 = {
  resource_type: "diagnostic_capability",
  resource_code: "her2-testing",
  requirement: "required",
  site_attestation_required: true,
  evidence_refs: ["evidence:b", "evidence:a", "evidence:a"],
  description: "Audit-only description.",
};

function assessment(overrides: Partial<RegionalFeasibilityAssessmentV1> = {}): RegionalFeasibilityAssessmentV1 {
  return {
    candidate_id: "cand-1",
    evaluation_status: "evaluated",
    guideline_applicability: "applicable",
    regional_feasibility: "favorable",
    evidence_conflict_status: "none",
    feasibility_requirement: "regional_proxy_sufficient",
    claim_ids: ["claim-1"],
    evidence_refs: ["evidence-1"],
    resource_constraints: [],
    ...overrides,
  };
}

function context(
  assessments: RegionalFeasibilityAssessmentV1[],
  objectiveSiteRequirement: RegionalFeasibilityContextV1["objective_site_requirement"] = "regional_proxy_sufficient",
): RegionalFeasibilityContextV1 {
  return {
    schema_version: REGIONAL_FEASIBILITY_CONTEXT_SCHEMA_VERSION_V1,
    policy_version: REGIONAL_FEASIBILITY_POLICY_VERSION_V1,
    access_scope: REGIONAL_FEASIBILITY_ACCESS_SCOPE_V1,
    site_verification_status: REGIONAL_FEASIBILITY_SITE_VERIFICATION_STATUS_V1,
    objective_site_requirement: objectiveSiteRequirement,
    assessments,
  };
}

function claimFixture(): RegionalGuidelineFeasibilityClaimV1 {
  return {
    schema_version: "regional_guideline_feasibility_claim.v1",
    claim_id: "claim-1",
    intervention_code: "rxnorm:example",
    region: "US",
    applicability_status: "applicable",
    regional_accessibility_signal: "regionally_favorable",
    resource_constraints: [],
    evidence_refs: ["evidence-1"],
    source_org: "example-guideline-body",
    source_version: "2026.1",
    representation: "structured",
    evidence_role: "feasibility_constraint",
    allowed_uses: ["safety_check", "feasibility_review"],
    validity: "active",
    as_of: "2026-07-01T00:00:00.000Z",
    expires_at: "2026-08-01T00:00:00.000Z",
  };
}

function sparseArray<T>(value: T): T[] {
  const sparse = new Array<T>(2);
  sparse[1] = value;
  return sparse;
}

describe("regional feasibility shared contracts", () => {
  it("exports the exact closed context constants", () => {
    expect(REGIONAL_FEASIBILITY_CONTEXT_SCHEMA_VERSION_V1).toBe("regional_feasibility_context.v1");
    expect(REGIONAL_FEASIBILITY_POLICY_VERSION_V1).toBe("regional_feasibility_policy.v1");
    expect(REGIONAL_FEASIBILITY_ACCESS_SCOPE_V1).toBe("regional_guideline_proxy");
    expect(REGIONAL_FEASIBILITY_SITE_VERIFICATION_STATUS_V1).toBe("not_performed");
  });

  it("accepts every legal row in the complete closed state matrix", () => {
    const legal: RegionalFeasibilityAssessmentV1[] = [
      assessment({ evaluation_status: "not_applicable", guideline_applicability: "not_evaluated", regional_feasibility: "unknown", evidence_conflict_status: "none", claim_ids: [], evidence_refs: [], resource_constraints: [] }),
      assessment({ evaluation_status: "not_evaluated", guideline_applicability: "not_evaluated", regional_feasibility: "unknown", evidence_conflict_status: "none", claim_ids: [], evidence_refs: [], resource_constraints: [] }),
      assessment({ evaluation_status: "not_evaluated", guideline_applicability: "uncertain", regional_feasibility: "unknown", evidence_conflict_status: "none", claim_ids: [], evidence_refs: [], resource_constraints: [] }),
      assessment({ regional_feasibility: "favorable" }),
      assessment({ regional_feasibility: "limited" }),
      assessment({ regional_feasibility: "unknown" }),
      assessment({ regional_feasibility: "unknown", evidence_conflict_status: "unresolved" }),
      assessment({ guideline_applicability: "not_applicable", regional_feasibility: "unknown", resource_constraints: [] }),
      assessment({ guideline_applicability: "uncertain", regional_feasibility: "unknown" }),
      assessment({ guideline_applicability: "uncertain", regional_feasibility: "unknown", evidence_conflict_status: "unresolved" }),
    ];

    for (const value of legal) expect(validateRegionalFeasibilityAssessmentV1(value)).toMatchObject({ ok: true });
  });

  it("rejects illegal state combinations and unknown/raw authority fields", () => {
    const invalid = [
      assessment({ evaluation_status: "not_applicable", guideline_applicability: "applicable", regional_feasibility: "unknown", claim_ids: [], evidence_refs: [] }),
      assessment({ evaluation_status: "not_applicable", guideline_applicability: "not_evaluated", regional_feasibility: "favorable", claim_ids: [], evidence_refs: [] }),
      assessment({ evaluation_status: "not_evaluated", regional_feasibility: "unknown", claim_ids: ["claim"], evidence_refs: [] }),
      assessment({ regional_feasibility: "favorable", evidence_conflict_status: "unresolved" }),
      assessment({ guideline_applicability: "not_applicable", regional_feasibility: "unknown", claim_ids: [], evidence_refs: [] }),
      assessment({ guideline_applicability: "not_applicable", regional_feasibility: "unknown", resource_constraints: [requiredResource] }),
      assessment({ resource_constraints: [requiredResource] }),
      { ...assessment(), raw_rag_text: "must never drive a decision" },
    ];

    for (const value of invalid) expect(validateRegionalFeasibilityAssessmentV1(value)).toMatchObject({ ok: false });
  });

  it("enforces objective and required-resource site-verification implications", () => {
    const siteRequired = assessment({ feasibility_requirement: "site_verification_required" });
    expect(validateRegionalFeasibilityContextV1(context([siteRequired], "site_operational_verification_required"))).toMatchObject({ ok: true });
    expect(validateRegionalFeasibilityContextV1(context([assessment()], "site_operational_verification_required"))).toMatchObject({ ok: false });

    const resourceRequired = assessment({
      feasibility_requirement: "site_verification_required",
      resource_constraints: [requiredResource],
    });
    expect(validateRegionalFeasibilityContextV1(context([resourceRequired]))).toMatchObject({ ok: true });
    expect(validateRegionalFeasibilityContextV1(context([siteRequired]))).toMatchObject({ ok: false });

    const conditional = assessment({
      feasibility_requirement: "site_verification_required",
      resource_constraints: [{ ...requiredResource, requirement: "conditional" }],
    });
    expect(validateRegionalFeasibilityContextV1(context([conditional]))).toMatchObject({ ok: false });
  });

  it("canonicalizes field-specific arrays, deduplicates only scalar refs, and rejects duplicate identities", () => {
    const canonical = canonicalizeRegionalFeasibilityAssessmentV1(assessment({
      candidate_id: "cand-b",
      feasibility_requirement: "site_verification_required",
      claim_ids: ["claim-b", "claim-a", "claim-a"],
      evidence_refs: ["evidence-b", "evidence-a", "evidence-a"],
      resource_constraints: [
        requiredResource,
        { ...requiredResource, resource_type: "equipment", resource_code: "scanner", evidence_refs: ["z", "a", "a"] },
      ],
    }));

    expect(canonical.claim_ids).toEqual(["claim-a", "claim-b"]);
    expect(canonical.evidence_refs).toEqual(["evidence-a", "evidence-b"]);
    expect(canonical.resource_constraints.map((item) => item.resource_code)).toEqual(["her2-testing", "scanner"]);
    expect(canonical.resource_constraints[0]?.evidence_refs).toEqual(["evidence:a", "evidence:b"]);
    expect(canonicalizeRegionalFeasibilityAssessmentsV1([
      assessment({ candidate_id: "cand-z" }),
      assessment({ candidate_id: "cand-a" }),
    ]).map((item) => item.candidate_id)).toEqual(["cand-a", "cand-z"]);

    expect(() => canonicalizeRegionalFeasibilityAssessmentV1(assessment({
      feasibility_requirement: "site_verification_required",
      resource_constraints: [requiredResource, { ...requiredResource, description: "conflict" }],
    }))).toThrow(/duplicate_resource_identity/);
    expect(() => canonicalizeRegionalFeasibilityAssessmentsV1([
      assessment({ candidate_id: "duplicate" }),
      assessment({ candidate_id: "duplicate", regional_feasibility: "limited" }),
    ])).toThrow(/duplicate_assessment_identity/);
  });

  it("allows only active, fresh, structured governed regional claims to drive assessments", () => {
    const claim = claimFixture();
    const authority = { trusted_now: "2026-07-14T00:00:00.000Z", treatment_region: "US", practice_region: "US" };
    expect(validateRegionalGuidelineFeasibilityClaimAuthorityV1(claim, authority)).toMatchObject({ ok: true });

    for (const forbidden of [
      { ...claim, representation: "document_rag" },
      { ...claim, evidence_role: "reference_only" },
      { ...claim, expires_at: "2026-07-01T00:00:00.000Z" },
      { ...claim, blocked: true },
      { ...claim, validity: "withdrawn" },
      { ...claim, retraction_status: "retracted" },
      { ...claim, allowed_uses: ["audit"] },
      { ...claim, region: "CA" },
    ]) {
      expect(validateRegionalGuidelineFeasibilityClaimAuthorityV1(forbidden, authority)).toMatchObject({ ok: false });
    }
  });

  it("rejects impossible claim and trusted-clock calendar timestamps", () => {
    const claim = claimFixture();
    const authority = { trusted_now: "2026-07-14T00:00:00.000Z", treatment_region: "US", practice_region: "US" };
    for (const mutation of [
      { ...claim, as_of: "2026-02-30T00:00:00Z" },
      { ...claim, expires_at: "2026-04-31T00:00:00Z" },
      { ...claim, as_of: "2026-07-01T24:00:00Z" },
    ]) expect(validateRegionalGuidelineFeasibilityClaimAuthorityV1(mutation, authority)).toMatchObject({ ok: false });
    expect(validateRegionalGuidelineFeasibilityClaimAuthorityV1(claim, { ...authority, trusted_now: "2026-02-30T00:00:00Z" })).toMatchObject({ ok: false });
  });

  it("rejects sparse arrays at every Gate 1 regional contract boundary", () => {
    const claim = claimFixture();
    const authority = { trusted_now: "2026-07-14T00:00:00.000Z", treatment_region: "US", practice_region: "US" };
    const sparseCases: unknown[] = [
      assessment({ claim_ids: sparseArray("claim-1") }),
      assessment({ evidence_refs: sparseArray("evidence-1") }),
      assessment({ resource_constraints: sparseArray(requiredResource), feasibility_requirement: "site_verification_required" }),
      assessment({ resource_constraints: [{ ...requiredResource, evidence_refs: sparseArray("evidence-1") }], feasibility_requirement: "site_verification_required" }),
    ];
    for (const value of sparseCases) expect(validateRegionalFeasibilityAssessmentV1(value)).toMatchObject({ ok: false });

    expect(validateRegionalFeasibilityContextV1(context(sparseArray(assessment())))).toMatchObject({ ok: false });
    expect(validateRegionalGuidelineFeasibilityClaimAuthorityV1({ ...claim, evidence_refs: sparseArray("evidence-1") }, authority)).toMatchObject({ ok: false });
    expect(validateRegionalGuidelineFeasibilityClaimAuthorityV1({ ...claim, allowed_uses: sparseArray("safety_check") }, authority)).toMatchObject({ ok: false });
    expect(validateRegionalGuidelineFeasibilityClaimAuthorityV1({ ...claim, resource_constraints: sparseArray(requiredResource) }, authority)).toMatchObject({ ok: false });
  });

  it("makes every regional canonicalizer throw instead of normalizing sparse arrays", () => {
    expect(() => canonicalizeRegionalFeasibilityAssessmentV1(assessment({ claim_ids: sparseArray("claim-1") }))).toThrow(/sparse_array/);
    expect(() => canonicalizeRegionalFeasibilityAssessmentV1(assessment({ evidence_refs: sparseArray("evidence-1") }))).toThrow(/sparse_array/);
    expect(() => canonicalizeRegionalFeasibilityAssessmentV1(assessment({ resource_constraints: sparseArray(requiredResource) }))).toThrow(/sparse_array/);
    expect(() => canonicalizeRegionalFeasibilityAssessmentV1(assessment({ resource_constraints: [{ ...requiredResource, evidence_refs: sparseArray("evidence-1") }] }))).toThrow(/sparse_array/);
    expect(() => canonicalizeRegionalFeasibilityAssessmentsV1(sparseArray(assessment()))).toThrow(/sparse_array/);
    expect(() => canonicalizeRegionalFeasibilityContextV1(context(sparseArray(assessment())))).toThrow(/sparse_array/);
    expect(() => canonicalizeRegionalGuidelineFeasibilityClaimV1({ ...claimFixture(), evidence_refs: sparseArray("evidence-1") })).toThrow(/sparse_array/);
    expect(() => canonicalizeRegionalGuidelineFeasibilityClaimV1({ ...claimFixture(), allowed_uses: sparseArray("safety_check") })).toThrow(/sparse_array/);
    expect(() => canonicalizeRegionalGuidelineFeasibilityClaimV1({ ...claimFixture(), resource_constraints: sparseArray(requiredResource) })).toThrow(/sparse_array/);
  });
});
