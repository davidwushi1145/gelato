import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createKnowledgeWarehouseTools } from "@gelato/pi-knowledge-warehouse";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AUTONOMOUS_KNOWLEDGE_AUXILIARY_ITEM_LIMIT,
  AutonomousPackageKnowledgeWorkingMemory,
  HostWeKnoraSourceInitializationError,
  createRuntimeToolRegistry,
  digestCanonical,
  initializeHostWeKnoraSources,
  trustedKnowledgeBuildContextInput,
  type RuntimeTool,
} from "../../src/index.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function item(index: number, overrides: Record<string, unknown> = {}) {
  return {
    entry_id: `entry_${index}`,
    source_id: `source_${index}`,
    source_type: "structured_rule",
    trust_tier: "curated",
    freshness: { storage_mode: "live_query", as_of: "2026-07-18T00:00:00Z", freshness_sla: "P7D" },
    privacy_class: "public",
    evidence_role: "can_drive_recommendation",
    representation: "structured",
    region: "global",
    validity: "active",
    citation: `fixture:entry/${index}`,
    content: `content ${index}`,
    ...overrides,
  };
}

function safeResult(toolName: string, details: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: "safe" }],
    details: {
      policyId: "oncoloop-pi-knowledge-warehouse-v1",
      packageName: "@gelato/pi-knowledge-warehouse",
      toolName,
      status: "passed",
      auditId: "safe-audit",
      policyTags: ["safe"],
      ...details,
    },
  };
}

