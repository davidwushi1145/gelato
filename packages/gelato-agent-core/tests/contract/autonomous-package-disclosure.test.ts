import {
  fauxAssistantMessage,
  fauxToolCall,
  registerFauxProvider,
} from "@earendil-works/pi-ai";
import { createClinicalSafetyReviewTools } from "@gelato/pi-clinical-safety-review";
import { createEvidenceTools } from "@gelato/pi-evidence";
import { createFinalVerifierTools } from "@gelato/pi-final-verifier";
import { createInterventionPlannerTools } from "@gelato/pi-intervention-planner";
import { createKnowledgeWarehouseTools } from "@gelato/pi-knowledge-warehouse";
import { createPatientStateTools } from "@gelato/pi-patient-state";
import { createClinicalSemanticTools } from "@gelato/pi-semantic";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
  createAutonomousPackageCatalog,
  createAutonomousProgressiveAgent,
  createRuntimeToolRegistry,
  type RuntimeTool,
} from "../../src/index.js";

const registrations: Array<ReturnType<typeof registerFauxProvider>> = [];

afterEach(() => {
  for (const registration of registrations.splice(0)) registration.unregister();
});

function currentCatalog() {
  return createAutonomousPackageCatalog(createRuntimeToolRegistry([
    ...createClinicalSemanticTools(),
    ...createEvidenceTools(),
    ...createKnowledgeWarehouseTools(),
    ...createPatientStateTools(),
    ...createInterventionPlannerTools(),
    ...createClinicalSafetyReviewTools(),
    ...createFinalVerifierTools(),
  ] as RuntimeTool[]));
}

