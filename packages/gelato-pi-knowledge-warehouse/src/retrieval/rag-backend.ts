import type { Region, SourceType } from "@gelato/schemas";

export interface KnowledgeRagSnippet {
  backend: "weknora" | "in_memory";
  source_id: string;
  knowledge_id: string;
  chunk_id: string;
  chunk_index?: number;
  content: string;
  score?: number;
  citation: string;
  provenance: {
    knowledge_title?: string;
    knowledge_filename?: string;
    knowledge_source?: string;
    metadata?: Record<string, unknown>;
  };
  evidence_role: "reference_only";
  representation: "document_rag";
  source_type?: SourceType;
  region?: Region;
  freshness?: {
    freshness_sla?: string;
    as_of?: string;
    storage_mode?: "stored_snapshot" | "on_demand_only" | "live_query";
    status?: string;
    is_stale?: boolean;
    [key: string]: unknown;
  };
  validity?: "active" | "superseded" | "retracted" | "withdrawn" | "blocked";
  blocked?: boolean;
}

export interface RagSearchRequest {
  query: string;
  source_type?: SourceType;
  region?: Region;
  source_ids?: string[];
  source_bindings?: RagSourceBinding[];
  top_k?: number;
}

export interface RagSourceBinding {
  source_id: string;
  source_type?: SourceType;
  region?: Region;
  knowledge_base_id?: string;
}

export interface RagSearchResult {
  snippets: KnowledgeRagSnippet[];
  excluded_items: Array<{ citation?: string; reason: string }>;
  warnings: string[];
}

export interface RagIngestRequest {
  source_id: string;
  document_id: string;
  text?: string;
  url?: string;
  path?: string;
  title?: string;
  metadata?: Record<string, unknown>;
}

export interface RagBackend {
  backendKind?: "weknora" | "in_memory";
  supportsControlledIngest?: boolean;
  search(request: RagSearchRequest): Promise<RagSearchResult>;
  ingest?(request: RagIngestRequest): Promise<{ document_id: string; status: "planned" | "queued" | "ready" | "failed"; warnings: string[] }>;
}
