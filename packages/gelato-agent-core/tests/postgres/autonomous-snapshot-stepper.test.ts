import { expect, it, vi } from "vitest";
import {
  AutonomousToolGateway,
  digestCanonical,
  SNAPSHOT_STAGES,
  SNAPSHOT_SUCCESSFUL_OPERATION_ORDER,
  executeOneSnapshotStage,
  type RunEvent,
  type SnapshotStage,
} from "../../src/index.js";
import {
  createReferenceSnapshotExecution,
  executeReferenceScenario,
  type ReferenceScenarioInput,
  type ReferenceSnapshotExecution,
} from "../../src/runtime/reference-scenario-harness.js";
import { createIsolatedDatabase, describePostgres } from "./test-database.js";

function input(label: string, calls?: string[]): ReferenceScenarioInput {
  return {
    identity: {
      scenarioId: `scenario:${label}`,
      caseId: `case:${label}`,
      patientId: `patient:${label}`,
      landmarkId: `landmark:${label}`,
      objectiveId: `objective:${label}`,
    },
    regionId: "us-east-reference",
    trustedTime: "2026-07-12T00:00:00.000Z",
    knowledgeAsOf: "2026-07-01T00:00:00.000Z",
    knowledgeFixtureProfile: "complete_structured",
    safetyFixtureProfile: "clear",
    patientStateOverlayRef: `patient_state_overlay/${label}/v1`,
    technicalFaultProfile: "none",
    policyVersions: { reference_policy: "v1" },
    attemptId: `attempt:${label}`,
    toolCallObserver: calls === undefined ? undefined : (operation) => { calls.push(operation); },
  };
}

async function stepStages(execution: ReferenceSnapshotExecution, stages: readonly SnapshotStage[]): Promise<void> {
  for (const stage of stages) {
    await executeOneSnapshotStage(execution.spec, stage, execution.snapshotOptions);
  }
}

function completedProjection(events: readonly RunEvent[]) {
  return events.filter((event) => event.transition === "completed").map((event) => ({
    stage: event.stage,
    stageKey: event.stageKey,
    technicalStatus: event.technicalStatus,
    inputBindingDigest: event.inputBindingDigest,
    operationInputDigest: event.operationInputDigest,
    inputRefs: event.inputRefs,
    inputDigests: event.inputDigests,
    outputRefs: event.outputRefs,
    outputDigests: event.outputDigests,
    decisionCode: event.decisionCode,
  }));
}

function packageOperationInput(
  artifacts: readonly { readonly artifactKind: string; readonly queryProjection: unknown }[],
  operation: string,
): Record<string, unknown> {
  const artifact = artifacts.find((candidate) => candidate.artifactKind === "package_tool_call"
    && (candidate.queryProjection as { operation?: string }).operation === operation);
  expect(artifact).toBeDefined();
  return (artifact!.queryProjection as { operation_input: Record<string, unknown> }).operation_input;
}

