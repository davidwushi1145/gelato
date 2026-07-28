import http from "node:http";
import https from "node:https";
import type { KnowledgeRagSnippet, RagBackend, RagIngestRequest, RagSearchRequest, RagSearchResult, RagSourceBinding } from "./rag-backend.ts";
import { isFreshnessExpired, isModelFacingKnowledgeItem } from "../hard-rules.ts";
import { readGelatoEnv } from "./env.ts";

export interface TransportRequest {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export interface TransportResponse {
  status: number;
  body: string;
}

export interface WeKnoraTransport {
  request(request: TransportRequest): Promise<TransportResponse>;
}

export interface WeKnoraClientOptions {
  baseUrl?: string;
  apiKey?: string;
  defaultKnowledgeBaseId?: string;
  allowAmbientEnv?: boolean;
  timeoutMs?: number;
  requestIdPrefix?: string;
  transport?: WeKnoraTransport;
  referenceDate?: Date;
}

export function parseWeKnoraTimeoutMs(value: unknown, fallback = 30000): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : fallback;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export class NodeHttpTransport implements WeKnoraTransport {
  async request(request: TransportRequest): Promise<TransportResponse> {
    const target = new URL(request.url);
    const client = target.protocol === "https:" ? https : http;
    const timeoutMs = parseWeKnoraTimeoutMs(request.headers["X-Timeout-Ms"]);
    return await new Promise((resolve, reject) => {
      const req = client.request({
        method: request.method,
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        headers: request.headers,
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error("governed retrieval timeout")));
      req.on("error", reject);
      if (request.body) req.write(request.body);
      req.end();
    });
  }
}

export class WeKnoraClient implements RagBackend {
  readonly backendKind = "weknora" as const;
  readonly supportsControlledIngest = false;

  private readonly baseUrl?: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly requestIdPrefix?: string;
  private readonly transport: WeKnoraTransport;
  private readonly referenceDate?: Date;

  constructor(options: WeKnoraClientOptions = {}) {
    const ambient = options.allowAmbientEnv === false ? {} : process.env;
    this.baseUrl = options.baseUrl ?? readGelatoEnv(ambient, "GELATO_WEKNORA_BASE_URL", "ONCOLOOP_WEKNORA_BASE_URL");
    this.apiKey = options.apiKey ?? readGelatoEnv(ambient, "GELATO_WEKNORA_API_KEY", "ONCOLOOP_WEKNORA_API_KEY");
    this.timeoutMs = parseWeKnoraTimeoutMs(options.timeoutMs ?? readGelatoEnv(ambient, "GELATO_WEKNORA_TIMEOUT_MS", "ONCOLOOP_WEKNORA_TIMEOUT_MS"));
    this.requestIdPrefix = options.requestIdPrefix ?? readGelatoEnv(ambient, "GELATO_WEKNORA_REQUEST_ID_PREFIX", "ONCOLOOP_WEKNORA_REQUEST_ID_PREFIX");
    this.transport = options.transport ?? new NodeHttpTransport();
    this.referenceDate = options.referenceDate;
  }

  async search(request: RagSearchRequest): Promise<RagSearchResult> {
    const configError = this.configError();
    if (configError) return { snippets: [], excluded_items: [], warnings: [configError] };
    const scope = this.resolveSearchScope(request);
    if (scope.kbIds.length === 0) return { snippets: [], excluded_items: [], warnings: scope.warnings };
    const pathKbId = scope.kbIds[0];
    const body = JSON.stringify({
      query_text: request.query,
      match_count: request.top_k ?? 5,
      knowledge_base_ids: scope.kbIds,
      filters: {
        ...(request.source_ids?.length ? { source_ids: request.source_ids } : {}),
        ...(request.source_type ? { source_type: request.source_type } : {}),
        ...(request.region ? { region: request.region } : {}),
      },
      skip_context_enrichment: true,
    });
    let response: TransportResponse;
    try {
      response = await this.transport.request({
        method: "GET",
        url: `${this.normalizedBaseUrl()}/api/v1/knowledge-bases/${encodeURIComponent(pathKbId)}/hybrid-search`,
        headers: this.headers(body.length),
        body,
      });
    } catch {
      return { snippets: [], excluded_items: [], warnings: [...scope.warnings, "Governed retrieval unavailable"] };
    }
    if (response.status < 200 || response.status >= 300) {
      return { snippets: [], excluded_items: [], warnings: [...scope.warnings, `Governed retrieval failed with HTTP ${response.status}`] };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body || "{}");
    } catch {
      return { snippets: [], excluded_items: [], warnings: [...scope.warnings, "Governed retrieval returned malformed data"] };
    }
    const mapped = mapWeKnoraHybridSearchResponse(parsed, scope.defaultSourceId, request.top_k ?? 5, scope.bindings, this.referenceDate);
    return { ...mapped, warnings: [...scope.warnings, ...mapped.warnings] };
  }