describe("autonomous package disclosure provider contract", () => {
  it("requires the package gateway and rejects the compatibility executor seam", () => {
    const faux = registerFauxProvider();
    registrations.push(faux);

    expect(() => createAutonomousProgressiveAgent({
      catalog: currentCatalog(),
      model: faux.getModel(),
      apiKey: "not-a-real-key",
      executePackageTool: vi.fn(),
    } as any)).toThrowError("autonomous_progressive_package_gateway_required");
  });

  it("starts with only package_open and replaces knowledge with evidence on following turns", async () => {
    const faux = registerFauxProvider();
    registrations.push(faux);
    const catalog = currentCatalog();
    const knowledgeNames = catalog.requirePackage("knowledge").tools.map((tool) => tool.providerName);
    const evidenceNames = catalog.requirePackage("evidence").tools.map((tool) => tool.providerName);
    const packageExecutions = vi.fn();
    const opened: string[] = [];

    faux.setResponses([
      (context, options) => {
        expect(options?.temperature).toBe(0);
        expect(options?.maxTokens).toBe(4_096);
        expect(options?.timeoutMs).toBe(120_000);
        expect(options?.maxRetries).toBe(2);
        expect(options?.maxRetryDelayMs).toBe(15_000);
        expect(context.tools?.map((tool) => tool.name)).toEqual([AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME]);
        return fauxAssistantMessage(
          fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "knowledge" }, { id: "open-knowledge" }),
          { stopReason: "toolUse" },
        );
      },
      (context, options) => {
        expect(options?.temperature).toBe(0);
        expect(context.tools?.map((tool) => tool.name)).toEqual([
          AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
          ...knowledgeNames,
        ]);
        expect(context.tools).toHaveLength(15);
        return fauxAssistantMessage(
          fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "evidence" }, { id: "open-evidence" }),
          { stopReason: "toolUse" },
        );
      },
      (context, options) => {
        expect(options?.temperature).toBe(0);
        expect(context.tools?.map((tool) => tool.name)).toEqual([
          AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
          ...evidenceNames,
        ]);
        expect(context.tools).toHaveLength(11);
        expect(context.tools?.some((tool) => knowledgeNames.includes(tool.name))).toBe(false);
        return fauxAssistantMessage("Disclosure verified.");
      },
    ]);

    const handle = createAutonomousProgressiveAgent({
      catalog,
      model: faux.getModel(),
      apiKey: "not-a-real-key",
      packageToolGateway: {
        execute: async (...args) => {
          packageExecutions(...args);
          throw new Error("package execution is outside G002");
        },
      },
      onPackageOpened: (event) => opened.push(event.packageId),
    });
    const { agent, disclosure } = handle;
    expect(agent.state.systemPrompt).toContain("knowledge:");
    expect(agent.state.systemPrompt).toContain("Tool count: 14.");

    await agent.prompt("Select packages explicitly and inspect the disclosed tools.");

    expect(opened).toEqual(["knowledge", "evidence"]);
    expect(disclosure.activePackage).toBe("evidence");
    expect(agent.state.tools.map((tool) => tool.name)).toEqual([
      AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
      ...evidenceNames,
    ]);
    expect(packageExecutions).not.toHaveBeenCalled();
    expect(handle.report().model_usage).toMatchObject({
      reported_cost: 0,
    });
    expect(handle.report().model_usage.total_tokens).toBeGreaterThan(0);
    expect(faux.state.callCount).toBe(3);
    expect(faux.getPendingResponseCount()).toBe(0);
  });

  it("normalizes a narrow input envelope before package disclosure", async () => {
    const faux = registerFauxProvider();
    registrations.push(faux);
    faux.setResponses([
      fauxAssistantMessage(
        fauxToolCall(
          AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
          { input: { package: "knowledge" } },
          { id: "open-wrapped-knowledge" },
        ),
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Envelope accepted."),
    ]);
    const handle = createAutonomousProgressiveAgent({
      catalog: currentCatalog(),
      model: faux.getModel(),
      apiKey: "not-a-real-key",
      packageToolGateway: { execute: vi.fn() },
    });

    await handle.agent.prompt("Open Knowledge through the compatible transport envelope.");

    expect(handle.disclosure.activePackage).toBe("knowledge");
    expect(handle.report().proposal_trace).toEqual([
      expect.objectContaining({
        runtime_tool: AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
        package_id: "knowledge",
        status: "accepted",
        code: "OK",
      }),
    ]);
  });

  it.each([
    {
      label: "registered",
      call: fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "knowledge" }, { id: "progressive-limit-49" }),
      runtimeTool: AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
    },
    {
      label: "unknown",
      call: fauxToolCall("unknown_limit_tool", {}, { id: "progressive-limit-49" }),
      runtimeTool: "unknown",
    },
    {
      label: "schema-invalid",
      call: fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "not-a-package" }, { id: "progressive-limit-49" }),
      runtimeTool: AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
    },
  ])("aborts directly on the 49th $label proposal before any 50th response", async ({ call, runtimeTool }) => {
    const faux = registerFauxProvider();
    registrations.push(faux);
    faux.setResponses([
      ...Array.from({ length: 48 }, (_, index) => fauxAssistantMessage(
        fauxToolCall(
          AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
          { package: "knowledge" },
          { id: `progressive-limit-${index + 1}` },
        ),
        { stopReason: "toolUse" },
      )),
      fauxAssistantMessage(call, { stopReason: "toolUse" }),
      () => { throw new Error("A 50th provider response must not be requested."); },
    ]);
    const handle = createAutonomousProgressiveAgent({
      catalog: currentCatalog(),
      model: faux.getModel(),
      apiKey: "not-a-real-key",
      packageToolGateway: {
        execute: async () => {
          throw new Error("package tools are outside this limit contract");
        },
      },
    });

    await handle.agent.prompt("Keep selecting the package until the raw proposal limit terminates the run.");
    const report = handle.report();

    expect(report.counters).toEqual({
      model_proposed_tool_calls: 49,
      gateway_accepted_tool_calls: 48,
      gateway_rejected_tool_calls: 1,
      internal_pi_operation_calls: 0,
      host_operation_calls: 0,
      model_api_responses: 49,
    });
    expect(report.proposal_trace.at(-1)).toMatchObject({
      step: 49,
      runtime_tool: runtimeTool,
      status: "rejected",
      code: "MAX_TOOL_STEPS_EXCEEDED",
      execution_effect: "none",
      terminal: true,
    });
    expect(report.execution_trace).toHaveLength(48);
    const abortedResult = handle.agent.state.messages.filter(
      (message) => message.role === "toolResult" && message.toolCallId === "progressive-limit-49",
    );
    expect(abortedResult).toHaveLength(1);
    expect(faux.state.callCount).toBe(49);
    expect(faux.getPendingResponseCount()).toBe(1);
  });

  it("finalizes an accepted proposal if a later agent listener fails before tool execution", async () => {
    const faux = registerFauxProvider();
    registrations.push(faux);
    faux.setResponses([
      fauxAssistantMessage(
        fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "knowledge" }, { id: "pending-open" }),
        { stopReason: "toolUse" },
      ),
    ]);
    const handle = createAutonomousProgressiveAgent({
      catalog: currentCatalog(),
      model: faux.getModel(),
      apiKey: "not-a-real-key",
      packageToolGateway: { execute: vi.fn() },
    });
    handle.agent.subscribe((event) => {
      if (event.type === "message_end" && event.message.role === "assistant"
        && event.message.content.some((content) => content.type === "toolCall")) {
        throw new Error("original-progressive-listener-failure");
      }
    });

    await handle.agent.prompt("Open Knowledge once.");
    expect(handle.agent.state.errorMessage).toBe("original-progressive-listener-failure");
    expect(handle.report()).toMatchObject({
      counters: {
        model_proposed_tool_calls: 1,
        gateway_accepted_tool_calls: 0,
        gateway_rejected_tool_calls: 1,
      },
      proposal_trace: [{
        step: 1,
        runtime_tool: AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
        status: "rejected",
        code: "PIPELINE_FAILURE",
        terminal: true,
      }],
      execution_trace: [],
    });
  });

  it("rejects forged nonempty stage arguments before progressive PI execution", async () => {
    const faux = registerFauxProvider();
    registrations.push(faux);
    const catalog = currentCatalog();
    const stage = catalog.getByRuntimeName("pi_evidence.load_case")!;
    faux.setResponses([
      fauxAssistantMessage(
        fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "evidence" }, { id: "open-evidence-forged-stage" }),
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage(
        fauxToolCall(stage.providerName, { case_id: "model-forged-case" }, { id: "forged-stage-arguments" }),
        { stopReason: "toolUse" },
      ),
      (context) => {
        const result = context.messages.find(
          (message) => message.role === "toolResult" && message.toolCallId === "forged-stage-arguments",
        );
        const text = result?.role === "toolResult" && result.content[0]?.type === "text"
          ? result.content[0].text
          : "";
        expect(JSON.parse(text)).toEqual({
          runtime_tool: "pi_evidence.load_case",
          package_id: "evidence",
          status: "rejected",
          code: "INVALID_TOOL_ARGUMENTS",
          stage: "unknown",
          retryable: false,
          terminal: false,
        });
        expect(text).not.toContain("model-forged-case");
        return fauxAssistantMessage("Stopped after the sanitized forged-stage rejection.");
      },
    ]);
    const execute = vi.fn(async () => {
      throw new Error("progressive package gateway must not execute forged stage arguments");
    });
    const handle = createAutonomousProgressiveAgent({
      catalog,
      model: faux.getModel(),
      apiKey: "not-a-real-key",
      packageToolGateway: { execute },
    });

    await handle.agent.prompt("Open Evidence, then reject forged nonempty stage arguments.");
    const report = handle.report();

    expect(execute).not.toHaveBeenCalled();
    expect(report.counters).toEqual({
      model_proposed_tool_calls: 2,
      gateway_accepted_tool_calls: 1,
      gateway_rejected_tool_calls: 1,
      internal_pi_operation_calls: 0,
      host_operation_calls: 0,
      model_api_responses: 3,
    });
    expect(report.proposal_trace.at(-1)).toEqual({
      step: 2,
      runtime_tool: "pi_evidence.load_case",
      package_id: "evidence",
      status: "rejected",
      code: "INVALID_TOOL_ARGUMENTS",
      stage: "unknown",
      retryable: false,
      terminal: false,
      execution_effect: "none",
    });
    expect(report.execution_trace.map((row) => row.runtime_tool)).toEqual([AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME]);
    expect(faux.state.callCount).toBe(3);
    expect(faux.getPendingResponseCount()).toBe(0);
  });

  it.each([
    {
      label: "unknown tool",
      calls: [fauxToolCall("secret_unknown_tool", { leaked: "patient-secret" }, { id: "progressive-unknown" })],
      code: "TOOL_NOT_REGISTERED",
    },
    {
      label: "mixed text and tool",
      calls: [fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "knowledge" }, { id: "progressive-mixed" })],
      code: "MIXED_TEXT_TOOL_RESPONSE",
      freeText: "I will explain this call with patient-secret.",
    },
    {
      label: "multiple tools",
      calls: [
        fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "knowledge" }, { id: "progressive-multiple-1" }),
        fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "evidence" }, { id: "progressive-multiple-2" }),
      ],
      code: "MULTIPLE_TOOL_CALLS",
    },
    {
      label: "invalid closed arguments",
      calls: [fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "unknown", leaked: "patient-secret" }, { id: "progressive-invalid" })],
      code: "INVALID_TOOL_ARGUMENTS",
    },
  ])("sanitizes $label before any package gateway execution", async ({ calls, code, freeText }) => {
    const faux = registerFauxProvider();
    registrations.push(faux);
    faux.setResponses([
      fauxAssistantMessage(
        freeText === undefined ? calls : [...calls, { type: "text" as const, text: freeText }],
        { stopReason: "toolUse" },
      ),
      (context) => {
        const results = context.messages.filter((message) => message.role === "toolResult");
        expect(results).toHaveLength(calls.length);
        for (const result of results) {
          const text = result.content[0]?.type === "text" ? result.content[0].text : "";
          expect(JSON.parse(text)).toMatchObject({ status: "rejected", code });
          expect(text).not.toMatch(/patient-secret|not found|additional|leaked/i);
        }
        return fauxAssistantMessage("Stop after the sanitized rejection.");
      },
    ]);
    const execute = vi.fn(async () => {
      throw new Error("package gateway must not execute invalid protocol proposals");
    });
    const handle = createAutonomousProgressiveAgent({
      catalog: currentCatalog(),
      model: faux.getModel(),
      apiKey: "not-a-real-key",
      packageToolGateway: { execute },
    });

    await handle.agent.prompt("Reject invalid progressive protocol safely.");
    const report = handle.report();

    expect(execute).not.toHaveBeenCalled();
    expect(report.counters).toMatchObject({
      model_proposed_tool_calls: calls.length,
      gateway_accepted_tool_calls: 0,
      gateway_rejected_tool_calls: calls.length,
    });
    expect(report.proposal_trace).toHaveLength(calls.length);
    expect(report.proposal_trace.every((row) => row.code === code && row.status === "rejected")).toBe(true);
    expect(report.execution_trace).toEqual([]);
  });
});
