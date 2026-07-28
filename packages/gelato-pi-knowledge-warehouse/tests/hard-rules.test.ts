import { describe, expect, it } from "vitest";
import { MIN_K_ANONYMITY, isFreshnessExpired, isModelFacingKnowledgeItem, validateKnowledgeEntry } from "../src/hard-rules.ts";
import { FIXTURE_REFERENCE_DATE, makeFixtureFreshness } from "../src/fixture-freshness.ts";

const baseEntry = {
  entry_id: "entry_1",
  source_type: "guideline",
  trust_tier: "authoritative",
  freshness: makeFixtureFreshness(FIXTURE_REFERENCE_DATE),
  privacy_class: "public",
  evidence_role: "can_drive_recommendation",
  record_kind: "claim",
  representation: "structured",
  region: "US",
  validity: "active",
  provenance: { citation: "fixture:entry_1" },
  payload: {},
} as const;

describe("knowledge warehouse hard rules", () => {
  it("accepts a complete valid entry", () => {
    const result = validateKnowledgeEntry(baseEntry);
    expect(result.valid).toBe(true);
    expect(result.violations.filter((violation) => violation.severity === "error")).toEqual([]);
  });

  it("requires entry_id and payload in the spine", () => {
    const { entry_id: _entryId, payload: _payload, ...missing } = baseEntry;
    const result = validateKnowledgeEntry(missing);
    expect(result.valid).toBe(false);
    expect(result.violations.map((violation) => violation.message)).toEqual(expect.arrayContaining([
      "PiKnowledgeEntry missing required field: entry_id",
      "PiKnowledgeEntry missing required field: payload",
    ]));
  });

  it("enforces literature/cohort/health-system hard rules", () => {
    expect(validateKnowledgeEntry({ ...baseEntry, source_type: "literature", evidence_role: "can_drive_recommendation" }).valid).toBe(false);
    expect(validateKnowledgeEntry({ ...baseEntry, source_type: "cohort_pattern", evidence_role: "reference_only" }).valid).toBe(false);
    expect(validateKnowledgeEntry({ ...baseEntry, source_type: "health_system_resource", freshness: { ...baseEntry.freshness, storage_mode: "stored_snapshot" } }).valid).toBe(false);
  });

  it("checks phi_derived values, not just key presence", () => {
    expect(validateKnowledgeEntry({ ...baseEntry, privacy_class: "phi_derived", payload: { k_anonymity_k: MIN_K_ANONYMITY - 1, min_cohort_size_enforced: true } }).valid).toBe(false);
    expect(validateKnowledgeEntry({ ...baseEntry, privacy_class: "phi_derived", payload: { k_anonymity_k: MIN_K_ANONYMITY, min_cohort_size_enforced: false } }).valid).toBe(false);
    expect(validateKnowledgeEntry({ ...baseEntry, privacy_class: "phi_derived", payload: { k_anonymity_k: MIN_K_ANONYMITY, min_cohort_size_enforced: true } }).valid).toBe(true);
  });

  it("accepts-and-flags blocked entries and excludes them from model-facing output", () => {
    const result = validateKnowledgeEntry({ ...baseEntry, blocked: true });
    expect(result.valid).toBe(true);
    expect(result.blocked).toBe(true);
    expect(result.violations.some((violation) => violation.rule === "R6" && violation.severity === "warning")).toBe(true);
    expect(isModelFacingKnowledgeItem({ ...baseEntry, blocked: true }, FIXTURE_REFERENCE_DATE)).toBe(false);
    expect(isModelFacingKnowledgeItem({ ...baseEntry, validity: "retracted" }, FIXTURE_REFERENCE_DATE)).toBe(false);
  });

  it("excludes explicit stale, expired SLA, and unparsable freshness from model-facing output", () => {
    expect(isFreshnessExpired({ freshness_sla: "P30D", as_of: "2026-06-01", storage_mode: "stored_snapshot" }, new Date("2026-06-20T00:00:00.000Z"))).toBe(false);
    expect(isFreshnessExpired({ freshness_sla: "P7D", as_of: "2026-06-01", storage_mode: "stored_snapshot" }, new Date("2026-06-20T00:00:00.000Z"))).toBe(true);
    expect(isFreshnessExpired({ freshness_sla: "P30D" })).toBe("unknown");
    expect(isFreshnessExpired({ as_of: "2026-06-20" })).toBe("unknown");
    expect(isFreshnessExpired({ freshness_sla: "P30D", as_of: "2026-06-20" })).toBe("unknown");
    expect(isFreshnessExpired({ freshness_sla: "P30D", as_of: "2026-02-31", storage_mode: "stored_snapshot" })).toBe("unknown");
    expect(isModelFacingKnowledgeItem({ ...baseEntry, freshness: { ...baseEntry.freshness, status: "stale" } }, FIXTURE_REFERENCE_DATE)).toBe(false);
    expect(isModelFacingKnowledgeItem({ ...baseEntry, freshness: { freshness_sla: "P7D", as_of: "2000-01-01", storage_mode: "stored_snapshot" } }, FIXTURE_REFERENCE_DATE)).toBe(false);
    expect(isModelFacingKnowledgeItem({ ...baseEntry, freshness: { freshness_sla: "not-a-duration", as_of: baseEntry.freshness.as_of, storage_mode: "stored_snapshot" } }, FIXTURE_REFERENCE_DATE)).toBe(false);
    expect(isModelFacingKnowledgeItem({ ...baseEntry, freshness: { freshness_sla: "P30D", as_of: baseEntry.freshness.as_of } }, FIXTURE_REFERENCE_DATE)).toBe(false);
    expect(isModelFacingKnowledgeItem({ ...baseEntry, freshness: { storage_mode: "stored_snapshot" } }, FIXTURE_REFERENCE_DATE)).toBe(false);
  });

  it("uses an injected fixture reference clock without disabling stale filtering", () => {
    expect(isModelFacingKnowledgeItem(baseEntry, FIXTURE_REFERENCE_DATE)).toBe(true);
    expect(isModelFacingKnowledgeItem(baseEntry, new Date("2026-08-01T00:00:00.000Z"))).toBe(false);
    expect(isModelFacingKnowledgeItem({ ...baseEntry, freshness: { freshness_sla: "P7D", as_of: "2000-01-01", storage_mode: "stored_snapshot" } }, FIXTURE_REFERENCE_DATE)).toBe(false);
  });

  it("does not allow safety-critical document_rag to drive recommendations", () => {
    const result = validateKnowledgeEntry({ ...baseEntry, representation: "document_rag", evidence_role: "can_drive_recommendation" });
    expect(result.valid).toBe(false);
    expect(result.violations.map((violation) => violation.rule)).toContain("R7");
  });

  it("does not allow safety-critical metadata-only entries to drive recommendations", () => {
    const result = validateKnowledgeEntry({ ...baseEntry, representation: "metadata", evidence_role: "can_drive_recommendation" });
    expect(result.valid).toBe(false);
    expect(result.violations.map((violation) => violation.rule)).toContain("R7");
  });

  it("excludes a retracted literature entry from model-facing output and bars it from driving recommendations (R4)", () => {
    // In-scope demonstration of the orchestrator-side retraction enforcement mechanism the consumer relies on.
    const retractedLiterature = {
      ...baseEntry,
      source_type: "literature",
      evidence_role: "reference_only",
      validity: "retracted",
    } as const;
    // R4 enforcement: a retracted/withdrawn entry cannot carry can_drive_recommendation.
    const r4 = validateKnowledgeEntry({ ...retractedLiterature, evidence_role: "can_drive_recommendation" });
    expect(r4.valid).toBe(false);
    expect(r4.violations.some((violation) => violation.rule === "R4")).toBe(true);
    const withdrawnR4 = validateKnowledgeEntry({ ...retractedLiterature, validity: "withdrawn", evidence_role: "can_drive_recommendation" });
    expect(withdrawnR4.violations.some((violation) => violation.rule === "R4")).toBe(true);
    // Model-facing filter: retracted and withdrawn literature entries are excluded regardless of freshness.
    expect(isModelFacingKnowledgeItem(retractedLiterature, FIXTURE_REFERENCE_DATE)).toBe(false);
    expect(isModelFacingKnowledgeItem({ ...retractedLiterature, validity: "withdrawn" }, FIXTURE_REFERENCE_DATE)).toBe(false);
    // A still-active literature entry remains model-facing (proves the filter keys on validity, not source_type).
    expect(isModelFacingKnowledgeItem({ ...retractedLiterature, validity: "active" }, FIXTURE_REFERENCE_DATE)).toBe(true);
  });

  it("rejects schema drift in validate_entry payloads", () => {
    const invalidEnum = validateKnowledgeEntry({ ...baseEntry, source_type: "unknown_source" });
    expect(invalidEnum.valid).toBe(false);
    expect(invalidEnum.violations.some((violation) => violation.rule === "SCHEMA" && violation.message.includes("source_type"))).toBe(true);

    const unsupportedField = validateKnowledgeEntry({ ...baseEntry, raw_payload: { should_not: "pass" } });
    expect(unsupportedField.valid).toBe(false);
    expect(unsupportedField.violations.some((violation) => violation.rule === "SCHEMA" && violation.message.includes("unsupported field"))).toBe(true);

    const badPayload = validateKnowledgeEntry({ ...baseEntry, payload: null });
    expect(badPayload.valid).toBe(false);
    expect(badPayload.violations.some((violation) => violation.rule === "SCHEMA" && violation.message.includes("payload must be an object"))).toBe(true);

    const extraFreshness = validateKnowledgeEntry({ ...baseEntry, freshness: { ...baseEntry.freshness, status: "fresh" } });
    expect(extraFreshness.valid).toBe(false);
    expect(extraFreshness.violations.some((violation) => violation.rule === "SCHEMA" && violation.message.includes("freshness contains unsupported field"))).toBe(true);
  });
});
