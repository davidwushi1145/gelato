import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { RuntimeToolRegistry } from "./composition-root.js";

const REGISTER_SOURCE = "pi_knowledge_warehouse.register_source";
const SOURCE_TYPES = new Set([
  "literature",
  "cohort_pattern",
  "health_system_resource",
  "guideline",
  "drug_label",
  "regulatory_gate",
  "structured_rule",
  "document",
  "local_fixture",
]);
const REGIONS = new Set(["global", "US", "CN", "EU", "other"]);
const TRUST_TIERS = new Set(["authoritative", "curated", "local_fixture", "experimental"]);

interface ConfiguredWeKnoraSource {
  readonly source_id: string;
  readonly source_type: string;
  readonly region: string;
  readonly title: string;
  readonly trust_tier: string;
  readonly knowledge_base_id: string;
}

export class HostWeKnoraSourceInitializationError extends Error {
  readonly code = "WEKNORA_SOURCE_INITIALIZATION_FAILED";

  constructor() {
    super("WEKNORA_SOURCE_INITIALIZATION_FAILED");
    this.name = "HostWeKnoraSourceInitializationError";
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function requiredString(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new HostWeKnoraSourceInitializationError();
  return value.trim();
}

function configuredSources(document: unknown): ConfiguredWeKnoraSource[] {
  const root = record(document);
  const weknora = record(root?.weknora);
  if (weknora === undefined) return [];
  if (!Array.isArray(weknora.search_groups)) throw new HostWeKnoraSourceInitializationError();
  const sources: ConfiguredWeKnoraSource[] = [];
  const bySourceId = new Map<string, ConfiguredWeKnoraSource>();
  for (const group of weknora.search_groups) {
    const sourceGroup = record(group);
    if (sourceGroup === undefined || !Array.isArray(sourceGroup.sources)) throw new HostWeKnoraSourceInitializationError();
    for (const sourceValue of sourceGroup.sources) {
      const source = record(sourceValue);
      if (source === undefined) throw new HostWeKnoraSourceInitializationError();
      const projected = Object.freeze({
        source_id: requiredString(source.source_id),
        source_type: requiredString(source.source_type),
        region: requiredString(source.region),
        title: requiredString(source.title ?? source.name),
        trust_tier: source.trust_tier === undefined ? "curated" : requiredString(source.trust_tier),
        knowledge_base_id: requiredString(source.knowledge_base_id),
      });
      if (!SOURCE_TYPES.has(projected.source_type)
        || !REGIONS.has(projected.region)
        || !TRUST_TIERS.has(projected.trust_tier)) throw new HostWeKnoraSourceInitializationError();
      const existing = bySourceId.get(projected.source_id);
      if (existing !== undefined) {
        if (JSON.stringify(existing) !== JSON.stringify(projected)) throw new HostWeKnoraSourceInitializationError();
        continue;
      }
      bySourceId.set(projected.source_id, projected);
      sources.push(projected);
    }
  }
  return sources;
}

function stableSourceDigest(sourceId: string): string {
  return createHash("sha256").update(`gelato:weknora-source:v1:${sourceId}`).digest("hex");
}

function sourceBindingsPath(env: NodeJS.ProcessEnv): string | undefined {
  if (env.GELATO_WEKNORA_SOURCE_BINDINGS_FILE) return env.GELATO_WEKNORA_SOURCE_BINDINGS_FILE;
  if (env.ONCOLOOP_WEKNORA_SOURCE_BINDINGS_FILE) {
    process.emitWarning("ONCOLOOP_WEKNORA_SOURCE_BINDINGS_FILE is deprecated; use GELATO_WEKNORA_SOURCE_BINDINGS_FILE.", { code: "GELATO_LEGACY_ENV" });
    return env.ONCOLOOP_WEKNORA_SOURCE_BINDINGS_FILE;
  }
  return undefined;
}

function detailsStatus(value: unknown): string | undefined {
  const details = record(record(value)?.details);
  return typeof details?.status === "string" ? details.status : undefined;
}

export async function initializeHostWeKnoraSources(input: Readonly<{
  readonly runtime: Pick<RuntimeToolRegistry, "require">;
  readonly env?: NodeJS.ProcessEnv;
}>): Promise<Readonly<{ initialized: number }>> {
  const configuredPath = sourceBindingsPath(input.env ?? process.env);
  if (configuredPath === undefined || configuredPath.trim().length === 0) return Object.freeze({ initialized: 0 });
  let bytes: string;
  try {
    bytes = await readFile(configuredPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return Object.freeze({ initialized: 0 });
    throw new HostWeKnoraSourceInitializationError();
  }
  let document: unknown;
  try {
    document = JSON.parse(bytes);
  } catch {
    throw new HostWeKnoraSourceInitializationError();
  }
  const sources = configuredSources(document);
  if (sources.length === 0) return Object.freeze({ initialized: 0 });
  let tool: ReturnType<Pick<RuntimeToolRegistry, "require">["require"]>;
  try {
    tool = input.runtime.require(REGISTER_SOURCE);
  } catch {
    throw new HostWeKnoraSourceInitializationError();
  }
  for (const source of sources) {
    const digest = stableSourceDigest(source.source_id);
    let result: unknown;
    try {
      result = await tool.execute(`host-weknora-source-${digest.slice(0, 16)}`, {
        source_id: source.source_id,
        source_type: source.source_type,
        region: source.region,
        title: source.title,
        trust_tier: source.trust_tier,
        knowledge_base_id: source.knowledge_base_id,
        mode: "apply",
        backend_profile: "weknora_controlled",
        idempotency_key: `weknora_source_${digest}`,
      });
    } catch {
      throw new HostWeKnoraSourceInitializationError();
    }
    if (detailsStatus(result) !== "applied") throw new HostWeKnoraSourceInitializationError();
  }
  return Object.freeze({ initialized: sources.length });
}
