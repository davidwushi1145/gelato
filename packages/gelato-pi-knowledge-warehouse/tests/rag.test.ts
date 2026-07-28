import { describe, expect, it } from "vitest";
import { InMemoryRagBackend, createKnowledgeWarehouseTools } from "../src/index.ts";
import {
  WEKNORA_CHUNK_EXCLUSION_REASONS,
  WeKnoraClient,
  classifyWeKnoraChunk,
  inspectWeKnoraHybridSearchEnvelope,
  mapWeKnoraHybridSearchResponse,
  parseWeKnoraTimeoutMs,
  type TransportRequest,
  type WeKnoraTransport,
} from "../src/retrieval/weknora-client.ts";
import type { KnowledgeRagSnippet, RagBackend } from "../src/retrieval/rag-backend.ts";
import { FIXTURE_REFERENCE_DATE, makeFixtureFreshness } from "../src/fixture-freshness.ts";

function toolWithBackend(ragBackend: RagBackend) {
  const found = createKnowledgeWarehouseTools({ ragBackend, referenceDate: FIXTURE_REFERENCE_DATE }).find((candidate) => candidate.name === "pi_knowledge_warehouse.search_document_rag");
  if (!found) throw new Error("search_document_rag missing");
  return found;
}

function fresh(): NonNullable<KnowledgeRagSnippet["freshness"]> {
  return { ...makeFixtureFreshness(FIXTURE_REFERENCE_DATE) };
}

function detailsAs<T extends Record<string, unknown>>(result: { details: unknown }): T {
  return result.details as T;
}

