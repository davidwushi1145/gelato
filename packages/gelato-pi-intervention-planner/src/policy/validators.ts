import { INTERVENTION_CANDIDATE_PACKAGE_SCHEMA_VERSION } from "../types.ts";
import { computeInterventionContextDigest, computeInterventionContextId } from "../context/context-integrity.ts";
import type {
  CandidateIntervention,
  CandidatePackage,
  CandidateRankBucket,
  CandidateType,
  EvidenceBundleLike,
  EvidenceItemLike,
  EvidenceRefLike,
  EvidenceRole,
  GuidelineMatch,
  GuidelineMatchResult,
  InterventionContextBuildResult,
  InterventionObjective,
  InterventionPlannerToolName,
  InterventionPlannerToolStatus,
  KnowledgeClaimView,
  KnowledgeEvidenceRef,
  LockedSnapshotLike,
  MissingContextItem,
  PlannerPolicySummary,
  SafetyFeedbackItem,
  SafetyFeedbackSeverity,
  StateAtomLike,
  SupportLevel,
  ToolTrace,
  ToolTraceStep,
} from "../types.ts";
import { FORBIDDEN_PUBLIC_SURFACE_TERMS, FORBIDDEN_REFERENCE_ONLY_LANGUAGE } from "./rules.ts";

export interface ValidationSchemaLike {
  required?: readonly string[];
  properties?: Record<string, unknown>;
  additionalProperties?: boolean;
  type?: string;
  items?: unknown;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
}

type UnknownRecord = Record<string, unknown>;

const EVIDENCE_ROLES: readonly EvidenceRole[] = ["guideline", "drug_label", "regulatory_gate", "literature", "trial", "rag_context"];
const SUPPORT_LEVELS: readonly SupportLevel[] = ["guideline_supported", "label_supported", "regulatory_supported", "reference_only", "missing_prerequisite", "abstain"];
const CANDIDATE_TYPES: readonly CandidateType[] = ["clinical_candidate", "reference_only", "missing_information", "abstain"];
const RANK_BUCKETS: readonly CandidateRankBucket[] = ["guideline_or_label_supported", "needs_missing_information", "reference_only_physician_review", "abstain"];
const SAFETY_FEEDBACK_SEVERITIES: readonly SafetyFeedbackSeverity[] = ["info", "warning", "critical_block"];
const TOOL_STATUSES: readonly InterventionPlannerToolStatus[] = ["passed", "blocked", "failed", "unavailable"];
const OBJECTIVE_INTENTS: readonly InterventionObjective["intent"][] = ["systemic_therapy", "diagnostic_workup", "supportive_care", "clinical_trial", "manual_review"];
const SAFETY_ACTIONS: readonly NonNullable<SafetyFeedbackItem["action"]>[] = ["remove", "downgrade", "request_information", "abstain"];

export function asRecord(value: unknown): UnknownRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected object arguments");
  return value as UnknownRecord;
}

function assertNoUnknownKeys(record: UnknownRecord, allowed: readonly string[], label: string): void {
  const allowedSet = new Set(allowed);
  const unknown = Object.keys(record).filter((key) => !allowedSet.has(key));
  if (unknown.length > 0) throw new Error(`${label} rejected unknown key(s): ${unknown.join(", ")}`);
}

function requireField(record: UnknownRecord, key: string, label: string): unknown {
  if (!(key in record) || record[key] === undefined || record[key] === null) throw new Error(`${label} missing required field: ${key}`);
  return record[key];
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} must be a non-empty string`);
  return value;
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`${label} must be a string`);
  return value;
}

function requireBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${label} must be a boolean`);
  return value;
}

function requireTrue(value: unknown, label: string): true {
  if (value !== true) throw new Error(`${label} must be true`);
  return true;
}

function requireNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label} must be a finite number`);
  return value;
}

function optionalNumber(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  return requireNumber(value, label);
}

function requireArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value;
}

function optionalArray(value: unknown, label: string): unknown[] | undefined {
  if (value === undefined || value === null) return undefined;
  return requireArray(value, label);
}

function stringArray(value: unknown, label: string): string[] {
  return requireArray(value, label).map((item, index) => requireString(item, `${label}[${index}]`));
}

function optionalStringArray(value: unknown, label: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  return stringArray(value, label);
}

function enumValue<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value === "string" && (allowed as readonly string[]).includes(value)) return value as T;
  throw new Error(`${label} must be one of: ${allowed.join(", ")}`);
}

function optionalRecord(value: unknown, label: string): UnknownRecord | undefined {
  if (value === undefined || value === null) return undefined;
  return asRecordWithLabel(value, label);
}

function asRecordWithLabel(value: unknown, label: string): UnknownRecord {
  try {
    return asRecord(value);
  } catch (_error) {
    throw new Error(`${label} must be an object`);
  }
}

function assertPrimitiveMap(value: unknown, label: string): Record<string, string | number | boolean | null> | undefined {
  const record = optionalRecord(value, label);
  if (!record) return undefined;
  for (const [key, child] of Object.entries(record)) {
    if (!(child === null || typeof child === "string" || typeof child === "number" || typeof child === "boolean")) {
      throw new Error(`${label}.${key} must be a string, number, boolean, or null`);
    }
  }
  return record as Record<string, string | number | boolean | null>;
}

function assertStringMap(value: unknown, label: string): Record<string, string> | undefined {
  const record = optionalRecord(value, label);
  if (!record) return undefined;
  for (const [key, child] of Object.entries(record)) requireString(child, `${label}.${key}`);
  return record as Record<string, string>;
}

function assertMetadataRecord(value: unknown, label: string): Record<string, unknown> | undefined {
  return optionalRecord(value, label);
}

function cleanOptionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function normalizedObjectiveForComparison(objective: InterventionObjective): Record<string, unknown> {
  const biomarkers = Object.fromEntries(
    Object.entries(objective.biomarkers ?? {})
      .map(([key, value]) => [key.trim().toLowerCase(), value === null ? null : String(value).trim().toLowerCase()] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  return {
    intent: objective.intent,
    region: cleanOptionalString(objective.region)?.toLowerCase(),
    cancer_type: cleanOptionalString(objective.cancer_type)?.toLowerCase(),
    disease_stage: cleanOptionalString(objective.disease_stage)?.toLowerCase(),
    line_of_therapy: cleanOptionalString(objective.line_of_therapy)?.toLowerCase(),
    biomarkers,
    notes: cleanOptionalString(objective.notes),
  };
}

export function canonicalizeObjectiveForContext(objective: InterventionObjective, region?: string): InterventionObjective {
  return { ...objective, region: cleanOptionalString(region) ?? cleanOptionalString(objective.region) ?? "US" };
}

export function objectivesEquivalent(left: InterventionObjective, right: InterventionObjective): boolean {
  return JSON.stringify(normalizedObjectiveForComparison(left)) === JSON.stringify(normalizedObjectiveForComparison(right));
}

function assertClosedShape(value: unknown, schemaUnknown: unknown, label: string): void {
  const schema = schemaUnknown as ValidationSchemaLike & { const?: unknown; enum?: readonly unknown[] };
  if (schema.const !== undefined && value !== schema.const) throw new Error(`${label} must equal ${String(schema.const)}`);
  if (schema.enum && !(schema.enum as readonly unknown[]).includes(value)) throw new Error(`${label} must be one of: ${schema.enum.join(", ")}`);
  if (schema.type === "string" && value !== undefined && value !== null) {
    const stringValue = requireString(value, label);
    if (schema.minLength !== undefined && stringValue.length < schema.minLength) throw new Error(`${label} must have length >= ${schema.minLength}`);
    if (schema.maxLength !== undefined && stringValue.length > schema.maxLength) throw new Error(`${label} must have length <= ${schema.maxLength}`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(stringValue)) throw new Error(`${label} must match pattern ${schema.pattern}`);
    return;
  }
  if (schema.type === "integer" && value !== undefined && value !== null) {
    if (typeof value !== "number" || !Number.isInteger(value)) throw new Error(`${label} must be an integer`);
    if (schema.minimum !== undefined && value < schema.minimum) throw new Error(`${label} must be >= ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) throw new Error(`${label} must be <= ${schema.maximum}`);
    return;
  }
  if (schema.type === "number" && value !== undefined && value !== null) {
    const numberValue = requireNumber(value, label);
    if (schema.minimum !== undefined && numberValue < schema.minimum) throw new Error(`${label} must be >= ${schema.minimum}`);
    if (schema.maximum !== undefined && numberValue > schema.maximum) throw new Error(`${label} must be <= ${schema.maximum}`);
    return;
  }
  if (schema.type === "boolean" && value !== undefined && value !== null) {
    requireBoolean(value, label);
    return;
  }
  if (schema.type === "array" && value !== undefined && value !== null) {
    const arrayValue = requireArray(value, label);
    if (schema.minItems !== undefined && arrayValue.length < schema.minItems) throw new Error(`${label} must contain at least ${schema.minItems} item(s)`);
    if (schema.maxItems !== undefined && arrayValue.length > schema.maxItems) throw new Error(`${label} must contain at most ${schema.maxItems} item(s)`);
    if (schema.items) arrayValue.forEach((item, index) => assertClosedShape(item, schema.items, `${label}[${index}]`));
    return;
  }
  if ((schema.type === "object" || schema.properties || schema.additionalProperties === false) && value !== undefined && value !== null) {
    const record = asRecordWithLabel(value, label);
    if (schema.additionalProperties === false && schema.properties) {
      const allowed = new Set(Object.keys(schema.properties));
      const unknown = Object.keys(record).filter((key) => !allowed.has(key));
      if (unknown.length > 0) throw new Error(`${label} rejected unknown key(s): ${unknown.join(", ")}`);
    }
    for (const required of schema.required ?? []) {
      if (!(required in record) || record[required] === undefined || record[required] === null) throw new Error(`${label} missing required field: ${required}`);
    }
    for (const [key, childSchema] of Object.entries(schema.properties ?? {})) {
      if (key in record && record[key] !== undefined && record[key] !== null) assertClosedShape(record[key], childSchema, `${label}.${key}`);
    }
    return;
  }
}

export function assertClosedArgs(argsUnknown: unknown, schema: ValidationSchemaLike, toolName: InterventionPlannerToolName): UnknownRecord {
  const args = asRecord(argsUnknown ?? {});
  try {
    assertClosedShape(args, schema, toolName);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("rejected unknown key(s)")) throw new Error(message.replace(`${toolName} rejected unknown key(s)`, `${toolName} rejected unknown top-level key(s)`));
    throw error;
  }
  return args;
}

export function isLockedSnapshotLike(value: unknown): value is LockedSnapshotLike {
  const snapshot = value as Partial<LockedSnapshotLike> | undefined;
  return snapshot?.locked === true
    && typeof snapshot.patient_id === "string"
    && typeof snapshot.snapshot_id === "string"
    && typeof snapshot.snapshot_digest === "string"
    && typeof snapshot.state_version === "string"
    && typeof snapshot.validation_id === "string";
}

