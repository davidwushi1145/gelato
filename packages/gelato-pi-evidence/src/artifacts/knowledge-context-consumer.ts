import type {
  EvidenceAllowedUseV1,
  KnowledgeCitationV1,
  KnowledgeContextArtifactV1,
  Rfc3339UtcV1,
  StrictEvidenceBundleInputV1,
} from "@gelato/schemas";
import type {
  KnowledgeContextResolverV1,
  KnowledgeContextRuntimeContextV1 as CanonicalKnowledgeContextRuntimeContextV1,
  KnowledgeContextStoreResolveResultV1,
} from "@earendil-works/pi-agent-core/gelato";
import {
  EVIDENCE_ALLOWED_USES_V1,
  intersectAllowedUsesV1,
  validateKnowledgeContextArtifactV1,
  validateStrictEvidenceBundleInputV1,
} from "@gelato/schemas";
import type { EvidenceExclusionItem, EvidenceItem, KnowledgeContextEvidenceMetadata, PolicyStatus } from "../types.ts";

export type KnowledgeContextRuntimeContextV1 = CanonicalKnowledgeContextRuntimeContextV1;
export type TrustedKnowledgeContextResolveResultV1 = KnowledgeContextStoreResolveResultV1;
export type TrustedKnowledgeContextResolverV1 = KnowledgeContextResolverV1;

export type KnowledgeContextRuntimeContextProviderForEvidenceV1 = () => KnowledgeContextRuntimeContextV1 | Promise<KnowledgeContextRuntimeContextV1>;

export interface KnowledgeContextConversionOptions {
  evidenceAllowedUses?: EvidenceAllowedUseV1[];
  now?: Rfc3339UtcV1;
}

export type KnowledgeContextConsumerErrorCode =
  | "KNOWLEDGE_CONTEXT_REJECTED"
  | "KNOWLEDGE_CONTEXT_INCOMPATIBLE"
  | "KNOWLEDGE_CONTEXT_EMPTY";

export type KnowledgeContextConsumerResult =
  | {
      ok: true;
      items: EvidenceItem[];
      excluded_items: EvidenceExclusionItem[];
      warnings: string[];
      included_count: number;
      excluded_count: number;
      canonical_included: StrictEvidenceBundleInputV1[];
      canonical_excluded: StrictEvidenceBundleInputV1[];
    }
  | {
      ok: false;
      code: KnowledgeContextConsumerErrorCode;
      reason: string;
    };

const INCOMPATIBLE_VALIDATION_CODES = new Set([
  "invalid_schema_version",
  "invalid_policy_version",
  "invalid_retraction_policy_version",
  "invalid_stage",
]);

function validationFailureCode(errors: readonly { code: string }[]): KnowledgeContextConsumerErrorCode {
  return errors.some((error) => INCOMPATIBLE_VALIDATION_CODES.has(error.code))
    ? "KNOWLEDGE_CONTEXT_INCOMPATIBLE"
    : "KNOWLEDGE_CONTEXT_REJECTED";
}

export function mapResolverRejectCodeToEvidenceCode(code: string | undefined): "INVALID_KNOWLEDGE_CONTEXT_REF" | "KNOWLEDGE_CONTEXT_REJECTED" | "KNOWLEDGE_CONTEXT_INCOMPATIBLE" | "KNOWLEDGE_CONTEXT_INTERNAL_ERROR" {
  if (code === "ARTIFACT_REF_MALFORMED") return "INVALID_KNOWLEDGE_CONTEXT_REF";
  if (code === "ARTIFACT_SCHEMA_MISMATCH" || code === "ARTIFACT_POLICY_VERSION_MISMATCH") return "KNOWLEDGE_CONTEXT_INCOMPATIBLE";
  if (code === "ARTIFACT_INTERNAL_ERROR") return "KNOWLEDGE_CONTEXT_INTERNAL_ERROR";
  return "KNOWLEDGE_CONTEXT_REJECTED";
}

export function renderKnowledgeCitationV1(citation: KnowledgeCitationV1): string {
  if (citation.kind === "document_chunk") return `doc:${citation.doc_id}/${citation.chunk_id}`;
  if (citation.kind === "structured_entry") return `structured:${citation.namespace}/${citation.source_id}/${citation.entry_id}`;
  if (citation.kind === "governed_fixture") return `fixture:${citation.fixture_id}/${citation.entry_id}`;
  return `opaque:${citation.issuer}/${citation.namespace}/${citation.opaque_id}`;
}