describePostgres("autonomous snapshot gateway PostgreSQL recovery", () => {
  it.sequential("rejects a premature proposal without mutation and continues the same run", async () => {
    const database = await createIsolatedDatabase();
    try {
      const execution = await createReferenceSnapshotExecution(database.pool, input("autonomous-prerequisite"));
      await executeOneSnapshotStage(execution.spec, "preflight_validated", execution.snapshotOptions);
      const beforeRun = await execution.runtime.runLedger.getRun(execution.runId);
      const beforeEvents = await execution.runtime.runLedger.listEvents(execution.runId);
      const gateway = new AutonomousToolGateway(
        execution.spec,
        execution.snapshotOptions,
        undefined,
        execution.operationCounts,
      );
      await expect(gateway.execute("final_verifier.verify")).resolves.toMatchObject({
        observation: {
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
      const afterRun = await execution.runtime.runLedger.getRun(execution.runId);
      const afterEvents = await execution.runtime.runLedger.listEvents(execution.runId);
      expect(afterRun).toEqual(beforeRun);
      expect(afterEvents).toEqual(beforeEvents);
      await stepStages(execution, SNAPSHOT_STAGES.slice(1, -2));
      const terminal = await executeOneSnapshotStage(
        execution.spec,
        "terminal_package_built",
        execution.snapshotOptions,
        { drainHostPersistence: true },
      );
      expect(terminal.outcome?.kind).toBe("ClinicalTerminal");
    } finally {
      await database.cleanup();
    }
  }, 120_000);

  it.sequential("uses the real missing-resolver branch once, retries canonically, and preserves A0 durable parity", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-07-18T00:00:00.000Z");
    const baselineDatabase = await createIsolatedDatabase();
    const autonomousDatabase = await createIsolatedDatabase();
    const baselineCalls: string[] = [];
    const autonomousCalls: string[] = [];
    try {
      const baseline = await executeReferenceScenario(baselineDatabase.pool, input("autonomous-one-shot", baselineCalls));
      const execution = await createReferenceSnapshotExecution(
        autonomousDatabase.pool,
        input("autonomous-one-shot", autonomousCalls),
      );
      await stepStages(execution, SNAPSHOT_STAGES.slice(0, 9));
      const beforeRun = await execution.runtime.runLedger.getRun(execution.runId);
      const beforeEvents = await execution.runtime.runLedger.listEvents(execution.runId);
      const gateway = new AutonomousToolGateway(
        execution.spec,
        execution.snapshotOptions,
        undefined,
        execution.operationCounts,
        { unavailableAttempts: 1, probe: execution.plannerResolverUnavailableProbe },
      );
      const unavailable = await gateway.execute("planner.build_context");
      expect(unavailable).toMatchObject({
        observation: {
          status: "accepted",
          code: "RETRYABLE_UPSTREAM_UNAVAILABLE",
          stage: "planner_context_ready",
          retryable: true,
          terminal: false,
        },
        execution_effect: "pi_attempt_only",
        internal_pi_operation_calls: 1,
        host_operation_calls: 0,
      });
      expect(await execution.runtime.runLedger.getRun(execution.runId)).toEqual(beforeRun);
      expect(await execution.runtime.runLedger.listEvents(execution.runId)).toEqual(beforeEvents);
      const recovered = await gateway.execute("planner.build_context");
      expect(recovered).toMatchObject({
        observation: { status: "accepted", code: "OK", stage: "candidate_package_ready" },
        execution_effect: "stage_advanced",
        internal_pi_operation_calls: 1,
        host_operation_calls: 0,
      });
      await stepStages(execution, SNAPSHOT_STAGES.slice(10, -2));
      const terminal = await executeOneSnapshotStage(
        execution.spec,
        "terminal_package_built",
        execution.snapshotOptions,
        { drainHostPersistence: true },
      );
      expect(terminal.outcome).toEqual(baseline.outcome);
      const autonomousEvents = await execution.runtime.runLedger.listEvents(execution.runId);
      expect(completedProjection(autonomousEvents)).toEqual(completedProjection(baseline.events));
      const knowledgeStageKey = autonomousEvents.find((event) => event.stage === "knowledge_context_issued"
        && event.transition === "completed")?.stageKey;
      expect(knowledgeStageKey).toBeDefined();
      const autonomousKnowledgeOutputs = await execution.runtime.artifactRepository.listStageOutputs(knowledgeStageKey!);
      const baselineKnowledgeInput = packageOperationInput(baseline.artifacts, "pi_knowledge_warehouse.build_context");
      const autonomousKnowledgeInput = packageOperationInput(
        autonomousKnowledgeOutputs.map((output) => output.artifact),
        "pi_knowledge_warehouse.build_context",
      );
      expect(Object.keys(baselineKnowledgeInput).sort()).toEqual(["query", "structured_items"]);
      expect(baselineKnowledgeInput).not.toHaveProperty("rag_snippets");
      expect(autonomousKnowledgeInput).toEqual(baselineKnowledgeInput);
      expect(digestCanonical(autonomousKnowledgeInput)).toBe(digestCanonical(baselineKnowledgeInput));
      const canonicalAutonomousCalls = [...autonomousCalls];
      canonicalAutonomousCalls.splice(canonicalAutonomousCalls.indexOf("pi_intervention_planner.build_context"), 1);
      expect(canonicalAutonomousCalls).toEqual(SNAPSHOT_SUCCESSFUL_OPERATION_ORDER);
      expect(baselineCalls).toEqual(SNAPSHOT_SUCCESSFUL_OPERATION_ORDER);
      expect(autonomousCalls.filter((operation) => operation === "pi_intervention_planner.build_context")).toHaveLength(2);
      expect(execution.operationCounts()).toEqual({ pi: 17, host: 2 });
    } finally {
      await autonomousDatabase.cleanup();
      await baselineDatabase.cleanup();
      vi.useRealTimers();
    }
  }, 120_000);

  it.sequential("resumes the hidden persisted drain through the final visible tool", async () => {
    const database = await createIsolatedDatabase();
    const calls: string[] = [];
    try {
      const execution = await createReferenceSnapshotExecution(
        database.pool,
        input("autonomous-persisted-replay", calls),
      );
      await stepStages(execution, SNAPSHOT_STAGES.slice(0, -2));
      const built = await executeOneSnapshotStage(
        execution.spec,
        "terminal_package_built",
        execution.snapshotOptions,
      );
      expect(built.run.currentStage).toBe("persisted");
      expect(built.outcome).toBeUndefined();

      const gateway = new AutonomousToolGateway(
        execution.spec,
        execution.snapshotOptions,
        undefined,
        execution.operationCounts,
      );
      const resumed = await gateway.execute("final_verifier.build_package");
      expect(resumed).toMatchObject({
        observation: {
          status: "accepted",
          code: "OK",
          stage: "terminated",
          terminal: true,
        },
        execution_effect: "terminal_published",
        internal_pi_operation_calls: 0,
        host_operation_calls: 1,
        outcome: { kind: "ClinicalTerminal" },
      });
      expect(calls.filter((operation) => operation === "pi_final_verifier.build_package")).toHaveLength(1);
      expect(calls.filter((operation) => operation === "host.persist_and_evaluate")).toHaveLength(1);
    } finally {
      await database.cleanup();
    }
  }, 120_000);

  it.sequential("exhausts after three real missing-resolver attempts and finalizes one technical failure", async () => {
    const database = await createIsolatedDatabase();
    const calls: string[] = [];
    try {
      const execution = await createReferenceSnapshotExecution(database.pool, input("autonomous-exhaustion", calls));
      await stepStages(execution, SNAPSHOT_STAGES.slice(0, 9));
      const gateway = new AutonomousToolGateway(
        execution.spec,
        execution.snapshotOptions,
        undefined,
        execution.operationCounts,
        { unavailableAttempts: 3, probe: execution.plannerResolverUnavailableProbe },
      );
      await expect(gateway.execute("planner.build_context")).resolves.toMatchObject({
        observation: { code: "RETRYABLE_UPSTREAM_UNAVAILABLE", terminal: false },
      });
      await expect(gateway.execute("planner.build_context")).resolves.toMatchObject({
        observation: { code: "RETRYABLE_UPSTREAM_UNAVAILABLE", terminal: false },
      });
      const exhausted = await gateway.execute("planner.build_context");
      expect(exhausted).toMatchObject({
        observation: { code: "PIPELINE_FAILURE", retryable: false, terminal: true },
        execution_effect: "pi_attempt_only",
        internal_pi_operation_calls: 1,
        host_operation_calls: 0,
        outcome: {
          kind: "PipelineFailure",
          status: "unavailable",
          failedStage: "planner_context_ready",
          errorCode: "PLANNER_RETRY_EXHAUSTED",
          retryable: false,
        },
      });
      expect(calls.filter((operation) => operation === "pi_intervention_planner.build_context")).toHaveLength(3);
      const events = await execution.runtime.runLedger.listEvents(execution.runId);
      expect(events.filter((event) => event.stage === "planner_context_ready" && event.transition === "started")).toHaveLength(1);
      expect(events.filter((event) => event.stage === "planner_context_ready" && event.transition === "unavailable")).toHaveLength(1);
      const run = await execution.runtime.runLedger.getRun(execution.runId);
      expect(run).toMatchObject({
        executionStatus: "unavailable",
        failedStage: "planner_context_ready",
        errorCode: "PLANNER_RETRY_EXHAUSTED",
        errorRetryable: false,
      });
      expect(run?.terminalArtifactRef).toBeUndefined();
      await expect(gateway.execute("planner.build_context")).resolves.toMatchObject({
        observation: { status: "rejected", code: "TERMINAL_STATE_ALREADY_REACHED" },
      });
      expect(calls.filter((operation) => operation === "pi_intervention_planner.build_context")).toHaveLength(3);
    } finally {
      await database.cleanup();
    }
  }, 120_000);
});
