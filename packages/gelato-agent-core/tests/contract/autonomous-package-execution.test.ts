import {
  fauxAssistantMessage,
  fauxToolCall,
  registerFauxProvider,
} from "@earendil-works/pi-ai";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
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
  AUTONOMOUS_TOOL_REGISTRY,
  AutonomousPackageToolGateway,
  HostWeKnoraSourceInitializationError,
  classifyAutonomousPackageTool,
  createAutonomousPackageCatalog,
  createAutonomousProgressiveAgent,
  createRuntimeToolRegistry,
  initializeHostWeKnoraSources,
  type AutonomousGatewayResult,
  type AutonomousPackageId,
  type AutonomousSafeStage,
  type AutonomousToolGatewayLike,
  type RuntimeTool,
} from "../../src/index.js";
import {
  autonomousPackageProgressivePrompt,
  runAutonomousPackageProgressiveSmoke,
} from "../../src/cli/autonomous-package-progressive.js";

const registrations: Array<ReturnType<typeof registerFauxProvider>> = [];
const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const registration of registrations.splice(0)) registration.unregister();
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function runtimeWithKnowledgeOverrides(overrides: Readonly<Record<string, RuntimeTool["execute"]>>) {
  const tools = [
    ...createClinicalSemanticTools(),
    ...createEvidenceTools(),
    ...createKnowledgeWarehouseTools(),
    ...createPatientStateTools(),
    ...createInterventionPlannerTools(),
    ...createClinicalSafetyReviewTools(),
    ...createFinalVerifierTools(),
  ] as RuntimeTool[];
  const runtime = createRuntimeToolRegistry(tools.map((tool) => overrides[tool.name] === undefined
    ? tool
    : { ...tool, execute: overrides[tool.name]! }));
  return { runtime, catalog: createAutonomousPackageCatalog(runtime) };
}

function runtimeWithLiterature(execute: RuntimeTool["execute"]) {
  return runtimeWithKnowledgeOverrides({
    "pi_knowledge_warehouse.literature_search": execute,
  });
}