function assertEvidenceRefLike(value: unknown, label: string): EvidenceRefLike {
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, ["evidence_id", "citation", "source_type", "source_authority", "policy_status", "observed_at", "summary"], label);
  requireString(requireField(record, "evidence_id", label), `${label}.evidence_id`);
  requireString(requireField(record, "citation", label), `${label}.citation`);
  optionalString(record.source_type, `${label}.source_type`);
  optionalString(record.source_authority, `${label}.source_authority`);
  optionalString(record.policy_status, `${label}.policy_status`);
  optionalString(record.observed_at, `${label}.observed_at`);
  optionalString(record.summary, `${label}.summary`);
  return record as unknown as EvidenceRefLike;
}

function assertStateAtomLike(value: unknown, label: string): StateAtomLike {
  const record = asRecordWithLabel(value, label);
  requireString(requireField(record, "atom_id", label), `${label}.atom_id`);
  optionalString(record.patient_id, `${label}.patient_id`);
  optionalString(record.domain, `${label}.domain`);
  optionalString(record.category, `${label}.category`);
  optionalString(record.assertion, `${label}.assertion`);
  assertMetadataRecord(record.normalized, `${label}.normalized`);
  optionalArray(record.evidence_refs, `${label}.evidence_refs`)?.forEach((item, index) => assertEvidenceRefLike(item, `${label}.evidence_refs[${index}]`));
  optionalArray(record.basis_evidence_refs, `${label}.basis_evidence_refs`)?.forEach((item, index) => assertEvidenceRefLike(item, `${label}.basis_evidence_refs[${index}]`));
  optionalString(record.model_visibility, `${label}.model_visibility`);
  return record as unknown as StateAtomLike;
}

function assertSnapshotArrays(snapshot: UnknownRecord): void {
  for (const key of ["current_clinical_state", "observed_facts", "inferred_state", "uncertainty", "treatment_history", "risks_and_red_flags"] as const) {
    optionalArray(snapshot[key], `snapshot.${key}`)?.forEach((item, index) => assertStateAtomLike(item, `snapshot.${key}[${index}]`));
  }
  const evidenceMap = optionalRecord(snapshot.evidence_map, "snapshot.evidence_map");
  if (evidenceMap) {
    for (const [key, refs] of Object.entries(evidenceMap)) {
      requireArray(refs, `snapshot.evidence_map.${key}`).forEach((item, index) => assertEvidenceRefLike(item, `snapshot.evidence_map.${key}[${index}]`));
    }
  }
  optionalStringArray(snapshot.review_flags, "snapshot.review_flags");
  optionalString(snapshot.landmark_time, "snapshot.landmark_time");
}

export function requireLockedSnapshot(value: unknown): LockedSnapshotLike {
  if (!isLockedSnapshotLike(value)) throw new Error("snapshot_not_locked");
  assertSnapshotArrays(asRecordWithLabel(value, "snapshot"));
  return value;
}

export function assertInterventionObjective(value: unknown, label = "objective"): InterventionObjective {
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, ["objective_id", "intent", "region", "cancer_type", "disease_stage", "line_of_therapy", "biomarkers", "notes"], label);
  optionalString(record.objective_id, `${label}.objective_id`);
  enumValue(requireField(record, "intent", label), OBJECTIVE_INTENTS, `${label}.intent`);
  optionalString(record.region, `${label}.region`);
  optionalString(record.cancer_type, `${label}.cancer_type`);
  optionalString(record.disease_stage, `${label}.disease_stage`);
  optionalString(record.line_of_therapy, `${label}.line_of_therapy`);
  assertPrimitiveMap(record.biomarkers, `${label}.biomarkers`);
  optionalString(record.notes, `${label}.notes`);
  return record as unknown as InterventionObjective;
}

function assertEvidenceItemLike(value: unknown, label: string): EvidenceItemLike {
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, ["evidence_id", "citation", "text", "source_type", "policy_status", "metadata"], label);
  optionalString(record.evidence_id, `${label}.evidence_id`);
  requireString(requireField(record, "citation", label), `${label}.citation`);
  optionalString(record.text, `${label}.text`);
  optionalString(record.source_type, `${label}.source_type`);
  optionalString(record.policy_status, `${label}.policy_status`);
  assertMetadataRecord(record.metadata, `${label}.metadata`);
  return record as unknown as EvidenceItemLike;
}

export function assertEvidenceBundleLike(value: unknown, label = "evidence_bundle"): EvidenceBundleLike | undefined {
  if (value === undefined || value === null) return undefined;
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, ["bundle_id", "patient_id", "items", "warnings"], label);
  optionalString(record.bundle_id, `${label}.bundle_id`);
  optionalString(record.patient_id, `${label}.patient_id`);
  optionalArray(record.items, `${label}.items`)?.forEach((item, index) => assertEvidenceItemLike(item, `${label}.items[${index}]`));
  optionalStringArray(record.warnings, `${label}.warnings`);
  return record as unknown as EvidenceBundleLike;
}

function assertKnowledgeEvidenceRef(value: unknown, label: string): KnowledgeEvidenceRef {
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, ["knowledge_ref_id", "citation", "source", "version", "evidence_role", "validity"], label);
  requireString(requireField(record, "knowledge_ref_id", label), `${label}.knowledge_ref_id`);
  requireString(requireField(record, "citation", label), `${label}.citation`);
  requireString(requireField(record, "source", label), `${label}.source`);
  optionalString(record.version, `${label}.version`);
  enumValue(requireField(record, "evidence_role", label), EVIDENCE_ROLES, `${label}.evidence_role`);
  if (record.validity !== undefined) enumValue(record.validity, ["current", "stale", "withdrawn", "retracted"] as const, `${label}.validity`);
  return record as unknown as KnowledgeEvidenceRef;
}

