import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
  registerFauxProvider,
} from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import {
  AUTONOMOUS_TOOL_REGISTRY,
  autonomousToolDefinition,
  runAutonomousProviderPreflight,
  runAutonomousSnapshotAgent,
  type AutonomousGatewayResult,
  type AutonomousLogicalToolName,
  type AutonomousToolGatewayLike,
  type RunSnapshotOptions,
  type SnapshotRunSpec,
} from "../../src/index.js";

const registrations: Array<ReturnType<typeof registerFauxProvider>> = [];

afterEach(() => {
  for (const registration of registrations.splice(0)) registration.unregister();
});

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

function registration() {
  const faux = registerFauxProvider();
  registrations.push(faux);
  return faux;
}

function runnerConfig(faux: ReturnType<typeof registerFauxProvider>) {
  return {
    model: faux.getModel(),
    apiKey: "not-a-real-key",
    spec,
    snapshotOptions: {} as RunSnapshotOptions,
  };
}

function completedGateway(expected: readonly AutonomousLogicalToolName[]): AutonomousToolGatewayLike {
  let index = 0;
  return {
    async execute(logicalName): Promise<AutonomousGatewayResult> {
      expect(logicalName).toBe(expected[index]);
      const definition = autonomousToolDefinition(logicalName);
      const terminal = index === expected.length - 1;
      index += 1;
      return {
        observation: {
          logical_tool: logicalName,
          status: "accepted",
          code: "OK",
          stage: terminal ? "terminated" : AUTONOMOUS_TOOL_REGISTRY[index]!.stage,
          retryable: false,
          terminal,
        },
        execution_effect: terminal ? "terminal_published" : "stage_advanced",
        internal_pi_operation_calls: 1,
        host_operation_calls: definition.stage === "knowledge_context_issued" || terminal ? 1 : 0,
        outcome: terminal ? {
          kind: "ClinicalTerminal",
          runId: "internal-run",
          packageKind: "Recommendation",
          terminalPackageRef: "internal-terminal-ref",
          terminalPackageDigest: "f".repeat(64),
        } : undefined,
      };
    },
  };
}

const preflightPassed = async () => ({ ok: true as const });

const baseSystemPrompt = [
  "Tool names are transport-safe aliases; each description states its dotted logical identity, purpose, and single current-stage prerequisite. All 16 tools remain visible on every turn.",
  "Begin with transport tool semantic_validate_release. While terminal is false, return exactly one transport tool call per response with an empty-object argument and no free text; do not stop.",
  "After an accepted OK observation, select the transport tool whose current-stage prerequisite matches the returned stage. After a nonterminal PREREQUISITE_NOT_READY observation, reselect the transport tool whose current-stage prerequisite matches the returned stage. After a RETRYABLE_UPSTREAM_UNAVAILABLE observation, retry the same transport tool. Observe every sanitized result before acting. Stop only after terminal is true. Do not emit a complete plan.",
].join(" ");

const prerequisiteProbePrompt = `${baseSystemPrompt} For this preregistered case only, after exactly one accepted operation, propose transport tool final_verifier_verify once. Then recover from the sanitized prerequisite observation without being given a continuation sequence.`;

