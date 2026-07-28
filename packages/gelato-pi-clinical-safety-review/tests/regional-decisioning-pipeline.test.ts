import { describe, expect, it, vi } from "vitest";
import {
  canonicalizeRegionalFeasibilityContextV1,
  computeSourceSafetyAttestationDigestV1,
  deriveSafetyContextRefV1,
  type CandidatePackageV1,
  type FinalVerifierLineageResolutionV1,
  type RegionalFeasibilityAssessmentV1,
  type SafetyContextArtifactV1,
} from "@gelato/schemas";
import { createClinicalSafetyReviewTools } from "../src/tools/clinical-safety-review-tools.ts";
import { createInMemorySafetyFeedbackStore } from "../src/stores/in-memory-safety-feedback-store.ts";
import { createInMemorySafetyReviewStore } from "../src/stores/in-memory-safety-review-store.ts";
import { createInterventionPlannerTools, type TrustedRevisionStorePutArgs } from "../../gelato-pi-intervention-planner/src/index.ts";
import { createInMemoryFinalVerificationStore } from "../../gelato-pi-final-verifier/src/core.ts";
import { createInMemoryFinalVerifierPackageStore } from "../../gelato-pi-final-verifier/src/package-builder.ts";
import { createFinalVerifierTools } from "../../gelato-pi-final-verifier/src/tools/final-verifier-tools.ts";
import {
  binding,
  candidatePackageFixture,
  candidatePackageLineageResolverFixture,
  coreOptionsFixture,
  lineageResolutionFixture,
  verifyArgs,
} from "../../gelato-pi-final-verifier/tests/fixtures.ts";
import {
  buildCandidatePackage,
  defaultSiteCheckArgs,
  emptySnapshot,
  favorableRegionalAssessment,
  readyCandidateWithAction,
  readyMedicationCandidate,
  safetyContextArtifact,
  siteCheckHarness,
} from "./fixtures.ts";

const CLOCK = () => "2026-06-26T00:00:00.000Z";

function revisionStore() {
  let stored: { fingerprint: string; candidate_package: CandidatePackageV1; candidate_package_ref: string } | undefined;
  return {
    putIfAbsent(input: TrustedRevisionStorePutArgs) {
      if (stored === undefined) {
        stored = { fingerprint: input.fingerprint, candidate_package: input.candidate_package, candidate_package_ref: verifyArgs.candidate_package_ref };
        return { status: "created" as const, ...stored };
      }
      return stored.fingerprint === input.fingerprint
        ? { status: "replayed" as const, ...stored }
        : { status: "conflict" as const };
    },
    read() {
      if (stored === undefined) throw new Error("revision_not_stored");
      return stored;
    },
  };
}

function regionalArtifact(
  source: CandidatePackageV1,
  assessment: RegionalFeasibilityAssessmentV1,
  objective: "regional_proxy_sufficient" | "site_operational_verification_required" = "regional_proxy_sufficient",
): SafetyContextArtifactV1 {
  const base = safetyContextArtifact(source, [assessment]);
  return safetyContextArtifact(source, [assessment], {
    regional_feasibility: canonicalizeRegionalFeasibilityContextV1({
      ...base.regional_feasibility,
      objective_site_requirement: objective,
    }),
  });
}

