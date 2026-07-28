import type { KnowledgeRagSnippet, RagBackend, RagIngestRequest, RagSearchRequest, RagSearchResult } from "./rag-backend.ts";
import { isModelFacingKnowledgeItem } from "../hard-rules.ts";
import { makeFixtureFreshness } from "../fixture-freshness.ts";

export interface InMemoryRagBackendOptions {
  referenceDate?: Date;
}

function makeDefaultSnippets(referenceDate: Date): KnowledgeRagSnippet[] {
  return [{
    backend: "in_memory",
    source_id: "source_fixture_rag",
    knowledge_id: "knowledge_fixture_001",
    chunk_id: "chunk_001",
    chunk_index: 0,
    content: "Reference-only fixture RAG snippet for ONCOLOOP knowledge warehouse tests.",
    score: 0.75,
    citation: "doc:source_fixture_rag/knowledge_fixture_001/chunk_001",
    provenance: { knowledge_title: "Fixture knowledge", metadata: { fixture: true } },
    evidence_role: "reference_only",
    representation: "document_rag",
    source_type: "document",
    region: "global",
    freshness: makeFixtureFreshness(referenceDate) as KnowledgeRagSnippet["freshness"],
    validity: "active",
  }];
}

export class InMemoryRagBackend implements RagBackend {
  readonly backendKind = "in_memory" as const;
  readonly supportsControlledIngest = false;

  private readonly snippets: KnowledgeRagSnippet[];
  private readonly referenceDate: Date;

  constructor(snippets?: KnowledgeRagSnippet[], options: InMemoryRagBackendOptions = {}) {
    this.referenceDate = options.referenceDate ?? new Date();
    this.snippets = snippets ?? makeDefaultSnippets(this.referenceDate);
  }

  async search(request: RagSearchRequest): Promise<RagSearchResult> {
    const queryTerms = request.query.toLowerCase().split(/\s+/).filter(Boolean);
    const excluded_items: RagSearchResult["excluded_items"] = [];
    const filtered = this.snippets.filter((snippet) => {
      if (request.source_ids?.length && !request.source_ids.includes(snippet.source_id)) return false;
      if (request.source_type && snippet.source_type && snippet.source_type !== request.source_type) return false;
      if (request.region && snippet.region && snippet.region !== request.region) return false;
      const searchableText = [
        snippet.content,
        snippet.source_id,
        snippet.knowledge_id,
        snippet.chunk_id,
        snippet.provenance.knowledge_title,
        snippet.provenance.knowledge_filename,
        snippet.provenance.knowledge_source,
      ].filter(Boolean).join(" ").toLowerCase();
      if (!queryTerms.every((term) => searchableText.includes(term))) return false;
      if (!isModelFacingKnowledgeItem(snippet, this.referenceDate)) {
        excluded_items.push({ citation: snippet.citation, reason: "excluded by hard-rule model-facing filter" });
        return false;
      }
      return true;
    }).slice(0, request.top_k ?? 5);
    return { snippets: filtered, excluded_items, warnings: [] };
  }

  async ingest(request: RagIngestRequest): Promise<{ document_id: string; status: "planned" | "queued" | "ready" | "failed"; warnings: string[] }> {
    return { document_id: request.document_id, status: "ready", warnings: [] };
  }
}
