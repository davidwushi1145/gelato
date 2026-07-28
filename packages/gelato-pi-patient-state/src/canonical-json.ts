import { sha256Text } from "./redaction.ts";
import { PATIENT_STATE_DIGEST_SCHEMA_VERSION } from "./types.ts";

export function canonicalize(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const child = (value as Record<string, unknown>)[key];
    if (child !== undefined) out[key] = canonicalize(child);
  }
  return out;
}

export function canonicalStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function digestPatientState(value: unknown): string {
  return `sha256:${sha256Text(`${PATIENT_STATE_DIGEST_SCHEMA_VERSION}:${canonicalStringify(value)}`)}`;
}

export function deepFreeze<T>(value: T, visited: WeakSet<object> = new WeakSet<object>()): T {
  if (value && typeof value === "object") {
    const objectValue = value as object;
    if (visited.has(objectValue)) return value;
    visited.add(objectValue);
    for (const child of Object.values(objectValue as Record<string, unknown>)) deepFreeze(child, visited);
    Object.freeze(objectValue);
  }
  return value;
}

export function deepClone<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value)) as T;
}