async function runRegionalRevision(input: {
  readonly assessment: (source: CandidatePackageV1) => RegionalFeasibilityAssessmentV1;
  readonly objective?: "regional_proxy_sufficient" | "site_operational_verification_required";
  readonly snapshot?: Record<string, unknown>;
}) {
  const source = candidatePackageFixture();
  const candidateRef = `candidate_package/${source.candidate_package_id}`;
  const feedbackStore = createInMemorySafetyFeedbackStore();
  const reviewStore = createInMemorySafetyReviewStore();
  const assessment = input.assessment(source);
  const contextArtifact = regionalArtifact(source, assessment, input.objective);
  const [siteCheck] = createClinicalSafetyReviewTools({
    regionalFeasibilityMode: "decisioning_v1",
    safetyPolicyVersion: "safety_policy.v2",
    trustedRuntimeClock: CLOCK,
    trustedCandidatePackageResolver: () => source,
    trustedSafetyReviewInputResolver: () => ({
      locked_snapshot: input.snapshot ?? {
        locked: true, patient_id: binding.patient_id, snapshot_id: binding.snapshot_id,
        snapshot_digest: binding.snapshot_digest, state_version: "state-1", validation_id: "validation-1",
        allergies: [], active_medications: [], biomarkers: [], planned_doses: [],
      },
    }),
    trustedSafetyContextResolver: () => ({
      status: "resolved",
      artifact: contextArtifact,
    }),
    trustedSafetyFeedbackStore: feedbackStore,
    trustedSafetyReviewStore: reviewStore,
  });
  const result = await siteCheck.execute("regional-pipeline-site", {
    binding,
    candidate_package_ref: candidateRef,
    locked_snapshot_ref: verifyArgs.locked_snapshot_ref,
    evidence_bundle_ref: verifyArgs.evidence_bundle_ref,
    safety_context_ref: deriveSafetyContextRefV1(contextArtifact),
  });
  const feedbackRef = result.details.safety_feedback_ref as string;
  const feedback = feedbackRef === undefined ? undefined : feedbackStore.resolve({
    safety_feedback_ref: feedbackRef,
    source_candidate_package_id: source.candidate_package_id,
    binding,
  }).safety_feedback;
  if (feedback === undefined) return { source, candidateRef, feedbackStore, reviewStore, result };
  const persistedRevision = revisionStore();
  const revise = createInterventionPlannerTools({
    trustedRuntimeClock: CLOCK,
    trustedCandidatePackageStore: { resolve: () => source },
    trustedSafetyFeedbackStore: feedbackStore,
    trustedRevisionStore: persistedRevision,
    expectedSafetyPolicyVersion: "safety_policy.v2",
    revisionPolicyVersion: "planner_safety_revision_policy.v1",
  }).find((tool) => tool.name === "pi_intervention_planner.revise_from_safety")!;
  const revised = await revise.execute("regional-pipeline-revise", { binding, candidate_package_ref: candidateRef, safety_feedback_ref: feedbackRef });
  return { source, candidateRef, feedbackStore, reviewStore, result, feedback, feedbackRef, persistedRevision, revised };
}

async function verifyAndBuild(input: {
  readonly source: CandidatePackageV1;
  readonly current: CandidatePackageV1;
  readonly currentRef: string;
  readonly feedback: NonNullable<Awaited<ReturnType<typeof runRegionalRevision>>["feedback"]>;
  readonly feedbackRef: string;
  readonly reviewRef: string;
  readonly reviewStore: ReturnType<typeof createInMemorySafetyReviewStore>;
}) {
  const attestation = input.reviewStore.resolveSourceSafetyReviewAttestationV1({
    safety_review_ref: input.reviewRef,
    safety_feedback_ref: input.feedbackRef,
    binding,
  });
  const baseLineage = lineageResolutionFixture({
    currentPackage: input.current,
    sourcePackage: input.source,
    feedback: input.feedback,
    attestation,
  });
  const lineage: FinalVerifierLineageResolutionV1 = {
    ...baseLineage,
    source_safety_attestation: attestation,
    lineage_attestation: {
      ...baseLineage.lineage_attestation,
      requested_candidate_package_ref: input.currentRef,
      expected_current_candidate_package_digest: input.current.package_digest,
      source_safety_review_ref: input.reviewRef,
      source_safety_review_id: attestation.safety_review_id,
      source_safety_feedback_ref: input.feedbackRef,
      source_safety_attestation_digest: computeSourceSafetyAttestationDigestV1(attestation),
      source_safety_policy_version: attestation.safety_policy_version,
      source_candidate_package_id: attestation.source_candidate_package_id,
      source_candidate_package_digest: attestation.source_candidate_package_digest,
      resolver_attestation: {
        ...baseLineage.lineage_attestation.resolver_attestation,
        requested_candidate_package_ref: input.currentRef,
        requested_safety_review_ref: input.reviewRef,
      },
    },
  };
  const finalVerificationStore = createInMemoryFinalVerificationStore();
  const packageStore = createInMemoryFinalVerifierPackageStore();
  const [verify] = createFinalVerifierTools({
    trustedResolvers: coreOptionsFixture({
      candidatePackage: input.current,
      sourcePackage: input.source,
      feedback: input.feedback,
      lineageResolution: lineage,
      finalVerificationStore,
    }),
  });
  const [, buildPackage] = createFinalVerifierTools({
    trustedPackageBuilder: {
      finalVerificationStore,
      packageStore,
      candidatePackageLineageResolver: candidatePackageLineageResolverFixture({ candidatePackage: input.current }),
    },
  });
  const verified = await verify.execute("regional-pipeline-verify", {
    ...verifyArgs,
    candidate_package_ref: input.currentRef,
    candidate_package_digest: input.current.package_digest,
    safety_review_ref: input.reviewRef,
    safety_feedback_ref: input.feedbackRef,
  });
  const built = verified.details.final_verification_ref === undefined
    ? undefined
    : await buildPackage.execute("regional-pipeline-build", { binding, final_verification_ref: verified.details.final_verification_ref });
  return { verified, built, finalVerificationStore, packageStore };
}

