export const SOURCE_TYPES = [
  "literature",
  "cohort_pattern",
  "health_system_resource",
  "guideline",
  "drug_label",
  "regulatory_gate",
  "structured_rule",
  "document",
  "local_fixture",
] as const;
export type SourceType = typeof SOURCE_TYPES[number];

export const TRUST_TIERS = ["authoritative", "curated", "local_fixture", "experimental"] as const;
export type TrustTier = typeof TRUST_TIERS[number];

export const STORAGE_MODES = ["stored_snapshot", "on_demand_only", "live_query"] as const;
export type StorageMode = typeof STORAGE_MODES[number];

export const PRIVACY_CLASSES = ["public", "licensed", "deidentified", "phi_derived"] as const;
export type PrivacyClass = typeof PRIVACY_CLASSES[number];

export const EVIDENCE_ROLES = ["reference_only", "hypothesis_generating", "candidate_only", "can_drive_recommendation"] as const;
export type EvidenceRole = typeof EVIDENCE_ROLES[number];

export const RECORD_KINDS = ["source", "document", "claim", "rule", "label", "gate", "cohort_pattern", "audit"] as const;
export type RecordKind = typeof RECORD_KINDS[number];

export const REPRESENTATIONS = ["document_rag", "structured", "hybrid", "metadata"] as const;
export type Representation = typeof REPRESENTATIONS[number];

export const REGIONS = ["global", "US", "CN", "EU", "other"] as const;
export type Region = typeof REGIONS[number];

export const VALIDITIES = ["active", "superseded", "retracted", "withdrawn", "blocked"] as const;
export type Validity = typeof VALIDITIES[number];

export const PI_KNOWLEDGE_ENTRY_REQUIRED = [
  "entry_id",
  "source_type",
  "trust_tier",
  "freshness",
  "privacy_class",
  "evidence_role",
  "record_kind",
  "representation",
  "region",
  "validity",
  "provenance",
  "payload",
] as const;

export interface Freshness {
  freshness_sla: string;
  as_of: string;
  storage_mode: StorageMode;
}

export interface Provenance {
  source_id?: string;
  citation?: string;
  uri?: string;
  title?: string;
  version?: string;
  retrieved_at?: string;
  [key: string]: unknown;
}

export interface PiKnowledgeEntry {
  entry_id: string;
  source_type: SourceType;
  trust_tier: TrustTier;
  freshness: Freshness;
  privacy_class: PrivacyClass;
  evidence_role: EvidenceRole;
  record_kind: RecordKind;
  representation: Representation;
  region: Region;
  validity: Validity;
  provenance: Provenance;
  payload: Record<string, unknown>;
  blocked?: boolean;
  source_id?: string;
  tags?: string[];
}
