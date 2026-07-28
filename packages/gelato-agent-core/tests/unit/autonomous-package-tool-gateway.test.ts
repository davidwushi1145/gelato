import { createClinicalSafetyReviewTools } from "@gelato/pi-clinical-safety-review";
import { createEvidenceTools } from "@gelato/pi-evidence";
import { createFinalVerifierTools } from "@gelato/pi-final-verifier";
import { createInterventionPlannerTools } from "@gelato/pi-intervention-planner";
import { createKnowledgeWarehouseTools } from "@gelato/pi-knowledge-warehouse";
import { createPatientStateTools } from "@gelato/pi-patient-state";
import { createClinicalSemanticTools } from "@gelato/pi-semantic";
import type { PlannerRunBindingV1 } from "@gelato/schemas";
import { describe, expect, it, vi } from "vitest";
import {
  AUTONOMOUS_PACKAGE_IDS,
  AUTONOMOUS_PACKAGE_NATIVE_HOOKS,
  AUTONOMOUS_TOOL_REGISTRY,
  AutonomousPackageKnowledgeWorkingMemory,
  AutonomousPackageToolGateway,
  classifyAutonomousPackageTool,
  autonomousPackageNativeHooksForRuntimeName,
  autonomousPackageToolParameters,
  autonomousStageDefinitionForRuntimeName,
  createAutonomousPackageCatalog,
  createRuntimeToolRegistry,
  type AutonomousGatewayResult,
  type AutonomousLogicalToolName,
  type AutonomousPackageCatalogTool,
  type AutonomousToolGatewayLike,
  type RuntimeTool,
} from "../../src/index.js";

const binding: PlannerRunBindingV1 = {
  run_id: "run-phase0",
  case_id: "case-1",
  patient_id: "patient-1",
  snapshot_id: "snapshot-1",
  snapshot_digest: "sha256:1111111111111111111111111111111111111111111111111111111111111111",
  evidence_bundle_id: "evidence_bundle_v1_22222222222222222222222222222222",
  evidence_bundle_digest: "sha256:2222222222222222222222222222222222222222222222222222222222222222",
  objective_id: "objective-1",
  objective_type: "systemic_therapy",
  objective_digest: "sha256:3333333333333333333333333333333333333333333333333333333333333333",
  treatment_region: "US",
  practice_region: "US",
  patient_state_schema_version: "patient_state.v1",
  evidence_policy_version: "evidence_policy.v1",
};

function composedTools(): RuntimeTool[] {
  return [
    ...createClinicalSemanticTools(),
    ...createEvidenceTools(),
    ...createKnowledgeWarehouseTools(),
    ...createPatientStateTools(),
    ...createInterventionPlannerTools(),
    ...createClinicalSafetyReviewTools(),
    ...createFinalVerifierTools(),
  ] as RuntimeTool[];
}

function runtimeWith(
  runtimeName: string,
  execute: RuntimeTool["execute"],
) {
  const tools = composedTools().map((tool) => tool.name === runtimeName
    ? { ...tool, execute }
    : tool);
  const runtime = createRuntimeToolRegistry(tools);
  return { runtime, catalog: createAutonomousPackageCatalog(runtime) };
}

function acceptedStageGateway(execute = vi.fn()): AutonomousToolGatewayLike {
  return {
    async execute(logicalName: AutonomousLogicalToolName): Promise<AutonomousGatewayResult> {
      execute(logicalName);
      const definition = AUTONOMOUS_TOOL_REGISTRY.find((candidate) => candidate.logicalName === logicalName)!;
      return {
        observation: {
          logical_tool: logicalName,
          status: "accepted",
          code: "OK",
          stage: definition.stage,
          retryable: false,
          terminal: false,
        },
        execution_effect: "stage_advanced",
        internal_pi_operation_calls: 1,
        host_operation_calls: 0,
      };
    },
  };
}

function tool(catalog: ReturnType<typeof createAutonomousPackageCatalog>, runtimeName: string): AutonomousPackageCatalogTool {
  const found = catalog.getByRuntimeName(runtimeName);
  if (found === undefined) throw new Error(`missing test tool ${runtimeName}`);
  return found;
}

