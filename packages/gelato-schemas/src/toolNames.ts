export const KNOWLEDGE_WAREHOUSE_RUNTIME_PREFIX = "pi_knowledge_warehouse" as const;
export const KNOWLEDGE_WAREHOUSE_CANONICAL_PREFIX = "gelato_kw" as const;
export const LEGACY_KNOWLEDGE_WAREHOUSE_CANONICAL_PREFIX = "oncoloop_kw" as const;
export const INTERVENTION_PLANNER_RUNTIME_PREFIX = "pi_intervention_planner" as const;
export const INTERVENTION_PLANNER_CANONICAL_PREFIX = "gelato_intervention_planner" as const;
export const LEGACY_INTERVENTION_PLANNER_CANONICAL_PREFIX = "oncoloop_intervention_planner" as const;

export const KNOWLEDGE_WAREHOUSE_ACTIONS = [
  "register_source",
  "ingest_document",
  "validate_entry",
  "search_document_rag",
  "query_structured_rule",
  "get_guideline_claims",
  "get_drug_label",
  "get_regulatory_gate",
  "literature_search",
  "retraction_check",
  "web_context_search",
  "get_cohort_pattern",
  "build_context",
  "audit_freshness",
] as const;

export type KnowledgeWarehouseAction = typeof KNOWLEDGE_WAREHOUSE_ACTIONS[number];
export type KnowledgeWarehouseRuntimeToolName = `${typeof KNOWLEDGE_WAREHOUSE_RUNTIME_PREFIX}.${KnowledgeWarehouseAction}`;
export type KnowledgeWarehouseCanonicalToolName = `${typeof KNOWLEDGE_WAREHOUSE_CANONICAL_PREFIX}_${KnowledgeWarehouseAction}`;
export type LegacyKnowledgeWarehouseCanonicalToolName = `${typeof LEGACY_KNOWLEDGE_WAREHOUSE_CANONICAL_PREFIX}_${KnowledgeWarehouseAction}`;

export const INTERVENTION_PLANNER_ACTIONS = [
  "build_context",
  "match_governed_claims",
  "generate_candidates",
  "rank_candidates",
  "revise_from_safety",
] as const;

export const RETIRED_INTERVENTION_PLANNER_RUNTIME_TOOL_NAMES = [
  "oncoloop_intervention_context_build",
  "oncoloop_guideline_match",
  "oncoloop_intervention_candidates_generate",
  "oncoloop_intervention_context_rank",
  "oncoloop_intervention_revision_from_safety",
] as const;

export type InterventionPlannerAction = typeof INTERVENTION_PLANNER_ACTIONS[number];
export type InterventionPlannerRuntimeToolName = `${typeof INTERVENTION_PLANNER_RUNTIME_PREFIX}.${InterventionPlannerAction}`;
export type InterventionPlannerCanonicalToolName = `${typeof INTERVENTION_PLANNER_CANONICAL_PREFIX}_${InterventionPlannerAction}`;
export type LegacyInterventionPlannerCanonicalToolName = `${typeof LEGACY_INTERVENTION_PLANNER_CANONICAL_PREFIX}_${InterventionPlannerAction}`;
export type RetiredInterventionPlannerRuntimeToolName = typeof RETIRED_INTERVENTION_PLANNER_RUNTIME_TOOL_NAMES[number];

export interface ToolNameRegistryEntry {
  readonly action: KnowledgeWarehouseAction;
  readonly runtimeName: KnowledgeWarehouseRuntimeToolName;
  readonly canonicalName: KnowledgeWarehouseCanonicalToolName;
  readonly alias_of: KnowledgeWarehouseRuntimeToolName;
}

export interface InterventionPlannerToolNameRegistryEntry {
  readonly action: InterventionPlannerAction;
  readonly runtimeName: InterventionPlannerRuntimeToolName;
  readonly canonicalName: InterventionPlannerCanonicalToolName;
  readonly alias_of: InterventionPlannerRuntimeToolName;
}

export interface RetiredToolNameRegistryEntry {
  readonly retiredName: RetiredInterventionPlannerRuntimeToolName;
  readonly status: "retired" | "removed";
  readonly replacementRuntimeName: InterventionPlannerRuntimeToolName;
  readonly callable: false;
}

export function knowledgeWarehouseRuntimeToolName(action: KnowledgeWarehouseAction): KnowledgeWarehouseRuntimeToolName {
  return `${KNOWLEDGE_WAREHOUSE_RUNTIME_PREFIX}.${action}`;
}

