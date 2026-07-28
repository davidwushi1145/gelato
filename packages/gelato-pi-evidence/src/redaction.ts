import { createHash } from "node:crypto";
import type { EvidenceToolDetails } from "./types.ts";

const FORBIDDEN_KEY = /(raw.*id|source.*row|subject_?id|hadm_?id|stay_?id|absolute.*time|timestamp|provenance|oracle|sealed|label|target|rubric|answer.*key|rxnorm|umls|omop.*name|sql|contentHash|redactedFieldHashes)/i;
const ORACLE_MARKER_TERMS = [
  "sealed_oracles",
  "expected_output",
  "expected_outputs",
  "answer_key",
  "answer_keys",
  "evaluation_rubric",
  "true_split",
  "benchmark_cancer_type",
] as const;
const FORBIDDEN_STRING = new RegExp(
  `(${ORACLE_MARKER_TERMS.map((term) => term.replaceAll("_", String.raw`[_\s-]+`)).join("|")}|subject_id|hadm_id|stay_id|provenance_hash|unsafe_raw|MRCONSO\\.RRF|sha256:)`,
  "i",
);

export function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function redactForEvidenceSafety(value: unknown, visited: WeakSet<object> = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return FORBIDDEN_STRING.test(value) ? "[redacted]" : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return "[redacted]";
  if (value instanceof RegExp) return "[redacted]";
  if (Array.isArray(value)) {
    if (visited.has(value)) return "[redacted circular reference]";
    visited.add(value);
    return value.map((item) => redactForEvidenceSafety(item, visited));
  }
  if (typeof value === "object") {
    if (visited.has(value)) return "[redacted circular reference]";
    visited.add(value);
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEY.test(key)) {
        out.redaction_summary = {
          redacted_field_count: ((out.redaction_summary as { redacted_field_count?: number } | undefined)?.redacted_field_count ?? 0) + 1,
        };
      } else {
        out[key] = redactForEvidenceSafety(child, visited);
      }
    }
    return out;
  }
  return "[redacted]";
}

export function assertConsumerSafe(value: unknown): void {
  const stack: unknown[] = [value];
  const visited = new WeakSet<object>();
  while (stack.length) {
    const current = stack.pop();
    if (typeof current === "string" && FORBIDDEN_STRING.test(current)) throw new Error("Evidence consumer surface contains forbidden string");
    if (current && typeof current === "object") {
      if (visited.has(current)) continue;
      visited.add(current);
    }
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
    } else if (current && typeof current === "object") {
      for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
        if (FORBIDDEN_KEY.test(key)) throw new Error(`Evidence consumer surface contains forbidden key: ${key}`);
        stack.push(child);
      }
    }
  }
}

export function makeSafeText(text: string): string {
  const redacted = redactForEvidenceSafety(text);
  const safe = typeof redacted === "string" ? redacted : JSON.stringify(redacted);
  assertConsumerSafe(safe);
  return safe;
}

export function finalizeDetails(details: EvidenceToolDetails, _content: string): EvidenceToolDetails {
  const finalDetails = redactForEvidenceSafety(details) as EvidenceToolDetails;
  assertConsumerSafe(finalDetails);
  return finalDetails;
}