describe("autonomous package tool gateway", () => {
  it("classifies exactly 16 stage operations, 28 auxiliary tools, and closes the seven native hook map", () => {
    const runtime = createRuntimeToolRegistry(composedTools());
    const catalog = createAutonomousPackageCatalog(runtime);
    const stages = catalog.tools.filter((entry) => autonomousStageDefinitionForRuntimeName(entry.runtimeName) !== undefined);
    const auxiliary = catalog.tools.filter((entry) => autonomousStageDefinitionForRuntimeName(entry.runtimeName) === undefined);

    expect(stages).toHaveLength(16);
    expect(auxiliary).toHaveLength(28);
    expect(Object.keys(AUTONOMOUS_PACKAGE_NATIVE_HOOKS)).toEqual(AUTONOMOUS_PACKAGE_IDS);
    for (const entry of catalog.tools) {
      expect(autonomousPackageNativeHooksForRuntimeName(entry.runtimeName))
        .toBe(AUTONOMOUS_PACKAGE_NATIVE_HOOKS[entry.packageId]);
    }
    expect(() => autonomousPackageNativeHooksForRuntimeName("host.persist_and_evaluate"))
      .toThrowError("autonomous_package_native_hooks_unknown:host.persist_and_evaluate");
  });

  it("reuses native auxiliary schemas but narrows stage tools and planner match to closed empty input", () => {
    const runtime = createRuntimeToolRegistry(composedTools());
    const catalog = createAutonomousPackageCatalog(runtime);
    const literature = tool(catalog, "pi_knowledge_warehouse.literature_search");
    const stage = tool(catalog, "pi_evidence.load_case");
    const match = tool(catalog, "pi_intervention_planner.match_governed_claims");

    expect(autonomousPackageToolParameters(literature)).toBe(literature.runtimeTool.parameters);
    for (const entry of [stage, match]) {
      const schema = autonomousPackageToolParameters(entry) as unknown as Record<string, unknown>;
      expect(schema).toMatchObject({ type: "object", properties: {}, additionalProperties: false });
    }
  });

  it.each([
    ["pi_knowledge_warehouse.register_source", {
      source_id: "source-1",
      source_type: "document",
      region: "global",
      title: "Model-selected source",
      knowledge_base_id: "model-controlled-kb",
      mode: "apply",
      backend_profile: "weknora_controlled",
      idempotency_key: "model-register",
    }],
    ["pi_knowledge_warehouse.ingest_document", {
      source_id: "source-1",
      document_id: "document-1",
      text: "model-controlled content",
      mode: "apply",
      backend_profile: "weknora_controlled",
      idempotency_key: "model-ingest",
    }],
  ])("rejects model-initiated host-only write tool %s before runtime execution", async (runtimeName, args) => {
    expect(classifyAutonomousPackageTool(runtimeName)).toMatchObject({
      kind: "host_only_write",
      retrievalCredit: false,
    });
    const execute = vi.fn();
    const { runtime, catalog } = runtimeWith(runtimeName, execute);
    const gateway = new AutonomousPackageToolGateway({
      catalog,
      runtime,
      stageGateway: acceptedStageGateway(),
    });

    const result = await gateway.execute(
      tool(catalog, runtimeName),
      "model-write-blocked",
      args,
      "knowledge",
    );

    expect(result).toMatchObject({
      observation: { status: "rejected", code: "MODEL_WRITE_TOOL_FORBIDDEN" },
      execution_effect: "none",
      internal_pi_operation_calls: 0,
      host_operation_calls: 0,
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it("preserves native before-hook rejection for invalid non-write auxiliary input", async () => {
    const runtimeExecute = vi.fn();
    const stageExecute = vi.fn();
    const { runtime, catalog } = runtimeWith("pi_knowledge_warehouse.validate_entry", runtimeExecute);
    const gateway = new AutonomousPackageToolGateway({
      catalog,
      runtime,
      stageGateway: acceptedStageGateway(stageExecute),
    });

    const result = await gateway.execute(
      tool(catalog, "pi_knowledge_warehouse.validate_entry"),
      "validate-invalid-entry",
      { entry: {} },
      "knowledge",
    );

    expect(result).toMatchObject({
      observation: { status: "rejected", code: "NATIVE_HOOK_REJECTED" },
      execution_effect: "none",
      internal_pi_operation_calls: 0,
      host_operation_calls: 0,
    });
    expect(runtimeExecute).not.toHaveBeenCalled();
    expect(stageExecute).not.toHaveBeenCalled();
  });

  it("returns only post-hook safe output and keeps native blocked results accepted", async () => {
    const execute = vi.fn(async () => ({
      content: [{ type: "text", text: "blocked token=top-secret" }],
      details: {
        status: "blocked",
        api_key: "top-secret",
        reason: "backend denied the request",
      },
    }));
    const { runtime, catalog } = runtimeWith("pi_knowledge_warehouse.literature_search", execute);
    const gateway = new AutonomousPackageToolGateway({
      catalog,
      runtime,
      stageGateway: acceptedStageGateway(),
    });

    const result = await gateway.execute(
      tool(catalog, "pi_knowledge_warehouse.literature_search"),
      "literature-blocked",
      { query: "egfr", backend_profile: "deepxiv_controlled" },
      "knowledge",
    );

    expect(result).toMatchObject({
      observation: { status: "accepted", code: "OK", native_status: "blocked" },
      execution_effect: "auxiliary_tool_call",
      internal_pi_operation_calls: 1,
      host_operation_calls: 0,
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result.model_result)).not.toContain("top-secret");
  });

  it("retains only post-hook safe Knowledge items and injects them through the trusted stage seam", async () => {
    const execute = vi.fn(async () => ({
      content: [{ type: "text", text: "literature token=top-secret" }],
      details: {
        status: "passed",
        items: [{
          entry_id: "literature_1",
          source_id: "source_literature",
          source_type: "literature",
          trust_tier: "experimental",
          freshness: { storage_mode: "live_query", as_of: "2026-07-18T00:00:00Z", freshness_sla: "P7D" },
          privacy_class: "public",
          evidence_role: "reference_only",
          representation: "structured",
          region: "global",
          validity: "active",
          citation: "doi:10.1000/safe",
          doi: "10.1000/safe",
          content: "safe abstract",
          knowledge_base_id: "host-kb-secret",
        }],
        api_key: "top-secret",
      },
    }));
    const { runtime, catalog } = runtimeWith("pi_knowledge_warehouse.literature_search", execute);
    const stageExecute = vi.fn();
    const stageGateway = acceptedStageGateway(stageExecute);
    let injected: unknown;
    const gateway = new AutonomousPackageToolGateway({
      catalog,
      runtime,
      stageGateway,
      withTrustedKnowledgeBuildContext: async (snapshot, operation) => {
        injected = snapshot;
        return operation();
      },
    });
    const memory = new AutonomousPackageKnowledgeWorkingMemory();

    const literature = await gateway.execute(
      tool(catalog, "pi_knowledge_warehouse.literature_search"),
      "literature-safe-memory",
      { query: "egfr", backend_profile: "deepxiv_controlled" },
      "knowledge",
      undefined,
      memory,
    );
    expect(literature.observation).toMatchObject({ status: "accepted", native_status: "passed" });
    expect(memory.size).toBe(1);
    expect(JSON.stringify(memory.snapshot())).not.toMatch(/top-secret|host-kb-secret|api_key|knowledge_base_id/);

    const build = await gateway.execute(
      tool(catalog, "pi_knowledge_warehouse.build_context"),
      "knowledge-build-with-memory",
      {},
      "knowledge",
      undefined,
      memory,
    );
    expect(build.observation).toMatchObject({ status: "accepted" });
    expect(stageExecute).toHaveBeenCalledWith("knowledge.build_context");
    expect(injected).toEqual({ rag_snippets: [], structured_items: [expect.objectContaining({ citation: "doi:10.1000/safe" })] });
  });

  it("does not require the trusted Knowledge seam for unrelated stage execution", async () => {
    const execute = vi.fn(async () => ({
      content: [{ type: "text", text: "safe literature result" }],
      details: {
        status: "passed",
        items: [{
          entry_id: "literature_stage_scope_1",
          source_id: "source_literature",
          source_type: "literature",
          trust_tier: "experimental",
          freshness: { storage_mode: "live_query", as_of: "2026-07-18T00:00:00Z", freshness_sla: "P30D" },
          privacy_class: "public",
          evidence_role: "reference_only",
          representation: "structured",
          region: "global",
          validity: "active",
          citation: "doi:10.1000/stage-scope",
          content: "safe abstract",
        }],
      },
    }));
    const { runtime, catalog } = runtimeWith("pi_knowledge_warehouse.literature_search", execute);
    const stageExecute = vi.fn();
    const gateway = new AutonomousPackageToolGateway({
      catalog,
      runtime,
      stageGateway: acceptedStageGateway(stageExecute),
    });
    const memory = new AutonomousPackageKnowledgeWorkingMemory();

    await gateway.execute(
      tool(catalog, "pi_knowledge_warehouse.literature_search"),
      "literature-stage-scope",
      { query: "egfr", backend_profile: "deepxiv_controlled" },
      "knowledge",
      undefined,
      memory,
    );
    expect(memory.size).toBe(1);

    const result = await gateway.execute(
      tool(catalog, "pi_evidence.load_case"),
      "unrelated-stage-with-memory",
      {},
      "evidence",
      undefined,
      memory,
    );

    expect(result).toMatchObject({
      observation: { status: "accepted", code: "OK" },
      execution_effect: "stage_advanced",
    });
    expect(stageExecute).toHaveBeenCalledWith("evidence.load_case");
  });

  it("routes stage tools only through the trusted fixed gateway and rejects forged model arguments", async () => {
    const runtimeExecute = vi.fn();
    const stageExecute = vi.fn();
    const { runtime, catalog } = runtimeWith("pi_evidence.load_case", runtimeExecute);
    const gateway = new AutonomousPackageToolGateway({
      catalog,
      runtime,
      stageGateway: acceptedStageGateway(stageExecute),
    });
    const stageTool = tool(catalog, "pi_evidence.load_case");

    const forged = await gateway.execute(stageTool, "stage-forged", { case_id: "model-case" }, "evidence");
    expect(forged).toMatchObject({
      observation: { status: "rejected", code: "INVALID_TOOL_ARGUMENTS" },
      internal_pi_operation_calls: 0,
    });
    expect(stageExecute).not.toHaveBeenCalled();
    expect(runtimeExecute).not.toHaveBeenCalled();

    const accepted = await gateway.execute(stageTool, "stage-empty", {}, "evidence");
    expect(accepted).toMatchObject({
      observation: { runtime_tool: "pi_evidence.load_case", status: "accepted" },
      execution_effect: "stage_advanced",
      internal_pi_operation_calls: 1,
    });
    expect(stageExecute).toHaveBeenCalledWith("evidence.load_case");
    expect(runtimeExecute).not.toHaveBeenCalled();
  });

  it("host-binds only planner match after its prerequisite and leaves every other auxiliary argument untouched", async () => {
    let trustedReady = false;
    const matchExecute = vi.fn(async () => ({ content: [{ type: "text", text: "matched" }], details: {} }));
    const { runtime, catalog } = runtimeWith("pi_intervention_planner.match_governed_claims", matchExecute);
    const gateway = new AutonomousPackageToolGateway({
      catalog,
      runtime,
      stageGateway: acceptedStageGateway(),
      readTrustedPlannerMatchContext: () => trustedReady
        ? { binding, planner_context_ref: "planner-context:trusted" }
        : undefined,
    });
    const match = tool(catalog, "pi_intervention_planner.match_governed_claims");

    const early = await gateway.execute(match, "match-early", {}, "planner");
    expect(early).toMatchObject({
      observation: {
        status: "rejected",
        code: "PREREQUISITE_NOT_READY",
        stage: "planner_context_ready",
      },
      internal_pi_operation_calls: 0,
      host_operation_calls: 0,
    });
    expect(matchExecute).not.toHaveBeenCalled();

    trustedReady = true;
    const accepted = await gateway.execute(match, "match-ready", {}, "planner");
    expect(accepted).toMatchObject({
      observation: { status: "accepted" },
      internal_pi_operation_calls: 1,
      host_operation_calls: 0,
    });
    expect(matchExecute).toHaveBeenCalledWith("match-ready", {
      binding,
      planner_context_ref: "planner-context:trusted",
    }, undefined);

    const literatureExecute = vi.fn(async () => ({ content: [{ type: "text", text: "ok" }], details: { status: "passed" } }));
    const other = runtimeWith("pi_knowledge_warehouse.literature_search", literatureExecute);
    const otherGateway = new AutonomousPackageToolGateway({
      catalog: other.catalog,
      runtime: other.runtime,
      stageGateway: acceptedStageGateway(),
      readTrustedPlannerMatchContext: () => ({ binding, planner_context_ref: "must-not-be-injected" }),
    });
    const modelArgs = { query: "egfr", backend_profile: "deepxiv_controlled" };
    const controller = new AbortController();
    await otherGateway.execute(
      tool(other.catalog, "pi_knowledge_warehouse.literature_search"),
      "literature-exact",
      modelArgs,
      "knowledge",
      controller.signal,
    );
    expect(literatureExecute).toHaveBeenCalledWith("literature-exact", modelArgs, controller.signal);
  });
});