export function knowledgeWarehouseCanonicalToolName(action: KnowledgeWarehouseAction): KnowledgeWarehouseCanonicalToolName {
  return `${KNOWLEDGE_WAREHOUSE_CANONICAL_PREFIX}_${action}`;
}

export function legacyKnowledgeWarehouseCanonicalToolName(action: KnowledgeWarehouseAction): LegacyKnowledgeWarehouseCanonicalToolName {
  return `${LEGACY_KNOWLEDGE_WAREHOUSE_CANONICAL_PREFIX}_${action}`;
}

export const KNOWLEDGE_WAREHOUSE_TOOL_REGISTRY = KNOWLEDGE_WAREHOUSE_ACTIONS.map((action) => ({
  action,
  runtimeName: knowledgeWarehouseRuntimeToolName(action),
  canonicalName: knowledgeWarehouseCanonicalToolName(action),
  alias_of: knowledgeWarehouseRuntimeToolName(action),
})) satisfies readonly ToolNameRegistryEntry[];

export const KNOWLEDGE_WAREHOUSE_RUNTIME_TOOL_NAMES = KNOWLEDGE_WAREHOUSE_TOOL_REGISTRY.map((entry) => entry.runtimeName) as readonly KnowledgeWarehouseRuntimeToolName[];
export const KNOWLEDGE_WAREHOUSE_CANONICAL_TOOL_NAMES = KNOWLEDGE_WAREHOUSE_TOOL_REGISTRY.map((entry) => entry.canonicalName) as readonly KnowledgeWarehouseCanonicalToolName[];
export const LEGACY_KNOWLEDGE_WAREHOUSE_CANONICAL_TOOL_NAMES = KNOWLEDGE_WAREHOUSE_ACTIONS.map(legacyKnowledgeWarehouseCanonicalToolName) as readonly LegacyKnowledgeWarehouseCanonicalToolName[];

export function resolveKnowledgeWarehouseToolName(name: string): ToolNameRegistryEntry | undefined {
  return KNOWLEDGE_WAREHOUSE_TOOL_REGISTRY.find((entry) =>
    entry.runtimeName === name ||
    entry.canonicalName === name ||
    legacyKnowledgeWarehouseCanonicalToolName(entry.action) === name
  );
}

export function assertRegisteredKnowledgeWarehouseRuntimeName(name: string): asserts name is KnowledgeWarehouseRuntimeToolName {
  if (!KNOWLEDGE_WAREHOUSE_TOOL_REGISTRY.some((entry) => entry.runtimeName === name)) {
    throw new Error(`Unregistered knowledge warehouse runtime tool name: ${name}`);
  }
}

export function interventionPlannerRuntimeToolName(action: InterventionPlannerAction): InterventionPlannerRuntimeToolName {
  return `${INTERVENTION_PLANNER_RUNTIME_PREFIX}.${action}`;
}

export function interventionPlannerCanonicalToolName(action: InterventionPlannerAction): InterventionPlannerCanonicalToolName {
  return `${INTERVENTION_PLANNER_CANONICAL_PREFIX}_${action}`;
}

export function legacyInterventionPlannerCanonicalToolName(action: InterventionPlannerAction): LegacyInterventionPlannerCanonicalToolName {
  return `${LEGACY_INTERVENTION_PLANNER_CANONICAL_PREFIX}_${action}`;
}

export const INTERVENTION_PLANNER_TOOL_REGISTRY = INTERVENTION_PLANNER_ACTIONS.map((action) => ({
  action,
  runtimeName: interventionPlannerRuntimeToolName(action),
  canonicalName: interventionPlannerCanonicalToolName(action),
  alias_of: interventionPlannerRuntimeToolName(action),
})) satisfies readonly InterventionPlannerToolNameRegistryEntry[];

export const INTERVENTION_PLANNER_RUNTIME_TOOL_NAMES = INTERVENTION_PLANNER_TOOL_REGISTRY.map((entry) => entry.runtimeName) as readonly InterventionPlannerRuntimeToolName[];
export const INTERVENTION_PLANNER_CANONICAL_TOOL_NAMES = INTERVENTION_PLANNER_TOOL_REGISTRY.map((entry) => entry.canonicalName) as readonly InterventionPlannerCanonicalToolName[];
export const LEGACY_INTERVENTION_PLANNER_CANONICAL_TOOL_NAMES = INTERVENTION_PLANNER_ACTIONS.map(legacyInterventionPlannerCanonicalToolName) as readonly LegacyInterventionPlannerCanonicalToolName[];

