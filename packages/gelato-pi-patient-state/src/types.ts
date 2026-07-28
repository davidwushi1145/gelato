import type { AgentToolResult } from "@earendil-works/pi-agent-core";

export const PATIENT_STATE_POLICY_ID = "oncoloop-pi-patient-state-v1";
export const PATIENT_STATE_PACKAGE_NAME = "@gelato/pi-patient-state";
export const PATIENT_STATE_TRACE_SCHEMA_VERSION = "patient-state-pipeline-trace.v1";
export const PATIENT_STATE_DIGEST_SCHEMA_VERSION = "patient-state-snapshot-digest.v1";

export const PUBLIC_PATIENT_STATE_TOOL_NAMES = [
  "pi_patient_state.build_snapshot",
  "pi_patient_state.validate_snapshot",
  "pi_patient_state.lock_snapshot",
  "pi_patient_state.get_locked_snapshot",
  "pi_patient_state.diff_snapshots",
  "pi_patient_state.compute_belief_deviation",
] as const;

export const INTERNAL_PATIENT_STATE_CAPABILITIES = [
  "state_atom_extract",
  "state_atom_evidence_bind",
  "state_temporal_resolve",
  "state_conflict_detect",
  "uncertainty_build",
  "inferred_state_generate",
] as const;

export type PatientStateToolName = typeof PUBLIC_PATIENT_STATE_TOOL_NAMES[number];
export type InternalPatientStateCapability = typeof INTERNAL_PATIENT_STATE_CAPABILITIES[number];
export type PatientStateToolStatus = "passed" | "failed" | "blocked" | "planned" | "applied";
export type ModelVisibility = "model_safe" | "audit_only" | "report_only" | "blocked";
export type AtomSourceAuthority = "ehr_authoritative" | "patient_reported" | "semantic_safe_view" | "derived_memory" | "agent_inferred" | "human_reviewed" | "cohort_memory";
export type SourceAuthority = AtomSourceAuthority;
export type EvidenceSourceAuthority = AtomSourceAuthority | "governed_knowledge_context" | "unknown";
export type EvidenceSourceType = "case_event" | "semantic_feature" | "knowledge_chunk" | "knowledge_context" | "derived_memory" | "patient_report" | "human_review" | "unknown";
export type StateAtomCategory = "observed_fact" | "inferred_state" | "patient_reported_belief_preference" | "uncertainty";
export type StateAtomStatus = "active" | "historical" | "resolved" | "superseded" | "unknown" | "contradicted";
export type UncertaintyType = "missing_information" | "conflicting_evidence" | "stale_evidence" | "low_confidence_inference" | "ambiguous_source" | "not_yet_confirmed";
export type KnowledgeRecordKind = "document" | "claim" | "record" | "source" | "rule" | "label" | "gate" | "cohort_pattern" | "audit";
export type KnowledgeClaimType = "classification_rule" | "safety_rule" | "reference_knowledge" | "drug_label_reference" | "cohort_pattern" | "regulatory_approval" | "treatment_eligibility" | "dose_selection" | "candidate_intervention" | string;
export type PatientStateInferenceKind = "clinical_classification" | "rule_derived_risk_flag";
export type PredicateSatisfactionStatus = "satisfied" | "not_satisfied" | "unknown";
export type PatientStateDomain =
  | "diagnosis"
  | "staging"
  | "tumor_biology"
  | "pathology"
  | "genomics"
  | "lab"
  | "imaging"
  | "medication"
  | "allergy"
  | "comorbidity"
  | "symptom"
  | "toxicity"
  | "performance_status"
  | "procedure"
  | "care_context"
  | "patient_preference"
  | "communication"
  | "risk_red_flag"
  | "uncertainty";

export interface EvidenceRef {
  evidence_id: string;
  citation: string;
  source_type: EvidenceSourceType;
  source_authority: EvidenceSourceAuthority;
  policy_status: ModelVisibility;
  observed_at?: string;
  summary?: string;
  governed_knowledge?: GovernedKnowledgeEvidenceMetadata;
  provenance_ref?: string;
  provenance_summary?: string;
}

export interface GovernedKnowledgeEvidenceMetadata {
  governed_source_type: string;
  trust_tier?: string;
  freshness?: {
    status?: "fresh" | "stale" | "unknown";
    freshness_sla?: string;
    as_of?: string;
    storage_mode?: string;
  };
  visibility?: ModelVisibility | "model_facing" | "audit_only" | "excluded" | string;
  record_kind?: KnowledgeRecordKind | string;
  claim_type?: KnowledgeClaimType;
  privacy_class?: string;
  policy_version?: string;
  evidence_role?: string;
  representation?: string;
  region?: string;
  validity?: string;
  allowed_uses?: string[];
  governance_policy_status?: string;
  governance_policy_codes?: string[];
}

export interface PredicateRequirement {
  predicate_id: string;
  description?: string;
}

export interface PredicateSatisfaction {
  predicate_id: string;
  status: PredicateSatisfactionStatus;
  patient_evidence_ids: string[];
}

export interface PatientStateInferenceBasis {
  inference_kind: PatientStateInferenceKind | string;
  patient_evidence_ids: string[];
  knowledge_evidence_ids: string[];
  knowledge_claim_ref: string;
  required_predicates: PredicateRequirement[];
  predicate_satisfactions: PredicateSatisfaction[];
}

export interface PatientStateEvidencePolicyContext {
  runtime_profile?: "production" | "test" | "draft";
  governed_knowledge_required?: boolean;
}

