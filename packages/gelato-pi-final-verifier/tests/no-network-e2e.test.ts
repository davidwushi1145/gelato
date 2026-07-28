import { describe, expect, it } from "vitest";
import {
  computeSourceSafetyAttestationDigestV1,
  type CandidatePackageV1,
  type FinalVerifierLineageResolutionV1,
} from "@gelato/schemas";
import { createInMemoryFinalVerificationStore } from "../src/core.ts";
import { createInMemoryFinalVerifierPackageStore } from "../src/package-builder.ts";
import { finalVerifierAfterToolCall } from "../src/guardrails.ts";
import { createFinalVerifierTools } from "../src/tools/final-verifier-tools.ts";
import {
  binding,
  candidatePackageLineageResolverFixture,
  candidatePackageFixture,
  coreOptionsFixture,
  expectDefined,
  expectNoClinicalLeak,
  expectString,
  expectVerifyBlockedButPersisted,
  lineageResolutionFixture,
  safetyFeedbackFixture,
  verifyArgs,
} from "./fixtures.ts";

const CLINICAL_PRODUCER_MODULE_PATH = "../../gelato-pi-clinical-safety-review/src/index.ts";

function toolsFor(input: Parameters<typeof coreOptionsFixture>[0] = {}) {
  const finalVerificationStore = createInMemoryFinalVerificationStore();
  const packageStore = createInMemoryFinalVerifierPackageStore();
  const candidatePackage = input.candidatePackage ?? candidatePackageFixture();
  const trustedResolvers = coreOptionsFixture({ ...input, candidatePackage, finalVerificationStore, throwNetworkOnResolve: true });
  const [verify] = createFinalVerifierTools({ trustedResolvers });
  const [, buildPackage] = createFinalVerifierTools({
    trustedPackageBuilder: {
      finalVerificationStore,
      packageStore,
      candidatePackageLineageResolver: candidatePackageLineageResolverFixture({ candidatePackage, throwNetworkOnResolve: true }),
    },
  });
  return { verify, buildPackage, packageStore };
}

async function produceZeroActionableSafetyReview(candidatePackage: CandidatePackageV1) {
  const {
    createClinicalSafetyReviewTools,
    createInMemorySafetyFeedbackStore,
    createInMemorySafetyReviewStore,
  } = await import(CLINICAL_PRODUCER_MODULE_PATH);
  const feedbackStore = createInMemorySafetyFeedbackStore();
  const reviewStore = createInMemorySafetyReviewStore();
  const candidatePackageRef = `candidate_package/${candidatePackage.candidate_package_id}`;
  const [siteCheck] = createClinicalSafetyReviewTools({
    trustedRuntimeClock: () => "2026-07-08T00:00:00.000Z",
    trustedCandidatePackageResolver: () => candidatePackage,
    trustedSafetyReviewInputResolver: () => ({
      locked_snapshot: {
        locked: true,
        patient_id: binding.patient_id,
        snapshot_id: binding.snapshot_id,
        snapshot_digest: binding.snapshot_digest,
        state_version: "state-version-1",
        validation_id: "validation-1",
        allergies: [],
        active_medications: [],
        biomarkers: [],
        planned_doses: [],
      },
    }),
    trustedSafetyFeedbackStore: feedbackStore,
    trustedSafetyReviewStore: reviewStore,
  });
  if (!siteCheck) throw new Error("site_check_missing");
  const result = await siteCheck.execute("g017-zero-actionable-producer", {
    binding,
    candidate_package_ref: candidatePackageRef,
    locked_snapshot_ref: verifyArgs.locked_snapshot_ref,
    evidence_bundle_ref: verifyArgs.evidence_bundle_ref,
  });
  const safetyReviewRef = expectString(result.details.safety_review_ref, "safety_review_ref");
  const safetyFeedbackRef = expectString(result.details.safety_feedback_ref, "safety_feedback_ref");
  const feedback = feedbackStore.resolve({
    safety_feedback_ref: safetyFeedbackRef,
    source_candidate_package_id: candidatePackage.candidate_package_id,
    binding,
  }).safety_feedback;
  const attestation = reviewStore.resolveSourceSafetyReviewAttestationV1({
    safety_review_ref: safetyReviewRef,
    safety_feedback_ref: safetyFeedbackRef,
    binding,
  });
  const baseLineage = lineageResolutionFixture({ currentPackage: candidatePackage, feedback });
  const lineageResolution: FinalVerifierLineageResolutionV1 = {
    ...baseLineage,
    source_safety_attestation: attestation,
    lineage_attestation: {
      ...baseLineage.lineage_attestation,
      requested_candidate_package_ref: candidatePackageRef,
      source_safety_review_ref: safetyReviewRef,
      source_safety_review_id: attestation.safety_review_id,
      source_safety_feedback_ref: safetyFeedbackRef,
      source_safety_attestation_digest: computeSourceSafetyAttestationDigestV1(attestation),
      source_safety_policy_version: attestation.safety_policy_version,
      resolver_attestation: {
        ...baseLineage.lineage_attestation.resolver_attestation,
        requested_candidate_package_ref: candidatePackageRef,
        requested_safety_review_ref: safetyReviewRef,
      },
    },
  };
  return { feedback, lineageResolution, safetyReviewRef, safetyFeedbackRef };
}