export const RETIRED_INTERVENTION_PLANNER_TOOL_REGISTRY = RETIRED_INTERVENTION_PLANNER_RUNTIME_TOOL_NAMES.map((retiredName, index) => ({
  retiredName,
  status: "removed",
  replacementRuntimeName: INTERVENTION_PLANNER_RUNTIME_TOOL_NAMES[index] as InterventionPlannerRuntimeToolName,
  callable: false,
})) satisfies readonly RetiredToolNameRegistryEntry[];

export function resolveInterventionPlannerToolName(name: string): InterventionPlannerToolNameRegistryEntry | undefined {
  return INTERVENTION_PLANNER_TOOL_REGISTRY.find((entry) =>
    entry.runtimeName === name ||
    entry.canonicalName === name ||
    legacyInterventionPlannerCanonicalToolName(entry.action) === name
  );
}

export function resolveRetiredInterventionPlannerToolName(name: string): RetiredToolNameRegistryEntry | undefined {
  return RETIRED_INTERVENTION_PLANNER_TOOL_REGISTRY.find((entry) => entry.retiredName === name);
}

export function assertRegisteredInterventionPlannerRuntimeName(name: string): asserts name is InterventionPlannerRuntimeToolName {
  if (!INTERVENTION_PLANNER_TOOL_REGISTRY.some((entry) => entry.runtimeName === name)) {
    throw new Error(`Unregistered intervention planner runtime tool name: ${name}`);
  }
}

export const CLINICAL_SAFETY_REVIEW_RUNTIME_PREFIX = "pi_clinical_safety_review" as const;
export const CLINICAL_SAFETY_REVIEW_CANONICAL_PREFIX = "gelato_clinical_safety_review" as const;
export const LEGACY_CLINICAL_SAFETY_REVIEW_CANONICAL_PREFIX = "oncoloop_clinical_safety_review" as const;

// P0 public surface is a single aggregate tool: site_check. The 12+ normalize/check
// evaluators run internally; they are NOT registered as public runtime tools.
export const CLINICAL_SAFETY_REVIEW_ACTIONS = [
  "site_check",
] as const;

// v0.5 flat names + the bare aggregate name are retired/audit-only (never callable),
// not canonical aliases. canonical names derive as oncoloop_clinical_safety_review_<action>.
export const RETIRED_CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES = [
  "normalize_medication_tool",
  "normalize_order_tool",
  "check_drug_allergy_tool",
  "check_drug_interaction_tool",
  "check_dose_range_tool",
  "check_renal_hepatic_dose_tool",
  "check_duplicate_therapy_tool",
  "check_high_alert_med_tool",
  "check_duplicate_test_tool",
  "check_contrast_safety_tool",
  "check_sedation_risk_tool",
  "check_peri_procedure_anticoag_tool",
  "oncoloop_safety_site_check",
  "oncoloop_clinical_safety_review",
] as const;

export type ClinicalSafetyReviewAction = typeof CLINICAL_SAFETY_REVIEW_ACTIONS[number];
export type ClinicalSafetyReviewRuntimeToolName = `${typeof CLINICAL_SAFETY_REVIEW_RUNTIME_PREFIX}.${ClinicalSafetyReviewAction}`;
export type ClinicalSafetyReviewCanonicalToolName = `${typeof CLINICAL_SAFETY_REVIEW_CANONICAL_PREFIX}_${ClinicalSafetyReviewAction}`;
export type LegacyClinicalSafetyReviewCanonicalToolName = `${typeof LEGACY_CLINICAL_SAFETY_REVIEW_CANONICAL_PREFIX}_${ClinicalSafetyReviewAction}`;
export type RetiredClinicalSafetyReviewRuntimeToolName = typeof RETIRED_CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES[number];

export interface ClinicalSafetyReviewToolNameRegistryEntry {
  readonly action: ClinicalSafetyReviewAction;
  readonly runtimeName: ClinicalSafetyReviewRuntimeToolName;
  readonly canonicalName: ClinicalSafetyReviewCanonicalToolName;
  readonly alias_of: ClinicalSafetyReviewRuntimeToolName;
}

export interface RetiredClinicalSafetyReviewToolNameRegistryEntry {
  readonly retiredName: RetiredClinicalSafetyReviewRuntimeToolName;
  readonly status: "retired" | "removed";
  readonly replacementRuntimeName: ClinicalSafetyReviewRuntimeToolName;
  readonly callable: false;
}

export function clinicalSafetyReviewRuntimeToolName(action: ClinicalSafetyReviewAction): ClinicalSafetyReviewRuntimeToolName {
  return `${CLINICAL_SAFETY_REVIEW_RUNTIME_PREFIX}.${action}`;
}

