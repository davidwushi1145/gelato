import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { EvidenceAllowedUseV1, EvidenceBundleInput, EvidenceGovernanceV1, KnowledgeCitationV1, KnowledgeRetractionStatusV1, KnowledgeWarehouseAction, PiKnowledgeEntry, Region, SourceType, StrictEvidenceBundleInputV1 } from "@gelato/schemas";
import { EVIDENCE_ALLOWED_USES_V1, KNOWLEDGE_CONTEXT_ARTIFACT_SCHEMA_VERSION_V1, KNOWLEDGE_CONTEXT_LIMITS_V1, KNOWLEDGE_WAREHOUSE_ACTIONS, computeKnowledgeContextItemDigestV1, isRfc3339UtcV1, runtimeToolName, validateStrictEvidenceBundleInputV1 } from "@gelato/schemas";
import {
  AuditFreshnessParams,
  BuildContextParams,
  GetCohortPatternParams,
  GetDrugLabelParams,
  GetGuidelineClaimsParams,
  GetRegulatoryGateParams,
  IngestDocumentParams,
  LiteratureSearchParams,
  QueryStructuredRuleParams,
  RegisterSourceParams,
  RetractionCheckParams,
  SearchDocumentRagParams,
  ValidateEntryParams,
  WebContextSearchParams,
} from "../schemas.ts";
import { assertApplyAllowed, assertNoLiveConfig } from "../policy/validators.ts";
import { MIN_K_ANONYMITY, isModelFacingKnowledgeItem, validateKnowledgeEntry } from "../hard-rules.ts";
import { makeKnowledgeWarehouseResult } from "../result.ts";
import type { KnowledgeWarehouseToolDetails } from "../types.ts";
import { KnowledgeFixtureStore, type SourceRecord } from "../stores/fixture-store.ts";
import { InMemoryRagBackend } from "../retrieval/in-memory-backend.ts";
import { WeKnoraClient, type WeKnoraTransport } from "../retrieval/weknora-client.ts";
import type { KnowledgeRagSnippet, RagBackend, RagSearchResult } from "../retrieval/rag-backend.ts";
import { resolveRagSourceBindings } from "../kb-mapping.ts";
import { FIXTURE_FRESHNESS_SLA, formatFreshnessDate, makeFixtureFreshness } from "../fixture-freshness.ts";
import { sha256Text } from "../redaction.ts";
import { resolveLiveBackend } from "../retrieval/resolve.ts";
import type { DeepxivLiteratureRecord } from "../retrieval/deepxiv-client.ts";
import type { TavilyWebRecord } from "../retrieval/tavily-client.ts";

const PARAMS_BY_ACTION = {
  register_source: RegisterSourceParams,
  ingest_document: IngestDocumentParams,
  validate_entry: ValidateEntryParams,
  search_document_rag: SearchDocumentRagParams,
  query_structured_rule: QueryStructuredRuleParams,
  get_guideline_claims: GetGuidelineClaimsParams,
  get_drug_label: GetDrugLabelParams,
  get_regulatory_gate: GetRegulatoryGateParams,
  literature_search: LiteratureSearchParams,
  retraction_check: RetractionCheckParams,
  web_context_search: WebContextSearchParams,
  get_cohort_pattern: GetCohortPatternParams,
  build_context: BuildContextParams,
  audit_freshness: AuditFreshnessParams,
} as const;

export interface KnowledgeWarehouseToolOptions {
  store?: KnowledgeFixtureStore;
  ragBackend?: RagBackend;
  env?: NodeJS.ProcessEnv;
  referenceDate?: Date;
  /** Test-only seam: inject a transport for the live literature/retraction/web-context clients. */
  transport?: WeKnoraTransport;
}

type AnyArgs = Record<string, any>;

type BundleAssemblyResult = {
  items: EvidenceBundleInput[];
  governed_items: StrictEvidenceBundleInputV1[];
  excluded_items: Array<{ citation?: string; entry_id?: string; reason: string }>;
};

type BundleAssemblyItem = {
  item: EvidenceBundleInput;
  validationPayload?: Record<string, unknown>;
};

