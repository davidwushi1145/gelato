import { createHash } from "node:crypto";
import { INTERVENTION_PLANNER_TRACE_SCHEMA_VERSION, type InterventionPlannerToolStatus, type ToolTrace } from "./types.ts";


export function stableJsonHash(value: unknown, length = 16): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex").slice(0, length);
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${stableStringify(child)}`).join(",")}}`;
}

export function makeTrace(name: string, status: InterventionPlannerToolStatus, inputCount: number, outputCount: number, warnings: string[] = [], errors: string[] = [], seed: unknown = {}): ToolTrace {
  const trace_id = `trace:${name}:${stableJsonHash({ name, status, inputCount, outputCount, warnings, errors, seed }, 12)}`;
  return {
    trace_id,
    trace_schema_version: INTERVENTION_PLANNER_TRACE_SCHEMA_VERSION,
    steps: [{
      step_id: `${name}:step:1`,
      name,
      status,
      input_count: inputCount,
      output_count: outputCount,
      warnings,
      errors,
    }],
  };
}