export function clinicalSafetyReviewCanonicalToolName(action: ClinicalSafetyReviewAction): ClinicalSafetyReviewCanonicalToolName {
  return `${CLINICAL_SAFETY_REVIEW_CANONICAL_PREFIX}_${action}`;
}

export function legacyClinicalSafetyReviewCanonicalToolName(action: ClinicalSafetyReviewAction): LegacyClinicalSafetyReviewCanonicalToolName {
  return `${LEGACY_CLINICAL_SAFETY_REVIEW_CANONICAL_PREFIX}_${action}`;
}

export const CLINICAL_SAFETY_REVIEW_TOOL_REGISTRY = CLINICAL_SAFETY_REVIEW_ACTIONS.map((action) => ({
  action,
  runtimeName: clinicalSafetyReviewRuntimeToolName(action),
  canonicalName: clinicalSafetyReviewCanonicalToolName(action),
  alias_of: clinicalSafetyReviewRuntimeToolName(action),
})) satisfies readonly ClinicalSafetyReviewToolNameRegistryEntry[];

export const CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES = CLINICAL_SAFETY_REVIEW_TOOL_REGISTRY.map((entry) => entry.runtimeName) as readonly ClinicalSafetyReviewRuntimeToolName[];
export const CLINICAL_SAFETY_REVIEW_CANONICAL_TOOL_NAMES = CLINICAL_SAFETY_REVIEW_TOOL_REGISTRY.map((entry) => entry.canonicalName) as readonly ClinicalSafetyReviewCanonicalToolName[];
export const LEGACY_CLINICAL_SAFETY_REVIEW_CANONICAL_TOOL_NAMES = CLINICAL_SAFETY_REVIEW_ACTIONS.map(legacyClinicalSafetyReviewCanonicalToolName) as readonly LegacyClinicalSafetyReviewCanonicalToolName[];

export const RETIRED_CLINICAL_SAFETY_REVIEW_TOOL_REGISTRY = RETIRED_CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES.map((retiredName) => ({
  retiredName,
  status: "removed",
  replacementRuntimeName: CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES[0] as ClinicalSafetyReviewRuntimeToolName,
  callable: false,
})) satisfies readonly RetiredClinicalSafetyReviewToolNameRegistryEntry[];

export function resolveClinicalSafetyReviewToolName(name: string): ClinicalSafetyReviewToolNameRegistryEntry | undefined {
  return CLINICAL_SAFETY_REVIEW_TOOL_REGISTRY.find((entry) =>
    entry.runtimeName === name ||
    entry.canonicalName === name ||
    legacyClinicalSafetyReviewCanonicalToolName(entry.action) === name
  );
}

export function resolveRetiredClinicalSafetyReviewToolName(name: string): RetiredClinicalSafetyReviewToolNameRegistryEntry | undefined {
  return RETIRED_CLINICAL_SAFETY_REVIEW_TOOL_REGISTRY.find((entry) => entry.retiredName === name);
}

export function assertRegisteredClinicalSafetyReviewRuntimeName(name: string): asserts name is ClinicalSafetyReviewRuntimeToolName {
  if (!CLINICAL_SAFETY_REVIEW_TOOL_REGISTRY.some((entry) => entry.runtimeName === name)) {
    throw new Error(`Unregistered clinical safety review runtime tool name: ${name}`);
  }
}

export const FINAL_VERIFIER_RUNTIME_PREFIX = "pi_final_verifier" as const;
export const FINAL_VERIFIER_CANONICAL_PREFIX = "gelato_final_verifier" as const;
export const LEGACY_FINAL_VERIFIER_CANONICAL_PREFIX = "oncoloop_final_verifier" as const;

// FV-0 public surface: final verification and trusted package building only.
// Both package implementations are compile-safe fail-closed stubs until FV-1/FV-2.
export const FINAL_VERIFIER_ACTIONS = [
  "verify",
  "build_package",
] as const;

// Team-doc flat recommendation names are retired/audit-only (never callable),
// not canonical aliases. Canonical names derive as oncoloop_final_verifier_<action>.
export const RETIRED_FINAL_VERIFIER_RUNTIME_TOOL_NAMES = [
  "oncoloop_recommendation_verify",
  "oncoloop_recommendation_package_build",
] as const;