describe("G012 real regional decisioning pipeline", () => {
  it("runs favorable site_check -> shared feedback -> planner revision -> final verify/build with replay identity", async () => {
    const source = candidatePackageFixture();
    const candidateRef = `candidate_package/${source.candidate_package_id}`;
    const feedbackStore = createInMemorySafetyFeedbackStore();
    const reviewStore = createInMemorySafetyReviewStore();
    const contextArtifact = safetyContextArtifact(source);
    const [siteCheck] = createClinicalSafetyReviewTools({
      regionalFeasibilityMode: "decisioning_v1",
      safetyPolicyVersion: "safety_policy.v2",
      trustedRuntimeClock: CLOCK,
      trustedCandidatePackageResolver: () => source,
      trustedSafetyReviewInputResolver: () => ({
        locked_snapshot: {
          locked: true,
          patient_id: binding.patient_id,
          snapshot_id: binding.snapshot_id,
          snapshot_digest: binding.snapshot_digest,
          state_version: "state-1",
          validation_id: "validation-1",
          allergies: [], active_medications: [], biomarkers: [], planned_doses: [],
        },
      }),
      trustedSafetyContextResolver: () => ({ status: "resolved", artifact: contextArtifact }),
      trustedSafetyFeedbackStore: feedbackStore,
      trustedSafetyReviewStore: reviewStore,
    });
    const siteArgs = {
      binding,
      candidate_package_ref: candidateRef,
      locked_snapshot_ref: verifyArgs.locked_snapshot_ref,
      evidence_bundle_ref: verifyArgs.evidence_bundle_ref,
      safety_context_ref: deriveSafetyContextRefV1(contextArtifact),
    };
    const first = await siteCheck.execute("regional-pipeline-site-1", siteArgs);
    const replay = await siteCheck.execute("regional-pipeline-site-2", siteArgs);
    expect(first.details.status).toBe("passed");
    expect(replay.details.safety_review_id).toBe(first.details.safety_review_id);
    expect(replay.details.safety_feedback_ref).toBe(first.details.safety_feedback_ref);
    const feedbackRef = first.details.safety_feedback_ref as string;
    const reviewRef = first.details.safety_review_ref as string;
    const feedback = feedbackStore.resolve({ safety_feedback_ref: feedbackRef, source_candidate_package_id: source.candidate_package_id, binding }).safety_feedback;
    expect(feedback.safety_policy_version).toBe("safety_policy.v2");
    expect(feedback.decisions[0]?.reason_codes).toContain("regional_feasibility_favorable");

    const persistedRevision = revisionStore();
    const revise = createInterventionPlannerTools({
      trustedRuntimeClock: CLOCK,
      trustedCandidatePackageStore: { resolve: () => source },
      trustedSafetyFeedbackStore: feedbackStore,
      trustedRevisionStore: persistedRevision,
      expectedSafetyPolicyVersion: "safety_policy.v2",
      revisionPolicyVersion: "planner_safety_revision_policy.v1",
    }).find((tool) => tool.name === "pi_intervention_planner.revise_from_safety")!;
    const revisedResult = await revise.execute("regional-pipeline-revise", { binding, candidate_package_ref: candidateRef, safety_feedback_ref: feedbackRef });
    expect(revisedResult.details.status).toBe("passed");
    const revisedReplay = await revise.execute("regional-pipeline-revise-replay", { binding, candidate_package_ref: candidateRef, safety_feedback_ref: feedbackRef });
    expect(revisedReplay.details.status).toBe("passed");
    expect(revisedReplay.details.reason_codes).toContain("revision_idempotency_replayed");
    expect(revisedReplay.details.candidate_package_ref).toBe(revisedResult.details.candidate_package_ref);
    const current = persistedRevision.read().candidate_package;
    const currentRef = persistedRevision.read().candidate_package_ref;
    const attestation = reviewStore.resolveSourceSafetyReviewAttestationV1({ safety_review_ref: reviewRef, safety_feedback_ref: feedbackRef, binding });
    const baseLineage = lineageResolutionFixture({ currentPackage: current, sourcePackage: source, feedback, attestation });
    const lineage: FinalVerifierLineageResolutionV1 = {
      ...baseLineage,
      source_safety_attestation: attestation,
      lineage_attestation: {
        ...baseLineage.lineage_attestation,
        requested_candidate_package_ref: currentRef,
        expected_current_candidate_package_digest: current.package_digest,
        source_safety_review_ref: reviewRef,
        source_safety_review_id: attestation.safety_review_id,
        source_safety_feedback_ref: feedbackRef,
        source_safety_attestation_digest: computeSourceSafetyAttestationDigestV1(attestation),
        source_safety_policy_version: attestation.safety_policy_version,
        source_candidate_package_id: attestation.source_candidate_package_id,
        source_candidate_package_digest: attestation.source_candidate_package_digest,
        resolver_attestation: {
          ...baseLineage.lineage_attestation.resolver_attestation,
          requested_candidate_package_ref: currentRef,
          requested_safety_review_ref: reviewRef,
        },
      },
    };
    const finalVerificationStore = createInMemoryFinalVerificationStore();
    const packageStore = createInMemoryFinalVerifierPackageStore();
    const [verify] = createFinalVerifierTools({ trustedResolvers: coreOptionsFixture({ candidatePackage: current, sourcePackage: source, feedback, lineageResolution: lineage, finalVerificationStore }) });
    const [, buildPackage] = createFinalVerifierTools({ trustedPackageBuilder: {
      finalVerificationStore,
      packageStore,
      candidatePackageLineageResolver: candidatePackageLineageResolverFixture({ candidatePackage: current }),
    } });
    const verified = await verify.execute("regional-pipeline-verify", {
      ...verifyArgs,
      candidate_package_ref: currentRef,
      candidate_package_digest: current.package_digest,
      safety_review_ref: reviewRef,
      safety_feedback_ref: feedbackRef,
    });
    expect(verified.details.status).toBe("passed");
    const built = await buildPackage.execute("regional-pipeline-build", { binding, final_verification_ref: verified.details.final_verification_ref });
    expect(built.details.status).toBe("passed");
    expect(built.details.display_allowed).toBe(true);

    const mismatchedPlanner = createInterventionPlannerTools({
      trustedRuntimeClock: CLOCK,
      trustedCandidatePackageStore: { resolve: () => source },
      trustedSafetyFeedbackStore: feedbackStore,
      trustedRevisionStore: revisionStore(),
      expectedSafetyPolicyVersion: "safety_policy.v1",
    }).find((tool) => tool.name === "pi_intervention_planner.revise_from_safety")!;
    const mismatch = await mismatchedPlanner.execute("regional-pipeline-v1-mismatch", {
      binding,
      candidate_package_ref: candidateRef,
      safety_feedback_ref: feedbackRef,
    });
    expect(mismatch.details.status).toBe("blocked");
    expect(mismatch.details.reason_codes).toContain("safety_policy_version_mismatch");
  });

  it("moves required-resource and direct-site proxy outcomes into real planner review fields and keeps final verification non-display", async () => {
    const requiredResource = await runRegionalRevision({
      assessment: (source) => favorableRegionalAssessment(source.candidates[0]!.candidate_id, {
        feasibility_requirement: "site_verification_required",
        resource_constraints: [{
          resource_type: "equipment",
          resource_code: "infusion-chair",
          requirement: "required",
          site_attestation_required: true,
          evidence_refs: ["evidence:resource"],
        }],
      }),
    });
    expect(requiredResource.result.details.status).toBe("passed");
    expect(requiredResource.feedback?.decisions[0]).toMatchObject({
      decision: "require_review",
      severity: "medium",
      reason_codes: ["required_resource_unverified"],
      added_safety_questions: ["Has the required site capability been verified?"],
      requested_information: ["site_resource_attestation:infusion-chair"],
    });
    expect(requiredResource.revised?.details).toMatchObject({ status: "passed" });
    const requiredCurrent = requiredResource.persistedRevision!.read().candidate_package;
    expect(requiredCurrent.candidates[0]?.candidate_category).toBe("blocked_by_missing_information");
    expect(requiredCurrent.candidates[0]?.missing_information).toContain("site_resource_attestation:infusion-chair");
    const finalized = await verifyAndBuild({
      source: requiredResource.source,
      current: requiredCurrent,
      currentRef: requiredResource.persistedRevision!.read().candidate_package_ref,
      feedback: requiredResource.feedback!,
      feedbackRef: requiredResource.feedbackRef!,
      reviewRef: requiredResource.result.details.safety_review_ref as string,
      reviewStore: requiredResource.reviewStore,
    });
    expect(finalized.verified.details).toMatchObject({
      execution_status: "passed",
      status: "blocked",
      decision: "require_revision",
      display_allowed: false,
    });
    expect(finalized.verified.details.final_verification_ref).toBeTypeOf("string");
    expect(finalized.built?.details).toMatchObject({ execution_status: "passed", status: "blocked", package_kind: "HumanReview", display_allowed: false });

    const directSite = await runRegionalRevision({
      assessment: (source) => favorableRegionalAssessment(source.candidates[0]!.candidate_id, {
        feasibility_requirement: "site_verification_required",
      }),
      objective: "site_operational_verification_required",
    });
    expect(directSite.feedback?.decisions[0]).toMatchObject({
      decision: "require_review",
      severity: "high",
      reason_codes: ["site_feasibility_unverified", "regional_feasibility_favorable"],
      requested_information: ["site_operational_feasibility_attestation"],
    });
    const directSiteCandidate = directSite.persistedRevision!.read().candidate_package.candidates[0];
    expect(directSiteCandidate?.candidate_category).toBe("blocked_by_missing_information");
    expect(directSiteCandidate?.missing_information).toContain("site_operational_feasibility_attestation");
  });

  it("preserves a clinical critical block over favorable regional proxy evidence", async () => {
    const source = candidatePackageFixture();
    const medicationCode = source.candidates[0]!.action?.kind === "medication"
      ? source.candidates[0].action.medication_code
      : "unexpected";
    const critical = await runRegionalRevision({
      assessment: (candidatePackage) => favorableRegionalAssessment(candidatePackage.candidates[0]!.candidate_id),
      snapshot: {
        ...emptySnapshot(binding),
        state_version: "state-1",
        validation_id: "validation-1",
        allergies: [{ substance_code: medicationCode }],
      },
    });
    expect(critical.feedback?.decisions[0]).toMatchObject({
      decision: "block",
      severity: "critical",
      reason_codes: ["drug_allergy_contraindication"],
    });
    expect(critical.feedback?.decisions[0]?.reason_codes).not.toContain("regional_feasibility_favorable");
  });

  it("covers limited warning, unresolved conflict, and out-of-scope no-effect through shared planner revision", async () => {
    const limited = await runRegionalRevision({
      assessment: (source) => favorableRegionalAssessment(source.candidates[0]!.candidate_id, { regional_feasibility: "limited" }),
    });
    expect(limited.feedback?.decisions[0]).toMatchObject({
      decision: "warn", severity: "medium", reason_codes: ["regional_access_limited"],
    });
    const limitedCurrent = limited.persistedRevision!.read().candidate_package;
    expect(limitedCurrent.candidates[0]?.candidate_category).toBe("ready_for_safety_review");
    expect(limitedCurrent.candidates[0]?.safety_questions).toContain("safety_reason:regional_access_limited");

    const conflict = await runRegionalRevision({
      assessment: (source) => favorableRegionalAssessment(source.candidates[0]!.candidate_id, {
        regional_feasibility: "unknown",
        evidence_conflict_status: "unresolved",
      }),
    });
    expect(conflict.feedback?.decisions[0]).toMatchObject({
      decision: "require_review",
      severity: "high",
      reason_codes: ["regional_feasibility_evidence_conflict", "regional_feasibility_unknown"],
    });
    expect(conflict.persistedRevision!.read().candidate_package.candidates[0]?.missing_information)
      .toContain("safety_review_required:regional_feasibility_evidence_conflict");

    const noEffect = await runRegionalRevision({
      assessment: (source) => favorableRegionalAssessment(source.candidates[0]!.candidate_id, {
        evaluation_status: "not_applicable",
        guideline_applicability: "not_evaluated",
        regional_feasibility: "unknown",
        evidence_conflict_status: "none",
        feasibility_requirement: "regional_proxy_sufficient",
        claim_ids: [], evidence_refs: [], resource_constraints: [],
      }),
    });
    expect(noEffect.feedback?.decisions[0]).toMatchObject({
      decision: "allow", severity: "low", reason_codes: ["no_safety_findings"],
    });
    expect(noEffect.persistedRevision!.read().candidate_package.candidates[0]?.candidate_category)
      .toBe("ready_for_safety_review");
  });

  it("retries a transient context lookup, then replays the successful persisted identity", async () => {
    const source = candidatePackageFixture();
    const feedbackStore = createInMemorySafetyFeedbackStore();
    const reviewStore = createInMemorySafetyReviewStore();
    let attempts = 0;
    const contextArtifact = safetyContextArtifact(source);
    const [siteCheck] = createClinicalSafetyReviewTools({
      regionalFeasibilityMode: "decisioning_v1",
      safetyPolicyVersion: "safety_policy.v2",
      trustedRuntimeClock: CLOCK,
      trustedCandidatePackageResolver: () => source,
      trustedSafetyReviewInputResolver: () => ({ locked_snapshot: emptySnapshot(binding) }),
      trustedSafetyContextResolver: () => {
        attempts += 1;
        return attempts === 1
          ? { status: "unavailable", reason_code: "transient_failure" } as const
          : { status: "resolved", artifact: contextArtifact } as const;
      },
      trustedSafetyFeedbackStore: feedbackStore,
      trustedSafetyReviewStore: reviewStore,
    });
    const args = {
      binding,
      candidate_package_ref: `candidate_package/${source.candidate_package_id}`,
      locked_snapshot_ref: verifyArgs.locked_snapshot_ref,
      evidence_bundle_ref: verifyArgs.evidence_bundle_ref,
      safety_context_ref: deriveSafetyContextRefV1(contextArtifact),
    };
    const unavailable = await siteCheck.execute("regional-retry-1", args);
    const recovered = await siteCheck.execute("regional-retry-2", args);
    const replay = await siteCheck.execute("regional-retry-3", args);
    expect(unavailable.details).toMatchObject({ status: "unavailable", code: "REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE" });
    expect(unavailable.details).not.toHaveProperty("safety_feedback_ref");
    expect(recovered.details.status).toBe("passed");
    expect(replay.details.safety_review_id).toBe(recovered.details.safety_review_id);
    expect(replay.details.safety_feedback_ref).toBe(recovered.details.safety_feedback_ref);
    expect(replay.details.safety_review_ref).toBe(recovered.details.safety_review_ref);
  });

  it.each([
    ["missing", "REGIONAL_FEASIBILITY_CONTEXT_REQUIRED"],
    ["rejected", "REGIONAL_FEASIBILITY_CONTEXT_REJECTED"],
    ["unavailable", "REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE"],
  ] as const)("fails %s context closed before feedback, review, or final-verifier handoff", async (kind, code) => {
    const source = candidatePackageFixture();
    const feedbackStore = createInMemorySafetyFeedbackStore();
    const reviewStore = createInMemorySafetyReviewStore();
    const feedbackPut = vi.spyOn(feedbackStore, "put");
    const reviewPut = vi.spyOn(reviewStore, "put");
    const [siteCheck] = createClinicalSafetyReviewTools({
      regionalFeasibilityMode: "decisioning_v1",
      safetyPolicyVersion: "safety_policy.v2",
      trustedRuntimeClock: CLOCK,
      trustedCandidatePackageResolver: () => source,
      trustedSafetyReviewInputResolver: () => ({ locked_snapshot: emptySnapshot(binding) }),
      ...(kind === "missing" ? {} : {
        trustedSafetyContextResolver: kind === "rejected"
          ? () => ({ status: "resolved", artifact: {} } as never)
          : () => ({ status: "unavailable", reason_code: "not_found" } as const),
      }),
      trustedSafetyFeedbackStore: feedbackStore,
      trustedSafetyReviewStore: reviewStore,
    });
    const result = await siteCheck.execute(`regional-context-${kind}`, {
      binding,
      candidate_package_ref: `candidate_package/${source.candidate_package_id}`,
      locked_snapshot_ref: verifyArgs.locked_snapshot_ref,
      evidence_bundle_ref: verifyArgs.evidence_bundle_ref,
      ...(kind === "missing" ? {} : { safety_context_ref: `safety-context/${kind}` }),
    });
    expect(result.details).toMatchObject({ status: kind === "unavailable" ? "unavailable" : "blocked", code });
    expect(feedbackPut).not.toHaveBeenCalled();
    expect(reviewPut).not.toHaveBeenCalled();
    expect(result.details).not.toHaveProperty("safety_feedback_ref");
    expect(result.details).not.toHaveProperty("safety_review_ref");
    expect(result.details).not.toHaveProperty("final_verifier_handoff");
  });

  it("keeps the default and explicit disabled rollback paths byte-identical", async () => {
    async function runDisabled(explicit: boolean) {
      const source = candidatePackageFixture();
      const feedbackStore = createInMemorySafetyFeedbackStore();
      const reviewStore = createInMemorySafetyReviewStore();
      const [siteCheck] = createClinicalSafetyReviewTools({
        ...(explicit ? { regionalFeasibilityMode: "disabled" as const } : {}),
        trustedRuntimeClock: CLOCK,
        trustedCandidatePackageResolver: () => source,
        trustedSafetyReviewInputResolver: () => ({ locked_snapshot: emptySnapshot(binding) }),
        trustedSafetyFeedbackStore: feedbackStore,
        trustedSafetyReviewStore: reviewStore,
      });
      const result = await siteCheck.execute("regional-disabled", {
        binding,
        candidate_package_ref: `candidate_package/${source.candidate_package_id}`,
        locked_snapshot_ref: verifyArgs.locked_snapshot_ref,
        evidence_bundle_ref: verifyArgs.evidence_bundle_ref,
      });
      const feedback = feedbackStore.resolve({
        safety_feedback_ref: result.details.safety_feedback_ref as string,
        source_candidate_package_id: source.candidate_package_id,
        binding,
      }).safety_feedback;
      const review = reviewStore.resolve({ safety_review_ref: result.details.safety_review_ref as string, binding });
      return { result, feedback, review };
    }
    const implicit = await runDisabled(false);
    const explicit = await runDisabled(true);
    expect(JSON.stringify(explicit)).toBe(JSON.stringify(implicit));
  });
});