function assertKnowledgeClaimView(value: unknown, label: string): KnowledgeClaimView {
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, [
    "claim_id",
    "title",
    "summary",
    "intervention",
    "source",
    "version",
    "jurisdiction",
    "evidence_role",
    "support_level",
    "regions",
    "cancer_types",
    "disease_stages",
    "lines_of_therapy",
    "biomarkers_required",
    "prerequisites",
    "contraindications",
    "evidence_refs",
    "validity",
  ], label);
  requireString(requireField(record, "claim_id", label), `${label}.claim_id`);
  requireString(requireField(record, "title", label), `${label}.title`);
  requireString(requireField(record, "summary", label), `${label}.summary`);
  optionalString(record.intervention, `${label}.intervention`);
  requireString(requireField(record, "source", label), `${label}.source`);
  optionalString(record.version, `${label}.version`);
  optionalString(record.jurisdiction, `${label}.jurisdiction`);
  enumValue(requireField(record, "evidence_role", label), EVIDENCE_ROLES, `${label}.evidence_role`);
  enumValue(requireField(record, "support_level", label), SUPPORT_LEVELS, `${label}.support_level`);
  stringArray(requireField(record, "regions", label), `${label}.regions`);
  stringArray(requireField(record, "cancer_types", label), `${label}.cancer_types`);
  stringArray(requireField(record, "disease_stages", label), `${label}.disease_stages`);
  stringArray(requireField(record, "lines_of_therapy", label), `${label}.lines_of_therapy`);
  assertStringMap(record.biomarkers_required, `${label}.biomarkers_required`);
  optionalStringArray(record.prerequisites, `${label}.prerequisites`);
  optionalStringArray(record.contraindications, `${label}.contraindications`);
  requireArray(requireField(record, "evidence_refs", label), `${label}.evidence_refs`).forEach((item, index) => assertKnowledgeEvidenceRef(item, `${label}.evidence_refs[${index}]`));
  enumValue(requireField(record, "validity", label), ["current", "stale", "withdrawn", "retracted"] as const, `${label}.validity`);
  return record as unknown as KnowledgeClaimView;
}

function assertMissingContextItem(value: unknown, label: string): MissingContextItem {
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, ["code", "message", "needed_to_resolve"], label);
  requireString(requireField(record, "code", label), `${label}.code`);
  requireString(requireField(record, "message", label), `${label}.message`);
  optionalStringArray(record.needed_to_resolve, `${label}.needed_to_resolve`);
  return record as unknown as MissingContextItem;
}

function assertEvidenceRoleSummary(value: unknown, label: string): Record<EvidenceRole, number> {
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, EVIDENCE_ROLES, label);
  for (const role of EVIDENCE_ROLES) requireNumber(requireField(record, role, label), `${label}.${role}`);
  return record as Record<EvidenceRole, number>;
}

function assertTraceStep(value: unknown, label: string): ToolTraceStep {
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, ["step_id", "name", "status", "input_count", "output_count", "warnings", "errors"], label);
  requireString(requireField(record, "step_id", label), `${label}.step_id`);
  requireString(requireField(record, "name", label), `${label}.name`);
  enumValue(requireField(record, "status", label), TOOL_STATUSES, `${label}.status`);
  requireNumber(requireField(record, "input_count", label), `${label}.input_count`);
  requireNumber(requireField(record, "output_count", label), `${label}.output_count`);
  stringArray(requireField(record, "warnings", label), `${label}.warnings`);
  stringArray(requireField(record, "errors", label), `${label}.errors`);
  return record as unknown as ToolTraceStep;
}

function assertToolTrace(value: unknown, label: string): ToolTrace {
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, ["trace_id", "trace_schema_version", "steps"], label);
  requireString(requireField(record, "trace_id", label), `${label}.trace_id`);
  requireString(requireField(record, "trace_schema_version", label), `${label}.trace_schema_version`);
  requireArray(requireField(record, "steps", label), `${label}.steps`).forEach((item, index) => assertTraceStep(item, `${label}.steps[${index}]`));
  return record as unknown as ToolTrace;
}

export function assertInterventionContextBuildResult(value: unknown, label = "context"): InterventionContextBuildResult {
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, [
    "context_id",
    "context_digest",
    "patient_id",
    "snapshot_id",
    "state_version",
    "mode",
    "query",
    "claims",
    "label_claims",
    "regulatory_gates",
    "literature",
    "missing_context",
    "warnings",
    "evidence_role_summary",
    "trace",
  ], label);
  requireString(requireField(record, "context_id", label), `${label}.context_id`);
  requireString(requireField(record, "context_digest", label), `${label}.context_digest`);
  requireString(requireField(record, "patient_id", label), `${label}.patient_id`);
  requireString(requireField(record, "snapshot_id", label), `${label}.snapshot_id`);
  requireString(requireField(record, "state_version", label), `${label}.state_version`);
  requireString(requireField(record, "mode", label), `${label}.mode`);
  assertInterventionObjective(requireField(record, "query", label), `${label}.query`);
  requireArray(requireField(record, "claims", label), `${label}.claims`).forEach((item, index) => assertKnowledgeClaimView(item, `${label}.claims[${index}]`));
  requireArray(requireField(record, "label_claims", label), `${label}.label_claims`).forEach((item, index) => assertKnowledgeClaimView(item, `${label}.label_claims[${index}]`));
  requireArray(requireField(record, "regulatory_gates", label), `${label}.regulatory_gates`).forEach((item, index) => assertKnowledgeClaimView(item, `${label}.regulatory_gates[${index}]`));
  requireArray(requireField(record, "literature", label), `${label}.literature`).forEach((item, index) => assertKnowledgeClaimView(item, `${label}.literature[${index}]`));
  requireArray(requireField(record, "missing_context", label), `${label}.missing_context`).forEach((item, index) => assertMissingContextItem(item, `${label}.missing_context[${index}]`));
  stringArray(requireField(record, "warnings", label), `${label}.warnings`);
  assertEvidenceRoleSummary(requireField(record, "evidence_role_summary", label), `${label}.evidence_role_summary`);
  assertToolTrace(requireField(record, "trace", label), `${label}.trace`);
  const context = record as unknown as InterventionContextBuildResult;
  const expectedDigest = computeInterventionContextDigest(context);
  const expectedId = computeInterventionContextId(context);
  if (context.context_digest !== expectedDigest || context.context_id !== expectedId) {
    throw new Error("context_integrity_mismatch: context_id/context_digest do not match context payload; patient_id/snapshot_id/state_version/query/claims may have changed");
  }
  return context;
}

