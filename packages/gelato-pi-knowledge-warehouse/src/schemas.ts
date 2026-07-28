// Closed JSON-Schema params for the 14 knowledge-warehouse tools (one `*Params` export per tool,
// kept in lock-step with KNOWLEDGE_WAREHOUSE_ACTIONS).
const Closed = { additionalProperties: false } as const;
const Identifier = { type: "string", minLength: 1, maxLength: 200, pattern: "^[A-Za-z0-9_.:-]+$" } as const;
const Query = { type: "string", minLength: 1, maxLength: 2000 } as const;
const BoundedLimit = { type: "integer", minimum: 1, maximum: 100 } as const;
const Mode = { type: "string", enum: ["plan", "apply"], default: "plan" } as const;
const BackendProfile = { type: "string", enum: ["fixture_local", "test_controlled", "weknora_controlled"] } as const;
const LiteratureBackendProfile = { type: "string", enum: ["fixture_local", "test_controlled", "weknora_controlled", "deepxiv_controlled"] } as const;
const RetractionBackendProfile = { type: "string", enum: ["fixture_local", "test_controlled", "weknora_controlled", "crossref_controlled"] } as const;
const WebContextBackendProfile = { type: "string", enum: ["fixture_local", "test_controlled", "weknora_controlled", "tavily_controlled"] } as const;
const Region = { type: "string", enum: ["global", "US", "CN", "EU", "other"], default: "global" } as const;
const SourceType = { type: "string", enum: ["literature", "cohort_pattern", "health_system_resource", "guideline", "drug_label", "regulatory_gate", "structured_rule", "document", "local_fixture"] } as const;
const Metadata = { type: "object", additionalProperties: true } as const;

export const RegisterSourceParams = {
  type: "object",
  properties: {
    source_id: Identifier,
    source_type: SourceType,
    region: Region,
    title: { type: "string", minLength: 1, maxLength: 300 },
    trust_tier: { type: "string", enum: ["authoritative", "curated", "local_fixture", "experimental"], default: "curated" },
    knowledge_base_id: { type: "string", maxLength: 200 },
    metadata: Metadata,
    mode: Mode,
    backend_profile: BackendProfile,
    idempotency_key: { type: "string", maxLength: 200 },
  },
  required: ["source_id", "source_type", "region", "title"],
  ...Closed,
} as const;

export const IngestDocumentParams = {
  type: "object",
  properties: {
    source_id: Identifier,
    document_id: Identifier,
    text: { type: "string", maxLength: 100000 },
    url: { type: "string", maxLength: 1000 },
    path: { type: "string", maxLength: 1000 },
    title: { type: "string", maxLength: 300 },
    metadata: Metadata,
    mode: Mode,
    backend_profile: BackendProfile,
    idempotency_key: { type: "string", maxLength: 200 },
  },
  required: ["source_id", "document_id"],
  ...Closed,
} as const;

export const ValidateEntryParams = {
  type: "object",
  properties: {
    entry: { type: "object", additionalProperties: true },
  },
  required: ["entry"],
  ...Closed,
} as const;

export const SearchDocumentRagParams = {
  type: "object",
  properties: {
    query: Query,
    source_type: SourceType,
    region: Region,
    source_ids: { type: "array", items: Identifier, maxItems: 20 },
    top_k: BoundedLimit,
  },
  required: ["query"],
  ...Closed,
} as const;

export const QueryStructuredRuleParams = {
  type: "object",
  properties: {
    rule_id: Identifier,
    topic: { type: "string", maxLength: 200 },
    region: Region,
  },
  ...Closed,
} as const;

export const GetGuidelineClaimsParams = {
  type: "object",
  properties: {
    topic: Query,
    region: Region,
    source_ids: { type: "array", items: Identifier, maxItems: 20 },
    top_k: BoundedLimit,
  },
  required: ["topic"],
  ...Closed,
} as const;

export const GetDrugLabelParams = {
  type: "object",
  properties: {
    drug: Query,
    region: Region,
    section: { type: "string", maxLength: 120 },
  },
  required: ["drug"],
  ...Closed,
} as const;

export const GetRegulatoryGateParams = {
  type: "object",
  properties: {
    intervention: Query,
    region: Region,
    gate_level: { type: "string", enum: ["Gate-1"], default: "Gate-1" },
  },
  required: ["intervention"],
  ...Closed,
} as const;

export const LiteratureSearchParams = {
  type: "object",
  properties: {
    query: Query,
    top_k: BoundedLimit,
    sources: { type: "array", items: { type: "string", enum: ["arxiv", "biorxiv", "medrxiv"] }, maxItems: 3 },
    backend_profile: LiteratureBackendProfile,
  },
  required: ["query"],
  ...Closed,
} as const;

export const RetractionCheckParams = {
  type: "object",
  properties: {
    identifiers: { type: "array", minItems: 1, maxItems: 50, items: { type: "string", minLength: 1, maxLength: 200 } },
    backend_profile: RetractionBackendProfile,
  },
  required: ["identifiers"],
  ...Closed,
} as const;

export const WebContextSearchParams = {
  type: "object",
  properties: {
    query: Query,
    top_k: BoundedLimit,
    include_domains: { type: "array", items: { type: "string", minLength: 1, maxLength: 253 }, maxItems: 50 },
    backend_profile: WebContextBackendProfile,
  },
  required: ["query"],
  ...Closed,
} as const;

export const GetCohortPatternParams = {
  type: "object",
  properties: {
    pattern_id: Identifier,
    cohort_size: { type: "integer", minimum: 0, maximum: 100000000 },
    k_anonymity_k: { type: "integer", minimum: 0, maximum: 100000000 },
    min_cohort_size_enforced: { type: "boolean" },
    backend_profile: BackendProfile,
  },
  required: ["pattern_id", "cohort_size", "k_anonymity_k", "min_cohort_size_enforced"],
  ...Closed,
} as const;

export const BuildContextParams = {
  type: "object",
  properties: {
    query: Query,
    rag_snippets: { type: "array", items: { type: "object", additionalProperties: true }, maxItems: 100 },
    structured_items: { type: "array", items: { type: "object", additionalProperties: true }, maxItems: 100 },
  },
  required: ["query"],
  ...Closed,
} as const;

export const AuditFreshnessParams = {
  type: "object",
  properties: {
    source_ids: { type: "array", items: Identifier, maxItems: 100 },
    include_blocked: { type: "boolean", default: false },
  },
  ...Closed,
} as const;
