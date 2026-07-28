import type { Region, SourceType } from "@gelato/schemas";
import type { RagSourceBinding } from "./retrieval/rag-backend.ts";
import type { SourceRecord } from "./stores/fixture-store.ts";

export interface KnowledgeBaseMappingInput {
  source_type?: SourceType;
  region?: Region;
  source_ids?: string[];
}

export function sourceScopedKnowledgeBaseFilter(input: KnowledgeBaseMappingInput): { source_ids: string[]; region: Region; source_type?: SourceType } {
  return {
    source_ids: input.source_ids ?? [],
    region: input.region ?? "global",
    source_type: input.source_type,
  };
}

export function resolveRagSourceBindings(sources: SourceRecord[], input: KnowledgeBaseMappingInput): RagSourceBinding[] {
  const filter = sourceScopedKnowledgeBaseFilter(input);
  return sources
    .filter((source) => filter.source_ids.length === 0 || filter.source_ids.includes(source.source_id))
    .filter((source) => !filter.source_type || source.source_type === filter.source_type)
    .filter((source) => filter.region === "global" || source.region === "global" || source.region === filter.region)
    .map((source) => ({
      source_id: source.source_id,
      source_type: source.source_type,
      region: source.region,
      knowledge_base_id: source.internal?.knowledge_base_id,
    }));
}