function asArgs(args: unknown): AnyArgs {
  return (args ?? {}) as AnyArgs;
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function objectField(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function asRegion(value: unknown): Region {
  return typeof value === "string" && ["global", "US", "CN", "EU", "other"].includes(value) ? value as Region : "global";
}

function publicSource(source: SourceRecord) {
  return {
    source_id: source.source_id,
    source_type: source.source_type,
    region: source.region,
    title: source.title,
    trust_tier: source.trust_tier,
    metadata_summary: metadataSummary(source.metadata),
  };
}

function metadataSummary(metadata: Record<string, unknown> | undefined) {
  return {
    redacted: true,
    field_count: Object.keys(metadata ?? {}).length,
  };
}

function safeBundleProvenance(item: AnyArgs, citation: string): EvidenceBundleInput["provenance"] {
  const provenance = objectField(item.provenance);
  const sourceId = stringField(item.source_id) ?? stringField(provenance?.source_id);
  return {
    citation,
    ...(sourceId ? { source_id: sourceId } : {}),
  };
}

function safeBundleMetadata(item: AnyArgs): Record<string, unknown> {
  return metadataSummary(objectField(item.metadata));
}

function safeIdFrom(value: unknown, fallbackSeed: string): string {
  const raw = stringField(value) ?? fallbackSeed;
  const normalized = raw.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^[^A-Za-z0-9]/, "id_");
  const bounded = normalized.slice(0, KNOWLEDGE_CONTEXT_LIMITS_V1.maxCitationIdChars);
  return bounded.length > 0 ? bounded : `id_${sha256Text(fallbackSeed).slice("sha256:".length, "sha256:".length + 16)}`;
}

function rfc3339FromFreshnessDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value}T00:00:00Z`;
  if (isRfc3339UtcV1(value)) return value;
  return undefined;
}

function strictFreshness(value: unknown): EvidenceBundleInput["freshness"] | undefined {
  const freshness = objectField(value);
  const asOf = rfc3339FromFreshnessDate(freshness?.as_of);
  const freshnessSla = stringField(freshness?.freshness_sla);
  const storageMode = stringField(freshness?.storage_mode);
  if (!asOf || !freshnessSla || !storageMode) return undefined;
  return {
    freshness_sla: freshnessSla,
    as_of: asOf,
    storage_mode: storageMode as EvidenceBundleInput["freshness"]["storage_mode"],
  };
}

function derivedEntryId(item: AnyArgs): string | undefined {
  if (stringField(item.entry_id)) return item.entry_id;
  if (stringField(item.id)) return item.id;
  if (item.representation === "document_rag" && stringField(item.knowledge_id) && stringField(item.chunk_id)) {
    return `rag_${item.knowledge_id}_${item.chunk_id}`;
  }
  return undefined;
}

function hasExplicitEmptyGovernanceField(item: AnyArgs): boolean {
  return ["entry_id", "id", "knowledge_id", "chunk_id", "content", "text", "citation", "source_id", "source_type", "trust_tier", "privacy_class", "evidence_role", "representation", "region", "validity"]
    .some((field) => Object.prototype.hasOwnProperty.call(item, field) && item[field] === "");
}

function hasRequiredFields(item: AnyArgs, fields: string[]): boolean {
  return fields.every((field) => Object.prototype.hasOwnProperty.call(item, field) && item[field] !== undefined && item[field] !== null && item[field] !== "");
}

function recordKindForSourceType(sourceType: SourceType): PiKnowledgeEntry["record_kind"] {
  if (sourceType === "drug_label") return "label";
  if (sourceType === "regulatory_gate") return "gate";
  if (sourceType === "cohort_pattern") return "cohort_pattern";
  if (sourceType === "structured_rule") return "rule";
  if (sourceType === "document" || sourceType === "local_fixture") return "document";
  if (sourceType === "health_system_resource") return "source";
  return "claim";
}

function validationEntryForBundle(item: EvidenceBundleInput, payload: Record<string, unknown> = {}): PiKnowledgeEntry {
  const entry: PiKnowledgeEntry = {
    entry_id: item.entry_id,
    source_type: item.source_type,
    trust_tier: item.trust_tier,
    freshness: item.freshness,
    privacy_class: item.privacy_class,
    evidence_role: item.evidence_role,
    record_kind: recordKindForSourceType(item.source_type),
    representation: item.representation,
    region: item.region,
    validity: item.validity,
    provenance: item.provenance,
    payload,
  };
  if (item.source_id) entry.source_id = item.source_id;
  return entry;
}

function citationForStrictItem(item: EvidenceBundleInput, raw: AnyArgs, inputKind: "structured" | "document_rag"): KnowledgeCitationV1 {
  const entryId = safeIdFrom(item.entry_id, "entry");
  const sourceId = safeIdFrom(item.source_id, `source_${entryId}`);
  if (inputKind === "document_rag" || item.representation === "document_rag") {
    return {
      kind: "document_chunk",
      namespace: "document_rag",
      doc_id: safeIdFrom(raw.knowledge_id ?? raw.doc_id ?? item.source_id, `doc_${entryId}`),
      chunk_id: safeIdFrom(raw.chunk_id ?? item.entry_id, `chunk_${entryId}`),
      source_id: sourceId,
    };
  }
  if (typeof item.citation === "string" && item.citation.startsWith("fixture:")) {
    return {
      kind: "governed_fixture",
      fixture_id: sourceId,
      entry_id: entryId,
      fixture_version: "v1",
    };
  }
  if (item.source_type === "guideline" || item.source_type === "drug_label" || item.source_type === "structured_rule" || item.source_type === "regulatory_gate") {
    return {
      kind: "structured_entry",
      namespace: item.source_type === "drug_label" ? "drug_label" : item.source_type === "guideline" ? "guideline" : "clinical_rule",
      source_id: sourceId,
      entry_id: entryId,
      version: "v1",
    };
  }
  return {
    kind: "opaque",
    issuer: "pi-knowledge-warehouse",
    namespace: "warehouse-entry",
    opaque_id: entryId,
  };
}

function retractionStatusFromItem(item: EvidenceBundleInput, raw: AnyArgs): KnowledgeRetractionStatusV1 {
  const rawStatus = stringField(raw.retraction_status);
  if (rawStatus === "none_found" || rawStatus === "unknown" || rawStatus === "retracted" || rawStatus === "withdrawn" || rawStatus === "not_applicable") return rawStatus;
  if (item.validity === "retracted" || item.validity === "withdrawn") return item.validity;
  return "not_applicable";
}

function governanceForStrictItem(item: EvidenceBundleInput, raw: AnyArgs): EvidenceGovernanceV1 {
  const retractionStatus = retractionStatusFromItem(item, raw);
  const hardBlocked = raw.blocked === true || item.validity === "blocked" || item.validity === "retracted" || item.validity === "withdrawn" || retractionStatus === "retracted" || retractionStatus === "withdrawn";
  let allowedUses: EvidenceAllowedUseV1[] = item.evidence_role === "can_drive_recommendation"
    ? ["context_reference", "candidate_generation", "recommendation_support", "audit"]
    : item.evidence_role === "hypothesis_generating" || item.evidence_role === "candidate_only"
      ? ["context_reference", "hypothesis_generation", "candidate_generation", "audit"]
      : ["context_reference", "audit"];
  const policyCodes: EvidenceGovernanceV1["policy_codes"] = ["governance_checked"];
  let visibility: EvidenceGovernanceV1["visibility"] = "model_safe";

  if (item.evidence_role === "candidate_only") policyCodes.push("candidate_only_downgraded");
  if (item.representation === "document_rag" || item.source_type === "literature" || item.source_type === "document") {
    allowedUses = allowedUses.filter((use) => use !== "recommendation_support");
    policyCodes.push("document_reference_only");
  }
  if (retractionStatus === "none_found" || retractionStatus === "unknown") {
    allowedUses = allowedUses.filter((use) => use !== "recommendation_support");
    policyCodes.push("retraction_unknown_unverified");
    visibility = "audit_only";
  }
  if (hardBlocked) {
    allowedUses = [];
    visibility = "excluded";
    policyCodes.push(retractionStatus === "retracted" || retractionStatus === "withdrawn" ? "blocked_by_retraction" : "blocked_by_policy");
  }
  const uniqueAllowed = EVIDENCE_ALLOWED_USES_V1.filter((use) => allowedUses.includes(use));
  return {
    blocked: hardBlocked,
    visibility,
    verification_status: retractionStatus === "none_found" || retractionStatus === "unknown" ? "unverified" : retractionStatus === "not_applicable" ? "not_applicable" : "unverified",
    retraction_status: retractionStatus,
    allowed_uses: uniqueAllowed,
    policy_status: hardBlocked ? "blocked" : policyCodes.length > 1 || visibility !== "model_safe" ? "downgraded" : "allowed",
    policy_codes: [...new Set(policyCodes)],
  };
}

function toStrictBundleInput(item: EvidenceBundleInput, raw: AnyArgs, inputKind: "structured" | "document_rag"): StrictEvidenceBundleInputV1 | undefined {
  const freshness = strictFreshness(item.freshness);
  if (!freshness) return undefined;
  const entryId = safeIdFrom(item.entry_id, "entry");
  const body = {
    entry_id: entryId,
    source_id: safeIdFrom(item.source_id, `source_${entryId}`),
    source_type: item.source_type,
    trust_tier: item.trust_tier,
    freshness,
    privacy_class: item.privacy_class,
    evidence_role: item.evidence_role,
    representation: item.representation,
    region: item.region,
    validity: item.validity,
    citation: citationForStrictItem(item, raw, inputKind),
    content: item.content,
    governance: governanceForStrictItem(item, raw),
  };
  const governedItem = { ...body, item_digest: computeKnowledgeContextItemDigestV1(body) };
  return validateStrictEvidenceBundleInputV1(governedItem).ok ? governedItem : undefined;
}

function integerField(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function booleanField(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function cohortPrivacyValidationPayload(item: AnyArgs): Record<string, unknown> | undefined {
  if (item.privacy_class !== "phi_derived") return undefined;
  const payload = objectField(item.payload);
  const metadata = objectField(item.metadata);
  const kAnonymity = integerField(item.k_anonymity_k) ?? integerField(payload?.k_anonymity_k) ?? integerField(metadata?.k_anonymity_k);
  const minCohortEnforced = booleanField(item.min_cohort_size_enforced) ?? booleanField(payload?.min_cohort_size_enforced) ?? booleanField(metadata?.min_cohort_size_enforced);
  return kAnonymity === undefined && minCohortEnforced === undefined
    ? undefined
    : {
        ...(kAnonymity !== undefined ? { k_anonymity_k: kAnonymity } : {}),
        ...(minCohortEnforced !== undefined ? { min_cohort_size_enforced: minCohortEnforced } : {}),
      };
}

function toRagBundleInput(item: AnyArgs, referenceDate?: Date): BundleAssemblyItem | undefined {
  if (hasExplicitEmptyGovernanceField(item)) return undefined;
  if (!hasRequiredFields(item, ["source_id", "source_type", "region", "freshness", "validity"])) return undefined;
  if (!isModelFacingKnowledgeItem(item, referenceDate)) return undefined;
  const content = stringField(item.content) ?? stringField(item.text);
  const entryId = derivedEntryId(item);
  const citation = stringField(item.citation);
  if (!content || !entryId || !citation) return undefined;
  const bundle: EvidenceBundleInput = {
    entry_id: entryId,
    source_id: stringField(item.source_id),
    source_type: item.source_type,
    trust_tier: item.backend === "in_memory" ? "local_fixture" : "curated",
    freshness: item.freshness,
    privacy_class: "public",
    evidence_role: "reference_only",
    representation: "document_rag",
    region: item.region,
    validity: item.validity,
    citation,
    content,
    provenance: safeBundleProvenance(item, citation),
    score: typeof item.score === "number" && Number.isFinite(item.score) ? item.score : null,
    metadata: safeBundleMetadata(item),
  };
  return { item: bundle };
}

function toStructuredBundleInput(item: AnyArgs, referenceDate?: Date): BundleAssemblyItem | undefined {
  if (hasExplicitEmptyGovernanceField(item)) return undefined;
  if (!hasRequiredFields(item, ["source_id", "source_type", "trust_tier", "privacy_class", "evidence_role", "representation", "region", "validity", "freshness"])) return undefined;
  if (!isModelFacingKnowledgeItem(item, referenceDate)) return undefined;
  const content = stringField(item.content) ?? stringField(item.text);
  const entryId = derivedEntryId(item);
  const citation = stringField(item.citation);
  if (!content || !entryId || !citation) return undefined;
  const bundle: EvidenceBundleInput = {
    entry_id: entryId,
    source_id: stringField(item.source_id),
    source_type: item.source_type,
    trust_tier: item.trust_tier,
    freshness: item.freshness,
    privacy_class: item.privacy_class,
    evidence_role: item.evidence_role,
    representation: item.representation,
    region: item.region,
    validity: item.validity,
    citation,
    content,
    provenance: safeBundleProvenance(item, citation),
    score: typeof item.score === "number" && Number.isFinite(item.score) ? item.score : null,
    metadata: safeBundleMetadata(item),
  };
  return { item: bundle, validationPayload: cohortPrivacyValidationPayload(item) };
}

function assembleBundleInputs(rawItems: AnyArgs[], inputKind: "structured" | "document_rag", referenceDate?: Date): BundleAssemblyResult {
  const items: EvidenceBundleInput[] = [];
  const governed_items: StrictEvidenceBundleInputV1[] = [];
  const excluded_items: BundleAssemblyResult["excluded_items"] = [];
  for (const raw of rawItems) {
    const rawRetractionStatus = stringField(raw.retraction_status);
    if (rawRetractionStatus === "retracted" || rawRetractionStatus === "withdrawn") {
      excluded_items.push({ citation: stringField(raw.citation), entry_id: stringField(raw.entry_id) ?? stringField(raw.id), reason: "item excluded by retraction governance" });
      continue;
    }
    const bundle = inputKind === "document_rag" ? toRagBundleInput(raw, referenceDate) : toStructuredBundleInput(raw, referenceDate);
    if (!bundle) {
      excluded_items.push({ citation: stringField(raw.citation), entry_id: stringField(raw.entry_id) ?? stringField(raw.id), reason: "item failed model-facing governance checks" });
      continue;
    }
    const validation = validateKnowledgeEntry(validationEntryForBundle(bundle.item, bundle.validationPayload));
    if (!validation.valid) {
      excluded_items.push({ citation: bundle.item.citation, entry_id: bundle.item.entry_id, reason: "item failed knowledge-entry validation" });
      continue;
    }
    const governedItem = toStrictBundleInput(bundle.item, raw, inputKind);
    if (!governedItem) {
      excluded_items.push({ citation: bundle.item.citation, entry_id: bundle.item.entry_id, reason: "item failed strict governed context validation" });
      continue;
    }
    items.push(bundle.item);
    governed_items.push(governedItem);
  }
  return { items, governed_items, excluded_items };
}

function filterBackendSnippets(result: RagSearchResult, referenceDate?: Date): RagSearchResult {
  const snippets: KnowledgeRagSnippet[] = [];
  const excluded_items = [...result.excluded_items];
  for (const snippet of result.snippets) {
    if (!isModelFacingKnowledgeItem(snippet, referenceDate)) {
      excluded_items.push({ citation: snippet.citation, reason: "excluded by model-facing governance filter" });
    } else {
      snippets.push(snippet);
    }
  }
  return { snippets, excluded_items, warnings: result.warnings };
}

function fixtureLiterature(query: string, referenceDate?: Date): EvidenceBundleInput {
  return {
    entry_id: "kw_literature_fixture_001",
    source_id: "source_literature_fixture",
    source_type: "literature",
    trust_tier: "local_fixture",
    freshness: makeFixtureFreshness(referenceDate),
    privacy_class: "public",
    evidence_role: "reference_only",
    representation: "structured",
    region: "global",
    validity: "active",
    citation: "literature:fixture/001",
    content: `Reference-only literature fixture for ${query}`,
    provenance: { source_id: "source_literature_fixture", citation: "literature:fixture/001" },
    metadata: { fixture: true },
  };
}

export function liveLiteratureItem(record: DeepxivLiteratureRecord): Record<string, unknown> {
  const citation = record.doi ? `doi:${record.doi}` : `${record.source}:${record.id}`;
  return {
    entry_id: `kw_literature_${record.source}_${record.id}`,
    source_id: `source_literature_${record.source}`,
    source_type: "literature",
    // Non-peer-reviewed preprints (arxiv/biorxiv/medrxiv) are experimental; reference_only already caps usage.
    trust_tier: "experimental",
    privacy_class: "public",
    evidence_role: "reference_only",
    representation: "structured",
    region: "global",
    validity: "active",
    freshness: record.freshness,
    citation,
    title: record.title,
    authors: record.authors,
    abstract: record.abstract,
    // The abstract IS the model-safe, reference-only content build_context's structured path consumes
    // (abstract-depth only — never full-text/raw body).
    content: record.abstract,
    [`${record.source}_id`]: record.id,
    ...(record.doi ? { doi: record.doi } : {}),
    ...(typeof record.score === "number" ? { score: record.score } : {}),
    ...(typeof record.citation_count === "number" ? { citation_count: record.citation_count } : {}),
    provenance: { source_id: `source_literature_${record.source}`, citation },
  };
}

export function liveWebContextItem(record: TavilyWebRecord, asOf: string): Record<string, unknown> {
  const citation = record.url;
  return {
    entry_id: `kw_web_context_${sha256Text(record.url).slice(0, 16)}`,
    source_id: "source_web_context",
    source_type: "document",
    privacy_class: "public",
    evidence_role: "reference_only",
    representation: "document_rag",
    region: "global",
    validity: "active",
    freshness: { storage_mode: "live_query", as_of: asOf, freshness_sla: FIXTURE_FRESHNESS_SLA },
    citation,
    title: record.title,
    content: record.content,
    ...(typeof record.score === "number" ? { score: record.score } : {}),
    provenance: { source_id: "source_web_context", citation },
  };
}

function fixtureWebContext(query: string, referenceDate?: Date): Record<string, unknown> {
  const citation = "web_context:fixture/001";
  return {
    entry_id: "kw_web_context_fixture_001",
    source_id: "source_web_context_fixture",
    source_type: "document",
    privacy_class: "public",
    evidence_role: "reference_only",
    representation: "document_rag",
    region: "global",
    validity: "active",
    freshness: makeFixtureFreshness(referenceDate),
    citation,
    title: `Reference-only web context fixture for ${query}`,
    content: `Reference-only web context fixture snippet for ${query}`,
    provenance: { source_id: "source_web_context_fixture", citation },
  };
}

function fixtureCohort(patternId: string, args: AnyArgs, referenceDate?: Date): EvidenceBundleInput {
  return {
    entry_id: patternId,
    source_id: "source_cohort_fixture",
    source_type: "cohort_pattern",
    trust_tier: "local_fixture",
    freshness: { ...makeFixtureFreshness(referenceDate), storage_mode: "on_demand_only" },
    privacy_class: "phi_derived",
    evidence_role: "hypothesis_generating",
    representation: "structured",
    region: "global",
    validity: "active",
    citation: `cohort:fixture/${patternId}`,
    content: `Hypothesis-generating cohort pattern ${patternId}`,
    provenance: { source_id: "source_cohort_fixture", citation: `cohort:fixture/${patternId}` },
    metadata: {
      cohort_size: args.cohort_size,
      k_anonymity_k: args.k_anonymity_k,
      min_cohort_size_enforced: args.min_cohort_size_enforced,
    },
  };
}

function readGelatoProcessEnv(env: NodeJS.ProcessEnv, currentName: string, legacyName: string): string | undefined {
  const current = env[currentName];
  if (current) return current;
  const legacy = env[legacyName];
  if (legacy) process.emitWarning(`${legacyName} is deprecated; use ${currentName}.`, { code: "GELATO_LEGACY_ENV" });
  return legacy;
}

function defaultRagBackend(env: NodeJS.ProcessEnv = process.env, referenceDate?: Date): RagBackend {
  const backend = readGelatoProcessEnv(env, "GELATO_KW_RAG_BACKEND", "ONCOLOOP_KW_RAG_BACKEND");
  return backend === "weknora"
    ? new WeKnoraClient({
        baseUrl: readGelatoProcessEnv(env, "GELATO_WEKNORA_BASE_URL", "ONCOLOOP_WEKNORA_BASE_URL"),
        apiKey: readGelatoProcessEnv(env, "GELATO_WEKNORA_API_KEY", "ONCOLOOP_WEKNORA_API_KEY"),
        defaultKnowledgeBaseId: readGelatoProcessEnv(env, "GELATO_WEKNORA_DEFAULT_KB_ID", "ONCOLOOP_WEKNORA_DEFAULT_KB_ID"),
        allowAmbientEnv: false,
        requestIdPrefix: readGelatoProcessEnv(env, "GELATO_WEKNORA_REQUEST_ID_PREFIX", "ONCOLOOP_WEKNORA_REQUEST_ID_PREFIX"),
        timeoutMs: (() => {
          const raw = readGelatoProcessEnv(env, "GELATO_WEKNORA_TIMEOUT_MS", "ONCOLOOP_WEKNORA_TIMEOUT_MS");
          return raw ? Number(raw) : undefined;
        })(),
        referenceDate,
      })
    : new InMemoryRagBackend(undefined, { referenceDate });
}

function backendWarning(_error: unknown): string {
  return "governed backend unavailable";
}

function hasGovernedBackendUnavailableWarning(warnings: string[] = []): boolean {
  return warnings.some((warning) => /configuration unavailable|retrieval unavailable|not available|failed with HTTP|malformed data|unavailable response|required for governed retrieval|No default governed retrieval source/i.test(warning));
}

function hasExplicitRagScope(args: AnyArgs): boolean {
  return (Array.isArray(args.source_ids) && args.source_ids.length > 0) || stringField(args.source_type) !== undefined || stringField(args.region) !== undefined;
}

function blockedByPolicy(toolName: string, error: unknown) {
  return makeKnowledgeWarehouseResult(toolName, "blocked", "Knowledge warehouse policy blocked the tool call.", {
    reason: error instanceof Error ? error.message : "Knowledge warehouse policy blocked tool call",
  }, ["knowledge-warehouse", "fail-closed"]);
}

export function createKnowledgeWarehouseTools(options: KnowledgeWarehouseToolOptions = {}): AgentTool<any, KnowledgeWarehouseToolDetails>[] {
  const referenceDate = options.referenceDate;
  const store = options.store ?? new KnowledgeFixtureStore({ referenceDate });
  const ragBackend = options.ragBackend ?? defaultRagBackend(options.env, referenceDate);

  const handlers: Record<KnowledgeWarehouseAction, (toolName: string, args: AnyArgs) => Promise<ReturnType<typeof makeKnowledgeWarehouseResult>>> = {
    register_source: async (toolName, args) => {
      try {
        assertNoLiveConfig(args);
        assertApplyAllowed(args, options.env);
      } catch (error) {
        return blockedByPolicy(toolName, error);
      }
      const source: SourceRecord = {
        source_id: args.source_id,
        source_type: args.source_type,
        region: asRegion(args.region),
        title: args.title,
        trust_tier: args.trust_tier ?? "curated",
        internal: stringField(args.knowledge_base_id) ? { knowledge_base_id: args.knowledge_base_id } : undefined,
        metadata: args.metadata ?? {},
      };
      const applied = (args.mode ?? "plan") === "apply";
      if (applied) store.registerSource(source);
      return makeKnowledgeWarehouseResult(toolName, applied ? "applied" : "planned", `${applied ? "Registered" : "Planned"} source ${source.source_id}.`, { source: publicSource(source), mode: args.mode ?? "plan" }, ["source-registry", "metadata-only"]);
    },
    ingest_document: async (toolName, args) => {
      try {
        assertNoLiveConfig(args);
        assertApplyAllowed(args, options.env);
      } catch (error) {
        return blockedByPolicy(toolName, error);
      }
      const mode = args.mode ?? "plan";
      let backend_result: unknown;
      if (mode === "apply" && args.backend_profile === "weknora_controlled") {
        if (ragBackend.backendKind !== "weknora" || ragBackend.supportsControlledIngest !== true || !ragBackend.ingest) {
          return makeKnowledgeWarehouseResult(toolName, "blocked", `Controlled ingest for document ${args.document_id} requires an enabled governed live backend.`, {
            source_id: args.source_id,
            document_id: args.document_id,
            mode,
            warnings: ["controlled_live_backend_required"],
            planned_actions: ["resolve_source", "prepare_document_metadata", "submit_to_configured_backend"],
            applied_actions: [],
          }, ["controlled-write", "fail-closed"]);
        }
        try {
          backend_result = await ragBackend.ingest({ source_id: args.source_id, document_id: args.document_id, text: args.text, url: args.url, path: args.path, title: args.title, metadata: args.metadata });
        } catch (error) {
          return makeKnowledgeWarehouseResult(toolName, "unavailable", `Ingest for document ${args.document_id} is unavailable under governed backend controls.`, {
            source_id: args.source_id,
            document_id: args.document_id,
            mode,
            warnings: [backendWarning(error)],
          }, ["controlled-write", "fail-closed"]);
        }
        const backendStatus = backend_result && typeof backend_result === "object" ? (backend_result as { status?: unknown }).status : undefined;
        const backendWarnings = Array.isArray((backend_result as { warnings?: unknown } | undefined)?.warnings) ? (backend_result as { warnings: unknown[] }).warnings.length : 0;
        if (backendStatus === "ready") {
          return makeKnowledgeWarehouseResult(toolName, "applied", `Committed governed ingest for document ${args.document_id}.`, {
            source_id: args.source_id,
            document_id: args.document_id,
            mode,
            backend_status: "ready",
            backend_warnings_count: backendWarnings,
            planned_actions: ["resolve_source", "prepare_document_metadata", "submit_to_configured_backend"],
            applied_actions: ["weknora_ingest_committed"],
          }, ["controlled-write", "committed"]);
        }
        if (backendStatus === "failed") {
          return makeKnowledgeWarehouseResult(toolName, "unavailable", `Ingest for document ${args.document_id} is unavailable under governed backend controls.`, {
            source_id: args.source_id,
            document_id: args.document_id,
            mode,
            backend_status: "failed",
            backend_warnings_count: backendWarnings,
            warnings: ["governed_backend_ingest_failed"],
          }, ["controlled-write", "fail-closed"]);
        }
        if (backendStatus === "queued" || backendStatus === "planned") {
          return makeKnowledgeWarehouseResult(toolName, "unavailable", `Ingest for document ${args.document_id} was not committed by the governed backend.`, {
            source_id: args.source_id,
            document_id: args.document_id,
            mode,
            backend_status: backendStatus,
            backend_warnings_count: backendWarnings,
            warnings: ["governed_backend_ingest_not_committed"],
            planned_actions: ["resolve_source", "prepare_document_metadata", "submit_to_configured_backend"],
            applied_actions: [],
          }, ["controlled-write", "fail-closed"]);
        }
        return makeKnowledgeWarehouseResult(toolName, "unavailable", `Ingest for document ${args.document_id} returned an unrecognized governed backend state.`, {
          source_id: args.source_id,
          document_id: args.document_id,
          mode,
          backend_status: typeof backendStatus === "string" ? backendStatus : "unknown",
          warnings: ["governed_backend_ingest_not_committed"],
          planned_actions: ["resolve_source", "prepare_document_metadata", "submit_to_configured_backend"],
          applied_actions: [],
        }, ["controlled-write", "fail-closed"]);
      }
      return makeKnowledgeWarehouseResult(toolName, mode === "apply" ? "applied" : "planned", `${mode} ingest for document ${args.document_id}.`, {
        source_id: args.source_id,
        document_id: args.document_id,
        title: args.title ?? null,
        mode,
        planned_actions: ["resolve_source", "prepare_document_metadata", "submit_to_configured_backend"],
        applied_actions: mode === "apply" ? ["fixture_ingest_recorded"] : [],
        backend_result,
      }, ["controlled-write", "idempotent"]);
    },
    validate_entry: async (toolName, args) => {
      const validation = validateKnowledgeEntry(args.entry);
      if (validation.valid && (args.entry as PiKnowledgeEntry).entry_id) store.upsertAuditEntrySummary(args.entry as PiKnowledgeEntry);
      return makeKnowledgeWarehouseResult(toolName, validation.valid ? "passed" : "blocked", validation.valid ? "Knowledge entry passed hard-rule validation." : "Knowledge entry failed hard-rule validation.", { ...validation }, ["hard-rules", "accept-and-flag-blocked"]);
    },
    search_document_rag: async (toolName, args) => {
      if (ragBackend.backendKind === "weknora" && !hasExplicitRagScope(args)) {
        return makeKnowledgeWarehouseResult(toolName, "unavailable", "Requested source scope is required for governed retrieval; RAG search failed closed.", {
          query: args.query,
          snippets: [],
          excluded_items: [],
          warnings: ["Requested source scope is required for governed retrieval"],
        }, ["rag", "source-registry", "fail-closed"]);
      }
      const sourceBindings = resolveRagSourceBindings(store.listSources(), {
        source_type: args.source_type,
        region: args.region,
        source_ids: args.source_ids,
      });
      if (!Array.isArray(args.source_ids) && (args.source_type || args.region) && sourceBindings.length === 0) {
        return makeKnowledgeWarehouseResult(toolName, "blocked", "Requested source scope is not registered for governed retrieval; RAG search failed closed.", {
          query: args.query,
          snippets: [],
          excluded_items: [],
          warnings: ["unregistered_source_scope"],
        }, ["rag", "source-registry", "fail-closed"]);
      }
      const missingSourceIds = Array.isArray(args.source_ids)
        ? args.source_ids.filter((source_id: string) => !sourceBindings.some((binding) => binding.source_id === source_id))
        : [];
      if (missingSourceIds.length > 0) {
        return makeKnowledgeWarehouseResult(toolName, "blocked", "One or more requested source_ids are not registered; RAG search failed closed.", {
          query: args.query,
          snippets: [],
          excluded_items: missingSourceIds.map((source_id: string) => ({ citation: source_id, reason: "source_id is not registered for RAG search" })),
          warnings: ["unregistered_source_ids"],
        }, ["rag", "source-registry", "fail-closed"]);
      }
      const unconfiguredSourceIds = sourceBindings
        .filter((binding) => !binding.knowledge_base_id)
        .map((binding) => binding.source_id);
      if (unconfiguredSourceIds.length > 0) {
        return makeKnowledgeWarehouseResult(toolName, "blocked", "One or more requested source registry entries are not available for governed retrieval; RAG search failed closed.", {
          query: args.query,
          snippets: [],
          excluded_items: unconfiguredSourceIds.map((source_id: string) => ({ citation: source_id, reason: "source_id is not available for governed retrieval" })),
          warnings: [Array.isArray(args.source_ids) ? "unavailable_source_ids" : "unavailable_source_scope"],
        }, ["rag", "source-registry", "fail-closed"]);
      }
      let result: RagSearchResult;
      try {
        result = await ragBackend.search({
          query: args.query,
          source_type: args.source_type,
          region: args.region,
          source_ids: args.source_ids,
          source_bindings: sourceBindings,
          top_k: args.top_k,
        });
      } catch (error) {
        return makeKnowledgeWarehouseResult(toolName, "unavailable", "Governed retrieval is unavailable; RAG search failed closed.", {
          query: args.query,
          snippets: [],
          excluded_items: [],
          warnings: [backendWarning(error)],
        }, ["rag", "fail-closed"]);
      }
      const filtered = filterBackendSnippets(result, referenceDate);
      const status = filtered.snippets.length === 0 && hasGovernedBackendUnavailableWarning(filtered.warnings) ? "unavailable" : "passed";
      return makeKnowledgeWarehouseResult(toolName, status, status === "unavailable" ? "Governed retrieval is unavailable; RAG search failed closed." : `Returned ${filtered.snippets.length} reference-only RAG snippet(s).`, {
        query: args.query,
        snippets: filtered.snippets,
        excluded_items: filtered.excluded_items,
        warnings: filtered.warnings,
      }, ["rag", "reference-only", "no-generated-answer"]);
    },
    query_structured_rule: async (toolName, args) => {
      const items = store.queryStructured(args.topic, asRegion(args.region));
      return makeKnowledgeWarehouseResult(toolName, "passed", `Returned ${items.length} structured rule fixture(s).`, { items }, ["structured", "fixture"]);
    },
    get_guideline_claims: async (toolName, args) => {
      const items = store.guidelineClaims(args.topic, asRegion(args.region));
      return makeKnowledgeWarehouseResult(toolName, "passed", `Returned ${items.length} guideline claim fixture(s).`, { items }, ["structured", "fixture", "guideline"]);
    },
    get_drug_label: async (toolName, args) => {
      const items = store.drugLabel(args.drug, asRegion(args.region));
      return makeKnowledgeWarehouseResult(toolName, "passed", `Returned ${items.length} drug label fixture(s).`, { label: items[0], items }, ["structured", "fixture", "drug-label"]);
    },
    get_regulatory_gate: async (toolName, args) => {
      const items = store.regulatoryGate(args.intervention, asRegion(args.region));
      return makeKnowledgeWarehouseResult(toolName, "passed", `Returned Gate-1 regulatory fixture for ${args.intervention}.`, { gate_level: "Gate-1", items }, ["structured", "fixture", "gate-1"]);
    },
    literature_search: async (toolName, args) => {
      const resolution = resolveLiveBackend("literature_search", args.backend_profile, options.env, referenceDate, options.transport);
      if (resolution.kind === "unavailable") {
        return makeKnowledgeWarehouseResult(toolName, "unavailable", "Governed live literature search is unavailable.", { items: [], warnings: ["governed_backend_unavailable"] }, ["literature", "fail-closed"]);
      }
      if (resolution.kind === "literature") {
        const result = await resolution.client.search(args.query, { top_k: args.top_k, sources: args.sources });
        const mapped = result.records.map(liveLiteratureItem);
        // Emit-time governance: enforce the model-facing filter at the tool boundary (per tool docs).
        const items = mapped.filter((item) => isModelFacingKnowledgeItem(item, referenceDate));
        const droppedCount = mapped.length - items.length;
        const warnings = [...result.warnings, ...(droppedCount > 0 ? ["dropped_non_model_facing_items"] : [])];
        const status = items.length === 0 && warnings.length > 0 ? "unavailable" : "passed";
        return makeKnowledgeWarehouseResult(toolName, status, status === "unavailable" ? "Governed live literature search is unavailable." : `Returned ${items.length} reference-only literature item(s).`, { items, ...(warnings.length > 0 ? { warnings } : {}) }, ["literature", "reference-only", "live-query"]);
      }
      const item = fixtureLiterature(args.query, referenceDate);
      return makeKnowledgeWarehouseResult(toolName, "passed", "Returned reference-only literature fixture.", { items: [item] }, ["literature", "reference-only", "fixture"]);
    },
    retraction_check: async (toolName, args) => {
      const resolution = resolveLiveBackend("retraction_check", args.backend_profile, options.env, referenceDate, options.transport);
      if (resolution.kind === "unavailable") {
        return makeKnowledgeWarehouseResult(toolName, "unavailable", "Governed live retraction checking is unavailable.", { items: [], warnings: ["governed_backend_unavailable"] }, ["retraction", "fail-closed"]);
      }
      if (resolution.kind === "retraction") {
        const client = resolution.client;
        const checked = await client.checkRetractionBatch((args.identifiers ?? []) as string[]);
        const items = checked.map((result) => ({ identifier: result.identifier, retraction_status: result.retraction_status, evidence_role: "reference_only" as const }));
        const unknownIdentifiers = items.filter((item) => item.retraction_status === "unknown").map((item) => item.identifier);
        // Total provider outage (every identifier unverifiable) fails closed; a partial outage stays passed with a warning.
        if (items.length > 0 && unknownIdentifiers.length === items.length) {
          return makeKnowledgeWarehouseResult(toolName, "unavailable", "Governed live retraction checking is unavailable.", { items, warnings: ["retraction_status_unknown_for_all_identifiers"] }, ["retraction", "fail-closed"]);
        }
        const warnings = unknownIdentifiers.length > 0 ? [`retraction_status_unknown:${unknownIdentifiers.join(",")}`] : [];
        return makeKnowledgeWarehouseResult(toolName, "passed", `Returned ${items.length} reference-only retraction status record(s).`, { items, ...(warnings.length > 0 ? { warnings } : {}) }, ["retraction", "reference-only", "live-query"]);
      }
      const items = ((args.identifiers ?? []) as string[]).map((identifier) => ({ identifier, retraction_status: "none_found" as const, evidence_role: "reference_only" as const }));
      return makeKnowledgeWarehouseResult(toolName, "passed", `Returned ${items.length} reference-only retraction status fixture(s).`, { items }, ["retraction", "reference-only", "fixture"]);
    },
    web_context_search: async (toolName, args) => {
      const resolution = resolveLiveBackend("web_context_search", args.backend_profile, options.env, referenceDate, options.transport);
      if (resolution.kind === "unavailable") {
        return makeKnowledgeWarehouseResult(toolName, "unavailable", "Governed live web-context search is unavailable.", { items: [], warnings: ["governed_backend_unavailable"] }, ["web-context", "fail-closed"]);
      }
      if (resolution.kind === "web_context") {
        const result = await resolution.client.search(args.query, { include_domains: args.include_domains, top_k: args.top_k });
        const asOf = formatFreshnessDate(referenceDate ?? new Date());
        const mapped = result.records.map((record) => liveWebContextItem(record, asOf));
        // Emit-time governance: enforce the model-facing filter at the tool boundary (per tool docs).
        const items = mapped.filter((item) => isModelFacingKnowledgeItem(item, referenceDate));
        const droppedCount = mapped.length - items.length;
        const warnings = [...result.warnings, ...(droppedCount > 0 ? ["dropped_non_model_facing_items"] : [])];
        const status = items.length === 0 && warnings.length > 0 ? "unavailable" : "passed";
        return makeKnowledgeWarehouseResult(toolName, status, status === "unavailable" ? "Governed live web-context search is unavailable." : `Returned ${items.length} reference-only web-context item(s).`, { items, ...(warnings.length > 0 ? { warnings } : {}) }, ["web-context", "reference-only", "live-query"]);
      }
      const item = fixtureWebContext(args.query, referenceDate);
      return makeKnowledgeWarehouseResult(toolName, "passed", "Returned reference-only web-context fixture.", { items: [item] }, ["web-context", "reference-only", "fixture"]);
    },
    get_cohort_pattern: async (toolName, args) => {
      const weak = !Number.isSafeInteger(args.k_anonymity_k) || args.k_anonymity_k < MIN_K_ANONYMITY || args.min_cohort_size_enforced !== true || !Number.isSafeInteger(args.cohort_size) || args.cohort_size < MIN_K_ANONYMITY;
      // Cohort has NO live backend. Fail closed for any profile other than the fixture/test paths,
      // even when the closed schema is bypassed (e.g. a live string cast through `as any`).
      const cohortFixtureProfile = args.backend_profile === undefined || args.backend_profile === "fixture_local" || args.backend_profile === "test_controlled";
      if (!cohortFixtureProfile) {
        return makeKnowledgeWarehouseResult(toolName, "unavailable", "Live cohort pattern retrieval is disabled in MVP.", { items: [], warnings: ["no_live_cohort_pattern"] }, ["cohort", "fail-closed"]);
      }
      if (weak) {
        return makeKnowledgeWarehouseResult(toolName, "blocked", "Cohort pattern suppressed by privacy gate.", { items: [], min_k_anonymity: MIN_K_ANONYMITY, suppressed: true }, ["cohort", "privacy-gate", "fail-closed"]);
      }
      const item = fixtureCohort(args.pattern_id, args, referenceDate);
      return makeKnowledgeWarehouseResult(toolName, "passed", "Returned hypothesis-generating cohort pattern fixture.", { items: [item] }, ["cohort", "hypothesis-generating", "fixture"]);
    },
    build_context: async (toolName, args) => {
      const rawRag = ((args.rag_snippets ?? []) as AnyArgs[]).map((item) => ({ ...item, evidence_role: "reference_only", representation: "document_rag" }));
      const rag = assembleBundleInputs(rawRag, "document_rag", referenceDate);
      const structured = assembleBundleInputs((args.structured_items ?? []) as AnyArgs[], "structured", referenceDate);
      const items = [...rag.items, ...structured.items];
      const governed_items = [...rag.governed_items, ...structured.governed_items];
      const excluded_items = [...rag.excluded_items, ...structured.excluded_items];
      const providedCount = rawRag.length + ((args.structured_items ?? []) as AnyArgs[]).length;
      const status = providedCount > 0 && (items.length === 0 || excluded_items.length > 0) ? "blocked" : "passed";
      return makeKnowledgeWarehouseResult(toolName, status, `Assembled ${items.length} evidence bundle input item(s) without synthesizing claims.`, {
        items,
        governed_items,
        governance_contract: KNOWLEDGE_CONTEXT_ARTIFACT_SCHEMA_VERSION_V1,
        excluded_items,
        partitions: { rag: rag.items.length, structured: structured.items.length, governed_rag: rag.governed_items.length, governed_structured: structured.governed_items.length },
        ...(excluded_items.length > 0 ? { warnings: ["excluded_items_present"] } : {}),
      }, ["typed-assembler", "strict-governed-schema", "no-claim-synthesis"]);
    },
    audit_freshness: async (toolName, args) => {
      const requestedSourceIds = Array.isArray(args.source_ids) && args.source_ids.length > 0 ? args.source_ids : undefined;
      const sources = requestedSourceIds ? store.listSources().filter((source) => requestedSourceIds.includes(source.source_id)) : store.listSources();
      const entries = store.listEntries().filter((entry) => args.include_blocked || (entry.blocked !== true && entry.validity !== "blocked"));
      return makeKnowledgeWarehouseResult(toolName, "passed", `Audited ${sources.length} source(s) and ${entries.length} entr${entries.length === 1 ? "y" : "ies"}.`, { sources: sources.map(publicSource), entries }, ["audit", "freshness"]);
    },
  };

  return KNOWLEDGE_WAREHOUSE_ACTIONS.map((action) => {
    const name = runtimeToolName(action);
    return {
      name,
      label: `Knowledge warehouse ${action.replaceAll("_", " ")}`,
      description: "Gelato knowledge warehouse tool surface with fail-closed governance and audit-safe output.",
      parameters: PARAMS_BY_ACTION[action],
      executionMode: "sequential",
      execute: async (_id, argsUnknown) => handlers[action](name, asArgs(argsUnknown)),
    } satisfies AgentTool<any, KnowledgeWarehouseToolDetails>;
  });
}