function assertGuidelineMatch(value: unknown, label: string): GuidelineMatch {
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, ["match_id", "claim_id", "intervention", "evidence_role", "support_level", "source", "version", "knowledge_evidence_refs", "satisfied_prerequisites", "missing_prerequisites", "conflicts", "rationale"], label);
  requireString(requireField(record, "match_id", label), `${label}.match_id`);
  requireString(requireField(record, "claim_id", label), `${label}.claim_id`);
  optionalString(record.intervention, `${label}.intervention`);
  enumValue(requireField(record, "evidence_role", label), EVIDENCE_ROLES, `${label}.evidence_role`);
  enumValue(requireField(record, "support_level", label), SUPPORT_LEVELS, `${label}.support_level`);
  requireString(requireField(record, "source", label), `${label}.source`);
  optionalString(record.version, `${label}.version`);
  stringArray(requireField(record, "knowledge_evidence_refs", label), `${label}.knowledge_evidence_refs`);
  stringArray(requireField(record, "satisfied_prerequisites", label), `${label}.satisfied_prerequisites`);
  stringArray(requireField(record, "missing_prerequisites", label), `${label}.missing_prerequisites`);
  stringArray(requireField(record, "conflicts", label), `${label}.conflicts`);
  requireString(requireField(record, "rationale", label), `${label}.rationale`);
  return record as unknown as GuidelineMatch;
}

export function assertGuidelineMatchResult(value: unknown, label = "guideline_match"): GuidelineMatchResult {
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, ["match_result_id", "context_id", "patient_id", "snapshot_id", "matches", "conflicts", "missing_prerequisites", "warnings", "trace"], label);
  requireString(requireField(record, "match_result_id", label), `${label}.match_result_id`);
  requireString(requireField(record, "context_id", label), `${label}.context_id`);
  requireString(requireField(record, "patient_id", label), `${label}.patient_id`);
  requireString(requireField(record, "snapshot_id", label), `${label}.snapshot_id`);
  requireArray(requireField(record, "matches", label), `${label}.matches`).forEach((item, index) => assertGuidelineMatch(item, `${label}.matches[${index}]`));
  stringArray(requireField(record, "conflicts", label), `${label}.conflicts`);
  requireArray(requireField(record, "missing_prerequisites", label), `${label}.missing_prerequisites`).forEach((item, index) => assertMissingContextItem(item, `${label}.missing_prerequisites[${index}]`));
  stringArray(requireField(record, "warnings", label), `${label}.warnings`);
  assertToolTrace(requireField(record, "trace", label), `${label}.trace`);
  return record as unknown as GuidelineMatchResult;
}

function assertCandidateIntervention(value: unknown, label: string): CandidateIntervention {
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, [
    "candidate_id",
    "candidate_type",
    "intervention",
    "rationale",
    "support_level",
    "evidence_role",
    "patient_evidence_refs",
    "knowledge_evidence_refs",
    "matched_claim_ids",
    "missing_information",
    "warnings",
    "requires_safety_review",
    "human_review_required",
    "reference_only",
    "non_recommendation_notice",
    "safety_questions",
    "rank_bucket",
    "rank_score",
  ], label);
  requireString(requireField(record, "candidate_id", label), `${label}.candidate_id`);
  enumValue(requireField(record, "candidate_type", label), CANDIDATE_TYPES, `${label}.candidate_type`);
  optionalString(record.intervention, `${label}.intervention`);
  requireString(requireField(record, "rationale", label), `${label}.rationale`);
  enumValue(requireField(record, "support_level", label), SUPPORT_LEVELS, `${label}.support_level`);
  if (record.evidence_role !== undefined) enumValue(record.evidence_role, EVIDENCE_ROLES, `${label}.evidence_role`);
  stringArray(requireField(record, "patient_evidence_refs", label), `${label}.patient_evidence_refs`);
  stringArray(requireField(record, "knowledge_evidence_refs", label), `${label}.knowledge_evidence_refs`);
  stringArray(requireField(record, "matched_claim_ids", label), `${label}.matched_claim_ids`);
  stringArray(requireField(record, "missing_information", label), `${label}.missing_information`);
  stringArray(requireField(record, "warnings", label), `${label}.warnings`);
  requireTrue(requireField(record, "requires_safety_review", label), `${label}.requires_safety_review`);
  requireTrue(requireField(record, "human_review_required", label), `${label}.human_review_required`);
  requireBoolean(requireField(record, "reference_only", label), `${label}.reference_only`);
  optionalString(record.non_recommendation_notice, `${label}.non_recommendation_notice`);
  optionalStringArray(record.safety_questions, `${label}.safety_questions`);
  if (record.rank_bucket !== undefined) enumValue(record.rank_bucket, RANK_BUCKETS, `${label}.rank_bucket`);
  optionalNumber(record.rank_score, `${label}.rank_score`);
  return record as unknown as CandidateIntervention;
}

