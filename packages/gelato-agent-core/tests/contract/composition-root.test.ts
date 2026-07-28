import {
  canonicalizeJsonV1,
  createEvidenceBundleArtifactV1,
  stampCandidatePackageIdentityV1,
  type CandidatePackageV1,
  type PlannerRunBindingV1,
} from "@gelato/schemas";
import {
  createClinicalSafetyReviewTools,
  createInMemorySafetyFeedbackStore,
  createInMemorySafetyReviewStore,
  type ClinicalSafetyReviewToolResult,
} from "@gelato/pi-clinical-safety-review";
import { buildSnapshotDraft, InMemorySnapshotStore, lockSnapshotDraft, validateSnapshotDraft } from "@gelato/pi-patient-state";
import { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createOncoLoopRuntime,
  buildRegionalFeasibilityContextFromClaimsV1,
  deriveSafetyContextRefV1,
  patientStateLockedArtifactRef,
  PostgresExactArtifactFacade,
  sha256Hex,
  type OncoLoopRuntime,
} from "../../src/index.js";

const resolverCapture = vi.hoisted(() => ({
  resolver: undefined as undefined | ((input: {
    candidate_package_ref: string;
    binding: PlannerRunBindingV1;
  }) => Promise<CandidatePackageV1>),
  forwardedSafetyOptions: undefined as Record<string, unknown> | undefined,
  forwardedPlannerOptions: undefined as Record<string, unknown> | undefined,
  forwardedKnowledgeOptions: undefined as Record<string, unknown> | undefined,
  rawSiteCheck: undefined as unknown,
}));

vi.mock("@gelato/pi-knowledge-warehouse", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@gelato/pi-knowledge-warehouse")>();
  return {
    ...actual,
    createKnowledgeWarehouseTools(options: Parameters<typeof actual.createKnowledgeWarehouseTools>[0]) {
      resolverCapture.forwardedKnowledgeOptions = options as Record<string, unknown> | undefined;
      return actual.createKnowledgeWarehouseTools(options);
    },
  };
});

vi.mock("@gelato/pi-intervention-planner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@gelato/pi-intervention-planner")>();
  return {
    ...actual,
    createInterventionPlannerTools(options: Parameters<typeof actual.createInterventionPlannerTools>[0]) {
      resolverCapture.forwardedPlannerOptions = options as Record<string, unknown>;
      return actual.createInterventionPlannerTools(options);
    },
  };
});

vi.mock("@gelato/pi-clinical-safety-review", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@gelato/pi-clinical-safety-review")>();
  return {
    ...actual,
    createClinicalSafetyReviewTools(options: Parameters<typeof actual.createClinicalSafetyReviewTools>[0]) {
      resolverCapture.resolver = options?.trustedCandidatePackageResolver as typeof resolverCapture.resolver;
      const trustedOptions = options as Parameters<typeof actual.createClinicalSafetyReviewTools>[0] & Record<string, unknown>;
      resolverCapture.forwardedSafetyOptions = trustedOptions;
      const tools = actual.createClinicalSafetyReviewTools(options);
      resolverCapture.rawSiteCheck = tools.find((tool) => tool.name === "pi_clinical_safety_review.site_check");
      return tools;
    },
  };
});

const binding: PlannerRunBindingV1 = {
  run_id: "run-composition-root",
  case_id: "case-1",
  patient_id: "patient-1",
  snapshot_id: "snapshot-1",
  snapshot_digest: `sha256:${"1".repeat(64)}`,
  evidence_bundle_id: "evidence-bundle-1",
  evidence_bundle_digest: `sha256:${"2".repeat(64)}`,
  objective_id: "objective-1",
  objective_type: "systemic_therapy",
  objective_digest: `sha256:${"3".repeat(64)}`,
  treatment_region: "US",
  practice_region: "US",
  patient_state_schema_version: "patient_state.v1",
  evidence_policy_version: "evidence_policy.v1",
};