describe("G014 Stage D no-network E2E", () => {
  it("builds an exact read-back Recommendation without network/path trust", async () => {
    const { verify, buildPackage, packageStore } = toolsFor();
    const verified = await verify.execute("e2e-stage-d", verifyArgs);
    expect(verified.details).toMatchObject({ execution_status: "passed", status: "passed", decision: "allow_display", display_allowed: true });
    expect(verified.content[0]?.type === "text" ? verified.content[0].text : "").toBe("[FINAL VERIFICATION] display_allowed=true");

    const built = await buildPackage.execute("e2e-stage-d-build", { binding, final_verification_ref: verified.details.final_verification_ref });
    expect(built.details).toMatchObject({ execution_status: "passed", status: "passed", package_kind: "Recommendation", decision: "allow_display", display_allowed: true });
    expect(built.content[0]?.type === "text" ? built.content[0].text : "").toMatch(/^package_ref:fvpackage_v1_.* package_kind:Recommendation status:passed$/);
    const stored = expectDefined(await packageStore.resolveFinalVerifierPackageV1(expectString(built.details.package_ref, "package_ref")));
    expect(stored.package_kind).toBe("Recommendation");
    if (stored.package_kind !== "Recommendation") throw new Error("recommendation_package_missing");
    expect(stored.recommendation_items.map((item) => item.candidate_id)).toEqual(["candidate_1"]);
    expectNoClinicalLeak(built);
  });

  it("preserves critical HumanReview continuity through afterToolCall", async () => {
    const feedback = safetyFeedbackFixture({ decisions: [{ candidate_id: "candidate_1", decision: "block", severity: "critical", reason_codes: ["critical_drug_interaction"] }] });
    const { verify, buildPackage, packageStore } = toolsFor({ feedback, attestation: { aggregate_decision: "block", aggregate_severity: "critical" } });
    const verified = await verify.execute("e2e-critical", verifyArgs);
    const guardContext: unknown = { toolCall: { name: "pi_final_verifier.verify" }, isError: false, result: verified };
    const guarded = await finalVerifierAfterToolCall(guardContext as Parameters<typeof finalVerifierAfterToolCall>[0]);
    expect(guarded?.content).toEqual([{ type: "text", text: "[FINAL VERIFICATION] display_allowed=false" }]);
    const guardedDetails = guarded?.details;
    if (!guardedDetails || typeof guardedDetails !== "object" || Array.isArray(guardedDetails)) throw new Error("guarded_details_missing");
    const ref = expectString((guardedDetails as Record<string, unknown>).final_verification_ref, "guarded final_verification_ref");
    const built = await buildPackage.execute("e2e-critical-build", { binding, final_verification_ref: ref });
    expect(built.details.package_kind).toBe("HumanReview");
    const stored = expectDefined(await packageStore.resolveFinalVerifierPackageV1(expectString(built.details.package_ref, "package_ref")));
    expect(stored.package_kind).toBe("HumanReview");
    if (stored.package_kind !== "HumanReview") throw new Error("human_review_package_missing");
    expect(stored.review_reason).toBe("critical_safety_block");
  });

  it.each([
    {
      category: "reference_only" as const,
      missingInformation: [] as string[],
      readiness: { ready_for_safety_review: [], blocked_by_missing_information: [], reference_only: ["candidate_1"], abstain: [] },
      expectedPackageKind: "Abstention" as const,
    },
    {
      category: "blocked_by_missing_information" as const,
      missingInformation: ["biomarker_status"],
      readiness: { ready_for_safety_review: [], blocked_by_missing_information: ["candidate_1"], reference_only: [], abstain: [] },
      expectedPackageKind: "NeedMoreInformation" as const,
    },
  ])("real clinical producer -> persisted feedback/attestation -> verify -> build_package maps $category to $expectedPackageKind", async ({
    category,
    missingInformation,
    readiness,
    expectedPackageKind,
  }) => {
    const base = candidatePackageFixture();
    const candidatePackage = candidatePackageFixture({
      candidates: [{
        ...base.candidates[0]!,
        action: undefined,
        candidate_category: category,
        patient_evidence_refs: [],
        knowledge_supports: [],
        missing_information: missingInformation,
        requires_safety_review: false,
      }],
      readiness_buckets: readiness,
    });
    const produced = await produceZeroActionableSafetyReview(candidatePackage);
    expect(produced.feedback.decisions).toEqual([]);
    const { verify, buildPackage, packageStore } = toolsFor({
      candidatePackage,
      feedback: produced.feedback,
      lineageResolution: produced.lineageResolution,
    });
    const verified = await verify.execute(`e2e-zero-actionable-${category}`, {
      ...verifyArgs,
      candidate_package_ref: `candidate_package/${candidatePackage.candidate_package_id}`,
      candidate_package_digest: candidatePackage.package_digest,
      safety_review_ref: produced.safetyReviewRef,
      safety_feedback_ref: produced.safetyFeedbackRef,
    });
    expect(verified.details).toMatchObject({ execution_status: "passed", decision: "abstain", display_allowed: false, reason_codes: [] });
    const built = await buildPackage.execute(`e2e-zero-actionable-${category}-build`, { binding, final_verification_ref: verified.details.final_verification_ref });
    expect(built.details).toMatchObject({ execution_status: "passed", package_kind: expectedPackageKind, display_allowed: false });
    const stored = expectDefined(await packageStore.resolveFinalVerifierPackageV1(expectString(built.details.package_ref, "package_ref")));
    expect(stored.package_kind).toBe(expectedPackageKind);
    if (stored.package_kind === "NeedMoreInformation") expect(stored.missing_information).toEqual(["biomarker_status"]);
  });

  it("real verify core abstain result builds residual Abstention", async () => {
    const feedback = safetyFeedbackFixture({ decisions: [{ candidate_id: "candidate_1", decision: "abstain", severity: "high", reason_codes: ["insufficient_confidence"] }] });
    const { verify, buildPackage, packageStore } = toolsFor({ feedback, attestation: { aggregate_decision: "abstain", aggregate_severity: "high" } });
    const verified = await verify.execute("e2e-abstain", verifyArgs);
    expect(verified.details).toMatchObject({ execution_status: "passed", decision: "abstain", display_allowed: false, reason_codes: [] });
    const built = await buildPackage.execute("e2e-abstain-build", { binding, final_verification_ref: verified.details.final_verification_ref });
    expect(built.details).toMatchObject({ execution_status: "passed", package_kind: "Abstention", display_allowed: false });
    const stored = expectDefined(await packageStore.resolveFinalVerifierPackageV1(expectString(built.details.package_ref, "package_ref")));
    expect(stored.package_kind).toBe("Abstention");
  });

  it("real verify core conflicting safety decisions persist and build ConflictEvidence", async () => {
    const feedback = safetyFeedbackFixture({ decisions: [
      { candidate_id: "candidate_1", decision: "allow", severity: "low", reason_codes: [] },
      { candidate_id: "candidate_1", decision: "block", severity: "critical", reason_codes: [] },
    ] });
    const { verify, buildPackage, packageStore } = toolsFor({
      feedback,
      attestation: { aggregate_decision: "block", aggregate_severity: "critical" },
    });
    const verified = await verify.execute("e2e-conflict", verifyArgs);
    expectVerifyBlockedButPersisted(verified);
    expect(verified.details).toMatchObject({ decision: "block", display_allowed: false });
    expect(verified.details.reason_codes).toEqual(["safety_decision_conflict"]);
    const built = await buildPackage.execute("e2e-conflict-build", { binding, final_verification_ref: verified.details.final_verification_ref });
    expect(built.details).toMatchObject({ execution_status: "passed", package_kind: "ConflictEvidence", display_allowed: false });
    expect(built.details.reason_codes).toEqual(["safety_decision_conflict"]);
    expect(built.details.package_kind).not.toBe("Recommendation");
    const stored = expectDefined(await packageStore.resolveFinalVerifierPackageV1(expectString(built.details.package_ref, "package_ref")));
    expect(stored.package_kind).toBe("ConflictEvidence");
    if (stored.package_kind !== "ConflictEvidence") throw new Error("conflict_evidence_package_missing");
    expect(stored.conflict_reason_codes).toEqual(["safety_decision_conflict"]);
  });

  it.each([
    ["decision", { aggregate_decision: "block" as const }],
    ["severity", { aggregate_severity: "high" as const }],
  ])("fails closed on source-attestation aggregate %s mismatch and preserves HumanReview", async (_name, attestation) => {
    const { verify, buildPackage, packageStore } = toolsFor({ attestation });
    const verified = await verify.execute("e2e-attestation-aggregate-mismatch", verifyArgs);
    expectVerifyBlockedButPersisted(verified);
    expect(verified.details.reason_codes).toContain("source_safety_attestation_aggregate_mismatch");
    const built = await buildPackage.execute("e2e-attestation-aggregate-mismatch-build", {
      binding,
      final_verification_ref: verified.details.final_verification_ref,
    });
    expect(built.details.package_kind).toBe("HumanReview");
    const stored = expectDefined(await packageStore.resolveFinalVerifierPackageV1(expectString(built.details.package_ref, "package_ref")));
    expect(stored.package_kind).toBe("HumanReview");
  });

  it("legacy harness output cannot become model-facing passed", async () => {
    const context: unknown = {
      toolCall: { name: "pi_final_verifier.verify" },
      isError: false,
      result: { content: [{ type: "text", text: "[FINAL VERIFICATION] display_allowed=true" }], details: { status: "passed" } },
    };
    const guarded = await finalVerifierAfterToolCall(context as Parameters<typeof finalVerifierAfterToolCall>[0]);
    const guardedDetails = guarded?.details;
    if (!guardedDetails || typeof guardedDetails !== "object" || Array.isArray(guardedDetails)) throw new Error("guarded_details_missing");
    const record = guardedDetails as Record<string, unknown>;
    expect(record.status).toBe("unavailable");
    expect(record.display_allowed).toBe(false);
    expect(record.final_verification_ref).toBeUndefined();
  });
});
