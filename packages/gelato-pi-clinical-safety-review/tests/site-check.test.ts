import { describe, expect, it, vi } from "vitest";
import { canonicalizeJsonV1, computeSafetyFeedbackDigestV1, deriveSafetyContextRefV1 } from "@gelato/schemas";
import { createClinicalSafetyReviewTools } from "../src/tools/clinical-safety-review-tools.ts";
import { buildSafetyFeedback } from "../src/feedback/build-safety-feedback.ts";
import { createClinicalSafetyReviewBeforeToolCall } from "../src/guardrails.ts";
import { createInMemorySafetyFeedbackStore } from "../src/stores/in-memory-safety-feedback-store.ts";
import { createInMemorySafetyReviewStore } from "../src/stores/in-memory-safety-review-store.ts";
import {
  bindingFixture,
  buildCandidatePackage,
  contraindicatedPackage,
  defaultSiteCheckArgs,
  emptySnapshot,
  readyMedicationCandidate,
  safetyContextArtifact,
  siteCheckHarness,
  snapshotWithAllergy,
  SITE_CHECK_CLOCK,
} from "./fixtures.ts";

const TOOL_NAME = "pi_clinical_safety_review.site_check";

const LOCKED_FEEDBACK_CANONICAL_JSON = "{\"decisions\":[{\"candidate_id\":\"cand-contra\",\"decision\":\"block\",\"reason_codes\":[\"drug_allergy_contraindication\"],\"severity\":\"critical\"},{\"candidate_id\":\"cand-safe\",\"decision\":\"allow\",\"reason_codes\":[\"no_safety_findings\"],\"severity\":\"low\"}],\"planner_context_digest\":\"sha256:5555555555555555555555555555555555555555555555555555555555555555\",\"safety_policy_version\":\"safety_policy.v1\",\"safety_review_id\":\"safety_review_v1_2f9af5a4a56800f1cd4bb4b7349be800\",\"schema_version\":\"safety_feedback.v1\",\"snapshot_digest\":\"sha256:1111111111111111111111111111111111111111111111111111111111111111\",\"source_candidate_package_digest\":\"sha256:7f258973c5ceeed452ef6f50da5598d2469c65c97e16ff20c91083631180dfa1\",\"source_candidate_package_id\":\"candidate_package_v1_37e2a54b71e0d0e9ecc9a07198a8e8d3\"}";
const LOCKED_NORMALIZED_REVIEW_CANONICAL_JSON = "{\"aggregate_decision\":\"block\",\"aggregate_severity\":\"critical\",\"binding\":{\"case_id\":\"case-1\",\"evidence_bundle_digest\":\"sha256:2222222222222222222222222222222222222222222222222222222222222222\",\"evidence_bundle_id\":\"evidence_bundle_v1_22222222222222222222222222222222\",\"evidence_policy_version\":\"evidence_policy.v1\",\"objective_digest\":\"sha256:3333333333333333333333333333333333333333333333333333333333333333\",\"objective_id\":\"objective-1\",\"objective_type\":\"systemic_therapy\",\"patient_id\":\"patient-1\",\"patient_state_schema_version\":\"patient_state.v1\",\"practice_region\":\"US\",\"run_id\":\"run-safety-0\",\"snapshot_digest\":\"sha256:1111111111111111111111111111111111111111111111111111111111111111\",\"snapshot_id\":\"snapshot-1\",\"treatment_region\":\"US\"},\"check_results\":[{\"allowed_for_clinician_display\":true,\"candidate_id\":\"cand-contra\",\"check_id\":\"drug_allergy:cand-contra\",\"check_type\":\"drug_allergy\",\"decision\":\"block\",\"knowledge_evidence_refs\":[],\"patient_evidence_refs\":[],\"reason_codes\":[\"drug_allergy_contraindication\"],\"reasons\":[\"Candidate medication conflicts with a recorded patient allergy.\"],\"requires_human_review\":true,\"schema_version\":\"clinical_safety_check_result.v1\",\"severity\":\"critical\",\"structured_rule_refs\":[\"intrinsic:self_allergen\"],\"suggested_revision\":\"Select an alternative agent without the contraindicated allergen.\"}],\"evidence_bundle_digest\":\"sha256:2222222222222222222222222222222222222222222222222222222222222222\",\"generated_at\":\"<trusted-timestamp>\",\"planner_context_digest\":\"sha256:5555555555555555555555555555555555555555555555555555555555555555\",\"planner_context_id\":\"planner-context-1\",\"planner_feedback\":{\"decisions\":[{\"candidate_id\":\"cand-contra\",\"decision\":\"block\",\"reason_codes\":[\"drug_allergy_contraindication\"],\"severity\":\"critical\"},{\"candidate_id\":\"cand-safe\",\"decision\":\"allow\",\"reason_codes\":[\"no_safety_findings\"],\"severity\":\"low\"}],\"planner_context_digest\":\"sha256:5555555555555555555555555555555555555555555555555555555555555555\",\"safety_policy_version\":\"safety_policy.v1\",\"safety_review_id\":\"safety_review_v1_2f9af5a4a56800f1cd4bb4b7349be800\",\"schema_version\":\"safety_feedback.v1\",\"snapshot_digest\":\"sha256:1111111111111111111111111111111111111111111111111111111111111111\",\"source_candidate_package_digest\":\"sha256:7f258973c5ceeed452ef6f50da5598d2469c65c97e16ff20c91083631180dfa1\",\"source_candidate_package_id\":\"candidate_package_v1_37e2a54b71e0d0e9ecc9a07198a8e8d3\"},\"policy_summary\":{\"clinical_safety_review_only\":true,\"critical_block_terminates\":true,\"downstream_final_verifier_required\":true,\"no_final_recommendation\":true,\"no_order_entry\":true},\"safety_policy_version\":\"safety_policy.v1\",\"safety_review_id\":\"safety_review_v1_2f9af5a4a56800f1cd4bb4b7349be800\",\"schema_version\":\"clinical_safety_review_package.v1\",\"snapshot_digest\":\"sha256:1111111111111111111111111111111111111111111111111111111111111111\",\"source_candidate_package_digest\":\"sha256:7f258973c5ceeed452ef6f50da5598d2469c65c97e16ff20c91083631180dfa1\",\"source_candidate_package_id\":\"candidate_package_v1_37e2a54b71e0d0e9ecc9a07198a8e8d3\",\"source_safety_attestation\":{\"aggregate_decision\":\"block\",\"aggregate_severity\":\"critical\",\"binding_digest\":\"sha256:78a85d80e5b73545ebd2bdf18fda0d6da0d7b6a8a3d926b0abaaca60c0f2a000\",\"evidence_bundle_digest\":\"sha256:2222222222222222222222222222222222222222222222222222222222222222\",\"producer_attestation\":{\"package_name\":\"@gelato/pi-clinical-safety-review\",\"policy_id\":\"oncoloop-pi-clinical-safety-review-v1\",\"produced_by\":\"pi_clinical_safety_review.site_check\"},\"review_completed_at\":\"<trusted-timestamp>\",\"safety_feedback_ref\":\"safetyfb_v1_139e0482b50c56d251d81d9622887ef4\",\"safety_policy_version\":\"safety_policy.v1\",\"safety_review_id\":\"safety_review_v1_2f9af5a4a56800f1cd4bb4b7349be800\",\"safety_review_ref\":\"safetyreview_v1_b934231e6a9de61a4f8cd174a0f8743f\",\"schema_version\":\"source_safety_review_attestation.v1\",\"snapshot_digest\":\"sha256:1111111111111111111111111111111111111111111111111111111111111111\",\"source_candidate_package_digest\":\"sha256:7f258973c5ceeed452ef6f50da5598d2469c65c97e16ff20c91083631180dfa1\",\"source_candidate_package_id\":\"candidate_package_v1_37e2a54b71e0d0e9ecc9a07198a8e8d3\"}}";