describe("autonomous package execution provider contract", () => {
  it("selects build_context only at its advertised stage and continues the required-stage chain", async () => {
    const faux = registerFauxProvider();
    registrations.push(faux);
    const literatureExecute = vi.fn(async () => ({
      content: [{ type: "text" as const, text: "safe literature result" }],
      details: { status: "passed", items: [] },
    }));
    const { runtime, catalog } = runtimeWithLiterature(literatureExecute);
    const retrieval = catalog.getByRuntimeName("pi_knowledge_warehouse.literature_search")!;
    const prompt = autonomousPackageProgressivePrompt("case-provider-contract");
    const actions: Array<Readonly<{
      providerName: string;
      args: Record<string, unknown>;
      runtimeName?: string;
    }>> = [{
      providerName: AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
      args: { package: "knowledge" },
    }, {
      providerName: retrieval.providerName,
      args: { query: "egfr", backend_profile: "deepxiv_controlled" },
      runtimeName: retrieval.runtimeName,
    }];
    let activePackage: AutonomousPackageId = "knowledge";
    for (const definition of AUTONOMOUS_TOOL_REGISTRY) {
      const tool = catalog.getByRuntimeName(definition.operation)!;
      if (tool.packageId !== activePackage) {
        activePackage = tool.packageId;
        actions.push({
          providerName: AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
          args: { package: activePackage },
        });
      }
      actions.push({ providerName: tool.providerName, args: {}, runtimeName: tool.runtimeName });
    }

    let currentStage: AutonomousSafeStage = AUTONOMOUS_TOOL_REGISTRY[0]!.stage;
    const stageCalls: string[] = [];
    const stageGateway: AutonomousToolGatewayLike = {
      async execute(logicalName): Promise<AutonomousGatewayResult> {
        const expected = AUTONOMOUS_TOOL_REGISTRY[stageCalls.length]!;
        expect(currentStage).toBe(expected.stage);
        expect(logicalName).toBe(expected.logicalName);
        stageCalls.push(logicalName);
        const terminal = stageCalls.length === AUTONOMOUS_TOOL_REGISTRY.length;
        currentStage = terminal ? "terminated" : AUTONOMOUS_TOOL_REGISTRY[stageCalls.length]!.stage;
        return {
          observation: {
            logical_tool: logicalName,
            status: "accepted",
            code: "OK",
            stage: terminal ? "terminated" : currentStage,
            retryable: false,
            terminal,
          },
          execution_effect: terminal ? "terminal_published" : "stage_advanced",
          internal_pi_operation_calls: 1,
          host_operation_calls: terminal || expected.logicalName === "knowledge.build_context" ? 1 : 0,
          ...(terminal ? {
            outcome: {
              kind: "ClinicalTerminal" as const,
              runId: "provider-contract-run",
              packageKind: "Recommendation" as const,
              terminalPackageRef: "provider-contract-terminal",
              terminalPackageDigest: "f".repeat(64),
            },
          } : {}),
        };
      },
    };
    faux.setResponses(actions.map((action, index) => (context) => {
      if (index === 0) expect(JSON.stringify(context.messages)).toContain(prompt);
      if (action.runtimeName !== undefined) {
        const providerTool = context.tools?.find((tool) => tool.name === action.providerName);
        expect(providerTool, action.runtimeName).toBeDefined();
        const classification = classifyAutonomousPackageTool(action.runtimeName);
        expect(providerTool!.description).toContain(`kind=${classification.kind}`);
        if (classification.kind === "required_stage") {
          expect(providerTool!.description).toContain(`prerequisite_stage=${classification.prerequisiteStage}`);
          expect(currentStage).toBe(classification.prerequisiteStage);
          if (action.runtimeName === "pi_knowledge_warehouse.build_context") {
            expect(stageCalls).toHaveLength(AUTONOMOUS_TOOL_REGISTRY.indexOf(classification.definition));
          }
        } else {
          expect(classification.kind).toBe("read_only_retrieval");
          expect(providerTool!.description).toContain("retrieval_credit=native_status=passed");
        }
      }
      return fauxAssistantMessage(
        fauxToolCall(action.providerName, action.args, { id: `guided-${index + 1}` }),
        { stopReason: "toolUse" },
      );
    }));

    const packageToolGateway = new AutonomousPackageToolGateway({ catalog, runtime, stageGateway });
    const handle = createAutonomousProgressiveAgent({
      catalog,
      model: faux.getModel(),
      apiKey: "not-a-real-key",
      packageToolGateway,
    });
    await handle.agent.prompt(prompt);

    const report = handle.report();
    expect(stageCalls).toEqual(AUTONOMOUS_TOOL_REGISTRY.map((definition) => definition.logicalName));
    expect(report.proposal_trace.some((row) => row.runtime_tool === "pi_knowledge_warehouse.build_context"
      && row.status === "rejected")).toBe(false);
    expect(report.proposal_trace.at(-1)).toMatchObject({
      runtime_tool: "pi_final_verifier.build_package",
      status: "accepted",
      stage: "terminated",
      terminal: true,
    });
    expect(literatureExecute).toHaveBeenCalledTimes(1);
    expect(faux.getPendingResponseCount()).toBe(0);
  });

  it("records exact disclosure/auxiliary counters and rejects a stale hidden package tool before runtime", async () => {
    const faux = registerFauxProvider();
    registrations.push(faux);
    const literatureExecute = vi.fn(async () => ({
      content: [{ type: "text", text: "safe literature result" }],
      details: { status: "passed", items: [] },
    }));
    const { runtime, catalog } = runtimeWithLiterature(literatureExecute);
    const literature = catalog.getByRuntimeName("pi_knowledge_warehouse.literature_search")!;
    const evidenceNames = catalog.requirePackage("evidence").tools.map((tool) => tool.providerName);

    faux.setResponses([
      (context) => {
        expect(context.tools?.map((tool) => tool.name)).toEqual([AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME]);
        return fauxAssistantMessage(
          fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "knowledge" }, { id: "open-knowledge" }),
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        expect(context.tools?.map((tool) => tool.name)).toContain(literature.providerName);
        return fauxAssistantMessage(
          fauxToolCall(literature.providerName, { query: "egfr", backend_profile: "deepxiv_controlled" }, { id: "literature" }),
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        expect(JSON.stringify(context.messages.at(-1))).toContain("safe literature result");
        return fauxAssistantMessage(
          fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "evidence" }, { id: "open-evidence" }),
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        expect(context.tools?.map((tool) => tool.name)).toEqual([
          AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
          ...evidenceNames,
        ]);
        expect(context.tools?.some((tool) => tool.name === literature.providerName)).toBe(false);
        return fauxAssistantMessage(
          fauxToolCall(literature.providerName, { query: "stale" }, { id: "stale-literature" }),
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        const last = JSON.stringify(context.messages.at(-1));
        expect(last).toContain("STALE_PACKAGE_TOOL");
        expect(last).not.toContain("Tool pi_knowledge_warehouse__literature_search not found");
        return fauxAssistantMessage("Stopped after the sanitized stale-package rejection.");
      },
    ]);

    const stageGateway: AutonomousToolGatewayLike = {
      async execute() {
        throw new Error("stage gateway must not run in this contract");
      },
    };
    const packageToolGateway = new AutonomousPackageToolGateway({
      catalog,
      runtime,
      stageGateway,
    });
    const handle = createAutonomousProgressiveAgent({
      catalog,
      model: faux.getModel(),
      apiKey: "not-a-real-key",
      packageToolGateway,
    });

    await handle.agent.prompt("Select packages and use package-local tools.");
    const report = handle.report();

    expect(report.counters).toEqual({
      model_proposed_tool_calls: 4,
      gateway_accepted_tool_calls: 3,
      gateway_rejected_tool_calls: 1,
      internal_pi_operation_calls: 1,
      host_operation_calls: 0,
      model_api_responses: 5,
    });
    expect(report.proposal_trace.map((row) => [row.runtime_tool, row.status, row.execution_effect])).toEqual([
      ["package_open", "accepted", "package_disclosed"],
      ["pi_knowledge_warehouse.literature_search", "accepted", "auxiliary_tool_call"],
      ["package_open", "accepted", "package_disclosed"],
      ["pi_knowledge_warehouse.literature_search", "rejected", "none"],
    ]);
    expect(report.execution_trace.map((row) => row.runtime_tool)).toEqual([
      "package_open",
      "pi_knowledge_warehouse.literature_search",
      "package_open",
    ]);
    expect(report.active_package).toBe("evidence");
    expect(literatureExecute).toHaveBeenCalledTimes(1);
    expect(faux.state.callCount).toBe(5);
    expect(faux.getPendingResponseCount()).toBe(0);
  });

  it("injects literature/retraction/RAG post-hook memory into the trusted Knowledge build stage without backend ids", async () => {
    const faux = registerFauxProvider();
    registrations.push(faux);
    const literatureExecute = vi.fn(async () => ({
      content: [{ type: "text", text: "literature retrieved" }],
      details: { status: "passed", items: [{
        entry_id: "literature_retained",
        source_id: "source_literature",
        source_type: "literature",
        trust_tier: "experimental",
        freshness: { storage_mode: "live_query", as_of: "2026-07-18T00:00:00Z", freshness_sla: "P7D" },
        privacy_class: "public",
        evidence_role: "reference_only",
        representation: "structured",
        region: "global",
        validity: "active",
        citation: "doi:10.1000/retained",
        doi: "10.1000/retained",
        content: "reference-only abstract",
        api_key: "host-api-secret",
      }] },
    }));
    const retractionExecute = vi.fn(async () => ({
      content: [{ type: "text", text: "retraction checked" }],
      details: { status: "passed", items: [{ identifier: "10.1000/retained", retraction_status: "retracted", evidence_role: "reference_only" }] },
    }));
    const ragExecute = vi.fn(async () => ({
      content: [{ type: "text", text: "rag retrieved" }],
      details: { status: "passed", snippets: [{
        knowledge_id: "knowledge_1",
        chunk_id: "chunk_1",
        source_id: "source_rag",
        source_type: "document",
        freshness: { storage_mode: "live_query", as_of: "2026-07-18T00:00:00Z", freshness_sla: "P7D" },
        evidence_role: "reference_only",
        representation: "document_rag",
        region: "global",
        validity: "active",
        citation: "doc:public/chunk-1",
        content: "reference-only RAG chunk",
        knowledge_base_id: "host-kb-secret",
        endpoint: "https://private.invalid",
      }] },
    }));
    const { runtime, catalog } = runtimeWithKnowledgeOverrides({
      "pi_knowledge_warehouse.literature_search": literatureExecute,
      "pi_knowledge_warehouse.retraction_check": retractionExecute,
      "pi_knowledge_warehouse.search_document_rag": ragExecute,
    });
    const literature = catalog.getByRuntimeName("pi_knowledge_warehouse.literature_search")!;
    const retraction = catalog.getByRuntimeName("pi_knowledge_warehouse.retraction_check")!;
    const rag = catalog.getByRuntimeName("pi_knowledge_warehouse.search_document_rag")!;
    const build = catalog.getByRuntimeName("pi_knowledge_warehouse.build_context")!;
    const modelContexts: string[] = [];

    faux.setResponses([
      (context) => {
        modelContexts.push(JSON.stringify(context));
        return fauxAssistantMessage(fauxToolCall(AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, { package: "knowledge" }, { id: "open-knowledge-memory" }), { stopReason: "toolUse" });
      },
      (context) => {
        modelContexts.push(JSON.stringify(context));
        return fauxAssistantMessage(fauxToolCall(literature.providerName, { query: "egfr", backend_profile: "deepxiv_controlled" }, { id: "literature-memory" }), { stopReason: "toolUse" });
      },
      (context) => {
        modelContexts.push(JSON.stringify(context));
        return fauxAssistantMessage(fauxToolCall(retraction.providerName, { identifiers: ["10.1000/retained"], backend_profile: "crossref_controlled" }, { id: "retraction-memory" }), { stopReason: "toolUse" });
      },
      (context) => {
        modelContexts.push(JSON.stringify(context));
        return fauxAssistantMessage(fauxToolCall(rag.providerName, { query: "egfr", source_ids: ["source_rag"] }, { id: "rag-memory" }), { stopReason: "toolUse" });
      },
      (context) => {
        modelContexts.push(JSON.stringify(context));
        return fauxAssistantMessage(fauxToolCall(build.providerName, {}, { id: "build-memory" }), { stopReason: "toolUse" });
      },
      (context) => {
        modelContexts.push(JSON.stringify(context));
        return fauxAssistantMessage("Knowledge context advanced.");
      },
    ]);

    const stageExecute = vi.fn(async (logicalName) => ({
      observation: { logical_tool: logicalName, status: "accepted" as const, code: "OK" as const, stage: "evidence_bundle_ready" as const, retryable: false, terminal: false },
      execution_effect: "stage_advanced" as const,
      internal_pi_operation_calls: 1,
      host_operation_calls: 1,
    }));
    let injected: unknown;
    const packageToolGateway = new AutonomousPackageToolGateway({
      catalog,
      runtime,
      stageGateway: { execute: stageExecute },
      withTrustedKnowledgeBuildContext: async (snapshot, execute) => {
        injected = snapshot;
        return execute();
      },
    });
    const handle = createAutonomousProgressiveAgent({ catalog, model: faux.getModel(), apiKey: "not-a-real-key", packageToolGateway });

    await handle.agent.prompt("Retrieve governed Knowledge then build its trusted context.");
    const report = handle.report();
    expect(injected).toEqual({
      rag_snippets: [expect.objectContaining({ citation: "doc:public/chunk-1", evidence_role: "reference_only", representation: "document_rag" })],
      structured_items: [expect.objectContaining({ citation: "doi:10.1000/retained", evidence_role: "reference_only", validity: "retracted", retraction_status: "retracted" })],
    });
    expect(JSON.stringify(injected)).not.toMatch(/host-kb-secret|host-api-secret|private\.invalid|knowledge_base_id|api_key|endpoint/);
    expect(modelContexts.join("\n")).not.toMatch(/host-kb-secret|host-api-secret/);
    expect(JSON.stringify(report)).not.toMatch(/host-kb-secret|host-api-secret|private\.invalid|knowledge_base_id|api_key|endpoint|reference-only abstract|reference-only RAG chunk/);
    expect(report.counters).toEqual({
      model_proposed_tool_calls: 5,
      gateway_accepted_tool_calls: 5,
      gateway_rejected_tool_calls: 0,
      internal_pi_operation_calls: 4,
      host_operation_calls: 1,
      model_api_responses: 6,
    });
    expect(stageExecute).toHaveBeenCalledWith("knowledge.build_context");
  });

  it("returns one sanitized setup failure before any provider request when a declared source is not applied", async () => {
    const faux = registerFauxProvider();
    registrations.push(faux);
    faux.setResponses([fauxAssistantMessage("provider must not be called")]);
    const directory = await mkdtemp(join(tmpdir(), "oncoloop-source-setup-contract-"));
    temporaryDirectories.push(directory);
    const file = join(directory, "bindings.json");
    await writeFile(file, JSON.stringify({ weknora: { search_groups: [{ sources: [{
      source_id: "source_host_only",
      source_type: "document",
      region: "global",
      name: "host-only",
      knowledge_base_id: "host-kb-secret",
    }] }] } }));
    const execute = vi.fn(async () => ({ content: [{ type: "text", text: "host-kb-secret" }], details: { status: "planned" } }));

    const error = await initializeHostWeKnoraSources({
      runtime: { require: () => ({ execute }) } as any,
      env: { ONCOLOOP_WEKNORA_SOURCE_BINDINGS_FILE: file },
    }).catch((caught) => caught);
    expect(error).toBeInstanceOf(HostWeKnoraSourceInitializationError);
    expect(error.message).toBe("WEKNORA_SOURCE_INITIALIZATION_FAILED");
    expect(JSON.stringify(error)).not.toMatch(/host-kb-secret|source_host_only|planned/);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(faux.state.callCount).toBe(0);
    expect(faux.getPendingResponseCount()).toBe(1);
  });

  it("uses the composed runtime for source setup and stops before provider preflight on sanitized setup failure", async () => {
    const faux = registerFauxProvider();
    registrations.push(faux);
    const order: string[] = [];
    const cleanup = vi.fn(async () => { order.push("cleanup"); });
    const providerPreflight = vi.fn(async () => {
      order.push("provider");
      return { ok: true } as const;
    });
    const runtimeTools = Object.freeze({ marker: "same-runtime-registry" });
    const runtimeEnv = { ONCOLOOP_WEKNORA_SOURCE_BINDINGS_FILE: "/host/secret/bindings.json" };

    const result = await runAutonomousPackageProgressiveSmoke({
      databaseUrl: "postgresql://not-used.invalid/test",
      apiKey: "provider-secret-must-not-leak",
      baseUrl: "https://provider.invalid/v1",
      model: "faux-progressive",
      caseId: "synthetic_case_0001",
      workspaceRoot: process.cwd(),
      env: runtimeEnv,
    }, {
      model: faux.getModel(),
      createDatabase: async () => ({ pool: {} as never, cleanup }),
      createExecution: async (_pool, _input, _faultInjector, options) => {
        order.push("compose");
        expect(options?.knowledgeEnv).toBe(runtimeEnv);
        return { runtime: { tools: runtimeTools } } as never;
      },
      initializeSources: async ({ runtime }) => {
        order.push("initialize");
        expect(runtime).toBe(runtimeTools);
        throw new Error("host-kb-secret provider-secret-must-not-leak");
      },
      providerPreflight,
    });

    expect(order).toEqual(["compose", "initialize", "cleanup"]);
    expect(providerPreflight).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      mode: "autonomous_package_progressive",
      category: "technical_failure",
      source_initialization: { status: "failed", initialized: 0 },
      error_code: "WEKNORA_SOURCE_INITIALIZATION_FAILED",
      counters: {
        model_proposed_tool_calls: 0,
        model_api_responses: 0,
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/host-kb-secret|provider-secret|bindings\.json/);
    expect(faux.state.callCount).toBe(0);
  });

  it("completes applied host setup before the first provider capability request", async () => {
    const faux = registerFauxProvider();
    registrations.push(faux);
    const order: string[] = [];
    const runtimeTools = Object.freeze({ marker: "same-runtime-registry" });

    const result = await runAutonomousPackageProgressiveSmoke({
      databaseUrl: "postgresql://not-used.invalid/test",
      apiKey: "not-a-real-key",
      baseUrl: "https://provider.invalid/v1",
      model: "faux-progressive",
      caseId: "synthetic_case_0001",
      workspaceRoot: process.cwd(),
    }, {
      model: faux.getModel(),
      createDatabase: async () => ({ pool: {} as never, cleanup: async () => { order.push("cleanup"); } }),
      createExecution: async () => {
        order.push("compose");
        return { runtime: { tools: runtimeTools } } as never;
      },
      initializeSources: async ({ runtime }) => {
        order.push("initialize");
        expect(runtime).toBe(runtimeTools);
        return Object.freeze({ initialized: 3 });
      },
      providerPreflight: async () => {
        order.push("provider");
        return Object.freeze({ ok: false, category: "provider_unavailable" as const });
      },
    });

    expect(order).toEqual(["compose", "initialize", "provider", "cleanup"]);
    expect(result).toMatchObject({
      ok: false,
      category: "provider_unavailable",
      source_initialization: { status: "applied", initialized: 3 },
      error_code: "PROVIDER_UNAVAILABLE",
    });
    expect(faux.state.callCount).toBe(0);
  });
});
