import {
  fauxAssistantMessage,
  fauxToolCall,
  registerFauxProvider,
} from "@earendil-works/pi-ai";
import { FIXTURE_REFERENCE_DATE } from "@gelato/pi-knowledge-warehouse";
import { expect, it, vi } from "vitest";
import {
  AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
  AUTONOMOUS_TOOL_REGISTRY,
  AutonomousPackageToolGateway,
  AutonomousToolGateway,
  SNAPSHOT_STAGES,
  autonomousProviderToolName,
  createAutonomousPackageCatalog,
  createAutonomousProgressiveAgent,
  executeOneSnapshotStage,
  type RunEvent,
} from "../../src/index.js";
import {
  createReferenceSnapshotExecution,
  executeReferenceScenario,
  type ReferenceScenarioInput,
} from "../../src/runtime/reference-scenario-harness.js";
import { runAutonomousPackageProgressiveSmoke } from "../../src/cli/autonomous-package-progressive.js";
import { createIsolatedDatabase, describePostgres } from "./test-database.js";

function input(label: string): ReferenceScenarioInput {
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
  };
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
    executionEpoch: event.executionEpoch,
  }));
}

function packageForOperation(operation: string) {
  if (operation.startsWith("semantic_")) return "semantic" as const;
  if (operation.startsWith("pi_evidence.")) return "evidence" as const;
  if (operation.startsWith("pi_knowledge_warehouse.")) return "knowledge" as const;
  if (operation.startsWith("pi_patient_state.")) return "patient_state" as const;
  if (operation.startsWith("pi_intervention_planner.")) return "planner" as const;
  if (operation.startsWith("pi_clinical_safety_review.")) return "safety" as const;
  if (operation.startsWith("pi_final_verifier.")) return "final_verifier" as const;
  throw new Error(`unknown package operation ${operation}`);
}