describe("autonomous package Knowledge working memory", () => {
  it("preserves the exact legacy build_context input and digest when no A2 memory is scoped", () => {
    const baseline = item(999);
    const legacyInput = {
      query: "query",
      structured_items: [baseline],
    };

    const input = trustedKnowledgeBuildContextInput("query", baseline, undefined);

    expect(input).toEqual(legacyInput);
    expect(digestCanonical(input)).toBe("45bbf9b861be028482a87b5a687adfd6f7e5554e69981d22349c4abf45acd8cc");

    expect(trustedKnowledgeBuildContextInput("query", baseline, {
      rag_snippets: [],
      structured_items: [],
    })).toEqual({
      query: "query",
      rag_snippets: [],
      structured_items: [baseline],
    });
  });

  it("retains only successful post-hook retrieval shapes, partitions them, and strips non-build fields", () => {
    const memory = new AutonomousPackageKnowledgeWorkingMemory();
    memory.observePostHookResult("pi_knowledge_warehouse.search_document_rag", safeResult(
      "pi_knowledge_warehouse.search_document_rag",
      { snippets: [item(1, {
        knowledge_id: "knowledge_1",
        chunk_id: "chunk_1",
        representation: "document_rag",
        evidence_role: "reference_only",
        knowledge_base_id: "host-kb-secret",
        final_context_ref: "host-ref-secret",
        item_digest: "host-digest-secret",
        label: "host-label-secret",
      })] },
    ));
    memory.observePostHookResult("pi_knowledge_warehouse.literature_search", safeResult(
      "pi_knowledge_warehouse.literature_search",
      { items: [item(2, { source_type: "literature", citation: "doi:10.1000/test", doi: "10.1000/test", evidence_role: "can_drive_recommendation" })] },
    ));
    memory.observePostHookResult("pi_knowledge_warehouse.audit_freshness", safeResult(
      "pi_knowledge_warehouse.audit_freshness",
      { items: [item(3)] },
    ));
    memory.observePostHookResult("pi_knowledge_warehouse.get_guideline_claims", safeResult(
      "pi_knowledge_warehouse.get_guideline_claims",
      { status: "blocked", items: [item(4)] },
    ));

    const snapshot = memory.snapshot();
    expect(snapshot.rag_snippets).toHaveLength(1);
    expect(snapshot.structured_items).toHaveLength(1);
    expect(snapshot.structured_items[0]).toMatchObject({ source_type: "literature", evidence_role: "reference_only" });
    expect(JSON.stringify(snapshot)).not.toMatch(/host-kb-secret|host-ref-secret|host-digest-secret|host-label-secret|knowledge_base_id|item_digest|final_context_ref|label/);
  });

  it("deduplicates stable-first and joins retraction records without retaining standalone rows", () => {
    const memory = new AutonomousPackageKnowledgeWorkingMemory();
    memory.observePostHookResult("pi_knowledge_warehouse.retraction_check", safeResult(
      "pi_knowledge_warehouse.retraction_check",
      { items: [{ identifier: "10.1000/missing", retraction_status: "retracted" }] },
    ));
    expect(memory.size).toBe(0);

    memory.observePostHookResult("pi_knowledge_warehouse.literature_search", safeResult(
      "pi_knowledge_warehouse.literature_search",
      { items: [
        item(1, { source_type: "literature", citation: "doi:10.1000/stable", doi: "10.1000/stable", content: "first" }),
        item(2, { source_type: "literature", citation: "doi:10.1000/stable", doi: "10.1000/stable", content: "duplicate citation" }),
        item(1, { source_type: "literature", citation: "doi:10.1000/other", doi: "10.1000/other", content: "duplicate entry" }),
      ] },
    ));
    memory.observePostHookResult("pi_knowledge_warehouse.retraction_check", safeResult(
      "pi_knowledge_warehouse.retraction_check",
      { items: [{ identifier: "10.1000/stable", retraction_status: "withdrawn" }] },
    ));

    expect(memory.size).toBe(1);
    expect(memory.snapshot().structured_items).toEqual([
      expect.objectContaining({ content: "first", retraction_status: "withdrawn", validity: "withdrawn" }),
    ]);
  });

  it("does not derive an empty unprefixed identifier from a bare DOI prefix", () => {
    const memory = new AutonomousPackageKnowledgeWorkingMemory();
    memory.observePostHookResult("pi_knowledge_warehouse.literature_search", safeResult(
      "pi_knowledge_warehouse.literature_search",
      { items: [item(1, { source_type: "literature", citation: "doi:", doi: "doi:" })] },
    ));
    memory.observePostHookResult("pi_knowledge_warehouse.retraction_check", safeResult(
      "pi_knowledge_warehouse.retraction_check",
      { items: [{ identifier: " ", retraction_status: "retracted" }] },
    ));

    expect(memory.snapshot().structured_items).toEqual([
      expect.not.objectContaining({ retraction_status: expect.anything() }),
    ]);
  });

  it("reserves one baseline slot, caps auxiliary items at 63 by first appearance, and resets", () => {
    const memory = new AutonomousPackageKnowledgeWorkingMemory();
    memory.observePostHookResult("pi_knowledge_warehouse.search_document_rag", safeResult(
      "pi_knowledge_warehouse.search_document_rag",
      { snippets: Array.from({ length: 40 }, (_, index) => item(index, {
        knowledge_id: `knowledge_${index}`,
        chunk_id: `chunk_${index}`,
        representation: "document_rag",
        evidence_role: "reference_only",
      })) },
    ));
    memory.observePostHookResult("pi_knowledge_warehouse.query_structured_rule", safeResult(
      "pi_knowledge_warehouse.query_structured_rule",
      { items: Array.from({ length: 40 }, (_, index) => item(100 + index)) },
    ));

    expect(memory.size).toBe(AUTONOMOUS_KNOWLEDGE_AUXILIARY_ITEM_LIMIT);
    const snapshot = memory.snapshot();
    expect(snapshot.rag_snippets).toHaveLength(40);
    expect(snapshot.structured_items).toHaveLength(23);
    const input = trustedKnowledgeBuildContextInput("query", item(999), snapshot);
    expect(input.rag_snippets).toHaveLength(40);
    expect(input.structured_items).toHaveLength(24);
    expect(input.structured_items[0]).toMatchObject({ entry_id: "entry_999" });
    expect(input.rag_snippets.length + input.structured_items.length).toBe(64);

    memory.reset();
    expect(memory.size).toBe(0);
    expect(memory.snapshot()).toEqual({ rag_snippets: [], structured_items: [] });
  });
});

