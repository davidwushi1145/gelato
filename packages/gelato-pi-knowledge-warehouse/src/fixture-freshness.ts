import type { Freshness } from "@gelato/schemas";

export const FIXTURE_REFERENCE_DATE = new Date("2026-06-20T00:00:00.000Z");
export const FIXTURE_FRESHNESS_SLA = "P30D";

export function formatFreshnessDate(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function makeFixtureFreshness(referenceDate: Date = new Date()): Freshness {
  return {
    freshness_sla: FIXTURE_FRESHNESS_SLA,
    as_of: formatFreshnessDate(referenceDate),
    storage_mode: "stored_snapshot",
  };
}
