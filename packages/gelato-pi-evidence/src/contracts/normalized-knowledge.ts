export const VISIBILITY_VALUES = ["model_safe", "audit_only", "blocked"] as const;
export type Visibility = (typeof VISIBILITY_VALUES)[number];

export const EVIDENCE_ALLOWED_USE_VALUES = [
  "context_reference",
  "candidate_generation",
  "recommendation_support",
  "hypothesis_generation",
  "safety_check",
  "audit",
] as const;
export type EvidenceAllowedUse = (typeof EVIDENCE_ALLOWED_USE_VALUES)[number];

export const NORMALIZED_VALIDITY_VALUES = ["active", "superseded", "withdrawn", "retracted", "provisional"] as const;
export type NormalizedValidity = (typeof NORMALIZED_VALIDITY_VALUES)[number];

export const NORMALIZED_EVIDENCE_ROLE_VALUES = ["can_drive_recommendation", "reference_only", "hypothesis_generating", "feasibility_constraint"] as const;
export type NormalizedEvidenceRole = (typeof NORMALIZED_EVIDENCE_ROLE_VALUES)[number];

export const NORMALIZED_KNOWLEDGE_SOURCE_TYPE_VALUES = [
  "clinical_guideline",
  "drug_label",
  "regulatory_gate",
  "literature",
  "cohort_pattern",
  "organization_policy",
  "unknown",
] as const;
export type NormalizedKnowledgeSourceType = (typeof NORMALIZED_KNOWLEDGE_SOURCE_TYPE_VALUES)[number];

export const NORMALIZED_REPRESENTATION_VALUES = ["structured", "document_rag", "hybrid", "unknown"] as const;
export type NormalizedRepresentation = (typeof NORMALIZED_REPRESENTATION_VALUES)[number];

export const KNOWLEDGE_FRESHNESS_CADENCE_VALUES = ["realtime", "daily", "weekly", "monthly", "quarterly", "annual", "ad_hoc", "static"] as const;
export type KnowledgeFreshnessCadence = (typeof KNOWLEDGE_FRESHNESS_CADENCE_VALUES)[number];

export interface NormalizedFreshness {
  status: "fresh" | "stale" | "unknown";
  as_of?: string;
  freshness_sla?: string;
  source_update_cadence?: KnowledgeFreshnessCadence;
  is_stale?: boolean;
}

export interface KnowledgeUseRestrictions {
  copyright_status?: "open" | "licensed" | "restricted" | "metadata_only" | "unknown";
  license_class?: string;
  model_display?: "full_text_allowed" | "short_excerpt_only" | "citation_only" | "metadata_only";
  allowed_tasks?: EvidenceAllowedUse[];
  prohibited_tasks?: EvidenceAllowedUse[];
}

export interface NormalizedKnowledgePolicyInput {
  evidence_role?: string;
  source_type?: string;
  representation?: string;
  freshness?: unknown;
  validity?: string;
  blocked?: boolean;
  use_restrictions?: KnowledgeUseRestrictions;
}

