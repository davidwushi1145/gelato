import { KNOWLEDGE_CONTEXT_REF_SCHEMA } from "./contracts/knowledge-context-ref.ts";

export const PolicyModeEnum = ["model_facing", "audit", "debug"] as const;

const Closed = { additionalProperties: false } as const;
const BoundedLimit = { type: "integer", minimum: 1, maximum: 100 } as const;
const Identifier = { type: "string", minLength: 1, maxLength: 160, pattern: "^[A-Za-z0-9_.:-]+$" } as const;
const Query = { type: "string", minLength: 1, maxLength: 2000 } as const;
export const KnowledgeContextRef = KNOWLEDGE_CONTEXT_REF_SCHEMA;
const PolicyModeProperty = { type: "string", enum: PolicyModeEnum, default: "model_facing" } as const;
const ControlledBackendProfile = { type: "string", enum: ["local_dev_index", "fixture_local", "test_controlled"] } as const;
const KnowledgeDocumentMetadata = {
  type: "object",
  properties: {
    source_url: { anyOf: [{ type: "string", maxLength: 500 }, { type: "null" }] },
    published_at: { anyOf: [{ type: "string", maxLength: 80 }, { type: "null" }] },
    accessed_at: { anyOf: [{ type: "string", maxLength: 80 }, { type: "null" }] },
    license: { anyOf: [{ type: "string", maxLength: 120 }, { type: "null" }] },
    jurisdiction: { anyOf: [{ type: "string", maxLength: 120 }, { type: "null" }] },
    language: { anyOf: [{ type: "string", maxLength: 40 }, { type: "null" }] },
    tags: { type: "array", items: { type: "string", maxLength: 80 }, maxItems: 50 },
  },
  ...Closed,
} as const;

export const ListCasesParams = {
  type: "object",
  properties: {
    pack_id: Identifier,
    split_public: { type: "boolean" },
    task_type: { anyOf: [Identifier, { type: "null" }] },
    limit: BoundedLimit,
  },
  ...Closed,
} as const;

export const LoadCaseParams = {
  type: "object",
  properties: {
    case_id: Identifier,
    include_timeline: { type: "boolean", default: true },
    include_semantics: { type: "boolean", default: true },
    policy_mode: PolicyModeProperty,
  },
  required: ["case_id"],
  ...Closed,
} as const;

export const GetCaseTimelineParams = {
  type: "object",
  properties: {
    case_id: Identifier,
    domains: { type: "array", items: Identifier, maxItems: 12 },
    policy_mode: PolicyModeProperty,
    max_events: BoundedLimit,
  },
  required: ["case_id"],
  ...Closed,
} as const;

export const SearchCaseEventsParams = {
  type: "object",
  properties: {
    case_id: Identifier,
    query: Query,
    domains: { type: "array", items: Identifier, maxItems: 12 },
    semantic_filters: { type: "array", items: Identifier, maxItems: 24 },
    policy_mode: PolicyModeProperty,
    top_k: BoundedLimit,
  },
  required: ["case_id", "query"],
  ...Closed,
} as const;

export const GetSemanticFeaturesParams = {
  type: "object",
  properties: {
    case_id: Identifier,
    domain: { type: "string", enum: ["medication"], default: "medication" },
    concept_system: { type: "string", enum: ["ATC"], default: "ATC" },
  },
  required: ["case_id"],
  ...Closed,
} as const;

export const PrepareKnowledgeIngestParams = {
  type: "object",
  properties: {
    collection_id: Identifier,
    documents: {
      type: "array",
      minItems: 1,
      maxItems: 50,
      items: {
        type: "object",
        properties: {
          path: { type: "string", maxLength: 500 },
          title: { type: "string", maxLength: 300 },
          text: { type: "string", maxLength: 100000 },
          doc_type: { type: "string", maxLength: 80 },
          source: { type: "string", minLength: 1, maxLength: 160 },
          version: { type: "string", maxLength: 80 },
          metadata: KnowledgeDocumentMetadata,
        },
        required: ["source"],
        additionalProperties: false,
      },
    },
    deidentify: { type: "boolean", default: true },
    dry_run: { type: "boolean", default: true },
  },
  required: ["collection_id", "documents"],
  ...Closed,
} as const;

export const UpsertKnowledgeCollectionParams = {
  type: "object",
  properties: {
    collection_id: Identifier,
    manifest_id: Identifier,
    backend_profile: ControlledBackendProfile,
    mode: { type: "string", enum: ["plan", "apply", "reconcile"], default: "plan" },
    idempotency_key: { type: "string", maxLength: 200 },
    reconcile: { type: "boolean", default: false },
  },
  required: ["collection_id", "manifest_id"],
  ...Closed,
} as const;

export const SearchKnowledgeEvidenceParams = {
  type: "object",
  properties: {
    query: Query,
    collection_ids: { type: "array", minItems: 1, maxItems: 20, items: Identifier },
    filters: {
      type: "object",
      properties: {
        doc_type: { type: "array", items: { type: "string", maxLength: 80 }, maxItems: 20 },
        source: { type: "array", items: { type: "string", maxLength: 160 }, maxItems: 20 },
        version: { type: "array", items: { type: "string", maxLength: 80 }, maxItems: 20 },
      },
      ...Closed,
    },
    top_k: BoundedLimit,
  },
  required: ["query", "collection_ids"],
  ...Closed,
} as const;

export const AuditEvidencePolicyParams = {
  type: "object",
  properties: {
    case_id: Identifier,
    evidence_items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          source_type: { type: "string", enum: ["case_event", "semantic_feature", "knowledge_chunk"] },
          case_id: { anyOf: [Identifier, { type: "null" }] },
          event_ref: { anyOf: [Identifier, { type: "null" }] },
          doc_id: { anyOf: [Identifier, { type: "null" }] },
          chunk_id: { anyOf: [Identifier, { type: "null" }] },
          text: { type: "string", maxLength: 100000 },
          score: { anyOf: [{ type: "number" }, { type: "null" }] },
          policy_status: { type: "string", enum: ["model_facing", "audit_only", "report_only", "blocked"] },
          citation: { type: "string", minLength: 1, maxLength: 500 },
          metadata: { type: "object", additionalProperties: false },
        },
        required: ["source_type", "text", "policy_status", "citation", "metadata"],
        ...Closed,
      },
      maxItems: 100,
    },
    policy_mode: PolicyModeProperty,
  },
  ...Closed,
} as const;

export const BuildEvidenceBundleParams = {
  type: "object",
  properties: {
    query: Query,
    case_id: Identifier,
    case_domains: { type: "array", items: Identifier, maxItems: 12 },
    knowledge_collection_ids: { type: "array", items: Identifier, maxItems: 20 },
    knowledge_context_ref: KnowledgeContextRef,
    request_strict_knowledge_context: { type: "boolean" },
    policy_mode: PolicyModeProperty,
    top_k_case: BoundedLimit,
    top_k_knowledge: BoundedLimit,
  },
  required: ["query"],
  ...Closed,
} as const;
