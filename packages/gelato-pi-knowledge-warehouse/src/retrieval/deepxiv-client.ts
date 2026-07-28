import { NodeHttpTransport, parseWeKnoraTimeoutMs, type TransportResponse, type WeKnoraTransport } from "./weknora-client.ts";
import { FIXTURE_FRESHNESS_SLA, formatFreshnessDate } from "../fixture-freshness.ts";
import { readGelatoEnv } from "./env.ts";

export type DeepxivTransport = WeKnoraTransport;

/** Sources the deepxiv unified retrieve endpoint can search. PMC is fetch-by-id only and is not searchable. */
export type DeepxivSearchSource = "arxiv" | "biorxiv" | "medrxiv";
export const DEEPXIV_SEARCH_SOURCES: readonly DeepxivSearchSource[] = ["arxiv", "biorxiv", "medrxiv"];

export interface DeepxivClientOptions {
  baseUrl?: string;
  token?: string;
  allowAmbientEnv?: boolean;
  timeoutMs?: number;
  transport?: DeepxivTransport;
  referenceDate?: Date;
}

export interface DeepxivSearchOptions {
  top_k?: number;
  /** Subset of searchable sources to query. Defaults to ["arxiv"]. */
  sources?: DeepxivSearchSource[];
}

export interface DeepxivLiteratureRecord {
  id: string;
  source: DeepxivSearchSource;
  title: string;
  authors: string[];
  abstract: string;
  score?: number;
  citation_count?: number;
  date?: string;
  doi?: string;
  tldr?: string;
  freshness: {
    storage_mode: "live_query";
    as_of: string;
    freshness_sla: string;
  };
}

export interface DeepxivSearchResult {
  records: DeepxivLiteratureRecord[];
  warnings: string[];
}

export class DeepxivClient {
  readonly backendKind = "deepxiv" as const;

  private readonly baseUrl?: string;
  private readonly token?: string;
  private readonly timeoutMs: number;
  private readonly transport: DeepxivTransport;
  private readonly referenceDate?: Date;

  constructor(options: DeepxivClientOptions = {}) {
    const ambient = options.allowAmbientEnv === false ? {} : process.env;
    this.baseUrl = options.baseUrl ?? readGelatoEnv(ambient, "GELATO_DEEPXIV_BASE_URL", "ONCOLOOP_DEEPXIV_BASE_URL");
    this.token = options.token ?? readGelatoEnv(ambient, "GELATO_DEEPXIV_TOKEN", "ONCOLOOP_DEEPXIV_TOKEN");
    this.timeoutMs = parseWeKnoraTimeoutMs(options.timeoutMs ?? readGelatoEnv(ambient, "GELATO_DEEPXIV_TIMEOUT_MS", "ONCOLOOP_DEEPXIV_TIMEOUT_MS"));
    this.transport = options.transport ?? new NodeHttpTransport();
    this.referenceDate = options.referenceDate;
  }

  async search(query: string, options: DeepxivSearchOptions = {}): Promise<DeepxivSearchResult> {
    const configError = this.configError();
    if (configError) return { records: [], warnings: [configError] };
    const topK = options.top_k ?? 10;
    const sources = normalizeSources(options.sources);
    const asOf = formatFreshnessDate(this.referenceDate ?? new Date());
    const perSource: DeepxivLiteratureRecord[][] = [];
    const warnings: string[] = [];
    for (const source of sources) {
      const sourceResult = await this.searchSource(source, query, topK, asOf);
      perSource.push(sourceResult.records);
      warnings.push(...sourceResult.warnings);
    }
    // Fair allocation: round-robin interleave across requested sources so no single source (e.g. arxiv)
    // starves the others when it alone returns >= top_k hits. Each source contributes up to its fair share.
    return { records: interleaveBySource(perSource, topK), warnings };
  }

