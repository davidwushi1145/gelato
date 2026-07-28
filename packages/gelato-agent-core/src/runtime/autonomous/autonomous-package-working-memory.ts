import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import {
  KNOWLEDGE_WAREHOUSE_PACKAGE_NAME,
  KNOWLEDGE_WAREHOUSE_POLICY_ID,
  redactForKnowledgeWarehouseSafety,
  retractionStatusToValidityPolicy,
} from "@gelato/pi-knowledge-warehouse";
import { KNOWLEDGE_CONTEXT_LIMITS_V1 } from "@gelato/schemas";

const AUXILIARY_ITEM_LIMIT = KNOWLEDGE_CONTEXT_LIMITS_V1.maxItems - 1;

const RAG_RESULT_TOOLS = new Set([
  "pi_knowledge_warehouse.search_document_rag",
  "pi_knowledge_warehouse.web_context_search",
]);

const STRUCTURED_RESULT_TOOLS = new Set([
  "pi_knowledge_warehouse.literature_search",
  "pi_knowledge_warehouse.query_structured_rule",
  "pi_knowledge_warehouse.get_guideline_claims",
  "pi_knowledge_warehouse.get_drug_label",
  "pi_knowledge_warehouse.get_regulatory_gate",
]);

const RETRACTION_TOOL = "pi_knowledge_warehouse.retraction_check";

type SafeKnowledgeItem = Readonly<Record<string, unknown>>;

export interface AutonomousKnowledgeWorkingMemorySnapshot {
  readonly rag_snippets: readonly SafeKnowledgeItem[];
  readonly structured_items: readonly SafeKnowledgeItem[];
}

export interface AutonomousTrustedKnowledgeBuildContextInput extends Readonly<Record<string, unknown>> {
  readonly query: string;
  readonly rag_snippets: readonly SafeKnowledgeItem[];
  readonly structured_items: readonly SafeKnowledgeItem[];
}

export interface AutonomousLegacyKnowledgeBuildContextInput extends Readonly<Record<string, unknown>> {
  readonly query: string;
  readonly structured_items: readonly SafeKnowledgeItem[];
}