describe("disabled behavior locks (LOCK-001..003)", () => {
  it("LOCK-001 pins exact feedback identity, aggregate, status, and handoff", async () => {
    const pkg = contraindicatedPackage();
    const { siteCheck, feedbackStore } = siteCheckHarness(pkg, snapshotWithAllergy());
    const result = await siteCheck.execute("lock-001", defaultSiteCheckArgs());
    const feedback = feedbackStore.resolve({
      safety_feedback_ref: result.details.safety_feedback_ref!,
      source_candidate_package_id: pkg.candidate_package_id,
      binding: pkg.binding,
    }).safety_feedback;

    expect(canonicalizeJsonV1(feedback)).toBe(LOCKED_FEEDBACK_CANONICAL_JSON);
    expect(computeSafetyFeedbackDigestV1(feedback)).toBe("sha256:139e0482b50c56d251d81d9622887ef4c38993ca7448d10af948cecef64f96a7");
    expect(result.details.safety_feedback_ref).toBe("safetyfb_v1_139e0482b50c56d251d81d9622887ef4");
    expect(result.details.safety_review_id).toBe("safety_review_v1_2f9af5a4a56800f1cd4bb4b7349be800");
    expect(result.details.safety_review_ref).toBe("safetyreview_v1_b934231e6a9de61a4f8cd174a0f8743f");
    expect(result.details.safety_review_audit_ref).toBe("safetyreview_v1_b934231e6a9de61a4f8cd174a0f8743f");
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
    expect(result.details.aggregate_severity).toBe("critical");
    expect(result.details.final_verifier_handoff).toEqual({
      schema_version: "final_verifier_pipeline_handoff.v1",
      candidate_package_ref: "candidate-package-ref-1",
      candidate_package_digest: "sha256:7f258973c5ceeed452ef6f50da5598d2469c65c97e16ff20c91083631180dfa1",
      safety_review_ref: "safetyreview_v1_b934231e6a9de61a4f8cd174a0f8743f",
      safety_feedback_ref: "safetyfb_v1_139e0482b50c56d251d81d9622887ef4",
      package_path: "HumanReview",
      critical_safety_block: true,
      terminate_before_final_verifier: false,
    });
  });

  it("LOCK-002 pins the exact disabled audit after normalizing only trusted timestamps", async () => {
    const pkg = contraindicatedPackage();
    const { siteCheck, reviewStore } = siteCheckHarness(pkg, snapshotWithAllergy());
    const result = await siteCheck.execute("lock-002", defaultSiteCheckArgs());
    const stored = reviewStore.resolve({ safety_review_ref: result.details.safety_review_ref!, binding: pkg.binding });
    expect(stored).toBeDefined();
    const normalized = {
      ...stored!,
      generated_at: "<trusted-timestamp>",
      source_safety_attestation: {
        ...stored!.source_safety_attestation,
        review_completed_at: "<trusted-timestamp>",
      },
    };

    expect(canonicalizeJsonV1(normalized)).toBe(LOCKED_NORMALIZED_REVIEW_CANONICAL_JSON);
    expect("regional_feasibility_audit" in stored!).toBe(false);
    expect("regional_feasibility_summary" in stored!).toBe(false);
    expect(canonicalizeJsonV1(stored!)).not.toContain("review_domain");
  });

  it("LOCK-003 never calls the dedicated resolver in default disabled non-strict mode", async () => {
    const resolver = vi.fn(() => {
      throw new Error("disabled mode must not resolve safety context");
    });
    const { siteCheck } = siteCheckHarness(contraindicatedPackage(), snapshotWithAllergy(), {
      trustedSafetyContextResolver: resolver,
    } as never);
    const result = await siteCheck.execute("lock-003", {
      ...defaultSiteCheckArgs(),
      safety_context_ref: "safety-context-ref-ignored",
    });

    expect(result.details.status).toBe("blocked");
    expect(result.details.safety_review_id).toBe("safety_review_v1_2f9af5a4a56800f1cd4bb4b7349be800");
    expect(result.details.safety_feedback_ref).toBe("safetyfb_v1_139e0482b50c56d251d81d9622887ef4");
    expect(result.details.safety_review_ref).toBe("safetyreview_v1_b934231e6a9de61a4f8cd174a0f8743f");
    expect(result.details.aggregate_decision).toBe("block");
    expect(result.details.aggregate_severity).toBe("critical");
    expect(resolver).not.toHaveBeenCalled();
  });
});