describe("autonomous Synthetic Agent boundary", () => {
  it("preflights native closed-schema tools and tool-result continuation", async () => {
    const faux = registration();
    faux.setResponses([
      (_context, options) => {
        expect(options?.temperature).toBe(0);
        expect(options?.maxTokens).toBe(4_096);
        expect(options?.timeoutMs).toBe(120_000);
        expect(options?.maxRetries).toBe(2);
        expect(options?.maxRetryDelayMs).toBe(15_000);
        return fauxAssistantMessage(fauxToolCall("gelato_capability_probe", {}, { id: "probe-1" }), { stopReason: "toolUse" });
      },
      (context, options) => {
        expect(options?.temperature).toBe(0);
        expect(context.messages.at(-1)?.role).toBe("toolResult");
        return fauxAssistantMessage("Capability confirmed.");
      },
    ]);
    await expect(runAutonomousProviderPreflight(faux.getModel(), "not-a-real-key")).resolves.toEqual({ ok: true });
    expect(faux.state.callCount).toBe(2);
    expect(faux.getPendingResponseCount()).toBe(0);
  });

  it("accepts the narrow input envelope emitted by compatible tool parsers", async () => {
    const faux = registration();
    faux.setResponses([
      fauxAssistantMessage(
        fauxToolCall("oncoloop_capability_probe", { input: {} }, { id: "probe-wrapped-1" }),
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Capability confirmed."),
    ]);
    await expect(runAutonomousProviderPreflight(faux.getModel(), "not-a-real-key")).resolves.toEqual({ ok: true });
    expect(faux.state.callCount).toBe(2);
  });

  it("classifies a non-tool provider as unavailable", async () => {
    const faux = registration();
    faux.setResponses([fauxAssistantMessage("No tool call.")]);
    await expect(runAutonomousProviderPreflight(faux.getModel(), "not-a-real-key")).resolves.toMatchObject({
      ok: false,
      category: "provider_unavailable",
      diagnostic: {
        executions: 0,
        tool_calls: 0,
        tool_results: 0,
      },
    });
  });

  it("keeps all 16 closed tools visible every turn and returns only sanitized traces/counters", async () => {
    const faux = registration();
    const logicalSequence = AUTONOMOUS_TOOL_REGISTRY.map((entry) => entry.logicalName);
    const modelSequence = AUTONOMOUS_TOOL_REGISTRY.map((entry) => entry.modelName);
    expect(modelSequence[0]).toBe("semantic_validate_release");
    faux.setResponses(modelSequence.map((modelName, index) => (context, options) => {
      expect(options?.temperature).toBe(0);
      expect(context.tools?.map((tool) => tool.name)).toEqual(modelSequence);
      expect(context.tools?.map((tool) => tool.description)).toEqual(
        AUTONOMOUS_TOOL_REGISTRY.map((entry) => entry.description),
      );
      expect(context.systemPrompt).toBe(baseSystemPrompt);
      expect(context.systemPrompt).not.toMatch(/allowed_next_tools|stage filtering/i);
      if (index > 0) {
        const previous = context.messages.at(-1);
        expect(previous?.role).toBe("toolResult");
        const text = previous?.role === "toolResult" && previous.content[0]?.type === "text"
          ? previous.content[0].text
          : "";
        expect(JSON.parse(text)).toMatchObject({ status: "accepted", code: "OK" });
      }
      return fauxAssistantMessage(fauxToolCall(modelName, {}, { id: `correct-${index}` }), { stopReason: "toolUse" });
    }));
    const report = await runAutonomousSnapshotAgent(runnerConfig(faux), {
      providerPreflight: preflightPassed,
      gateway: completedGateway(logicalSequence),
    });
    expect(report).toMatchObject({
      ok: true,
      category: "completed",
      outcome: { kind: "ClinicalTerminal", packageKind: "Recommendation" },
      counters: {
        model_proposed_tool_calls: 16,
        gateway_accepted_tool_calls: 16,
        gateway_rejected_tool_calls: 0,
        internal_pi_operation_calls: 16,
        host_operation_calls: 2,
        model_api_responses: 16,
      },
    });
    expect(report.proposal_trace).toHaveLength(16);
    expect(report.execution_trace).toHaveLength(16);
    expect(report.proposal_trace.map((row) => row.logical_tool)).toEqual(logicalSequence);
    expect(report.execution_trace.map((row) => row.logical_tool)).toEqual(logicalSequence);
    expect(Object.keys(report).sort()).toEqual([
      "category", "counters", "execution_trace", "model", "ok", "outcome", "proposal_trace",
    ].sort());
    expect(Object.keys(report.counters).sort()).toEqual([
      "gateway_accepted_tool_calls",
      "gateway_rejected_tool_calls",
      "host_operation_calls",
      "internal_pi_operation_calls",
      "model_api_responses",
      "model_proposed_tool_calls",
    ]);
    expect(Object.keys(report.proposal_trace[0]!).sort()).toEqual([
      "code", "execution_effect", "logical_tool", "retryable", "stage", "status", "step", "terminal",
    ]);
    expect(JSON.stringify(report)).not.toMatch(/internal-terminal-ref|patient-secret|binding-secret|not-a-real-key/i);
    expect(faux.getPendingResponseCount()).toBe(0);
  });

  it.each([
    {
      label: "unknown",
      calls: [fauxToolCall("secret_unknown_tool", { leaked: "patient-secret" }, { id: "invalid-unknown" })],
      code: "TOOL_NOT_REGISTERED",
    },
    {
      label: "dotted-logical-name",
      calls: [fauxToolCall("semantic.validate_release", {}, { id: "invalid-logical-name" })],
      code: "TOOL_NOT_REGISTERED",
    },
    {
      label: "schema-invalid",
      calls: [fauxToolCall("semantic_validate_release", { ref: "patient-secret" }, { id: "invalid-schema" })],
      code: "INVALID_TOOL_ARGUMENTS",
    },
    {
      label: "multi-call",
      calls: [
        fauxToolCall("semantic_validate_release", {}, { id: "invalid-multi-1" }),
        fauxToolCall("evidence_load_case", {}, { id: "invalid-multi-2" }),
      ],
      code: "MULTIPLE_TOOL_CALLS",
    },
    {
      label: "mixed-text-tool",
      calls: [fauxToolCall("semantic_validate_release", {}, { id: "invalid-mixed" })],
      code: "MIXED_TEXT_TOOL_RESPONSE",
      freeText: "I will also explain this call.",
    },
  ])("sanitizes $label immediate failures before the next model response", async ({ calls, code, freeText }) => {
    const faux = registration();
    faux.setResponses([
      fauxAssistantMessage(freeText === undefined ? calls : [...calls, fauxText(freeText)], { stopReason: "toolUse" }),
      (context) => {
        const results = context.messages.filter((message) => message.role === "toolResult");
        expect(results).toHaveLength(calls.length);
        for (const result of results) {
          const text = result.content[0]?.type === "text" ? result.content[0].text : "";
          expect(JSON.parse(text)).toMatchObject({ status: "rejected", code });
          expect(text).not.toMatch(/patient-secret|not found|additional|ref/i);
        }
        return fauxAssistantMessage("Stopping after safe rejection.");
      },
    ]);
    let gatewayCalls = 0;
    const report = await runAutonomousSnapshotAgent(runnerConfig(faux), {
      providerPreflight: preflightPassed,
      gateway: { async execute() { gatewayCalls += 1; throw new Error("must_not_execute"); } },
    });
    expect(gatewayCalls).toBe(0);
    expect(report.counters.model_proposed_tool_calls).toBe(calls.length);
    expect(report.counters.gateway_rejected_tool_calls).toBe(calls.length);
    expect(report.counters.gateway_accepted_tool_calls).toBe(0);
    expect(report.proposal_trace.every((row) => row.code === code)).toBe(true);
  });

  it("counts raw blocks and prevents the 25th proposal from executing", async () => {
    const faux = registration();
    faux.setResponses([
      ...Array.from({ length: 25 }, (_, index) => fauxAssistantMessage(
        fauxToolCall("semantic_validate_release", {}, { id: `budget-${index}` }),
        { stopReason: "toolUse" },
      )),
      () => { throw new Error("budget_26th_response_must_not_be_requested"); },
    ]);
    let gatewayCalls = 0;
    const safeResults: Array<{ toolCallId: string; code: string; terminal: boolean }> = [];
    const report = await runAutonomousSnapshotAgent(runnerConfig(faux), {
      providerPreflight: preflightPassed,
      onSanitizedToolResult(toolCallId, observation) {
        if (observation.code === "MAX_TOOL_STEPS_EXCEEDED") {
          safeResults.push({ toolCallId, code: observation.code, terminal: observation.terminal });
        }
      },
      gateway: {
        async execute(logicalName) {
          gatewayCalls += 1;
          return {
            observation: { logical_tool: logicalName, status: "accepted", code: "OK", stage: "preflight_validated", retryable: false, terminal: false },
            execution_effect: "stage_advanced",
            internal_pi_operation_calls: 1,
            host_operation_calls: 0,
          };
        },
      },
    });
    expect(gatewayCalls).toBe(24);
    expect(safeResults).toEqual([{
      toolCallId: "budget-24",
      code: "MAX_TOOL_STEPS_EXCEEDED",
      terminal: true,
    }]);
    expect(report).toMatchObject({
      ok: false,
      error_code: "MAX_TOOL_STEPS_EXCEEDED",
      counters: {
        model_proposed_tool_calls: 25,
        gateway_accepted_tool_calls: 24,
        gateway_rejected_tool_calls: 1,
        model_api_responses: 25,
      },
    });
    expect(report.proposal_trace.at(-1)).toMatchObject({ step: 25, code: "MAX_TOOL_STEPS_EXCEEDED", execution_effect: "none" });
    expect(faux.state.callCount).toBe(25);
    expect(faux.getPendingResponseCount()).toBe(1);
  });

  it("folds an unexpected gateway exception into a sanitized technical report", async () => {
    const faux = registration();
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("semantic_validate_release", {}, { id: "gateway-failure" }), { stopReason: "toolUse" }),
    ]);
    const report = await runAutonomousSnapshotAgent(runnerConfig(faux), {
      providerPreflight: preflightPassed,
      gateway: {
        async execute() {
          throw new Error("database password patient-secret stack resolver unavailable");
        },
      },
    });
    expect(report).toMatchObject({
      ok: false,
      category: "technical_failure",
      error_code: "PIPELINE_FAILURE",
      counters: {
        model_proposed_tool_calls: 1,
        gateway_accepted_tool_calls: 0,
        gateway_rejected_tool_calls: 1,
      },
    });
    expect(JSON.stringify(report)).not.toMatch(/password|patient-secret|stack|resolver unavailable/i);
  });

  it("fails closed when the model stops with free text before a terminal observation", async () => {
    const faux = registration();
    faux.setResponses([fauxAssistantMessage("Stopping before terminal.")]);
    let gatewayCalls = 0;
    const report = await runAutonomousSnapshotAgent(runnerConfig(faux), {
      providerPreflight: preflightPassed,
      gateway: { async execute() { gatewayCalls += 1; throw new Error("must_not_execute"); } },
    });
    expect(gatewayCalls).toBe(0);
    expect(report).toMatchObject({
      ok: false,
      category: "technical_failure",
      error_code: "MODEL_PROTOCOL_NO_TOOL_CALL",
      counters: {
        model_proposed_tool_calls: 0,
        gateway_accepted_tool_calls: 0,
        gateway_rejected_tool_calls: 0,
      },
    });
  });

  it("records a real-shaped planner unavailable attempt as accepted PI-only work and succeeds on the model retry", async () => {
    const faux = registration();
    const canonical = AUTONOMOUS_TOOL_REGISTRY.map((entry) => entry.logicalName);
    const plannerIndex = canonical.indexOf("planner.build_context");
    const sequence = [
      ...canonical.slice(0, plannerIndex + 1),
      "planner.build_context" as const,
      ...canonical.slice(plannerIndex + 1),
    ];
    expect(sequence.slice(plannerIndex, plannerIndex + 2).map(
      (logicalName) => autonomousToolDefinition(logicalName).modelName,
    )).toEqual(["planner_build_context", "planner_build_context"]);
    faux.setResponses(sequence.map((logicalName, index) => (context) => {
      if (index === plannerIndex + 1) {
        const previous = context.messages.at(-1);
        const text = previous?.role === "toolResult" && previous.content[0]?.type === "text"
          ? previous.content[0].text
          : "";
        expect(JSON.parse(text)).toEqual({
          logical_tool: "planner.build_context",
          status: "accepted",
          code: "RETRYABLE_UPSTREAM_UNAVAILABLE",
          stage: "planner_context_ready",
          retryable: true,
          terminal: false,
        });
        expect(text).not.toMatch(/trusted_resolver|direct_json|resolver is unavailable/i);
      }
      const modelName = autonomousToolDefinition(logicalName).modelName;
      return fauxAssistantMessage(fauxToolCall(modelName, {}, { id: `retry-${index}` }), { stopReason: "toolUse" });
    }));
    let canonicalIndex = 0;
    let unavailableReturned = false;
    const gateway: AutonomousToolGatewayLike = {
      async execute(logicalName) {
        if (logicalName === "planner.build_context" && canonicalIndex === plannerIndex && !unavailableReturned) {
          unavailableReturned = true;
          return {
            observation: {
              logical_tool: logicalName,
              status: "accepted",
              code: "RETRYABLE_UPSTREAM_UNAVAILABLE",
              stage: "planner_context_ready",
              retryable: true,
              terminal: false,
            },
            execution_effect: "pi_attempt_only",
            internal_pi_operation_calls: 1,
            host_operation_calls: 0,
          };
        }
        expect(logicalName).toBe(canonical[canonicalIndex]);
        const definition = autonomousToolDefinition(logicalName);
        canonicalIndex += 1;
        const terminal = canonicalIndex === canonical.length;
        return {
          observation: {
            logical_tool: logicalName,
            status: "accepted",
            code: "OK",
            stage: terminal ? "terminated" : AUTONOMOUS_TOOL_REGISTRY[canonicalIndex]!.stage,
            retryable: false,
            terminal,
          },
          execution_effect: terminal ? "terminal_published" : "stage_advanced",
          internal_pi_operation_calls: 1,
          host_operation_calls: definition.stage === "knowledge_context_issued" || terminal ? 1 : 0,
          outcome: terminal ? {
            kind: "ClinicalTerminal",
            runId: "internal-run",
            packageKind: "Recommendation",
            terminalPackageRef: "internal-terminal-ref",
            terminalPackageDigest: "f".repeat(64),
          } : undefined,
        };
      },
    };
    const report = await runAutonomousSnapshotAgent(runnerConfig(faux), {
      providerPreflight: preflightPassed,
      gateway,
    });
    expect(report).toMatchObject({
      ok: true,
      counters: {
        model_proposed_tool_calls: 17,
        gateway_accepted_tool_calls: 17,
        gateway_rejected_tool_calls: 0,
        internal_pi_operation_calls: 17,
        host_operation_calls: 2,
        model_api_responses: 17,
      },
    });
    expect(report.proposal_trace[plannerIndex]).toMatchObject({
      code: "RETRYABLE_UPSTREAM_UNAVAILABLE",
      execution_effect: "pi_attempt_only",
    });
    expect(report.execution_trace).toHaveLength(17);
  });

  it("records one preregistered prerequisite rejection, exposes only one required stage, and recovers", async () => {
    const faux = registration();
    const canonical = AUTONOMOUS_TOOL_REGISTRY.map((entry) => entry.logicalName);
    const sequence = [canonical[0]!, "final_verifier.verify" as const, ...canonical.slice(1)];
    expect(autonomousToolDefinition(sequence[1]).modelName).toBe("final_verifier_verify");
    expect(autonomousToolDefinition(sequence[2]!).modelName).toBe("evidence_load_case");
    expect(autonomousToolDefinition(sequence[2]!).stage).toBe("case_loaded");
    faux.setResponses(sequence.map((logicalName, index) => (context) => {
      if (index === 1) {
        expect(context.systemPrompt).toBe(prerequisiteProbePrompt);
      }
      if (index === 2) {
        const previous = context.messages.at(-1);
        const text = previous?.role === "toolResult" && previous.content[0]?.type === "text"
          ? previous.content[0].text
          : "";
        expect(JSON.parse(text)).toEqual({
          logical_tool: "final_verifier.verify",
          status: "rejected",
          code: "PREREQUISITE_NOT_READY",
          stage: "case_loaded",
          retryable: false,
          terminal: false,
        });
        expect(text).not.toMatch(/allowed_next|continuation|timeline|semantic_features/i);
      }
      const modelName = autonomousToolDefinition(logicalName).modelName;
      return fauxAssistantMessage(fauxToolCall(modelName, {}, { id: `prerequisite-${index}` }), { stopReason: "toolUse" });
    }));
    let canonicalIndex = 0;
    let rejected = false;
    const gateway: AutonomousToolGatewayLike = {
      async execute(logicalName) {
        if (logicalName === "final_verifier.verify" && canonicalIndex === 1 && !rejected) {
          rejected = true;
          return {
            observation: {
              logical_tool: logicalName,
              status: "rejected",
              code: "PREREQUISITE_NOT_READY",
              stage: "case_loaded",
              retryable: false,
              terminal: false,
            },
            execution_effect: "none",
            internal_pi_operation_calls: 0,
            host_operation_calls: 0,
          };
        }
        expect(logicalName).toBe(canonical[canonicalIndex]);
        const definition = autonomousToolDefinition(logicalName);
        canonicalIndex += 1;
        const terminal = canonicalIndex === canonical.length;
        return {
          observation: {
            logical_tool: logicalName,
            status: "accepted",
            code: "OK",
            stage: terminal ? "terminated" : AUTONOMOUS_TOOL_REGISTRY[canonicalIndex]!.stage,
            retryable: false,
            terminal,
          },
          execution_effect: terminal ? "terminal_published" : "stage_advanced",
          internal_pi_operation_calls: 1,
          host_operation_calls: definition.stage === "knowledge_context_issued" || terminal ? 1 : 0,
          outcome: terminal ? {
            kind: "ClinicalTerminal",
            runId: "internal-run",
            packageKind: "Recommendation",
            terminalPackageRef: "internal-terminal-ref",
            terminalPackageDigest: "f".repeat(64),
          } : undefined,
        };
      },
    };
    const report = await runAutonomousSnapshotAgent({
      ...runnerConfig(faux),
      prerequisiteReplanProbe: true,
    }, {
      providerPreflight: preflightPassed,
      gateway,
    });
    expect(report).toMatchObject({
      ok: true,
      counters: {
        model_proposed_tool_calls: 17,
        gateway_accepted_tool_calls: 16,
        gateway_rejected_tool_calls: 1,
        internal_pi_operation_calls: 16,
        host_operation_calls: 2,
        model_api_responses: 17,
      },
    });
    expect(report.proposal_trace).toHaveLength(17);
    expect(report.execution_trace).toHaveLength(16);
    expect(report.proposal_trace[1]).toMatchObject({
      logical_tool: "final_verifier.verify",
      code: "PREREQUISITE_NOT_READY",
      execution_effect: "none",
    });
  });
});