describe("host-only WeKnora source initialization", () => {
  async function bindingsFile(document: unknown): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), "oncoloop-weknora-bindings-"));
    temporaryDirectories.push(directory);
    const file = join(directory, "sources.json");
    await writeFile(file, JSON.stringify(document));
    return file;
  }

  it("reads only configured search-group sources and applies them through the same runtime", async () => {
    const file = await bindingsFile({
      ignored: { sources: [{ source_id: "ignored_source" }] },
      weknora: { search_groups: [
        { ignored: [{ source_id: "ignored_group_source" }], sources: [
          { source_id: "source_br", source_type: "document", region: "global", name: "br", knowledge_base_id: "hostKbBr" },
          { source_id: "source_drug", source_type: "document", region: "US", title: "drug", trust_tier: "authoritative", knowledge_base_id: "hostKbDrug" },
        ] },
      ] },
    });
    const env = {
      ONCOLOOP_WEKNORA_SOURCE_BINDINGS_FILE: file,
      ONCOLOOP_WEKNORA_BASE_URL: "https://weknora.invalid",
      ONCOLOOP_WEKNORA_API_KEY: "host-api-key",
    } as NodeJS.ProcessEnv;
    const runtime = createRuntimeToolRegistry(createKnowledgeWarehouseTools({ env }) as RuntimeTool[]);
    const register = runtime.require("pi_knowledge_warehouse.register_source");
    const originalExecute = register.execute.bind(register);
    const execute = vi.fn(originalExecute);
    const instrumented = createRuntimeToolRegistry(runtime.names.map((name) => name === register.name
      ? { ...register, execute }
      : runtime.require(name)));

    await expect(initializeHostWeKnoraSources({ runtime: instrumented, env })).resolves.toEqual({ initialized: 2 });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls.map((call) => call[1])).toEqual([
      expect.objectContaining({ source_id: "source_br", knowledge_base_id: "hostKbBr", mode: "apply", backend_profile: "weknora_controlled", idempotency_key: expect.stringMatching(/^weknora_source_[0-9a-f]{64}$/) }),
      expect.objectContaining({ source_id: "source_drug", knowledge_base_id: "hostKbDrug", mode: "apply", backend_profile: "weknora_controlled", idempotency_key: expect.stringMatching(/^weknora_source_[0-9a-f]{64}$/) }),
    ]);
    const search = await instrumented.require("pi_knowledge_warehouse.search_document_rag").execute("search", { query: "egfr", source_ids: ["source_br"] });
    expect(search).toMatchObject({ details: { status: "passed" } });
    expect(JSON.stringify(search)).not.toMatch(/hostKbBr|knowledge_base_id/);
  });

  it("makes zero calls for absent, empty, or missing configuration and performs no discovery", async () => {
    const execute = vi.fn();
    const runtime = { require: vi.fn(() => ({ execute })) };
    await expect(initializeHostWeKnoraSources({
      runtime: runtime as any,
      env: {},
    })).resolves.toEqual({ initialized: 0 });
    const emptyFile = await bindingsFile({});
    await expect(initializeHostWeKnoraSources({
      runtime: runtime as any,
      env: { ONCOLOOP_WEKNORA_SOURCE_BINDINGS_FILE: emptyFile },
    })).resolves.toEqual({ initialized: 0 });
    await expect(initializeHostWeKnoraSources({
      runtime: runtime as any,
      env: { ONCOLOOP_WEKNORA_SOURCE_BINDINGS_FILE: join(tmpdir(), `missing-${Date.now()}.json`) },
    })).resolves.toEqual({ initialized: 0 });
    expect(runtime.require).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it("fails with one sanitized code when any declared mapping is not applied", async () => {
    const file = await bindingsFile({ weknora: { search_groups: [{ sources: [
      { source_id: "source_secret", source_type: "document", region: "global", name: "secret-name", knowledge_base_id: "hostKbSecret" },
    ] }] } });
    const execute = vi.fn(async () => ({ content: [{ type: "text", text: "raw hostKbSecret" }], details: { status: "planned" } }));
    const runtime = { require: vi.fn(() => ({ execute })) };

    const error = await initializeHostWeKnoraSources({
      runtime: runtime as any,
      env: { ONCOLOOP_WEKNORA_SOURCE_BINDINGS_FILE: file },
    }).catch((caught) => caught);
    expect(error).toBeInstanceOf(HostWeKnoraSourceInitializationError);
    expect(JSON.stringify({ name: error.name, message: error.message, code: error.code })).toBe(
      '{"name":"HostWeKnoraSourceInitializationError","message":"WEKNORA_SOURCE_INITIALIZATION_FAILED","code":"WEKNORA_SOURCE_INITIALIZATION_FAILED"}',
    );
    expect(JSON.stringify(error)).not.toMatch(/hostKbSecret|secret-name|source_secret|planned/);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
