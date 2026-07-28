import { describe, expect, it } from "vitest";
import { stampCandidatePackageIdentityV1, type PlannerRunBindingV1, type RegionalGuidelineFeasibilityClaimV1 } from "@gelato/schemas";
import {
  createClinicalSafetyReviewTools,
  createInMemorySafetyFeedbackStore,
  createInMemorySafetyReviewStore,
  evaluateRegionalFeasibilityPolicyV1,
} from "@gelato/pi-clinical-safety-review";
import {
  buildSafetyContextArtifactV1,
  buildRegionalFeasibilityContextFromClaimsV1,
  createInMemorySafetyContextArtifactStoreV1,
  createPostgresSafetyContextArtifactStoreV1,
  createSafetyContextHostFacadeV1,
  PersistenceError,
} from "../../src/index.js";

const binding: PlannerRunBindingV1 = {
  run_id: "run-1", case_id: "case-1", patient_id: "patient-1", snapshot_id: "snapshot-1",
  snapshot_digest: `sha256:${"1".repeat(64)}`, evidence_bundle_id: "evidence-1", evidence_bundle_digest: `sha256:${"2".repeat(64)}`,
  objective_id: "objective-1", objective_type: "systemic_therapy", objective_digest: `sha256:${"3".repeat(64)}`,
  treatment_region: "US", practice_region: "US", patient_state_schema_version: "patient_state.v1", evidence_policy_version: "evidence_policy.v1",
};

