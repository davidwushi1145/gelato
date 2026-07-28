import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import {
  INTERVENTION_PLANNER_RUNTIME_TOOL_NAMES,
  type InterventionPlannerRuntimeToolName,
  type CandidatePackageV1,
  type PlannerContextV1,
  type PlannerExecutionStatusV1,
  type PlannerOutcomeV1,
  type RankCandidatesResultV1,
  type SafetyFeedbackV1,
} from "@gelato/schemas";

export const INTERVENTION_PLANNER_POLICY_ID = "oncoloop-pi-intervention-planner-v1";
export const INTERVENTION_PLANNER_PACKAGE_NAME = "@gelato/pi-intervention-planner";
export const INTERVENTION_PLANNER_TRACE_SCHEMA_VERSION = "intervention-planner-trace.v1";
export const INTERVENTION_CANDIDATE_PACKAGE_SCHEMA_VERSION = "intervention-candidate-package.v1";

export const PUBLIC_INTERVENTION_PLANNER_TOOL_NAMES = [
  ...INTERVENTION_PLANNER_RUNTIME_TOOL_NAMES,
] as const;

export const FORBIDDEN_INTERVENTION_PLANNER_TOOL_NAMES = [
  "oncoloop_clinical_safety_review",
  "oncoloop_final_verify_recommendation",
  "oncoloop_recommendation_verify",
  "oncoloop_recommendation_package_build",
] as const;

export type InterventionPlannerToolName = InterventionPlannerRuntimeToolName;
export type InterventionPlannerToolStatus = PlannerExecutionStatusV1;
export type EvidenceRole = "guideline" | "drug_label" | "regulatory_gate" | "literature" | "trial" | "rag_context";
export type SupportLevel = "guideline_supported" | "label_supported" | "regulatory_supported" | "reference_only" | "missing_prerequisite" | "abstain";
export type CandidateType = "clinical_candidate" | "reference_only" | "missing_information" | "abstain";
export type CandidateRankBucket = "guideline_or_label_supported" | "needs_missing_information" | "reference_only_physician_review" | "abstain";
export type SafetyFeedbackSeverity = "info" | "warning" | "critical_block";

export interface EvidenceRefLike {
  evidence_id: string;
  citation: string;
  source_type?: string;
  source_authority?: string;
  policy_status?: string;
  observed_at?: string;
  summary?: string;
}

export interface StateAtomLike {
  atom_id: string;
  patient_id?: string;
  domain?: string;
  category?: string;
  assertion?: string;
  normalized?: Record<string, unknown>;
  evidence_refs?: EvidenceRefLike[];
  basis_evidence_refs?: EvidenceRefLike[];
  model_visibility?: string;
}

export interface LockedSnapshotLike {
  patient_id: string;
  snapshot_id: string;
  locked: true;
  snapshot_digest: string;
  state_version: string;
  validation_id: string;
  current_clinical_state?: StateAtomLike[];
  observed_facts?: StateAtomLike[];
  inferred_state?: StateAtomLike[];
  uncertainty?: StateAtomLike[];
  treatment_history?: StateAtomLike[];
  risks_and_red_flags?: StateAtomLike[];
  evidence_map?: Record<string, EvidenceRefLike[]>;
  review_flags?: string[];
  landmark_time?: string;
}

export interface EvidenceItemLike {
  evidence_id?: string;
  citation: string;
  text?: string;
  source_type?: string;
  policy_status?: string;
  metadata?: Record<string, unknown>;
}

export interface EvidenceBundleLike {
  bundle_id?: string;
  patient_id?: string;
  items?: EvidenceItemLike[];
  warnings?: string[];
}

export interface InterventionObjective {
  objective_id?: string;
  intent: "systemic_therapy" | "diagnostic_workup" | "supportive_care" | "clinical_trial" | "manual_review";
  region?: string;
  cancer_type?: string;
  disease_stage?: string;
  line_of_therapy?: string;
  biomarkers?: Record<string, string | number | boolean | null>;
  notes?: string;
}

export interface ToolTraceStep {
  step_id: string;
  name: string;
  status: InterventionPlannerToolStatus;
  input_count: number;
  output_count: number;
  warnings: string[];
  errors: string[];
}

export interface ToolTrace {
  trace_id: string;
  trace_schema_version: typeof INTERVENTION_PLANNER_TRACE_SCHEMA_VERSION;
  steps: ToolTraceStep[];
}

export interface KnowledgeEvidenceRef {
  knowledge_ref_id: string;
  citation: string;
  source: string;
  version?: string;
  evidence_role: EvidenceRole;
  validity?: "current" | "stale" | "withdrawn" | "retracted";
}

export interface KnowledgeClaimView {
  claim_id: string;
  title: string;
  summary: string;
  intervention?: string;
  source: string;
  version?: string;
  jurisdiction?: string;
  evidence_role: EvidenceRole;
  support_level: SupportLevel;
  regions: string[];
  cancer_types: string[];
  disease_stages: string[];
  lines_of_therapy: string[];
  biomarkers_required?: Record<string, string>;
  prerequisites?: string[];
  contraindications?: string[];
  evidence_refs: KnowledgeEvidenceRef[];
  validity: "current" | "stale" | "withdrawn" | "retracted";
}

