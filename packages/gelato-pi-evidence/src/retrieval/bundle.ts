import {
  CASE_EVENT_ALLOWED_USES_SCHEMA_VERSION_V1,
  CASE_EVENT_EVIDENCE_SCHEMA_VERSION_V1,
  EVIDENCE_BUNDLE_CONTAINER_SCHEMA_VERSION_V2,
  assertEvidenceBundleContainerV2,
  canonicalizeJsonV1,
  canonicalKnowledgeEvidenceIdV2,
  computeCaseEventCanonicalIdV1,
  computeCaseEventEvidenceItemDigestV1,
  type CanonicalCaseEventEvidenceV1,
  type EvidenceBundleContainerV2,
  type EvidenceBundleProjectionBindingV2,
  type StrictEvidenceBundleInputV1,
} from "@gelato/schemas";
import type { ClinicalEvent, EvidenceExclusionItem, EvidenceItem } from "../types.ts";
import { assertEvidenceBundleValid } from "../policy/validators.ts";
import { classifyEventPolicy } from "../policy/rules.ts";

function canonicalCaseRow(
  event: ClinicalEvent,
  disposition: "included" | "excluded",
  legacyIndex: number,
  sourceAuthority: "ehr_authoritative",
): CanonicalCaseEventEvidenceV1 {
  const policyStatus = classifyEventPolicy(event).policy_status;
  const canonicalId = computeCaseEventCanonicalIdV1({
    case_id: event.case_id,
    event_ref: event.event_ref,
    source_authority: sourceAuthority,
  });
  const body = {
    schema_version: CASE_EVENT_EVIDENCE_SCHEMA_VERSION_V1,
    canonical_id: canonicalId,
    branch: "case_events" as const,
    disposition,
    legacy_index: legacyIndex,
    case_id: event.case_id,
    event_ref: event.event_ref,
    source_authority: sourceAuthority,
    canonical_citation: `case_event/${sourceAuthority}/case:${event.case_id}/${event.event_ref}`,
    policy_status: policyStatus,
    allowed_uses: {
      schema_version: CASE_EVENT_ALLOWED_USES_SCHEMA_VERSION_V1,
      values: disposition === "included" && policyStatus === "model_facing"
        ? ["patient_context", "recommendation_support"] as const
        : [] as const,
    },
    original_event: event,
  };
  return { ...body, item_digest: computeCaseEventEvidenceItemDigestV1(body) };
}

function citationForKnowledge(row: StrictEvidenceBundleInputV1): string {
  if (row.citation.kind === "document_chunk") return `doc:${row.citation.doc_id}/${row.citation.chunk_id}`;
  if (row.citation.kind === "structured_entry") return `structured:${row.citation.namespace}/${row.citation.source_id}/${row.citation.entry_id}`;
  if (row.citation.kind === "governed_fixture") return `fixture:${row.citation.fixture_id}/${row.citation.entry_id}`;
  return `opaque:${row.citation.issuer}/${row.citation.namespace}/${row.citation.opaque_id}`;
}

function takeIndexByCitation(rows: readonly { citation: string }[], citation: string, used: Set<number>): number | undefined {
  const index = rows.findIndex((row, candidateIndex) => !used.has(candidateIndex) && row.citation === citation);
  if (index < 0) return undefined;
  used.add(index);
  return index;
}