export type FinalVerifierAction = typeof FINAL_VERIFIER_ACTIONS[number];
export type FinalVerifierRuntimeToolName = `${typeof FINAL_VERIFIER_RUNTIME_PREFIX}.${FinalVerifierAction}`;
export type FinalVerifierCanonicalToolName = `${typeof FINAL_VERIFIER_CANONICAL_PREFIX}_${FinalVerifierAction}`;
export type LegacyFinalVerifierCanonicalToolName = `${typeof LEGACY_FINAL_VERIFIER_CANONICAL_PREFIX}_${FinalVerifierAction}`;
export type RetiredFinalVerifierRuntimeToolName = typeof RETIRED_FINAL_VERIFIER_RUNTIME_TOOL_NAMES[number];

export interface FinalVerifierToolNameRegistryEntry {
  readonly action: FinalVerifierAction;
  readonly runtimeName: FinalVerifierRuntimeToolName;
  readonly canonicalName: FinalVerifierCanonicalToolName;
  readonly alias_of: FinalVerifierRuntimeToolName;
}

export interface RetiredFinalVerifierToolNameRegistryEntry {
  readonly retiredName: RetiredFinalVerifierRuntimeToolName;
  readonly status: "retired" | "removed";
  readonly replacementRuntimeName: FinalVerifierRuntimeToolName;
  readonly callable: false;
}

export function finalVerifierRuntimeToolName(action: FinalVerifierAction): FinalVerifierRuntimeToolName {
  return `${FINAL_VERIFIER_RUNTIME_PREFIX}.${action}`;
}

export function finalVerifierCanonicalToolName(action: FinalVerifierAction): FinalVerifierCanonicalToolName {
  return `${FINAL_VERIFIER_CANONICAL_PREFIX}_${action}`;
}

export function legacyFinalVerifierCanonicalToolName(action: FinalVerifierAction): LegacyFinalVerifierCanonicalToolName {
  return `${LEGACY_FINAL_VERIFIER_CANONICAL_PREFIX}_${action}`;
}

export const FINAL_VERIFIER_TOOL_REGISTRY = FINAL_VERIFIER_ACTIONS.map((action) => ({
  action,
  runtimeName: finalVerifierRuntimeToolName(action),
  canonicalName: finalVerifierCanonicalToolName(action),
  alias_of: finalVerifierRuntimeToolName(action),
})) satisfies readonly FinalVerifierToolNameRegistryEntry[];

export const FINAL_VERIFIER_RUNTIME_TOOL_NAMES = FINAL_VERIFIER_TOOL_REGISTRY.map((entry) => entry.runtimeName) as readonly FinalVerifierRuntimeToolName[];
export const FINAL_VERIFIER_CANONICAL_TOOL_NAMES = FINAL_VERIFIER_TOOL_REGISTRY.map((entry) => entry.canonicalName) as readonly FinalVerifierCanonicalToolName[];
export const LEGACY_FINAL_VERIFIER_CANONICAL_TOOL_NAMES = FINAL_VERIFIER_ACTIONS.map(legacyFinalVerifierCanonicalToolName) as readonly LegacyFinalVerifierCanonicalToolName[];

export const RETIRED_FINAL_VERIFIER_TOOL_REGISTRY = RETIRED_FINAL_VERIFIER_RUNTIME_TOOL_NAMES.map((retiredName, index) => ({
  retiredName,
  status: "removed",
  replacementRuntimeName: FINAL_VERIFIER_RUNTIME_TOOL_NAMES[index] as FinalVerifierRuntimeToolName,
  callable: false,
})) satisfies readonly RetiredFinalVerifierToolNameRegistryEntry[];

export function resolveFinalVerifierToolName(name: string): FinalVerifierToolNameRegistryEntry | undefined {
  return FINAL_VERIFIER_TOOL_REGISTRY.find((entry) =>
    entry.runtimeName === name ||
    entry.canonicalName === name ||
    legacyFinalVerifierCanonicalToolName(entry.action) === name
  );
}

export function resolveRetiredFinalVerifierToolName(name: string): RetiredFinalVerifierToolNameRegistryEntry | undefined {
  return RETIRED_FINAL_VERIFIER_TOOL_REGISTRY.find((entry) => entry.retiredName === name);
}

export function assertRegisteredFinalVerifierRuntimeName(name: string): asserts name is FinalVerifierRuntimeToolName {
  if (!FINAL_VERIFIER_TOOL_REGISTRY.some((entry) => entry.runtimeName === name)) {
    throw new Error(`Unregistered final verifier runtime tool name: ${name}`);
  }
}

/** @deprecated Use knowledgeWarehouseRuntimeToolName. */
export const runtimeToolName = knowledgeWarehouseRuntimeToolName;

/** @deprecated Use knowledgeWarehouseCanonicalToolName. */
export const canonicalToolName = knowledgeWarehouseCanonicalToolName;
