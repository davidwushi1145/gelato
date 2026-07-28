import { describe, expect, it } from "vitest";
import {
  FINAL_VERIFIER_LINEAGE_ATTESTATION_SCHEMA_VERSION_V1,
  KNOWLEDGE_CONTEXT_ARTIFACT_SCHEMA_VERSION_V1,
  KNOWLEDGE_CONTEXT_AUDIENCE_V1,
  KNOWLEDGE_CONTEXT_ISSUER_V1,
  KNOWLEDGE_CONTEXT_LIMITS_POLICY_V1,
  KNOWLEDGE_CONTEXT_PRODUCER_V1,
  SUPPORTED_KNOWLEDGE_POLICY_VERSION_V1,
  SUPPORTED_RETRACTION_POLICY_VERSION_V1,
  canonicalizeJsonV1,
  computeSourceSafetyAttestationDigestV1,
  finalVerifierPackageSemanticDraftV1,
  sha256DigestCanonicalJsonV1,
  validateCandidatePackageCanonicalIdentityV1,
  type CandidatePackageV1,
  type EvidenceBundleArtifactV1,
  type EvidenceBundleContainerV2,
  type EvidenceBundleRefV1,
  type FinalVerifierLineageResolutionV1,
  type KnowledgeContextArtifactV1,
  type KnowledgeContextScopeV1,
  type PlannerContextV1,
  type PlannerRunBindingV1,
  type StrictEvidenceBundleInputV1,
} from "@gelato/schemas";
import {
  createFinalVerifierTools,
  createInMemoryFinalVerificationStore,
  createInMemoryFinalVerifierPackageStore,
  deriveResolvedEvidenceBundleV1,
  type CandidatePackageLineageResolverV1,
  type FinalVerifierCoreOptions,
} from "../src/index.ts";

const WAREHOUSE_MODULE = "../../gelato-pi-knowledge-warehouse/src/index.ts";
const EVIDENCE_MODULE = "../../gelato-pi-evidence/src/index.ts";
const CASE_STORE_MODULE = "../../gelato-pi-evidence/src/stores/case-pack-store.ts";
const PATIENT_STATE_MODULE = "../../gelato-pi-patient-state/src/index.ts";
const PLANNER_MODULE = "../../gelato-pi-intervention-planner/src/index.ts";
const CLINICAL_MODULE = "../../gelato-pi-clinical-safety-review/src/index.ts";
const AGENT_ARTIFACT_STORE_MODULE = "../../../pi-agent/src/gelato/knowledge-context-artifact-store.ts";
const AGENT_RESOLVER_FACTORY_MODULE = "../../../pi-agent/src/gelato/knowledge-context-resolver-factory.ts";

const EXPECTED_ORDER = [
  "pi_knowledge_warehouse.build_context",
  "pi_evidence.build_evidence_bundle",
  "pi_patient_state.build_snapshot",
  "pi_patient_state.validate_snapshot",
  "pi_patient_state.lock_snapshot",
  "pi_intervention_planner.build_context",
  "pi_intervention_planner.generate_candidates",
  "pi_intervention_planner.rank_candidates",
  "pi_clinical_safety_review.site_check",
  "pi_intervention_planner.revise_from_safety",
  "pi_final_verifier.verify",
  "pi_final_verifier.build_package",
] as const;

const CASE_ID = "synthetic_case_0001";
const PATIENT_ID = "patient-g018-full-e2e";
const RUN_ID = "run-g018-full-e2e";
const KNOWLEDGE_CONTEXT_REF = "kwctx_v1_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq";
const NOW = "2026-06-22T08:01:00Z";
const ISSUED_AT = "2026-06-22T08:00:30Z";
const EXPIRES_AT = "2026-06-22T08:05:30Z";
const PIPELINE_TIME = "2026-06-25T00:00:00.000Z";
const CASE_EVENT_REF = "e001";
const LEGACY_CITATION = `case:${CASE_ID}/${CASE_EVENT_REF}`;
const DERIVED_ALIAS = `case_event/ehr_authoritative/${LEGACY_CITATION}`;
const CASE_SOURCE_SENTINEL = "G018_CASE_SOURCE_SENTINEL_DO_NOT_SURFACE";
const GOVERNED_KNOWLEDGE_SENTINEL = "G018_GOVERNED_KNOWLEDGE_SENTINEL_DO_NOT_SURFACE";

type Scenario = "actionable" | "reference-only" | "missing" | "guideline-conflict";
type Tool = { readonly name: string; readonly execute: (id: string, args: any) => Promise<any> };
type CaseEvent = { readonly event_ref: string; readonly payload_summary: string; readonly [key: string]: unknown };