function citationIdentity(citation: KnowledgeCitationV1): string {
  return renderKnowledgeCitationV1(citation);
}

function modelFacingAllowedUses(item: StrictEvidenceBundleInputV1, evidenceAllowedUses?: EvidenceAllowedUseV1[]): EvidenceAllowedUseV1[] {
  const runtimeAllowed = evidenceAllowedUses ?? [...EVIDENCE_ALLOWED_USES_V1];
  return intersectAllowedUsesV1(item.governance.allowed_uses, runtimeAllowed);
}

function exclusionForItem(item: StrictEvidenceBundleInputV1, reason: string, policyStatus: PolicyStatus = "audit_only"): EvidenceExclusionItem {
  return {
    source_type: "knowledge_context",
    policy_status: policyStatus,
    citation: renderKnowledgeCitationV1(item.citation),
    reason,
  };
}

function isUsableModelFacingItem(item: StrictEvidenceBundleInputV1, allowedUses: EvidenceAllowedUseV1[], freshnessStatus: KnowledgeContextEvidenceMetadata["freshness"]["status"]): boolean {
  if (item.governance.blocked) return false;
  if (item.governance.visibility !== "model_safe") return false;
  if (item.governance.policy_status === "blocked") return false;
  if (item.validity === "blocked" || item.validity === "retracted" || item.validity === "withdrawn" || item.validity === "superseded") return false;
  if (freshnessStatus !== "fresh") return false;
  return allowedUses.includes("context_reference");
}

function recordKindForPatientState(item: StrictEvidenceBundleInputV1): "document" | "claim" | "record" {
  if (item.source_type === "document" || item.source_type === "literature" || item.representation === "document_rag") return "document";
  if (item.source_type === "health_system_resource") return "record";
  return "claim";
}

function claimTypeForPatientState(item: StrictEvidenceBundleInputV1): string {
  if (item.source_type === "document" || item.source_type === "literature" || item.representation === "document_rag") return "reference_knowledge";
  if (item.source_type === "structured_rule") {
    return /(?:safety|risk|red[_ -]?flag|contraindication|warning)/i.test(`${item.entry_id} ${item.content}`)
      ? "safety_rule"
      : "classification_rule";
  }
  if (item.source_type === "regulatory_gate") return "regulatory_approval";
  if (item.source_type === "drug_label") return "drug_label_reference";
  if (item.source_type === "cohort_pattern") return "cohort_pattern";
  return "reference_knowledge";
}

function isoDurationToMs(value: string): number | undefined {
  const match = /^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(value);
  if (!match) return undefined;
  const [, weeks, days, hours, minutes, seconds] = match;
  if (!weeks && !days && !hours && !minutes && !seconds) return undefined;
  return (
    Number(weeks ?? 0) * 7 * 24 * 60 * 60 * 1000
    + Number(days ?? 0) * 24 * 60 * 60 * 1000
    + Number(hours ?? 0) * 60 * 60 * 1000
    + Number(minutes ?? 0) * 60 * 1000
    + Number(seconds ?? 0) * 1000
  );
}

function freshnessStatus(item: StrictEvidenceBundleInputV1, now: Rfc3339UtcV1 | undefined): KnowledgeContextEvidenceMetadata["freshness"]["status"] {
  if (!now) return "unknown";
  const asOfMs = Date.parse(item.freshness.as_of);
  const nowMs = Date.parse(now);
  const slaMs = isoDurationToMs(item.freshness.freshness_sla);
  if (!Number.isFinite(asOfMs) || !Number.isFinite(nowMs) || slaMs === undefined) return "unknown";
  if (asOfMs > nowMs) return "stale";
  return nowMs <= asOfMs + slaMs ? "fresh" : "stale";
}

function freshnessMetadata(item: StrictEvidenceBundleInputV1, now: Rfc3339UtcV1 | undefined): KnowledgeContextEvidenceMetadata["freshness"] {
  return {
    status: freshnessStatus(item, now),
    freshness_sla: item.freshness.freshness_sla,
    as_of: item.freshness.as_of,
    storage_mode: item.freshness.storage_mode,
  };
}