export interface PatientStateEvidencePolicyDecision {
  lock_ready: boolean;
  reason_codes: string[];
  warnings: string[];
}

export interface StateAtomNormalizedValue {
  code_system?: string;
  code?: string;
  display?: string;
  value?: string | number | boolean;
  unit?: string;
}

export interface StateAtomTemporal {
  observed_at?: string;
  effective_start?: string;
  effective_end?: string;
  landmark_time?: string;
  status: StateAtomStatus;
}

export interface StateAtomUncertainty {
  uncertainty_type: UncertaintyType;
  explanation: string;
  needed_to_resolve: string[];
}

export interface StateAtomProvenance {
  created_by_tool: string;
  tool_version: string;
  created_at: string;
  audit_refs: string[];
}

export interface StateAtom {
  atom_id: string;
  patient_id: string;
  snapshot_id?: string;
  category: StateAtomCategory;
  domain: PatientStateDomain;
  assertion: string;
  normalized?: StateAtomNormalizedValue;
  temporal: StateAtomTemporal;
  source_authority: AtomSourceAuthority;
  evidence_refs: EvidenceRef[];
  supporting_evidence_refs?: EvidenceRef[];
  confidence: number;
  uncertainty?: StateAtomUncertainty;
  assumptions?: string[];
  basis_evidence_refs?: EvidenceRef[];
  inference_basis?: PatientStateInferenceBasis;
  model_visibility: ModelVisibility;
  provenance: StateAtomProvenance;
  conflict_group_id?: string;
}

export type StateAtomDraft = StateAtom;

export interface PatientStateSnapshotDraft {
  patient_id: string;
  snapshot_id: string;
  snapshot_time: string;
  landmark_time?: string;
  observed_facts: StateAtom[];
  inferred_state: StateAtom[];
  patient_reported_beliefs_preferences: StateAtom[];
  uncertainty: StateAtom[];
  current_clinical_state: StateAtom[];
  treatment_history: StateAtom[];
  current_medications: StateAtom[];
  risks_and_red_flags: StateAtom[];
  care_context: StateAtom[];
  evidence_map: Record<string, EvidenceRef[]>;
  belief_deviation_score?: number;
  locked: false;
  review_flags: string[];
  validation_id?: string;
  pipeline_trace?: PipelineTrace;
}

export interface LockedPatientStateSnapshot extends Omit<PatientStateSnapshotDraft, "locked" | "validation_id"> {
  locked: true;
  locked_at: string;
  validation_id: string;
  state_version: string;
  snapshot_digest: string;
  digest_schema_version: typeof PATIENT_STATE_DIGEST_SCHEMA_VERSION;
}

export interface PatientStateValidationViolation {
  code: string;
  severity: "error" | "warning" | "info";
  message: string;
  atom_id?: string;
  field?: string;
}

export interface PatientStateValidationResult {
  validation_id: string;
  valid: boolean;
  lock_ready: boolean;
  checked_at: string;
  violations: PatientStateValidationViolation[];
  missing_information: string[];
  unresolved_conflicts: string[];
  review_flags: string[];
  snapshot_digest_preview?: string;
}

export interface PatientStateDiffResult {
  before_snapshot_id: string;
  after_snapshot_id: string;
  added_atoms: StateAtom[];
  removed_atoms: StateAtom[];
  changed_atoms: Array<{ before: StateAtom; after: StateAtom; changed_fields: string[] }>;
  evidence_changes: string[];
  uncertainty_changes: string[];
  review_flag_changes: { added: string[]; removed: string[] };
}

export interface BeliefDeviationContributor {
  code: string;
  label: string;
  weight: number;
  atom_id?: string;
}

export interface BeliefDeviationResult {
  score: number;
  severity: "none" | "low" | "medium" | "high";
  contributors: BeliefDeviationContributor[];
  computed_at: string;
}

export interface PipelineTraceStep {
  step_id: string;
  name: InternalPatientStateCapability;
  status: PatientStateToolStatus;
  input_count: number;
  output_count: number;
  warnings: string[];
  errors: string[];
  input_hash?: string;
  result_hash?: string;
}

export interface PipelineTrace {
  trace_id: string;
  trace_schema_version: typeof PATIENT_STATE_TRACE_SCHEMA_VERSION;
  steps: PipelineTraceStep[];
}

export interface PatientStateToolDetails {
  policyId: typeof PATIENT_STATE_POLICY_ID;
  packageName: typeof PATIENT_STATE_PACKAGE_NAME;
  toolName: string;
  status: PatientStateToolStatus;
  policyTags: string[];
  auditId?: string;
  patient_id?: string;
  snapshot_id?: string;
  state_version?: string;
  validation_id?: string;
  snapshot_digest?: string;
  trace_id?: string;
  pipeline_trace?: PipelineTrace;
  state?: PatientStateSnapshotDraft | LockedPatientStateSnapshot;
  validation?: PatientStateValidationResult;
  diff?: PatientStateDiffResult;
  belief_deviation?: BeliefDeviationResult;
  atom_counts?: Record<string, number>;
  evidence_coverage?: { total_atoms: number; atoms_with_evidence: number; atoms_without_evidence: number };
  unresolved_conflicts?: string[];
  missing_information?: string[];
  review_flags?: string[];
  warnings?: string[];
  violations?: PatientStateValidationViolation[];
  reason?: string;
}

export type PatientStateToolResult = AgentToolResult<PatientStateToolDetails>;
