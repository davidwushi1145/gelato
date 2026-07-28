import { NodeHttpTransport, parseWeKnoraTimeoutMs, type TransportResponse, type WeKnoraTransport } from "./weknora-client.ts";
import { readGelatoEnv } from "./env.ts";

export type CrossRefTransport = WeKnoraTransport;

export type RetractionStatus = "retracted" | "withdrawn" | "none_found" | "unknown";

export interface CrossRefRetractionResult {
  identifier: string;
  retraction_status: RetractionStatus;
  evidence_role: "reference_only";
  source: "crossref" | "pubmed" | "none";
}

export interface CrossRefRetractionClientOptions {
  baseUrl?: string;
  pubmedBaseUrl?: string;
  mailto?: string;
  pubmedApiKey?: string;
  allowAmbientEnv?: boolean;
  timeoutMs?: number;
  transport?: CrossRefTransport;
}

// CrossRef relation keys that denote the inspected work has been retracted/withdrawn.
const RETRACTED_RELATION_KEYS = ["is-retracted-by", "is-retraction-of"] as const;
const WITHDRAWN_RELATION_KEYS = ["is-withdrawn-by", "is-withdrawal-of"] as const;
// `update-to` entry types that denote a retraction/withdrawal (corrections/errata excluded).
const RETRACTION_UPDATE_TYPES = ["retraction", "removal"] as const;
const WITHDRAWAL_UPDATE_TYPES = ["withdrawal"] as const;
// Bounded fan-out for batch checks: each identifier can issue a CrossRef call plus a PubMed fallback,
// and NCBI E-utilities throttle keyless clients at ~3 req/s. Cap concurrency so a 50-identifier batch
// cannot self-induce 429s that would degrade real retraction signals to "unknown".
const BATCH_CONCURRENCY = 3;

export class CrossRefRetractionClient {
  readonly backendKind = "crossref" as const;

  private readonly baseUrl?: string;
  private readonly pubmedBaseUrl?: string;
  private readonly mailto?: string;
  private readonly pubmedApiKey?: string;
  private readonly timeoutMs: number;
  private readonly transport: CrossRefTransport;

  constructor(options: CrossRefRetractionClientOptions = {}) {
    const ambient = options.allowAmbientEnv === false ? {} : process.env;
    this.baseUrl = options.baseUrl ?? readGelatoEnv(ambient, "GELATO_CROSSREF_BASE_URL", "ONCOLOOP_CROSSREF_BASE_URL");
    this.pubmedBaseUrl = options.pubmedBaseUrl ?? readGelatoEnv(ambient, "GELATO_PUBMED_BASE_URL", "ONCOLOOP_PUBMED_BASE_URL");
    this.mailto = options.mailto ?? readGelatoEnv(ambient, "GELATO_CROSSREF_MAILTO", "ONCOLOOP_CROSSREF_MAILTO");
    this.pubmedApiKey = options.pubmedApiKey ?? readGelatoEnv(ambient, "GELATO_PUBMED_API_KEY", "ONCOLOOP_PUBMED_API_KEY");
    this.timeoutMs = parseWeKnoraTimeoutMs(options.timeoutMs ?? readGelatoEnv(ambient, "GELATO_CROSSREF_TIMEOUT_MS", "ONCOLOOP_CROSSREF_TIMEOUT_MS"));
    this.transport = options.transport ?? new NodeHttpTransport();
  }

  async checkRetraction(identifier: string): Promise<CrossRefRetractionResult> {
    // A bare PMID cannot be keyed by CrossRef (which is DOI-indexed); query PubMed by its PMID field directly.
    if (isBarePmid(identifier)) {
      const pubmed = await this.checkPubMed(identifier, pmidSearchTerm(identifier));
      if (pubmed.kind === "resolved") {
        return { identifier, retraction_status: pubmed.status, evidence_role: "reference_only", source: pubmed.status === "none_found" ? "none" : "pubmed" };
      }
      // The PMID could NOT actually be checked (no PubMed configured / outage) → unverified, never none/safe.
      return { identifier, retraction_status: "unknown", evidence_role: "reference_only", source: "none" };
    }
    const isDoi = looksLikeDoi(identifier);
    const crossref = await this.checkCrossRef(identifier, isDoi);
    if (crossref.kind === "resolved") {
      return { identifier, retraction_status: crossref.status, evidence_role: "reference_only", source: crossref.status === "none_found" ? "none" : "crossref" };
    }
    // CrossRef transport failure / 5xx / 429 / timeout / malformed / un-keyable → try PubMed fallback.
    const pubmed = await this.checkPubMed(identifier, doiSearchTerm(identifier));
    if (pubmed.kind === "resolved") {
      return { identifier, retraction_status: pubmed.status, evidence_role: "reference_only", source: pubmed.status === "none_found" ? "none" : "pubmed" };
    }
    return { identifier, retraction_status: "unknown", evidence_role: "reference_only", source: "none" };
  }