function assertPlannerPolicySummary(value: unknown, label: string): PlannerPolicySummary {
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, ["candidate_only", "final_recommendation_package_allowed", "safety_self_call_allowed", "live_knowledge_dependency", "downstream_safety_review_required"], label);
  if (record.candidate_only !== true) throw new Error(`${label}.candidate_only must be true`);
  if (record.final_recommendation_package_allowed !== false) throw new Error(`${label}.final_recommendation_package_allowed must be false`);
  if (record.safety_self_call_allowed !== false) throw new Error(`${label}.safety_self_call_allowed must be false`);
  if (record.live_knowledge_dependency !== false) throw new Error(`${label}.live_knowledge_dependency must be false`);
  if (record.downstream_safety_review_required !== true) throw new Error(`${label}.downstream_safety_review_required must be true`);
  return record as unknown as PlannerPolicySummary;
}

function assertCoverage(value: unknown, label: string): CandidatePackage["coverage"] {
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, ["clinical_candidate_count", "missing_information_count", "reference_only_count", "abstain_count"], label);
  requireNumber(requireField(record, "clinical_candidate_count", label), `${label}.clinical_candidate_count`);
  requireNumber(requireField(record, "missing_information_count", label), `${label}.missing_information_count`);
  requireNumber(requireField(record, "reference_only_count", label), `${label}.reference_only_count`);
  requireNumber(requireField(record, "abstain_count", label), `${label}.abstain_count`);
  return record as CandidatePackage["coverage"];
}

export function assertCandidatePackage(value: unknown, label = "candidate_package"): CandidatePackage {
  const record = asRecordWithLabel(value, label);
  assertNoUnknownKeys(record, ["schema_version", "package_id", "patient_id", "snapshot_id", "state_version", "context_id", "match_result_id", "objective", "candidates", "coverage", "policy_summary", "trace", "warnings"], label);
  const schemaVersion = requireString(requireField(record, "schema_version", label), `${label}.schema_version`);
  if (schemaVersion !== INTERVENTION_CANDIDATE_PACKAGE_SCHEMA_VERSION) throw new Error(`${label}.schema_version must equal ${INTERVENTION_CANDIDATE_PACKAGE_SCHEMA_VERSION}`);
  requireString(requireField(record, "package_id", label), `${label}.package_id`);
  requireString(requireField(record, "patient_id", label), `${label}.patient_id`);
  requireString(requireField(record, "snapshot_id", label), `${label}.snapshot_id`);
  requireString(requireField(record, "state_version", label), `${label}.state_version`);
  optionalString(record.context_id, `${label}.context_id`);
  optionalString(record.match_result_id, `${label}.match_result_id`);
  assertInterventionObjective(requireField(record, "objective", label), `${label}.objective`);
  requireArray(requireField(record, "candidates", label), `${label}.candidates`).forEach((item, index) => assertCandidateIntervention(item, `${label}.candidates[${index}]`));
  assertCoverage(requireField(record, "coverage", label), `${label}.coverage`);
  assertPlannerPolicySummary(requireField(record, "policy_summary", label), `${label}.policy_summary`);
  assertToolTrace(requireField(record, "trace", label), `${label}.trace`);
  stringArray(requireField(record, "warnings", label), `${label}.warnings`);
  const pkg = record as unknown as CandidatePackage;
  const violations = validateCandidatePackage(pkg);
  if (violations.length > 0) throw new Error(`candidate_package_validation_failed: ${violations.join("; ")}`);
  return pkg;
}

export function assertSafetyFeedbackItems(value: unknown, label = "safety_feedback"): SafetyFeedbackItem[] {
  return requireArray(value, label).map((item, index) => {
    const itemLabel = `${label}[${index}]`;
    const record = asRecordWithLabel(item, itemLabel);
    assertNoUnknownKeys(record, ["feedback_id", "candidate_id", "severity", "message", "action", "refs"], itemLabel);
    requireString(requireField(record, "feedback_id", itemLabel), `${itemLabel}.feedback_id`);
    optionalString(record.candidate_id, `${itemLabel}.candidate_id`);
    enumValue(requireField(record, "severity", itemLabel), SAFETY_FEEDBACK_SEVERITIES, `${itemLabel}.severity`);
    requireString(requireField(record, "message", itemLabel), `${itemLabel}.message`);
    if (record.action !== undefined) enumValue(record.action, SAFETY_ACTIONS, `${itemLabel}.action`);
    optionalStringArray(record.refs, `${itemLabel}.refs`);
    return record as unknown as SafetyFeedbackItem;
  });
}

export function evidenceRoleCanDriveGuidelineSupported(role: EvidenceRole, support: SupportLevel): boolean {
  return (role === "guideline" && support === "guideline_supported")
    || (role === "drug_label" && support === "label_supported")
    || (role === "regulatory_gate" && support === "regulatory_supported");
}

export function claimCanDriveCandidate(claim: KnowledgeClaimView): boolean {
  return claim.validity === "current" && typeof claim.intervention === "string" && claim.intervention.trim().length > 0 && evidenceRoleCanDriveGuidelineSupported(claim.evidence_role, claim.support_level);
}

function patientStateAtoms(snapshot: LockedSnapshotLike): StateAtomLike[] {
  const arrays = [
    snapshot.current_clinical_state,
    snapshot.observed_facts,
    snapshot.inferred_state,
    snapshot.uncertainty,
    snapshot.treatment_history,
    snapshot.risks_and_red_flags,
  ].filter(Array.isArray) as StateAtomLike[][];
  return arrays.flat();
}

