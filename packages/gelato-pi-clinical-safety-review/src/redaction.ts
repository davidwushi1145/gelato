import { createHash } from "node:crypto";
import type { ClinicalSafetyReviewToolDetails } from "./types.ts";

// PHI + oracle denylists. Mirrors the patient-state/evidence redaction denylist
// shape: structured detail keys and free-text strings that must never reach a
// model-facing consumer surface.
const FORBIDDEN_KEY = /(raw.*id|source.*row|subject_?id|hadm_?id|stay_?id|\bmrn\b|absolute.*time|timestamp|oracle|sealed|label|target|rubric|answer.*key|sql|raw.*ehr|raw.*phi|raw.*pii|\bphi\b|\bpii\b|provenance|contentHash|redactedFieldHashes)/i;
const FORBIDDEN_STRING = /(subject_id|hadm_id|stay_id|\bmrn\b|unsafe_raw|raw ehr|raw_ehr|raw phi|raw_phi|raw pii|raw_pii|sealed_oracle|answer_key)/i;

export function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function redactForClinicalSafetyReviewSafety(value: unknown, visited: WeakSet<object> = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return FORBIDDEN_STRING.test(value) ? "[redacted]" : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date || value instanceof RegExp) return "[redacted]";
  if (Array.isArray(value)) {
    if (visited.has(value)) return "[redacted circular reference]";
    visited.add(value);
    const out = value.map((item) => redactForClinicalSafetyReviewSafety(item, visited));
    visited.delete(value);
    return out;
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
        out[key] = redactForClinicalSafetyReviewSafety(child, visited);
      }
    }
    visited.delete(value);
    return out;
  }
  return "[redacted]";
}

export function assertConsumerSafe(value: unknown): void {
  const stack: unknown[] = [value];
  const visited = new WeakSet<object>();
  while (stack.length) {
    const current = stack.pop();
    if (typeof current === "string" && FORBIDDEN_STRING.test(current)) throw new Error("Clinical-safety-review consumer surface contains forbidden string");
    if (current && typeof current === "object") {
      if (visited.has(current)) continue;
      visited.add(current);
    }
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
    } else if (current && typeof current === "object") {
      for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
        if (FORBIDDEN_KEY.test(key)) throw new Error(`Clinical-safety-review consumer surface contains forbidden key: ${key}`);
        stack.push(child);
      }
    }
  }
}

export function makeSafeText(text: string): string {
  const redacted = redactForClinicalSafetyReviewSafety(text);
  const safe = typeof redacted === "string" ? redacted : JSON.stringify(redacted);
  assertConsumerSafe(safe);
  return safe;
}

export function finalizeDetails(details: ClinicalSafetyReviewToolDetails, _content: string): ClinicalSafetyReviewToolDetails {
  const finalDetails = redactForClinicalSafetyReviewSafety(details) as ClinicalSafetyReviewToolDetails;
  assertConsumerSafe(finalDetails);
  return finalDetails;
}