describe("site_check fail-closed + decision surface (G)", () => {
  it("rejects direct candidate_package JSON injected into closed args (failed)", async () => {
    const { siteCheck } = siteCheckHarness(contraindicatedPackage(), snapshotWithAllergy());
    const result = await siteCheck.execute("g-1", { ...defaultSiteCheckArgs(), candidate_package: { foo: 1 } });
    expect(result.details.status).toBe("failed");
    expect(result.details.code).toBe("CLINICAL_SAFETY_REVIEW_ARGS_INVALID");
  });

  it("blocks direct-input bypass keys in the beforeToolCall guardrail", async () => {
    const before = createClinicalSafetyReviewBeforeToolCall();
    const blocked = await before({ toolCall: { name: TOOL_NAME }, args: { ...defaultSiteCheckArgs(), locked_snapshot: {} } } as never);
    expect(blocked?.block).toBe(true);
  });

  it("blocks when the resolved candidate package binding does not match the call binding", async () => {
    const pkg = contraindicatedPackage();
    const { siteCheck } = siteCheckHarness(pkg, snapshotWithAllergy());
    const mismatchedBinding = { ...bindingFixture, run_id: "different-run" };
    const result = await siteCheck.execute("g-3", defaultSiteCheckArgs(mismatchedBinding));
    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("CLINICAL_SAFETY_REVIEW_CANDIDATE_PACKAGE_BLOCKED");
  });

  it("blocks when the resolved candidate package digest is tampered", async () => {
    const tampered = { ...contraindicatedPackage(), package_digest: `sha256:${"0".repeat(64)}` };
    const [siteCheck] = createClinicalSafetyReviewTools({
      trustedRuntimeClock: SITE_CHECK_CLOCK,
      trustedCandidatePackageResolver: () => tampered,
      trustedSafetyReviewInputResolver: () => ({ locked_snapshot: snapshotWithAllergy() }),
      trustedSafetyFeedbackStore: createInMemorySafetyFeedbackStore(),
      trustedSafetyReviewStore: createInMemorySafetyReviewStore(),
    });
    const result = await siteCheck.execute("g-4", defaultSiteCheckArgs());
    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("CLINICAL_SAFETY_REVIEW_CANDIDATE_PACKAGE_BLOCKED");
  });

  it("persists and continues to final verifier on a critical allergy block", async () => {
    const { siteCheck } = siteCheckHarness(contraindicatedPackage(), snapshotWithAllergy());
    const result = await siteCheck.execute("g-5", defaultSiteCheckArgs());
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
    expect(result.details.aggregate_severity).toBe("critical");
    expect(result.terminate).toBeUndefined();
    expect(typeof result.details.safety_review_ref).toBe("string");
    expect(result.details.final_verifier_handoff).toMatchObject({
      package_path: "HumanReview",
      critical_safety_block: true,
      terminate_before_final_verifier: false,
    });
  });

  it("returns unavailable (not passed) when no resolvers are configured", async () => {
    const [siteCheck] = createClinicalSafetyReviewTools();
    const result = await siteCheck.execute("g-6", defaultSiteCheckArgs());
    expect(result.details.status).toBe("unavailable");
    expect(result.details.status).not.toBe("passed");
  });

  it("passes with aggregate allow when no rule fires", async () => {
    const pkg = buildCandidatePackage([readyMedicationCandidate("cand-1", "rxnorm:safe-drug")]);
    const { siteCheck } = siteCheckHarness(pkg, emptySnapshot());
    const result = await siteCheck.execute("g-7", defaultSiteCheckArgs());
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("allow");
    expect(result.terminate).toBeUndefined();
    expect(typeof result.details.safety_feedback_ref).toBe("string");
  });

  it("rejects empty decisions when the source package still has ready candidates", () => {
    const pkg = buildCandidatePackage([readyMedicationCandidate("cand-ready", "rxnorm:safe-drug")]);
    expect(() => buildSafetyFeedback({
      candidatePackage: pkg,
      safetyReviewId: "safety-review-ready-empty",
      safetyPolicyVersion: "safety_policy.v1",
      decisions: [],
    })).toThrow(/missing_decisions/);
  });

  it("blocks (terminate false) on a non-critical interaction block", async () => {
    const pkg = buildCandidatePackage([readyMedicationCandidate("cand-1", "rxnorm:warfarin")]);
    const snapshot = { ...emptySnapshot(), active_medications: [{ medication_code: "rxnorm:aspirin" }] };
    const { siteCheck } = siteCheckHarness(pkg, snapshot);
    const result = await siteCheck.execute("g-8", defaultSiteCheckArgs());
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
    expect(result.details.aggregate_severity).toBe("high");
    expect(result.terminate).toBeUndefined();
  });

  it("passes with aggregate warn on a monitorable interaction", async () => {
    const pkg = buildCandidatePackage([readyMedicationCandidate("cand-1", "rxnorm:simvastatin")]);
    const snapshot = { ...emptySnapshot(), active_medications: [{ medication_code: "rxnorm:clarithromycin" }] };
    const { siteCheck } = siteCheckHarness(pkg, snapshot);
    const result = await siteCheck.execute("g-9", defaultSiteCheckArgs());
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("warn");
  });

  it("passes with aggregate require_review on an unmet biomarker prerequisite", async () => {
    const pkg = buildCandidatePackage([readyMedicationCandidate("cand-1", "rxnorm:trastuzumab")]);
    const { siteCheck } = siteCheckHarness(pkg, emptySnapshot());
    const result = await siteCheck.execute("g-10", defaultSiteCheckArgs());
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("passes with aggregate abstain and persists canonical refs when there is no actionable candidate", async () => {
    const nonActionable = {
      ...readyMedicationCandidate("cand-ref", "rxnorm:safe-drug"),
      candidate_category: "reference_only" as const,
      action: undefined,
      requires_safety_review: false,
      patient_evidence_refs: [],
      knowledge_supports: [],
    };
    const pkg = buildCandidatePackage([nonActionable]);
    const { siteCheck, feedbackStore } = siteCheckHarness(pkg, emptySnapshot());
    const result = await siteCheck.execute("g-11", defaultSiteCheckArgs());
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("abstain");
    expect(typeof result.details.safety_feedback_ref).toBe("string");
    expect(typeof result.details.safety_review_ref).toBe("string");
    expect(feedbackStore.resolve({
      safety_feedback_ref: result.details.safety_feedback_ref as string,
      source_candidate_package_id: pkg.candidate_package_id,
      binding: pkg.binding,
    }).safety_feedback.decisions).toEqual([]);
    expect(result.details.final_verifier_handoff).toMatchObject({
      package_path: "Abstention",
      terminate_before_final_verifier: false,
    });
  });
});

describe("site_check strict safety context fail-closed (L1)", () => {
  const pkg = () => buildCandidatePackage([readyMedicationCandidate("cand-1", "rxnorm:safe-drug")]);

  it("returns unavailable (not passed) when strict context is requested without a safety_context_ref", async () => {
    const { siteCheck } = siteCheckHarness(pkg(), emptySnapshot());
    const result = await siteCheck.execute("l1-1", { ...defaultSiteCheckArgs(), request_strict_safety_context: true });
    expect(result.details.status).toBe("unavailable");
    expect(result.details.status).not.toBe("passed");
    expect(result.details.code).toBe("CLINICAL_SAFETY_REVIEW_STRICT_SAFETY_CONTEXT_REQUIRED");
  });

  it("returns unavailable (not passed) when a strict safety_context_ref does not resolve to a safety context", async () => {
    const { siteCheck } = siteCheckHarness(pkg(), emptySnapshot());
    const result = await siteCheck.execute("l1-2", { ...defaultSiteCheckArgs(), safety_context_ref: "safety-context-ref-1", request_strict_safety_context: true });
    expect(result.details.status).toBe("unavailable");
    expect(result.details.status).not.toBe("passed");
    expect(result.details.code).toBe("CLINICAL_SAFETY_REVIEW_STRICT_SAFETY_CONTEXT_UNRESOLVED");
  });

  it("proceeds when a strict safety_context_ref resolves to a safety context", async () => {
    const candidatePackage = pkg();
    const contextArtifact = safetyContextArtifact(candidatePackage, [], { regional_feasibility: undefined });
    const { siteCheck } = siteCheckHarness(candidatePackage, emptySnapshot(), {
      trustedSafetyContextResolver: () => ({ status: "resolved", artifact: contextArtifact }),
    });
    const result = await siteCheck.execute("l1-3", { ...defaultSiteCheckArgs(), safety_context_ref: deriveSafetyContextRefV1(contextArtifact), request_strict_safety_context: true });
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("allow");
  });
});

describe("site_check snapshot binding fail-closed (M2)", () => {
  const pkg = () => buildCandidatePackage([readyMedicationCandidate("cand-1", "rxnorm:safe-drug")]);

  it("does not pass when the resolved snapshot digest does not match the binding", async () => {
    const snapshot = { ...emptySnapshot(), snapshot_digest: `sha256:${"9".repeat(64)}` };
    const { siteCheck } = siteCheckHarness(pkg(), snapshot);
    const result = await siteCheck.execute("m2-1", defaultSiteCheckArgs());
    expect(result.details.status).not.toBe("passed");
    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("CLINICAL_SAFETY_REVIEW_INPUT_BLOCKED");
  });

  it("does not pass when the resolved snapshot patient_id does not match the binding", async () => {
    const snapshot = { ...emptySnapshot(), patient_id: "patient-wrong" };
    const { siteCheck } = siteCheckHarness(pkg(), snapshot);
    const result = await siteCheck.execute("m2-2", defaultSiteCheckArgs());
    expect(result.details.status).not.toBe("passed");
    expect(result.details.status).toBe("blocked");
  });

  it("does not pass when the resolved snapshot omits the binding digest/patient_id", async () => {
    const snapshot = { allergies: [], active_medications: [], biomarkers: [], planned_doses: [] };
    const { siteCheck } = siteCheckHarness(pkg(), snapshot);
    const result = await siteCheck.execute("m2-3", defaultSiteCheckArgs());
    expect(result.details.status).not.toBe("passed");
    expect(result.details.status).toBe("blocked");
  });
});