export function collectPatientEvidenceRefs(snapshot: LockedSnapshotLike): EvidenceRefLike[] {
  const refs = patientStateAtoms(snapshot).flatMap((item) => atomCanSupportClinicalEvidence(item) ? [...(item.evidence_refs ?? []), ...(item.basis_evidence_refs ?? [])] : []);
  const byId = new Map<string, EvidenceRefLike>();
  for (const ref of refs) {
    if (typeof ref?.evidence_id === "string" && typeof ref.citation === "string" && evidenceRefCanSupportClinicalEvidence(ref)) byId.set(ref.evidence_id, ref);
  }
  return [...byId.values()];
}

function normText(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function unsafeStatus(value: unknown): boolean {
  if (typeof value !== "string") return false;
  return ["audit_only", "blocked", "contradicted", "historical", "inactive", "non_current", "non-current", "report_only", "resolved", "retracted", "stale", "superseded", "unknown", "withdrawn"].includes(normText(value));
}

function nestedStatus(value: unknown, key: string): unknown {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined;
}

function atomCanSupportClinicalEvidence(atom: StateAtomLike): boolean {
  const record = atom as unknown as Record<string, unknown>;
  return ![
    record.model_visibility,
    record.policy_status,
    record.status,
    record.validity,
    nestedStatus(record.temporal, "status"),
  ].some(unsafeStatus);
}

function evidenceRefCanSupportClinicalEvidence(ref: EvidenceRefLike): boolean {
  return !unsafeStatus(ref.policy_status);
}

function primitiveEquals(value: unknown, expected: string): boolean {
  return value !== undefined && value !== null && normText(value) === normText(expected);
}

function hasTerm(text: string, term: string): boolean {
  const normalizedText = text.replace(/[-_/]+/g, " ");
  const normalizedTerm = term.replace(/[-_/]+/g, " ");
  const escaped = normalizedTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i").test(normalizedText);
}

function contradictsExpectedValue(text: string, expected: string): boolean {
  const normalizedExpected = normText(expected);
  const contradictions: Record<string, readonly string[]> = {
    positive: ["negative", "not positive", "wild type", "wild-type", "wildtype", "wt", "absent", "not detected", "mutation not detected", "no mutation"],
    negative: ["positive", "detected", "present", "amplified", "high"],
    high: ["low", "negative"],
    low: ["high"],
  };
  return (contradictions[normalizedExpected] ?? []).some((term) => hasTerm(text, term));
}

function normalizedSupportsBiomarker(atom: StateAtomLike, key: string, expected: string): boolean | undefined {
  const normalized = atom.normalized;
  if (!normalized) return undefined;
  const keyLower = normText(key);
  const direct = Object.entries(normalized).find(([candidate]) => normText(candidate) === keyLower);
  if (direct) return primitiveEquals(direct[1], expected);

  const keyFields = ["gene", "biomarker", "marker", "alteration", "code", "display", "name"];
  const valueFields = ["value", "result", "status", "interpretation", "call"];
  const mentionsKey = keyFields.some((field) => hasTerm(normText(normalized[field]), keyLower));
  if (!mentionsKey) return undefined;

  const valueSignals = valueFields
    .filter((field) => normalized[field] !== undefined && normalized[field] !== null)
    .map((field) => normText(normalized[field]));
  if (valueSignals.length === 0) return undefined;
  return valueSignals.some((value) => hasTerm(value, normText(expected))) && !valueSignals.some((value) => contradictsExpectedValue(value, expected));
}

function normalizedContradictsBiomarker(atom: StateAtomLike, key: string, expected: string): boolean {
  const normalized = atom.normalized;
  if (!normalized) return false;
  const keyLower = normText(key);
  const direct = Object.entries(normalized).find(([candidate]) => normText(candidate) === keyLower);
  if (direct) return contradictsExpectedValue(normText(direct[1]), expected);

  const keyFields = ["gene", "biomarker", "marker", "alteration", "code", "display", "name"];
  const valueFields = ["value", "result", "status", "interpretation", "call"];
  const mentionsKey = keyFields.some((field) => hasTerm(normText(normalized[field]), keyLower));
  if (!mentionsKey) return false;
  return valueFields
    .filter((field) => normalized[field] !== undefined && normalized[field] !== null)
    .some((field) => contradictsExpectedValue(normText(normalized[field]), expected));
}

function assertionSupportsBiomarker(atom: StateAtomLike, key: string, expected: string): boolean {
  const searchable = `${atom.assertion ?? ""} ${atom.domain ?? ""} ${atom.category ?? ""}`.toLowerCase();
  const clauses = searchable.split(/[;,.|/\n]+/).map((clause) => clause.trim()).filter(Boolean);
  return clauses
    .filter((clause) => hasTerm(clause, normText(key)))
    .some((clause) => hasTerm(clause, normText(expected)) && !contradictsExpectedValue(clause, expected));
}

function assertionContradictsBiomarker(atom: StateAtomLike, key: string, expected: string): boolean {
  const searchable = `${atom.assertion ?? ""} ${atom.domain ?? ""} ${atom.category ?? ""}`.toLowerCase();
  const clauses = searchable.split(/[;,.|/\n]+/).map((clause) => clause.trim()).filter(Boolean);
  return clauses
    .filter((clause) => hasTerm(clause, normText(key)))
    .some((clause) => contradictsExpectedValue(clause, expected));
}

function atomContradictsBiomarker(atom: StateAtomLike, key: string, expected: string): boolean {
  return normalizedContradictsBiomarker(atom, key, expected) || assertionContradictsBiomarker(atom, key, expected);
}

function atomSupportsBiomarker(atom: StateAtomLike, key: string, expected: string): boolean {
  if (atomContradictsBiomarker(atom, key, expected)) return false;
  const normalizedSupport = normalizedSupportsBiomarker(atom, key, expected);
  if (normalizedSupport !== undefined) return normalizedSupport;
  return assertionSupportsBiomarker(atom, key, expected);
}

export function collectPatientEvidenceRefsForClaim(snapshot: LockedSnapshotLike, claim: KnowledgeClaimView): EvidenceRefLike[] {
  const requiredPairs = Object.entries(claim.biomarkers_required ?? {}).map(([key, value]) => [key.toLowerCase(), String(value).toLowerCase()] as const);
  if (requiredPairs.length === 0) return collectPatientEvidenceRefs(snapshot);
  const byId = new Map<string, EvidenceRefLike>();
  const atoms = patientStateAtoms(snapshot);
  for (const [key, value] of requiredPairs) {
    const eligibleAtoms = atoms.filter(atomCanSupportClinicalEvidence);
    if (eligibleAtoms.some((atom) => atomContradictsBiomarker(atom, key, value))) return [];
    const pairRefs = new Map<string, EvidenceRefLike>();
    for (const atom of eligibleAtoms) {
      if (!atomSupportsBiomarker(atom, key, value)) continue;
      for (const ref of [...(atom.evidence_refs ?? []), ...(atom.basis_evidence_refs ?? [])]) {
        if (typeof ref?.evidence_id === "string" && typeof ref.citation === "string" && evidenceRefCanSupportClinicalEvidence(ref)) pairRefs.set(ref.evidence_id, ref);
      }
    }
    if (pairRefs.size === 0) return [];
    for (const [id, ref] of pairRefs) byId.set(id, ref);
  }
  return [...byId.values()];
}

export function assertCandidateOnlySurface(value: unknown): void {
  const stack: unknown[] = [value];
  const visited = new WeakSet<object>();
  while (stack.length) {
    const current = stack.pop();
    if (typeof current === "string") {
      for (const term of FORBIDDEN_PUBLIC_SURFACE_TERMS) {
        if (current.includes(term)) throw new Error(`candidate-only surface contains forbidden term: ${term}`);
      }
    }
    if (current && typeof current === "object") {
      if (visited.has(current)) continue;
      visited.add(current);
    }
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
    } else if (current && typeof current === "object") {
      for (const [key, child] of Object.entries(current as UnknownRecord)) {
        for (const term of FORBIDDEN_PUBLIC_SURFACE_TERMS) {
          if (key.includes(term) || key === "recommendation" || key === "recommendation_package" || key === "final_recommendation") throw new Error(`candidate-only surface contains forbidden key: ${key}`);
        }
        stack.push(child);
      }
    }
  }
}

