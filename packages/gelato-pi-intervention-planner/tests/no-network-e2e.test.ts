import { describe, expect, it } from "vitest";
import {
  KNOWLEDGE_CONTEXT_ARTIFACT_SCHEMA_VERSION_V1,
  KNOWLEDGE_CONTEXT_AUDIENCE_V1,
  KNOWLEDGE_CONTEXT_ISSUER_V1,
  KNOWLEDGE_CONTEXT_LIMITS_POLICY_V1,
  KNOWLEDGE_CONTEXT_PRODUCER_V1,
  SUPPORTED_KNOWLEDGE_POLICY_VERSION_V1,
  SUPPORTED_RETRACTION_POLICY_VERSION_V1,
  computeSafetyFeedbackDigestV1,
  sha256DigestCanonicalJsonV1,
  validateCandidatePackageCanonicalIdentityV1,
  type CandidatePackageV1,
  type EvidenceBundleArtifactV1,
  type EvidenceBundleContainerV2,
  type EvidenceBundleRefV1,
  type KnowledgeContextArtifactV1,
  type KnowledgeContextScopeV1,
  type PlannerContextV1,
  type PlannerRunBindingV1,
  type SafetyCandidateDecisionV1,
  type SafetyFeedbackV1,
  type StrictEvidenceBundleInputV1,
} from "@gelato/schemas";
import { createEvidenceTools } from "../../gelato-pi-evidence/src/tools/evidence-tools.ts";
import { createInMemoryEvidenceBundleArtifactStoreV1 } from "../../gelato-pi-evidence/src/stores/in-memory-evidence-bundle-artifact-store.ts";
import type { TrustedKnowledgeContextResolverV1 } from "../../gelato-pi-evidence/src/artifacts/knowledge-context-consumer.ts";
import { createKnowledgeWarehouseTools } from "../../gelato-pi-knowledge-warehouse/src/tools/knowledge-warehouse-tools.ts";
import { FIXTURE_REFERENCE_DATE, makeFixtureFreshness } from "../../gelato-pi-knowledge-warehouse/src/fixture-freshness.ts";
import { createPatientStateTools } from "../../gelato-pi-patient-state/src/tools/patient-state-tools.ts";
import { InMemorySnapshotStore } from "../../gelato-pi-patient-state/src/stores/snapshot-store.ts";
import type { LockedPatientStateSnapshot } from "../../gelato-pi-patient-state/src/types.ts";
import {
  InMemoryKnowledgeContextArtifactStoreV1,
  MemoryKnowledgeContextAuditSinkV1,
  type KnowledgeContextRuntimeContextV1 as AgentKnowledgeContextRuntimeContextV1,
} from "../../../pi-agent/src/gelato/knowledge-context-artifact-store.ts";
import {
  createKnowledgeContextResolverFactoryV1,
  createStaticKnowledgeContextRuntimeContextProviderV1,
} from "../../../pi-agent/src/gelato/knowledge-context-resolver-factory.ts";
import {
  createInterventionPlannerTools,
  type InterventionPlannerToolOptions,
  type TrustedRevisionStorePutArgs,
} from "../src/tools/intervention-planner-tools.ts";

const CASE_ID = "synthetic_case_0001";
const PATIENT_ID = "patient-goal3-e2e";
const RUN_ID = "run-goal3-e2e";
const KNOWLEDGE_CONTEXT_REF = "kwctx_v1_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq";
const NOW = "2026-06-22T08:01:00Z";
const ISSUED_AT = "2026-06-22T08:00:30Z";
const EXPIRES_AT = "2026-06-22T08:05:30Z";
const HMAC_KEY_ID = "test_key";
const HMAC_KEY = "test_secret";
const LOOKUP_KEY = "lookup_secret";
const FIXED_PLANNER_TIME = "2026-06-25T00:00:00.000Z";

