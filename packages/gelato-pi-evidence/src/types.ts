import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { EvidenceBundleArtifactV1, EvidenceBundleDigestV1, EvidenceBundleIdV1, EvidenceBundleRefV1 } from "@gelato/schemas";

export const EVIDENCE_POLICY_ID = "oncoloop-pi-evidence-v1";
export const EVIDENCE_PACKAGE_NAME = "@gelato/pi-evidence";

export type PolicyMode = "model_facing" | "audit" | "debug";
export type PolicyStatus = "model_facing" | "audit_only" | "report_only" | "blocked";
export type EvidenceToolStatus = "passed" | "failed" | "blocked" | "unavailable" | "planned" | "applied";
export type EvidenceSourceType = "case_event" | "semantic_feature" | "knowledge_chunk" | "knowledge_context";
export type ControlledBackendProfile = "local_dev_index" | "fixture_local" | "test_controlled";

export interface SemanticFeature {
  domain: "medication";
  concept_system: "ATC";
  vocab_id?: number | string;
  vocab_token: string;
  feature_count: number;
  presence: boolean;
  source_event_count: number;
  unknown_bucket_applied: boolean;
}

export interface ClinicalEvent {
  case_id: string;
  landmark_id: string;
  event_ref: string;
  event_index: number;
  relative_time: string;
  seconds_from_landmark?: number | null;
  source_event_table: string;
  domain: string;
  domain_decision: string;
  model_facing_allowed: boolean;
  report_only: boolean;
  blocked_reason?: string | null;
  unsupported_reason?: string | null;
  payload_summary: string;
  audit_note?: string | null;
  model_facing_semantics: SemanticFeature[];
}

export interface CaseSummary {
  case_id: string;
  landmark_id: string;
  split: string;
  event_count: number;
  model_safe_semantic_count: number;
  audit_only_count: number;
  report_only_count: number;
}

export interface CaseRecord {
  case_id: string;
  landmark_id: string;
  summary: string;
  timeline: ClinicalEvent[];
  semantic_features: SemanticFeature[];
}

export interface KnowledgeDocumentInput {
  path?: string;
  title?: string;
  text?: string;
  doc_type?: string;
  source: string;
  version?: string;
  metadata?: KnowledgeDocumentMetadata;
}

export interface KnowledgeDocumentMetadata {
  source_url?: string | null;
  published_at?: string | null;
  accessed_at?: string | null;
  license?: string | null;
  jurisdiction?: string | null;
  language?: string | null;
  tags?: string[];
}

export interface KnowledgeChunkMetadata {
  source_url?: string | null;
  published_at?: string | null;
  accessed_at?: string | null;
  license?: string | null;
  jurisdiction?: string | null;
  language?: string | null;
  tags?: string[];
}

export interface KnowledgeSearchFilters {
  doc_type?: string[];
  source?: string[];
  version?: string[];
}

export interface KnowledgeChunk {
  doc_id: string;
  chunk_id: string;
  collection_id: string;
  text: string;
  citation: string;
  source: string;
  version?: string | null;
  doc_type?: string | null;
  section_path?: string[];
  heading?: string | null;
  page?: number | string | null;
  table_id?: string | null;
  content_hash?: string;
  retrieval_score?: number | null;
  metadata: KnowledgeChunkMetadata;
}

export interface KnowledgeIngestDocument {
  doc_id: string;
  title: string;
  source: string;
  version?: string | null;
  content_hash: string;
  chunk_count: number;
  chunks_preview: Array<Pick<KnowledgeChunk, "chunk_id" | "citation" | "section_path" | "heading">>;
  chunks: KnowledgeChunk[];
}

export interface KnowledgeIngestManifest {
  collection_id: string;
  documents: KnowledgeIngestDocument[];
  manifest: {
    manifest_id: string;
    operation: "prepare_only";
    dry_run: boolean;
  };
  warnings: string[];
}

export interface KnowledgeUpsertPlan {
  collection_id: string;
  backend_profile?: ControlledBackendProfile | null;
  mode: "plan" | "apply" | "reconcile";
  planned_actions: KnowledgeUpsertAction[];
  applied_actions: KnowledgeUpsertAction[];
  audit_id: string;
  rollback_plan_id: string;
  reconcile_summary: {
    unchanged: number;
    to_insert: number;
    to_update: number;
    to_delete: number;
  };
  warnings: string[];
}

export interface KnowledgeUpsertAction {
  action: "insert" | "update" | "delete" | "idempotent_replay";
  doc_id: string;
  chunk_id?: string | null;
  chunk_count: number;
  reason?: string | null;
}

export interface CaseEvidenceMetadata {
  relative_time?: string;
  domain?: string;
  domain_decision?: string;
  model_facing_semantics?: string[];
  policy_reason?: string | null;
}

export interface KnowledgeEvidenceMetadata {
  collection_id?: string;
  source?: string;
  version?: string | null;
  doc_type?: string | null;
  section_path?: string[];
  heading?: string | null;
  page?: number | string | null;
  table_id?: string | null;
}