  /** Check a batch of identifiers with bounded concurrency (order-preserving), respecting NCBI rate limits. */
  async checkRetractionBatch(identifiers: readonly string[]): Promise<CrossRefRetractionResult[]> {
    const results = new Array<CrossRefRetractionResult>(identifiers.length);
    let cursor = 0;
    const worker = async (): Promise<void> => {
      for (let index = cursor++; index < identifiers.length; index = cursor++) {
        results[index] = await this.checkRetraction(identifiers[index]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(BATCH_CONCURRENCY, identifiers.length) }, worker));
    return results;
  }

  private async checkCrossRef(identifier: string, isDoi: boolean): Promise<{ kind: "resolved"; status: RetractionStatus } | { kind: "transport_failure" }> {
    if (!this.baseUrl) return { kind: "transport_failure" };
    // CrossRef keys works by the raw DOI; the `/` between DOI prefix and suffix must NOT be
    // percent-encoded (a `%2F` path segment is rejected by CrossRef). Encode everything else, then
    // restore `/` for DOI-shaped identifiers only — non-DOIs keep full encoding so they cannot inject
    // extra path segments into the request URL.
    const encodedId = isDoi ? encodeURIComponent(identifier).replace(/%2F/gi, "/") : encodeURIComponent(identifier);
    const url = `${this.normalizedBaseUrl(this.baseUrl)}/works/${encodedId}${this.mailto ? `?mailto=${encodeURIComponent(this.mailto)}` : ""}`;
    let response: TransportResponse;
    try {
      response = await this.transport.request({ method: "GET", url, headers: this.crossRefHeaders() });
    } catch {
      return { kind: "transport_failure" };
    }
    // For a DOI, a 404 is a resolved "no such retraction record". For a non-DOI, CrossRef cannot key the
    // identifier at all, so a 404 is NOT evidence of "no retraction" — fall through to PubMed/unknown.
    if (response.status === 404) return isDoi ? { kind: "resolved", status: "none_found" } : { kind: "transport_failure" };
    if (response.status === 429 || response.status >= 500) return { kind: "transport_failure" };
    if (response.status < 200 || response.status >= 300) return { kind: "transport_failure" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body || "{}");
    } catch {
      return { kind: "transport_failure" };
    }
    return { kind: "resolved", status: classifyCrossRefMessage(parsed) };
  }

  private async checkPubMed(identifier: string, term: string): Promise<{ kind: "resolved"; status: RetractionStatus } | { kind: "transport_failure" }> {
    if (!this.pubmedBaseUrl) return { kind: "transport_failure" };
    // Bounded esearch: does this identifier match a "Retracted Publication" record?
    const search = new URLSearchParams({ db: "pubmed", term, retmode: "json", retmax: "1" });
    if (this.pubmedApiKey) search.set("api_key", this.pubmedApiKey);
    if (this.mailto) search.set("email", this.mailto);
    const url = `${this.normalizedBaseUrl(this.pubmedBaseUrl)}/entrez/eutils/esearch.fcgi?${search.toString()}`;
    let response: TransportResponse;
    try {
      response = await this.transport.request({ method: "GET", url, headers: this.pubmedHeaders() });
    } catch {
      return { kind: "transport_failure" };
    }
    if (response.status === 429 || response.status >= 500) return { kind: "transport_failure" };
    if (response.status < 200 || response.status >= 300) return { kind: "transport_failure" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body || "{}");
    } catch {
      return { kind: "transport_failure" };
    }
    const count = pubmedSearchCount(parsed);
    if (count === undefined) return { kind: "transport_failure" };
    return { kind: "resolved", status: count > 0 ? "retracted" : "none_found" };
  }

  private normalizedBaseUrl(baseUrl: string): string {
    return baseUrl.replace(/\/+$/, "");
  }

  private crossRefHeaders(): Record<string, string> {
    const userAgent = this.mailto ? `gelato-pi-knowledge-warehouse (mailto:${this.mailto})` : "gelato-pi-knowledge-warehouse";
    return { "User-Agent": userAgent, "X-Timeout-Ms": String(this.timeoutMs) };
  }

  private pubmedHeaders(): Record<string, string> {
    const userAgent = this.mailto ? `gelato-pi-knowledge-warehouse (mailto:${this.mailto})` : "gelato-pi-knowledge-warehouse";
    return { "User-Agent": userAgent, "X-Timeout-Ms": String(this.timeoutMs) };
  }
}