interface RetainedItem {
  readonly partition: "rag" | "structured";
  value: Record<string, unknown>;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function string(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function safeFreshness(value: unknown): Record<string, unknown> | undefined {
  const source = record(value);
  if (source === undefined) return undefined;
  const storageMode = string(source.storage_mode);
  const asOf = string(source.as_of);
  const freshnessSla = string(source.freshness_sla);
  if (storageMode === undefined || asOf === undefined || freshnessSla === undefined) return undefined;
  return Object.freeze({ storage_mode: storageMode, as_of: asOf, freshness_sla: freshnessSla });
}

function safeItem(value: unknown): Record<string, unknown> | undefined {
  const redacted = record(redactForKnowledgeWarehouseSafety(value));
  if (redacted === undefined) return undefined;
  const entryId = string(redacted.entry_id);
  const citation = string(redacted.citation);
  const knowledgeId = string(redacted.knowledge_id);
  const chunkId = string(redacted.chunk_id);
  if (citation === undefined || (entryId === undefined && (knowledgeId === undefined || chunkId === undefined))) {
    return undefined;
  }
  const freshness = safeFreshness(redacted.freshness);
  if (freshness === undefined) return undefined;
  const retained: Record<string, unknown> = {
    ...(entryId === undefined ? {} : { entry_id: entryId }),
    ...(knowledgeId === undefined ? {} : { knowledge_id: knowledgeId }),
    ...(chunkId === undefined ? {} : { chunk_id: chunkId }),
    ...(string(redacted.source_id) === undefined ? {} : { source_id: string(redacted.source_id) }),
    ...(string(redacted.source_type) === undefined ? {} : { source_type: string(redacted.source_type) }),
    ...(string(redacted.trust_tier) === undefined ? {} : { trust_tier: string(redacted.trust_tier) }),
    freshness,
    ...(string(redacted.privacy_class) === undefined ? {} : { privacy_class: string(redacted.privacy_class) }),
    ...(string(redacted.evidence_role) === undefined ? {} : { evidence_role: string(redacted.evidence_role) }),
    ...(string(redacted.representation) === undefined ? {} : { representation: string(redacted.representation) }),
    ...(string(redacted.region) === undefined ? {} : { region: string(redacted.region) }),
    ...(string(redacted.validity) === undefined ? {} : { validity: string(redacted.validity) }),
    citation,
    ...(string(redacted.content) === undefined ? {} : { content: string(redacted.content) }),
    ...(typeof redacted.score === "number" && Number.isFinite(redacted.score) ? { score: redacted.score } : {}),
    ...(string(redacted.backend) === undefined ? {} : { backend: string(redacted.backend) }),
    ...(string(redacted.doi) === undefined ? {} : { doi: string(redacted.doi) }),
  };
  return retained;
}

function identityKeys(item: Record<string, unknown>): readonly string[] {
  const keys: string[] = [];
  const citation = string(item.citation);
  const entryId = string(item.entry_id);
  const knowledgeId = string(item.knowledge_id);
  const chunkId = string(item.chunk_id);
  if (citation !== undefined) keys.push(`citation:${citation.toLocaleLowerCase("en-US")}`);
  if (entryId !== undefined) keys.push(`entry:${entryId}`);
  if (knowledgeId !== undefined && chunkId !== undefined) keys.push(`chunk:${knowledgeId}:${chunkId}`);
  return keys;
}

function trustedSuccessfulDetails(
  runtimeName: string,
  result: AgentToolResult<unknown>,
): Record<string, unknown> | undefined {
  const details = record(result.details);
  if (details === undefined
    || details.policyId !== KNOWLEDGE_WAREHOUSE_POLICY_ID
    || details.packageName !== KNOWLEDGE_WAREHOUSE_PACKAGE_NAME
    || details.toolName !== runtimeName
    || details.status !== "passed") return undefined;
  return details;
}

function resultItems(runtimeName: string, details: Record<string, unknown>): readonly unknown[] {
  const candidate = runtimeName === "pi_knowledge_warehouse.search_document_rag"
    ? details.snippets
    : details.items;
  return Array.isArray(candidate) ? candidate : [];
}

function normalizedRetractionIdentifiers(item: Record<string, unknown>): Set<string> {
  const values = [string(item.citation), string(item.doi)].filter((value): value is string => value !== undefined);
  const identifiers = new Set<string>();
  for (const value of values) {
    const normalized = value.toLocaleLowerCase("en-US");
    identifiers.add(normalized);
    if (normalized.startsWith("doi:") && normalized.length > "doi:".length) {
      identifiers.add(normalized.slice("doi:".length));
    }
  }
  return identifiers;
}

function cloneItem(item: Record<string, unknown>): SafeKnowledgeItem {
  return Object.freeze(structuredClone(item));
}

export class AutonomousPackageKnowledgeWorkingMemory {
  private readonly retained: RetainedItem[] = [];
  private readonly identities = new Set<string>();

  get size(): number {
    return this.retained.length;
  }

  observePostHookResult(runtimeName: string, result: AgentToolResult<unknown>): void {
    const details = trustedSuccessfulDetails(runtimeName, result);
    if (details === undefined) return;
    if (runtimeName === RETRACTION_TOOL) {
      this.joinRetractions(resultItems(runtimeName, details));
      return;
    }
    const partition = RAG_RESULT_TOOLS.has(runtimeName)
      ? "rag"
      : STRUCTURED_RESULT_TOOLS.has(runtimeName) ? "structured" : undefined;
    if (partition === undefined) return;
    for (const candidate of resultItems(runtimeName, details)) {
      if (this.retained.length >= AUXILIARY_ITEM_LIMIT) break;
      const item = safeItem(candidate);
      if (item === undefined) continue;
      if (partition === "rag" && item.representation !== "document_rag") continue;
      if (runtimeName === "pi_knowledge_warehouse.literature_search") {
        item.evidence_role = "reference_only";
      }
      const keys = identityKeys(item);
      if (keys.length === 0 || keys.some((key) => this.identities.has(key))) continue;
      for (const key of keys) this.identities.add(key);
      this.retained.push({ partition, value: item });
    }
  }

  snapshot(): AutonomousKnowledgeWorkingMemorySnapshot {
    return Object.freeze({
      rag_snippets: Object.freeze(this.retained.filter((item) => item.partition === "rag").map((item) => cloneItem(item.value))),
      structured_items: Object.freeze(this.retained.filter((item) => item.partition === "structured").map((item) => cloneItem(item.value))),
    });
  }

  reset(): void {
    this.retained.length = 0;
    this.identities.clear();
  }

  private joinRetractions(rows: readonly unknown[]): void {
    for (const row of rows) {
      const source = record(row);
      const identifier = string(source?.identifier)?.toLocaleLowerCase("en-US");
      const status = string(source?.retraction_status);
      if (identifier === undefined
        || (status !== "none_found" && status !== "unknown" && status !== "retracted" && status !== "withdrawn")) continue;
      const match = this.retained.find((item) => item.partition === "structured"
        && item.value.source_type === "literature"
        && normalizedRetractionIdentifiers(item.value).has(identifier));
      if (match === undefined) continue;
      const policy = retractionStatusToValidityPolicy(status);
      match.value = {
        ...match.value,
        retraction_status: status,
        ...(policy.entryValidity === null ? {} : { validity: policy.entryValidity }),
      };
    }
  }
}

export function trustedKnowledgeBuildContextInput(
  query: string,
  baselineStructuredItem: Record<string, unknown>,
  memory: undefined,
): AutonomousLegacyKnowledgeBuildContextInput;
export function trustedKnowledgeBuildContextInput(
  query: string,
  baselineStructuredItem: Record<string, unknown>,
  memory: AutonomousKnowledgeWorkingMemorySnapshot,
): AutonomousTrustedKnowledgeBuildContextInput;
export function trustedKnowledgeBuildContextInput(
  query: string,
  baselineStructuredItem: Record<string, unknown>,
  memory: AutonomousKnowledgeWorkingMemorySnapshot | undefined,
): AutonomousLegacyKnowledgeBuildContextInput | AutonomousTrustedKnowledgeBuildContextInput;
export function trustedKnowledgeBuildContextInput(
  query: string,
  baselineStructuredItem: Record<string, unknown>,
  memory: AutonomousKnowledgeWorkingMemorySnapshot | undefined,
): AutonomousLegacyKnowledgeBuildContextInput | AutonomousTrustedKnowledgeBuildContextInput {
  const baseline = cloneItem(baselineStructuredItem);
  if (memory === undefined) {
    return Object.freeze({
      query,
      structured_items: Object.freeze([baseline]),
    });
  }
  const baselineKeys = new Set(identityKeys(baselineStructuredItem));
  const dedupedRag = memory.rag_snippets.filter((item) => !identityKeys(item as Record<string, unknown>).some((key) => baselineKeys.has(key)));
  const dedupedStructured = memory.structured_items.filter((item) => !identityKeys(item as Record<string, unknown>).some((key) => baselineKeys.has(key)));
  const remaining = AUXILIARY_ITEM_LIMIT;
  const rag = dedupedRag.slice(0, remaining);
  const structured = dedupedStructured.slice(0, Math.max(0, remaining - rag.length));
  return Object.freeze({
    query,
    rag_snippets: Object.freeze(rag.map((item) => cloneItem(item as Record<string, unknown>))),
    structured_items: Object.freeze([baseline, ...structured.map((item) => cloneItem(item as Record<string, unknown>))]),
  });
}

export const AUTONOMOUS_KNOWLEDGE_AUXILIARY_ITEM_LIMIT = AUXILIARY_ITEM_LIMIT;