export interface KnowledgeContextEvidenceMetadata {
  governed_source_type: string;
  trust_tier: string;
  freshness: {
    status: "fresh" | "stale" | "unknown";
    freshness_sla?: string;
    as_of?: string;
    storage_mode?: string;
  };
  visibility: string;
  record_kind: string;
  claim_type: string;
  privacy_class?: string;
  policy_version?: string;
  evidence_role: string;
  representation: string;
  region: string;
  validity: string;
  allowed_uses: string[];
  governance_policy_status: string;
  governance_policy_codes: string[];
}

export interface SemanticEvidenceMetadata {
  domain?: "medication";
  concept_system?: "ATC";
  vocab_token?: string;
}

export type EvidenceItemMetadata = CaseEvidenceMetadata | KnowledgeEvidenceMetadata | KnowledgeContextEvidenceMetadata | SemanticEvidenceMetadata;

export interface EvidenceItem {
  source_type: EvidenceSourceType;
  case_id?: string | null;
  event_ref?: string | null;
  doc_id?: string | null;
  chunk_id?: string | null;
  text: string;
  score?: number | null;
  policy_status: PolicyStatus;
  citation: string;
  metadata: EvidenceItemMetadata;
}

export interface EvidenceExclusionItem {
  source_type: EvidenceSourceType;
  case_id?: string | null;
  event_ref?: string | null;
  doc_id?: string | null;
  chunk_id?: string | null;
  policy_status: PolicyStatus;
  citation: string;
  reason: string;
}

export interface EvidencePolicySummary {
  policy_mode?: PolicyMode;
  case_item_count?: number;
  knowledge_item_count?: number;
  excluded_item_count?: number;
  excluded_event_count?: number;
  allowed_model_facing_semantics?: readonly string[];
  model_facing_allowed_domains?: string[];
  audit_only_domains?: string[];
  report_only_domains?: string[];
  citation_namespaces?: string[];
  knowledge_context_item_count?: number;
  knowledge_context_excluded_count?: number;
  knowledge_context_warning_codes?: string[];
  evidence_only?: boolean;
  diagnosis_prediction_recommendation?: false;
}

export interface PolicyAuditExclusion {
  citation: string;
  policy_status: PolicyStatus;
  reason: string;
}

export interface EvidenceReleaseContract {
  raw_mimic_reselection: false;
  allowed_model_facing_semantics: readonly string[];
}

export interface SafeClinicalEventDetails {
  event_ref: string;
  event_index: number;
  relative_time: string;
  domain: string;
  domain_decision: string;
  payload_summary: string;
  audit_note: string | null;
  policy_status: PolicyStatus;
  model_facing_semantics: SemanticFeature[];
  citation: string;
}

export interface EvidenceBundle {
  evidence_bundle_id?: EvidenceBundleIdV1;
  evidence_bundle_ref?: EvidenceBundleRefV1;
  evidence_bundle_digest?: EvidenceBundleDigestV1;
  evidence_bundle_artifact?: EvidenceBundleArtifactV1;
  query: string;
  case_id?: string | null;
  items: EvidenceItem[];
  excluded_items: EvidenceExclusionItem[];
  warnings: string[];
  policy_summary: EvidencePolicySummary;
}

export interface EvidenceToolDetails {
  policyId: typeof EVIDENCE_POLICY_ID;
  packageName: typeof EVIDENCE_PACKAGE_NAME;
  toolName: string;
  status: EvidenceToolStatus;
  code?: string;
  policyTags: string[];
  auditId?: string;
  reason?: string;
  pack_id?: string;
  case_count?: number;
  cases?: CaseSummary[];
  contract?: EvidenceReleaseContract;
  case_id?: string | null;
  landmark_id?: string;
  summary?: string;
  timeline?: SafeClinicalEventDetails[];
  events?: SafeClinicalEventDetails[];
  semantic_features?: SemanticFeature[];
  features?: SemanticFeature[];
  items?: EvidenceItem[];
  excluded_items?: EvidenceExclusionItem[];
  allowed?: EvidenceItem[];
  excluded?: PolicyAuditExclusion[];
  violations?: Array<{ citation: string; violation: string }>;
  policy_summary?: EvidencePolicySummary;
  evidence_bundle_id?: EvidenceBundleIdV1;
  evidence_bundle_ref?: EvidenceBundleRefV1;
  evidence_bundle_digest?: EvidenceBundleDigestV1;
  warnings?: string[];
  collection_id?: string;
  backend_profile?: ControlledBackendProfile | null;
  documents?: KnowledgeIngestDocument[];
  manifest?: KnowledgeIngestManifest["manifest"];
  mode?: KnowledgeUpsertPlan["mode"];
  planned_actions?: KnowledgeUpsertAction[];
  applied_actions?: KnowledgeUpsertAction[];
  audit_id?: string;
  rollback_plan_id?: string;
  reconcile_summary?: KnowledgeUpsertPlan["reconcile_summary"];
  query?: string;
  query_case_id?: string | null;
}

export type EvidenceToolResult = AgentToolResult<EvidenceToolDetails>;
