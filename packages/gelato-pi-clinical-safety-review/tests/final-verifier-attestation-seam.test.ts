import { describe, expect, it } from "vitest";
import {
  SOURCE_SAFETY_REVIEW_ATTESTATION_SCHEMA_VERSION_V1,
  assertSourceSafetyReviewAttestationV1,
  canonicalizeJsonV1,
  computeSourceSafetyAttestationDigestV1,
  sha256DigestCanonicalJsonV1,
  type SourceSafetyReviewAttestationV1,
} from "@gelato/schemas";
import { createInMemorySafetyReviewStore, type TrustedSafetyReviewStore } from "../src/stores/in-memory-safety-review-store.ts";
import { finalVerifierPackagePathForSafetyDecision } from "../src/contracts/safety-review-package.ts";
import { bindingFixture, buildCandidatePackage, contraindicatedPackage, defaultSiteCheckArgs, emptySnapshot, readyMedicationCandidate, siteCheckHarness, snapshotWithAllergy } from "./fixtures.ts";

function completedCriticalReview() {
  const candidatePackage = contraindicatedPackage();
  const reviewStore = createInMemorySafetyReviewStore();
  const { siteCheck } = siteCheckHarness(candidatePackage, snapshotWithAllergy(), { trustedSafetyReviewStore: reviewStore });
  return { candidatePackage, reviewStore, result: siteCheck.execute("fv-safety-ref", defaultSiteCheckArgs()) };
}