describe("knowledge warehouse RAG backends", () => {
  it("uses in-memory backend by default without network and returns reference-only snippets", async () => {
    const result = await toolWithBackend(new InMemoryRagBackend(undefined, { referenceDate: FIXTURE_REFERENCE_DATE })).execute("call_1", { query: "ONCOLOOP", top_k: 5 } as any);
    const snippets = detailsAs<{ snippets: Array<{ chunk_id?: string }> }>(result).snippets;
    expect(snippets.length).toBeGreaterThan(0);
    expect(snippets[0]).toMatchObject({ backend: "in_memory", evidence_role: "reference_only", representation: "document_rag" });
    expect(JSON.stringify(result.details)).not.toContain("knowledge_base_id");
    expect(JSON.stringify(result.details)).not.toContain("kb_");
  });

  it("keeps the in-memory backend query-sensitive", async () => {
    const snippets: KnowledgeRagSnippet[] = [
      { backend: "in_memory", source_id: "s", knowledge_id: "k1", chunk_id: "c1", content: "EGFR exon 19 reference", citation: "doc:s/k1/c1", provenance: {}, evidence_role: "reference_only", representation: "document_rag", freshness: fresh(), validity: "active" },
      { backend: "in_memory", source_id: "s", knowledge_id: "k2", chunk_id: "c2", content: "ALK fusion reference", citation: "doc:s/k2/c2", provenance: {}, evidence_role: "reference_only", representation: "document_rag", freshness: fresh(), validity: "active" },
    ];
    const backend = new InMemoryRagBackend(snippets, { referenceDate: FIXTURE_REFERENCE_DATE });
    const result = await backend.search({ query: "EGFR" });
    expect(result.snippets.map((snippet) => snippet.chunk_id)).toEqual(["c1"]);
  });

  it("filters blocked, withdrawn, explicit-stale, and SLA-expired in-memory snippets", async () => {
    const snippets: KnowledgeRagSnippet[] = [
      { backend: "in_memory", source_id: "s", knowledge_id: "k1", chunk_id: "c1", content: "egfr safe", citation: "doc:s/k1/c1", provenance: {}, evidence_role: "reference_only", representation: "document_rag", freshness: fresh(), validity: "active" },
      { backend: "in_memory", source_id: "s", knowledge_id: "k2", chunk_id: "c2", content: "egfr blocked", citation: "doc:s/k2/c2", provenance: {}, evidence_role: "reference_only", representation: "document_rag", freshness: fresh(), blocked: true },
      { backend: "in_memory", source_id: "s", knowledge_id: "k3", chunk_id: "c3", content: "egfr withdrawn", citation: "doc:s/k3/c3", provenance: {}, evidence_role: "reference_only", representation: "document_rag", freshness: fresh(), validity: "withdrawn" },
      { backend: "in_memory", source_id: "s", knowledge_id: "k4", chunk_id: "c4", content: "egfr explicit stale", citation: "doc:s/k4/c4", provenance: {}, evidence_role: "reference_only", representation: "document_rag", freshness: { status: "stale" } },
      { backend: "in_memory", source_id: "s", knowledge_id: "k5", chunk_id: "c5", content: "egfr expired", citation: "doc:s/k5/c5", provenance: {}, evidence_role: "reference_only", representation: "document_rag", freshness: { freshness_sla: "P7D", as_of: "2000-01-01", storage_mode: "stored_snapshot" } },
    ];
    const backend = new InMemoryRagBackend(snippets, { referenceDate: FIXTURE_REFERENCE_DATE });
    const result = await backend.search({ query: "egfr" });
    expect(result.snippets.map((snippet) => snippet.chunk_id)).toEqual(["c1"]);
    expect(result.excluded_items).toHaveLength(4);
  });

  it("maps WeKnora hybrid-search response without leaking raw KB/tag topology", () => {
    const mapped = mapWeKnoraHybridSearchResponse({
      chunks: [
        { knowledge_id: "knowledge1", chunk_id: "chunk1", content: "chunk text", score: 0.9, knowledge_base_id: "kb_secret", metadata: { knowledge_base_id: "kb_secret", tag_id: "tag_secret", source: "fixture", source_id: "source_public", source_type: "document", region: "US", validity: "active", ...fresh() } },
      ],
    }, "source_public", 5, [], FIXTURE_REFERENCE_DATE);
    expect(mapped.snippets).toHaveLength(1);
    expect(mapped.snippets[0].citation).toBe("doc:source_public/knowledge1/chunk1");
    expect(JSON.stringify(mapped)).not.toContain("knowledge_base_id");
    expect(JSON.stringify(mapped)).not.toContain("kb_secret");
    expect(JSON.stringify(mapped)).not.toContain("tag_secret");
  });

  it("classifies every WeKnora candidate through one sanitized governed boundary", () => {
    const binding = { source_id: "source_public", source_type: "document" as const, region: "US" as const, knowledge_base_id: "internalKbId" };
    const governed = (overrides: Record<string, unknown> = {}) => ({
      knowledge_id: "knowledge1",
      id: "chunk1",
      content: "governed chunk text",
      metadata: {
        source_id: "source_public",
        source_type: "document",
        region: "US",
        validity: "active",
        ...fresh(),
      },
      ...overrides,
    });
    const classify = (candidate: unknown) => classifyWeKnoraChunk(candidate, {
      defaultSourceId: "source_public",
      bindings: [binding],
      referenceDate: FIXTURE_REFERENCE_DATE,
    });
    const invalidCases: Array<[unknown, string]> = [
      [null, "malformed_candidate"],
      [governed({ knowledge_id: "" }), "missing_document_id"],
      [governed({ id: "" }), "missing_chunk_id"],
      [governed({ metadata: { ...governed().metadata as object, source_id: "other_source" } }), "source_binding_mismatch"],
      [governed({ metadata: { ...governed().metadata as object, region: "EU" } }), "region_mismatch"],
      [governed({ content: "   " }), "blank_content"],
      [governed({ id: "chunk/unsafe" }), "invalid_citation"],
      [governed({ metadata: { ...governed().metadata as object, validity: "superseded" } }), "inactive_validity"],
      [governed({ metadata: { ...governed().metadata as object, blocked: true } }), "blocked_validity"],
      [governed({ metadata: { ...governed().metadata as object, validity: "retracted" } }), "retracted_validity"],
      [governed({ metadata: { ...governed().metadata as object, freshness_sla: undefined } }), "missing_freshness"],
      [governed({ metadata: { ...governed().metadata as object, freshness_sla: "soon" } }), "invalid_freshness"],
      [governed({ metadata: { ...governed().metadata as object, as_of: "2026-02-30" } }), "invalid_freshness"],
      [governed({ metadata: { ...governed().metadata as object, as_of: "2000-01-01" } }), "hard_rule_exclusion"],
    ];
    expect(invalidCases.map(([candidate]) => classify(candidate))).toEqual(invalidCases.map(([, reason]) => ({ outcome: "excluded", reason })));
    expect(new Set(invalidCases.map(([, reason]) => reason))).toEqual(new Set(WEKNORA_CHUNK_EXCLUSION_REASONS));

    const valid = classify(governed());
    expect(valid).toMatchObject({
      outcome: "mapped",
      snippet: {
        source_id: "source_public",
        knowledge_id: "knowledge1",
        chunk_id: "chunk1",
        citation: "doc:source_public/knowledge1/chunk1",
        validity: "active",
      },
    });
  });

  it.each([
    ["source_id", "source_public", "other_source", "source_binding_mismatch"],
    ["source_type", "document", "guideline", "source_binding_mismatch"],
    ["region", "US", "EU", "region_mismatch"],
  ])("fails closed when duplicate top-level and metadata %s disagree", (field, topLevel, nested, reason) => {
    const metadata = {
      source_id: "source_public",
      source_type: "document",
      region: "US",
      validity: "active",
      ...fresh(),
      [field]: nested,
    };
    expect(classifyWeKnoraChunk({
      knowledge_id: "knowledge1",
      chunk_id: "chunk1",
      content: "governed chunk text",
      metadata,
      [field]: topLevel,
    }, {
      defaultSourceId: "source_public",
      bindings: [{ source_id: "source_public", source_type: "document", region: "US", knowledge_base_id: "internalKbId" }],
      referenceDate: FIXTURE_REFERENCE_DATE,
    })).toEqual({ outcome: "excluded", reason });
  });

  it("maps classifier results without fallback identities or raw citations in exclusions", () => {
    const mapped = mapWeKnoraHybridSearchResponse({
      data: [
        { id: "chunk_only", content: "patient MRN:PRIVATE", citation: "raw:must-not-leak", endpoint: "https://private.invalid", api_key: "secret-key", knowledge_base_id: "private-kb", metadata: { source_id: "private-binding" } },
        { knowledge_id: "document_only", content: "missing chunk", citation: "raw:must-not-leak", metadata: {} },
      ],
      success: true,
    }, "source_public", 5, [], FIXTURE_REFERENCE_DATE);
    expect(mapped.snippets).toEqual([]);
    expect(mapped.excluded_items).toEqual([
      { reason: "missing_document_id" },
      { reason: "missing_chunk_id" },
    ]);
    const serialized = JSON.stringify(mapped);
    expect(serialized).not.toMatch(/knowledge_\d+/);
    expect(serialized).not.toMatch(/chunk_\d+/);
    expect(serialized).not.toContain("raw:must-not-leak");
    expect(serialized).not.toContain("private.invalid");
    expect(serialized).not.toContain("secret-key");
    expect(serialized).not.toContain("private-kb");
    expect(serialized).not.toContain("private-binding");
    expect(serialized).not.toContain("MRN:PRIVATE");
  });

  it("reports malformed WeKnora envelopes without treating them as empty success", () => {
    expect(inspectWeKnoraHybridSearchEnvelope({ success: true, data: [] })).toMatchObject({ valid: true, upstreamCount: 0 });
    expect(inspectWeKnoraHybridSearchEnvelope({ success: false, data: [] })).toMatchObject({ valid: false, upstreamCount: 0 });
    expect(inspectWeKnoraHybridSearchEnvelope({ success: true, data: {} })).toMatchObject({ valid: false, upstreamCount: 0 });
    const mapped = mapWeKnoraHybridSearchResponse({ success: true, data: {} }, "source_public", 5);
    expect(mapped).toEqual({ snippets: [], excluded_items: [], warnings: ["Governed retrieval returned unavailable response"] });
  });

  it("emits only explicit safe provenance fields and omits arbitrary nested metadata", () => {
    const mapped = mapWeKnoraHybridSearchResponse({
      chunks: [
        {
          knowledge_id: "knowledge1",
          chunk_id: "chunk1",
          content: "chunk text",
          metadata: {
            source: "fixture",
            title: "Governed title",
            filename: "governed.txt",
            nested: { knowledge_base_id: "kb_nested", knowledgeBaseId: "kb_camel", tag_id: "tag_nested", tagId: "tag_camel", keep: "safe" },
            list: [{ kb_internal_id: "kb_list", apiKey: "test_secret", keep: "safe_list" }],
            source_id: "source_public",
            source_type: "document",
            region: "US",
            validity: "active",
            ...fresh(),
          },
        },
      ],
    }, "source_public", 5, [], FIXTURE_REFERENCE_DATE);
    expect(mapped.snippets).toHaveLength(1);
    expect(mapped.snippets[0].provenance).toEqual({
      knowledge_title: "Governed title",
      knowledge_filename: "governed.txt",
      knowledge_source: "fixture",
    });
    const serialized = JSON.stringify(mapped);
    expect(serialized).not.toContain("safe");
    expect(serialized).not.toContain("safe_list");
    expect(serialized).not.toContain("kb_nested");
    expect(serialized).not.toContain("kb_camel");
    expect(serialized).not.toContain("tag_nested");
    expect(serialized).not.toContain("tag_camel");
    expect(serialized).not.toContain("kb_list");
    expect(serialized).not.toContain("apiKey");
    expect(serialized).not.toContain("knowledge_base_id");
  });

  it("uses the injected WeKnora reference clock for staleness filtering", () => {
    const response = {
      chunks: [
        { knowledge_id: "knowledge1", chunk_id: "chunk1", content: "chunk text", metadata: { source_id: "source_public", source_type: "document", region: "US", validity: "active", freshness_sla: "P7D", as_of: "2026-06-01", storage_mode: "stored_snapshot" } },
      ],
    };
    const freshAtInjectedClock = mapWeKnoraHybridSearchResponse(response, "source_public", 5, [], new Date("2026-06-05T00:00:00.000Z"));
    expect(freshAtInjectedClock.snippets).toHaveLength(1);

    const staleAtInjectedClock = mapWeKnoraHybridSearchResponse(response, "source_public", 5, [], new Date("2026-06-20T00:00:00.000Z"));
    expect(staleAtInjectedClock.snippets).toEqual([]);
    expect(staleAtInjectedClock.excluded_items).toHaveLength(1);
  });

  it("excludes WeKnora chunks with missing storage_mode instead of synthesizing freshness", () => {
    const mapped = mapWeKnoraHybridSearchResponse({
      chunks: [
        { knowledge_id: "knowledge_missing_storage", chunk_id: "chunk_missing_storage", content: "chunk text", metadata: { source_id: "source_public", source_type: "document", region: "US", validity: "active", freshness_sla: "P30D", as_of: fresh().as_of } },
      ],
    }, "source_public", 5, [], FIXTURE_REFERENCE_DATE);
    expect(mapped.snippets).toEqual([]);
    expect(mapped.excluded_items).toEqual([{ reason: "missing_freshness" }]);
    expect(JSON.stringify(mapped)).not.toContain("stored_snapshot");
  });

  it("normalizes WeKnora blocked truthy flags and mixed-case terminal validity", () => {
    const mapped = mapWeKnoraHybridSearchResponse({
      chunks: [
        { knowledge_id: "safe", chunk_id: "chunk_safe", content: "safe chunk", metadata: { source_id: "source_public", source_type: "document", region: "US", validity: "active", blocked: false, ...fresh() } },
        { knowledge_id: "blocked_string", chunk_id: "chunk_blocked_string", content: "blocked string", metadata: { source_id: "source_public", source_type: "document", region: "US", validity: "active", blocked: "true", ...fresh() } },
        { knowledge_id: "blocked_upper", chunk_id: "chunk_blocked_upper", content: "blocked upper", metadata: { source_id: "source_public", source_type: "document", region: "US", validity: "active", blocked: "TRUE", ...fresh() } },
        { knowledge_id: "blocked_number", chunk_id: "chunk_blocked_number", content: "blocked number", metadata: { source_id: "source_public", source_type: "document", region: "US", validity: "active", blocked: 1, ...fresh() } },
        { knowledge_id: "retracted", chunk_id: "chunk_retracted", content: "retracted chunk", metadata: { source_id: "source_public", source_type: "document", region: "US", validity: "Retracted", ...fresh() } },
        { knowledge_id: "withdrawn", chunk_id: "chunk_withdrawn", content: "withdrawn chunk", metadata: { source_id: "source_public", source_type: "document", region: "US", validity: "WITHDRAWN", ...fresh() } },
        { knowledge_id: "blocked_validity", chunk_id: "chunk_blocked_validity", content: "blocked validity", metadata: { source_id: "source_public", source_type: "document", region: "US", validity: "Blocked", ...fresh() } },
      ],
    }, "source_public", 10, [], FIXTURE_REFERENCE_DATE);
    expect(mapped.snippets.map((snippet) => snippet.knowledge_id)).toEqual(["safe"]);
    expect(mapped.excluded_items).toHaveLength(6);
  });


  it("sends hybrid-search as GET with registry retrieval bindings and metadata filters", async () => {
    const requests: TransportRequest[] = [];
    const transport: WeKnoraTransport = {
      async request(request) {
        requests.push(request);
        return { status: 200, body: JSON.stringify({ chunks: [{ knowledge_id: "k", chunk_id: "c", content: "hello", metadata: { source_id: "source_public", source_type: "document", region: "US", validity: "active", ...fresh() } }] }) };
      },
    };
    const client = new WeKnoraClient({ baseUrl: "https://weknora.example.invalid", apiKey: "test_key", defaultKnowledgeBaseId: "internalKbId", transport, referenceDate: FIXTURE_REFERENCE_DATE });
    const result = await client.search({
      query: "hello",
      source_ids: ["source_public"],
      source_type: "document",
      region: "US",
      top_k: 3,
      source_bindings: [{ source_id: "source_public", source_type: "document", region: "US", knowledge_base_id: "internalKbId" }],
    });
    expect(result.snippets).toHaveLength(1);
    expect(result.snippets[0].citation).toBe("doc:source_public/k/c");
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("GET");
    expect(requests[0].url).toBe("https://weknora.example.invalid/api/v1/knowledge-bases/internalKbId/hybrid-search");
    expect(JSON.parse(requests[0].body ?? "{}")).toMatchObject({
      query_text: "hello",
      match_count: 3,
      knowledge_base_ids: ["internalKbId"],
      filters: { source_ids: ["source_public"], source_type: "document", region: "US" },
      skip_context_enrichment: true,
    });
    expect(requests[0].headers["X-API-Key"]).toBe("test_key");
  });

  it("accepts WeKnora API-base URLs without duplicating the /api/v1 prefix", async () => {
    const requests: TransportRequest[] = [];
    const transport: WeKnoraTransport = {
      async request(request) {
        requests.push(request);
        return { status: 200, body: JSON.stringify({ chunks: [] }) };
      },
    };
    const client = new WeKnoraClient({ baseUrl: "https://weknora.example.invalid/api/v1/", apiKey: "test_key", transport });
    await client.search({
      query: "hello",
      top_k: 1,
      source_ids: ["source_public"],
      source_bindings: [{ source_id: "source_public", source_type: "document", region: "US", knowledge_base_id: "internalKbId" }],
    });
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("https://weknora.example.invalid/api/v1/knowledge-bases/internalKbId/hybrid-search");
  });

  it("normalizes invalid WeKnora timeout values to the safe default", async () => {
    expect(parseWeKnoraTimeoutMs("")).toBe(30000);
    expect(parseWeKnoraTimeoutMs("30s")).toBe(30000);
    expect(parseWeKnoraTimeoutMs(0)).toBe(30000);
    expect(parseWeKnoraTimeoutMs(Number.NaN)).toBe(30000);
    expect(parseWeKnoraTimeoutMs(1500)).toBe(1500);

    const requests: TransportRequest[] = [];
    const transport: WeKnoraTransport = {
      async request(request) {
        requests.push(request);
        return { status: 200, body: JSON.stringify({ chunks: [] }) };
      },
    };
    const client = new WeKnoraClient({ baseUrl: "https://weknora.example.invalid", apiKey: "test_key", defaultKnowledgeBaseId: "internalKbId", timeoutMs: "30s" as any, transport });
    await client.search({
      query: "hello",
      top_k: 3,
      source_ids: ["source_public"],
      source_bindings: [{ source_id: "source_public", source_type: "document", region: "US", knowledge_base_id: "internalKbId" }],
    });
    expect(requests[0].headers["X-Timeout-Ms"]).toBe("30000");
  });

  it("supports direct constructor env isolation when allowAmbientEnv is false", async () => {
    const previousBaseUrl = process.env.ONCOLOOP_WEKNORA_BASE_URL;
    const previousApiKey = process.env.ONCOLOOP_WEKNORA_API_KEY;
    const previousDefaultKb = process.env.ONCOLOOP_WEKNORA_DEFAULT_KB_ID;
    process.env.ONCOLOOP_WEKNORA_BASE_URL = "https://ambient.example.invalid";
    process.env.ONCOLOOP_WEKNORA_API_KEY = "ambient_key";
    process.env.ONCOLOOP_WEKNORA_DEFAULT_KB_ID = "ambientKb";
    const requests: TransportRequest[] = [];
    const transport: WeKnoraTransport = {
      async request(request) {
        requests.push(request);
        return { status: 200, body: JSON.stringify({ chunks: [] }) };
      },
    };
    try {
      const client = new WeKnoraClient({ allowAmbientEnv: false, transport });
      const result = await client.search({
        query: "hello",
        source_ids: ["source_public"],
        source_bindings: [{ source_id: "source_public", source_type: "document", region: "US", knowledge_base_id: "explicitKb" }],
      });
      expect(result.snippets).toEqual([]);
      expect(result.warnings).toContain("Governed backend configuration unavailable");
      expect(requests).toEqual([]);
    } finally {
      if (previousBaseUrl === undefined) delete process.env.ONCOLOOP_WEKNORA_BASE_URL;
      else process.env.ONCOLOOP_WEKNORA_BASE_URL = previousBaseUrl;
      if (previousApiKey === undefined) delete process.env.ONCOLOOP_WEKNORA_API_KEY;
      else process.env.ONCOLOOP_WEKNORA_API_KEY = previousApiKey;
      if (previousDefaultKb === undefined) delete process.env.ONCOLOOP_WEKNORA_DEFAULT_KB_ID;
      else process.env.ONCOLOOP_WEKNORA_DEFAULT_KB_ID = previousDefaultKb;
    }
  });

  it("fails closed for bare WeKnora live searches before default KB transport requests", async () => {
    const requests: TransportRequest[] = [];
    const transport: WeKnoraTransport = {
      async request(request) {
        requests.push(request);
        return { status: 200, body: JSON.stringify({ chunks: [] }) };
      },
    };
    const client = new WeKnoraClient({ baseUrl: "https://weknora.example.invalid", apiKey: "test_key", defaultKnowledgeBaseId: "defaultKb", transport });
    const result = await client.search({ query: "hello", top_k: 3 });
    expect(result.snippets).toEqual([]);
    expect(result.warnings).toContain("Requested source scope is required for governed retrieval");
    expect(requests).toEqual([]);
  });

  it("treats HTTP 2xx success:false WeKnora envelopes as unavailable rather than passed empty retrieval", async () => {
    const requests: TransportRequest[] = [];
    const transport: WeKnoraTransport = {
      async request(request) {
        requests.push(request);
        return { status: 200, body: JSON.stringify({ success: false, error: "backend denied request", data: [{ knowledge_id: "k", chunk_id: "c", content: "must not map", metadata: { source_id: "source_public", source_type: "document", region: "US", ...fresh() } }] }) };
      },
    };
    const client = new WeKnoraClient({ baseUrl: "https://weknora.example.invalid", apiKey: "test_key", defaultKnowledgeBaseId: "defaultKb", transport, referenceDate: FIXTURE_REFERENCE_DATE });
    const result = await client.search({
      query: "hello",
      source_ids: ["source_public"],
      top_k: 3,
      source_bindings: [{ source_id: "source_public", source_type: "document", region: "US", knowledge_base_id: "internalKbId" }],
    });
    expect(requests).toHaveLength(1);
    expect(result.snippets).toEqual([]);
    expect(result.excluded_items).toEqual([]);
    expect(result.warnings).toContain("Governed retrieval returned unavailable response");
  });

  it("fails closed for explicit unregistered WeKnora source_ids instead of using the default KB", async () => {
    const requests: TransportRequest[] = [];
    const transport: WeKnoraTransport = {
      async request(request) {
        requests.push(request);
        return { status: 200, body: JSON.stringify({ chunks: [] }) };
      },
    };
    const client = new WeKnoraClient({ baseUrl: "https://weknora.example.invalid", apiKey: "test_key", defaultKnowledgeBaseId: "defaultKb", transport });
    const result = await client.search({ query: "hello", source_ids: ["unregistered_source"], top_k: 3 });
    expect(result.snippets).toEqual([]);
    expect(result.warnings).toContain("Requested source_ids are not registered for governed retrieval");
    expect(requests).toEqual([]);
  });

  it("fails closed for scoped WeKnora searches without registry bindings instead of using the default KB", async () => {
    const requests: TransportRequest[] = [];
    const transport: WeKnoraTransport = {
      async request(request) {
        requests.push(request);
        return { status: 200, body: JSON.stringify({ chunks: [] }) };
      },
    };
    const client = new WeKnoraClient({ baseUrl: "https://weknora.example.invalid", apiKey: "test_key", defaultKnowledgeBaseId: "defaultKb", transport });
    const result = await client.search({ query: "hello", source_type: "document", region: "US", top_k: 3 });
    expect(result.snippets).toEqual([]);
    expect(result.warnings).toContain("Requested source scope is not registered for governed retrieval");
    expect(JSON.stringify(result.warnings)).not.toMatch(/KB|knowledge_base|tag_id|WeKnora/i);
    expect(requests).toEqual([]);
  });

  it("fails closed for mixed registered and unregistered WeKnora source_ids", async () => {
    const requests: TransportRequest[] = [];
    const transport: WeKnoraTransport = {
      async request(request) {
        requests.push(request);
        return { status: 200, body: JSON.stringify({ chunks: [] }) };
      },
    };
    const client = new WeKnoraClient({ baseUrl: "https://weknora.example.invalid", apiKey: "test_key", defaultKnowledgeBaseId: "defaultKb", transport });
    const result = await client.search({
      query: "hello",
      source_ids: ["source_public", "missing_source"],
      top_k: 3,
      source_bindings: [{ source_id: "source_public", source_type: "document", region: "US", knowledge_base_id: "internalKbId" }],
    });
    expect(result.snippets).toEqual([]);
    expect(result.warnings).toContain("Requested source_ids are not registered for governed retrieval");
    expect(requests).toEqual([]);
  });

  it("fails closed when explicit WeKnora source_ids include a registered source unavailable for governed retrieval", async () => {
    const requests: TransportRequest[] = [];
    const transport: WeKnoraTransport = {
      async request(request) {
        requests.push(request);
        return { status: 200, body: JSON.stringify({ chunks: [] }) };
      },
    };
    const client = new WeKnoraClient({ baseUrl: "https://weknora.example.invalid", apiKey: "test_key", defaultKnowledgeBaseId: "defaultKb", transport });
    const result = await client.search({
      query: "hello",
      source_ids: ["configured_source", "unconfigured_source"],
      top_k: 3,
      source_bindings: [
        { source_id: "configured_source", source_type: "document", region: "US", knowledge_base_id: "internalKbId" },
        { source_id: "unconfigured_source", source_type: "document", region: "US" },
      ],
    });
    expect(result.snippets).toEqual([]);
    expect(result.warnings).toContain("Requested source_ids are not all available for governed retrieval");
    expect(JSON.stringify(result.warnings)).not.toMatch(/KB|knowledge_base|tag_id|WeKnora/i);
    expect(requests).toEqual([]);
  });

  it("fails closed when implicit WeKnora source scope is only partially configured", async () => {
    const requests: TransportRequest[] = [];
    const transport: WeKnoraTransport = {
      async request(request) {
        requests.push(request);
        return { status: 200, body: JSON.stringify({ chunks: [] }) };
      },
    };
    const client = new WeKnoraClient({ baseUrl: "https://weknora.example.invalid", apiKey: "test_key", defaultKnowledgeBaseId: "defaultKb", transport });
    const result = await client.search({
      query: "hello",
      source_type: "document",
      region: "US",
      top_k: 3,
      source_bindings: [
        { source_id: "configured_source", source_type: "document", region: "US", knowledge_base_id: "internalKbId" },
        { source_id: "unconfigured_source", source_type: "document", region: "US" },
      ],
    });
    expect(result.snippets).toEqual([]);
    expect(result.warnings).toContain("Requested source scope is not fully available for governed retrieval");
    expect(JSON.stringify(result.warnings)).not.toMatch(/KB|knowledge_base|tag_id|WeKnora/i);
    expect(requests).toEqual([]);
  });
});