describe("host-owned immutable safety context facade", () => {
  const claim = (overrides: Partial<RegionalGuidelineFeasibilityClaimV1> = {}): RegionalGuidelineFeasibilityClaimV1 => ({
    schema_version: "regional_guideline_feasibility_claim.v1",
    claim_id: "claim-valid",
    intervention_code: "rxnorm:target",
    region: "US",
    applicability_status: "applicable",
    regional_accessibility_signal: "regionally_favorable",
    resource_constraints: [],
    evidence_refs: ["evidence:valid"],
    source_org: "governed-guideline",
    source_version: "v1",
    representation: "structured",
    evidence_role: "feasibility_constraint",
    allowed_uses: ["feasibility_review"],
    validity: "active",
    as_of: "2026-07-14T11:00:00.000Z",
    expires_at: "2026-07-14T13:00:00.000Z",
    ...overrides,
  });
  const authority = { trusted_now: "2026-07-14T12:00:00.000Z", treatment_region: "US", practice_region: "US" } as const;

  it("builds regional assessments only from fresh actionable governed claims", () => {
    const context = buildRegionalFeasibilityContextFromClaimsV1({
      candidates: [
        { candidate_id: "candidate-target", intervention_code: "rxnorm:target" },
        { candidate_id: "candidate-no-authority", intervention_code: "rxnorm:none" },
      ],
      claims: [
        claim(),
        claim({ claim_id: "claim-stale", expires_at: "2026-07-14T11:30:00.000Z" }),
        claim({ claim_id: "claim-wrong-region", region: "CA" }),
        { ...claim({ claim_id: "claim-blocked" }), blocked: true },
        { ...claim({ claim_id: "claim-rag" }), representation: "document_rag" },
        claim({
          claim_id: "claim-grade-reimbursement-only",
          regional_accessibility_signal: "not_stated",
          recommendation_grade: "A",
          guideline_reported_reimbursement_signal: "reported_included",
        }),
        claim({ claim_id: "claim-audit-only", allowed_uses: ["audit"] }),
      ],
      authority,
    });

    expect(context.assessments).toEqual([
      {
        candidate_id: "candidate-no-authority",
        evaluation_status: "not_evaluated",
        guideline_applicability: "not_evaluated",
        regional_feasibility: "unknown",
        evidence_conflict_status: "none",
        feasibility_requirement: "regional_proxy_sufficient",
        claim_ids: [], evidence_refs: [], resource_constraints: [],
      },
      {
        candidate_id: "candidate-target",
        evaluation_status: "evaluated",
        guideline_applicability: "applicable",
        regional_feasibility: "favorable",
        evidence_conflict_status: "none",
        feasibility_requirement: "regional_proxy_sufficient",
        claim_ids: ["claim-valid"], evidence_refs: ["evidence:valid"], resource_constraints: [],
      },
    ]);
  });

  it("retains governed uncertainty without misclassifying uncertainty as contradictory authority", () => {
    const uncertain = claim({
      claim_id: "claim-uncertain",
      applicability_status: "uncertain",
      regional_accessibility_signal: "unknown",
      evidence_refs: ["evidence:uncertain"],
    });
    const single = buildRegionalFeasibilityContextFromClaimsV1({
      candidates: [{ candidate_id: "candidate-target", intervention_code: "rxnorm:target" }],
      claims: [uncertain], authority,
    });
    expect(single.assessments[0]).toMatchObject({
      evaluation_status: "evaluated",
      guideline_applicability: "uncertain",
      regional_feasibility: "unknown",
      evidence_conflict_status: "none",
      claim_ids: ["claim-uncertain"],
    });
    expect(evaluateRegionalFeasibilityPolicyV1({
      assessment: single.assessments[0]!, objective_site_requirement: "regional_proxy_sufficient", mode: "decisioning_v1",
    }).effect).toBe("require_review");

    const mixed = buildRegionalFeasibilityContextFromClaimsV1({
      candidates: [{ candidate_id: "candidate-target", intervention_code: "rxnorm:target" }],
      claims: [claim(), uncertain], authority,
    });
    expect(mixed.assessments[0]).toMatchObject({
      guideline_applicability: "uncertain",
      regional_feasibility: "unknown",
      evidence_conflict_status: "none",
      claim_ids: ["claim-uncertain", "claim-valid"],
    });
    expect(evaluateRegionalFeasibilityPolicyV1({
      assessment: mixed.assessments[0]!, objective_site_requirement: "regional_proxy_sufficient", mode: "decisioning_v1",
    }).effect).toBe("require_review");

    const favorablePlusUnknown = buildRegionalFeasibilityContextFromClaimsV1({
      candidates: [{ candidate_id: "candidate-target", intervention_code: "rxnorm:target" }],
      claims: [claim(), claim({
        claim_id: "claim-unknown",
        regional_accessibility_signal: "unknown",
        evidence_refs: ["evidence:unknown"],
      })],
      authority,
    });
    expect(favorablePlusUnknown.assessments[0]).toMatchObject({
      regional_feasibility: "unknown",
      evidence_conflict_status: "none",
      claim_ids: ["claim-unknown", "claim-valid"],
    });
    expect(evaluateRegionalFeasibilityPolicyV1({
      assessment: favorablePlusUnknown.assessments[0]!, objective_site_requirement: "regional_proxy_sufficient", mode: "decisioning_v1",
    }).effect).toBe("require_review");

    const notApplicablePlusUncertain = buildRegionalFeasibilityContextFromClaimsV1({
      candidates: [{ candidate_id: "candidate-target", intervention_code: "rxnorm:target" }],
      claims: [
        claim({ claim_id: "claim-not-applicable", applicability_status: "not_applicable", regional_accessibility_signal: "unknown" }),
        uncertain,
      ],
      authority,
    });
    expect(notApplicablePlusUncertain.assessments[0]).toMatchObject({
      guideline_applicability: "not_applicable",
      regional_feasibility: "unknown",
      evidence_conflict_status: "none",
    });
  });

  it("retains not-applicable authority but excludes its resource constraints", () => {
    const context = buildRegionalFeasibilityContextFromClaimsV1({
      candidates: [{ candidate_id: "candidate-target", intervention_code: "rxnorm:target" }],
      claims: [claim({
        applicability_status: "not_applicable",
        regional_accessibility_signal: "unknown",
        resource_constraints: [{
          resource_type: "equipment", resource_code: "irrelevant", requirement: "required",
          site_attestation_required: true, evidence_refs: ["evidence:irrelevant"],
        }],
      })],
      authority,
    });
    expect(context.assessments[0]).toMatchObject({
      guideline_applicability: "not_applicable",
      regional_feasibility: "unknown",
      evidence_conflict_status: "none",
      resource_constraints: [],
      claim_ids: ["claim-valid"],
      evidence_refs: ["evidence:valid"],
    });
    expect(evaluateRegionalFeasibilityPolicyV1({
      assessment: context.assessments[0]!, objective_site_requirement: "regional_proxy_sufficient", mode: "decisioning_v1",
    })).toMatchObject({ effect: "require_review", severity: "high", reason_codes: ["regional_guideline_not_applicable"] });
  });

  it("merges same-identity resources deterministically and marks material disagreements unresolved", () => {
    const resource = {
      resource_type: "equipment" as const,
      resource_code: "scanner",
      requirement: "conditional" as const,
      site_attestation_required: false,
      evidence_refs: ["evidence:resource-a"],
      description: "audit description z",
    };
    const first = claim({ claim_id: "claim-a", resource_constraints: [resource] });
    const equivalent = claim({
      claim_id: "claim-b",
      resource_constraints: [{ ...resource, evidence_refs: ["evidence:resource-b"], description: "audit description a" }],
    });
    const build = (claims: readonly unknown[]) => buildRegionalFeasibilityContextFromClaimsV1({
      candidates: [{ candidate_id: "candidate-target", intervention_code: "rxnorm:target" }], claims, authority,
    });
    const ordered = build([first, equivalent]);
    const reordered = build([equivalent, first]);
    expect(ordered).toEqual(reordered);
    const artifactInput = {
      context_id: "resource-order-context",
      binding: {
        source_candidate_package_id: "candidate-resource-order", source_candidate_package_digest: `sha256:${"4".repeat(64)}`,
        snapshot_digest: binding.snapshot_digest, evidence_bundle_digest: binding.evidence_bundle_digest,
        planner_context_digest: `sha256:${"5".repeat(64)}`, objective_digest: binding.objective_digest,
        treatment_region: binding.treatment_region, practice_region: binding.practice_region,
      },
      as_of: "2026-07-14T11:59:00.000Z", expires_at: "2026-07-14T12:01:00.000Z",
    } as const;
    expect(buildSafetyContextArtifactV1({ ...artifactInput, regional_feasibility: ordered }).context_digest)
      .toBe(buildSafetyContextArtifactV1({ ...artifactInput, regional_feasibility: reordered }).context_digest);
    expect(ordered.assessments[0]?.resource_constraints[0]).toEqual({
      resource_type: "equipment", resource_code: "scanner", requirement: "conditional",
      site_attestation_required: false,
      evidence_refs: ["evidence:resource-a", "evidence:resource-b"],
    });

    const resourceBackedNotStated = claim({
      claim_id: "claim-resource-only",
      regional_accessibility_signal: "not_stated",
      resource_constraints: [{
        resource_type: "equipment", resource_code: "infusion-chair", requirement: "required",
        site_attestation_required: true, evidence_refs: ["evidence:infusion-chair"],
      }],
    });
    const favorableWithResource = build([claim(), resourceBackedNotStated]);
    expect(favorableWithResource.assessments[0]).toMatchObject({
      guideline_applicability: "applicable",
      regional_feasibility: "favorable",
      evidence_conflict_status: "none",
      feasibility_requirement: "site_verification_required",
    });
    expect(evaluateRegionalFeasibilityPolicyV1({
      assessment: favorableWithResource.assessments[0]!, objective_site_requirement: "regional_proxy_sufficient", mode: "decisioning_v1",
    })).toMatchObject({
      effect: "require_review", severity: "medium", reason_codes: ["required_resource_unverified"],
    });

    const materialConflict = claim({
      claim_id: "claim-required",
      resource_constraints: [{ ...resource, requirement: "required", site_attestation_required: true, evidence_refs: ["evidence:required"] }],
    });
    const conflicted = build([first, materialConflict]);
    expect(conflicted.assessments[0]).toMatchObject({
      evidence_conflict_status: "unresolved",
      feasibility_requirement: "site_verification_required",
    });
    expect(evaluateRegionalFeasibilityPolicyV1({
      assessment: conflicted.assessments[0]!, objective_site_requirement: "regional_proxy_sufficient", mode: "decisioning_v1",
    }).effect).toBe("require_review");
  });
  it("builds canonical artifacts, replays identical puts, and rejects ref collisions", async () => {
    const store = createInMemorySafetyContextArtifactStoreV1();
    const facade = createSafetyContextHostFacadeV1({ store, clock: { now: () => "2026-07-14T12:00:00.000Z" } });
    const artifact = buildSafetyContextArtifactV1({
      context_id: "context-1",
      binding: {
        source_candidate_package_id: "candidate-1", source_candidate_package_digest: `sha256:${"4".repeat(64)}`,
        snapshot_digest: binding.snapshot_digest, evidence_bundle_digest: binding.evidence_bundle_digest,
        planner_context_digest: `sha256:${"5".repeat(64)}`, objective_digest: binding.objective_digest,
        treatment_region: binding.treatment_region, practice_region: binding.practice_region,
      },
      as_of: "2026-07-14T11:59:00.000Z", expires_at: "2026-07-14T12:01:00.000Z",
    });
    const first = await facade.storeArtifact(artifact);
    await expect(facade.storeArtifact(structuredClone(artifact))).resolves.toEqual({ ...first, status: "replayed" });
    const changed = buildSafetyContextArtifactV1({ ...artifact, context_id: "context-changed" });
    await expect(store.put(changed, first.safety_context_ref)).rejects.toThrow("safety_context_ref_collision");
  });

  it("round-trips hierarchical context ids through in-memory and postgres facades", async () => {
    const artifact = buildSafetyContextArtifactV1({
      context_id: "tenant/a",
      binding: {
        source_candidate_package_id: "candidate-hierarchical", source_candidate_package_digest: `sha256:${"4".repeat(64)}`,
        snapshot_digest: binding.snapshot_digest, evidence_bundle_digest: binding.evidence_bundle_digest,
        planner_context_digest: `sha256:${"5".repeat(64)}`, objective_digest: binding.objective_digest,
        treatment_region: binding.treatment_region, practice_region: binding.practice_region,
      },
      as_of: "2026-07-14T11:59:00.000Z", expires_at: "2026-07-14T12:01:00.000Z",
    });
    const memory = createInMemorySafetyContextArtifactStoreV1();
    const memoryPut = await memory.put(artifact);
    expect(memoryPut.safety_context_ref).toMatch(/^safety_context\/tenant\/a\/[0-9a-f]{32}$/);
    await expect(memory.resolve(memoryPut.safety_context_ref)).resolves.toEqual(artifact);
    await expect(memory.resolve("safety_context/tenant/../a/deadbeefdeadbeefdeadbeefdeadbeef")).resolves.toBeUndefined();

    const records = new Map<string, unknown>();
    const postgres = createPostgresSafetyContextArtifactStoreV1({
      async putExact(spec: { artifactRef: string; value: unknown }) { records.set(spec.artifactRef, spec.value); return "created" as const; },
      async resolveExact(input: { artifactRef: string }) { return records.get(input.artifactRef); },
    } as never);
    const pgPut = await postgres.put(artifact);
    expect(pgPut.safety_context_ref).toBe(memoryPut.safety_context_ref);
    await expect(postgres.resolve(pgPut.safety_context_ref)).resolves.toEqual(artifact);
  });

  it("resolves with one captured clock and proves binding, digest, and TTL", async () => {
    let clockReads = 0;
    const facade = createSafetyContextHostFacadeV1({
      store: createInMemorySafetyContextArtifactStoreV1(),
      clock: { now: () => { clockReads += 1; return "2026-07-14T12:00:00.000Z"; } },
    });
    const artifact = buildSafetyContextArtifactV1({
      context_id: "context-2",
      binding: {
        source_candidate_package_id: "candidate-2", source_candidate_package_digest: `sha256:${"4".repeat(64)}`,
        snapshot_digest: binding.snapshot_digest, evidence_bundle_digest: binding.evidence_bundle_digest,
        planner_context_digest: `sha256:${"5".repeat(64)}`, objective_digest: binding.objective_digest,
        treatment_region: binding.treatment_region, practice_region: binding.practice_region,
      },
      as_of: "2026-07-14T11:59:00.000Z", expires_at: "2026-07-14T12:01:00.000Z",
    });
    const stored = await facade.storeArtifact(artifact);
    await expect(facade.resolver({ safety_context_ref: stored.safety_context_ref, binding, source_candidate_package_id: "candidate-2", source_candidate_package_digest: `sha256:${"4".repeat(64)}`, planner_context_digest: `sha256:${"5".repeat(64)}` }))
      .resolves.toEqual({ status: "resolved", artifact });
    expect(clockReads).toBe(0);
    await expect(facade.resolveStrict({ safety_context_ref: stored.safety_context_ref, binding, source_candidate_package_id: "candidate-2", source_candidate_package_digest: `sha256:${"4".repeat(64)}`, planner_context_digest: `sha256:${"5".repeat(64)}` }))
      .resolves.toEqual({ status: "resolved", artifact });
    expect(clockReads).toBe(1);
    const mismatched = { safety_context_ref: stored.safety_context_ref, binding: { ...binding, practice_region: "CA" }, source_candidate_package_id: "candidate-2", source_candidate_package_digest: `sha256:${"4".repeat(64)}`, planner_context_digest: `sha256:${"5".repeat(64)}` };
    await expect(facade.resolveStrict(mismatched)).resolves.toMatchObject({ status: "rejected", reason_code: "binding_rejected" });
    expect(clockReads).toBe(1);
    await expect(facade.resolver(mismatched)).resolves.toEqual({ status: "rejected", reason_code: "binding_rejected" });
    expect(clockReads).toBe(1);
    await expect(facade.resolver({
      ...mismatched,
      binding,
      planner_context_digest: `sha256:${"9".repeat(64)}`,
    })).resolves.toEqual({ status: "rejected", reason_code: "binding_rejected" });
  });

  it("lets the target consumer own the single advancing clock read and reuse it for review completion", async () => {
    const candidatePackage = stampCandidatePackageIdentityV1({
      schema_version: "planner_candidate_package.v1",
      planner_context_id: "planner-context-clock",
      planner_context_digest: `sha256:${"4".repeat(64)}`,
      binding,
      snapshot_digest: binding.snapshot_digest,
      evidence_bundle_digest: binding.evidence_bundle_digest,
      objective_id: binding.objective_id,
      objective_digest: binding.objective_digest,
      treatment_region: binding.treatment_region,
      practice_region: binding.practice_region,
      generated_at: "2026-07-14T11:00:00.000Z",
      revision_number: 0,
      candidates: [],
      readiness_buckets: { ready_for_safety_review: [], blocked_by_missing_information: [], reference_only: [], abstain: [] },
      policy_summary: { phase: "clock-regression" },
    });
    let clockReads = 0;
    const clock = {
      now() {
        clockReads += 1;
        return clockReads === 1 ? "2026-07-14T12:00:00.000Z" : "2026-07-14T12:02:00.000Z";
      },
    };
    const facade = createSafetyContextHostFacadeV1({ store: createInMemorySafetyContextArtifactStoreV1(), clock });
    const artifact = facade.build({
      context_id: "context-advancing-clock",
      binding: {
        source_candidate_package_id: candidatePackage.candidate_package_id,
        source_candidate_package_digest: candidatePackage.package_digest,
        snapshot_digest: candidatePackage.snapshot_digest,
        evidence_bundle_digest: candidatePackage.evidence_bundle_digest,
        planner_context_digest: candidatePackage.planner_context_digest,
        objective_digest: candidatePackage.objective_digest,
        treatment_region: candidatePackage.treatment_region,
        practice_region: candidatePackage.practice_region,
      },
      as_of: "2026-07-14T11:59:00.000Z",
      expires_at: "2026-07-14T12:01:00.000Z",
    });
    const stored = await facade.storeArtifact(artifact);
    const reviewStore = createInMemorySafetyReviewStore();
    const [siteCheck] = createClinicalSafetyReviewTools({
      regionalFeasibilityMode: "disabled",
      trustedRuntimeClock: () => clock.now(),
      trustedCandidatePackageResolver: () => candidatePackage,
      trustedSafetyReviewInputResolver: () => ({
        locked_snapshot: {
          locked: true,
          patient_id: binding.patient_id,
          snapshot_id: binding.snapshot_id,
          snapshot_digest: binding.snapshot_digest,
          state_version: "state-clock",
          validation_id: "validation-clock",
          allergies: [], active_medications: [], biomarkers: [], planned_doses: [],
        },
      }),
      trustedSafetyContextResolver: facade.resolver,
      trustedSafetyFeedbackStore: createInMemorySafetyFeedbackStore(),
      trustedSafetyReviewStore: reviewStore,
    });
    const result = await siteCheck.execute("clock-regression", {
      binding,
      candidate_package_ref: `candidate_package/${candidatePackage.candidate_package_id}`,
      locked_snapshot_ref: "locked_snapshot/snapshot-1",
      evidence_bundle_ref: "evidence_bundle/evidence-1",
      safety_context_ref: stored.safety_context_ref,
      request_strict_safety_context: true,
    });
    const review = reviewStore.resolve({ safety_review_ref: result.details.safety_review_ref!, binding });

    expect(result.details.status).toBe("passed");
    expect(clockReads).toBe(1);
    expect(review?.generated_at).toBe("2026-07-14T12:00:00.000Z");
    expect(review?.source_safety_attestation.review_completed_at).toBe(review?.generated_at);
  });

  it("canonicalizes governed regional arrays before digest/store and rejects duplicate assessment identity", () => {
    const assessment = (candidate_id: string) => ({
      candidate_id,
      evaluation_status: "evaluated" as const,
      guideline_applicability: "applicable" as const,
      regional_feasibility: "favorable" as const,
      evidence_conflict_status: "none" as const,
      feasibility_requirement: "regional_proxy_sufficient" as const,
      claim_ids: ["claim-2", "claim-1", "claim-2"],
      evidence_refs: ["evidence-2", "evidence-1", "evidence-2"],
      resource_constraints: [],
    });
    const common = {
      context_id: "context-canonical",
      binding: {
        source_candidate_package_id: "candidate-canonical", source_candidate_package_digest: `sha256:${"4".repeat(64)}`,
        snapshot_digest: binding.snapshot_digest, evidence_bundle_digest: binding.evidence_bundle_digest,
        planner_context_digest: `sha256:${"5".repeat(64)}`, objective_digest: binding.objective_digest,
        treatment_region: binding.treatment_region, practice_region: binding.practice_region,
      },
      as_of: "2026-07-14T11:59:00.000Z", expires_at: "2026-07-14T12:01:00.000Z",
    } as const;
    const artifact = buildSafetyContextArtifactV1({
      ...common,
      regional_feasibility: {
        schema_version: "regional_feasibility_context.v1", policy_version: "regional_feasibility_policy.v1",
        access_scope: "regional_guideline_proxy", site_verification_status: "not_performed",
        objective_site_requirement: "regional_proxy_sufficient", assessments: [assessment("candidate-b"), assessment("candidate-a")],
      },
    });
    expect(artifact.regional_feasibility?.assessments.map((value) => value.candidate_id)).toEqual(["candidate-a", "candidate-b"]);
    expect(artifact.regional_feasibility?.assessments[0]?.claim_ids).toEqual(["claim-1", "claim-2"]);
    expect(() => buildSafetyContextArtifactV1({
      ...common,
      regional_feasibility: {
        schema_version: "regional_feasibility_context.v1", policy_version: "regional_feasibility_policy.v1",
        access_scope: "regional_guideline_proxy", site_verification_status: "not_performed",
        objective_site_requirement: "regional_proxy_sufficient", assessments: [assessment("candidate-a"), assessment("candidate-a")],
      },
    })).toThrow("duplicate_assessment_identity");
  });

  it("classifies TTL/integrity rejection separately from not-found and store unavailability", async () => {
    const artifact = buildSafetyContextArtifactV1({
      context_id: "context-classification",
      binding: {
        source_candidate_package_id: "candidate-classification", source_candidate_package_digest: `sha256:${"4".repeat(64)}`,
        snapshot_digest: binding.snapshot_digest, evidence_bundle_digest: binding.evidence_bundle_digest,
        planner_context_digest: `sha256:${"5".repeat(64)}`, objective_digest: binding.objective_digest,
        treatment_region: binding.treatment_region, practice_region: binding.practice_region,
      },
      as_of: "2026-07-14T11:00:00.000Z", expires_at: "2026-07-14T11:30:00.000Z",
    });
    const args = { safety_context_ref: "safety_context/context-classification/deadbeefdeadbeefdeadbeefdeadbeef", binding, source_candidate_package_id: "candidate-classification", source_candidate_package_digest: `sha256:${"4".repeat(64)}`, planner_context_digest: `sha256:${"5".repeat(64)}` };
    const expired = createSafetyContextHostFacadeV1({
      store: { async put() { throw new Error("unused"); }, async resolve() { return artifact; } },
      clock: { now: () => "2026-07-14T12:00:00.000Z" },
    });
    await expect(expired.resolveStrict(args)).resolves.toMatchObject({ status: "rejected", reason_code: "integrity_rejected" });
    const correctArgs = { ...args, safety_context_ref: `safety_context/${artifact.context_id}/${artifact.context_digest.slice(7, 39)}` };
    await expect(expired.resolveStrict(correctArgs)).resolves.toMatchObject({ status: "rejected", reason_code: "ttl_rejected" });
    const missing = createSafetyContextHostFacadeV1({
      store: { async put() { throw new Error("unused"); }, async resolve() { return undefined; } }, clock: { now: () => "2026-07-14T12:00:00.000Z" },
    });
    await expect(missing.resolveStrict(correctArgs)).resolves.toEqual({ status: "unavailable", reason_code: "not_found" });
    const unavailable = createSafetyContextHostFacadeV1({
      store: { async put() { throw new Error("unused"); }, async resolve() { throw new Error("database socket secret"); } }, clock: { now: () => "2026-07-14T12:00:00.000Z" },
    });
    await expect(unavailable.resolveStrict(correctArgs)).resolves.toEqual({ status: "unavailable", reason_code: "store_unavailable" });
    const corrupt = createSafetyContextHostFacadeV1({
      store: { async put() { throw new Error("unused"); }, async resolve() { throw new Error("safety_context_store_integrity_error"); } }, clock: { now: () => "2026-07-14T12:00:00.000Z" },
    });
    await expect(corrupt.resolveStrict(correctArgs)).resolves.toEqual({ status: "rejected", reason_code: "integrity_rejected" });
    const postgresIntegrityFailure = createSafetyContextHostFacadeV1({
      store: { async put() { throw new Error("unused"); }, async resolve() { throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR"); } },
      clock: { now: () => "2026-07-14T12:00:00.000Z" },
    });
    await expect(postgresIntegrityFailure.resolver(correctArgs)).resolves.toEqual({ status: "rejected", reason_code: "integrity_rejected" });
  });
});
