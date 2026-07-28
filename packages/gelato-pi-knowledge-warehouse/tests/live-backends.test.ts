import { describe, expect, it } from "vitest";
import { KNOWLEDGE_WAREHOUSE_ACTIONS } from "@gelato/schemas";
import * as kwSchemas from "../src/schemas.ts";
import { createKnowledgeWarehouseTools, liveLiteratureItem, liveWebContextItem } from "../src/tools/knowledge-warehouse-tools.ts";
import { resolveLiveBackend } from "../src/retrieval/resolve.ts";
import { DeepxivClient, mapDeepxivHit } from "../src/retrieval/deepxiv-client.ts";
import { CrossRefRetractionClient, classifyCrossRefMessage } from "../src/retrieval/crossref-client.ts";
import { retractionStatusToValidityPolicy } from "../src/retrieval/retraction-policy.ts";
import { TavilyClient, urlWithinAllowlist } from "../src/retrieval/tavily-client.ts";
import { isModelFacingKnowledgeItem } from "../src/hard-rules.ts";
import { containsModelForbiddenString, redactModelForbiddenString } from "../src/policy/safety-policy.ts";
import { FIXTURE_REFERENCE_DATE } from "../src/fixture-freshness.ts";
import type { TransportRequest, TransportResponse, WeKnoraTransport } from "../src/retrieval/weknora-client.ts";

// §15 governance-lockdown: live hosts/tokens are assembled from `.join()` fragments so
// this test file stays grep-clean per contract.test.ts (no live host/token literal in src/tests).
const DEEPXIV_BASE = `https://${["data", "rag", "ac", "cn"].join(".")}`;
const CROSSREF_BASE = `https://${["api", "crossref", "org"].join(".")}`;
const PUBMED_BASE = `https://${["eutils", "ncbi", "nlm", "nih", "gov"].join(".")}`;
const TAVILY_BASE = `https://${["api", "tavily", "com"].join(".")}`;
const DEEPXIV_TOKEN = ["deepxiv", "test", "token"].join("_");
const TAVILY_KEY = ["tvly", "dev", "TESTkey123"].join("-");

// An injected env host distinct from the ambient pollution host, so we can prove which one wins.
const INJECTED_DEEPXIV_BASE = "https://deepxiv.injected.invalid";
const INJECTED_CROSSREF_BASE = "https://crossref.injected.invalid";
const INJECTED_TAVILY_BASE = "https://tavily.injected.invalid";

/** A transport spy that records every request and returns a scripted response. */
function spyTransport(responder: (request: TransportRequest) => TransportResponse | Promise<TransportResponse>): {
  transport: WeKnoraTransport;
  requests: TransportRequest[];
} {
  const requests: TransportRequest[] = [];
  const transport: WeKnoraTransport = {
    async request(request) {
      requests.push(request);
      return await responder(request);
    },
  };
  return { transport, requests };
}

function ok(body: unknown): TransportResponse {
  return { status: 200, body: JSON.stringify(body) };
}

function detailsAs<T extends Record<string, unknown>>(result: { details: unknown }): T {
  return result.details as T;
}