describePostgres("autonomous package-progressive PostgreSQL parity", () => {
  it.sequential("matches the fixed trusted stage projection through model-selected package switches", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-07-18T00:00:00.000Z");
    const baselineDatabase = await createIsolatedDatabase();
    const progressiveDatabase = await createIsolatedDatabase();
    const faux = registerFauxProvider();
    try {
      const scenario = input("progressive-parity");
      const baseline = await executeReferenceScenario(baselineDatabase.pool, scenario);
      const execution = await createReferenceSnapshotExecution(progressiveDatabase.pool, scenario);
      const catalog = createAutonomousPackageCatalog(execution.runtime.tools);
      const responses: ReturnType<typeof fauxAssistantMessage>[] = [];
      let activePackage: string | undefined;
      for (const definition of AUTONOMOUS_TOOL_REGISTRY) {
        const tool = catalog.getByRuntimeName(definition.operation)!;
        if (activePackage !== tool.packageId) {
          activePackage = tool.packageId;
          responses.push(fauxAssistantMessage(
            fauxToolCall(
              AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
              { package: tool.packageId },
              { id: `open-${definition.logicalName}` },
            ),
            { stopReason: "toolUse" },
          ));
        }
        responses.push(fauxAssistantMessage(
          fauxToolCall(tool.providerName, {}, { id: `stage-${definition.logicalName}` }),
          { stopReason: "toolUse" },
        ));
        if (definition.logicalName === "planner.build_context") {
          const match = catalog.getByRuntimeName("pi_intervention_planner.match_governed_claims")!;
          responses.push(fauxAssistantMessage(
            fauxToolCall(match.providerName, {}, { id: "planner-match-after-context" }),
            { stopReason: "toolUse" },
          ));
        }
      }
      faux.setResponses(responses);
      const stageGateway = new AutonomousToolGateway(
        execution.spec,
        execution.snapshotOptions,
        undefined,
        execution.operationCounts,
      );
      const packageToolGateway = new AutonomousPackageToolGateway({
        catalog,
        runtime: execution.runtime.tools,
        stageGateway,
        readTrustedPlannerMatchContext: execution.readTrustedPlannerMatchContext,
        withTrustedKnowledgeBuildContext: execution.withTrustedKnowledgeBuildContext,
      });
      const handle = createAutonomousProgressiveAgent({
        catalog,
        model: faux.getModel(),
        apiKey: "not-a-real-key",
        packageToolGateway,
      });

      await handle.agent.prompt("Follow the scripted package policy through the complete trusted stage chain.");
      const report = handle.report();
      const progressiveRun = await execution.runtime.runLedger.getRun(execution.runId);
      const progressiveEvents = await execution.runtime.runLedger.listEvents(execution.runId);

      expect(completedProjection(progressiveEvents)).toEqual(completedProjection(baseline.events));
      expect(progressiveRun).toMatchObject({
        executionStatus: baseline.run.executionStatus,
        currentStage: baseline.run.currentStage,
        terminalArtifactRef: baseline.run.terminalArtifactRef,
        terminalArtifactDigest: baseline.run.terminalArtifactDigest,
        terminalArtifactKind: baseline.run.terminalArtifactKind,
      });
      expect(report.execution_trace.filter((row) => row.execution_effect === "stage_advanced"
        || row.execution_effect === "terminal_published")).toHaveLength(16);
      expect(report.execution_trace.find((row) => row.runtime_tool === "pi_intervention_planner.match_governed_claims"))
        .toMatchObject({ status: "accepted", code: "OK", stage: "unknown", execution_effect: "auxiliary_tool_call" });
      expect(report.execution_trace.filter((row) => row.runtime_tool === AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME)
        .map((row) => row.package_id)).toEqual([
        "semantic",
        "evidence",
        "knowledge",
        "evidence",
        "patient_state",
        "planner",
        "safety",
        "planner",
        "final_verifier",
      ]);
      expect(report.counters.internal_pi_operation_calls).toBe(17);
      expect(report.counters.host_operation_calls).toBe(2);
      expect(faux.state.callCount).toBe(responses.length);
      expect(faux.getPendingResponseCount()).toBe(0);
    } finally {
      faux.unregister();
      await progressiveDatabase.cleanup();
      await baselineDatabase.cleanup();
      vi.useRealTimers();
    }
  }, 120_000);

  it.sequential("reads trusted planner match context only from a completed planner_context_ready artifact", async () => {
    const database = await createIsolatedDatabase();
    try {
      const execution = await createReferenceSnapshotExecution(database.pool, input("progressive-planner-match-reader"));
      const reader = execution.readTrustedPlannerMatchContext;
      expect(reader).toBeTypeOf("function");
      await expect(reader()).resolves.toBeUndefined();

      for (const stage of SNAPSHOT_STAGES.slice(0, 9)) {
        await executeOneSnapshotStage(execution.spec, stage, execution.snapshotOptions);
      }
      expect((await execution.runtime.runLedger.getRun(execution.runId))?.currentStage).toBe("planner_context_ready");
      await expect(reader()).resolves.toBeUndefined();
      await executeOneSnapshotStage(execution.spec, SNAPSHOT_STAGES[9]!, execution.snapshotOptions);

      const completed = (await execution.runtime.runLedger.listEvents(execution.runId))
        .find((event) => event.stage === "planner_context_ready" && event.transition === "completed");
      expect(completed).toBeDefined();
      const trusted = await reader();
      expect(trusted).toEqual({
        binding: expect.objectContaining({ run_id: execution.runId }),
        planner_context_ref: (completed!.outputRefs as Record<string, string>).planner_context_ref,
      });
      await database.pool.query(
        "UPDATE oncoloop_run_events SET output_digests = jsonb_set(output_digests, '{planner_context_digest}', to_jsonb($2::text)) WHERE run_id = $1 AND stage = 'planner_context_ready' AND transition = 'completed'",
        [execution.runId, "0".repeat(64)],
      );
      await expect(reader()).rejects.toThrowError("reference_planner_match_context_output_invalid");
    } finally {
      await database.cleanup();
    }
  }, 120_000);

  it.sequential("records a real auxiliary call without mutating run, events, checkpoints, or publication", async () => {
    const database = await createIsolatedDatabase();
    const faux = registerFauxProvider();
    try {
      const execution = await createReferenceSnapshotExecution(database.pool, input("progressive-auxiliary"));
      await executeOneSnapshotStage(execution.spec, "preflight_validated", execution.snapshotOptions);
      const beforeRun = await execution.runtime.runLedger.getRun(execution.runId);
      const beforeEvents = await execution.runtime.runLedger.listEvents(execution.runId);
      const completedStageKey = beforeEvents.find((event) => event.transition === "completed")?.stageKey;
      expect(completedStageKey).toBeDefined();
      const beforeOutputs = await execution.runtime.artifactRepository.listStageOutputs(completedStageKey!);
      const catalog = createAutonomousPackageCatalog(execution.runtime.tools);
      const listCases = catalog.getByRuntimeName("pi_evidence.list_cases")!;
      faux.setResponses([
        fauxAssistantMessage(
          fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "evidence" }, { id: "open-evidence-aux" }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage(
          fauxToolCall(listCases.providerName, { limit: 1 }, { id: "list-evidence-cases" }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage("Auxiliary inspection complete."),
      ]);
      const packageToolGateway = new AutonomousPackageToolGateway({
        catalog,
        runtime: execution.runtime.tools,
        stageGateway: new AutonomousToolGateway(
          execution.spec,
          execution.snapshotOptions,
          undefined,
          execution.operationCounts,
        ),
        withTrustedKnowledgeBuildContext: execution.withTrustedKnowledgeBuildContext,
      });
      const handle = createAutonomousProgressiveAgent({
        catalog,
        model: faux.getModel(),
        apiKey: "not-a-real-key",
        packageToolGateway,
      });

      await handle.agent.prompt("Open Evidence, inspect one auxiliary result, then stop.");
      const report = handle.report();
      const afterRun = await execution.runtime.runLedger.getRun(execution.runId);
      const afterEvents = await execution.runtime.runLedger.listEvents(execution.runId);
      const afterOutputs = await execution.runtime.artifactRepository.listStageOutputs(completedStageKey!);

      expect(afterRun).toEqual(beforeRun);
      expect(afterEvents).toEqual(beforeEvents);
      expect(afterOutputs).toEqual(beforeOutputs);
      expect(afterRun?.terminalArtifactRef).toBeUndefined();
      expect(afterRun?.terminalArtifactDigest).toBeUndefined();
      expect(report.counters).toEqual({
        model_proposed_tool_calls: 2,
        gateway_accepted_tool_calls: 2,
        gateway_rejected_tool_calls: 0,
        internal_pi_operation_calls: 1,
        host_operation_calls: 0,
        model_api_responses: 3,
      });
      expect(report.execution_trace.at(-1)).toMatchObject({
        runtime_tool: "pi_evidence.list_cases",
        package_id: "evidence",
        status: "accepted",
        code: "OK",
        execution_effect: "auxiliary_tool_call",
        native_status: "passed",
      });
    } finally {
      faux.unregister();
      await database.cleanup();
    }
  }, 120_000);

  it.sequential("wires the authoritative planner match reader through the live A2 CLI", async () => {
    const database = await createIsolatedDatabase();
    const faux = registerFauxProvider();
    try {
      const runtimeEnv = { ONCOLOOP_WEKNORA_BASE_URL: "https://weknora.internal" } as NodeJS.ProcessEnv;
      let observedKnowledgeEnv: NodeJS.ProcessEnv | undefined;
      const plannerIndex = AUTONOMOUS_TOOL_REGISTRY.findIndex((entry) => entry.logicalName === "planner.build_context");
      expect(plannerIndex).toBeGreaterThanOrEqual(0);
      const responses: ReturnType<typeof fauxAssistantMessage>[] = [];
      let activePackage: string | undefined;
      for (const definition of AUTONOMOUS_TOOL_REGISTRY.slice(0, plannerIndex + 1)) {
        const packageId = packageForOperation(definition.operation);
        if (activePackage !== packageId) {
          activePackage = packageId;
          responses.push(fauxAssistantMessage(
            fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: packageId }, { id: `live-open-${definition.logicalName}` }),
            { stopReason: "toolUse" },
          ));
        }
        responses.push(fauxAssistantMessage(
          fauxToolCall(autonomousProviderToolName(definition.operation), {}, { id: `live-stage-${definition.logicalName}` }),
          { stopReason: "toolUse" },
        ));
      }
      responses.push(fauxAssistantMessage(
        fauxToolCall(autonomousProviderToolName("pi_intervention_planner.match_governed_claims"), {}, { id: "live-planner-match" }),
        { stopReason: "toolUse" },
      ));
      responses.push(fauxAssistantMessage("Stop after the trusted match probe."));
      faux.setResponses(responses);

      const report = await runAutonomousPackageProgressiveSmoke({
        databaseUrl: "postgresql://provided-by-test-wrapper",
        apiKey: "not-a-real-key",
        baseUrl: "https://provider.invalid/v1",
        model: "faux-progressive",
        caseId: "synthetic_case_0001",
        workspaceRoot: process.cwd(),
        env: runtimeEnv,
      }, {
        model: faux.getModel(),
        createDatabase: async () => database,
        createExecution: async (pool, scenario, faultInjector, options) => {
          observedKnowledgeEnv = options?.knowledgeEnv;
          return createReferenceSnapshotExecution(pool, scenario, faultInjector, options ?? {});
        },
        initializeSources: async () => Object.freeze({ initialized: 0 }),
        providerPreflight: async () => Object.freeze({ ok: true as const }),
      });

      expect(report.proposal_trace.find((row) => row.runtime_tool === "pi_intervention_planner.match_governed_claims"))
        .toMatchObject({ status: "accepted", code: "OK", stage: "unknown", execution_effect: "auxiliary_tool_call" });
      expect(report.counters.internal_pi_operation_calls).toBe(plannerIndex + 2);
      expect(observedKnowledgeEnv).toBe(runtimeEnv);
    } finally {
      faux.unregister();
    }
  }, 120_000);

  it.sequential("carries a native structured fixture through trusted working memory, context, and Evidence", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FIXTURE_REFERENCE_DATE);
    const database = await createIsolatedDatabase();
    const faux = registerFauxProvider();
    try {
      const execution = await createReferenceSnapshotExecution(database.pool, input("progressive-native-fixture-evidence"));
      const catalog = createAutonomousPackageCatalog(execution.runtime.tools);
      const responses: ReturnType<typeof fauxAssistantMessage>[] = [];
      let activePackage: string | undefined;
      for (const definition of AUTONOMOUS_TOOL_REGISTRY) {
        const stageTool = catalog.getByRuntimeName(definition.operation)!;
        if (activePackage !== stageTool.packageId) {
          activePackage = stageTool.packageId;
          responses.push(fauxAssistantMessage(
            fauxToolCall(
              AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
              { package: stageTool.packageId },
              { id: `native-fixture-open-${definition.logicalName}` },
            ),
            { stopReason: "toolUse" },
          ));
        }
        if (definition.logicalName === "knowledge.build_context") {
          const query = catalog.getByRuntimeName("pi_knowledge_warehouse.query_structured_rule")!;
          responses.push(fauxAssistantMessage(
            fauxToolCall(query.providerName, { topic: "egfr", region: "US" }, { id: "native-fixture-query" }),
            { stopReason: "toolUse" },
          ));
        }
        responses.push(fauxAssistantMessage(
          fauxToolCall(stageTool.providerName, {}, { id: `native-fixture-stage-${definition.logicalName}` }),
          { stopReason: "toolUse" },
        ));
        if (definition.logicalName === "evidence.build_bundle") {
          responses.push(fauxAssistantMessage("Native structured fixture crossed Evidence."));
          break;
        }
      }
      faux.setResponses(responses);
      const stageGateway = new AutonomousToolGateway(
        execution.spec,
        execution.snapshotOptions,
        undefined,
        execution.operationCounts,
      );
      const handle = createAutonomousProgressiveAgent({
        catalog,
        model: faux.getModel(),
        apiKey: "not-a-real-key",
        packageToolGateway: new AutonomousPackageToolGateway({
          catalog,
          runtime: execution.runtime.tools,
          stageGateway,
          readTrustedPlannerMatchContext: execution.readTrustedPlannerMatchContext,
          withTrustedKnowledgeBuildContext: execution.withTrustedKnowledgeBuildContext,
        }),
      });

      await handle.agent.prompt("Retrieve the native structured fixture, then complete the trusted stage chain.");
      const report = handle.report();
      expect(report.execution_trace.find((row) => row.runtime_tool === "pi_knowledge_warehouse.query_structured_rule"))
        .toMatchObject({
          status: "accepted",
          code: "OK",
          execution_effect: "auxiliary_tool_call",
          native_status: "passed",
        });
      expect(report.execution_trace.find((row) => row.runtime_tool === "pi_knowledge_warehouse.build_context"))
        .toMatchObject({ status: "accepted", code: "OK", execution_effect: "stage_advanced" });
      expect(report.proposal_trace.find((row) => row.runtime_tool === "pi_evidence.build_evidence_bundle"))
        .toMatchObject({ status: "accepted", code: "OK", execution_effect: "stage_advanced" });
      expect(await execution.runtime.runLedger.getRun(execution.runId)).toMatchObject({
        executionStatus: "running",
        currentStage: "patient_state_draft_ready",
      });

      const contextCalls = await database.pool.query<{ query_projection: Record<string, any> }>(
        "SELECT query_projection FROM oncoloop_artifacts WHERE artifact_kind = 'package_tool_call' AND query_projection->>'operation' = 'pi_knowledge_warehouse.build_context'",
      );
      expect(contextCalls.rows).toHaveLength(1);
      expect(contextCalls.rows[0]!.query_projection.operation_input).toMatchObject({
        rag_snippets: [],
        structured_items: expect.arrayContaining([expect.objectContaining({
          entry_id: "kw_rule_fixture_001",
          source_id: "source_kw_rule_fixture_001",
          source_type: "structured_rule",
          trust_tier: "local_fixture",
          evidence_role: "can_drive_recommendation",
          representation: "structured",
          validity: "active",
          content: "Structured fixture for egfr (US)",
        })]),
      });
      const evidence = await database.pool.query<{ query_projection: Record<string, any> }>(
        "SELECT query_projection FROM oncoloop_artifacts WHERE artifact_kind = 'evidence_bundle'",
      );
      expect(evidence.rows).toHaveLength(1);
      expect(evidence.rows[0]!.query_projection.bundle.canonical.knowledge.included).toEqual(
        expect.arrayContaining([expect.objectContaining({
          entry_id: "kw_rule_fixture_001",
          source_id: "source_kw_rule_fixture_001",
          citation: {
            kind: "governed_fixture",
            fixture_id: "source_kw_rule_fixture_001",
            entry_id: "kw_rule_fixture_001",
            fixture_version: "v1",
          },
        })]),
      );
      expect(faux.getPendingResponseCount()).toBe(0);
    } finally {
      faux.unregister();
      await database.cleanup();
      vi.useRealTimers();
    }
  }, 120_000);

  it.sequential("classifies a free-text stop as no-tool after progressive smoke prerequisites are met", async () => {
    const database = await createIsolatedDatabase();
    const faux = registerFauxProvider();
    try {
      faux.setResponses([
        fauxAssistantMessage(
          fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "knowledge" }, { id: "no-tool-open-knowledge" }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage(
          fauxToolCall(autonomousProviderToolName("pi_knowledge_warehouse.query_structured_rule"), {
            topic: "egfr",
            region: "US",
          }, { id: "no-tool-auxiliary" }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage(
          fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "evidence" }, { id: "no-tool-open-evidence" }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage("Stopping without a tool before terminal."),
      ]);

      const report = await runAutonomousPackageProgressiveSmoke({
        databaseUrl: "postgresql://provided-by-test-wrapper",
        apiKey: "not-a-real-key",
        baseUrl: "https://provider.invalid/v1",
        model: "faux-progressive",
        caseId: "synthetic_case_0001",
        workspaceRoot: process.cwd(),
      }, {
        model: faux.getModel(),
        createDatabase: async () => database,
        initializeSources: async () => Object.freeze({ initialized: 0 }),
        providerPreflight: async () => Object.freeze({ ok: true as const }),
      });

      expect(report).toMatchObject({
        ok: false,
        category: "technical_failure",
        error_code: "MODEL_PROTOCOL_NO_TOOL_CALL",
        auxiliary_knowledge_calls: 1,
      });
    } finally {
      faux.unregister();
    }
  }, 120_000);

  it.sequential("rejects model-initiated Knowledge write calls and does not count them as smoke retrieval", async () => {
    const database = await createIsolatedDatabase();
    const faux = registerFauxProvider();
    try {
      faux.setResponses([
        fauxAssistantMessage(
          fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "knowledge" }, { id: "plan-open-knowledge" }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage(
          fauxToolCall(autonomousProviderToolName("pi_knowledge_warehouse.register_source"), {
            source_id: "smoke_plan_source",
            source_type: "document",
            region: "global",
            title: "Smoke plan source",
            mode: "plan",
          }, { id: "plan-register-source" }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage(
          fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "evidence" }, { id: "plan-open-evidence" }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage("Stop after the plan-only auxiliary call."),
      ]);

      const report = await runAutonomousPackageProgressiveSmoke({
        databaseUrl: "postgresql://provided-by-test-wrapper",
        apiKey: "not-a-real-key",
        baseUrl: "https://provider.invalid/v1",
        model: "faux-progressive",
        caseId: "synthetic_case_0001",
        workspaceRoot: process.cwd(),
      }, {
        model: faux.getModel(),
        createDatabase: async () => database,
        initializeSources: async () => Object.freeze({ initialized: 0 }),
        providerPreflight: async () => Object.freeze({ ok: true as const }),
      });

      expect(report).toMatchObject({
        ok: false,
        category: "technical_failure",
        error_code: "SMOKE_REQUIREMENTS_NOT_MET",
        auxiliary_knowledge_calls: 0,
      });
      expect(report.proposal_trace.find((row) => row.runtime_tool === "pi_knowledge_warehouse.register_source"))
        .toMatchObject({ status: "rejected", code: "MODEL_WRITE_TOOL_FORBIDDEN", execution_effect: "none" });
      expect(report.execution_trace.find((row) => row.runtime_tool === "pi_knowledge_warehouse.register_source"))
        .toBeUndefined();
    } finally {
      faux.unregister();
    }
  }, 120_000);
});