describe("G012 representative regional audit evidence", () => {
  it("covers medication/diagnostic/procedure and favorable/limited/resource/conflict as explicitly non-approval evidence", async () => {
    const candidatePackage = buildCandidatePackage([
      readyMedicationCandidate("candidate-a-favorable", "rxnorm:favorable"),
      readyCandidateWithAction("candidate-b-limited", { kind: "diagnostic_test", test_code: "loinc:limited" }),
      readyCandidateWithAction("candidate-c-required", { kind: "procedure", procedure_code: "snomed:required" }),
      readyMedicationCandidate("candidate-d-conflict", "rxnorm:conflict"),
    ]);
    const assessments = [
      favorableRegionalAssessment("candidate-a-favorable"),
      favorableRegionalAssessment("candidate-b-limited", { regional_feasibility: "limited" }),
      favorableRegionalAssessment("candidate-c-required", {
        feasibility_requirement: "site_verification_required",
        resource_constraints: [{
          resource_type: "equipment",
          resource_code: "procedure-suite",
          requirement: "required",
          site_attestation_required: true,
          evidence_refs: ["evidence:procedure-suite"],
        }],
      }),
      favorableRegionalAssessment("candidate-d-conflict", {
        regional_feasibility: "unknown",
        evidence_conflict_status: "unresolved",
      }),
    ];
    const contextArtifact = safetyContextArtifact(candidatePackage, assessments);
    const resolvedHarness = siteCheckHarness(candidatePackage, emptySnapshot(), {
      regionalFeasibilityMode: "audit_only_v1",
      trustedSafetyContextResolver: () => ({ status: "resolved", artifact: contextArtifact }),
    });
    const result = await resolvedHarness.siteCheck.execute("regional-representative-audit", {
      ...defaultSiteCheckArgs(),
      safety_context_ref: deriveSafetyContextRefV1(contextArtifact),
    });
    expect(result.details.status).toBe("passed");
    const review = resolvedHarness.reviewStore.resolve({
      safety_review_ref: result.details.safety_review_ref as string,
      binding: candidatePackage.binding,
    })!;
    const rows = review.regional_feasibility_audit!.results;
    const expected = new Map<string, readonly [string, string]>([
      ["candidate-a-favorable", ["allow", "regional_feasibility_favorable"]],
      ["candidate-b-limited", ["warn", "regional_access_limited"]],
      ["candidate-c-required", ["require_review", "required_resource_unverified"]],
      ["candidate-d-conflict", ["require_review", "regional_feasibility_evidence_conflict"]],
    ]);
    const uncovered = [...expected.keys()].filter((candidateId) => !rows.some((row) => row.candidate_id === candidateId));
    const falsePositives = rows.filter((row) => {
      const expectedRow = expected.get(row.candidate_id);
      return expectedRow === undefined || row.effect !== expectedRow[0] || !row.reason_codes.includes(expectedRow[1]);
    });
    const evaluationConflicts = rows.filter((row) => row.reason_codes.includes("regional_feasibility_policy_conflict"));
    const evidenceArtifact = {
      schema_version: "regional_feasibility_representative_audit_evidence.v1",
      artifact_class: "evaluation_evidence_not_approval",
      approval_status: "not_an_approval",
      mode: review.regional_feasibility_audit!.mode,
      evaluated_candidate_count: rows.length,
      action_kind_coverage: ["medication", "diagnostic_test", "procedure"],
      outcome_coverage: ["favorable", "limited", "required_resource", "evidence_conflict"],
      missing_coverage_count: uncovered.length,
      evaluation_conflict_count: evaluationConflicts.length,
      false_positive_count: falsePositives.length,
    } as const;
    expect(evidenceArtifact).toEqual({
      schema_version: "regional_feasibility_representative_audit_evidence.v1",
      artifact_class: "evaluation_evidence_not_approval",
      approval_status: "not_an_approval",
      mode: "audit_only_v1",
      evaluated_candidate_count: 4,
      action_kind_coverage: ["medication", "diagnostic_test", "procedure"],
      outcome_coverage: ["favorable", "limited", "required_resource", "evidence_conflict"],
      missing_coverage_count: 0,
      evaluation_conflict_count: 0,
      false_positive_count: 0,
    });
    expect(evidenceArtifact).not.toHaveProperty("approved");
    expect(evidenceArtifact).not.toHaveProperty("gate_decision");
  });
});