const generatedPackage = stampCandidatePackageIdentityV1({
  schema_version: "planner_candidate_package.v1",
  planner_context_id: "planner-context-1",
  planner_context_digest: `sha256:${"4".repeat(64)}`,
  binding,
  snapshot_digest: binding.snapshot_digest,
  evidence_bundle_digest: binding.evidence_bundle_digest,
  objective_id: binding.objective_id,
  objective_digest: binding.objective_digest,
  treatment_region: binding.treatment_region,
  practice_region: binding.practice_region,
  generated_at: "2026-07-12T00:00:00.000Z",
  revision_number: 0,
  candidates: [],
  readiness_buckets: {
    ready_for_safety_review: [],
    blocked_by_missing_information: [],
    reference_only: [],
    abstain: [],
  },
  policy_summary: { phase: "contract-test" },
});

const {
  candidate_package_id: _generatedPackageId,
  package_digest: _generatedPackageDigest,
  ...generatedPackageBody
} = generatedPackage;
const revisedPackage = stampCandidatePackageIdentityV1({
  ...generatedPackageBody,
  generated_at: "2026-07-12T00:00:01.000Z",
  revision_number: 1,
  supersedes_package_id: generatedPackage.candidate_package_id,
});

describe("createOncoLoopRuntime private composition root", () => {
  let runtime: OncoLoopRuntime | undefined;

  afterEach(async () => {
    await runtime?.pool.end();
    runtime = undefined;
    resolverCapture.resolver = undefined;
    resolverCapture.forwardedSafetyOptions = undefined;
    resolverCapture.forwardedPlannerOptions = undefined;
    resolverCapture.forwardedKnowledgeOptions = undefined;
    resolverCapture.rawSiteCheck = undefined;
    vi.restoreAllMocks();
  });

  function createRuntime(overrides: Partial<Parameters<typeof createOncoLoopRuntime>[0]> = {}): OncoLoopRuntime {
    const clock = { now: () => "2026-07-12T00:00:00.000Z" };
    const created = createOncoLoopRuntime({
      pool: new Pool({ connectionString: "postgresql://unused.invalid/oncoloop", max: 4 }),
      clock,
      caseRelease: {
        releaseId: "release1",
        caseReleaseDigest: sha256Hex("release"),
        sourceFileDigests: { "cases.jsonl": sha256Hex("cases") },
      },
      caseStore: {
        async listCases() { return []; },
        async loadCase(caseId: string) { return { case_id: caseId, landmark_id: "l1", summary: "", timeline: [], semantic_features: [] }; },
        async getTimeline() { return []; },
        async getSemanticFeatures() { return []; },
      },
      persistenceContext: () => ({ runId: "run1", attemptId: "attempt1", executionEpoch: 1 }),
      knowledgeKeys: { activeKeyId: "key-v1", keyVersion: "v1", lookupKey: "lookup-key-v1", getKey: () => "key" },
      knowledgeRuntimeContext: () => ({ deployment_id: "deployment1", run_id: "run1", case_id: "case1", stage: "snapshot", now: clock.now() }),
      ...overrides,
    });
    runtime = created;
    return created;
  }

  function candidateResolver() {
    expect(resolverCapture.resolver).toBeTypeOf("function");
    return resolverCapture.resolver!;
  }

  it("creates one shared repository/resolver/clock graph with unique native tools", async () => {
    const pool = new Pool({ connectionString: "postgresql://unused.invalid/oncoloop", max: 4 });
    const clock = { now: () => "2026-07-12T00:00:00.000Z" };
    const rawCaseStore = {
      async listCases() { return []; },
      async loadCase(caseId: string) { return { case_id: caseId, landmark_id: "l1", summary: "", timeline: [], semantic_features: [] }; },
      async getTimeline() { return []; },
      async getSemanticFeatures() { return []; },
    };
    const digest = sha256Hex("release");
    runtime = createOncoLoopRuntime({
      pool,
      clock,
      caseRelease: { releaseId: "release1", caseReleaseDigest: digest, sourceFileDigests: { "cases.jsonl": sha256Hex("cases") } },
      caseStore: rawCaseStore,
      persistenceContext: () => ({ runId: "run1", attemptId: "attempt1", executionEpoch: 1 }),
      knowledgeKeys: { activeKeyId: "key-v1", keyVersion: "v1", lookupKey: "lookup-key-v1", getKey: () => "key" },
      knowledgeRuntimeContext: () => ({ deployment_id: "deployment1", run_id: "run1", case_id: "case1", stage: "snapshot", now: clock.now() }),
    });

    expect(runtime.pool).toBe(pool);
    expect(runtime.clock).toBe(clock);
    expect(runtime.caseStore.caseRelease).toBe(runtime.caseRelease);
    expect(() => runtime!.caseStore.assertBoundRelease(digest)).not.toThrow();
    expect(runtime.bindings.evidence.caseStore).toBe(runtime.caseStore);
    expect(runtime.bindings.evidence.evidenceBundleStore).toBe(runtime.evidenceBundleStore);
    expect(runtime.bindings.planner.evidenceBundleStore).toBe(runtime.evidenceBundleStore);
    expect(runtime.bindings.safety.evidenceBundleStore).toBe(runtime.evidenceBundleStore);
    expect(runtime.bindings.finalVerifier.evidenceBundleStore).toBe(runtime.evidenceBundleStore);
    expect(runtime.bindings.planner.lockedSnapshotStore).toBe(runtime.lockedSnapshotStore);
    expect(runtime.bindings.safety.lockedSnapshotStore).toBe(runtime.lockedSnapshotStore);
    expect(runtime.bindings.finalVerifier.lockedSnapshotStore).toBe(runtime.lockedSnapshotStore);
    expect(runtime.bindings.planner.candidatePackageStore).toBe(runtime.candidatePackageStore);
    expect(runtime.bindings.safety.candidatePackageStore).toBe(runtime.candidatePackageStore);
    expect(runtime.bindings.finalVerifier.candidatePackageStore).toBe(runtime.candidatePackageStore);
    expect(runtime.bindings.planner.safetyFeedbackStore).toBe(runtime.safetyFeedbackStore);
    expect(runtime.bindings.safety.safetyFeedbackStore).toBe(runtime.safetyFeedbackStore);
    expect(runtime.bindings.finalVerifier.safetyFeedbackStore).toBe(runtime.safetyFeedbackStore);
    expect(runtime.bindings.safety.safetyReviewStore).toBe(runtime.safetyReviewStore);
    expect(runtime.bindings.finalVerifier.safetyReviewStore).toBe(runtime.safetyReviewStore);
    expect(runtime.bindings.finalVerifier.finalVerificationStore).toBe(runtime.finalVerificationStore);
    expect(runtime.bindings.finalVerifier.terminalPackageStore).toBe(runtime.terminalPackageStore);
    expect(runtime.bindings.planner.clock).toBe(clock);
    expect(runtime.bindings.safety.clock).toBe(clock);
    expect(runtime.bindings.finalVerifier.clock).toBe(clock);
    expect(runtime.lockedSnapshotStore.facade.repository).toBe(runtime.artifactRepository);
    expect(runtime.patientStateCheckpointStore.facade.repository).toBe(runtime.artifactRepository);
    expect(new Set(runtime.tools.names).size).toBe(runtime.tools.size);
    expect(runtime.tools.require("semantic_validate_release").name).toBe("semantic_validate_release");
    expect(runtime.tools.require("pi_evidence.load_case").name).toBe("pi_evidence.load_case");
    expect(runtime.tools.require("pi_intervention_planner.revise_from_safety").name).toBe("pi_intervention_planner.revise_from_safety");
    expect(runtime.tools.require("pi_final_verifier.build_package").name).toBe("pi_final_verifier.build_package");
    expect(resolverCapture.forwardedKnowledgeOptions).toBeUndefined();
  });

  it("forwards explicitly configured Knowledge environment without changing the default", () => {
    const env = { ONCOLOOP_WEKNORA_BASE_URL: "https://weknora.internal" } as NodeJS.ProcessEnv;
    createRuntime({ knowledge: { env } });
    expect(resolverCapture.forwardedKnowledgeOptions).toEqual({ env });
  });

  it("derives the disabled target profile and keeps one host-owned current safety policy despite caller overrides", async () => {
    const maliciousResolver = vi.fn();
    const created = createRuntime({
      planner: { expectedSafetyPolicyVersion: "safety_policy.v2" } as any,
      safety: {
        trustedSafetyContextResolver: maliciousResolver,
        regionalFeasibilityMode: "decisioning_v1",
        safetyPolicyVersion: "safety_policy.v2",
      } as any,
    });
    expect(resolverCapture.forwardedSafetyOptions!.trustedSafetyContextResolver).toBe(created.safetyContextFacade.resolver);
    expect(resolverCapture.forwardedSafetyOptions).toHaveProperty("regionalFeasibilityMode", "disabled");
    expect(resolverCapture.forwardedSafetyOptions).toHaveProperty("safetyPolicyVersion", "safety_policy.v1");
    expect(resolverCapture.forwardedPlannerOptions).toHaveProperty("expectedSafetyPolicyVersion", "safety_policy.v1");
    expect(created.bindings.safety.safetyContextStore).toBe(created.safetyContextStore);
    expect(created.bindings.safety.trustedSafetyContextResolver).toBe(created.safetyContextFacade.resolver);
    expect(created.tools.require("pi_clinical_safety_review.site_check")).toBe(resolverCapture.rawSiteCheck);
    const resolveExact = vi.spyOn(PostgresExactArtifactFacade.prototype, "resolveExact")
      .mockImplementation(async (input) => input.artifactKind === "candidate_package" ? generatedPackage : undefined);
    const result = await created.tools.require("pi_clinical_safety_review.site_check").execute("default-disabled-actual-tool", {
      binding,
      candidate_package_ref: `candidate_package/${generatedPackage.candidate_package_id}`,
      locked_snapshot_ref: "locked_snapshot/missing",
      evidence_bundle_ref: "evidence_bundle/missing",
    }) as ClinicalSafetyReviewToolResult;
    expect(result.details).toMatchObject({ status: "blocked", code: "CLINICAL_SAFETY_REVIEW_INPUT_BLOCKED" });
    expect(resolveExact.mock.calls.map(([input]) => input.artifactKind)).toContain("locked_snapshot");
  });

  it("coordinates one host-owned v2 policy only for the explicit closed decisioning profile", () => {
    createRuntime({
      regionalFeasibility: { mode: "decisioning_v1" },
      planner: { expectedSafetyPolicyVersion: "caller-policy" } as any,
      safety: { safetyPolicyVersion: "caller-policy", regionalFeasibilityMode: "disabled" } as any,
    } as any);
    expect(resolverCapture.forwardedSafetyOptions).toHaveProperty("regionalFeasibilityMode", "decisioning_v1");
    expect(resolverCapture.forwardedSafetyOptions).toHaveProperty("safetyPolicyVersion", "safety_policy.v2");
    expect(resolverCapture.forwardedPlannerOptions).toHaveProperty("expectedSafetyPolicyVersion", "safety_policy.v2");
    expect(() => createRuntime({ regionalFeasibility: { mode: "decisioning_v1", approval: true } } as any))
      .toThrow("regional_feasibility_profile_invalid");
  });

  it("runs the explicit decisioning profile through the composed context store, resolver, and site tool without an approval gate", async () => {
    const created = createRuntime({ regionalFeasibility: { mode: "decisioning_v1" } });
    const evidenceArtifact = createEvidenceBundleArtifactV1({
      schema_version: "evidence_bundle_container.v2",
      query: "composition decisioning",
      case_id: binding.case_id,
      items: [], excluded_items: [], warnings: [], policy_summary: {},
      canonical: { knowledge: { included: [], excluded: [] }, case_events: { included: [], excluded: [] } },
      projection: [],
    });
    const snapshotDraft = buildSnapshotDraft({
      patient_id: binding.patient_id,
      landmark_time: "T0",
      evidence_bundle: { items: [
        { citation: "case:patient/e001", text: "Allergy: no known drug allergies", policy_status: "model_safe" },
        { citation: "case:patient/e002", text: "ECOG performance status 0", policy_status: "model_safe" },
        { citation: "case:patient/e003", text: "Creatinine renal lab available", policy_status: "model_safe" },
      ] },
    });
    const lockedSnapshot = await lockSnapshotDraft(snapshotDraft, validateSnapshotDraft(snapshotDraft), new InMemorySnapshotStore());
    const decisioningBinding: PlannerRunBindingV1 = {
      ...binding,
      snapshot_id: lockedSnapshot.snapshot_id,
      snapshot_digest: lockedSnapshot.snapshot_digest,
      evidence_bundle_id: evidenceArtifact.evidence_bundle_id,
      evidence_bundle_digest: evidenceArtifact.evidence_bundle_digest,
    };
    const candidatePackage = stampCandidatePackageIdentityV1({
      schema_version: "planner_candidate_package.v1",
      planner_context_id: "planner-context-decisioning",
      planner_context_digest: `sha256:${"4".repeat(64)}`,
      binding: decisioningBinding,
      snapshot_digest: decisioningBinding.snapshot_digest,
      evidence_bundle_digest: decisioningBinding.evidence_bundle_digest,
      objective_id: decisioningBinding.objective_id,
      objective_digest: decisioningBinding.objective_digest,
      treatment_region: decisioningBinding.treatment_region,
      practice_region: decisioningBinding.practice_region,
      generated_at: "2026-07-11T23:58:00.000Z",
      revision_number: 0,
      candidates: [{
        candidate_id: "candidate-composed-uncertain",
        action: { kind: "medication", medication_code: "rxnorm:composed", medication_name: "Composed fixture" },
        candidate_category: "ready_for_safety_review",
        rationale: "Governed composition fixture.",
        planner_confidence: 0.8,
        patient_evidence_refs: ["patient-evidence:composed"],
        knowledge_supports: [{
          evidence_ref: "knowledge:composed", source_type: "guideline", trust_tier: "governed",
          upstream_evidence_role: "can_drive_recommendation", planner_claim_role: "candidate_support",
          region: decisioningBinding.treatment_region, canonical_citation: "Composed governed source v1",
        }],
        missing_information: [], safety_questions: [], requires_safety_review: true,
      }],
      readiness_buckets: {
        ready_for_safety_review: ["candidate-composed-uncertain"],
        blocked_by_missing_information: [], reference_only: [], abstain: [],
      },
      policy_summary: { phase: "composition-decisioning-test" },
    });
    const candidate = candidatePackage.candidates[0]!;
    if (candidate.action?.kind !== "medication") throw new Error("composition_decisioning_medication_fixture_required");
    const governedContext = buildRegionalFeasibilityContextFromClaimsV1({
      candidates: [{ candidate_id: candidate.candidate_id, intervention_code: candidate.action.medication_code }],
      claims: [{
        schema_version: "regional_guideline_feasibility_claim.v1",
        claim_id: "claim-composed-uncertain",
        intervention_code: candidate.action.medication_code,
        region: decisioningBinding.treatment_region,
        applicability_status: "uncertain",
        regional_accessibility_signal: "unknown",
        resource_constraints: [],
        evidence_refs: ["evidence:composed-uncertain"],
        source_org: "governed-guideline",
        source_version: "v1",
        representation: "structured",
        evidence_role: "feasibility_constraint",
        allowed_uses: ["feasibility_review"],
        validity: "active",
        as_of: "2026-07-11T23:00:00.000Z",
        expires_at: "2026-07-12T01:00:00.000Z",
      }],
      authority: {
        trusted_now: "2026-07-12T00:00:00.000Z",
        treatment_region: decisioningBinding.treatment_region,
        practice_region: decisioningBinding.practice_region,
      },
    });
    expect(governedContext.assessments[0]).toMatchObject({
      guideline_applicability: "uncertain",
      regional_feasibility: "unknown",
    });
    const context = created.safetyContextFacade.build({
      context_id: "composed-decisioning-context",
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
      regional_feasibility: governedContext,
      as_of: "2026-07-11T23:59:00.000Z",
      expires_at: "2026-07-12T00:01:00.000Z",
    });
    const candidateRef = `candidate_package/${candidatePackage.candidate_package_id}`;
    const lockedSnapshotRef = patientStateLockedArtifactRef(lockedSnapshot.snapshot_id);
    const records = new Map<string, unknown>([
      [candidateRef, candidatePackage],
      [lockedSnapshotRef, lockedSnapshot],
      [evidenceArtifact.evidence_bundle_ref, evidenceArtifact],
    ]);
    const putExact = vi.spyOn(PostgresExactArtifactFacade.prototype, "putExact").mockImplementation(async (spec) => {
      const status = records.has(spec.artifactRef) ? "replayed" as const : "created" as const;
      records.set(spec.artifactRef, structuredClone(spec.value));
      return status;
    });
    const resolveExact = vi.spyOn(PostgresExactArtifactFacade.prototype, "resolveExact").mockImplementation(async (input) => {
      const value = records.get(input.artifactRef);
      return value === undefined ? undefined : structuredClone(value);
    });
    vi.spyOn(created.artifactRepository, "getByRef").mockResolvedValue(undefined);
    const stored = await created.safetyContextFacade.storeArtifact(context);
    expect(putExact.mock.calls[0]?.[0]).toMatchObject({ artifactKind: "safety_context" });
    await expect(created.safetyContextFacade.resolver({
      safety_context_ref: stored.safety_context_ref,
      binding: decisioningBinding,
      source_candidate_package_id: candidatePackage.candidate_package_id,
      source_candidate_package_digest: candidatePackage.package_digest,
      planner_context_digest: candidatePackage.planner_context_digest,
    })).resolves.toEqual({ status: "resolved", artifact: context });

    const siteCheck = created.tools.require("pi_clinical_safety_review.site_check");
    const args = {
      binding: decisioningBinding,
      candidate_package_ref: candidateRef,
      locked_snapshot_ref: lockedSnapshotRef,
      evidence_bundle_ref: evidenceArtifact.evidence_bundle_ref,
    };
    const missingContext = await siteCheck.execute("composed-decisioning-missing", args) as ClinicalSafetyReviewToolResult;
    expect(missingContext.details).toMatchObject({ status: "blocked", code: "REGIONAL_FEASIBILITY_CONTEXT_REQUIRED" });
    const consumedContext = await siteCheck.execute("composed-decisioning-consumed", {
      ...args,
      safety_context_ref: stored.safety_context_ref,
    }) as ClinicalSafetyReviewToolResult;
    expect(consumedContext.details).toMatchObject({ status: "passed" });
    const feedbackResolution = await created.safetyFeedbackStore.resolve({
      safety_feedback_ref: consumedContext.details.safety_feedback_ref!,
      source_candidate_package_id: candidatePackage.candidate_package_id,
      binding: decisioningBinding,
    });
    const feedback = "safety_feedback" in feedbackResolution ? feedbackResolution.safety_feedback : feedbackResolution;
    expect(feedback.safety_policy_version).toBe("safety_policy.v2");
    expect(feedback.decisions[0]).toMatchObject({
      decision: "require_review",
      reason_codes: ["regional_feasibility_unknown"],
    });
    const review = await created.safetyReviewStore.resolve({
      safety_review_ref: consumedContext.details.safety_review_ref!,
      binding: decisioningBinding,
    });
    expect(review?.regional_feasibility_audit).toMatchObject({
      mode: "decisioning_v1",
      context_ref: stored.safety_context_ref,
    });
    expect(review?.regional_feasibility_audit?.applied_feedback_decisions_digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(resolveExact.mock.calls.map(([input]) => input.artifactKind)).toContain("safety_context");
    expect(resolverCapture.forwardedSafetyOptions).toHaveProperty("safetyPolicyVersion", "safety_policy.v2");
    expect(resolverCapture.forwardedPlannerOptions).toHaveProperty("expectedSafetyPolicyVersion", "safety_policy.v2");
  });

  it("completes inactive strict context through the composed host resolver with exact legacy identity", async () => {
    const created = createRuntime();
    const hostResolver = resolverCapture.forwardedSafetyOptions!.trustedSafetyContextResolver as NonNullable<Parameters<typeof createClinicalSafetyReviewTools>[0]>["trustedSafetyContextResolver"];
    const context = created.safetyContextFacade.build({
      context_id: "inactive-strict-context",
      binding: {
        source_candidate_package_id: generatedPackage.candidate_package_id,
        source_candidate_package_digest: generatedPackage.package_digest,
        snapshot_digest: generatedPackage.snapshot_digest,
        evidence_bundle_digest: generatedPackage.evidence_bundle_digest,
        planner_context_digest: generatedPackage.planner_context_digest,
        objective_digest: generatedPackage.objective_digest,
        treatment_region: generatedPackage.treatment_region,
        practice_region: generatedPackage.practice_region,
      },
      as_of: "2026-07-11T23:59:00.000Z",
      expires_at: "2026-07-12T00:01:00.000Z",
    });
    const contextRef = deriveSafetyContextRefV1(context);
    vi.spyOn(PostgresExactArtifactFacade.prototype, "resolveExact").mockImplementation(async (input) => (
      input.artifactKind === "safety_context" ? context : undefined
    ));
    const snapshot = {
      locked: true,
      patient_id: binding.patient_id,
      snapshot_id: binding.snapshot_id,
      snapshot_digest: binding.snapshot_digest,
      state_version: "state-1",
      validation_id: "validation-1",
      allergies: [],
      active_medications: [],
      biomarkers: [],
      planned_doses: [],
    };
    const createHarness = (resolver?: typeof hostResolver) => {
      const feedbackStore = createInMemorySafetyFeedbackStore();
      const reviewStore = createInMemorySafetyReviewStore();
      const [siteCheck] = createClinicalSafetyReviewTools({
        regionalFeasibilityMode: "disabled",
        trustedRuntimeClock: () => "2026-07-12T00:00:00.000Z",
        trustedCandidatePackageResolver: () => generatedPackage,
        trustedSafetyReviewInputResolver: () => ({ locked_snapshot: snapshot }),
        ...(resolver === undefined ? {} : { trustedSafetyContextResolver: resolver }),
        trustedSafetyFeedbackStore: feedbackStore,
        trustedSafetyReviewStore: reviewStore,
      });
      return { siteCheck, feedbackStore };
    };
    const args = {
      binding,
      candidate_package_ref: `candidate_package/${generatedPackage.candidate_package_id}`,
      locked_snapshot_ref: "locked_snapshot/snapshot-1",
      evidence_bundle_ref: "evidence_bundle/evidence-bundle-1",
    };
    const baseline = createHarness();
    const baselineResult = await baseline.siteCheck.execute("baseline", args);
    const strict = createHarness(hostResolver);
    const strictResult = await strict.siteCheck.execute("strict", {
      ...args,
      safety_context_ref: contextRef,
      request_strict_safety_context: true,
    });
    const resolveFeedback = (store: ReturnType<typeof createInMemorySafetyFeedbackStore>, result: typeof baselineResult) => store.resolve({
      safety_feedback_ref: result.details.safety_feedback_ref!,
      source_candidate_package_id: generatedPackage.candidate_package_id,
      binding,
    }).safety_feedback;

    expect(strictResult.details.status).toBe("passed");
    expect(strictResult.details.safety_review_id).toBe(baselineResult.details.safety_review_id);
    expect(strictResult.details.safety_feedback_ref).toBe(baselineResult.details.safety_feedback_ref);
    expect(strictResult.details.safety_review_ref).toBe(baselineResult.details.safety_review_ref);
    expect(canonicalizeJsonV1(resolveFeedback(strict.feedbackStore, strictResult)))
      .toBe(canonicalizeJsonV1(resolveFeedback(baseline.feedbackStore, baselineResult)));
  });

  it("resolves an original candidate ref only through the candidate package store", async () => {
    const resolveExact = vi.spyOn(PostgresExactArtifactFacade.prototype, "resolveExact")
      .mockResolvedValue(generatedPackage);
    createRuntime();

    await expect(candidateResolver()({
      candidate_package_ref: `candidate_package/${generatedPackage.candidate_package_id}`,
      binding,
    })).resolves.toEqual(generatedPackage);
    expect(resolveExact.mock.calls.map(([input]) => input.artifactKind)).toEqual(["candidate_package", "candidate_package"]);
  });

  it("resolves a revised candidate ref only through the revision store", async () => {
    const resolveExact = vi.spyOn(PostgresExactArtifactFacade.prototype, "resolveExact")
      .mockResolvedValue({ binding, candidate_package: revisedPackage });
    createRuntime();

    await expect(candidateResolver()({
      candidate_package_ref: `revision_package/${revisedPackage.candidate_package_id}`,
      binding,
    })).resolves.toEqual(revisedPackage);
    expect(resolveExact.mock.calls.map(([input]) => input.artifactKind)).toEqual(["candidate_revision", "candidate_revision"]);
  });

  it.each([
    "candidate_package_binding_mismatch",
    "candidate_package_digest_mismatch",
    "candidate_package_identity_invalid",
    "candidate_package_ref_unresolved",
  ])("does not mask candidate store error %s with a revision lookup", async (message) => {
    const candidateError = new Error(message);
    const resolveExact = vi.spyOn(PostgresExactArtifactFacade.prototype, "resolveExact")
      .mockImplementation(async (input) => {
        if (input.artifactKind === "candidate_package") throw candidateError;
        return { binding, candidate_package: revisedPackage };
      });
    createRuntime();

    await expect(candidateResolver()({
      candidate_package_ref: `candidate_package/${generatedPackage.candidate_package_id}`,
      binding,
    })).rejects.toBe(candidateError);
    expect(resolveExact.mock.calls.map(([input]) => input.artifactKind)).toEqual(["candidate_package"]);
  });

  it.each([
    "revision_binding_mismatch",
    "revision_candidate_package_ref_unresolved",
  ])("does not mask revision store error %s with a candidate lookup", async (message) => {
    const revisionError = new Error(message);
    const resolveExact = vi.spyOn(PostgresExactArtifactFacade.prototype, "resolveExact")
      .mockImplementation(async (input) => {
        if (input.artifactKind === "candidate_revision") throw revisionError;
        return generatedPackage;
      });
    createRuntime();

    await expect(candidateResolver()({
      candidate_package_ref: `revision_package/${revisedPackage.candidate_package_id}`,
      binding,
    })).rejects.toBe(revisionError);
    expect(resolveExact.mock.calls.map(([input]) => input.artifactKind)).toEqual(["candidate_revision"]);
  });

  it.each(["unknown_package/id", "candidate_package/", "revision_package/"])(
    "rejects unsupported or malformed ref %s without calling either store",
    async (candidatePackageRef) => {
      const resolveExact = vi.spyOn(PostgresExactArtifactFacade.prototype, "resolveExact");
      createRuntime();

      await expect(candidateResolver()({ candidate_package_ref: candidatePackageRef, binding }))
        .rejects.toThrow("candidate_package_ref_namespace_invalid");
      expect(resolveExact).not.toHaveBeenCalled();
    },
  );
});
