import { describe, expect, it } from "vitest";
import {
  AUTONOMOUS_TOOL_REGISTRY,
  AutonomousToolGateway,
  SnapshotStagePrerequisiteError,
  autonomousLogicalToolNameFromModelName,
  autonomousToolDefinition,
  type AutonomousLogicalToolName,
  type RunRecord,
  type RunSnapshotOptions,
  type SnapshotRunSpec,
  type SnapshotStage,
  type SnapshotStageStepResult,
} from "../../src/index.js";

const expectedNames = [
  "semantic.validate_release",
  "evidence.load_case",
  "evidence.get_case_timeline",
  "evidence.get_semantic_features",
  "knowledge.build_context",
  "evidence.build_bundle",
  "patient_state.build",
  "patient_state.validate",
  "patient_state.lock",
  "planner.build_context",
  "planner.generate_candidates",
  "planner.rank_candidates",
  "safety.site_check",
  "planner.revise_from_safety",
  "final_verifier.verify",
  "final_verifier.build_package",
] as const;

const expectedModelNames = [
  "semantic_validate_release",
  "evidence_load_case",
  "evidence_get_case_timeline",
  "evidence_get_semantic_features",
  "knowledge_build_context",
  "evidence_build_bundle",
  "patient_state_build",
  "patient_state_validate",
  "patient_state_lock",
  "planner_build_context",
  "planner_generate_candidates",
  "planner_rank_candidates",
  "safety_site_check",
  "planner_revise_from_safety",
  "final_verifier_verify",
  "final_verifier_build_package",
] as const;

const expectedDescriptions = [
  "Dotted logical identity: semantic.validate_release. Purpose: validate the semantic release. Single current-stage prerequisite: preflight_validated.",
  "Dotted logical identity: evidence.load_case. Purpose: load the governed case. Single current-stage prerequisite: case_loaded.",
  "Dotted logical identity: evidence.get_case_timeline. Purpose: load the case timeline. Single current-stage prerequisite: case_timeline_loaded.",
  "Dotted logical identity: evidence.get_semantic_features. Purpose: load semantic features. Single current-stage prerequisite: semantic_features_loaded.",
  "Dotted logical identity: knowledge.build_context. Purpose: build the governed knowledge context. Single current-stage prerequisite: knowledge_context_issued.",
  "Dotted logical identity: evidence.build_bundle. Purpose: build the evidence bundle. Single current-stage prerequisite: evidence_bundle_ready.",
  "Dotted logical identity: patient_state.build. Purpose: build the patient-state draft. Single current-stage prerequisite: patient_state_draft_ready.",
  "Dotted logical identity: patient_state.validate. Purpose: validate the patient-state draft. Single current-stage prerequisite: patient_state_validated.",
  "Dotted logical identity: patient_state.lock. Purpose: lock the validated patient state. Single current-stage prerequisite: patient_state_locked.",
  "Dotted logical identity: planner.build_context. Purpose: build the planner context. Single current-stage prerequisite: planner_context_ready.",
  "Dotted logical identity: planner.generate_candidates. Purpose: generate intervention candidates. Single current-stage prerequisite: candidate_package_ready.",
  "Dotted logical identity: planner.rank_candidates. Purpose: rank the candidate package. Single current-stage prerequisite: candidate_ranked.",
  "Dotted logical identity: safety.site_check. Purpose: run the clinical safety site check. Single current-stage prerequisite: safety_reviewed.",
  "Dotted logical identity: planner.revise_from_safety. Purpose: revise candidates from safety feedback. Single current-stage prerequisite: candidate_revised.",
  "Dotted logical identity: final_verifier.verify. Purpose: verify the final candidate and lineage. Single current-stage prerequisite: final_verified.",
  "Dotted logical identity: final_verifier.build_package. Purpose: build the terminal package. Single current-stage prerequisite: terminal_package_built.",
] as const;

const spec = {
  pipelineVersion: "pipeline.v1",
  scenarioId: "scenario",
  caseId: "case",
  patientId: "patient",
  landmarkId: "landmark",
  objectiveId: "objective",
  attemptId: "attempt",
  trustedTime: "2026-07-17T00:00:00.000Z",
  fingerprintMaterial: {},
  policyVersions: {},
  promptVersions: {},
  toolVersions: {},
} satisfies SnapshotRunSpec;

function run(currentStage: string, executionStatus: RunRecord["executionStatus"] = "running"): RunRecord {
  const now = new Date("2026-07-17T00:00:00.000Z");
  return {
    runId: "run",
    inputFingerprint: "f".repeat(64),
    pipelineVersion: "pipeline.v1",
    scenarioId: "scenario",
    caseId: "case",
    patientId: "patient",
    landmarkId: "landmark",
    objectiveId: "objective",
    trustedTime: now,
    currentStage,
    executionStatus,
    revisionRound: 0,
    version: 1,
    executionEpoch: 1,
    currentAttemptId: "attempt",
    createdAt: now,
    updatedAt: now,
  };
}