export function assertReferenceOnlyLanguage(candidate: CandidateIntervention): void {
  if (!candidate.reference_only && candidate.candidate_type !== "reference_only") return;
  const checked = [candidate.intervention, candidate.rationale, candidate.non_recommendation_notice, ...candidate.warnings].filter(Boolean).join("\n");
  for (const pattern of FORBIDDEN_REFERENCE_ONLY_LANGUAGE) {
    if (pattern.test(checked)) throw new Error(`reference-only candidate contains final recommendation wording: ${candidate.candidate_id}`);
  }
}

export function validateCandidateEvidenceCoverage(candidate: CandidateIntervention): string[] {
  const violations: string[] = [];
  if (candidate.candidate_type === "reference_only" && candidate.reference_only !== true) {
    violations.push(`${candidate.candidate_id}: candidate_type reference_only requires reference_only=true`);
  }
  if (candidate.candidate_type !== "reference_only" && candidate.reference_only === true) {
    violations.push(`${candidate.candidate_id}: reference_only=true requires candidate_type reference_only`);
  }
  if (candidate.candidate_type === "clinical_candidate") {
    if (typeof candidate.intervention !== "string" || candidate.intervention.trim().length === 0) violations.push(`${candidate.candidate_id}: clinical_candidate missing intervention`);
    if (!evidenceRoleCanDriveGuidelineSupported(candidate.evidence_role as EvidenceRole, candidate.support_level)) violations.push(`${candidate.candidate_id}: clinical_candidate support/evidence role cannot drive candidates`);
  }
  if (candidate.candidate_type === "clinical_candidate" || candidate.candidate_type === "reference_only") {
    if (candidate.patient_evidence_refs.length === 0) violations.push(`${candidate.candidate_id}: missing patient_evidence_refs`);
    if (candidate.knowledge_evidence_refs.length === 0) violations.push(`${candidate.candidate_id}: missing knowledge_evidence_refs`);
  }
  if ((candidate.candidate_type === "missing_information" || candidate.candidate_type === "abstain") && candidate.missing_information.length === 0) {
    violations.push(`${candidate.candidate_id}: missing_information/abstain item must explain absent refs`);
  }
  if (candidate.reference_only || candidate.candidate_type === "reference_only") {
    try { assertReferenceOnlyLanguage(candidate); } catch (error) { violations.push(error instanceof Error ? error.message : String(error)); }
  }
  return violations;
}

export function validateCandidatePackage(pkg: CandidatePackage): string[] {
  const violations = pkg.candidates.flatMap(validateCandidateEvidenceCoverage);
  try { assertCandidateOnlySurface(pkg); } catch (error) { violations.push(error instanceof Error ? error.message : String(error)); }
  return violations;
}
