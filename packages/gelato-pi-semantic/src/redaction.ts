import { createHash } from "node:crypto";
import type { SemanticToolDetails } from "./types.ts";

const FORBIDDEN_KEY = /(drug.*name|raw.*drug|concept.*name|rxnorm|umls|omop|subject_?id|hadm_?id|stay_?id|timestamp|provenance|true_?label|expected|rubric|oracle|sealed|label_text|patient)/i;
const FORBIDDEN_STRING = /(sealed_oracles|MRCONSO\.RRF|true label|expected output|evaluation rubric|subject_id|hadm_id|stay_id|rxnorm|umls|omop|provenance_hash)/i;

export function sha256Text(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function hashUnknown(value: unknown): string {
  return sha256Text(typeof value === "string" ? value : JSON.stringify(value));
}

function safeRedactionKey(key: string): string {
  return `field_${sha256Text(key).slice("sha256:".length, "sha256:".length + 12)}`;
}

export function redactForClinicalSafety(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return FORBIDDEN_STRING.test(value) ? hashUnknown(value) : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((item) => redactForClinicalSafety(item));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEY.test(key)) {
        const hashes = typeof out.redactedFieldHashes === "object" && out.redactedFieldHashes !== null && !Array.isArray(out.redactedFieldHashes)
          ? out.redactedFieldHashes as Record<string, unknown>
          : {};
        hashes[safeRedactionKey(key)] = hashUnknown(child);
        out.redactedFieldHashes = hashes;
      } else {
        out[key] = redactForClinicalSafety(child);
      }
    }
    return out;
  }
  return hashUnknown(value);
}

export function assertConsumerSafe(value: unknown): void {
  if (typeof value === "string" && FORBIDDEN_STRING.test(value)) {
    throw new Error("Consumer surface contains forbidden clinical semantic content");
  }
  if (typeof value === "object" && value !== null) {
    const stack: unknown[] = [value];
    while (stack.length) {
      const current = stack.pop();
      if (typeof current === "string" && FORBIDDEN_STRING.test(current)) {
        throw new Error("Consumer details contain forbidden clinical semantic string");
      }
      if (Array.isArray(current)) {
        stack.push(...current);
      } else if (current && typeof current === "object") {
        for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
          if (FORBIDDEN_KEY.test(key)) {
            throw new Error(`Consumer details contain forbidden key: ${key}`);
          }
          stack.push(child);
        }
      }
    }
  }
}

export function makeSafeText(text: string): string {
  const redacted = redactForClinicalSafety(text);
  const safe = typeof redacted === "string" ? redacted : JSON.stringify(redacted);
  assertConsumerSafe(safe);
  return safe;
}

export function finalizeDetails(details: Omit<SemanticToolDetails, "contentHash">, content: string): SemanticToolDetails {
  const redacted = redactForClinicalSafety(details) as Omit<SemanticToolDetails, "contentHash">;
  const finalDetails = { ...redacted, contentHash: sha256Text(content) } as SemanticToolDetails;
  assertConsumerSafe(finalDetails);
  return finalDetails;
}
