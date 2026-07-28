import { createClinicalSafetyReviewTools } from "@gelato/pi-clinical-safety-review";
import { createEvidenceTools } from "@gelato/pi-evidence";
import { createFinalVerifierTools } from "@gelato/pi-final-verifier";
import { createInterventionPlannerTools } from "@gelato/pi-intervention-planner";
import { createKnowledgeWarehouseTools } from "@gelato/pi-knowledge-warehouse";
import { createPatientStateTools } from "@gelato/pi-patient-state";
import { createClinicalSemanticTools } from "@gelato/pi-semantic";
import { describe, expect, it, vi } from "vitest";
import {
  AUTONOMOUS_PACKAGE_IDS,
  AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
  AUTONOMOUS_PLANNER_MATCH_RUNTIME_NAME,
  AUTONOMOUS_TOOL_REGISTRY,
  AutonomousPackageDisclosureController,
  classifyAutonomousPackageTool,
  autonomousStageDefinitionForRuntimeName,
  autonomousProviderToolName,
  createAutonomousPackageCatalog,
  createRuntimeToolRegistry,
  type RuntimeTool,
  type RuntimeToolRegistry,
} from "../../src/index.js";

const packageCounts = {
  semantic: 6,
  evidence: 10,
  knowledge: 14,
  patient_state: 6,
  planner: 5,
  safety: 1,
  final_verifier: 2,
} as const;

function currentRegistry() {
  return createRuntimeToolRegistry([
    ...createClinicalSemanticTools(),
    ...createEvidenceTools(),
    ...createKnowledgeWarehouseTools(),
    ...createPatientStateTools(),
    ...createInterventionPlannerTools(),
    ...createClinicalSafetyReviewTools(),
    ...createFinalVerifierTools(),
  ] as RuntimeTool[]);
}

function syntheticRegistry(tools: readonly RuntimeTool[]): RuntimeToolRegistry {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const names = Object.freeze([...byName.keys()].sort());
  return {
    names,
    size: names.length,
    get: (name) => byName.get(name),
    require(name) {
      const tool = byName.get(name);
      if (tool === undefined) throw new Error(`missing:${name}`);
      return tool;
    },
    statusAdapter() {
      throw new Error("not used by catalog construction");
    },
  };
}