  async ingest(request: RagIngestRequest): Promise<{ document_id: string; status: "planned" | "queued" | "ready" | "failed"; warnings: string[] }> {
    const configError = this.configError();
    if (configError) return { document_id: request.document_id, status: "failed", warnings: [configError] };
    return { document_id: request.document_id, status: "queued", warnings: ["Configured ingest adapter is available; live write remains controlled by caller gate"] };
  }

  private configError(): string | undefined {
    return !this.baseUrl || !this.apiKey ? "Governed backend configuration unavailable" : undefined;
  }

  private normalizedBaseUrl(): string {
    return (this.baseUrl ?? "").replace(/\/+$/, "").replace(/\/api\/v1$/i, "");
  }

  private headers(contentLength: number): Record<string, string> {
    const requestId = this.requestIdPrefix ? `${this.requestIdPrefix}-${Date.now()}` : undefined;
    return {
      "Content-Type": "application/json",
      "Content-Length": String(contentLength),
      "X-API-Key": this.apiKey ?? "",
      ...(requestId ? { "X-Request-ID": requestId } : {}),
      "X-Timeout-Ms": String(this.timeoutMs),
    };
  }

  private resolveSearchScope(request: RagSearchRequest): { kbIds: string[]; defaultSourceId: string; bindings: RagSourceBinding[]; warnings: string[] } {
    const warnings: string[] = [];
    const requestedBindings = request.source_bindings ?? [];
    if (requestedBindings.length === 0 && request.source_ids?.length) {
      return {
        kbIds: [],
        defaultSourceId: "source_governed",
        bindings: [],
        warnings: ["Requested source_ids are not registered for governed retrieval"],
      };
    }
    if (requestedBindings.length === 0 && (request.source_type || request.region)) {
      return {
        kbIds: [],
        defaultSourceId: "source_governed",
        bindings: [],
        warnings: ["Requested source scope is not registered for governed retrieval"],
      };
    }
    const missingRequestedSourceIds = request.source_ids?.filter((sourceId) => !requestedBindings.some((binding) => binding.source_id === sourceId)) ?? [];
    if (missingRequestedSourceIds.length > 0) {
      return {
        kbIds: [],
        defaultSourceId: "source_governed",
        bindings: [],
        warnings: ["Requested source_ids are not registered for governed retrieval"],
      };
    }
    const unconfiguredRequestedSourceIds = request.source_ids?.filter((sourceId) => requestedBindings.some((binding) => binding.source_id === sourceId && !binding.knowledge_base_id)) ?? [];
    if (unconfiguredRequestedSourceIds.length > 0) {
      return {
        kbIds: [],
        defaultSourceId: "source_governed",
        bindings: [],
        warnings: ["Requested source_ids are not all available for governed retrieval"],
      };
    }
    const configuredBindings = requestedBindings.filter((binding) => typeof binding.knowledge_base_id === "string" && binding.knowledge_base_id.length > 0);
    if (requestedBindings.length > 0 && configuredBindings.length !== requestedBindings.length) {
      return {
        kbIds: [],
        defaultSourceId: "source_governed",
        bindings: [],
        warnings: ["Requested source scope is not fully available for governed retrieval"],
      };
    }
    if (requestedBindings.length > 0 && configuredBindings.length === 0) {
      return {
        kbIds: [],
        defaultSourceId: "source_governed",
        bindings: [],
        warnings: ["No requested source registry entry is available for governed retrieval"],
      };
    }
    if (configuredBindings.length > 0) {
      const kbIds = [...new Set(configuredBindings.map((binding) => binding.knowledge_base_id).filter((kbId): kbId is string => typeof kbId === "string" && kbId.length > 0))];
      return {
        kbIds,
        defaultSourceId: configuredBindings.length === 1 ? configuredBindings[0].source_id : "source_governed",
        bindings: configuredBindings,
        warnings,
      };
    }
    return {
      kbIds: [],
      defaultSourceId: "source_governed",
      bindings: [],
      warnings: ["Requested source scope is required for governed retrieval"],
    };
  }
}

export interface WeKnoraSearchEnvelopeInspection {
  valid: boolean;
  upstreamCount: number;
  candidates: unknown[];
}

export function inspectWeKnoraHybridSearchEnvelope(parsed: unknown): WeKnoraSearchEnvelopeInspection {
  const record = parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : undefined;
  if (!record || record.success === false || "error" in record) return { valid: false, upstreamCount: 0, candidates: [] };
  const candidates = Array.isArray(record.chunks) ? record.chunks : Array.isArray(record.data) ? record.data : Array.isArray(record.results) ? record.results : undefined;
  return candidates ? { valid: true, upstreamCount: candidates.length, candidates } : { valid: false, upstreamCount: 0, candidates: [] };
}