export function classifyCrossRefMessage(parsed: unknown): RetractionStatus {
  const root = parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : undefined;
  const message = root && root.message && typeof root.message === "object" ? root.message as Record<string, unknown> : undefined;
  if (!message) return "none_found";
  const relation = message.relation && typeof message.relation === "object" ? message.relation as Record<string, unknown> : {};
  for (const key of RETRACTED_RELATION_KEYS) {
    if (relationHasEntries(relation[key])) return "retracted";
  }
  for (const key of WITHDRAWN_RELATION_KEYS) {
    if (relationHasEntries(relation[key])) return "withdrawn";
  }
  // A retracted ORIGINAL work exposes the notice via `updated-by`; the retraction NOTICE exposes the
  // target via `update-to`. Either field is authoritative, so scan both.
  const updateEntries = [...asArray(message["update-to"]), ...asArray(message["updated-by"])];
  return classifyUpdateEntries(updateEntries) ?? "none_found";
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Scan CrossRef update entries (`update-to` / `updated-by`) for a retraction/withdrawal type. */
function classifyUpdateEntries(entries: unknown[]): "retracted" | "withdrawn" | undefined {
  let withdrawn = false;
  for (const entry of entries) {
    const type = entry && typeof entry === "object" ? normalize((entry as Record<string, unknown>).type) : undefined;
    if (type && RETRACTION_UPDATE_TYPES.includes(type as (typeof RETRACTION_UPDATE_TYPES)[number])) return "retracted";
    if (type && WITHDRAWAL_UPDATE_TYPES.includes(type as (typeof WITHDRAWAL_UPDATE_TYPES)[number])) withdrawn = true;
  }
  return withdrawn ? "withdrawn" : undefined;
}

function relationHasEntries(value: unknown): boolean {
  // CrossRef relation entries are arrays; a non-array value (e.g. `{}`/`0`/`""`) is NOT a retraction signal.
  return Array.isArray(value) && value.length > 0;
}

function pubmedSearchCount(parsed: unknown): number | undefined {
  const root = parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : undefined;
  const result = root && root.esearchresult && typeof root.esearchresult === "object" ? root.esearchresult as Record<string, unknown> : undefined;
  if (!result) return undefined;
  if ("ERROR" in result || "error" in result) return undefined;
  const count = result.count;
  if (typeof count === "number" && Number.isFinite(count)) return count;
  if (typeof count === "string" && /^\d+$/.test(count)) return Number(count);
  if (Array.isArray(result.idlist)) return result.idlist.length;
  return undefined;
}

function normalize(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim().toLowerCase() : undefined;
}

/** A bare PMID is all digits (PubMed UID), e.g. `12345678`. */
function isBarePmid(identifier: string): boolean {
  return /^\d+$/.test(identifier.trim());
}

/**
 * A complete DOI is `10.<registrant>/<suffix>`, e.g. `10.1038/s41586-020-2649-2` (dotted-prefix
 * registrants like `10.1000.182/x` are also valid). Require BOTH the `10.`-numeric prefix AND the
 * `/` separator: a bare `10.` / `10.foo` with no suffix is not a keyable DOI, so it must not be
 * treated as one (otherwise a CrossRef 404 would be mis-resolved to "none_found" instead of failing
 * over / staying unknown).
 */
function looksLikeDoi(identifier: string): boolean {
  return /^10\.\d+(?:\.\d+)*\//.test(identifier.trim());
}

/** PubMed esearch term keyed by the article identifier (DOI) field. */
function doiSearchTerm(identifier: string): string {
  return `${identifier}[AID] AND "Retracted Publication"[Publication Type]`;
}

/** PubMed esearch term keyed by the bare PMID/UID field. */
function pmidSearchTerm(identifier: string): string {
  return `${identifier}[PMID] AND "Retracted Publication"[Publication Type]`;
}
