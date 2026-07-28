import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createClinicalSafetyReviewTools } from "@gelato/pi-clinical-safety-review";
import { createEvidenceTools } from "@gelato/pi-evidence";
import { createFinalVerifierTools } from "@gelato/pi-final-verifier";
import { createInterventionPlannerTools } from "@gelato/pi-intervention-planner";
import { createKnowledgeWarehouseTools } from "@gelato/pi-knowledge-warehouse";
import { createPatientStateTools } from "@gelato/pi-patient-state";
import { createClinicalSemanticTools } from "@gelato/pi-semantic";
import { describe, expect, it } from "vitest";
import { AUTONOMOUS_TOOL_REGISTRY, createRuntimeToolRegistry, type RuntimeTool } from "../../src/index.js";

const packageNames = ["semantic", "evidence", "knowledge", "patient_state", "planner", "safety", "final_verifier"] as const;
type PackageName = typeof packageNames[number];
interface InventoryEntry { readonly count: number; readonly names: readonly string[]; }
interface RuntimeToolInventoryFixture {
  readonly schema_version: "runtime_tool_inventory.v1";
  readonly packages: Readonly<Record<PackageName, InventoryEntry>>;
  readonly runtime_registry: InventoryEntry;
  readonly fixed_a1: { readonly count: number; readonly logical_tools: readonly string[] };
}

const fixture = JSON.parse(readFileSync(resolve(process.cwd(), "packages/gelato-agent-core/tests/fixtures/runtime-tool-inventory.v1.json"), "utf8")) as RuntimeToolInventoryFixture;
const packageTools = {
  semantic: createClinicalSemanticTools(), evidence: createEvidenceTools(), knowledge: createKnowledgeWarehouseTools(),
  patient_state: createPatientStateTools(), planner: createInterventionPlannerTools(), safety: createClinicalSafetyReviewTools(),
  final_verifier: createFinalVerifierTools(),
} satisfies Record<PackageName, readonly { readonly name: string }[]>;

function sortedNames(tools: readonly { readonly name: string }[]): string[] { return tools.map((tool) => tool.name).sort(); }

describe("runtime tool inventory", () => {
  it("locks the exact seven package factory inventories", () => {
    expect(fixture.schema_version).toBe("runtime_tool_inventory.v1");
    expect(Object.keys(fixture.packages)).toEqual(packageNames);
    for (const packageName of packageNames) {
      const actualNames = sortedNames(packageTools[packageName]);
      const expected = fixture.packages[packageName];
      expect(actualNames, packageName).toEqual(expected.names);
      expect(actualNames, packageName).toHaveLength(expected.count);
      expect(new Set(actualNames).size, packageName).toBe(expected.count);
    }
  });

  it("locks the exact combined runtime registry", () => {
    const allTools = packageNames.flatMap((packageName) => packageTools[packageName]) as RuntimeTool[];
    const registry = createRuntimeToolRegistry(allTools);
    expect(registry.names).toEqual(fixture.runtime_registry.names);
    expect(registry.size).toBe(fixture.runtime_registry.count);
    expect(registry.names).toHaveLength(44);
    expect(new Set(registry.names).size).toBe(44);
  });

  it("locks the fixed A1 logical tool inventory", () => {
    const logicalTools = AUTONOMOUS_TOOL_REGISTRY.map((definition) => definition.logicalName);
    expect(logicalTools).toEqual(fixture.fixed_a1.logical_tools);
    expect(logicalTools).toHaveLength(fixture.fixed_a1.count);
    expect(logicalTools).toHaveLength(16);
    expect(new Set(logicalTools).size).toBe(16);
  });
});