export const WEKNORA_CHUNK_EXCLUSION_REASONS = [
  "malformed_candidate",
  "missing_document_id",
  "missing_chunk_id",
  "source_binding_mismatch",
  "region_mismatch",
  "blank_content",
  "invalid_citation",
  "inactive_validity",
  "blocked_validity",
  "retracted_validity",
  "missing_freshness",
  "invalid_freshness",
  "hard_rule_exclusion",
] as const;

export type WeKnoraChunkExclusionReason = typeof WEKNORA_CHUNK_EXCLUSION_REASONS[number];

export interface WeKnoraChunkClassifierOptions {
  defaultSourceId: string;
  bindings?: RagSourceBinding[];
  referenceDate?: Date;
}

export type WeKnoraChunkClassification =
  | { outcome: "mapped"; snippet: KnowledgeRagSnippet }
  | { outcome: "excluded"; reason: WeKnoraChunkExclusionReason };

export function classifyWeKnoraChunk(candidate: unknown, options: WeKnoraChunkClassifierOptions): WeKnoraChunkClassification {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return excluded("malformed_candidate");
  const chunk = candidate as Record<string, unknown>;
  const metadata = chunk.metadata && typeof chunk.metadata === "object" && !Array.isArray(chunk.metadata) ? chunk.metadata as Record<string, unknown> : {};
  const knowledgeId = stringValue(chunk.knowledge_id) ?? stringValue(chunk.knowledgeId);
  if (!knowledgeId) return excluded("missing_document_id");
  const chunkId = stringValue(chunk.chunk_id) ?? stringValue(chunk.chunkId) ?? stringValue(chunk.id);
  if (!chunkId) return excluded("missing_chunk_id");

  const topSourceId = stringValue(chunk.source_id);
  const metadataSourceId = stringValue(metadata.source_id);
  if ((chunk.source_id !== undefined && topSourceId === undefined)
    || (metadata.source_id !== undefined && metadataSourceId === undefined)
    || (topSourceId !== undefined && metadataSourceId !== undefined && topSourceId !== metadataSourceId)) {
    return excluded("source_binding_mismatch");
  }
  const candidateSourceId = topSourceId ?? metadataSourceId;
  const bindings = options.bindings ?? [];
  const binding = candidateSourceId ? bindings.find((entry) => entry.source_id === candidateSourceId) : undefined;
  const expectedSourceMatches = bindings.length > 0 ? binding !== undefined : candidateSourceId === options.defaultSourceId;
  const topSourceType = sourceTypeValue(chunk.source_type);
  const metadataSourceType = sourceTypeValue(metadata.source_type);
  if ((chunk.source_type !== undefined && topSourceType === undefined)
    || (metadata.source_type !== undefined && metadataSourceType === undefined)
    || (topSourceType !== undefined && metadataSourceType !== undefined && topSourceType !== metadataSourceType)) {
    return excluded("source_binding_mismatch");
  }
  const candidateSourceType = topSourceType ?? metadataSourceType;
  if (!candidateSourceId || !expectedSourceMatches || !candidateSourceType || (binding?.source_type !== undefined && binding.source_type !== candidateSourceType)) {
    return excluded("source_binding_mismatch");
  }
  const topRegion = regionValue(chunk.region);
  const metadataRegion = regionValue(metadata.region);
  if ((chunk.region !== undefined && topRegion === undefined)
    || (metadata.region !== undefined && metadataRegion === undefined)
    || (topRegion !== undefined && metadataRegion !== undefined && topRegion !== metadataRegion)) {
    return excluded("region_mismatch");
  }
  const candidateRegion = topRegion ?? metadataRegion;
  if (!candidateRegion || (binding?.region !== undefined && binding.region !== candidateRegion)) return excluded("region_mismatch");

  const content = stringValue(chunk.content) ?? stringValue(chunk.text) ?? stringValue(chunk.chunk_text);
  if (!content) return excluded("blank_content");
  if (!citationSegment(candidateSourceId) || !citationSegment(knowledgeId) || !citationSegment(chunkId)) return excluded("invalid_citation");

  const validity = validityValue(metadata.validity);
  if (booleanValue(metadata.blocked) === true || validity === "blocked") return excluded("blocked_validity");
  if (validity === "retracted") return excluded("retracted_validity");
  if (validity !== "active") return excluded("inactive_validity");

  const freshnessRecord = metadata.freshness && typeof metadata.freshness === "object" && !Array.isArray(metadata.freshness)
    ? metadata.freshness as Record<string, unknown>
    : metadata;
  if (!stringValue(freshnessRecord.freshness_sla) || !stringValue(freshnessRecord.as_of) || !stringValue(freshnessRecord.storage_mode)) {
    return excluded("missing_freshness");
  }
  const freshness = freshnessValue(metadata);
  if (!freshness || isFreshnessExpired(freshness, options.referenceDate) === "unknown") return excluded("invalid_freshness");

  const snippet: KnowledgeRagSnippet = {
    backend: "weknora",
    source_id: candidateSourceId,
    knowledge_id: knowledgeId,
    chunk_id: chunkId,
    chunk_index: numberValue(chunk.chunk_index),
    content,
    score: numberValue(chunk.score) ?? numberValue(chunk.similarity),
    citation: `doc:${candidateSourceId}/${knowledgeId}/${chunkId}`,
    provenance: {
      knowledge_title: stringValue(chunk.knowledge_title) ?? stringValue(metadata.title),
      knowledge_filename: stringValue(chunk.knowledge_filename) ?? stringValue(metadata.filename),
      knowledge_source: stringValue(chunk.knowledge_source) ?? stringValue(metadata.source),
    },
    evidence_role: "reference_only",
    representation: "document_rag",
    source_type: candidateSourceType,
    region: candidateRegion,
    freshness,
    validity,
    blocked: freshnessExplicitlyStale(metadata),
  };
  return isModelFacingKnowledgeItem(snippet, options.referenceDate) ? { outcome: "mapped", snippet } : excluded("hard_rule_exclusion");
}