export function buildBundle(args: {
  sourceAuthority: "ehr_authoritative";
  query: string;
  case_id?: string;
  caseItems: EvidenceItem[];
  caseIncludedEvents: ClinicalEvent[];
  knowledgeItems: EvidenceItem[];
  canonicalKnowledgeIncluded: StrictEvidenceBundleInputV1[];
  excludedItems: EvidenceExclusionItem[];
  caseExcludedEvents: ClinicalEvent[];
  canonicalKnowledgeExcluded: StrictEvidenceBundleInputV1[];
  warnings: string[];
}): EvidenceBundleContainerV2 {
  const items = [...args.caseItems, ...args.knowledgeItems].sort((a, b) => {
    const scoreDelta = (b.score ?? 0) - (a.score ?? 0);
    if (scoreDelta !== 0) return scoreDelta;
    return a.citation.localeCompare(b.citation);
  });
  const excludedItems = [...args.excludedItems].sort((a, b) =>
    a.citation.localeCompare(b.citation) || canonicalizeJsonV1(a).localeCompare(canonicalizeJsonV1(b))
  );
  const canonicalKnowledgeIncluded = [...args.canonicalKnowledgeIncluded].sort((a, b) =>
    canonicalKnowledgeEvidenceIdV2(a).localeCompare(canonicalKnowledgeEvidenceIdV2(b))
  );
  const canonicalKnowledgeExcluded = [...args.canonicalKnowledgeExcluded].sort((a, b) =>
    canonicalKnowledgeEvidenceIdV2(a).localeCompare(canonicalKnowledgeEvidenceIdV2(b))
  );
  const includedCaseByRef = new Map(args.caseIncludedEvents.map((event) => [event.event_ref, event]));
  const excludedCaseByRef = new Map(args.caseExcludedEvents.map((event) => [event.event_ref, event]));
  const includedKnowledgeCitations = canonicalKnowledgeIncluded.map((row) => ({ citation: citationForKnowledge(row) }));
  const excludedKnowledgeCitations = canonicalKnowledgeExcluded.map((row) => ({ citation: citationForKnowledge(row) }));
  const canonicalCaseIncluded: CanonicalCaseEventEvidenceV1[] = [];
  const canonicalCaseExcluded: CanonicalCaseEventEvidenceV1[] = [];
  const projection: EvidenceBundleProjectionBindingV2[] = [];
  const usedKnowledgeIncluded = new Set<number>();
  const usedKnowledgeExcluded = new Set<number>();

  items.forEach((item, index) => {
    if (item.source_type === "case_event" && item.event_ref) {
      const event = includedCaseByRef.get(item.event_ref);
      if (!event) throw new Error("case_event_source_lineage_missing");
      const row = canonicalCaseRow(event, "included", index, args.sourceAuthority);
      canonicalCaseIncluded.push(row);
      projection.push({ disposition: "included", index, branch: "case_events", canonical_id: row.canonical_id });
      return;
    }
    const canonicalIndex = takeIndexByCitation(includedKnowledgeCitations, item.citation, usedKnowledgeIncluded);
    if (canonicalIndex === undefined) throw new Error("knowledge_source_lineage_missing");
    projection.push({ disposition: "included", index, branch: "knowledge", canonical_id: canonicalKnowledgeEvidenceIdV2(canonicalKnowledgeIncluded[canonicalIndex]!) });
  });

  excludedItems.forEach((item, index) => {
    if (item.source_type === "case_event" && item.event_ref) {
      const event = excludedCaseByRef.get(item.event_ref);
      if (!event) throw new Error("case_event_excluded_source_lineage_missing");
      const row = canonicalCaseRow(event, "excluded", index, args.sourceAuthority);
      canonicalCaseExcluded.push(row);
      projection.push({ disposition: "excluded", index, branch: "case_events", canonical_id: row.canonical_id });
      return;
    }
    const canonicalIndex = takeIndexByCitation(excludedKnowledgeCitations, item.citation, usedKnowledgeExcluded);
    if (canonicalIndex === undefined) throw new Error("knowledge_excluded_source_lineage_missing");
    projection.push({ disposition: "excluded", index, branch: "knowledge", canonical_id: canonicalKnowledgeEvidenceIdV2(canonicalKnowledgeExcluded[canonicalIndex]!) });
  });

  const bundle: EvidenceBundleContainerV2 = {
    schema_version: EVIDENCE_BUNDLE_CONTAINER_SCHEMA_VERSION_V2,
    query: args.query,
    case_id: args.case_id ?? null,
    items,
    excluded_items: excludedItems,
    warnings: args.warnings,
    policy_summary: {
      case_item_count: args.caseItems.length,
      knowledge_item_count: args.knowledgeItems.length,
      excluded_item_count: args.excludedItems.length,
      citation_namespaces: ["case:", "doc:", "structured:", "fixture:", "opaque:", "audit:"],
      evidence_only: true,
      diagnosis_prediction_recommendation: false,
    },
    canonical: {
      knowledge: { included: canonicalKnowledgeIncluded, excluded: canonicalKnowledgeExcluded },
      case_events: { included: canonicalCaseIncluded, excluded: canonicalCaseExcluded },
    },
    projection,
  };
  assertEvidenceBundleValid(bundle as unknown as import("../types.ts").EvidenceBundle);
  assertEvidenceBundleContainerV2(bundle);
  return bundle;
}