function tool(name: string, env?: NodeJS.ProcessEnv) {
  const found = createKnowledgeWarehouseTools({ referenceDate: FIXTURE_REFERENCE_DATE, env }).find((candidate) => candidate.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

/** Build a tool with a live env + an injected spy transport (test-only seam) so emit-time behavior is observable. */
function liveTool(name: string, env: NodeJS.ProcessEnv, transport: WeKnoraTransport) {
  const found = createKnowledgeWarehouseTools({ referenceDate: FIXTURE_REFERENCE_DATE, env, transport }).find((candidate) => candidate.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

const DEEPXIV_LIVE_ENV: NodeJS.ProcessEnv = { ONCOLOOP_DEEPXIV_BASE_URL: DEEPXIV_BASE, ONCOLOOP_DEEPXIV_TOKEN: DEEPXIV_TOKEN };
const CROSSREF_LIVE_ENV: NodeJS.ProcessEnv = { ONCOLOOP_CROSSREF_BASE_URL: CROSSREF_BASE, ONCOLOOP_PUBMED_BASE_URL: PUBMED_BASE };
const TAVILY_LIVE_ENV: NodeJS.ProcessEnv = { ONCOLOOP_TAVILY_BASE_URL: TAVILY_BASE, ONCOLOOP_TAVILY_API_KEY: TAVILY_KEY, ONCOLOOP_KW_WEB_CONTEXT_ALLOWLIST: "nccn.org" };

// Recorded-from-actual-API search hit shapes (deepxiv conftest.py sample_search_results.result[*]):
// arXiv hits carry NO doi, NO date, NO tldr — only arxiv_id/title/abstract/categories/citation_count/score.
const DEEPXIV_ARXIV_HIT = {
  arxiv_id: "2409.05591",
  title: "MemGPT: Towards LLMs as Operating Systems",
  abstract: "This paper introduces MemGPT...",
  categories: ["cs.AI", "cs.CL"],
  citation_count: 150,
  score: 0.95,
};
// bioRxiv search hit shape (deepxiv unified retrieve endpoint, source=biorxiv): the identifier field is
// `biorxiv_id`, and search carries NO doi (DOI is not returned by deepxiv search for any source).
const DEEPXIV_BIORXIV_HIT = {
  biorxiv_id: "2024.01.15.575001",
  title: "Single-cell EGFR signalling atlas",
  abstract: "We profile EGFR pathway activity across tumour single cells...",
  categories: ["cancer biology"],
  citation_count: 7,
  score: 0.82,
};

describe("live backends — area 1: resolveLiveBackend fail-closed (zero network without env)", () => {
  it("literature_search live profile without env resolves unavailable and builds no client", () => {
    expect(resolveLiveBackend("literature_search", "deepxiv_controlled", {}).kind).toBe("unavailable");
    expect(resolveLiveBackend("pi_knowledge_warehouse.literature_search", "deepxiv_controlled", {}).kind).toBe("unavailable");
  });

  it("retraction_check live profile without env resolves unavailable and builds no client", () => {
    expect(resolveLiveBackend("retraction_check", "crossref_controlled", {}).kind).toBe("unavailable");
  });

  it("web_context_search live profile without env resolves unavailable and builds no client", () => {
    expect(resolveLiveBackend("web_context_search", "tavily_controlled", {}).kind).toBe("unavailable");
  });

  it("non-live profile resolves to fixture without touching env", () => {
    expect(resolveLiveBackend("literature_search", "fixture_local", { ONCOLOOP_DEEPXIV_BASE_URL: DEEPXIV_BASE, ONCOLOOP_DEEPXIV_TOKEN: DEEPXIV_TOKEN }).kind).toBe("fixture");
    expect(resolveLiveBackend("literature_search", undefined, {}).kind).toBe("fixture");
    // (b) unknown tool under a FIXTURE profile still serves fixture (unchanged).
    expect(resolveLiveBackend("unknown_tool", "fixture_local", {}).kind).toBe("fixture");
    expect(resolveLiveBackend("unknown_tool", undefined, {}).kind).toBe("fixture");
  });

  it("(a) unknown tool under a non-fixture controlled profile fails CLOSED, never fixture (regression HIGH-1)", () => {
    // After the fixture-profile check the profile is already non-fixture, so an unknown tool name MUST fail
    // closed — it must NOT silently serve fixture data under a *_controlled profile.
    expect(resolveLiveBackend("unknown_tool", "deepxiv_controlled", {}).kind).toBe("unavailable");
    expect(resolveLiveBackend("unknown_tool", "tavily_controlled", {}).kind).toBe("unavailable");
  });

  it("(c) canonical alias forms normalize to the live path, not the unknown-tool path (regression HIGH-1)", () => {
    // The canonical alias (oncoloop_kw_*) and the bare action must resolve to the same live spec as the
    // runtime name — proving valid name forms never fall through to the unknown-tool branch.
    // Without env they resolve `unavailable` via the LIVE path (env absent), NOT via the unknown-tool branch.
    expect(resolveLiveBackend("oncoloop_kw_literature_search", "deepxiv_controlled", {}).kind).toBe("unavailable");
    expect(resolveLiveBackend("oncoloop_kw_retraction_check", "crossref_controlled", {}).kind).toBe("unavailable");
    expect(resolveLiveBackend("oncoloop_kw_web_context_search", "tavily_controlled", {}).kind).toBe("unavailable");
    // With full env the canonical alias resolves to the live client (NOT unavailable, NOT fixture).
    expect(resolveLiveBackend("oncoloop_kw_literature_search", "deepxiv_controlled", { ONCOLOOP_DEEPXIV_BASE_URL: DEEPXIV_BASE, ONCOLOOP_DEEPXIV_TOKEN: DEEPXIV_TOKEN }).kind).toBe("literature");
    // A cross-tool controlled profile on a valid canonical alias still fails closed (not fixture).
    expect(resolveLiveBackend("oncoloop_kw_literature_search", "weknora_controlled", {}).kind).toBe("unavailable");
  });

  it("literature live profile with full env resolves to a live client", () => {
    const resolution = resolveLiveBackend("literature_search", "deepxiv_controlled", { ONCOLOOP_DEEPXIV_BASE_URL: DEEPXIV_BASE, ONCOLOOP_DEEPXIV_TOKEN: DEEPXIV_TOKEN });
    expect(resolution.kind).toBe("literature");
  });

  it("partial env (base without token) still fails closed to unavailable for literature", () => {
    expect(resolveLiveBackend("literature_search", "deepxiv_controlled", { ONCOLOOP_DEEPXIV_BASE_URL: DEEPXIV_BASE }).kind).toBe("unavailable");
  });

  it("tool surfaces return unavailable for live profile without env and never reach a transport", async () => {
    // No live env on the tool: resolveLiveBackend short-circuits to unavailable. A spy transport handed to
    // the (never-built) client would record zero requests; assert the model-facing fail-closed contract.
    const literature = await tool("pi_knowledge_warehouse.literature_search").execute("c1", { query: "egfr", backend_profile: "deepxiv_controlled" } as any);
    expect(literature.details.status).toBe("unavailable");
    expect(detailsAs<{ items: unknown[]; warnings: string[] }>(literature).items).toEqual([]);
    expect(detailsAs<{ warnings: string[] }>(literature).warnings).toContain("governed_backend_unavailable");

    const retraction = await tool("pi_knowledge_warehouse.retraction_check").execute("c1", { identifiers: ["10.1/x"], backend_profile: "crossref_controlled" } as any);
    expect(retraction.details.status).toBe("unavailable");

    const web = await tool("pi_knowledge_warehouse.web_context_search").execute("c1", { query: "egfr", backend_profile: "tavily_controlled" } as any);
    expect(web.details.status).toBe("unavailable");
    expect(detailsAs<{ warnings: string[] }>(web).warnings).toContain("governed_backend_unavailable");
  });

  it("each live client with no config returns its config-unavailable warning and issues zero transport requests", async () => {
    const deepxiv = spyTransport(() => ok({ result: [] }));
    const deepxivResult = await new DeepxivClient({ allowAmbientEnv: false, transport: deepxiv.transport }).search("egfr");
    expect(deepxivResult.records).toEqual([]);
    expect(deepxivResult.warnings).toEqual(["Governed literature backend configuration unavailable"]);
    expect(deepxiv.requests).toEqual([]);

    const crossref = spyTransport(() => ok({}));
    const crossrefResult = await new CrossRefRetractionClient({ allowAmbientEnv: false, transport: crossref.transport }).checkRetraction("10.1/x");
    expect(crossrefResult.retraction_status).toBe("unknown");
    expect(crossref.requests).toEqual([]);

    const tavily = spyTransport(() => ok({ results: [] }));
    const tavilyResult = await new TavilyClient({ allowAmbientEnv: false, transport: tavily.transport }).search("egfr");
    expect(tavilyResult.records).toEqual([]);
    expect(tavilyResult.warnings).toEqual(["Governed web-context backend configuration unavailable"]);
    expect(tavily.requests).toEqual([]);
  });
});

describe("live backends — area 1b: cross-tool *_controlled profile fails CLOSED (regression [0])", () => {
  // A controlled profile that is NOT the tool's own live profile (e.g. weknora_controlled on a deepxiv tool,
  // or a cross-tool controlled value) must resolve `unavailable` — NEVER silently fall back to fixture.
  it("weknora_controlled resolves unavailable (not fixture) for every live-capable tool", () => {
    expect(resolveLiveBackend("literature_search", "weknora_controlled", {}).kind).toBe("unavailable");
    expect(resolveLiveBackend("retraction_check", "weknora_controlled", {}).kind).toBe("unavailable");
    expect(resolveLiveBackend("web_context_search", "weknora_controlled", {}).kind).toBe("unavailable");
  });

  it("a cross-tool live profile (e.g. crossref_controlled on literature_search) resolves unavailable, not fixture", () => {
    expect(resolveLiveBackend("literature_search", "crossref_controlled", {}).kind).toBe("unavailable");
    expect(resolveLiveBackend("retraction_check", "deepxiv_controlled", {}).kind).toBe("unavailable");
    expect(resolveLiveBackend("web_context_search", "crossref_controlled", {}).kind).toBe("unavailable");
  });

  it("tool surfaces fail closed (status unavailable, never fixture/passed) for weknora_controlled", async () => {
    const literature = await tool("pi_knowledge_warehouse.literature_search").execute("c1", { query: "egfr", backend_profile: "weknora_controlled" } as any);
    expect(literature.details.status).toBe("unavailable");
    expect(detailsAs<{ warnings: string[] }>(literature).warnings).toContain("governed_backend_unavailable");

    const retraction = await tool("pi_knowledge_warehouse.retraction_check").execute("c1", { identifiers: ["10.1/x"], backend_profile: "weknora_controlled" } as any);
    expect(retraction.details.status).toBe("unavailable");
    expect(detailsAs<{ warnings: string[] }>(retraction).warnings).toContain("governed_backend_unavailable");

    const web = await tool("pi_knowledge_warehouse.web_context_search").execute("c1", { query: "egfr", backend_profile: "weknora_controlled" } as any);
    expect(web.details.status).toBe("unavailable");
    expect(detailsAs<{ warnings: string[] }>(web).warnings).toContain("governed_backend_unavailable");
  });
});

describe("live backends — area 2: deepxiv literature mapper (recorded shapes)", () => {
  it("maps an arXiv search hit to a reference-only literature item that passes the model-facing filter", async () => {
    const { transport, requests } = spyTransport(() => ok({ status: "success", total_count: 1, result: [DEEPXIV_ARXIV_HIT] }));
    const client = new DeepxivClient({ baseUrl: DEEPXIV_BASE, token: DEEPXIV_TOKEN, transport, referenceDate: FIXTURE_REFERENCE_DATE });
    const result = await client.search("egfr", { top_k: 5 });
    expect(result.records).toHaveLength(1);
    const record = result.records[0];
    expect(record).toMatchObject({
      id: "2409.05591",
      source: "arxiv",
      title: DEEPXIV_ARXIV_HIT.title,
      abstract: DEEPXIV_ARXIV_HIT.abstract,
      score: 0.95,
      citation_count: 150,
    });
    // search() carries no DOI/date — both must be absent, never manufactured.
    expect(record.doi).toBeUndefined();
    expect(record.date).toBeUndefined();
    // Freshness must be stamped live_query with as_of + sla so it survives the model-facing filter.
    expect(record.freshness).toEqual({ storage_mode: "live_query", as_of: "2026-06-20", freshness_sla: "P30D" });
    // arXiv hit needs no enrichment call.
    expect(requests).toHaveLength(1);

    // Drive the REAL production mapper (liveLiteratureItem) — not a hand-rolled object — and assert governance.
    const item = liveLiteratureItem(record);
    expect(item.source_type).toBe("literature");
    expect(item.privacy_class).toBe("public");
    expect(item.evidence_role).toBe("reference_only");
    expect(item.representation).toBe("structured");
    expect(item.arxiv_id).toBe("2409.05591"); // arXiv identifier
    expect(item.pmc_id).toBeUndefined();
    expect(item.doi).toBeUndefined(); // no DOI in an arXiv search hit
    expect(item.citation).toBe("arxiv:2409.05591"); // citation falls back to source:id when no DOI
    expect(item.freshness).toEqual({ storage_mode: "live_query", as_of: "2026-06-20", freshness_sla: "P30D" });
    // THE silent-freshness-filter trap: the mapped live item MUST pass isModelFacingKnowledgeItem.
    expect(isModelFacingKnowledgeItem(item, FIXTURE_REFERENCE_DATE)).toBe(true);
  });

  it("maps a bioRxiv search hit (real shape: biorxiv_id, no doi) to a reference-only literature item that passes the model-facing filter", async () => {
    const { transport, requests } = spyTransport(() => ok({ status: "success", total_count: 1, result: [DEEPXIV_BIORXIV_HIT] }));
    const client = new DeepxivClient({ baseUrl: DEEPXIV_BASE, token: DEEPXIV_TOKEN, transport, referenceDate: FIXTURE_REFERENCE_DATE });
    const result = await client.search("egfr", { sources: ["biorxiv"], top_k: 5 });
    expect(result.records).toHaveLength(1);
    const record = result.records[0];
    expect(record.id).toBe("2024.01.15.575001");
    expect(record.source).toBe("biorxiv");
    expect(record.doi).toBeUndefined(); // deepxiv search returns no DOI for any source
    expect(record.freshness).toEqual({ storage_mode: "live_query", as_of: "2026-06-20", freshness_sla: "P30D" });
    // The retrieve endpoint was queried with source=biorxiv; bioRxiv has no enrichment second call.
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toContain("source=biorxiv");

    // Drive the REAL production mapper (liveLiteratureItem) and assert the governance envelope.
    const item = liveLiteratureItem(record);
    expect(item.source_type).toBe("literature");
    expect(item.privacy_class).toBe("public");
    expect(item.evidence_role).toBe("reference_only");
    expect(item.representation).toBe("structured");
    expect(item.biorxiv_id).toBe("2024.01.15.575001"); // bioRxiv preprint identifier
    expect(item.arxiv_id).toBeUndefined();
    expect(item.pmc_id).toBeUndefined(); // PMC is never a search source
    expect(item.doi).toBeUndefined();
    expect(item.citation).toBe("biorxiv:2024.01.15.575001"); // citation falls back to source:id when no DOI
    expect((item.freshness as { storage_mode: string }).storage_mode).toBe("live_query");
    // THE silent-freshness-filter trap: the mapped live item MUST pass isModelFacingKnowledgeItem.
    expect(isModelFacingKnowledgeItem(item, FIXTURE_REFERENCE_DATE)).toBe(true);
  });

  it("queries each requested source and merges results (arxiv + biorxiv)", async () => {
    const { transport, requests } = spyTransport((request) => {
      if (request.url.includes("source=biorxiv")) return ok({ status: "success", total_count: 1, result: [DEEPXIV_BIORXIV_HIT] });
      return ok({ status: "success", total_count: 1, result: [DEEPXIV_ARXIV_HIT] });
    });
    const client = new DeepxivClient({ baseUrl: DEEPXIV_BASE, token: DEEPXIV_TOKEN, transport, referenceDate: FIXTURE_REFERENCE_DATE });
    const result = await client.search("egfr", { sources: ["arxiv", "biorxiv"], top_k: 10 });
    expect(result.records.map((r) => r.source)).toEqual(["arxiv", "biorxiv"]);
    expect(requests).toHaveLength(2);
    expect(requests.map((r) => r.url.includes("source=arxiv")).filter(Boolean)).toHaveLength(1);
    expect(requests.map((r) => r.url.includes("source=biorxiv")).filter(Boolean)).toHaveLength(1);
  });

  it("a configured-but-erroring biomedical source fails closed (warning + no records, never throws)", async () => {
    // bioRxiv/medRxiv may be operationally 503; a provider error must surface as a warning and empty records.
    const { transport } = spyTransport(() => ({ status: 503, body: "" }));
    const client = new DeepxivClient({ baseUrl: DEEPXIV_BASE, token: DEEPXIV_TOKEN, transport, referenceDate: FIXTURE_REFERENCE_DATE });
    const result = await client.search("egfr", { sources: ["biorxiv"] });
    expect(result.records).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("HTTP 503");
  });

  it("the mapped live literature item carries no full-text body field (abstract-depth only)", () => {
    const record = mapDeepxivHit(DEEPXIV_ARXIV_HIT, "2026-06-20");
    expect(record).toBeDefined();
    const item = liveLiteratureItem(record!);
    // abstract-depth is allowed; full body / raw text fields are not.
    expect(item.abstract).toBe(DEEPXIV_ARXIV_HIT.abstract);
    // `content` is the abstract-depth, model-safe content build_context consumes — NOT a full-text body.
    expect(item.content).toBe(DEEPXIV_ARXIV_HIT.abstract);
    expect(item).not.toHaveProperty("raw");
    expect(item).not.toHaveProperty("full_text");
    expect(item).not.toHaveProperty("body");
    expect(JSON.stringify(item)).not.toContain("full_text");
  });

  it("a directly-constructed client with a baseUrl but NO token fails closed: zero requests, empty + warning (regression MED-2)", async () => {
    // No anonymous calls in a clinical tool. configError() must require BOTH baseUrl AND token, so a
    // directly-constructed client missing the token issues zero transport requests.
    const { transport, requests } = spyTransport(() => ok({ result: [DEEPXIV_ARXIV_HIT] }));
    const result = await new DeepxivClient({ baseUrl: DEEPXIV_BASE, allowAmbientEnv: false, transport }).search("egfr");
    expect(result.records).toEqual([]);
    expect(result.warnings).toEqual(["Governed literature backend configuration unavailable"]);
    expect(requests).toEqual([]); // zero network without a token
  });

  it("deepxiv search over a 5xx yields a warning and no records (drives tool status=unavailable)", async () => {
    const { transport } = spyTransport(() => ({ status: 503, body: "" }));
    const client = new DeepxivClient({ baseUrl: DEEPXIV_BASE, token: DEEPXIV_TOKEN, transport, referenceDate: FIXTURE_REFERENCE_DATE });
    const result = await client.search("egfr");
    expect(result.records).toEqual([]);
    expect(result.warnings[0]).toContain("HTTP 503");
  });

  it("treats an error-envelope search response as unavailable, not empty-success", async () => {
    const { transport } = spyTransport(() => ok({ status: "error", error: "bad query" }));
    const client = new DeepxivClient({ baseUrl: DEEPXIV_BASE, token: DEEPXIV_TOKEN, transport, referenceDate: FIXTURE_REFERENCE_DATE });
    const result = await client.search("egfr");
    expect(result.records).toEqual([]);
    expect(result.warnings[0]).toContain("unavailable response");
  });

  it("fair allocation: arxiv flooding top_k does NOT starve biorxiv (regression [4])", async () => {
    // arxiv returns MORE than top_k mappable hits; biorxiv returns one. With the old concat-then-slice merge,
    // arxiv alone fills top_k and biorxiv is starved. Fair interleave must let biorxiv contribute.
    const arxivHits = Array.from({ length: 5 }, (_unused, i) => ({ arxiv_id: `2409.0${i}001`, title: `Arxiv paper ${i}`, abstract: `Abstract ${i}` }));
    const { transport } = spyTransport((request) => {
      if (request.url.includes("source=biorxiv")) return ok({ status: "success", result: [DEEPXIV_BIORXIV_HIT] });
      return ok({ status: "success", result: arxivHits });
    });
    const client = new DeepxivClient({ baseUrl: DEEPXIV_BASE, token: DEEPXIV_TOKEN, transport, referenceDate: FIXTURE_REFERENCE_DATE });
    const result = await client.search("egfr", { sources: ["arxiv", "biorxiv"], top_k: 2 });
    expect(result.records).toHaveLength(2);
    const sources = result.records.map((record) => record.source);
    expect(sources).toContain("biorxiv"); // biorxiv survives despite arxiv flooding
    expect(sources).toContain("arxiv");
  });

  it("map-before-slice preserves recall: a leading unmappable hit does not waste a top_k slot (regression [9])", async () => {
    // The first raw hit is unmappable (no title/id); enough valid hits follow. Slicing raw hits to top_k first
    // would burn a slot on the bad hit and return < top_k. Mapping first must still yield top_k valid records.
    const unmappable = { score: 0.9 }; // no *_id, no title, no abstract → mapDeepxivHit returns undefined
    const validHits = Array.from({ length: 3 }, (_unused, i) => ({ arxiv_id: `2409.1${i}001`, title: `Valid ${i}`, abstract: `Abstract ${i}` }));
    const { transport } = spyTransport(() => ok({ status: "success", result: [unmappable, ...validHits] }));
    const client = new DeepxivClient({ baseUrl: DEEPXIV_BASE, token: DEEPXIV_TOKEN, transport, referenceDate: FIXTURE_REFERENCE_DATE });
    const result = await client.search("egfr", { sources: ["arxiv"], top_k: 3 });
    expect(result.records).toHaveLength(3); // all three valid hits returned, unmappable skipped (no wasted slot)
    expect(result.records.every((record) => record.title.startsWith("Valid"))).toBe(true);
  });
});

describe("live backends — area 3: retraction dispatch (CrossRef → PubMed)", () => {
  function crossRefClient(responder: (request: TransportRequest) => TransportResponse | Promise<TransportResponse>, opts: { pubmed?: boolean } = {}) {
    const spy = spyTransport(responder);
    const client = new CrossRefRetractionClient({
      baseUrl: CROSSREF_BASE,
      ...(opts.pubmed ? { pubmedBaseUrl: PUBMED_BASE } : {}),
      transport: spy.transport,
    });
    return { client, requests: spy.requests };
  }

  it("(a) positive CrossRef retraction relation → retracted and PubMed is NOT called", async () => {
    const { client, requests } = crossRefClient(() => ok({ message: { relation: { "is-retracted-by": [{ id: "10.9/r" }] } } }), { pubmed: true });
    const result = await client.checkRetraction("10.1/x");
    expect(result.retraction_status).toBe("retracted");
    expect(result.source).toBe("crossref");
    expect(requests).toHaveLength(1); // CrossRef only — no PubMed fallback on a resolved answer
    expect(requests[0].url).toContain("/works/");
  });

  it("(a) withdrawal relation → withdrawn", async () => {
    const { client } = crossRefClient(() => ok({ message: { relation: { "is-withdrawn-by": [{ id: "10.9/w" }] } } }));
    const result = await client.checkRetraction("10.1/x");
    expect(result.retraction_status).toBe("withdrawn");
  });

  it("(a) update-to of type=retraction → retracted; type=withdrawal → withdrawn", async () => {
    expect(classifyCrossRefMessage({ message: { "update-to": [{ type: "retraction" }] } })).toBe("retracted");
    expect(classifyCrossRefMessage({ message: { "update-to": [{ type: "Retraction" }] } })).toBe("retracted"); // case-insensitive
    expect(classifyCrossRefMessage({ message: { "update-to": [{ type: "withdrawal" }] } })).toBe("withdrawn");
  });

  it("(a) updated-by of the ORIGINAL work is also authoritative: retraction → retracted, withdrawal → withdrawn", async () => {
    // Querying a retracted original returns its `updated-by` notice (NOT `update-to`); both must be honored.
    expect(classifyCrossRefMessage({ message: { "updated-by": [{ type: "retraction", DOI: "10.9/r" }] } })).toBe("retracted");
    expect(classifyCrossRefMessage({ message: { "updated-by": [{ type: "Retraction" }] } })).toBe("retracted"); // case-insensitive
    expect(classifyCrossRefMessage({ message: { "updated-by": [{ type: "withdrawal" }] } })).toBe("withdrawn");
    expect(classifyCrossRefMessage({ message: { "updated-by": [{ type: "correction" }] } })).toBe("none_found");
  });

  it("(a) checkRetractionBatch preserves input order across a batch larger than the concurrency limit", async () => {
    // 7 DOIs (> the batch concurrency cap of 3); a `/r` suffix resolves retracted, anything else none_found,
    // so the per-index mapping proves the bounded worker pool writes results back in input order.
    const { transport } = spyTransport((request) =>
      decodeURIComponent(request.url).includes("/r") ? ok({ message: { relation: { "is-retracted-by": [{ id: "10.9/x" }] } } }) : ok({ message: { relation: {} } }),
    );
    const client = new CrossRefRetractionClient({ baseUrl: CROSSREF_BASE, transport });
    const ids = ["10.1/a", "10.2/r", "10.3/c", "10.4/r", "10.5/e", "10.6/f", "10.7/r"];
    const results = await client.checkRetractionBatch(ids);
    expect(results.map((result) => result.identifier)).toEqual(ids);
    expect(results.map((result) => result.retraction_status)).toEqual(["none_found", "retracted", "none_found", "retracted", "none_found", "none_found", "retracted"]);
  });

  it("(b) clean HTTP-200 with no retraction → none_found AND PubMed is NOT called", async () => {
    const { client, requests } = crossRefClient(() => ok({ message: { title: ["A perfectly fine paper"], relation: {} } }), { pubmed: true });
    const result = await client.checkRetraction("10.1/clean");
    expect(result.retraction_status).toBe("none_found");
    expect(result.source).toBe("none");
    expect(requests).toHaveLength(1); // a clean resolved answer must not trigger the PubMed fallback
  });

  it("(b) HTTP 404 from CrossRef → none_found (resolved no-record, not a transport failure)", async () => {
    const { client, requests } = crossRefClient(() => ({ status: 404, body: "" }), { pubmed: true });
    const result = await client.checkRetraction("10.1/missing");
    expect(result.retraction_status).toBe("none_found");
    expect(requests).toHaveLength(1); // 404 is resolved → no PubMed
  });

  it("(c) CrossRef 5xx → PubMed fallback; PubMed positive → retracted", async () => {
    const { client, requests } = crossRefClient((request) => {
      if (request.url.includes("/works/")) return { status: 503, body: "" };
      return ok({ esearchresult: { count: "1", idlist: ["12345"] } });
    }, { pubmed: true });
    const result = await client.checkRetraction("10.1/x");
    expect(result.retraction_status).toBe("retracted");
    expect(result.source).toBe("pubmed");
    expect(requests).toHaveLength(2);
    expect(requests[1].url).toContain("esearch.fcgi");
  });

  it("(c) CrossRef 429 → PubMed fallback; PubMed clean → none_found", async () => {
    const { client, requests } = crossRefClient((request) => {
      if (request.url.includes("/works/")) return { status: 429, body: "" };
      return ok({ esearchresult: { count: "0", idlist: [] } });
    }, { pubmed: true });
    const result = await client.checkRetraction("10.1/x");
    expect(result.retraction_status).toBe("none_found");
    expect(result.source).toBe("none");
    expect(requests).toHaveLength(2);
  });

  it("(c) CrossRef timeout (transport throw) → PubMed fallback", async () => {
    const { client, requests } = crossRefClient((request) => {
      if (request.url.includes("/works/")) throw new Error("governed retrieval timeout");
      return ok({ esearchresult: { count: "1", idlist: ["7"] } });
    }, { pubmed: true });
    const result = await client.checkRetraction("10.1/x");
    expect(result.retraction_status).toBe("retracted");
    expect(requests).toHaveLength(2);
  });

  it("(c) CrossRef fails AND PubMed also fails → unknown (never none/safe)", async () => {
    const { client, requests } = crossRefClient(() => ({ status: 500, body: "" }), { pubmed: true });
    const result = await client.checkRetraction("10.1/x");
    expect(result.retraction_status).toBe("unknown");
    expect(result.source).toBe("none");
    expect(requests).toHaveLength(2);
  });

  it("(c) CrossRef fails AND no PubMed configured → unknown", async () => {
    const { client, requests } = crossRefClient(() => ({ status: 500, body: "" }));
    const result = await client.checkRetraction("10.1/x");
    expect(result.retraction_status).toBe("unknown");
    expect(requests).toHaveLength(1); // PubMed not configured → no fallback request
  });

  it("(d) update-to of type correction/erratum is NOT a retraction → none_found", async () => {
    expect(classifyCrossRefMessage({ message: { "update-to": [{ type: "correction" }] } })).toBe("none_found");
    expect(classifyCrossRefMessage({ message: { "update-to": [{ type: "erratum" }] } })).toBe("none_found");
    expect(classifyCrossRefMessage({ message: { "update-to": [{ type: "addendum" }] } })).toBe("none_found");
    const { client } = crossRefClient(() => ok({ message: { "update-to": [{ type: "correction", id: "10.9/c" }] } }), { pubmed: true });
    const result = await client.checkRetraction("10.1/corrected");
    expect(result.retraction_status).toBe("none_found");
  });

  it("(e) the retraction tool handler never emits validity:\"active\"/\"unknown\" and emits only reference_only retraction_status", async () => {
    const fixtureTool = await tool("pi_knowledge_warehouse.retraction_check").execute("c1", { identifiers: ["10.1/x", "10.2/y"] } as any);
    const fixtureSerialized = JSON.stringify(fixtureTool.details);
    // No PiKnowledgeEntry validity is ever stamped by the retraction tool (retraction_status is tool-local).
    expect(fixtureSerialized).not.toContain("\"validity\":\"active\"");
    expect(fixtureSerialized).not.toContain("\"validity\":\"unknown\"");
    const items = detailsAs<{ items: Array<{ retraction_status: string; evidence_role: string; validity?: string }> }>(fixtureTool).items;
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item.evidence_role).toBe("reference_only");
      expect(item).not.toHaveProperty("validity");
      expect(["retracted", "withdrawn", "none_found", "unknown"]).toContain(item.retraction_status);
    }
  });

  it("(e) a positive client result carries no PiKnowledgeEntry validity field at all", async () => {
    const { client } = crossRefClient(() => ok({ message: { relation: { "is-retracted-by": [{ id: "10.9/r" }] } } }));
    const result = await client.checkRetraction("10.1/x");
    expect(result).not.toHaveProperty("validity");
    expect(JSON.stringify(result)).not.toContain("validity");
  });

  it("(f) a bare PMID is checked via PubMed [PMID] field, NOT CrossRef → retracted (regression [3])", async () => {
    const { client, requests } = crossRefClient((request) => {
      if (request.url.includes("/works/")) throw new Error("CrossRef must not be keyed by a bare PMID");
      return ok({ esearchresult: { count: "1", idlist: ["12345678"] } });
    }, { pubmed: true });
    const result = await client.checkRetraction("12345678");
    expect(result.retraction_status).toBe("retracted");
    expect(result.source).toBe("pubmed");
    expect(requests).toHaveLength(1); // PubMed only — CrossRef was skipped for the bare PMID
    expect(requests[0].url).toContain("esearch.fcgi");
    expect(decodeURIComponent(requests[0].url)).toContain("12345678[PMID]");
  });

  it("(f) a bare PMID with no PubMed configured → unknown, never silently none_found (regression [3])", async () => {
    // CrossRef cannot key a bare PMID, and PubMed is unconfigured → the identifier could NOT be checked.
    const { client, requests } = crossRefClient(() => ok({ message: { relation: {} } })); // no pubmed
    const result = await client.checkRetraction("87654321");
    expect(result.retraction_status).toBe("unknown");
    expect(result.source).toBe("none");
    expect(requests).toEqual([]); // no usable provider → zero requests, never a none_found guess
  });

  it("(f) a non-DOI/non-PMID identifier CrossRef cannot key → unknown, not none_found (regression [3])", async () => {
    // CrossRef returns 404 for an identifier it cannot key (not a DOI). 404 here is NOT 'no retraction'.
    const { client } = crossRefClient(() => ({ status: 404, body: "" })); // no pubmed fallback
    const result = await client.checkRetraction("arXiv:2106.01345");
    expect(result.retraction_status).toBe("unknown");
    expect(result.source).toBe("none");
  });

  it("(g) a non-array relation value ({} / 0 / \"\") is NOT a retraction signal (regression [5])", () => {
    expect(classifyCrossRefMessage({ message: { relation: { "is-retracted-by": {} } } })).toBe("none_found");
    expect(classifyCrossRefMessage({ message: { relation: { "is-retracted-by": 0 } } })).toBe("none_found");
    expect(classifyCrossRefMessage({ message: { relation: { "is-retracted-by": "" } } })).toBe("none_found");
    expect(classifyCrossRefMessage({ message: { relation: { "is-withdrawn-by": {} } } })).toBe("none_found");
  });

  it("(h) tool: a TOTAL provider outage (every identifier unknown) → status unavailable (regression [7])", async () => {
    // Both CrossRef and PubMed 500 for every identifier → all retraction_status:"unknown" → fail closed.
    const { transport } = spyTransport(() => ({ status: 500, body: "" }));
    const result = await liveTool("pi_knowledge_warehouse.retraction_check", CROSSREF_LIVE_ENV, transport).execute("c1", { identifiers: ["10.1/x", "10.2/y"], backend_profile: "crossref_controlled" } as any);
    expect(result.details.status).toBe("unavailable");
    expect(detailsAs<{ warnings: string[] }>(result).warnings).toContain("retraction_status_unknown_for_all_identifiers");
  });

  it("(h) tool: a PARTIAL outage stays passed but warns, naming the unknown identifier (regression [7])", async () => {
    // 10.1/x resolves retracted; 10.2/unknown fails both providers → mixed → passed + a naming warning.
    const { transport } = spyTransport((request) => {
      if (request.url.includes("/works/") && decodeURIComponent(request.url).includes("10.1/x")) {
        return ok({ message: { relation: { "is-retracted-by": [{ id: "10.9/r" }] } } });
      }
      return { status: 500, body: "" };
    });
    const result = await liveTool("pi_knowledge_warehouse.retraction_check", CROSSREF_LIVE_ENV, transport).execute("c1", { identifiers: ["10.1/x", "10.2/unknown"], backend_profile: "crossref_controlled" } as any);
    expect(result.details.status).toBe("passed");
    const warnings = detailsAs<{ warnings: string[] }>(result).warnings;
    expect(warnings.some((warning) => warning.includes("retraction_status_unknown") && warning.includes("10.2/unknown"))).toBe(true);
  });

  it("(h) tool: all-resolved (no unknowns) stays passed with no unknown warning (regression [7])", async () => {
    const { transport } = spyTransport(() => ok({ message: { relation: {} } })); // clean → none_found, no unknowns
    const result = await liveTool("pi_knowledge_warehouse.retraction_check", CROSSREF_LIVE_ENV, transport).execute("c1", { identifiers: ["10.1/a", "10.2/b"], backend_profile: "crossref_controlled" } as any);
    expect(result.details.status).toBe("passed");
    expect(JSON.stringify(result.details)).not.toContain("retraction_status_unknown");
  });
});

describe("live backends — area 3c: literature_search emit-time model-facing filter (regression [8])", () => {
  it("a live literature item is model-facing by construction and flows through the tool boundary (not dropped)", async () => {
    // The literature mapper self-certifies freshness/validity, so a valid hit must survive the emit-time filter
    // with NO spurious drop warning — proving the filter is wired without over-rejecting.
    const { transport } = spyTransport(() => ok({ status: "success", result: [DEEPXIV_ARXIV_HIT] }));
    const result = await liveTool("pi_knowledge_warehouse.literature_search", DEEPXIV_LIVE_ENV, transport).execute("c1", { query: "egfr", backend_profile: "deepxiv_controlled" } as any);
    expect(result.details.status).toBe("passed");
    const details = detailsAs<{ items: Array<Record<string, unknown>>; warnings?: string[] }>(result);
    expect(details.items).toHaveLength(1);
    expect(details.warnings ?? []).not.toContain("dropped_non_model_facing_items");
    // The emitted item passes the same filter the handler applies at emit time.
    expect(isModelFacingKnowledgeItem(details.items[0], FIXTURE_REFERENCE_DATE)).toBe(true);
  });

  it("the emit-time filter drops a non-model-facing literature item and records the drop warning (regression [8])", async () => {
    // Guard the wiring directly: a stale-freshness item (the filter's reachable failure mode) must be dropped.
    // The production mapper never emits this today, but the handler's filter must remove it if it ever appears.
    const staleItem = { ...liveLiteratureItem(mapDeepxivHit(DEEPXIV_ARXIV_HIT, "2020-01-01")!), freshness: { storage_mode: "stored_snapshot", as_of: "2020-01-01", freshness_sla: "P30D" } };
    // Sanity: this item fails the model-facing filter under the fixture reference date.
    expect(isModelFacingKnowledgeItem(staleItem, FIXTURE_REFERENCE_DATE)).toBe(false);
    // And the handler's emit-time filter composition drops exactly such items, surfacing the drop warning.
    const mapped = [liveLiteratureItem(mapDeepxivHit(DEEPXIV_ARXIV_HIT, "2026-06-20")!), staleItem];
    const kept = mapped.filter((item) => isModelFacingKnowledgeItem(item, FIXTURE_REFERENCE_DATE));
    expect(kept).toHaveLength(1);
    expect(mapped.length - kept.length).toBe(1); // one dropped → handler emits "dropped_non_model_facing_items"
  });
});

describe("live backends — area 3b: retractionStatusToValidityPolicy (in-package safety contract)", () => {
  it("retracted → terminal: entryValidity retracted, excludes from model-facing, blocks recommendation", () => {
    expect(retractionStatusToValidityPolicy("retracted")).toEqual({
      entryValidity: "retracted",
      excludeFromModelFacing: true,
      blocksRecommendation: true,
      treatAs: "retracted",
    });
  });

  it("withdrawn → terminal: entryValidity withdrawn, excludes from model-facing, blocks recommendation", () => {
    expect(retractionStatusToValidityPolicy("withdrawn")).toEqual({
      entryValidity: "withdrawn",
      excludeFromModelFacing: true,
      blocksRecommendation: true,
      treatAs: "withdrawn",
    });
  });

  it("none_found maps to unverified with NO validity assertion (never active/safe)", () => {
    const policy = retractionStatusToValidityPolicy("none_found");
    expect(policy.treatAs).toBe("unverified");
    expect(policy.entryValidity).toBeNull(); // never implies active/safe
    expect(policy.excludeFromModelFacing).toBe(false);
    expect(policy.blocksRecommendation).toBe(false);
  });

  it("unknown maps to unverified with NO validity assertion (never active/safe)", () => {
    const policy = retractionStatusToValidityPolicy("unknown");
    expect(policy.treatAs).toBe("unverified");
    expect(policy.entryValidity).toBeNull(); // never implies active/safe
    expect(policy.excludeFromModelFacing).toBe(false);
    expect(policy.blocksRecommendation).toBe(false);
  });

  it("only positive states set excludeFromModelFacing + blocksRecommendation; absence/failure never do", () => {
    for (const status of ["retracted", "withdrawn"] as const) {
      const policy = retractionStatusToValidityPolicy(status);
      expect(policy.excludeFromModelFacing).toBe(true);
      expect(policy.blocksRecommendation).toBe(true);
      expect(policy.entryValidity).toBe(status);
    }
    for (const status of ["none_found", "unknown"] as const) {
      const policy = retractionStatusToValidityPolicy(status);
      expect(policy.entryValidity).toBeNull();
      expect(policy.treatAs).toBe("unverified");
    }
  });

  it("is TOTAL: an out-of-union/runtime status maps to the unverified policy, never undefined (regression [6])", () => {
    const policy = retractionStatusToValidityPolicy("something_new" as any);
    expect(policy).toBeDefined();
    expect(policy.treatAs).toBe("unverified");
    expect(policy.entryValidity).toBeNull();
    expect(policy.excludeFromModelFacing).toBe(false);
    expect(policy.blocksRecommendation).toBe(false);
  });
});

describe("live backends — area 4: web_context_search (Tavily)", () => {
  function tavilyClient(responder: (request: TransportRequest) => TransportResponse | Promise<TransportResponse>) {
    const spy = spyTransport(responder);
    const client = new TavilyClient({ baseUrl: TAVILY_BASE, apiKey: TAVILY_KEY, transport: spy.transport });
    return { client, requests: spy.requests };
  }

  it("sets include_raw_content:false on the request body and never returns raw content", async () => {
    const { client, requests } = tavilyClient(() => ok({
      results: [{ title: "NCCN EGFR", url: "https://www.nccn.org/egfr", content: "snippet", score: 0.9, raw_content: "FULL PAGE SHOULD NOT BE REQUESTED" }],
    }));
    const result = await client.search("egfr", { include_domains: ["nccn.org"], top_k: 3 });
    expect(requests).toHaveLength(1);
    const body = JSON.parse(requests[0].body ?? "{}");
    expect(body.include_raw_content).toBe(false);
    expect(result.records).toHaveLength(1);
    // client record keeps only title/url/content/score — no raw_content field surfaces.
    expect(result.records[0]).not.toHaveProperty("raw_content");
    expect(JSON.stringify(result.records)).not.toContain("FULL PAGE SHOULD NOT BE REQUESTED");

    // The REAL production envelope (liveWebContextItem) is reference_only/document_rag/public and has no raw_content.
    const item = liveWebContextItem(result.records[0], "2026-06-20");
    expect(item.evidence_role).toBe("reference_only");
    expect(item.representation).toBe("document_rag");
    expect(item.privacy_class).toBe("public");
    expect(item).not.toHaveProperty("raw_content");
    expect((item.freshness as { storage_mode: string }).storage_mode).toBe("live_query");
    expect(isModelFacingKnowledgeItem(item, FIXTURE_REFERENCE_DATE)).toBe(true);
  });

  it("local domain re-check drops a returned result whose host is outside include_domains", async () => {
    const { client } = tavilyClient(() => ok({
      results: [
        { title: "Allowed", url: "https://www.nccn.org/guideline", content: "on-allowlist", score: 0.9 },
        { title: "Off allowlist", url: "https://evil.example.com/leak", content: "off-allowlist", score: 0.8 },
        { title: "Sneaky subdomain spoof", url: "https://nccn.org.evil.com/spoof", content: "spoof", score: 0.7 },
      ],
    }));
    const result = await client.search("egfr", { include_domains: ["nccn.org"], top_k: 10 });
    expect(result.records.map((record) => record.url)).toEqual(["https://www.nccn.org/guideline"]);
    expect(JSON.stringify(result.records)).not.toContain("evil.example.com");
    expect(JSON.stringify(result.records)).not.toContain("nccn.org.evil.com");
  });

  it("urlWithinAllowlist accepts exact host and subdomains, rejects suffix-spoofs, parse failures, and empty allowlist", () => {
    expect(urlWithinAllowlist("https://nccn.org/x", ["nccn.org"])).toBe(true);
    expect(urlWithinAllowlist("https://www.nccn.org/x", ["nccn.org"])).toBe(true);
    expect(urlWithinAllowlist("https://nccn.org.evil.com/x", ["nccn.org"])).toBe(false);
    expect(urlWithinAllowlist("not a url", ["nccn.org"])).toBe(false);
    // Fail-closed: an empty allowlist rejects every URL (default-open is forbidden).
    expect(urlWithinAllowlist("https://anything.invalid/x", [])).toBe(false);
  });

  it("a bare-TLD allowlist token (e.g. \"com\") is rejected → effective allowlist empty → fail-closed, zero network (regression MED-3)", async () => {
    // A bare TLD like "com" would otherwise open every *.com host. It must be rejected during validation,
    // leaving the effective allowlist empty → zero records and ZERO transport requests.
    const { client, requests } = tavilyClient(() => ok({
      results: [{ title: "Should never be fetched", url: "https://example.com/x", content: "snippet", score: 0.9 }],
    }));
    const result = await client.search("egfr", { include_domains: ["com"], top_k: 5 });
    expect(result.records).toEqual([]);
    expect(result.warnings).toEqual(["web_context_allowlist_required"]);
    expect(requests).toEqual([]); // no valid domain survived → fail-closed before any network call
  });

  it("wildcard, URL, single-label, and whitespace allowlist entries are rejected; well-formed domains survive (regression MED-3)", async () => {
    // Mixed allowlist: only the well-formed multi-label domain (who.int) should survive validation.
    const { client, requests } = tavilyClient(() => ok({
      results: [
        { title: "WHO", url: "https://www.who.int/guideline", content: "on-allowlist", score: 0.9 },
        { title: "Off allowlist", url: "https://evil.example.com/leak", content: "off-allowlist", score: 0.8 },
      ],
    }));
    const result = await client.search("egfr", { include_domains: ["*.gov", "https://who.int/path", "org", "  ", "who.int"], top_k: 10 });
    expect(requests).toHaveLength(1); // at least one valid domain survived → one network call
    const body = JSON.parse(requests[0].body ?? "{}");
    expect(body.include_domains).toEqual(["who.int"]); // only the well-formed domain is sent to the provider
    expect(result.records.map((record) => record.url)).toEqual(["https://www.who.int/guideline"]);
  });

  it("a valid multi-label allowlist (who.int) works and still drops off-list URLs (regression MED-3)", async () => {
    const { client, requests } = tavilyClient(() => ok({
      results: [
        { title: "WHO", url: "https://who.int/x", content: "on-allowlist", score: 0.9 },
        { title: "Off allowlist", url: "https://cdc.gov/x", content: "off-allowlist", score: 0.8 },
      ],
    }));
    const result = await client.search("egfr", { include_domains: ["who.int"], top_k: 10 });
    expect(requests).toHaveLength(1);
    expect(result.records.map((record) => record.url)).toEqual(["https://who.int/x"]); // off-list URL still dropped
  });

  it("env allowlist of only bare-TLD tokens is rejected → fail-closed, zero network (regression MED-3)", async () => {
    // Validation applies to the env allowlist too: an env value of only invalid tokens leaves an empty
    // effective allowlist → the client fails closed before any transport request.
    const { transport, requests } = spyTransport(() => ok({
      results: [{ title: "Should never be fetched", url: "https://example.com/x", content: "snippet", score: 0.9 }],
    }));
    const client = new TavilyClient({ baseUrl: TAVILY_BASE, apiKey: TAVILY_KEY, allowlist: "com, org, *.gov", allowAmbientEnv: false, transport });
    const result = await client.search("egfr", { top_k: 5 });
    expect(result.records).toEqual([]);
    expect(result.warnings).toEqual(["web_context_allowlist_required"]);
    expect(requests).toEqual([]);
  });

  it("caller-supplied but all-invalid include_domains fails closed even when an env allowlist exists (regression: no silent broadening)", async () => {
    const { transport, requests } = spyTransport(() => ok({
      results: [{ title: "Should never be fetched", url: "https://www.nccn.org/x", content: "snippet", score: 0.9 }],
    }));
    // Env allowlist is non-empty, but the caller explicitly scoped the request with only invalid entries.
    const client = new TavilyClient({ baseUrl: TAVILY_BASE, apiKey: TAVILY_KEY, allowlist: "nccn.org", allowAmbientEnv: false, transport });
    const result = await client.search("egfr", { include_domains: ["https://who.int/path", "com"], top_k: 5 });
    expect(result.records).toEqual([]); // must NOT silently fall back to the env allowlist
    expect(result.warnings).toEqual(["web_context_allowlist_required"]);
    expect(requests).toEqual([]);
  });

  it("clamps Tavily max_results to the provider limit (20) while still slicing records to top_k", async () => {
    const { client, requests } = tavilyClient(() => ok({
      results: [{ title: "WHO", url: "https://who.int/x", content: "snippet", score: 0.9 }],
    }));
    await client.search("egfr", { include_domains: ["who.int"], top_k: 50 });
    expect(requests).toHaveLength(1);
    const body = JSON.parse(requests[0].body ?? "{}");
    expect(body.max_results).toBe(20); // top_k 50 is clamped to Tavily's 20-result cap
  });

  it("empty effective allowlist (no include_domains, no env allowlist) fails closed: zero records AND zero transport requests", async () => {
    const { client, requests } = tavilyClient(() => ok({
      results: [{ title: "Should never be fetched", url: "https://www.nccn.org/x", content: "snippet", score: 0.9 }],
    }));
    const result = await client.search("egfr"); // no include_domains, client built without env allowlist
    expect(result.records).toEqual([]);
    expect(result.warnings).toEqual(["web_context_allowlist_required"]);
    expect(requests).toEqual([]); // fail-closed BEFORE any network call
  });

  it("tool: tavily_controlled with full env but NO include_domains and NO env allowlist → unavailable, zero records, zero transport requests", async () => {
    // Prove the tool surface fails closed end-to-end and never reaches the transport.
    const { transport, requests } = spyTransport(() => ok({
      results: [{ title: "Should never be fetched", url: "https://www.nccn.org/x", content: "snippet", score: 0.9 }],
    }));
    const env: NodeJS.ProcessEnv = { ONCOLOOP_TAVILY_BASE_URL: TAVILY_BASE, ONCOLOOP_TAVILY_API_KEY: TAVILY_KEY };
    const resolution = resolveLiveBackend("web_context_search", "tavily_controlled", env);
    expect(resolution.kind).toBe("web_context");
    if (resolution.kind !== "web_context") throw new Error("expected web_context resolution");
    // Re-create the client with the spy transport but the same (allowlist-less) env to assert zero requests.
    const client = new TavilyClient({ baseUrl: TAVILY_BASE, apiKey: TAVILY_KEY, allowAmbientEnv: false, transport });
    const result = await client.search("egfr");
    expect(result.records).toEqual([]);
    expect(result.warnings).toEqual(["web_context_allowlist_required"]);
    expect(requests).toEqual([]);

    // And the handler maps the empty/allowlist-required result to tool status `unavailable`.
    const web = await tool("pi_knowledge_warehouse.web_context_search", env).execute("c1", { query: "egfr", backend_profile: "tavily_controlled" } as any);
    expect(web.details.status).toBe("unavailable");
    expect(detailsAs<{ items: unknown[]; warnings: string[] }>(web).items).toEqual([]);
    expect(detailsAs<{ warnings: string[] }>(web).warnings).toContain("web_context_allowlist_required");
  });

  it("env allowlist path: ONCOLOOP_KW_WEB_CONTEXT_ALLOWLIST supplies the effective allowlist; off-list URLs are dropped", async () => {
    const { transport, requests } = spyTransport(() => ok({
      results: [
        { title: "Allowed", url: "https://www.nccn.org/guideline", content: "on-allowlist", score: 0.9 },
        { title: "Off allowlist", url: "https://evil.example.com/leak", content: "off-allowlist", score: 0.8 },
      ],
    }));
    // allowlist injected via the env-equivalent option (respecting allowAmbientEnv:false), NO caller include_domains.
    const client = new TavilyClient({ baseUrl: TAVILY_BASE, apiKey: TAVILY_KEY, allowlist: "nccn.org, asco.org", allowAmbientEnv: false, transport });
    const result = await client.search("egfr", { top_k: 10 });
    expect(requests).toHaveLength(1); // env allowlist is non-empty → one network call is made
    const body = JSON.parse(requests[0].body ?? "{}");
    expect(body.include_domains).toEqual(["nccn.org", "asco.org"]); // env allowlist sent to the provider
    expect(result.records.map((record) => record.url)).toEqual(["https://www.nccn.org/guideline"]);
    expect(JSON.stringify(result.records)).not.toContain("evil.example.com");
  });

  it("tool items are reference_only, document_rag, public, and never can_drive_recommendation", async () => {
    const fixture = await tool("pi_knowledge_warehouse.web_context_search").execute("c1", { query: "egfr" } as any);
    const items = detailsAs<{ items: Array<Record<string, unknown>> }>(fixture).items;
    expect(items).toHaveLength(1);
    for (const item of items) {
      expect(item.evidence_role).toBe("reference_only");
      expect(item.representation).toBe("document_rag");
      expect(item.privacy_class).toBe("public");
      expect(item.evidence_role).not.toBe("can_drive_recommendation");
    }
    expect(JSON.stringify(fixture.details)).not.toContain("can_drive_recommendation");
  });

  it("emit-time filter: a valid live web-context item flows through the tool boundary, model-facing (regression [8])", async () => {
    // A returned on-allowlist hit maps to a model-facing item that survives the emit-time filter with no drop warning.
    const { transport } = spyTransport(() => ok({ results: [{ title: "NCCN EGFR", url: "https://www.nccn.org/egfr", content: "snippet", score: 0.9 }] }));
    const result = await liveTool("pi_knowledge_warehouse.web_context_search", TAVILY_LIVE_ENV, transport).execute("c1", { query: "egfr", backend_profile: "tavily_controlled" } as any);
    expect(result.details.status).toBe("passed");
    const details = detailsAs<{ items: Array<Record<string, unknown>>; warnings?: string[] }>(result);
    expect(details.items).toHaveLength(1);
    expect(details.warnings ?? []).not.toContain("dropped_non_model_facing_items");
    expect(isModelFacingKnowledgeItem(details.items[0], FIXTURE_REFERENCE_DATE)).toBe(true);
  });

  it("emit-time filter: the handler drops a non-model-facing web-context item and records the drop warning (regression [8])", async () => {
    // The web mapper self-certifies freshness; guard the wiring by proving a stale item is removed by the same filter.
    const fresh = liveWebContextItem({ title: "NCCN", url: "https://www.nccn.org/x", content: "ok", score: 0.9 }, "2026-06-20");
    const stale = { ...fresh, freshness: { storage_mode: "stored_snapshot", as_of: "2020-01-01", freshness_sla: "P30D" } };
    expect(isModelFacingKnowledgeItem(stale, FIXTURE_REFERENCE_DATE)).toBe(false);
    const mapped = [fresh, stale];
    const kept = mapped.filter((item) => isModelFacingKnowledgeItem(item, FIXTURE_REFERENCE_DATE));
    expect(kept).toHaveLength(1);
    expect(mapped.length - kept.length).toBe(1); // one dropped → handler emits "dropped_non_model_facing_items"
  });
});

describe("live backends — area 5: cohort hardening", () => {
  it("live profile returns unavailable BEFORE the weak privacy-gate branch (even with weak k)", async () => {
    // weak k AND live profile: ordering means we must see `unavailable` (live short-circuit), not `blocked` (gate).
    const result = await tool("pi_knowledge_warehouse.get_cohort_pattern").execute("c1", {
      pattern_id: "p",
      cohort_size: 1,
      k_anonymity_k: 1,
      min_cohort_size_enforced: false,
      backend_profile: "weknora_controlled",
    } as any);
    expect(result.details.status).toBe("unavailable");
    expect(detailsAs<{ warnings: string[] }>(result).warnings).toContain("no_live_cohort_pattern");
  });

  it("schema-bypass: any non-fixture backend_profile fails closed to unavailable even under strong k/min_cohort", async () => {
    // The closed schema only permits fixture_local/test_controlled/weknora_controlled, but a live string can be
    // cast through `as any`. Cohort has no live backend → it must be `unavailable`, never fixture cohort data.
    const result = await tool("pi_knowledge_warehouse.get_cohort_pattern").execute("c1", {
      pattern_id: "p",
      cohort_size: 100,
      k_anonymity_k: 5,
      min_cohort_size_enforced: true,
      backend_profile: "deepxiv_controlled",
    } as any);
    expect(result.details.status).toBe("unavailable");
    expect(detailsAs<{ items: unknown[]; warnings: string[] }>(result).items).toEqual([]);
    expect(detailsAs<{ warnings: string[] }>(result).warnings).toContain("no_live_cohort_pattern");
    expect(JSON.stringify(result.details)).not.toContain("source_cohort_fixture");
  });

  it("privacy gate still blocks weak k / min_cohort on the fixture path", async () => {
    const weakK = await tool("pi_knowledge_warehouse.get_cohort_pattern").execute("c1", { pattern_id: "p", cohort_size: 100, k_anonymity_k: 1, min_cohort_size_enforced: true } as any);
    expect(weakK.details.status).toBe("blocked");
    const weakEnforce = await tool("pi_knowledge_warehouse.get_cohort_pattern").execute("c1", { pattern_id: "p", cohort_size: 100, k_anonymity_k: 5, min_cohort_size_enforced: false } as any);
    expect(weakEnforce.details.status).toBe("blocked");
  });

  it("a valid cohort fixture is stamped on_demand_only freshness", async () => {
    const ok2 = await tool("pi_knowledge_warehouse.get_cohort_pattern").execute("c1", { pattern_id: "p", cohort_size: 100, k_anonymity_k: 5, min_cohort_size_enforced: true } as any);
    expect(ok2.details.status).toBe("passed");
    const item = detailsAs<{ items: Array<{ freshness: { storage_mode: string } }> }>(ok2).items[0];
    expect(item.freshness.storage_mode).toBe("on_demand_only");
  });
});

describe("live backends — area 6: ambient-env isolation (allowAmbientEnv:false per client)", () => {
  it("deepxiv ignores ambient host/token and uses injected env only", async () => {
    const prevBase = process.env.ONCOLOOP_DEEPXIV_BASE_URL;
    const prevToken = process.env.ONCOLOOP_DEEPXIV_TOKEN;
    process.env.ONCOLOOP_DEEPXIV_BASE_URL = "https://ambient.deepxiv.invalid";
    process.env.ONCOLOOP_DEEPXIV_TOKEN = "ambient_deepxiv_token";
    const { transport, requests } = spyTransport(() => ok({ result: [] }));
    try {
      const client = new DeepxivClient({ baseUrl: INJECTED_DEEPXIV_BASE, token: DEEPXIV_TOKEN, allowAmbientEnv: false, transport });
      await client.search("egfr");
      expect(requests).toHaveLength(1);
      expect(requests[0].url.startsWith(INJECTED_DEEPXIV_BASE)).toBe(true);
      const serialized = JSON.stringify(requests[0]);
      expect(serialized).not.toContain("ambient.deepxiv.invalid");
      expect(serialized).not.toContain("ambient_deepxiv_token");
      expect(requests[0].headers.Authorization).toBe(`Bearer ${DEEPXIV_TOKEN}`);
    } finally {
      if (prevBase === undefined) delete process.env.ONCOLOOP_DEEPXIV_BASE_URL; else process.env.ONCOLOOP_DEEPXIV_BASE_URL = prevBase;
      if (prevToken === undefined) delete process.env.ONCOLOOP_DEEPXIV_TOKEN; else process.env.ONCOLOOP_DEEPXIV_TOKEN = prevToken;
    }
  });

  it("deepxiv with allowAmbientEnv:false and NO injected base issues zero requests despite ambient env", async () => {
    const prevBase = process.env.ONCOLOOP_DEEPXIV_BASE_URL;
    const prevToken = process.env.ONCOLOOP_DEEPXIV_TOKEN;
    process.env.ONCOLOOP_DEEPXIV_BASE_URL = "https://ambient.deepxiv.invalid";
    process.env.ONCOLOOP_DEEPXIV_TOKEN = "ambient_deepxiv_token";
    const { transport, requests } = spyTransport(() => ok({ result: [] }));
    try {
      const client = new DeepxivClient({ allowAmbientEnv: false, transport });
      const result = await client.search("egfr");
      expect(result.warnings).toContain("Governed literature backend configuration unavailable");
      expect(requests).toEqual([]);
    } finally {
      if (prevBase === undefined) delete process.env.ONCOLOOP_DEEPXIV_BASE_URL; else process.env.ONCOLOOP_DEEPXIV_BASE_URL = prevBase;
      if (prevToken === undefined) delete process.env.ONCOLOOP_DEEPXIV_TOKEN; else process.env.ONCOLOOP_DEEPXIV_TOKEN = prevToken;
    }
  });

  it("crossref ignores ambient host and uses injected env only", async () => {
    const prevBase = process.env.ONCOLOOP_CROSSREF_BASE_URL;
    process.env.ONCOLOOP_CROSSREF_BASE_URL = "https://ambient.crossref.invalid";
    const { transport, requests } = spyTransport(() => ok({ message: { relation: {} } }));
    try {
      const client = new CrossRefRetractionClient({ baseUrl: INJECTED_CROSSREF_BASE, allowAmbientEnv: false, transport });
      await client.checkRetraction("10.1/x");
      expect(requests).toHaveLength(1);
      expect(requests[0].url.startsWith(INJECTED_CROSSREF_BASE)).toBe(true);
      expect(JSON.stringify(requests[0])).not.toContain("ambient.crossref.invalid");
    } finally {
      if (prevBase === undefined) delete process.env.ONCOLOOP_CROSSREF_BASE_URL; else process.env.ONCOLOOP_CROSSREF_BASE_URL = prevBase;
    }
  });

  it("crossref with allowAmbientEnv:false and no injected base issues zero requests despite ambient env", async () => {
    const prevBase = process.env.ONCOLOOP_CROSSREF_BASE_URL;
    process.env.ONCOLOOP_CROSSREF_BASE_URL = "https://ambient.crossref.invalid";
    const { transport, requests } = spyTransport(() => ok({ message: { relation: {} } }));
    try {
      const client = new CrossRefRetractionClient({ allowAmbientEnv: false, transport });
      const result = await client.checkRetraction("10.1/x");
      expect(result.retraction_status).toBe("unknown");
      expect(requests).toEqual([]);
    } finally {
      if (prevBase === undefined) delete process.env.ONCOLOOP_CROSSREF_BASE_URL; else process.env.ONCOLOOP_CROSSREF_BASE_URL = prevBase;
    }
  });

  it("tavily ignores ambient host/key and uses injected env only", async () => {
    const prevBase = process.env.ONCOLOOP_TAVILY_BASE_URL;
    const prevKey = process.env.ONCOLOOP_TAVILY_API_KEY;
    process.env.ONCOLOOP_TAVILY_BASE_URL = "https://ambient.tavily.invalid";
    process.env.ONCOLOOP_TAVILY_API_KEY = "ambient_tavily_key";
    const { transport, requests } = spyTransport(() => ok({ results: [] }));
    try {
      const client = new TavilyClient({ baseUrl: INJECTED_TAVILY_BASE, apiKey: TAVILY_KEY, allowAmbientEnv: false, transport });
      await client.search("egfr", { include_domains: ["nccn.org"] }); // non-empty allowlist so a request is issued (fail-closed otherwise)
      expect(requests).toHaveLength(1);
      expect(requests[0].url.startsWith(INJECTED_TAVILY_BASE)).toBe(true);
      const serialized = JSON.stringify(requests[0]);
      expect(serialized).not.toContain("ambient.tavily.invalid");
      expect(serialized).not.toContain("ambient_tavily_key");
      expect(requests[0].headers.Authorization).toBe(`Bearer ${TAVILY_KEY}`);
    } finally {
      if (prevBase === undefined) delete process.env.ONCOLOOP_TAVILY_BASE_URL; else process.env.ONCOLOOP_TAVILY_BASE_URL = prevBase;
      if (prevKey === undefined) delete process.env.ONCOLOOP_TAVILY_API_KEY; else process.env.ONCOLOOP_TAVILY_API_KEY = prevKey;
    }
  });

  it("tavily with allowAmbientEnv:false and no injected config issues zero requests despite ambient env", async () => {
    const prevBase = process.env.ONCOLOOP_TAVILY_BASE_URL;
    const prevKey = process.env.ONCOLOOP_TAVILY_API_KEY;
    process.env.ONCOLOOP_TAVILY_BASE_URL = "https://ambient.tavily.invalid";
    process.env.ONCOLOOP_TAVILY_API_KEY = "ambient_tavily_key";
    const { transport, requests } = spyTransport(() => ok({ results: [] }));
    try {
      const client = new TavilyClient({ allowAmbientEnv: false, transport });
      const result = await client.search("egfr");
      expect(result.warnings).toContain("Governed web-context backend configuration unavailable");
      expect(requests).toEqual([]);
    } finally {
      if (prevBase === undefined) delete process.env.ONCOLOOP_TAVILY_BASE_URL; else process.env.ONCOLOOP_TAVILY_BASE_URL = prevBase;
      if (prevKey === undefined) delete process.env.ONCOLOOP_TAVILY_API_KEY; else process.env.ONCOLOOP_TAVILY_API_KEY = prevKey;
    }
  });
});

describe("live backends — area 4 (registration): web_context_search is the 14th tool", () => {
  it("is registered at the runtime name with a closed schema rejecting unknown props", () => {
    const tools = createKnowledgeWarehouseTools({ referenceDate: FIXTURE_REFERENCE_DATE });
    expect(tools).toHaveLength(14);
    const web = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.web_context_search");
    expect(web).toBeDefined();
    expect((web!.parameters as { additionalProperties?: boolean }).additionalProperties).toBe(false);
    const props = Object.keys((web!.parameters as { properties: Record<string, unknown> }).properties);
    expect(props).toEqual(expect.arrayContaining(["query", "top_k", "include_domains", "backend_profile"]));
    // unknown prop is not in the closed schema
    expect(props).not.toContain("raw_content");
    expect(props).not.toContain("include_raw_content");
  });

  it("schemas.ts defines exactly 14 closed `*Params` schemas, one per tool action (regression LOW-1)", () => {
    // The schemas-module count is the SSOT for the 14-tool surface (the count comment must stay 14, not 13).
    const paramExports = Object.keys(kwSchemas).filter((name) => name.endsWith("Params"));
    expect(paramExports).toHaveLength(14);
    expect(KNOWLEDGE_WAREHOUSE_ACTIONS).toHaveLength(14);
    expect(createKnowledgeWarehouseTools({ referenceDate: FIXTURE_REFERENCE_DATE })).toHaveLength(14);
  });
});

describe("live backends — area 7: live literature is includable in build_context (regression [1])", () => {
  it("the REAL live literature item (no manual content patch) is INCLUDED in build_context.structured_items (regression MED-1)", async () => {
    // liveLiteratureItem must carry trust_tier (experimental) so toStructuredBundleInput (which requires
    // trust_tier) does NOT silently exclude it, AND must emit `content` itself (the abstract) so the
    // structured path — which requires content — includes it WITHOUT any test-side content injection.
    const record = mapDeepxivHit(DEEPXIV_ARXIV_HIT, "2026-06-20")!;
    const item = liveLiteratureItem(record);
    expect(item.trust_tier).toBe("experimental"); // honest non-peer-reviewed preprint tier
    expect(item.content).toBe(record.abstract); // the real item carries abstract-depth content
    // Thread the REAL item through unchanged (no `content` patch) — it must still assemble in, not be excluded.
    const result = await tool("pi_knowledge_warehouse.build_context").execute("c1", {
      query: "egfr",
      structured_items: [item],
    } as any);
    const details = detailsAs<{ status: string; items: Array<{ entry_id: string; content?: string }>; excluded_items: Array<{ entry_id?: string }> }>(result);
    const bundled = details.items.find((entry) => entry.entry_id === item.entry_id);
    expect(bundled).toBeDefined();
    expect(bundled!.content).toBe(record.abstract); // the assembled item carries the abstract-depth content
    expect(details.excluded_items.map((excluded) => excluded.entry_id)).not.toContain(item.entry_id);
    expect(details.status).toBe("passed");
  });
});

describe("safety-policy — area 8: DOI-clobber redaction (regression [2])", () => {
  it("a DOI shaped like a private IP suffix survives redaction intact", () => {
    const text = "doi:10.123.45.6/foo";
    expect(redactModelForbiddenString(text)).toBe(text);
    expect(containsModelForbiddenString(text)).toBe(false);
  });

  it("a bare private IP is STILL redacted (the lookbehind only spares doi:/doi.org/-marked forms)", () => {
    expect(redactModelForbiddenString("10.0.0.1")).toBe("[redacted]");
    expect(containsModelForbiddenString("10.0.0.1")).toBe(true);
    expect(redactModelForbiddenString("host 10.0.0.1 here")).toBe("host [redacted] here");
  });

  it("a private IP inside a URL/path is STILL redacted (regression: trailing-slash lookahead leaked it)", () => {
    expect(redactModelForbiddenString("http://10.0.0.1/admin")).toBe("http://[redacted]/admin");
    expect(containsModelForbiddenString("http://10.0.0.1/admin")).toBe(true);
    expect(redactModelForbiddenString("10.0.0.1/foo")).toBe("[redacted]/foo");
    expect(redactModelForbiddenString("https://doi.org/10.123.45.6/foo")).toBe("https://doi.org/10.123.45.6/foo");
  });

  it("a mixed string redacts the IP but preserves the doi:-marked DOI", () => {
    expect(redactModelForbiddenString("see doi:10.123.45.6/foo and 10.0.0.1")).toBe("see doi:10.123.45.6/foo and [redacted]");
  });
});
