import type { TSchema } from "@earendil-works/pi-ai";
import type { RuntimeTool, RuntimeToolRegistry } from "../composition-root.js";

export const AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME = "package_open" as const;

const packageSpecifications = [
  ["semantic", "semantic_", "Validate and inspect the composed clinical semantic release."],
  ["evidence", "pi_evidence.", "Load governed case evidence and build auditable evidence artifacts."],
  ["knowledge", "pi_knowledge_warehouse.", "Retrieve and assemble governed clinical knowledge context."],
  ["patient_state", "pi_patient_state.", "Build, validate, compare, and lock patient-state snapshots."],
  ["planner", "pi_intervention_planner.", "Build planning context and generate, rank, or revise candidates."],
  ["safety", "pi_clinical_safety_review.", "Apply the clinical safety review gate."],
  ["final_verifier", "pi_final_verifier.", "Verify lineage and build the terminal package."],
] as const;

export const AUTONOMOUS_PACKAGE_IDS = Object.freeze(
  packageSpecifications.map(([id]) => id),
);

export type AutonomousPackageId = typeof packageSpecifications[number][0];

export interface AutonomousPackageCatalogTool {
  readonly packageId: AutonomousPackageId;
  readonly runtimeName: string;
  readonly providerName: string;
  readonly runtimeTool: RuntimeTool;
}

export interface AutonomousPackageCatalogEntry {
  readonly id: AutonomousPackageId;
  readonly runtimePrefix: string;
  readonly responsibility: string;
  readonly tools: readonly AutonomousPackageCatalogTool[];
}

export interface AutonomousPackageCatalog {
  readonly packages: readonly AutonomousPackageCatalogEntry[];
  readonly tools: readonly AutonomousPackageCatalogTool[];
  readonly size: number;
  getPackage(packageId: string): AutonomousPackageCatalogEntry | undefined;
  requirePackage(packageId: string): AutonomousPackageCatalogEntry;
  getByRuntimeName(runtimeName: string): AutonomousPackageCatalogTool | undefined;
  getByProviderName(providerName: string): AutonomousPackageCatalogTool | undefined;
  requireRuntimeNameForProviderName(providerName: string): string;
}

export function autonomousProviderToolName(runtimeName: string): string {
  const providerName = runtimeName.replaceAll(".", "__");
  if (!/^[A-Za-z0-9_-]+$/.test(providerName)) {
    throw new Error(`autonomous_package_tool_alias_invalid:${runtimeName}`);
  }
  return providerName;
}

export function autonomousRuntimeToolParameters(tool: RuntimeTool): TSchema {
  if (tool.parameters === null || typeof tool.parameters !== "object") {
    throw new Error(`autonomous_package_tool_parameters_missing:${tool.name}`);
  }
  return tool.parameters as TSchema;
}

function packageSpecificationFor(runtimeName: string): typeof packageSpecifications[number] {
  const matches = packageSpecifications.filter(([, prefix]) => runtimeName.startsWith(prefix));
  if (matches.length !== 1) {
    throw new Error(`autonomous_package_tool_membership_invalid:${runtimeName}`);
  }
  return matches[0]!;
}

export function createAutonomousPackageCatalog(
  registry: RuntimeToolRegistry,
): AutonomousPackageCatalog {
  const byRuntimeName = new Map<string, AutonomousPackageCatalogTool>();
  const byProviderName = new Map<string, AutonomousPackageCatalogTool>();
  const mutablePackageTools = new Map<AutonomousPackageId, AutonomousPackageCatalogTool[]>(
    packageSpecifications.map(([id]) => [id, []]),
  );

  for (const runtimeName of registry.names) {
    const providerName = autonomousProviderToolName(runtimeName);
    if (providerName === AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME) {
      throw new Error(`autonomous_package_tool_alias_reserved:${runtimeName}`);
    }
    if (byProviderName.has(providerName)) {
      throw new Error(`autonomous_package_tool_alias_not_unique:${providerName}`);
    }
    const [packageId] = packageSpecificationFor(runtimeName);
    const catalogTool = Object.freeze({
      packageId,
      runtimeName,
      providerName,
      runtimeTool: registry.require(runtimeName),
    });
    byRuntimeName.set(runtimeName, catalogTool);
    byProviderName.set(providerName, catalogTool);
    mutablePackageTools.get(packageId)!.push(catalogTool);
  }

  if (byRuntimeName.size !== registry.size || byRuntimeName.size !== registry.names.length) {
    throw new Error("autonomous_package_catalog_registry_size_mismatch");
  }

  const packages = Object.freeze(packageSpecifications.map(([id, runtimePrefix, responsibility]) => {
    const tools = Object.freeze([...mutablePackageTools.get(id)!].sort(
      (left, right) => left.runtimeName < right.runtimeName ? -1 : left.runtimeName > right.runtimeName ? 1 : 0,
    ));
    if (tools.length === 0) throw new Error(`autonomous_package_empty:${id}`);
    return Object.freeze({ id, runtimePrefix, responsibility, tools });
  }));
  const tools = Object.freeze(packages.flatMap((entry) => entry.tools));
  const byPackageId = new Map(packages.map((entry) => [entry.id, entry]));

  return Object.freeze({
    packages,
    tools,
    size: tools.length,
    getPackage: (packageId: string) => byPackageId.get(packageId as AutonomousPackageId),
    requirePackage(packageId: string): AutonomousPackageCatalogEntry {
      const entry = byPackageId.get(packageId as AutonomousPackageId);
      if (entry === undefined) throw new Error(`autonomous_package_unknown:${packageId}`);
      return entry;
    },
    getByRuntimeName: (runtimeName: string) => byRuntimeName.get(runtimeName),
    getByProviderName: (providerName: string) => byProviderName.get(providerName),
    requireRuntimeNameForProviderName(providerName: string): string {
      const entry = byProviderName.get(providerName);
      if (entry === undefined) throw new Error(`autonomous_package_tool_alias_unknown:${providerName}`);
      return entry.runtimeName;
    },
  });
}

export function autonomousPackageCatalogPrompt(catalog: AutonomousPackageCatalog): string {
  return catalog.packages
    .map((entry) => `${entry.id}: ${entry.responsibility} Tool count: ${entry.tools.length}.`)
    .join("\n");
}
