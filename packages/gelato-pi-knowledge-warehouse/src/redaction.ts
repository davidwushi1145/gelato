import { createHash } from "node:crypto";
import { containsModelForbiddenString, isModelForbiddenKey, redactModelForbiddenString } from "./policy/safety-policy.ts";

const REDACTION_SUMMARY_KEY = "__redaction_summary";

export function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function redactString(value: string): string {
  return redactModelForbiddenString(value);
}

export function redactForKnowledgeWarehouseSafety(value: unknown, visited: WeakSet<object> = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactString(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date || value instanceof RegExp) return "[redacted]";
  if (Array.isArray(value)) {
    if (visited.has(value)) return "[redacted circular reference]";
    visited.add(value);
    return value.map((item) => redactForKnowledgeWarehouseSafety(item, visited));
  }
  if (typeof value === "object") {
    if (visited.has(value)) return "[redacted circular reference]";
    visited.add(value);
    const out: Record<string, unknown> = {};
    let redacted = 0;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (isModelForbiddenKey(key)) {
        redacted += 1;
      } else {
        out[key] = redactForKnowledgeWarehouseSafety(child, visited);
      }
    }
    if (redacted > 0) out[REDACTION_SUMMARY_KEY] = { redacted_field_count: redacted };
    return out;
  }
  return "[redacted]";
}

export function assertConsumerSafe(value: unknown): void {
  const stack: unknown[] = [value];
  const visited = new WeakSet<object>();
  while (stack.length) {
    const current = stack.pop();
    if (typeof current === "string" && containsModelForbiddenString(current)) {
      throw new Error("Knowledge warehouse surface contains forbidden string");
    }
    if (current && typeof current === "object") {
      if (visited.has(current)) continue;
      visited.add(current);
      for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
        if (isModelForbiddenKey(key)) throw new Error(`Knowledge warehouse surface contains forbidden key: ${key}`);
        stack.push(child);
      }
    }
  }
}

export function makeSafeText(text: string): string {
  const redacted = redactForKnowledgeWarehouseSafety(text);
  const safe = typeof redacted === "string" ? redacted : JSON.stringify(redacted);
  assertConsumerSafe(safe);
  return safe;
}

export function finalizeDetails<T extends Record<string, unknown>>(details: T): T {
  const finalDetails = redactForKnowledgeWarehouseSafety(details) as T;
  assertConsumerSafe(finalDetails);
  return finalDetails;
}