function toEvidenceItem(item: StrictEvidenceBundleInputV1, allowedUses: EvidenceAllowedUseV1[], freshness: KnowledgeContextEvidenceMetadata["freshness"], policyVersion?: string): EvidenceItem {
  const citation = renderKnowledgeCitationV1(item.citation);
  const metadata: KnowledgeContextEvidenceMetadata = {
    governed_source_type: item.source_type,
    trust_tier: item.trust_tier,
    freshness,
    visibility: item.governance.visibility,
    record_kind: recordKindForPatientState(item),
    claim_type: claimTypeForPatientState(item),
    privacy_class: item.privacy_class,
    policy_version: policyVersion,
    evidence_role: item.evidence_role,
    representation: item.representation,
    region: item.region,
    validity: item.validity,
    allowed_uses: allowedUses,
    governance_policy_status: item.governance.policy_status,
    governance_policy_codes: item.governance.policy_codes,
  };
  return {
    source_type: "knowledge_context",
    text: item.content,
    score: null,
    policy_status: "model_facing",
    citation,
    metadata,
  };
}

function conversionOptions(input?: EvidenceAllowedUseV1[] | KnowledgeContextConversionOptions): KnowledgeContextConversionOptions {
  return Array.isArray(input) ? { evidenceAllowedUses: input } : input ?? {};
}

export function convertKnowledgeContextArtifactToEvidence(artifact: unknown, optionsInput?: EvidenceAllowedUseV1[] | KnowledgeContextConversionOptions): KnowledgeContextConsumerResult {
  const options = conversionOptions(optionsInput);
  const artifactValidation = validateKnowledgeContextArtifactV1(artifact, options.now ? { now: options.now } : {});
  if (!artifactValidation.ok) {
    return {
      ok: false,
      code: validationFailureCode(artifactValidation.errors),
      reason: "knowledge context artifact failed strict v1 validation",
    };
  }

  const items: EvidenceItem[] = [];
  const excluded_items: EvidenceExclusionItem[] = [];
  const warnings = [...artifactValidation.value.warning_codes];
  const canonical_included: StrictEvidenceBundleInputV1[] = [];
  const canonical_excluded: StrictEvidenceBundleInputV1[] = [];
  const digestsByCitation = new Map<string, string>();
  const freshnessEvaluationTime = options.now;

  for (const item of artifactValidation.value.items) {
    const itemValidation = validateStrictEvidenceBundleInputV1(item);
    if (!itemValidation.ok) {
      return {
        ok: false,
        code: validationFailureCode(itemValidation.errors),
        reason: "knowledge context item failed strict v1 validation",
      };
    }

    const identity = citationIdentity(item.citation);
    const priorDigest = digestsByCitation.get(identity);
    if (priorDigest && priorDigest !== item.item_digest.value) {
      return {
        ok: false,
        code: "KNOWLEDGE_CONTEXT_REJECTED",
        reason: "knowledge context artifact has conflicting item digests for one citation identity",
      };
    }
    if (priorDigest === item.item_digest.value) continue;
    digestsByCitation.set(identity, item.item_digest.value);

    const allowedUses = modelFacingAllowedUses(item, options.evidenceAllowedUses);
    const freshness = freshnessMetadata(item, freshnessEvaluationTime);
    if (!isUsableModelFacingItem(item, allowedUses, freshness.status)) {
      const reason = freshness.status === "fresh" ? "governed knowledge item excluded by governance" : "governed knowledge item excluded by freshness";
      excluded_items.push(exclusionForItem(item, reason, item.governance.policy_status === "blocked" ? "blocked" : "audit_only"));
      canonical_excluded.push(item);
      continue;
    }
    items.push(toEvidenceItem(item, allowedUses, freshness, artifactValidation.value.policy_version));
    canonical_included.push(item);
  }

  if (artifactValidation.value.items.length > 0 && items.length === 0 && !warnings.includes("KNOWLEDGE_CONTEXT_ALL_ITEMS_EXCLUDED")) {
    warnings.push("KNOWLEDGE_CONTEXT_ALL_ITEMS_EXCLUDED");
  }

  return {
    ok: true,
    items,
    excluded_items,
    warnings,
    included_count: items.length,
    excluded_count: excluded_items.length,
    canonical_included,
    canonical_excluded,
  };
}