describe("autonomous package catalog", () => {
  it("derives the exact current seven-package inventory from the runtime registry", () => {
    const registry = currentRegistry();
    const catalog = createAutonomousPackageCatalog(registry);
    expect(catalog.packages.map((entry) => entry.id)).toEqual(AUTONOMOUS_PACKAGE_IDS);
    expect(catalog.size).toBe(44);
    expect(catalog.tools.map((entry) => entry.runtimeName).sort()).toEqual([...registry.names]);
    for (const entry of catalog.packages) {
      expect(entry.tools).toHaveLength(packageCounts[entry.id]);
      expect(new Set(entry.tools.map((tool) => tool.runtimeName)).size).toBe(entry.tools.length);
    }
  });

  it("creates deterministic reversible provider aliases without fuzzy lookup", () => {
    const catalog = createAutonomousPackageCatalog(currentRegistry());
    expect(autonomousProviderToolName("pi_knowledge_warehouse.literature_search"))
      .toBe("pi_knowledge_warehouse__literature_search");
    expect(autonomousProviderToolName("semantic_validate_release")).toBe("semantic_validate_release");
    expect(catalog.requireRuntimeNameForProviderName("pi_knowledge_warehouse__literature_search"))
      .toBe("pi_knowledge_warehouse.literature_search");
    expect(catalog.getByProviderName("PI_KNOWLEDGE_WAREHOUSE__LITERATURE_SEARCH")).toBeUndefined();
    expect(() => catalog.requireRuntimeNameForProviderName("literature_search"))
      .toThrowError("autonomous_package_tool_alias_unknown:literature_search");
  });

  it("rejects alias collisions, the reserved selector, and unclassified runtime tools", () => {
    const execute = vi.fn();
    expect(() => createAutonomousPackageCatalog(syntheticRegistry([
      { name: "semantic_probe.part", execute },
      { name: "semantic_probe__part", execute },
    ]))).toThrowError("autonomous_package_tool_alias_not_unique:semantic_probe__part");
    expect(() => createAutonomousPackageCatalog(syntheticRegistry([
      { name: AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME, execute },
    ]))).toThrowError("autonomous_package_tool_alias_reserved:package_open");
    expect(() => createAutonomousPackageCatalog(syntheticRegistry([
      { name: "host.persist_and_evaluate", execute },
    ]))).toThrowError("autonomous_package_tool_membership_invalid:host.persist_and_evaluate");
  });

  it("keeps exactly one active package and replaces the visible set deterministically", () => {
    const catalog = createAutonomousPackageCatalog(currentRegistry());
    const disclosure = new AutonomousPackageDisclosureController(catalog);
    const executor = vi.fn(async () => ({ content: [], details: {} }));
    expect(disclosure.activePackage).toBeUndefined();
    expect(disclosure.visibleTools(executor).map((tool) => tool.name)).toEqual([AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME]);

    for (const packageId of AUTONOMOUS_PACKAGE_IDS) {
      disclosure.openPackage(packageId);
      const expected = [
        AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
        ...catalog.requirePackage(packageId).tools.map((tool) => tool.providerName),
      ];
      expect(disclosure.activePackage).toBe(packageId);
      expect(disclosure.visibleTools(executor).map((tool) => tool.name)).toEqual(expected);
      disclosure.openPackage(packageId);
      expect(disclosure.visibleTools(executor).map((tool) => tool.name)).toEqual(expected);
    }
  });

  it("exposes representative native descriptions and the correct native-or-closed schema across all packages", () => {
    const catalog = createAutonomousPackageCatalog(currentRegistry());
    const disclosure = new AutonomousPackageDisclosureController(catalog);
    const invoke = vi.fn(async () => ({ content: [], details: {} }));
    const representatives = [
      "semantic_get_report_only_inventory",
      "pi_evidence.search_case_events",
      "pi_knowledge_warehouse.register_source",
      "pi_knowledge_warehouse.literature_search",
      "pi_patient_state.diff_snapshots",
      AUTONOMOUS_PLANNER_MATCH_RUNTIME_NAME,
      "pi_clinical_safety_review.site_check",
      "pi_final_verifier.verify",
    ] as const;

    for (const runtimeName of representatives) {
      const catalogTool = catalog.getByRuntimeName(runtimeName)!;
      disclosure.openPackage(catalogTool.packageId);
      const providerTool = disclosure.visibleTools(invoke)
        .find((candidate) => candidate.name === catalogTool.providerName)!;
      expect(providerTool.description, runtimeName).toContain(catalogTool.runtimeTool.description);
      expect(providerTool.description.length, runtimeName).toBeGreaterThan(0);
      const hostBound = autonomousStageDefinitionForRuntimeName(runtimeName) !== undefined
        || runtimeName === AUTONOMOUS_PLANNER_MATCH_RUNTIME_NAME;
      if (hostBound) {
        expect(providerTool.parameters, runtimeName).toEqual({
          type: "object",
          properties: {},
          additionalProperties: false,
        });
      } else {
        expect(providerTool.parameters, runtimeName).toBe(catalogTool.runtimeTool.parameters);
      }
    }
  });

  it("partitions every catalog tool exactly once and composes aligned local A2 facts", () => {
    const catalog = createAutonomousPackageCatalog(currentRegistry());
    const disclosure = new AutonomousPackageDisclosureController(catalog);
    const invoke = vi.fn(async () => ({ content: [], details: {} }));
    const requiredByRuntimeName = new Map(
      AUTONOMOUS_TOOL_REGISTRY.map((definition) => [definition.operation, definition]),
    );
    const counts = new Map<string, number>();

    for (const catalogTool of catalog.tools) {
      const nativeDescription = catalogTool.runtimeTool.description;
      const classification = classifyAutonomousPackageTool(catalogTool.runtimeName);
      counts.set(classification.kind, (counts.get(classification.kind) ?? 0) + 1);
      disclosure.openPackage(catalogTool.packageId);
      const providerTool = disclosure.visibleTools(invoke)
        .find((candidate) => candidate.name === catalogTool.providerName)!;

      expect(catalogTool.runtimeTool.description, catalogTool.runtimeName).toBe(nativeDescription);
      expect(providerTool.description, catalogTool.runtimeName).toContain(`kind=${classification.kind}`);
      expect(providerTool.description, catalogTool.runtimeName)
        .toContain(`prerequisite_stage=${classification.prerequisiteStage}`);
      expect(providerTool.description, catalogTool.runtimeName).toContain(`arguments=${classification.arguments}`);
      expect(providerTool.description, catalogTool.runtimeName)
        .toContain(`advances_fsm=${String(classification.advancesFsm)}`);
      expect(providerTool.description, catalogTool.runtimeName)
        .toContain(`retrieval=${String(classification.retrieval)}`);
      expect(providerTool.description, catalogTool.runtimeName).toContain(
        `retrieval_credit=${classification.retrievalCredit ? "native_status=passed" : "false"}`,
      );

      const required = requiredByRuntimeName.get(catalogTool.runtimeName);
      if (required === undefined) {
        expect(classification.kind, catalogTool.runtimeName).not.toBe("required_stage");
      } else {
        expect(classification, catalogTool.runtimeName).toMatchObject({
          kind: "required_stage",
          prerequisiteStage: required.stage,
          arguments: "{}",
          advancesFsm: true,
          retrieval: false,
          retrievalCredit: false,
        });
      }
    }

    expect(Object.fromEntries(counts)).toEqual({
      required_stage: 16,
      optional_auxiliary: 18,
      read_only_retrieval: 8,
      host_only_write: 2,
    });
  });

  it("keeps aliases, schemas, package counts, and disclosure replacement invariant under description overlays", () => {
    const catalog = createAutonomousPackageCatalog(currentRegistry());
    const disclosure = new AutonomousPackageDisclosureController(catalog);
    const invoke = vi.fn(async () => ({ content: [], details: {} }));
    const expectedAliases = new Map(catalog.tools.map((entry) => [entry.runtimeName, entry.providerName]));
    const expectedSchemas = new Map(catalog.tools.map((entry) => [
      entry.runtimeName,
      autonomousStageDefinitionForRuntimeName(entry.runtimeName) !== undefined
        || entry.runtimeName === AUTONOMOUS_PLANNER_MATCH_RUNTIME_NAME
        ? { type: "object", properties: {}, additionalProperties: false }
        : entry.runtimeTool.parameters,
    ]));

    expect(disclosure.visibleTools(invoke).map((tool) => tool.name)).toEqual([AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME]);
    for (const packageId of AUTONOMOUS_PACKAGE_IDS) {
      const entry = disclosure.openPackage(packageId);
      const visible = disclosure.visibleTools(invoke);
      expect(visible).toHaveLength(entry.tools.length + 1);
      expect(visible.slice(1).map((tool) => tool.name)).toEqual(
        entry.tools.map((tool) => expectedAliases.get(tool.runtimeName)),
      );
      for (const providerTool of visible.slice(1)) {
        const runtimeName = catalog.requireRuntimeNameForProviderName(providerTool.name);
        expect(providerTool.parameters, runtimeName).toEqual(expectedSchemas.get(runtimeName));
      }
    }
    expect(catalog.size).toBe(44);
  });
});