function stageResult(stage: SnapshotStage): SnapshotStageStepResult {
  const terminal = stage === "terminal_package_built";
  return {
    requestedStage: stage,
    executedStages: terminal ? [stage, "persisted"] : [stage],
    run: run(terminal ? "terminated" : stage, terminal ? "completed" : "running"),
    outcome: terminal ? {
      kind: "ClinicalTerminal",
      runId: "run",
      packageKind: "Recommendation",
      terminalPackageRef: "internal-only-ref",
      terminalPackageDigest: "f".repeat(64),
    } : undefined,
  };
}

describe("autonomous all-tools gateway", () => {
  it("freezes exactly the approved 16 logical tools with closed empty schemas and no host operation", () => {
    expect(AUTONOMOUS_TOOL_REGISTRY.map((entry) => entry.logicalName)).toEqual(expectedNames);
    expect(AUTONOMOUS_TOOL_REGISTRY.map((entry) => entry.modelName)).toEqual(expectedModelNames);
    expect(AUTONOMOUS_TOOL_REGISTRY.map((entry) => entry.description)).toEqual(expectedDescriptions);
    expect(new Set(AUTONOMOUS_TOOL_REGISTRY.map((entry) => entry.modelName)).size).toBe(16);
    expect(AUTONOMOUS_TOOL_REGISTRY.every((entry) => /^[A-Za-z0-9_-]+$/.test(entry.modelName))).toBe(true);
    expect(AUTONOMOUS_TOOL_REGISTRY.every((entry) => entry.modelName.length <= 64)).toBe(true);
    expect(AUTONOMOUS_TOOL_REGISTRY.every((entry) => entry.modelName === entry.logicalName.replaceAll(".", "_"))).toBe(true);
    expect(expectedModelNames.map(autonomousLogicalToolNameFromModelName)).toEqual(expectedNames);
    expect(autonomousLogicalToolNameFromModelName("semantic.validate_release")).toBeUndefined();
    expect(autonomousLogicalToolNameFromModelName("unknown_tool")).toBeUndefined();
    expect(new Set(AUTONOMOUS_TOOL_REGISTRY.map((entry) => entry.stage)).size).toBe(16);
    expect(AUTONOMOUS_TOOL_REGISTRY.every((entry) => Object.isFrozen(entry))).toBe(true);
    expect(Object.isFrozen(AUTONOMOUS_TOOL_REGISTRY)).toBe(true);
    for (const entry of AUTONOMOUS_TOOL_REGISTRY) {
      const schema = entry.parameters as unknown as Record<string, unknown>;
      expect(schema.type).toBe("object");
      expect(schema.properties).toEqual({});
      expect(schema.additionalProperties).toBe(false);
      expect(entry.operation.startsWith("host.")).toBe(false);
      expect(entry.description).toMatch(new RegExp(
        `^Dotted logical identity: ${entry.logicalName.replaceAll(".", "\\.")}\\. Purpose: .+\\. Single current-stage prerequisite: ${entry.stage}\\.$`,
      ));
    }
  });

  it.each(expectedNames)("binds %s to its frozen stage without accepting model arguments", async (logicalName) => {
    const definition = autonomousToolDefinition(logicalName);
    const calls: Array<{ stage: SnapshotStage; drain: boolean; stageMaxAttempts: 1 }> = [];
    const gateway = new AutonomousToolGateway(
      spec,
      {} as RunSnapshotOptions,
      async (_spec, stage, _options, executionOptions) => {
        calls.push({
          stage,
          drain: executionOptions.drainHostPersistence,
          stageMaxAttempts: executionOptions.stageMaxAttempts,
        });
        return stageResult(stage);
      },
    );
    const result = await gateway.execute(logicalName as AutonomousLogicalToolName);
    expect(calls).toEqual([{ stage: definition.stage, drain: true, stageMaxAttempts: 1 }]);
    expect(result.observation).toMatchObject({ logical_tool: logicalName, status: "accepted" });
  });

  it("uses fresh-operation observer deltas instead of nominal replayed stage counts", async () => {
    let counts = { pi: 7, host: 3 };
    const gateway = new AutonomousToolGateway(
      spec,
      {} as RunSnapshotOptions,
      async (_spec, stage) => {
        counts = { pi: 8, host: 3 };
        return { ...stageResult(stage), executedStages: ["preflight_validated", stage] };
      },
      () => counts,
    );
    const result = await gateway.execute("evidence.load_case");
    expect(result).toMatchObject({ internal_pi_operation_calls: 1, host_operation_calls: 0 });
  });

  it("returns a sanitized mutation-free prerequisite rejection", async () => {
    const gateway = new AutonomousToolGateway(
      spec,
      {} as RunSnapshotOptions,
      async () => { throw new SnapshotStagePrerequisiteError("final_verified", "case_loaded"); },
    );
    await expect(gateway.execute("final_verifier.verify")).resolves.toEqual({
      observation: {
        logical_tool: "final_verifier.verify",
        status: "rejected",
        code: "PREREQUISITE_NOT_READY",
        stage: "case_loaded",
        retryable: false,
        terminal: false,
      },
      execution_effect: "none",
      internal_pi_operation_calls: 0,
      host_operation_calls: 0,
    });
  });
});