describe("G013 P1 final-verifier source safety attestation seam", () => {
  it.each([
    ["allow", "Recommendation"],
    ["warn", "HumanReview"],
    ["require_review", "HumanReview"],
    ["block", "HumanReview"],
    ["abstain", "Abstention"],
  ] as const)("maps %s exhaustively to %s", (decision, packagePath) => {
    expect(finalVerifierPackagePathForSafetyDecision(decision)).toBe(packagePath);
  });

  it("FV-SAFETY-REF-001/FV-SAFETY-REF-005/FV-STATUS-003: completed critical review persists mandatory refs and continues to HumanReview", async () => {
    const { candidatePackage, reviewStore, result: resultPromise } = completedCriticalReview();
    const result = await resultPromise;

    expect(result.details.status).toBe("blocked");
    expect(result.terminate).toBeUndefined();
    expect(result.details.safety_review_ref).toBe(result.details.safety_review_audit_ref);
    expect(typeof result.details.safety_review_ref).toBe("string");
    expect(typeof result.details.safety_feedback_ref).toBe("string");
    expect(result.details.source_safety_attestation_schema_version).toBe(SOURCE_SAFETY_REVIEW_ATTESTATION_SCHEMA_VERSION_V1);
    expect(result.details.final_verifier_handoff).toEqual({
      schema_version: "final_verifier_pipeline_handoff.v1",
      candidate_package_ref: "candidate-package-ref-1",
      candidate_package_digest: candidatePackage.package_digest,
      safety_review_ref: result.details.safety_review_ref,
      safety_feedback_ref: result.details.safety_feedback_ref,
      package_path: "HumanReview",
      critical_safety_block: true,
      terminate_before_final_verifier: false,
    });

    const storedPackage = reviewStore.resolve({
      safety_review_ref: result.details.safety_review_ref as string,
      binding: candidatePackage.binding,
    });
    expect(storedPackage?.source_safety_attestation).toBeDefined();
  });

  it("FV-SAFETY-REF-002: persists the exact source-only fields, trusted time, producer stamp, and canonical digest", async () => {
    const { candidatePackage, reviewStore, result: resultPromise } = completedCriticalReview();
    const result = await resultPromise;
    const attestation = reviewStore.resolveSourceSafetyReviewAttestationV1({
      safety_review_ref: result.details.safety_review_ref as string,
      safety_feedback_ref: result.details.safety_feedback_ref as string,
      binding: candidatePackage.binding,
    });

    expect(Object.keys(attestation)).toEqual([
      "schema_version",
      "safety_review_ref",
      "safety_review_id",
      "safety_feedback_ref",
      "binding_digest",
      "source_candidate_package_id",
      "source_candidate_package_digest",
      "snapshot_digest",
      "evidence_bundle_digest",
      "safety_policy_version",
      "aggregate_decision",
      "aggregate_severity",
      "review_completed_at",
      "producer_attestation",
    ]);
    expect(attestation).toMatchObject({
      schema_version: "source_safety_review_attestation.v1",
      safety_review_ref: result.details.safety_review_ref,
      safety_review_id: result.details.safety_review_id,
      safety_feedback_ref: result.details.safety_feedback_ref,
      binding_digest: sha256DigestCanonicalJsonV1(candidatePackage.binding),
      source_candidate_package_id: candidatePackage.candidate_package_id,
      source_candidate_package_digest: candidatePackage.package_digest,
      snapshot_digest: candidatePackage.snapshot_digest,
      evidence_bundle_digest: candidatePackage.evidence_bundle_digest,
      safety_policy_version: "safety_policy.v1",
      aggregate_decision: "block",
      aggregate_severity: "critical",
      review_completed_at: "2026-06-26T00:00:00.000Z",
      producer_attestation: {
        produced_by: "pi_clinical_safety_review.site_check",
        package_name: "@gelato/pi-clinical-safety-review",
        policy_id: "oncoloop-pi-clinical-safety-review-v1",
      },
    });
    expect(computeSourceSafetyAttestationDigestV1(attestation)).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(attestation).not.toHaveProperty("requested_candidate_package_ref");
    expect(attestation).not.toHaveProperty("expected_current_candidate_package_digest");
    expect(attestation).not.toHaveProperty("resolver_attestation");
  });

  it("FV-SAFETY-REF-001: completed no-actionable outcome still persists feedback, package, attestation, and handoff", async () => {
    const nonActionable = {
      ...readyMedicationCandidate("cand-ref", "rxnorm:safe-drug"),
      candidate_category: "reference_only" as const,
      action: undefined,
      requires_safety_review: false,
      patient_evidence_refs: [],
      knowledge_supports: [],
    };
    const candidatePackage = buildCandidatePackage([nonActionable]);
    const reviewStore = createInMemorySafetyReviewStore();
    const { siteCheck } = siteCheckHarness(candidatePackage, emptySnapshot(), { trustedSafetyReviewStore: reviewStore });
    const result = await siteCheck.execute("fv-safety-ref-no-actionable", defaultSiteCheckArgs());

    expect(result.details).toMatchObject({
      status: "passed",
      aggregate_decision: "abstain",
      aggregate_severity: "low",
      source_safety_attestation_schema_version: "source_safety_review_attestation.v1",
      final_verifier_handoff: { package_path: "Abstention", terminate_before_final_verifier: false },
    });
    expect(typeof result.details.safety_feedback_ref).toBe("string");
    expect(typeof result.details.safety_review_ref).toBe("string");
    expect(reviewStore.resolve({ safety_review_ref: result.details.safety_review_ref as string, binding: candidatePackage.binding })).toBeDefined();
  });

  it.each([
    ["binding", (a: SourceSafetyReviewAttestationV1) => ({ ...a, binding_digest: `sha256:${"9".repeat(64)}` })],
    ["source", (a: SourceSafetyReviewAttestationV1) => ({ ...a, source_candidate_package_digest: `sha256:${"9".repeat(64)}` })],
    ["snapshot", (a: SourceSafetyReviewAttestationV1) => ({ ...a, snapshot_digest: `sha256:${"9".repeat(64)}` })],
    ["evidence", (a: SourceSafetyReviewAttestationV1) => ({ ...a, evidence_bundle_digest: `sha256:${"9".repeat(64)}` })],
    ["policy", (a: SourceSafetyReviewAttestationV1) => ({ ...a, safety_policy_version: "wrong" })],
    ["feedback", (a: SourceSafetyReviewAttestationV1) => ({ ...a, safety_feedback_ref: "wrong" })],
    ["producer", (a: SourceSafetyReviewAttestationV1) => ({ ...a, producer_attestation: { ...a.producer_attestation, produced_by: "wrong" } })],
    ["additional current field", (a: SourceSafetyReviewAttestationV1) => ({ ...a, requested_candidate_package_ref: "candidate/current" })],
    ["malformed time", (a: SourceSafetyReviewAttestationV1) => ({ ...a, review_completed_at: "not-rfc3339" })],
  ])("FV-SAFETY-REF-003: rejects %s mismatch", async (_name, mutate) => {
    const { candidatePackage, reviewStore, result: resultPromise } = completedCriticalReview();
    const result = await resultPromise;
    const attestation = reviewStore.resolveSourceSafetyReviewAttestationV1({
      safety_review_ref: result.details.safety_review_ref as string,
      safety_feedback_ref: result.details.safety_feedback_ref as string,
      binding: candidatePackage.binding,
    });
    expect(() => assertSourceSafetyReviewAttestationV1({
      attestation: mutate(attestation),
      binding_digest: sha256DigestCanonicalJsonV1(candidatePackage.binding),
      safety_review_ref: result.details.safety_review_ref as string,
      safety_feedback_ref: result.details.safety_feedback_ref as string,
      source_candidate_package_id: candidatePackage.candidate_package_id,
      source_candidate_package_digest: candidatePackage.package_digest,
      snapshot_digest: candidatePackage.snapshot_digest,
      evidence_bundle_digest: candidatePackage.evidence_bundle_digest,
      safety_policy_version: "safety_policy.v1",
      aggregate_decision: "block",
      aggregate_severity: "critical",
    })).toThrow();
  });

  it("FV-SAFETY-REF-004: unreachable persistence is sanitized unavailable with no ref or handoff", async () => {
    const unavailableStore: TrustedSafetyReviewStore = {
      put: () => { throw new Error("secret transport endpoint and credentials"); },
      resolve: () => undefined,
      resolveSourceSafetyReviewAttestationV1: () => { throw new Error("unreachable"); },
    };
    const { siteCheck } = siteCheckHarness(contraindicatedPackage(), snapshotWithAllergy(), { trustedSafetyReviewStore: unavailableStore });
    const result = await siteCheck.execute("fv-safety-ref-unavailable", defaultSiteCheckArgs());

    expect(result.details).toMatchObject({
      status: "unavailable",
      code: "CLINICAL_SAFETY_REVIEW_PERSISTENCE_UNAVAILABLE",
      reason: "Trusted safety review persistence is unavailable.",
    });
    expect(canonicalizeJsonV1(result)).not.toContain("secret transport endpoint");
    expect(result.details.safety_feedback_ref).toBeUndefined();
    expect(result.details.safety_review_ref).toBeUndefined();
    expect(result.details.final_verifier_handoff).toBeUndefined();
    expect(result.terminate).toBeUndefined();
  });

  it("FV-SAFETY-REF-004: missing canonical persistence store is unavailable with no ref or handoff", async () => {
    const { siteCheck } = siteCheckHarness(contraindicatedPackage(), snapshotWithAllergy(), { trustedSafetyReviewStore: undefined });
    const result = await siteCheck.execute("fv-safety-ref-missing-store", defaultSiteCheckArgs());

    expect(result.details.status).toBe("unavailable");
    expect(result.details.status).not.toBe("passed");
    expect(result.details.safety_feedback_ref).toBeUndefined();
    expect(result.details.safety_review_ref).toBeUndefined();
    expect(result.details.final_verifier_handoff).toBeUndefined();
    expect(result.terminate).toBeUndefined();
  });

  it("FV-SAFETY-REF-004: read-back integrity mismatch is sanitized blocked with no ref or handoff", async () => {
    const backing = createInMemorySafetyReviewStore();
    const corruptStore: TrustedSafetyReviewStore = {
      put: backing.put,
      resolve: (input) => {
        const stored = backing.resolve(input);
        return stored ? { ...stored, aggregate_severity: "low" } : undefined;
      },
      resolveSourceSafetyReviewAttestationV1: backing.resolveSourceSafetyReviewAttestationV1,
    };
    const { siteCheck } = siteCheckHarness(contraindicatedPackage(), snapshotWithAllergy(), { trustedSafetyReviewStore: corruptStore });
    const result = await siteCheck.execute("fv-safety-ref-corrupt", defaultSiteCheckArgs());

    expect(result.details).toMatchObject({
      status: "blocked",
      code: "CLINICAL_SAFETY_REVIEW_PERSISTENCE_INTEGRITY_BLOCKED",
      reason: "Trusted safety review persistence failed integrity validation.",
    });
    expect(result.details.safety_feedback_ref).toBeUndefined();
    expect(result.details.safety_review_ref).toBeUndefined();
    expect(result.details.final_verifier_handoff).toBeUndefined();
    expect(result.terminate).toBeUndefined();
  });

  it("FV-SAFETY-REF-004: read-back rejects inconsistent package and attestation completion times", async () => {
    const backing = createInMemorySafetyReviewStore();
    const corruptStore: TrustedSafetyReviewStore = {
      put: backing.put,
      resolve: (input) => {
        const stored = backing.resolve(input);
        return stored ? { ...stored, generated_at: "2026-06-26T00:00:01.000Z" } : undefined;
      },
      resolveSourceSafetyReviewAttestationV1: backing.resolveSourceSafetyReviewAttestationV1,
    };
    const { siteCheck } = siteCheckHarness(contraindicatedPackage(), snapshotWithAllergy(), { trustedSafetyReviewStore: corruptStore });
    const result = await siteCheck.execute("fv-safety-ref-time-corrupt", defaultSiteCheckArgs());

    expect(result.details).toMatchObject({
      status: "blocked",
      code: "CLINICAL_SAFETY_REVIEW_PERSISTENCE_INTEGRITY_BLOCKED",
    });
    expect(result.details.safety_review_ref).toBeUndefined();
    expect(result.details.final_verifier_handoff).toBeUndefined();
  });

  it("FV-SAFETY-REF-006: rejects the old monolithic/additional-field attestation shape", () => {
    const oldShape = {
      schema_version: "final_verifier_safety_review_attestation.v1",
      safety_review_ref: "safety-review/old",
      safety_review_id: "old",
      safety_feedback_ref: "safety-feedback/old",
      source_candidate_package_id: "source-old",
      source_candidate_package_digest: `sha256:${"1".repeat(64)}`,
      safety_policy_version: "safety_policy.v1",
      aggregate_decision: "allow",
      aggregate_severity: "low",
      resolver_attestation: { resolved_by: "trusted_host", resolver_id: "old" },
    };
    expect(() => assertSourceSafetyReviewAttestationV1({
      attestation: oldShape,
      safety_review_ref: oldShape.safety_review_ref,
      safety_feedback_ref: oldShape.safety_feedback_ref,
      source_candidate_package_id: oldShape.source_candidate_package_id,
      source_candidate_package_digest: oldShape.source_candidate_package_digest,
    })).toThrow();
  });

  it("FV-SAFETY-REF-007: store rejects wrong binding, feedback ref, and tampered source package", async () => {
    const { candidatePackage, reviewStore, result: resultPromise } = completedCriticalReview();
    const result = await resultPromise;
    const input = {
      safety_review_ref: result.details.safety_review_ref as string,
      safety_feedback_ref: result.details.safety_feedback_ref as string,
      binding: candidatePackage.binding,
    };
    expect(reviewStore.resolveSourceSafetyReviewAttestationV1(input).source_candidate_package_id).toBe(candidatePackage.candidate_package_id);
    expect(() => reviewStore.resolveSourceSafetyReviewAttestationV1({ ...input, binding: { ...bindingFixture, case_id: "wrong-case" } })).toThrow(/unresolved/);
    expect(() => reviewStore.resolveSourceSafetyReviewAttestationV1({ ...input, safety_feedback_ref: "wrong-feedback" })).toThrow(/feedback_ref_mismatch/);

    const stored = reviewStore.resolve({ safety_review_ref: input.safety_review_ref, binding: input.binding });
    expect(stored).toBeDefined();
    expect(() => reviewStore.put({ ...stored!, source_candidate_package_id: "wrong-source" })).toThrow();
  });

  it("rejects aggregate declarations that disagree with planner feedback on put", async () => {
    const { candidatePackage, reviewStore, result: resultPromise } = completedCriticalReview();
    const result = await resultPromise;
    const stored = reviewStore.resolve({ safety_review_ref: result.details.safety_review_ref as string, binding: candidatePackage.binding });
    expect(stored).toBeDefined();
    expect(() => reviewStore.put({
      ...stored!,
      aggregate_decision: "allow",
      aggregate_severity: "low",
      source_safety_attestation: {
        ...stored!.source_safety_attestation,
        aggregate_decision: "allow",
        aggregate_severity: "low",
      },
    })).toThrow(/aggregate/);
  });

  it("returns defensive copies so readback mutation cannot alter persisted aggregate integrity", async () => {
    const candidatePackage = contraindicatedPackage();
    const reviewStore = createInMemorySafetyReviewStore();
    const { siteCheck } = siteCheckHarness(candidatePackage, snapshotWithAllergy(), { trustedSafetyReviewStore: reviewStore });
    const result = await siteCheck.execute("fv-safety-readback", defaultSiteCheckArgs());
    const stored = reviewStore.resolve({ safety_review_ref: result.details.safety_review_ref as string, binding: candidatePackage.binding });
    expect(stored).toBeDefined();
    const blockingDecision = stored!.planner_feedback.decisions.find((decision) => decision.decision === "block");
    expect(blockingDecision).toBeDefined();
    Object.assign(blockingDecision!, { decision: "allow", severity: "low" });
    const reread = reviewStore.resolve({
      safety_review_ref: result.details.safety_review_ref as string,
      binding: candidatePackage.binding,
    });
    expect(reread?.planner_feedback.decisions.some((decision) => decision.decision === "block")).toBe(true);
  });
});
