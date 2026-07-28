import { describe, expect, it } from "vitest";
import {
  adaptSafetyResult,
  assertSnapshotStageDefinition,
  assertCompletedStagePrefix,
  assertSnapshotSuccessTransition,
  nextSnapshotState,
  SNAPSHOT_STAGES,
  SNAPSHOT_STAGE_CATALOG,
  SNAPSHOT_SUCCESSFUL_OPERATION_ORDER,
  validateSnapshotCheckpoint,
} from "../../src/index.js";

const digest = "a".repeat(64);

function validCheckpoint() {
  return {
    identities: { patient_id: "patient-1" },
    refs: { checkpoint_ref: "checkpoint/ref-1" },
    digests: { checkpoint_digest: digest },
    versions: { schema: "v1" },
    decisions: { status: "passed" },
  };
}

describe("closed Snapshot state machine and catalog", () => {
  it("has exactly one success successor per active state and rejects skips", () => {
    expect(nextSnapshotState("created")).toBe("preflight_validated");
    for (let index = 0; index < SNAPSHOT_STAGES.length - 1; index += 1) {
      const stage = SNAPSHOT_STAGES[index]!;
      const next = SNAPSHOT_STAGES[index + 1]!;
      expect(nextSnapshotState(stage)).toBe(next);
      expect(() => assertSnapshotSuccessTransition(stage, next)).not.toThrow();
      expect(() => assertSnapshotSuccessTransition(stage, SNAPSHOT_STAGES[index + 2] ?? "terminated")).toThrow("illegal_snapshot_transition");
    }
    expect(nextSnapshotState("persisted")).toBe("terminated");
    expect(nextSnapshotState("terminated")).toBeUndefined();
    expect(() => assertCompletedStagePrefix(SNAPSHOT_STAGES.slice(0, 7), SNAPSHOT_STAGES[7]!)).not.toThrow();
    expect(() => assertCompletedStagePrefix([SNAPSHOT_STAGES[0]!, SNAPSHOT_STAGES[2]!], SNAPSHOT_STAGES[3]!)).toThrow("snapshot_stage_prefix_invalid");
  });

  it("pins the approved zero-insertion operation order and role-tagged catalog", () => {
    expect(SNAPSHOT_STAGE_CATALOG.map((entry) => entry.stage)).toEqual(SNAPSHOT_STAGES);
    expect(SNAPSHOT_SUCCESSFUL_OPERATION_ORDER).toEqual([
      "semantic_validate_release",
      "pi_evidence.load_case",
      "pi_evidence.get_case_timeline",
      "pi_evidence.get_semantic_features",
      "pi_knowledge_warehouse.build_context",
      "host.prepare_knowledge_context",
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
      "host.persist_and_evaluate",
    ]);
    expect(new Set(SNAPSHOT_STAGE_CATALOG.map((entry) => entry.operationRole)).size).toBe(SNAPSHOT_STAGE_CATALOG.length);
  });

  it("deep-freezes every exported stage and catalog structure", () => {
    expect(Object.isFrozen(SNAPSHOT_STAGES)).toBe(true);
    expect(Object.isFrozen(SNAPSHOT_STAGE_CATALOG)).toBe(true);
    expect(Object.isFrozen(SNAPSHOT_SUCCESSFUL_OPERATION_ORDER)).toBe(true);
    for (const definition of SNAPSHOT_STAGE_CATALOG) {
      expect(Object.isFrozen(definition)).toBe(true);
      expect(Object.isFrozen(definition.operations)).toBe(true);
      expect(Object.isFrozen(definition.requiredInputRoles)).toBe(true);
      expect(Object.isFrozen(definition.retryableUnavailableCodes)).toBe(true);
      expect(Object.isFrozen(definition.retryableUnavailableReasonCodes)).toBe(true);
    }
    expect(() => (SNAPSHOT_STAGES as unknown as string[]).push("unknown")).toThrow();
    expect(() => (SNAPSHOT_STAGE_CATALOG[4]!.operations as string[]).reverse()).toThrow();
    expect(SNAPSHOT_STAGE_CATALOG.map((entry) => entry.stage)).toEqual(SNAPSHOT_STAGES);
  });

  it("uses only exact public retry codes and narrow final-verifier reason allowlists", () => {
    const byStage = new Map(SNAPSHOT_STAGE_CATALOG.map((entry) => [entry.stage, entry]));
    expect(byStage.get("knowledge_context_issued")?.retryableUnavailableCodes).toEqual([]);
    expect(byStage.get("evidence_bundle_ready")?.retryableUnavailableCodes).toContain("KNOWLEDGE_CONTEXT_UNAVAILABLE");
    expect(byStage.get("evidence_bundle_ready")?.retryableUnavailableCodes).toContain("EVIDENCE_BUNDLE_STORE_READ_FAILED");
    expect(byStage.get("safety_reviewed")?.retryableUnavailableCodes).toEqual(["CLINICAL_SAFETY_REVIEW_PERSISTENCE_UNAVAILABLE"]);
    expect(byStage.get("planner_context_ready")?.retryableUnavailableCodes).toEqual([]);
    expect(byStage.get("candidate_revised")?.retryableUnavailableCodes).toEqual([]);
    expect(byStage.get("final_verified")?.retryableUnavailableCodes).toEqual([]);
    expect(byStage.get("final_verified")?.retryableUnavailableReasonCodes).toContain("final_verification_store_read_error");
    expect(byStage.get("final_verified")?.retryableUnavailableReasonCodes).toContain("final_verification_store_write_error");
    expect(byStage.get("terminal_package_built")?.retryableUnavailableReasonCodes).toContain("final_verifier_package_store_read_error");
    expect(byStage.get("terminal_package_built")?.retryableUnavailableReasonCodes).toContain("final_verifier_package_store_write_error");
  });

  it.each([
    ["omitted", ["pi_knowledge_warehouse.build_context"]],
    ["reordered", ["host.prepare_knowledge_context", "pi_knowledge_warehouse.build_context"]],
    ["unknown", ["pi_knowledge_warehouse.build_context", "unknown.operation"]],
  ])("rejects a catalog definition with an %s operation before it can execute", (_label, operations) => {
    const approved = SNAPSHOT_STAGE_CATALOG[4]!;
    expect(() => assertSnapshotStageDefinition({ ...approved, operations })).toThrow("snapshot_stage_catalog_definition_invalid");
  });

  it("persists only explicit checkpoint roles and safe identifier/ref/digest/version/decision forms", () => {
    const checkpoint = validateSnapshotCheckpoint(validCheckpoint());
    expect(checkpoint).toEqual(validCheckpoint());
    expect(Object.isFrozen(checkpoint)).toBe(true);
    expect(Object.isFrozen(checkpoint.identities)).toBe(true);

    expect(() => validateSnapshotCheckpoint({
      ...validCheckpoint(),
      identities: { patient_name: "Jane Doe" },
    })).toThrow("checkpoint_identities_invalid");
    expect(() => validateSnapshotCheckpoint({
      ...validCheckpoint(),
      refs: { checkpoint_ref: "Patient has metastatic disease and raw clinical narrative" },
    })).toThrow("checkpoint_refs_invalid");
    expect(() => validateSnapshotCheckpoint({
      ...validCheckpoint(),
      refs: { checkpoint_ref: "https://example.invalid/raw-clinical-record" },
    })).toThrow("checkpoint_refs_invalid");
    expect(() => validateSnapshotCheckpoint({
      ...validCheckpoint(),
      digests: { checkpoint_digest: "not-a-digest" },
    })).toThrow("checkpoint_digests_invalid");
    expect(() => validateSnapshotCheckpoint({
      ...validCheckpoint(),
      versions: { schema: "raw clinical narrative" },
    })).toThrow("checkpoint_versions_invalid");
    expect(() => validateSnapshotCheckpoint({
      ...validCheckpoint(),
      decisions: { decision: "pretend the safety review passed" },
    })).toThrow("checkpoint_decisions_invalid");
  });

  it("requires durable Safety refs on pass and nested persisted handoff on a continuable block", () => {
    expect(adaptSafetyResult({ details: { status: "passed" } }).technicalStatus).toBe("blocked");
    const complete = {
      status: "blocked",
      safety_feedback_ref: "feedback",
      safety_review_ref: "review",
      final_verifier_handoff: { terminate_before_final_verifier: false },
    };
    expect(adaptSafetyResult({ details: complete }).continuableSafetyBlock).toBe(true);
    expect(adaptSafetyResult({ details: { ...complete, safety_review_ref: undefined } }).continuableSafetyBlock).toBe(false);
  });
});
