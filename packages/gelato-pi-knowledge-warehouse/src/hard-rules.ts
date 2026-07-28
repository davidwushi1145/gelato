import type { PiKnowledgeEntry } from "@gelato/schemas";
import {
  EVIDENCE_ROLES,
  PI_KNOWLEDGE_ENTRY_REQUIRED,
  PRIVACY_CLASSES,
  RECORD_KINDS,
  REGIONS,
  REPRESENTATIONS,
  SOURCE_TYPES,
  STORAGE_MODES,
  TRUST_TIERS,
  VALIDITIES,
  isRfc3339UtcV1,
} from "@gelato/schemas";

export const MIN_K_ANONYMITY = 5;

export interface KnowledgeRuleViolation {
  rule: "R1" | "R2" | "R3" | "R4" | "R5" | "R6" | "R7" | "SPINE" | "SCHEMA";
  message: string;
  severity: "error" | "warning";
}

export interface KnowledgeEntryValidationResult {
  valid: boolean;
  blocked: boolean;
  violations: KnowledgeRuleViolation[];
  warnings: string[];
}

const SAFETY_CRITICAL_SOURCE_TYPES = new Set(["guideline", "drug_label", "regulatory_gate", "structured_rule", "health_system_resource"]);
const SCHEMA_FIELDS = new Set<string>([...PI_KNOWLEDGE_ENTRY_REQUIRED, "blocked", "source_id", "tags"]);
const FRESHNESS_FIELDS = new Set(["freshness_sla", "as_of", "storage_mode"]);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function parseIsoDate(value: unknown): Date | undefined {
  if (typeof value !== "string") return undefined;
  const rfc3339Candidate: unknown = value;
  if (isRfc3339UtcV1(rfc3339Candidate)) {
    const date = new Date(rfc3339Candidate);
    return Number.isNaN(date.getTime()) ? undefined : date;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return undefined;
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return undefined;
  return date;
}

function parseIsoDurationDays(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?$/.exec(value);
  if (!match) return undefined;
  const [, years, months, weeks, days] = match;
  const totalDays = Number(years ?? 0) * 365 + Number(months ?? 0) * 30 + Number(weeks ?? 0) * 7 + Number(days ?? 0);
  return totalDays > 0 ? totalDays : undefined;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function enumViolation<T extends readonly string[]>(field: string, value: unknown, allowed: T): KnowledgeRuleViolation | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? undefined
    : { rule: "SCHEMA", message: `PiKnowledgeEntry field ${field} must be one of: ${allowed.join(", ")}`, severity: "error" };
}

export function isFreshnessExpired(freshnessUnknown: unknown, referenceDate: Date = new Date()): boolean | "unknown" {
  const freshness = asRecord(freshnessUnknown);
  if (freshness.status === "stale" || freshness.is_stale === true) return true;
  if (!("as_of" in freshness) || !("freshness_sla" in freshness) || !("storage_mode" in freshness)) return "unknown";
  if (freshness.storage_mode !== "stored_snapshot" && freshness.storage_mode !== "on_demand_only" && freshness.storage_mode !== "live_query") return "unknown";
  const asOf = parseIsoDate(freshness.as_of);
  const slaDays = parseIsoDurationDays(freshness.freshness_sla);
  if (!asOf || !slaDays) return "unknown";
  const expiresAt = new Date(asOf.getTime() + slaDays * 24 * 60 * 60 * 1000);
  return referenceDate.getTime() > expiresAt.getTime();
}

function hasRequiredSpine(entry: Record<string, unknown>): KnowledgeRuleViolation[] {
  return PI_KNOWLEDGE_ENTRY_REQUIRED
    .filter((field) => !(field in entry))
    .map((field) => ({ rule: "SPINE", message: `PiKnowledgeEntry missing required field: ${field}`, severity: "error" as const }));
}

function schemaViolations(entry: Record<string, unknown>): KnowledgeRuleViolation[] {
  const violations: KnowledgeRuleViolation[] = [];
  for (const key of Object.keys(entry)) {
    if (!SCHEMA_FIELDS.has(key)) violations.push({ rule: "SCHEMA", message: `PiKnowledgeEntry contains unsupported field: ${key}`, severity: "error" });
  }
  for (const field of ["entry_id", "source_id"] as const) {
    if (field in entry && !nonEmptyString(entry[field])) violations.push({ rule: "SCHEMA", message: `PiKnowledgeEntry field ${field} must be a non-empty string`, severity: "error" });
  }
  for (const field of PI_KNOWLEDGE_ENTRY_REQUIRED) {
    if (field in entry && ["entry_id"].includes(field) && !nonEmptyString(entry[field])) {
      violations.push({ rule: "SCHEMA", message: `PiKnowledgeEntry field ${field} must be a non-empty string`, severity: "error" });
    }
  }
  const enumChecks: Array<[string, unknown, readonly string[]]> = [
    ["source_type", entry.source_type, SOURCE_TYPES],
    ["trust_tier", entry.trust_tier, TRUST_TIERS],
    ["privacy_class", entry.privacy_class, PRIVACY_CLASSES],
    ["evidence_role", entry.evidence_role, EVIDENCE_ROLES],
    ["record_kind", entry.record_kind, RECORD_KINDS],
    ["representation", entry.representation, REPRESENTATIONS],
    ["region", entry.region, REGIONS],
    ["validity", entry.validity, VALIDITIES],
  ];
  for (const [field, value, allowed] of enumChecks) {
    if (field in entry) {
      const violation = enumViolation(field, value, allowed);
      if (violation) violations.push(violation);
    }
  }
  if ("freshness" in entry) {
    const freshness = asRecord(entry.freshness);
    for (const key of Object.keys(freshness)) {
      if (!FRESHNESS_FIELDS.has(key)) violations.push({ rule: "SCHEMA", message: `PiKnowledgeEntry freshness contains unsupported field: ${key}`, severity: "error" });
    }
    if (!nonEmptyString(freshness.freshness_sla)) violations.push({ rule: "SCHEMA", message: "PiKnowledgeEntry freshness.freshness_sla must be a non-empty string", severity: "error" });
    if (!nonEmptyString(freshness.as_of)) violations.push({ rule: "SCHEMA", message: "PiKnowledgeEntry freshness.as_of must be a non-empty string", severity: "error" });
    const storageViolation = enumViolation("freshness.storage_mode", freshness.storage_mode, STORAGE_MODES);
    if (storageViolation) violations.push(storageViolation);
  }
  if ("provenance" in entry && (entry.provenance === null || typeof entry.provenance !== "object" || Array.isArray(entry.provenance))) {
    violations.push({ rule: "SCHEMA", message: "PiKnowledgeEntry provenance must be an object", severity: "error" });
  }
  if ("payload" in entry && (entry.payload === null || typeof entry.payload !== "object" || Array.isArray(entry.payload))) {
    violations.push({ rule: "SCHEMA", message: "PiKnowledgeEntry payload must be an object", severity: "error" });
  }
  if ("blocked" in entry && typeof entry.blocked !== "boolean") {
    violations.push({ rule: "SCHEMA", message: "PiKnowledgeEntry blocked must be boolean", severity: "error" });
  }
  if ("tags" in entry && (!Array.isArray(entry.tags) || entry.tags.some((tag) => typeof tag !== "string"))) {
    violations.push({ rule: "SCHEMA", message: "PiKnowledgeEntry tags must be an array of strings", severity: "error" });
  }
  return violations;
}

export function validateKnowledgeEntry(entryUnknown: unknown): KnowledgeEntryValidationResult {
  const entry = asRecord(entryUnknown);
  const typed = entry as Partial<PiKnowledgeEntry>;
  const violations: KnowledgeRuleViolation[] = [...hasRequiredSpine(entry), ...schemaViolations(entry)];
  const warnings: string[] = [];

  if (typed.source_type === "literature" && typed.evidence_role !== "reference_only") {
    violations.push({ rule: "R1", message: "source_type=literature requires evidence_role=reference_only", severity: "error" });
  }
  if (typed.source_type === "cohort_pattern" && typed.evidence_role !== "hypothesis_generating") {
    violations.push({ rule: "R2", message: "source_type=cohort_pattern requires evidence_role=hypothesis_generating", severity: "error" });
  }
  if (typed.source_type === "health_system_resource" && typed.freshness?.storage_mode !== "on_demand_only") {
    violations.push({ rule: "R3", message: "source_type=health_system_resource requires freshness.storage_mode=on_demand_only", severity: "error" });
  }
  if ((typed.validity === "retracted" || typed.validity === "withdrawn") && typed.evidence_role === "can_drive_recommendation") {
    violations.push({ rule: "R4", message: "retracted/withdrawn entries cannot drive recommendations", severity: "error" });
  }
  if (typed.privacy_class === "phi_derived") {
    const payload = asRecord(typed.payload);
    if (!Number.isInteger(payload.k_anonymity_k) || Number(payload.k_anonymity_k) < MIN_K_ANONYMITY) {
      violations.push({ rule: "R5", message: `phi_derived payload requires k_anonymity_k >= ${MIN_K_ANONYMITY}`, severity: "error" });
    }
    if (payload.min_cohort_size_enforced !== true) {
      violations.push({ rule: "R5", message: "phi_derived payload requires min_cohort_size_enforced===true", severity: "error" });
    }
  }
  if (typed.blocked === true || typed.validity === "blocked") {
    violations.push({ rule: "R6", message: "blocked=true is valid for audit but excluded from model-facing outputs", severity: "warning" });
    warnings.push("blocked entry accepted for validation but excluded from model-facing outputs");
  }
  if (typed.source_type && SAFETY_CRITICAL_SOURCE_TYPES.has(typed.source_type) && typed.evidence_role === "can_drive_recommendation" && typed.representation !== "structured" && typed.representation !== "hybrid") {
    violations.push({ rule: "R7", message: "safety-critical source_type with can_drive_recommendation requires representation=structured or hybrid", severity: "error" });
  }

  return {
    valid: !violations.some((violation) => violation.severity === "error"),
    blocked: typed.blocked === true || typed.validity === "blocked",
    violations,
    warnings,
  };
}

export function assertKnowledgeEntryAllowed(entry: unknown): void {
  const result = validateKnowledgeEntry(entry);
  const errors = result.violations.filter((violation) => violation.severity === "error");
  if (errors.length > 0) throw new Error(errors.map((error) => error.message).join("; "));
}

export function isModelFacingKnowledgeItem(item: unknown, referenceDate?: Date): boolean {
  const record = asRecord(item);
  if (record.blocked === true) return false;
  if (record.validity === "blocked" || record.validity === "retracted" || record.validity === "withdrawn" || record.validity === "superseded") return false;
  const freshnessStatus = isFreshnessExpired(record.freshness, referenceDate);
  if (freshnessStatus === true || freshnessStatus === "unknown") return false;
  return true;
}