function toolFrom<T extends { name: string }>(tools: T[], name: string): T {
  const found = tools.find((tool) => tool.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

function claimPayload(kind: "actionable" | "missing" = "actionable") {
  const predicate = kind === "missing"
    ? { kind: "biomarker_equals", biomarker_code: "KRAS", expected_value: "mutated" }
    : { kind: "biomarker_equals", biomarker_code: "ATC_L3", expected_value: "B01A" };
  return {
    claim_id: kind === "missing" ? "claim-kras-review" : "claim-atc-review",
    knowledge_source_type: "guideline",
    claim_type: "diagnostic_followup",
    action_payload: { kind: "diagnostic_test", test_code: "medication_reconciliation_review", test_name: "Medication reconciliation review" },
    applicability_conditions: [],
    exclusion_conditions: [],
    required_predicates: [predicate],
    region: "US",
    source_version: "v1",
    upstream_evidence_role: "can_drive_recommendation",
    planner_claim_role: "candidate_support",
    allowed_uses: ["candidate_generation"],
    canonical_citation: kind === "missing" ? "Fixture guideline KRAS review v1" : "Fixture guideline ATC review v1",
  };
}

function structuredWarehouseItem(args: { scenario: "actionable" | "missing" | "reference-only" }) {
  const claim = claimPayload(args.scenario === "missing" ? "missing" : "actionable");
  return {
    entry_id: `goal3_${args.scenario.replace("-", "_")}`,
    source_id: `source_goal3_${args.scenario.replace("-", "_")}`,
    content: JSON.stringify({ governed_clinical_claim: claim }),
    citation: `fixture:goal3/${args.scenario}`,
    source_type: "structured_rule",
    trust_tier: "curated",
    privacy_class: "public",
    evidence_role: args.scenario === "reference-only" ? "reference_only" : "can_drive_recommendation",
    representation: "structured",
    region: "US",
    validity: "active",
    freshness: makeFixtureFreshness(FIXTURE_REFERENCE_DATE),
  };
}

function knowledgeContextScope(): KnowledgeContextScopeV1 {
  return {
    kind: "single_tenant_case",
    deployment_id: "dep_1",
    run_id: RUN_ID,
    case_id: CASE_ID,
    stage: "cip",
  };
}

function knowledgeContextRuntime(): AgentKnowledgeContextRuntimeContextV1 {
  return {
    deployment_id: "dep_1",
    run_id: RUN_ID,
    case_id: CASE_ID,
    stage: "cip",
    policy_version: SUPPORTED_KNOWLEDGE_POLICY_VERSION_V1,
    now: NOW,
  };
}

function artifactBody(items: StrictEvidenceBundleInputV1[]): Omit<KnowledgeContextArtifactV1, "digest" | "authenticity"> {
  return {
    schema_version: KNOWLEDGE_CONTEXT_ARTIFACT_SCHEMA_VERSION_V1,
    producer: KNOWLEDGE_CONTEXT_PRODUCER_V1,
    issuer: KNOWLEDGE_CONTEXT_ISSUER_V1,
    audience: KNOWLEDGE_CONTEXT_AUDIENCE_V1,
    scope: knowledgeContextScope(),
    policy_version: SUPPORTED_KNOWLEDGE_POLICY_VERSION_V1,
    governance_checked_at: "2026-06-22T08:00:00Z",
    governance_epoch: "epoch_1",
    retraction_policy_version: SUPPORTED_RETRACTION_POLICY_VERSION_V1,
    issued_at: ISSUED_AT,
    expires_at: EXPIRES_AT,
    replay: { mode: "idempotent", idempotency_key: `goal3_${items.map((item) => item.entry_id).join("_")}` },
    limits_policy: KNOWLEDGE_CONTEXT_LIMITS_POLICY_V1,
    items,
    warning_codes: [],
  };
}

async function warehouseGovernedItems(scenario: "actionable" | "missing" | "reference-only"): Promise<StrictEvidenceBundleInputV1[]> {
  const tools = createKnowledgeWarehouseTools({ referenceDate: FIXTURE_REFERENCE_DATE });
  const result = await toolFrom(tools, "pi_knowledge_warehouse.build_context").execute(`kw-${scenario}`, {
    query: "ATC B01A medication planning context",
    structured_items: [structuredWarehouseItem({ scenario })],
  } as never);
  expect(result.details.status).toBe("passed");
  expect(result.details.governed_items).toHaveLength(1);
  return result.details.governed_items as StrictEvidenceBundleInputV1[];
}

async function issueKnowledgeContext(items: StrictEvidenceBundleInputV1[]) {
  const auditSink = new MemoryKnowledgeContextAuditSinkV1();
  const store = new InMemoryKnowledgeContextArtifactStoreV1({
    signingKeyId: HMAC_KEY_ID,
    hmacKeys: { [HMAC_KEY_ID]: HMAC_KEY },
    lookupKey: LOOKUP_KEY,
    auditSink,
    now: () => NOW,
  });
  const issued = await store.issueArtifact({ artifact: artifactBody(items), ref: KNOWLEDGE_CONTEXT_REF, now: ISSUED_AT });
  const runtimeContext = knowledgeContextRuntime();
  const resolver = createKnowledgeContextResolverFactoryV1({
    artifactStore: store,
    runtimeContextProvider: createStaticKnowledgeContextRuntimeContextProviderV1(runtimeContext),
  }) as TrustedKnowledgeContextResolverV1;
  return { auditSink, issued, resolver, runtimeContext };
}

async function buildEvidenceBundle(scenario: "actionable" | "missing" | "reference-only") {
  const governedItems = await warehouseGovernedItems(scenario);
  const { resolver, runtimeContext } = await issueKnowledgeContext(governedItems);
  const artifactStore = createInMemoryEvidenceBundleArtifactStoreV1();
  const evidenceTools = createEvidenceTools({
    knowledgeContextResolver: resolver,
    knowledgeContextRuntimeContext: runtimeContext,
    evidenceBundleArtifactStore: artifactStore,
  });
  const result = await toolFrom(evidenceTools, "pi_evidence.build_evidence_bundle").execute(`evidence-${scenario}`, {
    query: "ATC B01A medication planning context",
    knowledge_context_ref: KNOWLEDGE_CONTEXT_REF,
    case_id: CASE_ID,
    case_domains: ["medication"],
    policy_mode: "model_facing",
  } as never);
  expect(result.details.status).toBe("passed");
  expect(result.details.evidence_bundle_ref).toMatch(/^evbundle_v1_/);
  expect(JSON.stringify(result)).not.toContain(KNOWLEDGE_CONTEXT_REF);
  const evidenceBundleRef = result.details.evidence_bundle_ref as EvidenceBundleRefV1;
  const artifact = await artifactStore.resolve(evidenceBundleRef);
  expect(artifact).toBeDefined();
  if (!artifact) throw new Error("persisted_evidence_bundle_missing");
  expect(artifact.evidence_bundle_ref).toBe(evidenceBundleRef);
  return { result, artifactStore, artifact };
}

async function lockPatientState(evidenceBundleResult: Awaited<ReturnType<typeof buildEvidenceBundle>>) {
  const snapshotStore = new InMemorySnapshotStore();
  const patientTools = createPatientStateTools({ snapshotStore });
  const build = await toolFrom(patientTools, "pi_patient_state.build_snapshot").execute("patient-state-build", {
    patient_id: PATIENT_ID,
    landmark_time: "T0",
    evidence_bundle: {
      details: {
        status: "passed",
        items: evidenceBundleResult.result.details.items,
        warnings: evidenceBundleResult.result.details.warnings,
      },
    },
  } as never);
  expect(build.details.status).toBe("passed");
  const validate = await toolFrom(patientTools, "pi_patient_state.validate_snapshot").execute("patient-state-validate", {
    snapshot: build.details.state,
  } as never);
  expect(validate.details.validation?.valid).toBe(true);
  expect(validate.details.validation?.lock_ready).toBe(true);
  const lock = await toolFrom(patientTools, "pi_patient_state.lock_snapshot").execute("patient-state-lock", {
    snapshot: build.details.state,
    validation: validate.details.validation,
  } as never);
  expect(lock.details.status).toBe("passed");
  const locked = lock.details.state as LockedPatientStateSnapshot;
  expect(locked.locked).toBe(true);
  expect(locked.snapshot_digest).toMatch(/^sha256:/);
  return { snapshotStore, locked };
}

function bindingFor(locked: LockedPatientStateSnapshot, evidenceBundle: EvidenceBundleArtifactV1<EvidenceBundleContainerV2>, scenario: string): PlannerRunBindingV1 {
  return {
    run_id: `${RUN_ID}-${scenario}`,
    case_id: CASE_ID,
    patient_id: locked.patient_id,
    snapshot_id: locked.snapshot_id,
    snapshot_digest: locked.snapshot_digest,
    evidence_bundle_id: evidenceBundle.evidence_bundle_id,
    evidence_bundle_digest: evidenceBundle.evidence_bundle_digest,
    objective_id: `objective-${scenario}`,
    objective_type: "intervention_planning",
    objective_digest: sha256DigestCanonicalJsonV1({ objective: "goal3 no-network e2e", scenario }),
    treatment_region: "US",
    practice_region: "US",
    patient_state_schema_version: "patient_state.v1",
    evidence_policy_version: "evidence_policy.v1",
  };
}

function createPlannerHost(args: {
  snapshotStore: InMemorySnapshotStore;
  locked: LockedPatientStateSnapshot;
  evidenceBundle: EvidenceBundleArtifactV1<EvidenceBundleContainerV2>;
  binding: PlannerRunBindingV1;
}, overrides: Partial<InterventionPlannerToolOptions> = {}) {
  const contextByRef = new Map<string, PlannerContextV1>();
  const packageByRef = new Map<string, CandidatePackageV1>();
  const feedbackByRef = new Map<string, { safety_feedback: SafetyFeedbackV1; safety_feedback_digest: string }>();
  const revisionByKey = new Map<string, { fingerprint: string; candidate_package: CandidatePackageV1; candidate_package_ref: string }>();
  const lockedSnapshotRef = `locked_snapshot/${args.locked.snapshot_id}`;
  const tools = createInterventionPlannerTools({
    trustedRuntimeClock: () => FIXED_PLANNER_TIME,
    async trustedPlannerInputResolver(input) {
      if (input.locked_snapshot_ref !== lockedSnapshotRef) throw new Error("locked_snapshot_ref_mismatch");
      if (input.evidence_bundle_ref !== args.evidenceBundle.evidence_bundle_ref) throw new Error("evidence_bundle_ref_mismatch");
      const locked = await args.snapshotStore.getLocked({ snapshot_id: input.binding.snapshot_id });
      if (!locked) throw new Error("locked_snapshot_missing");
      return {
        binding: input.binding,
        locked_snapshot: locked,
        evidence_bundle: args.evidenceBundle,
        resolver_attestation: {
          snapshot_ref: input.locked_snapshot_ref,
          evidence_bundle_ref: args.evidenceBundle.evidence_bundle_ref,
          snapshot_digest: input.binding.snapshot_digest,
          evidence_bundle_digest: input.binding.evidence_bundle_digest,
          resolved_by: "trusted_host",
        },
      };
    },
    trustedPlannerContextStore: {
      put(context) {
        const ref = `planner_context/${context.planner_context_id}`;
        contextByRef.set(ref, context);
        return ref;
      },
      resolve(input) {
        const context = contextByRef.get(input.planner_context_ref);
        if (!context) throw new Error("planner_context_ref_not_found");
        return context;
      },
    },
    trustedCandidatePackageStore: {
      put(candidatePackage) {
        expect(validateCandidatePackageCanonicalIdentityV1(candidatePackage).ok).toBe(true);
        const ref = `candidate_package/${candidatePackage.candidate_package_id}`;
        packageByRef.set(ref, candidatePackage);
        return ref;
      },
      resolve(input) {
        const pkg = packageByRef.get(input.candidate_package_ref);
        if (!pkg) throw new Error("candidate_package_ref_not_found");
        return pkg;
      },
    },
    trustedSafetyFeedbackStore: {
      resolve(input) {
        const resolved = feedbackByRef.get(input.safety_feedback_ref);
        if (!resolved) throw new Error("safety_feedback_ref_not_found");
        if (resolved.safety_feedback.source_candidate_package_id !== input.source_candidate_package_id) throw new Error("safety_feedback_source_package_mismatch");
        return resolved;
      },
    },
    trustedRevisionStore: {
      putIfAbsent(input: TrustedRevisionStorePutArgs) {
        const existing = revisionByKey.get(input.idempotency_key);
        if (!existing) {
          const candidate_package_ref = `revision_package/${input.candidate_package.candidate_package_id}`;
          revisionByKey.set(input.idempotency_key, { fingerprint: input.fingerprint, candidate_package: input.candidate_package, candidate_package_ref });
          return { status: "created" as const, candidate_package: input.candidate_package, candidate_package_ref, fingerprint: input.fingerprint };
        }
        if (existing.fingerprint !== input.fingerprint) return { status: "conflict" as const, existing_fingerprint: existing.fingerprint };
        return { status: "replayed" as const, candidate_package: existing.candidate_package, candidate_package_ref: existing.candidate_package_ref, fingerprint: existing.fingerprint };
      },
    },
    expectedSafetyPolicyVersion: "safety_policy.v1",
    revisionPolicyVersion: "planner_safety_revision_policy.v1",
    ...overrides,
  });

  function issueSafetyFeedback(source: CandidatePackageV1, decisions: SafetyCandidateDecisionV1[], safetyReviewId: string) {
    const feedback: SafetyFeedbackV1 = {
      schema_version: "safety_feedback.v1",
      safety_review_id: safetyReviewId,
      source_candidate_package_id: source.candidate_package_id,
      source_candidate_package_digest: source.package_digest,
      snapshot_digest: source.snapshot_digest,
      planner_context_digest: source.planner_context_digest,
      safety_policy_version: "safety_policy.v1",
      decisions,
    };
    const ref = `safety_feedback/${safetyReviewId}`;
    feedbackByRef.set(ref, { safety_feedback: feedback, safety_feedback_digest: computeSafetyFeedbackDigestV1(feedback) });
    return ref;
  }

  return { tools, lockedSnapshotRef, issueSafetyFeedback };
}

async function runPublicPlannerChain(scenario: "actionable" | "missing" | "reference-only") {
  const evidence = await buildEvidenceBundle(scenario);
  const patient = await lockPatientState(evidence);
  const binding = bindingFor(patient.locked, evidence.artifact, scenario);
  const host = createPlannerHost({ ...patient, evidenceBundle: evidence.artifact, binding });
  const buildContext = await toolFrom(host.tools, "pi_intervention_planner.build_context").execute(`planner-context-${scenario}`, {
    locked_snapshot_ref: host.lockedSnapshotRef,
    evidence_bundle_ref: evidence.artifact.evidence_bundle_ref,
    binding,
  } as never);
  expect(buildContext.details.status).toBe("passed");
  const plannerContextRef = buildContext.details.planner_context_ref as string;
  expect(plannerContextRef).toMatch(/^planner_context\//);

  const generated = await toolFrom(host.tools, "pi_intervention_planner.generate_candidates").execute(`generate-${scenario}`, {
    binding,
    planner_context_ref: plannerContextRef,
  } as never);
  expect(generated.details.status).toBe("passed");
  const candidatePackage = generated.details.candidate_package as CandidatePackageV1;
  const candidatePackageRef = generated.details.candidate_package_ref as string;
  expect(validateCandidatePackageCanonicalIdentityV1(candidatePackage).ok).toBe(true);
  expect(candidatePackageRef).toMatch(/^candidate_package\//);

  const ranked = await toolFrom(host.tools, "pi_intervention_planner.rank_candidates").execute(`rank-${scenario}`, {
    binding,
    candidate_package_ref: candidatePackageRef,
  } as never);
  expect(ranked.details.status).toBe("passed");
  expect(ranked.details.rank_result?.source_candidate_package_id).toBe(candidatePackage.candidate_package_id);

  return { evidenceBundle: evidence.artifact, evidenceArtifactStore: evidence.artifactStore, patient, binding, host, candidatePackage, candidatePackageRef, generated, ranked };
}

describe("Goal 3 no-network public chain", () => {
  it("runs warehouse -> evidence -> patient-state -> planner -> safety revision for actionable candidates", async () => {
    const chain = await runPublicPlannerChain("actionable");
    expect(chain.generated.details.planning_outcome).toBe("actionable_candidates");
    expect(chain.candidatePackage.readiness_buckets.ready_for_safety_review).toHaveLength(1);
    const readyId = chain.candidatePackage.readiness_buckets.ready_for_safety_review[0];
    const safetyFeedbackRef = chain.host.issueSafetyFeedback(chain.candidatePackage, [{
      candidate_id: readyId,
      decision: "warn",
      severity: "medium",
      reason_codes: ["monitor_fixture_risk"],
      added_safety_questions: ["Confirm medication reconciliation is clinically appropriate."],
    }], "safety-review-actionable");

    const revised = await toolFrom(chain.host.tools, "pi_intervention_planner.revise_from_safety").execute("revise-actionable", {
      binding: chain.binding,
      candidate_package_ref: chain.candidatePackageRef,
      safety_feedback_ref: safetyFeedbackRef,
    } as never);
    expect(revised.details.status).toBe("passed");
    expect(revised.details.planning_outcome).toBe("actionable_candidates");
    expect(revised.details.reason_codes).toEqual(expect.arrayContaining(["resolver_proven_candidate_package", "resolver_proven_safety_feedback"]));
    expect((revised.details.candidate_package as CandidatePackageV1).revision_metadata?.downgraded_candidate_ids).toEqual([readyId]);
  });

  it("preserves missing-information outcome through resolver-proven revision", async () => {
    const chain = await runPublicPlannerChain("missing");
    expect(chain.generated.details.planning_outcome).toBe("missing_information");
    expect(chain.candidatePackage.readiness_buckets.ready_for_safety_review).toEqual([]);
    expect(chain.candidatePackage.readiness_buckets.blocked_by_missing_information.length).toBeGreaterThan(0);
    const safetyFeedbackRef = chain.host.issueSafetyFeedback(chain.candidatePackage, [], "safety-review-missing");

    const revised = await toolFrom(chain.host.tools, "pi_intervention_planner.revise_from_safety").execute("revise-missing", {
      binding: chain.binding,
      candidate_package_ref: chain.candidatePackageRef,
      safety_feedback_ref: safetyFeedbackRef,
    } as never);
    expect(revised.details.status).toBe("passed");
    expect(revised.details.planning_outcome).toBe("missing_information");
  });

  it("keeps reference-only material non-actionable through resolver-proven revision", async () => {
    const chain = await runPublicPlannerChain("reference-only");
    expect(chain.generated.details.planning_outcome).toBe("reference_only");
    expect(chain.candidatePackage.readiness_buckets.ready_for_safety_review).toEqual([]);
    expect(chain.candidatePackage.readiness_buckets.reference_only.length).toBeGreaterThan(0);
    const safetyFeedbackRef = chain.host.issueSafetyFeedback(chain.candidatePackage, [], "safety-review-reference");

    const revised = await toolFrom(chain.host.tools, "pi_intervention_planner.revise_from_safety").execute("revise-reference", {
      binding: chain.binding,
      candidate_package_ref: chain.candidatePackageRef,
      safety_feedback_ref: safetyFeedbackRef,
    } as never);
    expect(revised.details.status).toBe("passed");
    expect(revised.details.planning_outcome).toBe("reference_only");
    expect((revised.details.candidate_package as CandidatePackageV1).candidates.every((candidate) => candidate.action === undefined)).toBe(true);
  });

  it("fails closed when revision candidate-package or safety-feedback resolver is unavailable", async () => {
    const chain = await runPublicPlannerChain("actionable");
    const readyId = chain.candidatePackage.readiness_buckets.ready_for_safety_review[0];
    const safetyFeedbackRef = chain.host.issueSafetyFeedback(chain.candidatePackage, [{
      candidate_id: readyId,
      decision: "allow",
      severity: "low",
      reason_codes: ["safe_to_continue_fixture_review"],
    }], "safety-review-unavailable");

    const noCandidateResolver = createPlannerHost({
      snapshotStore: chain.patient.snapshotStore,
      locked: chain.patient.locked,
      evidenceBundle: chain.evidenceBundle,
      binding: chain.binding,
    }, {
      trustedCandidatePackageStore: undefined,
      trustedCandidatePackageResolver: undefined,
      trustedSafetyFeedbackStore: undefined,
    });
    const candidateUnavailable = await toolFrom(noCandidateResolver.tools, "pi_intervention_planner.revise_from_safety").execute("revise-no-candidate-resolver", {
      binding: chain.binding,
      candidate_package_ref: chain.candidatePackageRef,
      safety_feedback_ref: safetyFeedbackRef,
    } as never);
    expect(candidateUnavailable.details.status).toBe("unavailable");
    expect(candidateUnavailable.details.reason_codes).toContain("trusted_candidate_package_resolver_unavailable");

    const noSafetyResolver = createInterventionPlannerTools({
      trustedCandidatePackageStore: { resolve: () => chain.candidatePackage },
      trustedRevisionStore: {
        putIfAbsent(input: TrustedRevisionStorePutArgs) {
          return { status: "created" as const, candidate_package: input.candidate_package, fingerprint: input.fingerprint };
        },
      },
    });
    const safetyUnavailable = await toolFrom(noSafetyResolver, "pi_intervention_planner.revise_from_safety").execute("revise-no-safety-resolver", {
      binding: chain.binding,
      candidate_package_ref: chain.candidatePackageRef,
      safety_feedback_ref: safetyFeedbackRef,
    } as never);
    expect(safetyUnavailable.details.status).toBe("unavailable");
    expect(safetyUnavailable.details.reason_codes).toContain("trusted_safety_feedback_resolver_unavailable");
  });
});