export interface MissingContextItem {
  code: string;
  message: string;
  needed_to_resolve?: string[];
}

export interface InterventionContextBuildResult {
  context_id: string;
  context_digest: string;
  patient_id: string;
  snapshot_id: string;
  state_version: string;
  mode: string;
  query: InterventionObjective;
  claims: KnowledgeClaimView[];
  label_claims: KnowledgeClaimView[];
  regulatory_gates: KnowledgeClaimView[];
  literature: KnowledgeClaimView[];
  missing_context: MissingContextItem[];
  warnings: string[];
  evidence_role_summary: Record<EvidenceRole, number>;
  trace: ToolTrace;
}

export interface GuidelineMatch {
  match_id: string;
  claim_id: string;
  intervention?: string;
  evidence_role: EvidenceRole;
  support_level: SupportLevel;
  source: string;
  version?: string;
  knowledge_evidence_refs: string[];
  satisfied_prerequisites: string[];
  missing_prerequisites: string[];
  conflicts: string[];
  rationale: string;
}

export interface GuidelineMatchResult {
  match_result_id: string;
  context_id: string;
  patient_id: string;
  snapshot_id: string;
  matches: GuidelineMatch[];
  conflicts: string[];
  missing_prerequisites: MissingContextItem[];
  warnings: string[];
  trace: ToolTrace;
}

export interface CandidateIntervention {
  candidate_id: string;
  candidate_type: CandidateType;
  intervention?: string;
  rationale: string;
  support_level: SupportLevel;
  evidence_role?: EvidenceRole;
  patient_evidence_refs: string[];
  knowledge_evidence_refs: string[];
  matched_claim_ids: string[];
  missing_information: string[];
  warnings: string[];
  requires_safety_review: true;
  human_review_required: true;
  reference_only: boolean;
  non_recommendation_notice?: string;
  safety_questions?: string[];
  rank_bucket?: CandidateRankBucket;
  rank_score?: number;
}

export interface PlannerPolicySummary {
  candidate_only: true;
  final_recommendation_package_allowed: false;
  safety_self_call_allowed: false;
  live_knowledge_dependency: false;
  downstream_safety_review_required: true;
}

export interface CandidatePackage {
  schema_version: typeof INTERVENTION_CANDIDATE_PACKAGE_SCHEMA_VERSION;
  package_id: string;
  patient_id: string;
  snapshot_id: string;
  state_version: string;
  context_id?: string;
  match_result_id?: string;
  objective: InterventionObjective;
  candidates: CandidateIntervention[];
  coverage: {
    clinical_candidate_count: number;
    missing_information_count: number;
    reference_only_count: number;
    abstain_count: number;
  };
  policy_summary: PlannerPolicySummary;
  trace: ToolTrace;
  warnings: string[];
}

export interface RankedCandidate extends CandidateIntervention {
  rank_bucket: CandidateRankBucket;
  rank_score: number;
}

export interface RankResult {
  rank_result_id: string;
  input_package_id: string;
  patient_id: string;
  snapshot_id: string;
  ranked_candidates: RankedCandidate[];
  rank_trace: Array<{ candidate_id: string; bucket: CandidateRankBucket; score: number; reasons: string[] }>;
  warnings: string[];
  trace: ToolTrace;
}

export interface SafetyFeedbackItem {
  feedback_id: string;
  candidate_id?: string;
  severity: SafetyFeedbackSeverity;
  message: string;
  action?: "remove" | "downgrade" | "request_information" | "abstain";
  refs?: string[];
}

export interface RevisionResult {
  revision_id: string;
  source_package_id: string;
  package_id: string;
  patient_id: string;
  snapshot_id: string;
  revised_package: CandidatePackage;
  safety_feedback_refs: string[];
  revision_actions: Array<{ feedback_id: string; candidate_id?: string; action: string; reason: string }>;
  warnings: string[];
  trace: ToolTrace;
}

export interface InterventionPlannerToolDetails {
  policyId: typeof INTERVENTION_PLANNER_POLICY_ID;
  packageName: typeof INTERVENTION_PLANNER_PACKAGE_NAME;
  toolName: string;
  status: InterventionPlannerToolStatus;
  execution_status?: PlannerExecutionStatusV1;
  planning_outcome?: PlannerOutcomeV1;
  reason_codes?: string[];
  policyTags: string[];
  auditId?: string;
  patient_id?: string;
  snapshot_id?: string;
  state_version?: string;
  planner_context_ref?: string;
  context?: InterventionContextBuildResult | PlannerContextV1;
  governed_claim_match?: unknown;
  candidate_package_ref?: string;
  candidate_package?: CandidatePackage | CandidatePackageV1;
  rank_result?: RankResult | RankCandidatesResultV1;
  safety_feedback?: SafetyFeedbackV1;
  revision_result?: RevisionResult;
  warnings?: string[];
  violations?: string[];
  reason?: string;
}

export type InterventionPlannerToolResult = AgentToolResult<InterventionPlannerToolDetails>;