export interface NormalizedKnowledgePolicy {
  visibility: Visibility;
  evidence_role?: NormalizedEvidenceRole;
  source_type: NormalizedKnowledgeSourceType;
  representation: NormalizedRepresentation;
  freshness: NormalizedFreshness;
  validity: NormalizedValidity;
  allowed_uses: EvidenceAllowedUse[];
  requires_review: boolean;
  warnings: string[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function normalizeFreshnessCadence(value: unknown): KnowledgeFreshnessCadence | undefined {
  return (KNOWLEDGE_FRESHNESS_CADENCE_VALUES as readonly string[]).includes(String(value)) ? String(value) as KnowledgeFreshnessCadence : undefined;
}

export function normalizeFreshness(value: unknown): NormalizedFreshness {
  if (typeof value === "string") {
    const normalized = value.toLowerCase();
    if (normalized === "fresh" || normalized === "active" || normalized === "current") return { status: "fresh" };
    if (normalized === "stale" || normalized === "expired") return { status: "stale", is_stale: true };
    return { status: "unknown" };
  }
  if (!isObject(value)) return { status: "unknown" };

  const isStale = value.is_stale === true;
  const asOf = optionalString(value.as_of);
  const freshnessSla = optionalString(value.freshness_sla);
  const cadence = normalizeFreshnessCadence(value.update_cadence);
  const statusValue = optionalString(value.status)?.toLowerCase();
  const status: NormalizedFreshness["status"] = isStale || statusValue === "stale" || statusValue === "expired"
    ? "stale"
    : statusValue === "fresh" || (value.is_stale === false && Boolean(asOf))
      ? "fresh"
      : "unknown";

  return {
    status,
    as_of: asOf,
    freshness_sla: freshnessSla,
    source_update_cadence: cadence,
    is_stale: typeof value.is_stale === "boolean" ? value.is_stale : undefined,
  };
}

export function normalizeValidity(value: unknown): NormalizedValidity {
  return (NORMALIZED_VALIDITY_VALUES as readonly string[]).includes(String(value)) ? String(value) as NormalizedValidity : "provisional";
}

export function normalizeRepresentation(value: unknown): NormalizedRepresentation {
  return (NORMALIZED_REPRESENTATION_VALUES as readonly string[]).includes(String(value)) ? String(value) as NormalizedRepresentation : "unknown";
}

export function normalizeSourceType(value: unknown): NormalizedKnowledgeSourceType {
  return (NORMALIZED_KNOWLEDGE_SOURCE_TYPE_VALUES as readonly string[]).includes(String(value)) ? String(value) as NormalizedKnowledgeSourceType : "unknown";
}

export function normalizeEvidenceRole(value: unknown): { role?: NormalizedEvidenceRole; warnings: string[] } {
  if ((NORMALIZED_EVIDENCE_ROLE_VALUES as readonly string[]).includes(String(value))) return { role: String(value) as NormalizedEvidenceRole, warnings: [] };
  if (value === "candidate_only") return { role: "hypothesis_generating", warnings: ["non_canonical_evidence_role_candidate_only_downgraded"] };
  return { role: undefined, warnings: ["unknown_evidence_role_downgraded"] };
}

function usesForRole(role: NormalizedEvidenceRole | undefined): EvidenceAllowedUse[] {
  if (role === "can_drive_recommendation") return ["context_reference", "candidate_generation", "recommendation_support", "safety_check", "audit"];
  if (role === "hypothesis_generating") return ["context_reference", "candidate_generation", "hypothesis_generation", "audit"];
  if (role === "feasibility_constraint") return ["context_reference", "safety_check", "audit"];
  return ["context_reference", "audit"];
}

function removeRecommendationSupport(uses: EvidenceAllowedUse[]): EvidenceAllowedUse[] {
  return uses.filter((use) => use !== "recommendation_support");
}

export function normalizeKnowledgePolicy(input: NormalizedKnowledgePolicyInput): NormalizedKnowledgePolicy {
  const warnings: string[] = [];
  const freshness = normalizeFreshness(input.freshness);
  const validity = normalizeValidity(input.validity ?? "active");
  const representation = normalizeRepresentation(input.representation);
  const sourceType = normalizeSourceType(input.source_type);
  const roleResult = normalizeEvidenceRole(input.evidence_role);
  warnings.push(...roleResult.warnings);

  let role = roleResult.role;
  if (sourceType === "literature" && role === "can_drive_recommendation") {
    role = "reference_only";
    warnings.push("literature_cannot_drive_recommendation_downgraded");
  }
  if (sourceType === "cohort_pattern" && role === "can_drive_recommendation") {
    role = "hypothesis_generating";
    warnings.push("cohort_pattern_cannot_drive_recommendation_downgraded");
  }

  let allowedUses = usesForRole(role);
  if ((representation === "document_rag" || representation === "unknown") && allowedUses.includes("recommendation_support")) {
    allowedUses = removeRecommendationSupport(allowedUses);
    warnings.push(representation === "document_rag" ? "document_rag_recommendation_support_removed" : "unknown_representation_recommendation_support_removed");
  }
  if (freshness.status !== "fresh") allowedUses = removeRecommendationSupport(allowedUses);

  const restrictions = input.use_restrictions;
  if (restrictions?.model_display === "metadata_only" || restrictions?.copyright_status === "metadata_only") {
    allowedUses = allowedUses.filter((use) => use === "context_reference" || use === "audit");
    warnings.push("metadata_only_source_limited_to_citation_summary");
  }
  if (restrictions?.copyright_status === "restricted") {
    allowedUses = removeRecommendationSupport(allowedUses);
    warnings.push("restricted_source_recommendation_support_removed");
  }
  if (Array.isArray(restrictions?.prohibited_tasks)) allowedUses = allowedUses.filter((use) => !restrictions.prohibited_tasks?.includes(use));
  if (Array.isArray(restrictions?.allowed_tasks)) allowedUses = allowedUses.filter((use) => restrictions.allowed_tasks?.includes(use));

  const hardBlocked = input.blocked === true || validity === "withdrawn" || validity === "retracted";
  const requiresReview = validity === "provisional" || freshness.status === "unknown";
  const visibility: Visibility = hardBlocked
    ? "blocked"
    : validity === "superseded" || freshness.status === "stale" || !role
      ? "audit_only"
      : "model_safe";

  return {
    visibility,
    evidence_role: role,
    source_type: sourceType,
    representation,
    freshness,
    validity,
    allowed_uses: hardBlocked ? [] : allowedUses,
    requires_review: requiresReview,
    warnings,
  };
}