function toolFrom(tools: readonly Tool[], name: string): Tool {
  const found = tools.find((tool) => tool.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

function expectString(value: unknown, label: string): string {
  expect(typeof value, label).toBe("string");
  if (typeof value !== "string") throw new Error(`${label}_missing`);
  return value;
}

function scenarioClaim(scenario: Scenario) {
  const missing = scenario === "missing";
  const conflict = scenario === "guideline-conflict";
  return {
    claim_id: missing ? "claim-kras-review" : conflict ? "claim-atc-conflict" : "claim-atc-review",
    knowledge_source_type: "guideline",
    claim_type: "diagnostic_followup",
    action_payload: {
      kind: "diagnostic_test",
      test_code: "medication_reconciliation_review",
      test_name: "Medication reconciliation review",
      indication: {
        display: "Medication evidence requires reconciliation review",
        source_evidence_refs: [DERIVED_ALIAS],
      },
    },
    applicability_conditions: [],
    exclusion_conditions: [],
    required_predicates: [missing
      ? { kind: "biomarker_equals", biomarker_code: "KRAS", expected_value: "mutated" }
      : { kind: "biomarker_equals", biomarker_code: "ATC_L3", expected_value: conflict ? "C09A" : "B01A" }],
    region: "US",
    source_version: "v1",
    upstream_evidence_role: "can_drive_recommendation",
    planner_claim_role: "candidate_support",
    allowed_uses: ["candidate_generation", "recommendation_support"],
    canonical_citation: `${missing ? "Fixture guideline KRAS review v1" : "Fixture guideline ATC review v1"} ${GOVERNED_KNOWLEDGE_SENTINEL}`,
  };
}

function structuredWarehouseItem(scenario: Scenario, makeFixtureFreshness: (date: Date) => unknown, referenceDate: Date) {
  return {
    entry_id: `g018_${scenario.replace("-", "_")}`,
    source_id: `source_g018_${scenario.replace("-", "_")}`,
    content: JSON.stringify({ governed_clinical_claim: scenarioClaim(scenario) }),
    citation: `fixture:g018/${scenario}`,
    source_type: "structured_rule",
    trust_tier: "curated",
    privacy_class: "public",
    evidence_role: scenario === "reference-only" ? "reference_only" : "can_drive_recommendation",
    representation: "structured",
    region: "US",
    validity: "active",
    freshness: makeFixtureFreshness(referenceDate),
  };
}

function knowledgeContextScope(scenario: Scenario): KnowledgeContextScopeV1 {
  return { kind: "single_tenant_case", deployment_id: "dep_g018", run_id: `${RUN_ID}-${scenario}`, case_id: CASE_ID, stage: "cip" };
}

function artifactBody(scenario: Scenario, items: StrictEvidenceBundleInputV1[]): Omit<KnowledgeContextArtifactV1, "digest" | "authenticity"> {
  return {
    schema_version: KNOWLEDGE_CONTEXT_ARTIFACT_SCHEMA_VERSION_V1,
    producer: KNOWLEDGE_CONTEXT_PRODUCER_V1,
    issuer: KNOWLEDGE_CONTEXT_ISSUER_V1,
    audience: KNOWLEDGE_CONTEXT_AUDIENCE_V1,
    scope: knowledgeContextScope(scenario),
    policy_version: SUPPORTED_KNOWLEDGE_POLICY_VERSION_V1,
    governance_checked_at: "2026-06-22T08:00:00Z",
    governance_epoch: "epoch_g018",
    retraction_policy_version: SUPPORTED_RETRACTION_POLICY_VERSION_V1,
    issued_at: ISSUED_AT,
    expires_at: EXPIRES_AT,
    replay: { mode: "idempotent", idempotency_key: `g018_${scenario}` },
    limits_policy: KNOWLEDGE_CONTEXT_LIMITS_POLICY_V1,
    items,
    warning_codes: [],
  };
}

function bindingFor(locked: any, artifact: EvidenceBundleArtifactV1<EvidenceBundleContainerV2>, scenario: Scenario): PlannerRunBindingV1 {
  return {
    run_id: `${RUN_ID}-${scenario}`,
    case_id: CASE_ID,
    patient_id: locked.patient_id,
    snapshot_id: locked.snapshot_id,
    snapshot_digest: locked.snapshot_digest,
    evidence_bundle_id: artifact.evidence_bundle_id,
    evidence_bundle_digest: artifact.evidence_bundle_digest,
    objective_id: `objective-g018-${scenario}`,
    objective_type: "intervention_planning",
    objective_digest: sha256DigestCanonicalJsonV1({ objective: "g018 full no-network e2e", scenario }),
    treatment_region: "US",
    practice_region: "US",
    patient_state_schema_version: "patient_state.v1",
    evidence_policy_version: "evidence_policy.v1",
  };
}

function createRevisionStore() {
  const byKey = new Map<string, { fingerprint: string; candidate_package: CandidatePackageV1; candidate_package_ref: string }>();
  const byRef = new Map<string, CandidatePackageV1>();
  return {
    store: {
      putIfAbsent(input: any) {
        const existing = byKey.get(input.idempotency_key);
        if (existing) {
          if (existing.fingerprint !== input.fingerprint) return { status: "conflict" as const, existing_fingerprint: existing.fingerprint };
          return { status: "replayed" as const, ...existing };
        }
        expect(validateCandidatePackageCanonicalIdentityV1(input.candidate_package).ok).toBe(true);
        const candidate_package_ref = `revision_package/${input.candidate_package.candidate_package_id}`;
        const record = { fingerprint: input.fingerprint, candidate_package: structuredClone(input.candidate_package), candidate_package_ref };
        byKey.set(input.idempotency_key, record);
        byRef.set(candidate_package_ref, record.candidate_package);
        return { status: "created" as const, ...record };
      },
      resolve(input: { candidate_package_ref: string; binding: PlannerRunBindingV1 }) {
        const candidatePackage = byRef.get(input.candidate_package_ref);
        if (!candidatePackage) throw new Error("revision_candidate_package_ref_not_found");
        if (canonicalizeJsonV1(candidatePackage.binding) !== canonicalizeJsonV1(input.binding)) throw new Error("revision_binding_mismatch");
        return structuredClone(candidatePackage);
      },
    },
  };
}

async function runFullPipeline(scenario: Scenario) {
  const observedOrder: string[] = [];
  let networkOrPathFallbackCalls = 0;
  const bindingObservations: Array<{ stage: string; snapshot_digest: string; evidence_bundle_digest: string }> = [];
  const evidenceResolverObservations: Array<{ stage: "planner" | "clinical" | "final-verifier"; evidence_bundle_ref: string; artifact: EvidenceBundleArtifactV1<EvidenceBundleContainerV2> }> = [];
  const assertOpaqueRef = (ref: string) => {
    if (/^(?:[a-z]+:\/\/|\/)|\.\./i.test(ref)) {
      networkOrPathFallbackCalls += 1;
      throw new Error("network_or_path_fallback_forbidden");
    }
  };

  const warehouseApi = await import(WAREHOUSE_MODULE);
  const evidenceApi = await import(EVIDENCE_MODULE);
  const caseStoreApi = await import(CASE_STORE_MODULE);
  const patientApi = await import(PATIENT_STATE_MODULE);
  const plannerApi = await import(PLANNER_MODULE);
  const clinicalApi = await import(CLINICAL_MODULE);
  const agentArtifactApi = await import(AGENT_ARTIFACT_STORE_MODULE);
  const agentResolverApi = await import(AGENT_RESOLVER_FACTORY_MODULE);

  const knowledgeAuditSink = new agentArtifactApi.MemoryKnowledgeContextAuditSinkV1();
  const knowledgeStore = new agentArtifactApi.InMemoryKnowledgeContextArtifactStoreV1({
    signingKeyId: "g018_key",
    hmacKeys: { g018_key: "g018_secret" },
    lookupKey: "g018_lookup_secret",
    auditSink: knowledgeAuditSink,
    now: () => NOW,
  });
  const evidenceArtifactStore = evidenceApi.createInMemoryEvidenceBundleArtifactStoreV1();
  const snapshotStore = new patientApi.InMemorySnapshotStore();
  const safetyFeedbackStore = clinicalApi.createInMemorySafetyFeedbackStore();
  const safetyReviewStore = clinicalApi.createInMemorySafetyReviewStore();
  const revision = createRevisionStore();
  const finalVerificationStore = createInMemoryFinalVerificationStore({ clock: () => PIPELINE_TIME });
  const backingFinalPackageStore = createInMemoryFinalVerifierPackageStore({ clock: () => PIPELINE_TIME });
  let capturedPackageDraft: Parameters<typeof backingFinalPackageStore.putIfAbsentFinalVerifierPackageV1>[0]["draft"] | undefined;
  const finalPackageStore = {
    putIfAbsentFinalVerifierPackageV1(input: Parameters<typeof backingFinalPackageStore.putIfAbsentFinalVerifierPackageV1>[0]) {
      capturedPackageDraft = structuredClone(input.draft);
      return backingFinalPackageStore.putIfAbsentFinalVerifierPackageV1(input);
    },
    resolveFinalVerifierPackageV1(ref: string) {
      return backingFinalPackageStore.resolveFinalVerifierPackageV1(ref);
    },
  };
  const plannerContexts = new Map<string, PlannerContextV1>();
  const sourcePackages = new Map<string, CandidatePackageV1>();

  const warehouseTool = toolFrom(warehouseApi.createKnowledgeWarehouseTools({ referenceDate: warehouseApi.FIXTURE_REFERENCE_DATE }), EXPECTED_ORDER[0]);
  const warehouseResult = await warehouseTool.execute(`warehouse-${scenario}`, {
    query: "ATC B01A medication planning context",
    structured_items: [structuredWarehouseItem(scenario, warehouseApi.makeFixtureFreshness, warehouseApi.FIXTURE_REFERENCE_DATE)],
  });
  observedOrder.push(warehouseTool.name);

  expect(warehouseResult.details.status).toBe("passed");
  const governedItems = warehouseResult.details.governed_items as StrictEvidenceBundleInputV1[];
  expect(governedItems).toHaveLength(1);
  await knowledgeStore.issueArtifact({ artifact: artifactBody(scenario, governedItems), ref: KNOWLEDGE_CONTEXT_REF, now: ISSUED_AT });
  const runtimeContext = { deployment_id: "dep_g018", run_id: `${RUN_ID}-${scenario}`, case_id: CASE_ID, stage: "cip", policy_version: SUPPORTED_KNOWLEDGE_POLICY_VERSION_V1, now: NOW };
  const knowledgeResolver = agentResolverApi.createKnowledgeContextResolverFactoryV1({
    artifactStore: knowledgeStore,
    runtimeContextProvider: agentResolverApi.createStaticKnowledgeContextRuntimeContextProviderV1(runtimeContext),
  });
  const fixtureCaseStore = new caseStoreApi.FixtureCasePackStore();
  const caseStore = {
    listCases: fixtureCaseStore.listCases.bind(fixtureCaseStore),
    async loadCase(caseId: string) {
      const loaded = await fixtureCaseStore.loadCase(caseId);
      return {
        ...loaded,
        timeline: loaded.timeline.map((event: CaseEvent) => event.event_ref === CASE_EVENT_REF
          ? { ...event, payload_summary: `${event.payload_summary} ${CASE_SOURCE_SENTINEL}` }
          : event),
      };
    },
    async getTimeline(caseId: string, filters?: Parameters<typeof fixtureCaseStore.getTimeline>[1]) {
      const timeline = await fixtureCaseStore.getTimeline(caseId, filters);
      return timeline.map((event: CaseEvent) => event.event_ref === CASE_EVENT_REF
        ? { ...event, payload_summary: `${event.payload_summary} ${CASE_SOURCE_SENTINEL}` }
        : event);
    },
    getSemanticFeatures: fixtureCaseStore.getSemanticFeatures.bind(fixtureCaseStore),
  };
  const evidenceTools = evidenceApi.createEvidenceTools({
    caseStore,
    source_authority: "ehr_authoritative",
    knowledgeContextResolver: knowledgeResolver,
    knowledgeContextRuntimeContext: runtimeContext,
    evidenceBundleArtifactStore: evidenceArtifactStore,
  });
  const evidenceTool = toolFrom(evidenceTools, EXPECTED_ORDER[1]);
  const evidenceResult = await evidenceTool.execute(`evidence-${scenario}`, {
    query: "ATC B01A medication planning context",
    knowledge_context_ref: KNOWLEDGE_CONTEXT_REF,
    case_id: CASE_ID,
    case_domains: ["medication"],
    policy_mode: "model_facing",
  });
  observedOrder.push(evidenceTool.name);

  expect(evidenceResult.details.status).toBe("passed");
  const evidenceBundleRef = expectString(evidenceResult.details.evidence_bundle_ref, "evidence_bundle_ref") as EvidenceBundleRefV1;
  assertOpaqueRef(evidenceBundleRef);
  const persistedEvidenceArtifact = await evidenceArtifactStore.resolve(evidenceBundleRef) as EvidenceBundleArtifactV1<EvidenceBundleContainerV2> | undefined;
  expect(persistedEvidenceArtifact).toBeDefined();
  if (!persistedEvidenceArtifact) throw new Error("persisted_evidence_artifact_missing");
  expect(persistedEvidenceArtifact.evidence_bundle_ref).toBe(evidenceBundleRef);
  expect(evidenceResult.details).not.toHaveProperty("evidence_bundle_artifact");
  const persistedEvidenceBody = canonicalizeJsonV1(persistedEvidenceArtifact);
  expect(persistedEvidenceBody).toContain(CASE_SOURCE_SENTINEL);
  expect(persistedEvidenceBody).toContain(GOVERNED_KNOWLEDGE_SENTINEL);

  const caseEvidence = persistedEvidenceArtifact.bundle.canonical.case_events.included.find((item) => item.event_ref === CASE_EVENT_REF);
  expect(caseEvidence).toBeDefined();
  if (!caseEvidence) throw new Error("persisted_case_evidence_missing");
  expect(LEGACY_CITATION).toBe(`case:${CASE_ID}/${CASE_EVENT_REF}`);
  expect(DERIVED_ALIAS).toBe(`case_event/${caseEvidence.source_authority}/${LEGACY_CITATION}`);
  expect(DERIVED_ALIAS).not.toBe(LEGACY_CITATION);
  const legacyCaseEvidence = persistedEvidenceArtifact.bundle.items.find((item) => item.source_type === "case_event" && item.event_ref === CASE_EVENT_REF);
  expect(legacyCaseEvidence?.citation).toBe(LEGACY_CITATION);
  expect(caseEvidence.canonical_citation).toBe(DERIVED_ALIAS);

  const mutatedEvidenceArtifact = structuredClone(persistedEvidenceArtifact);
  const originalQuery = mutatedEvidenceArtifact.bundle.query;
  (mutatedEvidenceArtifact.bundle as { query: string }).query = `${originalQuery} #G018-NORESTAMP`;
  expect(mutatedEvidenceArtifact.evidence_bundle_ref).toBe(persistedEvidenceArtifact.evidence_bundle_ref);
  expect(mutatedEvidenceArtifact.evidence_bundle_id).toBe(persistedEvidenceArtifact.evidence_bundle_id);
  expect(mutatedEvidenceArtifact.evidence_bundle_digest).toBe(persistedEvidenceArtifact.evidence_bundle_digest);
  const restoredEvidenceArtifact = structuredClone(mutatedEvidenceArtifact);
  (restoredEvidenceArtifact.bundle as { query: string }).query = originalQuery;
  expect(restoredEvidenceArtifact).toEqual(persistedEvidenceArtifact);
  let mutationError: string | undefined;
  try {
    deriveResolvedEvidenceBundleV1({ binding: bindingFor({ patient_id: PATIENT_ID, snapshot_id: "mutation-snapshot", snapshot_digest: "sha256:" + "0".repeat(64) }, persistedEvidenceArtifact, scenario), artifact: mutatedEvidenceArtifact, requested_evidence_bundle_ref: evidenceBundleRef, resolved_at: PIPELINE_TIME, resolver_id: "g018_no_restamp_consumer.v1" });
  } catch (error) {
    mutationError = error instanceof Error ? error.message : String(error);
  }
  expect(mutationError).toBe("evidence_bundle_artifact_invalid");

  const patientTools = patientApi.createPatientStateTools({ snapshotStore });
  const patientBuildTool = toolFrom(patientTools, EXPECTED_ORDER[2]);
  const patientBuildResult = await patientBuildTool.execute(`patient-build-${scenario}`, {
    patient_id: PATIENT_ID,
    landmark_time: "T0",
    evidence_bundle: { details: { status: "passed", items: evidenceResult.details.items, warnings: evidenceResult.details.warnings } },
  });
  observedOrder.push(patientBuildTool.name);

  const patientValidateTool = toolFrom(patientTools, EXPECTED_ORDER[3]);
  const patientValidateResult = await patientValidateTool.execute(`patient-validate-${scenario}`, { snapshot: patientBuildResult.details.state });
  observedOrder.push(patientValidateTool.name);

  const patientLockTool = toolFrom(patientTools, EXPECTED_ORDER[4]);
  const patientLockResult = await patientLockTool.execute(`patient-lock-${scenario}`, {
    snapshot: patientBuildResult.details.state,
    validation: patientValidateResult.details.validation,
  });
  observedOrder.push(patientLockTool.name);

  expect(patientBuildResult.details.status).toBe("passed");
  expect(patientValidateResult.details.validation).toMatchObject({ valid: true, lock_ready: true });
  expect(patientLockResult.details.status).toBe("passed");
  const locked = patientLockResult.details.state;
  expect(locked.locked).toBe(true);
  const lockedSnapshotRef = `locked_snapshot_ref_${locked.snapshot_digest.slice("sha256:".length)}`;
  const binding = bindingFor(locked, persistedEvidenceArtifact, scenario);
  const observeBinding = (stage: string, candidate: PlannerRunBindingV1) => {
    expect(canonicalizeJsonV1(candidate)).toBe(canonicalizeJsonV1(binding));
    bindingObservations.push({ stage, snapshot_digest: candidate.snapshot_digest, evidence_bundle_digest: candidate.evidence_bundle_digest });
  };
  const resolveEvidenceForConsumer = async (stage: "planner" | "clinical" | "final-verifier", requestedRef: string) => {
    assertOpaqueRef(requestedRef);
    expect(requestedRef).toBe(evidenceBundleRef);
    const artifact = await evidenceArtifactStore.resolve(requestedRef as EvidenceBundleRefV1);
    if (!artifact) throw new Error(`${stage}_evidence_artifact_missing`);
    evidenceResolverObservations.push({ stage, evidence_bundle_ref: requestedRef, artifact: structuredClone(artifact) });
    return artifact;
  };

  const plannerTools = plannerApi.createInterventionPlannerTools({
    trustedRuntimeClock: () => PIPELINE_TIME,
    async trustedPlannerInputResolver(input: any) {
      observeBinding("planner-input", input.binding);
      assertOpaqueRef(input.locked_snapshot_ref);
      assertOpaqueRef(input.evidence_bundle_ref);
      expect(input.locked_snapshot_ref).toBe(lockedSnapshotRef);
      expect(input.evidence_bundle_ref).toBe(evidenceBundleRef);
      const resolvedLocked = await snapshotStore.getLocked({ snapshot_id: binding.snapshot_id });
      const resolvedEvidence = await resolveEvidenceForConsumer("planner", input.evidence_bundle_ref);
      if (!resolvedLocked || !resolvedEvidence) throw new Error("planner_inputs_missing");
      return {
        binding,
        locked_snapshot: resolvedLocked,
        evidence_bundle: resolvedEvidence,
        resolver_attestation: {
          snapshot_ref: lockedSnapshotRef,
          evidence_bundle_ref: evidenceBundleRef,
          snapshot_digest: binding.snapshot_digest,
          evidence_bundle_digest: binding.evidence_bundle_digest,
          resolved_by: "trusted_host",
        },
      };
    },
    trustedPlannerContextStore: {
      put(context: PlannerContextV1) {
        const ref = `planner_context/${context.planner_context_id}`;
        plannerContexts.set(ref, structuredClone(context));
        return ref;
      },
      resolve(input: any) {
        observeBinding("planner-context", input.binding);
        const context = plannerContexts.get(input.planner_context_ref);
        if (!context) throw new Error("planner_context_missing");
        return structuredClone(context);
      },
    },
    trustedCandidatePackageStore: {
      put(candidatePackage: CandidatePackageV1) {
        expect(validateCandidatePackageCanonicalIdentityV1(candidatePackage).ok).toBe(true);
        const ref = `candidate_package/${candidatePackage.candidate_package_id}`;
        sourcePackages.set(ref, structuredClone(candidatePackage));
        return ref;
      },
      resolve(input: any) {
        observeBinding("planner-candidate", input.binding);
        const candidatePackage = sourcePackages.get(input.candidate_package_ref);
        if (!candidatePackage) throw new Error("candidate_package_missing");
        return structuredClone(candidatePackage);
      },
    },
    trustedSafetyFeedbackStore: safetyFeedbackStore,
    trustedRevisionStore: revision.store,
    expectedSafetyPolicyVersion: "safety_policy.v1",
    revisionPolicyVersion: "planner_safety_revision_policy.v1",
  });

  const plannerBuildTool = toolFrom(plannerTools, EXPECTED_ORDER[5]);
  const plannerBuildResult = await plannerBuildTool.execute(`planner-build-${scenario}`, { locked_snapshot_ref: lockedSnapshotRef, evidence_bundle_ref: evidenceBundleRef, binding });
  observedOrder.push(plannerBuildTool.name);

  const plannerContextRef = expectString(plannerBuildResult.details.planner_context_ref, "planner_context_ref");
  const plannerGenerateTool = toolFrom(plannerTools, EXPECTED_ORDER[6]);
  const plannerGenerateResult = await plannerGenerateTool.execute(`planner-generate-${scenario}`, { binding, planner_context_ref: plannerContextRef });
  observedOrder.push(plannerGenerateTool.name);

  const sourceCandidatePackage = plannerGenerateResult.details.candidate_package as CandidatePackageV1;
  const sourceCandidatePackageRef = expectString(plannerGenerateResult.details.candidate_package_ref, "candidate_package_ref");
  const plannerRankTool = toolFrom(plannerTools, EXPECTED_ORDER[7]);
  const plannerRankResult = await plannerRankTool.execute(`planner-rank-${scenario}`, { binding, candidate_package_ref: sourceCandidatePackageRef });
  observedOrder.push(plannerRankTool.name);

  expect(plannerBuildResult.details.status).toBe("passed");
  expect(plannerGenerateResult.details.status).toBe("passed");
  expect(plannerRankResult.details.status).toBe("passed");
  expect(plannerRankResult.details.rank_result.source_candidate_package_id).toBe(sourceCandidatePackage.candidate_package_id);
  const plannerPatientRefs = sourceCandidatePackage.candidates.flatMap((candidate) => [...candidate.patient_evidence_refs]);
  if (scenario === "actionable") expect(plannerPatientRefs).toContain(DERIVED_ALIAS);
  expect(plannerPatientRefs).not.toContain(LEGACY_CITATION);
  expect(plannerPatientRefs).not.toContain(caseEvidence.canonical_id);
  expect(plannerPatientRefs).not.toContain(`case_event/${caseEvidence.source_authority}/${caseEvidence.canonical_id}`);

  const clinicalTools = clinicalApi.createClinicalSafetyReviewTools({
    trustedRuntimeClock: () => PIPELINE_TIME,
    trustedCandidatePackageResolver(input: any) {
      observeBinding("clinical-candidate", input.binding);
      assertOpaqueRef(input.candidate_package_ref);
      const candidatePackage = sourcePackages.get(input.candidate_package_ref);
      if (!candidatePackage) throw new Error("clinical_candidate_package_missing");
      return structuredClone(candidatePackage);
    },
    async trustedSafetyReviewInputResolver(input: any) {
      observeBinding("clinical-input", input.binding);
      assertOpaqueRef(input.locked_snapshot_ref);
      assertOpaqueRef(input.evidence_bundle_ref);
      const resolvedLocked = await snapshotStore.getLocked({ snapshot_id: binding.snapshot_id });
      const resolvedEvidence = await resolveEvidenceForConsumer("clinical", input.evidence_bundle_ref);
      if (!resolvedLocked || !resolvedEvidence) throw new Error("clinical_inputs_missing");
      return { locked_snapshot: resolvedLocked, evidence_bundle: resolvedEvidence };
    },
    trustedSafetyFeedbackStore: safetyFeedbackStore,
    trustedSafetyReviewStore: safetyReviewStore,
  });
  const siteCheckTool = toolFrom(clinicalTools, EXPECTED_ORDER[8]);
  const siteCheckResult = await siteCheckTool.execute(`site-check-${scenario}`, {
    binding,
    candidate_package_ref: sourceCandidatePackageRef,
    locked_snapshot_ref: lockedSnapshotRef,
    evidence_bundle_ref: evidenceBundleRef,
  });
  observedOrder.push(siteCheckTool.name);

  expect(siteCheckResult.terminate).toBeUndefined();
  const safetyFeedbackRef = expectString(siteCheckResult.details.safety_feedback_ref, "safety_feedback_ref");
  const safetyReviewRef = expectString(siteCheckResult.details.safety_review_ref, "safety_review_ref");
  const feedbackReadback = safetyFeedbackStore.resolve({ safety_feedback_ref: safetyFeedbackRef, source_candidate_package_id: sourceCandidatePackage.candidate_package_id, binding });
  const attestationReadback = safetyReviewStore.resolveSourceSafetyReviewAttestationV1({ safety_review_ref: safetyReviewRef, safety_feedback_ref: safetyFeedbackRef, binding });
  expect(attestationReadback.safety_feedback_ref).toBe(safetyFeedbackRef);
  expect(attestationReadback.source_candidate_package_id).toBe(sourceCandidatePackage.candidate_package_id);

  const plannerReviseTool = toolFrom(plannerTools, EXPECTED_ORDER[9]);
  const plannerReviseResult = await plannerReviseTool.execute(`planner-revise-${scenario}`, { binding, candidate_package_ref: sourceCandidatePackageRef, safety_feedback_ref: safetyFeedbackRef });
  observedOrder.push(plannerReviseTool.name);

  expect(plannerReviseResult.details.status).toBe("passed");
  const revisedCandidatePackageRef = expectString(plannerReviseResult.details.candidate_package_ref, "revised_candidate_package_ref");
  const revisedCandidatePackage = plannerReviseResult.details.candidate_package as CandidatePackageV1;
  const revisionReadback = revision.store.resolve({ candidate_package_ref: revisedCandidatePackageRef, binding });
  expect(revisionReadback).toEqual(revisedCandidatePackage);
  expect(revisionReadback.revision_number).toBe(1);
  expect(revisionReadback.supersedes_package_id).toBe(sourceCandidatePackage.candidate_package_id);
  expect(revisionReadback.revision_metadata?.source_safety_review_id).toBe(feedbackReadback.safety_feedback.safety_review_id);

  const finalLineageResolver = {
    resolveFinalVerifierLineageV1(input: any): FinalVerifierLineageResolutionV1 {
      observeBinding("final-lineage", input.binding);
      assertOpaqueRef(input.candidate_package_ref);
      assertOpaqueRef(input.safety_review_ref);
      assertOpaqueRef(input.safety_feedback_ref);
      const currentPackage = revision.store.resolve({ candidate_package_ref: input.candidate_package_ref, binding });
      if (currentPackage.package_digest !== input.expected_current_candidate_package_digest) throw new Error("current_package_digest_mismatch");
      const sourceRef = `candidate_package/${currentPackage.revision_metadata?.source_candidate_package_id}`;
      const sourcePackage = sourcePackages.get(sourceRef);
      if (!sourcePackage) throw new Error("source_candidate_package_missing");
      const feedback = safetyFeedbackStore.resolve({ safety_feedback_ref: input.safety_feedback_ref, source_candidate_package_id: sourcePackage.candidate_package_id, binding });
      const attestation = safetyReviewStore.resolveSourceSafetyReviewAttestationV1({ safety_review_ref: input.safety_review_ref, safety_feedback_ref: input.safety_feedback_ref, binding });
      expect(feedback.safety_feedback.safety_review_id).toBe(attestation.safety_review_id);
      return {
        current_package: currentPackage,
        source_package: structuredClone(sourcePackage),
        source_safety_attestation: attestation,
        lineage_attestation: {
          schema_version: FINAL_VERIFIER_LINEAGE_ATTESTATION_SCHEMA_VERSION_V1,
          binding_digest: sha256DigestCanonicalJsonV1(binding),
          requested_candidate_package_ref: input.candidate_package_ref,
          expected_current_candidate_package_digest: input.expected_current_candidate_package_digest,
          resolved_current_candidate_package_id: currentPackage.candidate_package_id,
          resolved_current_candidate_package_digest: currentPackage.package_digest,
          source_safety_review_ref: input.safety_review_ref,
          source_safety_review_id: attestation.safety_review_id,
          source_safety_feedback_ref: input.safety_feedback_ref,
          source_safety_attestation_digest: computeSourceSafetyAttestationDigestV1(attestation),
          source_safety_policy_version: attestation.safety_policy_version,
          source_candidate_package_id: sourcePackage.candidate_package_id,
          source_candidate_package_digest: sourcePackage.package_digest,
          resolver_attestation: {
            resolved_by: "trusted_host",
            resolver_id: "g018_full_pipeline_lineage_store.v1",
            requested_candidate_package_ref: input.candidate_package_ref,
            requested_safety_review_ref: input.safety_review_ref,
            resolved_at: PIPELINE_TIME,
          },
        },
      };
    },
  };
  const candidatePackageLineageResolver: CandidatePackageLineageResolverV1 = {
    resolveCandidatePackageLineageV1(input) {
      assertOpaqueRef(input.candidate_package_ref);
      const candidatePackage = revision.store.resolve({ candidate_package_ref: input.candidate_package_ref, binding });
      if (candidatePackage.package_digest !== input.expected_candidate_package_digest) throw new Error("builder_candidate_digest_mismatch");
      return {
        package: candidatePackage,
        lineage: {
          candidate_package_id: candidatePackage.candidate_package_id,
          candidate_package_digest: candidatePackage.package_digest,
          resolver_attestation: { resolved_by: "trusted_host", resolver_id: "g018_revision_store.v1" },
        },
      };
    },
  };
  const finalCoreOptions: FinalVerifierCoreOptions = {
    finalVerifierLineageResolver: finalLineageResolver,
    lockedSnapshotResolver: {
      async resolveLockedSnapshotV1(input) {
        observeBinding("final-snapshot", input.binding);
        assertOpaqueRef(input.locked_snapshot_ref);
        const snapshot = await snapshotStore.getLocked({ snapshot_id: binding.snapshot_id });
        if (!snapshot) throw new Error("final_locked_snapshot_missing");
        return { snapshot, snapshot_id: snapshot.snapshot_id, snapshot_digest: snapshot.snapshot_digest };
      },
    },
    evidenceBundleResolver: {
      async resolveEvidenceBundleV1(input) {
        observeBinding("final-evidence", input.binding);
        const artifact = await resolveEvidenceForConsumer("final-verifier", input.evidence_bundle_ref);
        expect(artifact).toEqual(persistedEvidenceArtifact);
        return deriveResolvedEvidenceBundleV1({ binding, artifact, requested_evidence_bundle_ref: input.evidence_bundle_ref, resolved_at: PIPELINE_TIME, resolver_id: "g018_evidence_store.v1" });
      },
    },
    safetyFeedbackResolver(input) {
      observeBinding("final-feedback", input.binding);
      assertOpaqueRef(input.safety_feedback_ref);
      return safetyFeedbackStore.resolve(input);
    },
    finalVerificationStore,
  };
  const [finalVerifyTool, finalBuildPackageTool] = createFinalVerifierTools({
    trustedResolvers: finalCoreOptions,
    trustedPackageBuilder: { finalVerificationStore, candidatePackageLineageResolver, packageStore: finalPackageStore },
  });
  if (!finalVerifyTool || !finalBuildPackageTool) throw new Error("final_verifier_tools_missing");
  expect(finalVerifyTool.name).toBe(EXPECTED_ORDER[10]);
  expect(finalBuildPackageTool.name).toBe(EXPECTED_ORDER[11]);

  const finalVerifyResult = await finalVerifyTool.execute(`final-verify-${scenario}`, {
    binding,
    candidate_package_ref: revisedCandidatePackageRef,
    candidate_package_digest: revisionReadback.package_digest,
    locked_snapshot_ref: lockedSnapshotRef,
    evidence_bundle_ref: evidenceBundleRef,
    safety_review_ref: safetyReviewRef,
    safety_feedback_ref: safetyFeedbackRef,
  });
  observedOrder.push(finalVerifyTool.name);

  expect(finalVerifyResult.terminate).toBeUndefined();
  expect(finalVerifyResult.details.execution_status, JSON.stringify({ finalVerifyResult, candidates: revisionReadback.candidates.map((candidate) => ({ candidate_id: candidate.candidate_id, category: candidate.candidate_category, has_action: candidate.action !== undefined })) })).toBe("passed");
  const finalVerificationRef = expectString(finalVerifyResult.details.final_verification_ref, "final_verification_ref");
  const finalVerificationReadback = await finalVerificationStore.resolveFinalVerificationArtifactV1(finalVerificationRef);
  const finalBuildPackageResult = await finalBuildPackageTool.execute(`final-build-${scenario}`, { binding, final_verification_ref: finalVerificationRef });
  observedOrder.push(finalBuildPackageTool.name);

  const packageRef = expectString(finalBuildPackageResult.details.package_ref, "package_ref");
  const packageReadback = await finalPackageStore.resolveFinalVerifierPackageV1(packageRef);
  expect(capturedPackageDraft).toBeDefined();
  if (!capturedPackageDraft) throw new Error("captured_package_draft_missing");
  expect(finalVerifierPackageSemanticDraftV1(packageReadback)).toEqual(capturedPackageDraft);
  expect(packageReadback.package_ref).toBe(finalBuildPackageResult.details.package_ref);
  expect(packageReadback.package_digest).toBe(finalBuildPackageResult.details.package_digest);
  expect(packageReadback.package_kind).toBe(finalBuildPackageResult.details.package_kind);
  expect(packageReadback.source_final_verification_ref).toBe(finalBuildPackageResult.details.source_final_verification_ref);
  expect(packageReadback.source_final_verification_digest).toBe(finalBuildPackageResult.details.source_final_verification_digest);
  expect(capturedPackageDraft.source_final_verification_ref).toBe(finalVerificationReadback.final_verification_ref);
  expect(capturedPackageDraft.source_final_verification_digest).toBe(finalVerificationReadback.final_verification_digest);
  expect(packageReadback.source_final_verification_ref).toBe(finalVerificationReadback.final_verification_ref);
  expect(packageReadback.source_final_verification_digest).toBe(finalVerificationReadback.final_verification_digest);

  if (scenario === "missing") {
    const expectedMissingInformation = revisionReadback.candidates.flatMap((candidate) => candidate.missing_information ?? []);
    expect(packageReadback.package_kind).toBe("NeedMoreInformation");
    expect(capturedPackageDraft.package_kind).toBe("NeedMoreInformation");
    if (packageReadback.package_kind !== "NeedMoreInformation" || capturedPackageDraft.package_kind !== "NeedMoreInformation") throw new Error("need_more_information_package_expected");
    expect(packageReadback.missing_information).toEqual(capturedPackageDraft.missing_information);
    expect(packageReadback.missing_information).toEqual(expectedMissingInformation);
    expect(packageReadback.missing_information.length).toBeGreaterThan(0);
  } else if (scenario === "actionable") {
    const candidatesById = new Map(revisionReadback.candidates.map((candidate) => [candidate.candidate_id, candidate]));
    const expectedRecommendationItems = finalVerificationReadback.display_candidate_ids.map((candidateId) => {
      const candidate = candidatesById.get(candidateId);
      if (!candidate) throw new Error(`display_candidate_missing:${candidateId}`);
      return {
        candidate_id: candidate.candidate_id,
        action: structuredClone(candidate.action),
        patient_evidence_refs: [...candidate.patient_evidence_refs],
        knowledge_evidence_refs: candidate.knowledge_supports.map((support) => support.evidence_ref),
      };
    });
    expect(packageReadback.package_kind).toBe("Recommendation");
    expect(capturedPackageDraft.package_kind).toBe("Recommendation");
    if (packageReadback.package_kind !== "Recommendation" || capturedPackageDraft.package_kind !== "Recommendation") throw new Error("recommendation_package_expected");
    expect(packageReadback.recommendation_items).toEqual(capturedPackageDraft.recommendation_items);
    expect(packageReadback.recommendation_items).toEqual(expectedRecommendationItems);
    expect(packageReadback.recommendation_items.map((item) => item.candidate_id)).toEqual(finalVerificationReadback.display_candidate_ids);
    expect(packageReadback.recommendation_items).toHaveLength(finalVerificationReadback.display_candidate_ids.length);
  } else if (scenario === "guideline-conflict") {
    expect(finalVerificationReadback.reason_codes).toEqual(["planner_governed_claim_conflict_v1"]);
    expect(packageReadback.package_kind).toBe("ConflictEvidence");
    expect(capturedPackageDraft.package_kind).toBe("ConflictEvidence");
    if (packageReadback.package_kind !== "ConflictEvidence" || capturedPackageDraft.package_kind !== "ConflictEvidence") throw new Error("conflict_evidence_package_expected");
    expect(packageReadback.conflict_reason_codes).toEqual(["planner_governed_claim_conflict_v1"]);
  } else {
    expect(packageReadback.package_kind).toBe("Abstention");
    expect(capturedPackageDraft.package_kind).toBe("Abstention");
    if (packageReadback.package_kind !== "Abstention" || capturedPackageDraft.package_kind !== "Abstention") throw new Error("abstention_package_expected");
    expect(packageReadback.abstention_reason).toBe(capturedPackageDraft.abstention_reason);
    expect(packageReadback.abstention_reason).toBe("reference_only");
  }

  expect(evidenceResolverObservations.map((observation) => observation.stage)).toEqual(["planner", "clinical", "final-verifier"]);
  for (const observation of evidenceResolverObservations) {
    expect(observation.evidence_bundle_ref).toBe(evidenceBundleRef);
    expect(canonicalizeJsonV1(observation.artifact)).toBe(persistedEvidenceBody);
  }

  const safetyFeedbackSentinel = feedbackReadback.safety_feedback_digest;
  const safetyAttestationSentinel = attestationReadback.safety_review_ref;
  const revisionSentinel = revisionReadback.candidate_package_id;
  expect(new Set([CASE_SOURCE_SENTINEL, GOVERNED_KNOWLEDGE_SENTINEL, safetyFeedbackSentinel, safetyAttestationSentinel, revisionSentinel]).size).toBe(5);
  expect(persistedEvidenceBody).toContain(CASE_SOURCE_SENTINEL);
  expect(persistedEvidenceBody).toContain(GOVERNED_KNOWLEDGE_SENTINEL);
  expect(JSON.stringify(feedbackReadback)).toContain(safetyFeedbackSentinel);
  expect(JSON.stringify(attestationReadback)).toContain(safetyAttestationSentinel);
  expect(JSON.stringify(revisionReadback)).toContain(revisionSentinel);
  const finalVerifyVisibleSurface = JSON.stringify({ content: finalVerifyResult.content, details: finalVerifyResult.details });
  const finalBuildPackageVisibleSurface = JSON.stringify({ content: finalBuildPackageResult.content, details: finalBuildPackageResult.details });
  for (const sentinel of [CASE_SOURCE_SENTINEL, GOVERNED_KNOWLEDGE_SENTINEL, safetyFeedbackSentinel, safetyAttestationSentinel, revisionSentinel]) {
    expect(finalVerifyVisibleSurface).not.toContain(sentinel);
    expect(finalBuildPackageVisibleSurface).not.toContain(sentinel);
  }
  expect(observedOrder).toEqual(EXPECTED_ORDER);
  expect(networkOrPathFallbackCalls).toBe(0);
  expect(new Set(bindingObservations.map((item) => item.snapshot_digest))).toEqual(new Set([binding.snapshot_digest]));
  expect(new Set(bindingObservations.map((item) => item.evidence_bundle_digest))).toEqual(new Set([binding.evidence_bundle_digest]));
  expect(finalVerifyVisibleSurface).not.toMatch(/Medication reconciliation review|ATC B01A|patient-g018/i);

  return {
    observedOrder,
    sourceCandidatePackage,
    feedbackReadback,
    attestationReadback,
    revisionReadback,
    finalVerificationReadback,
    capturedPackageDraft,
    finalVerifyResult,
    finalBuildPackageResult,
    packageReadback,
  };
}

describe("G018 exact full-pipeline no-network E2E", () => {
  it("G018-NORESTAMP proves stale post-persistence mutation rejection and builds exact Recommendation", async () => {
    const result = await runFullPipeline("actionable");
    const readyIds = result.sourceCandidatePackage.readiness_buckets.ready_for_safety_review;
    expect(readyIds).toHaveLength(1);
    expect(result.feedbackReadback.safety_feedback.decisions).toEqual([{ candidate_id: readyIds[0], decision: "allow", severity: "low", reason_codes: ["no_safety_findings"] }]);
    expect(result.finalVerifyResult.details).toMatchObject({ execution_status: "passed", decision: "allow_display", display_allowed: true });
    expect(result.finalVerifyResult.content).toEqual([{ type: "text", text: "[FINAL VERIFICATION] display_allowed=true" }]);
    expect(result.finalBuildPackageResult.details).toMatchObject({ execution_status: "passed", package_kind: "Recommendation", display_allowed: true });
    expect(result.packageReadback.package_kind).toBe("Recommendation");
  });

  it.each([
    { scenario: "reference-only" as const, expectedKind: "Abstention" as const },
    { scenario: "missing" as const, expectedKind: "NeedMoreInformation" as const },
    { scenario: "guideline-conflict" as const, expectedKind: "ConflictEvidence" as const },
  ])("persists canonical empty feedback and maps $scenario to $expectedKind", async ({ scenario, expectedKind }) => {
    const result = await runFullPipeline(scenario);
    expect(result.sourceCandidatePackage.readiness_buckets.ready_for_safety_review).toEqual([]);
    if (scenario === "reference-only") expect(result.sourceCandidatePackage.readiness_buckets.reference_only.length).toBeGreaterThan(0);
    else if (scenario === "missing") expect(result.sourceCandidatePackage.readiness_buckets.blocked_by_missing_information.length).toBeGreaterThan(0);
    else {
      expect(result.sourceCandidatePackage.readiness_buckets.abstain.length).toBeGreaterThan(0);
      expect(result.sourceCandidatePackage.candidates.some((candidate) =>
        candidate.missing_information.includes("canonical_matcher_recomputed_from_planner_context")
        && candidate.missing_information.includes("claim_conflicts_with_binding_or_patient_predicates"),
      )).toBe(true);
    }
    expect(result.feedbackReadback.safety_feedback.decisions).toEqual([]);
    expect(result.finalVerifyResult.details).toMatchObject({ execution_status: "passed", decision: "abstain", display_allowed: false });
    if (scenario === "guideline-conflict") expect(result.finalVerifyResult.details.reason_codes).toEqual(["planner_governed_claim_conflict_v1"]);
    expect(result.finalVerifyResult.content).toEqual([{ type: "text", text: "[FINAL VERIFICATION] display_allowed=false" }]);
    expect(result.finalBuildPackageResult.details).toMatchObject({ execution_status: "passed", package_kind: expectedKind, display_allowed: false });
    expect(result.packageReadback.package_kind).toBe(expectedKind);
    if (result.packageReadback.package_kind === "NeedMoreInformation") expect(result.packageReadback.missing_information.length).toBeGreaterThan(0);
  });
});