  private async searchSource(source: DeepxivSearchSource, query: string, topK: number, asOf: string): Promise<DeepxivSearchResult> {
    const url = `${this.normalizedBaseUrl()}/arxiv/?${this.searchQueryString(source, query, topK)}`;
    let response: TransportResponse;
    try {
      response = await this.transport.request({ method: "GET", url, headers: this.headers() });
    } catch {
      return { records: [], warnings: ["Governed literature retrieval unavailable"] };
    }
    if (response.status < 200 || response.status >= 300) {
      return { records: [], warnings: [`Governed literature retrieval failed with HTTP ${response.status}`] };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body || "{}");
    } catch {
      return { records: [], warnings: ["Governed literature retrieval returned malformed data"] };
    }
    const items = deepxivResultItems(parsed);
    if (items === undefined) return { records: [], warnings: ["Governed literature retrieval returned unavailable response"] };
    // Map/validate FIRST, then slice — slicing raw hits would waste slots on unmappable hits and lose recall.
    const records: DeepxivLiteratureRecord[] = [];
    for (const item of items) {
      const record = mapDeepxivHit(item, asOf);
      if (record) records.push(record);
      if (records.length >= topK) break;
    }
    return { records, warnings: [] };
  }

  private configError(): string | undefined {
    // Require BOTH base URL and Bearer token: a clinical tool issues no anonymous calls. A directly
    // constructed client missing either must fail closed (empty records + warning, zero network).
    return !this.baseUrl || !this.token ? "Governed literature backend configuration unavailable" : undefined;
  }

  private normalizedBaseUrl(): string {
    return (this.baseUrl ?? "").replace(/\/+$/, "");
  }

  private searchQueryString(source: DeepxivSearchSource, query: string, topK: number): string {
    const params = new URLSearchParams({
      type: "retrieve",
      query,
      source,
      top_k: String(topK),
      use_fine_rerank: "false",
    });
    return params.toString();
  }

  private headers(): Record<string, string> {
    return {
      "Content-Type": "application/json",
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
      "X-Timeout-Ms": String(this.timeoutMs),
    };
  }
}

/** Round-robin interleave per-source record lists, capped at `limit`, so each source gets a fair share. */
function interleaveBySource(perSource: DeepxivLiteratureRecord[][], limit: number): DeepxivLiteratureRecord[] {
  const merged: DeepxivLiteratureRecord[] = [];
  const maxLen = perSource.reduce((max, list) => Math.max(max, list.length), 0);
  for (let round = 0; round < maxLen && merged.length < limit; round += 1) {
    for (const list of perSource) {
      if (round < list.length) {
        merged.push(list[round]);
        if (merged.length >= limit) break;
      }
    }
  }
  return merged;
}

function normalizeSources(sources: DeepxivSearchSource[] | undefined): DeepxivSearchSource[] {
  if (!sources || sources.length === 0) return ["arxiv"];
  const seen = new Set<DeepxivSearchSource>();
  for (const source of sources) {
    if (DEEPXIV_SEARCH_SOURCES.includes(source)) seen.add(source);
  }
  return seen.size > 0 ? [...seen] : ["arxiv"];
}

function deepxivResultItems(parsed: unknown): unknown[] | undefined {
  const record = parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : undefined;
  if (!record) return undefined;
  if (record.status === "error" || "error" in record) return undefined;
  if (Array.isArray(record.result)) return record.result;
  if (Array.isArray(record.results)) return record.results;
  if (Array.isArray(record.data)) return record.data;
  return undefined;
}

/** The retrieve endpoint returns one of arxiv_id|biorxiv_id|medrxiv_id depending on the queried source. */
function identifierFor(hit: Record<string, unknown>): { id: string; source: DeepxivSearchSource } | undefined {
  const arxivId = stringValue(hit.arxiv_id) ?? stringValue(hit.arxivId);
  if (arxivId) return { id: arxivId, source: "arxiv" };
  const biorxivId = stringValue(hit.biorxiv_id) ?? stringValue(hit.biorxivId);
  if (biorxivId) return { id: biorxivId, source: "biorxiv" };
  const medrxivId = stringValue(hit.medrxiv_id) ?? stringValue(hit.medrxivId);
  if (medrxivId) return { id: medrxivId, source: "medrxiv" };
  return undefined;
}

export function mapDeepxivHit(candidate: unknown, asOf: string): DeepxivLiteratureRecord | undefined {
  if (!candidate || typeof candidate !== "object") return undefined;
  const hit = candidate as Record<string, unknown>;
  const identifier = identifierFor(hit);
  if (!identifier) return undefined;
  const title = stringValue(hit.title);
  const abstract = stringValue(hit.abstract);
  if (!title || !abstract) return undefined;
  return {
    id: identifier.id,
    source: identifier.source,
    title,
    authors: authorsValue(hit.authors),
    abstract,
    score: numberValue(hit.score),
    citation_count: numberValue(hit.citation_count) ?? numberValue(hit.citations),
    date: stringValue(hit.publish_at) ?? stringValue(hit.date),
    doi: stringValue(hit.doi),
    tldr: stringValue(hit.tldr),
    freshness: { storage_mode: "live_query", as_of: asOf, freshness_sla: FIXTURE_FRESHNESS_SLA },
  };
}

function authorsValue(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry === "string") return entry;
      if (entry && typeof entry === "object") return stringValue((entry as Record<string, unknown>).name);
      return undefined;
    })
    .filter((name): name is string => typeof name === "string" && name.length > 0);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