export function mapWeKnoraHybridSearchResponse(parsed: unknown, sourceId: string, topK: number, bindings: RagSourceBinding[] = [], referenceDate?: Date): RagSearchResult {
  const envelope = inspectWeKnoraHybridSearchEnvelope(parsed);
  if (!envelope.valid) return { snippets: [], excluded_items: [], warnings: ["Governed retrieval returned unavailable response"] };
  const excluded_items: RagSearchResult["excluded_items"] = [];
  const snippets: KnowledgeRagSnippet[] = [];
  for (const candidate of envelope.candidates) {
    const classification = classifyWeKnoraChunk(candidate, { defaultSourceId: sourceId, bindings, referenceDate });
    if (classification.outcome === "mapped") snippets.push(classification.snippet);
    else excluded_items.push({ reason: classification.reason });
  }
  return { snippets: snippets.slice(0, topK), excluded_items, warnings: [] };
}

function excluded(reason: WeKnoraChunkExclusionReason): WeKnoraChunkClassification {
  return { outcome: "excluded", reason };
}

function citationSegment(value: string): boolean {
  return value.length <= 256 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
}

function stringValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function validityValue(value: unknown): KnowledgeRagSnippet["validity"] | undefined {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : value;
  return normalized === "active" || normalized === "superseded" || normalized === "retracted" || normalized === "withdrawn" || normalized === "blocked" ? normalized : undefined;
}

function sourceTypeValue(value: unknown): KnowledgeRagSnippet["source_type"] | undefined {
  return value === "literature" || value === "cohort_pattern" || value === "health_system_resource" || value === "guideline" || value === "drug_label" || value === "regulatory_gate" || value === "structured_rule" || value === "document" || value === "local_fixture" ? value : undefined;
}

function regionValue(value: unknown): KnowledgeRagSnippet["region"] | undefined {
  return value === "global" || value === "US" || value === "CN" || value === "EU" || value === "other" ? value : undefined;
}

function freshnessValue(metadata: Record<string, unknown>): KnowledgeRagSnippet["freshness"] | undefined {
  const freshness = metadata.freshness && typeof metadata.freshness === "object" ? metadata.freshness as Record<string, unknown> : metadata;
  const freshness_sla = stringValue(freshness.freshness_sla);
  const as_of = stringValue(freshness.as_of);
  const storage_mode = storageModeValue(freshness.storage_mode);
  if (!freshness_sla || !as_of || !storage_mode) return undefined;
  return {
    freshness_sla,
    as_of,
    storage_mode,
  };
}

function freshnessExplicitlyStale(metadata: Record<string, unknown>): boolean {
  const freshness = metadata.freshness && typeof metadata.freshness === "object" ? metadata.freshness as Record<string, unknown> : metadata;
  return (typeof freshness.status === "string" && freshness.status.trim().toLowerCase() === "stale") || booleanValue(freshness.is_stale) === true;
}

function booleanValue(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value === 1) return true;
    if (value === 0) return false;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  return undefined;
}

type RagStorageMode = NonNullable<KnowledgeRagSnippet["freshness"]>["storage_mode"];

function storageModeValue(value: unknown): RagStorageMode | undefined {
  return value === "stored_snapshot" || value === "on_demand_only" || value === "live_query" ? value : undefined;
}
