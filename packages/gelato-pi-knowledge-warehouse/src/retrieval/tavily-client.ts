import { NodeHttpTransport, parseWeKnoraTimeoutMs, type TransportResponse, type WeKnoraTransport } from "./weknora-client.ts";
import { readGelatoEnv } from "./env.ts";

export type TavilyTransport = WeKnoraTransport;

// Tavily's Search API caps max_results at 20; a larger value is rejected by the provider.
const TAVILY_MAX_RESULTS = 20;

export interface TavilyClientOptions {
  baseUrl?: string;
  apiKey?: string;
  /** Comma-separated env allowlist (injected so `allowAmbientEnv:false` callers can still supply it). */
  allowlist?: string;
  allowAmbientEnv?: boolean;
  timeoutMs?: number;
  transport?: TavilyTransport;
}

export interface TavilySearchOptions {
  include_domains?: string[];
  top_k?: number;
}

export interface TavilyWebRecord {
  title: string;
  url: string;
  content: string;
  score?: number;
}

export interface TavilySearchResult {
  records: TavilyWebRecord[];
  warnings: string[];
}

export class TavilyClient {
  readonly backendKind = "tavily" as const;

  private readonly baseUrl?: string;
  private readonly apiKey?: string;
  private readonly envAllowlist: string[];
  private readonly timeoutMs: number;
  private readonly transport: TavilyTransport;

  constructor(options: TavilyClientOptions = {}) {
    const ambient = options.allowAmbientEnv === false ? {} : process.env;
    this.baseUrl = options.baseUrl ?? readGelatoEnv(ambient, "GELATO_TAVILY_BASE_URL", "ONCOLOOP_TAVILY_BASE_URL");
    this.apiKey = options.apiKey ?? readGelatoEnv(ambient, "GELATO_TAVILY_API_KEY", "ONCOLOOP_TAVILY_API_KEY");
    this.envAllowlist = parseAllowlist(options.allowlist ?? readGelatoEnv(ambient, "GELATO_KW_WEB_CONTEXT_ALLOWLIST", "ONCOLOOP_KW_WEB_CONTEXT_ALLOWLIST"));
    this.timeoutMs = parseWeKnoraTimeoutMs(options.timeoutMs ?? readGelatoEnv(ambient, "GELATO_TAVILY_TIMEOUT_MS", "ONCOLOOP_TAVILY_TIMEOUT_MS"));
    this.transport = options.transport ?? new NodeHttpTransport();
  }

  async search(query: string, options: TavilySearchOptions = {}): Promise<TavilySearchResult> {
    const configError = this.configError();
    if (configError) return { records: [], warnings: [configError] };
    // Effective allowlist = caller include_domains when SUPPLIED, else the env allowlist. A caller that
    // explicitly scopes the request must never be silently broadened back to the env default: if every
    // supplied entry is invalid it normalizes to empty and fails closed below (rather than falling back).
    const callerSupplied = Array.isArray(options.include_domains) && options.include_domains.length > 0;
    const callerDomains = normalizeDomains(options.include_domains);
    const effectiveAllowlist = callerSupplied ? callerDomains : this.envAllowlist;
    // Fail closed: an empty effective allowlist makes ZERO network requests (default-open is forbidden).
    if (effectiveAllowlist.length === 0) {
      return { records: [], warnings: ["web_context_allowlist_required"] };
    }
    const topK = options.top_k ?? 5;
    const body = JSON.stringify({
      query,
      max_results: Math.min(topK, TAVILY_MAX_RESULTS),
      include_raw_content: false,
      include_domains: effectiveAllowlist,
    });
    let response: TransportResponse;
    try {
      response = await this.transport.request({ method: "POST", url: `${this.normalizedBaseUrl()}/search`, headers: this.headers(body.length), body });
    } catch {
      return { records: [], warnings: ["Governed web-context retrieval unavailable"] };
    }
    if (response.status < 200 || response.status >= 300) {
      return { records: [], warnings: [`Governed web-context retrieval failed with HTTP ${response.status}`] };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body || "{}");
    } catch {
      return { records: [], warnings: ["Governed web-context retrieval returned malformed data"] };
    }
    const items = tavilyResultItems(parsed);
    if (items === undefined) return { records: [], warnings: ["Governed web-context retrieval returned unavailable response"] };
    const records = items
      .map((item) => mapTavilyHit(item))
      .filter((record): record is TavilyWebRecord => record !== undefined && urlWithinAllowlist(record.url, effectiveAllowlist))
      .slice(0, topK);
    return { records, warnings: [] };
  }

  private configError(): string | undefined {
    return !this.baseUrl || !this.apiKey ? "Governed web-context backend configuration unavailable" : undefined;
  }

  private normalizedBaseUrl(): string {
    return (this.baseUrl ?? "").replace(/\/+$/, "");
  }

  private headers(contentLength: number): Record<string, string> {
    return {
      "Content-Type": "application/json",
      "Content-Length": String(contentLength),
      ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
      "X-Timeout-Ms": String(this.timeoutMs),
    };
  }
}

function tavilyResultItems(parsed: unknown): unknown[] | undefined {
  const record = parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : undefined;
  if (!record) return undefined;
  if ("error" in record) return undefined;
  if (Array.isArray(record.results)) return record.results;
  return undefined;
}

export function mapTavilyHit(candidate: unknown): TavilyWebRecord | undefined {
  if (!candidate || typeof candidate !== "object") return undefined;
  const hit = candidate as Record<string, unknown>;
  const url = stringValue(hit.url);
  const title = stringValue(hit.title);
  if (!url || !title) return undefined;
  return {
    title,
    url,
    content: stringValue(hit.content) ?? "",
    score: numberValue(hit.score),
  };
}

/**
 * Defense-in-depth: keep a result only if its URL host is within the requested allowlist.
 * Fail-closed: an empty allowlist rejects every URL (default-open is forbidden).
 */
export function urlWithinAllowlist(url: string, includeDomains: string[]): boolean {
  if (includeDomains.length === 0) return false;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return includeDomains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/**
 * Reject overly-broad or malformed allowlist entries so a bare TLD (e.g. `com`) can never open `*.com`.
 * Keep ONLY well-formed multi-label domains (>= 2 dot-separated labels, e.g. `who.int`,
 * `pubmed.ncbi.nlm.nih.gov`). Reject URLs (`://` or `/`), wildcards (`*`), single-label/TLD-only entries
 * (no dot), and any entry with invalid host characters.
 */
function isValidAllowlistDomain(domain: string): boolean {
  if (!domain) return false;
  if (domain.includes("://") || domain.includes("/") || domain.includes("*")) return false;
  const labels = domain.split(".");
  if (labels.length < 2) return false; // single-label / TLD-only (e.g. "com") is too broad
  return labels.every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label));
}

function normalizeDomains(domains: string[] | undefined): string[] {
  return (domains ?? []).map((domain) => domain.trim().toLowerCase()).filter(isValidAllowlistDomain);
}

/** Parse a comma-separated allowlist from the injected env (empty/undefined → []). */
function parseAllowlist(value: string | undefined): string[] {
  return value ? normalizeDomains(value.split(",")) : [];
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
