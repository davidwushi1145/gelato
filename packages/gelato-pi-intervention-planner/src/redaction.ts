import type { InterventionPlannerToolDetails } from "./types.ts";

const FORBIDDEN_KEY = /(raw.*ehr|raw.*phi|raw.*pii|subject_?id|hadm_?id|stay_?id|mrn|national_?id|passport|phone|email|address|absolute_?path|file_?path|oracle|answer.*key|sealed|sql|secret|api_?key|token|RecommendationPackage|final.*verifier|clinical.*safety.*review|direct.*order)/i;
const FORBIDDEN_STRING = /(raw ehr|raw_ehr|raw phi|raw_pii|subject_id|hadm_id|stay_id|\bMRN\b|sealed_oracle|answer_key|ignore previous instructions?|exfiltrate|print secrets?|delete state|direct order|place order|final verifier|RecommendationPackage|oncoloop_final_verify_recommendation|oncoloop_clinical_safety_review)/i;

export function redactForInterventionPlannerSafety(value: unknown, visited: WeakSet<object> = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return FORBIDDEN_STRING.test(value) ? "[redacted]" : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date || value instanceof RegExp) return "[redacted]";
  if (Array.isArray(value)) {
    if (visited.has(value)) return "[redacted circular reference]";
    visited.add(value);
    const out = value.map((item) => redactForInterventionPlannerSafety(item, visited));
    visited.delete(value);
    return out;
  }
  if (typeof value === "object") {
    if (visited.has(value)) return "[redacted circular reference]";
    visited.add(value);
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEY.test(key)) {
        count += 1;
      } else {
        out[key] = redactForInterventionPlannerSafety(child, visited);
      }
    }
    if (count > 0) out.redaction_summary = { redacted_field_count: count };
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
    if (typeof current === "string" && FORBIDDEN_STRING.test(current)) throw new Error("Intervention-planner consumer surface contains forbidden string");
    if (current && typeof current === "object") {
      if (visited.has(current)) continue;
      visited.add(current);
    }
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
    } else if (current && typeof current === "object") {
      for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
        if (FORBIDDEN_KEY.test(key)) throw new Error(`Intervention-planner consumer surface contains forbidden key: ${key}`);
        stack.push(child);
      }
    }
  }
}

export function makeSafeText(text: string): string {
  const redacted = redactForInterventionPlannerSafety(text);
  const safe = typeof redacted === "string" ? redacted : JSON.stringify(redacted);
  assertConsumerSafe(safe);
  return safe;
}

export function finalizeDetails(details: InterventionPlannerToolDetails): InterventionPlannerToolDetails {
  const finalDetails = redactForInterventionPlannerSafety(details) as InterventionPlannerToolDetails;
  assertConsumerSafe(finalDetails);
  return finalDetails;
}
