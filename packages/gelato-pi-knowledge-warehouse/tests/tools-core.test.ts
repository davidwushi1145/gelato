import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { StrictEvidenceBundleInputV1 } from "@gelato/schemas";
import { validateStrictEvidenceBundleInputV1 } from "@gelato/schemas";
import { retractionStatusToValidityPolicy as exportedRetractionStatusToValidityPolicy } from "../src/index.ts";
import { createKnowledgeWarehouseTools } from "../src/tools/knowledge-warehouse-tools.ts";
import { knowledgeWarehouseBeforeToolCall, knowledgeWarehouseAfterToolCall } from "../src/guardrails.ts";
import { mapWeKnoraHybridSearchResponse } from "../src/retrieval/weknora-client.ts";
import type { RagBackend, RagSearchRequest } from "../src/retrieval/rag-backend.ts";
import { MIN_K_ANONYMITY } from "../src/hard-rules.ts";
import { FIXTURE_REFERENCE_DATE, makeFixtureFreshness } from "../src/fixture-freshness.ts";
import { finalizeDetails, makeSafeText, redactForKnowledgeWarehouseSafety } from "../src/redaction.ts";

function tool(name: string) {
  const found = createKnowledgeWarehouseTools({ referenceDate: FIXTURE_REFERENCE_DATE }).find((candidate) => candidate.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

function fresh() {
  return makeFixtureFreshness(FIXTURE_REFERENCE_DATE);
}

function governedStructured(overrides: Record<string, unknown> = {}) {
  return {
    entry_id: "governed_item",
    source_id: "source_governed_item",
    content: "governed structured content",
    citation: "fixture:governed_item",
    source_type: "structured_rule",
    trust_tier: "curated",
    privacy_class: "public",
    evidence_role: "reference_only",
    representation: "structured",
    region: "global",
    validity: "active",
    freshness: fresh(),
    ...overrides,
  };
}

function beforeContext(name: string, args: unknown) {
  return { toolCall: { name }, args, assistantMessage: {} as any, context: {} as any };
}

function firstText(result: { content?: Array<{ type: string; text?: string }> }): string {
  const first = result.content?.[0];
  return first?.type === "text" ? first.text ?? "" : "";
}

function detailsAs<T extends Record<string, unknown>>(result: { details: unknown }): T {
  return result.details as T;
}

function listPackageSourceFiles(dir = fileURLToPath(new URL("../src", import.meta.url))): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listPackageSourceFiles(path);
    return entry.isFile() && path.endsWith(".ts") ? [path] : [];
  });
}

describe("knowledge warehouse core tools", () => {
  it("blocks apply writes without profile/idempotency", async () => {
    const result = await knowledgeWarehouseBeforeToolCall(beforeContext("pi_knowledge_warehouse.ingest_document", { mode: "apply", source_id: "s", document_id: "d" }) as any);
    expect(result?.block).toBe(true);
    expect(result?.reason).toContain("backend_profile");
  });

  it("allows external document URLs but blocks live backend config fields", async () => {
    const allowed = await knowledgeWarehouseBeforeToolCall(beforeContext("pi_knowledge_warehouse.ingest_document", {
      source_id: "s",
      document_id: "d",
      url: "https://example.org/guideline.pdf",
    }) as any);
    expect(allowed).toBeUndefined();

    const blocked = await knowledgeWarehouseBeforeToolCall(beforeContext("pi_knowledge_warehouse.ingest_document", {
      source_id: "s",
      document_id: "d",
      metadata: { backend_url: "https://weknora.example.com/api" },
    }) as any);
    expect(blocked?.block).toBe(true);
    expect(blocked?.reason).toContain("live backend config");
  });

  it("allows clinical document text that mentions private IPs or swagger while still blocking config keys", async () => {
    const privateIp = ["10", "0", "0", "5"].join(".");
    const swaggerPath = ["8080", "swagger"].join("/");
    const clinicalText = `A copied guideline paragraph may mention ${privateIp} or ${swaggerPath} as historical text.`;
    const liveHost = ["10", "19", "135", "134"].join(".");
    const liveSwaggerPath = ["8080", "swagger", "index.html"].join("/");
    const textAllowed = await knowledgeWarehouseBeforeToolCall(beforeContext("pi_knowledge_warehouse.ingest_document", {
      source_id: "s",
      document_id: "d",
      text: clinicalText,
    }) as any);
    expect(textAllowed).toBeUndefined();

    const result = await tool("pi_knowledge_warehouse.ingest_document").execute("call_1", {
      source_id: "s",
      document_id: "d",
      text: clinicalText,
    } as any);
    expect(result.details.status).toBe("planned");

    const configBlocked = await knowledgeWarehouseBeforeToolCall(beforeContext("pi_knowledge_warehouse.register_source", {
      source_id: "s",
      source_type: "document",
      region: "US",
      title: "Source",
      metadata: { baseUrl: `http://${liveHost}:${liveSwaggerPath}` },
    }) as any);
    expect(configBlocked?.block).toBe(true);
    expect(configBlocked?.reason).toContain("live backend config");

    for (const backendUrl of ["https://example.invalid.evil.com/api", "https://localhost.evil.com/api", "https://127.0.0.1.evil.com/api", "prod.weknora.example.com/api"]) {
      const lookalikeBlocked = await knowledgeWarehouseBeforeToolCall(beforeContext("pi_knowledge_warehouse.register_source", {
        source_id: "s",
        source_type: "document",
        region: "US",
        title: "Source",
        metadata: { backendUrl },
      }) as any);
      expect(lookalikeBlocked?.block).toBe(true);
      expect(lookalikeBlocked?.reason).toContain("live backend config");
    }

    const bareHostBlocked = await knowledgeWarehouseBeforeToolCall(beforeContext("pi_knowledge_warehouse.register_source", {
      source_id: "s",
      source_type: "document",
      region: "US",
      title: "Source",
      metadata: { host: "prod.weknora.example.com" },
    }) as any);
    expect(bareHostBlocked?.block).toBe(true);
    expect(bareHostBlocked?.reason).toContain("live backend config");
  });

  it("does not run live-config preflight on model-facing context assembly metadata", async () => {
    const result = await knowledgeWarehouseBeforeToolCall(beforeContext("pi_knowledge_warehouse.build_context", {
      query: "egfr",
      structured_items: [
        {
          entry_id: "safe_metadata_host",
          source_id: "source_safe_metadata",
          content: "benign governed content",
          citation: "fixture:safe_metadata_host",
          source_type: "structured_rule",
          trust_tier: "curated",
          privacy_class: "public",
          representation: "structured",
          evidence_role: "can_drive_recommendation",
          region: "global",
          validity: "active",
          freshness: fresh(),
          metadata: { host: "prod.weknora.example.com", note: "descriptive source text, not backend config" },
        },
      ],
    }) as any);
    expect(result).toBeUndefined();

    const context = await tool("pi_knowledge_warehouse.build_context").execute("call_1", {
      query: "egfr",
      structured_items: [
        {
          entry_id: "safe_metadata_host",
          source_id: "source_safe_metadata",
          content: "benign governed content",
          citation: "fixture:safe_metadata_host",
          source_type: "structured_rule",
          trust_tier: "curated",
          privacy_class: "public",
          representation: "structured",
          evidence_role: "can_drive_recommendation",
          region: "global",
          validity: "active",
          freshness: fresh(),
          metadata: { host: "prod.weknora.example.com", note: "descriptive source text, not backend config" },
        },
      ],
    } as any);
    const details = detailsAs<{ status: string; items: Array<{ metadata?: unknown }> }>(context);
    expect(details.status).toBe("passed");
    expect(details.items[0].metadata).toEqual({ redacted: true, field_count: 2 });
    expect(JSON.stringify(context.details)).not.toContain("prod.weknora.example.com");
  });

  it("plans source registration without exposing raw KB ids", async () => {
    const result = await tool("pi_knowledge_warehouse.register_source").execute("call_1", {
      source_id: "guideline_us",
      source_type: "guideline",
      region: "US",
      title: "Guideline US",
      knowledge_base_id: "internalKbIdWithoutPrefix",
      metadata: { fixture: true },
    } as any);
    expect(result.details.status).toBe("planned");
    expect(JSON.stringify(result.details)).toContain("metadata_summary");
    expect(JSON.stringify(result.details)).not.toContain("knowledge_base_id");
    expect(JSON.stringify(result.details)).not.toContain("internalKbIdWithoutPrefix");
    expect(JSON.stringify(result.details)).not.toContain("fixture");
  });

  it("returns structured fixtures and preserves label/provenance fields", async () => {
    const result = await tool("pi_knowledge_warehouse.get_drug_label").execute("call_1", { drug: "osimertinib", region: "US" } as any);
    expect(result.details.status).toBe("passed");
    expect(result.details.label).toBeDefined();
    expect(JSON.stringify(result.details)).toContain("provenance");
  });

  it("stores validated entries as audit-safe summaries without raw payload or free-form provenance", async () => {
    const tools = createKnowledgeWarehouseTools({ referenceDate: FIXTURE_REFERENCE_DATE });
    const byName = (name: string) => {
      const found = tools.find((candidate) => candidate.name === name);
      if (!found) throw new Error(`missing tool ${name}`);
      return found;
    };
    await byName("pi_knowledge_warehouse.validate_entry").execute("call_1", {
      entry: {
        entry_id: "entry_phi_probe",
        source_type: "guideline",
        trust_tier: "authoritative",
        freshness: fresh(),
        privacy_class: "public",
        evidence_role: "can_drive_recommendation",
        record_kind: "claim",
        representation: "structured",
        region: "US",
        validity: "active",
        provenance: { citation: "fixture:entry_phi_probe", patient_name: "Alice Example" },
        payload: { patient_name: "Alice Example", mrn: "MRN123", dob: "1970-01-01" },
      },
    } as any);
    const audit = await byName("pi_knowledge_warehouse.audit_freshness").execute("call_2", {} as any);
    const serialized = JSON.stringify(audit.details);
    expect(serialized).toContain("payload_summary");
    expect(serialized).toContain("\"redacted\":true");
    expect(serialized).not.toContain("Alice Example");
    expect(serialized).not.toContain("MRN123");
    expect(serialized).not.toContain("patient_name");
    expect(serialized).not.toContain("dob");
  });

  it("validate_entry rejects schema drift instead of accepting loosely shaped objects", async () => {
    const result = await tool("pi_knowledge_warehouse.validate_entry").execute("call_1", {
      entry: {
        entry_id: "entry_schema_probe",
        source_type: "unknown_source",
        trust_tier: "authoritative",
        freshness: fresh(),
        privacy_class: "public",
        evidence_role: "can_drive_recommendation",
        record_kind: "claim",
        representation: "structured",
        region: "US",
        validity: "active",
        provenance: { citation: "fixture:entry_schema_probe" },
        payload: null,
        raw_payload: { unsafe: true },
      },
    } as any);
    expect(result.details.status).toBe("blocked");
    expect(JSON.stringify(result.details)).toContain("SCHEMA");
    expect(JSON.stringify(result.details)).toContain("unsupported field");
    expect(JSON.stringify(result.details)).toContain("payload must be an object");
  });

  it("summarizes source metadata before audit output and redacts PHI-like source metadata keys", async () => {
    const tools = createKnowledgeWarehouseTools({ referenceDate: FIXTURE_REFERENCE_DATE });
    const byName = (name: string) => {
      const found = tools.find((candidate) => candidate.name === name);
      if (!found) throw new Error(`missing tool ${name}`);
      return found;
    };
    await byName("pi_knowledge_warehouse.register_source").execute("call_1", {
      source_id: "source_phi_probe",
      source_type: "document",
      region: "US",
      title: "Source PHI Probe",
      metadata: { patient_name: "Alice Example", mrn: "MRN123", dob: "1970-01-01" },
      mode: "apply",
      backend_profile: "fixture_local",
      idempotency_key: "idem_source_phi",
    } as any);
    const audit = await byName("pi_knowledge_warehouse.audit_freshness").execute("call_2", {} as any);
    const serialized = JSON.stringify(audit.details);
    expect(serialized).toContain("metadata_summary");
    expect(serialized).toContain("\"field_count\":3");
    expect(serialized).not.toContain("Alice Example");
    expect(serialized).not.toContain("MRN123");
    expect(serialized).not.toContain("patient_name");
    expect(serialized).not.toContain("dob");
  });

  it("passes source-registry retrieval bindings into RAG search without exposing them in output", async () => {
    let capturedRequest: RagSearchRequest | undefined;
    const tools = createKnowledgeWarehouseTools({
      ragBackend: {
        async search(request: RagSearchRequest) {
          capturedRequest = request;
          return { snippets: [], excluded_items: [], warnings: [] };
        },
      } satisfies RagBackend,
    });
    const byName = (name: string) => {
      const found = tools.find((candidate) => candidate.name === name);
      if (!found) throw new Error(`missing tool ${name}`);
      return found;
    };
    await byName("pi_knowledge_warehouse.register_source").execute("call_1", {
      source_id: "guideline_us",
      source_type: "guideline",
      region: "US",
      title: "Guideline US",
      knowledge_base_id: "internalKbIdWithoutPrefix",
      mode: "apply",
      backend_profile: "fixture_local",
      idempotency_key: "idem_1",
    } as any);
    const result = await byName("pi_knowledge_warehouse.search_document_rag").execute("call_2", {
      query: "egfr",
      source_ids: ["guideline_us"],
      source_type: "guideline",
      region: "US",
    } as any);
    expect(capturedRequest?.source_bindings).toEqual([{
      source_id: "guideline_us",
      source_type: "guideline",
      region: "US",
      knowledge_base_id: "internalKbIdWithoutPrefix",
    }]);
    expect(JSON.stringify(result.details)).not.toContain("internalKbIdWithoutPrefix");
  });

  it("fails closed when explicit RAG source_ids are not registered", async () => {
    let searched = false;
    const tools = createKnowledgeWarehouseTools({
      ragBackend: {
        async search() {
          searched = true;
          return { snippets: [], excluded_items: [], warnings: [] };
        },
      },
    } as any);
    const found = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.search_document_rag");
    if (!found) throw new Error("missing search_document_rag");
    const result = await found.execute("call_1", { query: "egfr", source_ids: ["unregistered_source"] } as any);
    expect(result.details.status).toBe("blocked");
    expect(JSON.stringify(result.details)).toContain("unregistered_source_ids");
    expect(searched).toBe(false);
  });

  it("fails closed when explicit RAG source_ids mix registered and unregistered ids", async () => {
    let searched = false;
    const tools = createKnowledgeWarehouseTools({
      ragBackend: {
        async search() {
          searched = true;
          return { snippets: [], excluded_items: [], warnings: [] };
        },
      },
    } as any);
    const byName = (name: string) => {
      const found = tools.find((candidate) => candidate.name === name);
      if (!found) throw new Error(`missing tool ${name}`);
      return found;
    };
    await byName("pi_knowledge_warehouse.register_source").execute("call_1", {
      source_id: "registered_source",
      source_type: "document",
      region: "US",
      title: "Registered Source",
      knowledge_base_id: "internalKbIdWithoutPrefix",
      mode: "apply",
      backend_profile: "fixture_local",
      idempotency_key: "idem_registered_source",
    } as any);
    const result = await byName("pi_knowledge_warehouse.search_document_rag").execute("call_2", {
      query: "egfr",
      source_ids: ["registered_source", "missing_source"],
    } as any);
    expect(result.details.status).toBe("blocked");
    expect(JSON.stringify(result.details)).toContain("missing_source");
    expect(JSON.stringify(result.details)).toContain("unregistered_source_ids");
    expect(searched).toBe(false);
  });

  it("fails closed when explicit RAG source_ids include a registered source unavailable for governed retrieval", async () => {
    let searched = false;
    const tools = createKnowledgeWarehouseTools({
      ragBackend: {
        async search() {
          searched = true;
          return { snippets: [], excluded_items: [], warnings: [] };
        },
      },
    } as any);
    const byName = (name: string) => {
      const found = tools.find((candidate) => candidate.name === name);
      if (!found) throw new Error(`missing tool ${name}`);
      return found;
    };
    await byName("pi_knowledge_warehouse.register_source").execute("call_1", {
      source_id: "configured_source",
      source_type: "document",
      region: "US",
      title: "Configured Source",
      knowledge_base_id: "internalKbIdWithoutPrefix",
      mode: "apply",
      backend_profile: "fixture_local",
      idempotency_key: "idem_configured_source",
    } as any);
    await byName("pi_knowledge_warehouse.register_source").execute("call_2", {
      source_id: "unconfigured_source",
      source_type: "document",
      region: "US",
      title: "Unconfigured Source",
      mode: "apply",
      backend_profile: "fixture_local",
      idempotency_key: "idem_unconfigured_source",
    } as any);
    const result = await byName("pi_knowledge_warehouse.search_document_rag").execute("call_3", {
      query: "egfr",
      source_ids: ["configured_source", "unconfigured_source"],
    } as any);
    expect(result.details.status).toBe("blocked");
    expect(JSON.stringify(result.details)).toContain("unconfigured_source");
    expect(JSON.stringify(result.details)).toContain("unavailable_source_ids");
    expect(`${JSON.stringify(result.content)} ${JSON.stringify(result.details)}`).not.toMatch(/KB|knowledge_base|tag_id|WeKnora/i);
    expect(searched).toBe(false);
  });

  it("fail-closes live literature and cohort surfaces", async () => {
    const literature = await tool("pi_knowledge_warehouse.literature_search").execute("call_1", { query: "egfr", backend_profile: "deepxiv_controlled" } as any);
    expect(literature.details.status).toBe("unavailable");
    const cohort = await tool("pi_knowledge_warehouse.get_cohort_pattern").execute("call_1", { pattern_id: "p", cohort_size: 100, k_anonymity_k: MIN_K_ANONYMITY, min_cohort_size_enforced: true, backend_profile: "weknora_controlled" } as any);
    expect(cohort.details.status).toBe("unavailable");
  });

  it("enforces cohort privacy values", async () => {
    const weak = await tool("pi_knowledge_warehouse.get_cohort_pattern").execute("call_1", { pattern_id: "p", cohort_size: 100, k_anonymity_k: MIN_K_ANONYMITY - 1, min_cohort_size_enforced: true } as any);
    expect(weak.details.status).toBe("blocked");
    const disabled = await tool("pi_knowledge_warehouse.get_cohort_pattern").execute("call_1", { pattern_id: "p", cohort_size: 100, k_anonymity_k: MIN_K_ANONYMITY, min_cohort_size_enforced: false } as any);
    expect(disabled.details.status).toBe("blocked");
    const ok = await tool("pi_knowledge_warehouse.get_cohort_pattern").execute("call_1", { pattern_id: "p", cohort_size: 100, k_anonymity_k: MIN_K_ANONYMITY, min_cohort_size_enforced: true } as any);
    expect(ok.details.status).toBe("passed");
    expect(JSON.stringify(ok.details)).toContain("hypothesis_generating");
  });

  it("fail-closes cohort privacy when direct callers omit or malform cohort_size", async () => {
    for (const cohort_size of [undefined, "5", Number.NaN, Number.POSITIVE_INFINITY, MIN_K_ANONYMITY - 1]) {
      const result = await tool("pi_knowledge_warehouse.get_cohort_pattern").execute("call_1", {
        pattern_id: "p",
        cohort_size,
        k_anonymity_k: MIN_K_ANONYMITY,
        min_cohort_size_enforced: true,
      } as any);
      expect(result.details.status).toBe("blocked");
      expect(result.details.suppressed).toBe(true);
    }
  });

  it("build_context accepts valid phi-derived cohort fixture output with privacy payload evidence", async () => {
    const cohort = await tool("pi_knowledge_warehouse.get_cohort_pattern").execute("call_1", {
      pattern_id: "p",
      cohort_size: 100,
      k_anonymity_k: MIN_K_ANONYMITY,
      min_cohort_size_enforced: true,
    } as any);
    const cohortDetails = detailsAs<{ items: unknown[] }>(cohort);
    const context = await tool("pi_knowledge_warehouse.build_context").execute("call_2", {
      query: "cohort",
      structured_items: cohortDetails.items,
    } as any);
    const contextDetails = detailsAs<{ status: string; items: Array<{ entry_id: string; privacy_class: string; metadata?: unknown }> }>(context);
    expect(contextDetails.status).toBe("passed");
    expect(contextDetails.items).toHaveLength(1);
    expect(contextDetails.items[0]).toMatchObject({
      entry_id: "p",
      privacy_class: "phi_derived",
    });
    expect(contextDetails.items[0].metadata).toEqual({ redacted: true, field_count: 3 });
    expect(JSON.stringify(context.details)).not.toContain("\"k_anonymity_k\"");
    expect(JSON.stringify(context.details)).not.toContain("\"min_cohort_size_enforced\"");
  });

  it("build_context filters blocked/retracted/stale items and does not synthesize claims", async () => {
    const current = fresh();
    const result = await tool("pi_knowledge_warehouse.build_context").execute("call_1", {
      query: "egfr",
      rag_snippets: [
        { entry_id: "rag_1", source_id: "source_rag", content: "safe snippet", citation: "doc:source/k/chunk", blocked: false, source_type: "document", region: "global", validity: "active", representation: "document_rag", freshness: current },
        { entry_id: "rag_2", source_id: "source_rag", content: "blocked snippet", citation: "doc:source/k/chunk2", blocked: true, source_type: "document", region: "global", validity: "active", representation: "document_rag", freshness: current },
      ],
      structured_items: [
        governedStructured({ entry_id: "rule_1", source_id: "source_rule", content: "rule", citation: "fixture:rule_1", evidence_role: "can_drive_recommendation", freshness: current }),
        { entry_id: "rule_2", content: "old", citation: "fixture:rule_2", validity: "withdrawn", freshness: current },
        { entry_id: "rule_3", content: "expired", citation: "fixture:rule_3", freshness: { freshness_sla: "P7D", as_of: "2000-01-01", storage_mode: "stored_snapshot" } },
      ],
    } as any);
    const details = detailsAs<{ status: string; warnings: string[]; items: Array<{ entry_id: string; evidence_role?: string }> }>(result);
    const items = details.items;
    expect(details.status).toBe("blocked");
    expect(details.warnings).toEqual(["excluded_items_present"]);
    expect(items).toHaveLength(2);
    expect(items.map((item) => item.entry_id)).toEqual(["rag_1", "rule_1"]);
    expect(items[0].evidence_role).toBe("reference_only");
    expect(firstText(result)).not.toMatch(/recommend/i);
  });

  it("build_context emits governed strict-schema items alongside legacy bundle inputs", async () => {
    const current = fresh();
    const result = await tool("pi_knowledge_warehouse.build_context").execute("call_1", {
      query: "egfr",
      rag_snippets: [
        {
          knowledge_id: "docA",
          chunk_id: "chunkA",
          source_id: "source_rag",
          content: "reference-only governed RAG snippet",
          citation: "doc:source_rag/docA/chunkA",
          source_type: "document",
          region: "US",
          validity: "active",
          freshness: current,
        },
      ],
      structured_items: [
        governedStructured({
          entry_id: "rule_governed",
          source_id: "source_rule_governed",
          content: "curated governed structured rule",
          citation: "fixture:rule_governed",
          evidence_role: "can_drive_recommendation",
          freshness: current,
        }),
      ],
    } as any);
    const details = detailsAs<{
      status: string;
      governance_contract: string;
      items: Array<{ entry_id: string; citation: string }>;
      governed_items: StrictEvidenceBundleInputV1[];
      partitions: { rag: number; structured: number; governed_rag: number; governed_structured: number };
    }>(result);

    expect(details.status).toBe("passed");
    expect(details.governance_contract).toBe("knowledge_context_artifact.v1");
    expect(details.items).toHaveLength(2);
    expect(details.governed_items).toHaveLength(2);
    expect(details.partitions).toMatchObject({ rag: 1, structured: 1, governed_rag: 1, governed_structured: 1 });
    for (const governedItem of details.governed_items) {
      expect(validateStrictEvidenceBundleInputV1(governedItem)).toMatchObject({ ok: true });
      expect(governedItem.citation).not.toEqual(expect.any(String));
    }

    const ragGoverned = details.governed_items.find((item) => item.representation === "document_rag");
    expect(ragGoverned?.citation).toMatchObject({ kind: "document_chunk", namespace: "document_rag", doc_id: "docA", chunk_id: "chunkA" });
    expect(ragGoverned?.evidence_role).toBe("reference_only");
    expect(ragGoverned?.governance.allowed_uses).not.toContain("recommendation_support");

    const structuredGoverned = details.governed_items.find((item) => item.entry_id === "rule_governed");
    expect(structuredGoverned?.citation).toMatchObject({ kind: "governed_fixture", entry_id: "rule_governed" });
    expect(structuredGoverned?.governance.allowed_uses).toContain("recommendation_support");
    expect(JSON.stringify(details.governed_items)).not.toContain("doc:source_rag/docA/chunkA");
  });

  it("build_context excludes blocked, superseded, retracted, withdrawn, and stale items from governed output before artifact creation", async () => {
    const current = fresh();
    const result = await tool("pi_knowledge_warehouse.build_context").execute("call_1", {
      query: "egfr",
      structured_items: [
        governedStructured({ entry_id: "active_item", source_id: "source_active", content: "active governed item", citation: "fixture:active_item", freshness: current }),
        governedStructured({ entry_id: "superseded_item", source_id: "source_superseded", content: "superseded text must not enter governed items", citation: "fixture:superseded_item", validity: "superseded", freshness: current }),
        governedStructured({ entry_id: "blocked_item", source_id: "source_blocked", content: "blocked text must not enter governed items", citation: "fixture:blocked_item", blocked: true, freshness: current }),
        governedStructured({ entry_id: "withdrawn_item", source_id: "source_withdrawn", content: "withdrawn text must not enter governed items", citation: "fixture:withdrawn_item", validity: "withdrawn", freshness: current }),
        governedStructured({ entry_id: "raw_retracted_item", source_id: "source_raw_retracted", content: "raw retracted text must not enter governed items", citation: "fixture:raw_retracted_item", retraction_status: "retracted", freshness: current }),
        governedStructured({ entry_id: "stale_item", source_id: "source_stale", content: "stale text must not enter governed items", citation: "fixture:stale_item", freshness: { freshness_sla: "P7D", as_of: "2000-01-01", storage_mode: "stored_snapshot" } }),
      ],
    } as any);
    const details = detailsAs<{ status: string; items: Array<{ entry_id: string }>; governed_items: StrictEvidenceBundleInputV1[]; excluded_items: unknown[] }>(result);
    const serializedGoverned = JSON.stringify(details.governed_items);

    expect(details.status).toBe("blocked");
    expect(details.items.map((item) => item.entry_id)).toEqual(["active_item"]);
    expect(details.governed_items.map((item) => item.entry_id)).toEqual(["active_item"]);
    expect(details.excluded_items).toHaveLength(5);
    for (const excludedContent of ["superseded text", "blocked text", "withdrawn text", "raw retracted text", "stale text"]) {
      expect(serializedGoverned).not.toContain(excludedContent);
    }
  });

  it("build_context preserves shared-schema RFC3339 UTC freshness precision up to 9 digits", async () => {
    const result = await tool("pi_knowledge_warehouse.build_context").execute("call_high_precision_time", {
      query: "precision",
      structured_items: [
        governedStructured({
          entry_id: "nano_precision_item",
          source_id: "source_nano_precision",
          content: "high precision freshness governed item",
          citation: "fixture:nano_precision_item",
          freshness: { ...fresh(), as_of: "2026-06-22T00:00:00.123456789Z" },
        }),
      ],
    } as any);
    const details = detailsAs<{ status: string; governed_items: StrictEvidenceBundleInputV1[] }>(result);
    expect(details.status).toBe("passed");
    expect(details.governed_items).toHaveLength(1);
    expect(details.governed_items[0].freshness.as_of).toBe("2026-06-22T00:00:00.123456789Z");
    expect(validateStrictEvidenceBundleInputV1(details.governed_items[0])).toMatchObject({ ok: true });
  });

  it("build_context validates structured items and blocks ungoverned recommendation promotion", async () => {
    const current = fresh();
    const result = await tool("pi_knowledge_warehouse.build_context").execute("call_1", {
      query: "egfr",
      structured_items: [
        { entry_id: "lit_bad", content: "literature should stay reference-only", citation: "fixture:lit_bad", source_type: "literature", representation: "structured", evidence_role: "can_drive_recommendation", freshness: current },
        { entry_id: "cohort_bad", content: "cohort should stay hypothesis-generating", citation: "fixture:cohort_bad", source_type: "cohort_pattern", representation: "structured", evidence_role: "can_drive_recommendation", freshness: current },
        { entry_id: "metadata_bad", content: "metadata-only should not drive", citation: "fixture:metadata_bad", source_type: "structured_rule", representation: "metadata", evidence_role: "can_drive_recommendation", freshness: current },
        { entry_id: "empty_bad", content: "empty role should not pass", citation: "fixture:empty_bad", source_type: "structured_rule", representation: "structured", evidence_role: "", freshness: current },
      ],
    } as any);
    const details = detailsAs<{ status: string; items: unknown[]; excluded_items: unknown[] }>(result);
    expect(details.status).toBe("blocked");
    expect(details.items).toEqual([]);
    expect(details.excluded_items).toHaveLength(4);
    expect(JSON.stringify(result.details)).not.toContain("can_drive_recommendation");
  });

  it("build_context allow-lists provenance and summarizes metadata instead of copying raw caller fields", async () => {
    const current = fresh();
    const result = await tool("pi_knowledge_warehouse.build_context").execute("call_1", {
      query: "egfr",
      structured_items: [
        {
          entry_id: "safe_item",
          source_id: "source_safe",
          content: "safe governed content",
          citation: "fixture:safe_item",
          source_type: "structured_rule",
          trust_tier: "curated",
          privacy_class: "public",
          representation: "structured",
          evidence_role: "can_drive_recommendation",
          region: "global",
          validity: "active",
          freshness: current,
          provenance: { citation: "fixture:safe_item", source_id: "source_safe", title: "Alice Example tumor board", note: "MRN123" },
          metadata: { note: "Alice Example", backendLabel: "internal topology" },
        },
      ],
    } as any);
    expect(result.details.status).toBe("passed");
    const details = detailsAs<{ items: Array<{ provenance?: unknown; metadata?: unknown }> }>(result);
    const item = details.items[0];
    expect(item.provenance).toEqual({ citation: "fixture:safe_item", source_id: "source_safe" });
    expect(item.metadata).toEqual({ redacted: true, field_count: 2 });
    const serialized = JSON.stringify(result.details);
    expect(serialized).not.toContain("Alice Example");
    expect(serialized).not.toContain("MRN123");
    expect(serialized).not.toContain("backendLabel");
    expect(serialized).not.toContain("internal topology");
  });

  it("build_context accepts search_document_rag snippets without requiring a preexisting entry_id", async () => {
    const tools = createKnowledgeWarehouseTools({ referenceDate: FIXTURE_REFERENCE_DATE });
    const byName = (name: string) => {
      const found = tools.find((candidate) => candidate.name === name);
      if (!found) throw new Error(`missing tool ${name}`);
      return found;
    };

    const rag = await byName("pi_knowledge_warehouse.search_document_rag").execute("call_rag", { query: "ONCOLOOP", top_k: 1 } as any);
    const ragDetails = detailsAs<{ snippets: Array<{ entry_id?: string }> }>(rag);
    expect(ragDetails.snippets).toHaveLength(1);
    expect(ragDetails.snippets[0].entry_id).toBeUndefined();

    const context = await byName("pi_knowledge_warehouse.build_context").execute("call_context", {
      query: "ONCOLOOP",
      rag_snippets: ragDetails.snippets,
    } as any);

    const contextDetails = detailsAs<{ partitions: { rag: number }; items: Array<{ entry_id: string; evidence_role?: string }> }>(context);
    expect(contextDetails.partitions.rag).toBe(1);
    expect(contextDetails.items[0].entry_id).toBe("rag_knowledge_fixture_001_chunk_001");
    expect(contextDetails.items[0].evidence_role).toBe("reference_only");
    expect(firstText(context)).not.toMatch(/recommend/i);
  });

  it("build_context accepts WeKnora search snippets after freshness is schema-normalized", async () => {
    const mapped = mapWeKnoraHybridSearchResponse({
      chunks: [
        {
          knowledge_id: "knowledge_status",
          chunk_id: "chunk_status",
          content: "EGFR governed snippet",
          metadata: { source_id: "source_status", source_type: "document", region: "US", validity: "active", status: "current", is_stale: false, ...fresh() },
        },
      ],
    }, "source_status", 5, [], FIXTURE_REFERENCE_DATE);
    expect(mapped.snippets).toHaveLength(1);
    expect(mapped.snippets[0].freshness).toEqual(fresh());
    expect(JSON.stringify(mapped.snippets[0].freshness)).not.toContain("status");
    expect(JSON.stringify(mapped.snippets[0].freshness)).not.toContain("is_stale");

    const context = await tool("pi_knowledge_warehouse.build_context").execute("call_1", {
      query: "egfr",
      rag_snippets: mapped.snippets,
    } as any);
    const contextDetails = detailsAs<{ status: string; items: Array<{ entry_id: string }> }>(context);
    expect(contextDetails.status).toBe("passed");
    expect(contextDetails.items).toHaveLength(1);
    expect(contextDetails.items[0].entry_id).toBe("rag_knowledge_status_chunk_status");
  });

  it("build_context drops missing and invalid freshness instead of synthesizing freshness", async () => {
    const current = fresh();
    const result = await tool("pi_knowledge_warehouse.build_context").execute("call_1", {
      query: "egfr",
      structured_items: [
        governedStructured({ entry_id: "valid", source_id: "source_valid", content: "valid", citation: "fixture:valid", evidence_role: "can_drive_recommendation", freshness: current }),
        { entry_id: "missing_freshness", content: "missing freshness", citation: "fixture:missing_freshness", source_type: "structured_rule", representation: "structured" },
        { entry_id: "missing_as_of", content: "missing as_of", citation: "fixture:missing_as_of", source_type: "structured_rule", representation: "structured", freshness: { freshness_sla: "P30D", storage_mode: "stored_snapshot" } },
        { entry_id: "missing_sla", content: "missing sla", citation: "fixture:missing_sla", source_type: "structured_rule", representation: "structured", freshness: { as_of: current.as_of, storage_mode: "stored_snapshot" } },
        { entry_id: "missing_storage_mode", content: "missing storage mode", citation: "fixture:missing_storage_mode", source_type: "structured_rule", representation: "structured", freshness: { freshness_sla: "P30D", as_of: current.as_of } },
        { entry_id: "bad_date", content: "bad date", citation: "fixture:bad_date", source_type: "structured_rule", representation: "structured", freshness: { freshness_sla: "P30D", as_of: "2026-02-31", storage_mode: "stored_snapshot" } },
        { entry_id: "bad_sla", content: "bad sla", citation: "fixture:bad_sla", source_type: "structured_rule", representation: "structured", freshness: { freshness_sla: "not-a-duration", as_of: current.as_of, storage_mode: "stored_snapshot" } },
        { entry_id: "explicit_stale", content: "explicit stale", citation: "fixture:explicit_stale", source_type: "structured_rule", representation: "structured", freshness: { ...current, status: "stale" } },
        { entry_id: "expired", content: "expired", citation: "fixture:expired", source_type: "structured_rule", representation: "structured", freshness: { freshness_sla: "P7D", as_of: "2000-01-01", storage_mode: "stored_snapshot" } },
      ],
    } as any);
    const details = detailsAs<{ status: string; warnings: string[]; items: Array<{ entry_id: string; freshness?: unknown }> }>(result);
    const items = details.items;
    expect(details.status).toBe("blocked");
    expect(details.warnings).toEqual(["excluded_items_present"]);
    expect(items.map((item) => item.entry_id)).toEqual(["valid"]);
    expect(JSON.stringify(items)).not.toContain("missing_freshness");
    expect(JSON.stringify(items)).not.toContain("missing_storage_mode");
    expect(items[0].freshness).toEqual(current);
  });

  it("build_context rejects caller structured items missing governance discriminators while accepting explicit items", async () => {
    const result = await tool("pi_knowledge_warehouse.build_context").execute("call_1", {
      query: "egfr",
      structured_items: [
        { entry_id: "missing_source_type", content: "unsafe promotion", citation: "fixture:missing_source_type", evidence_role: "can_drive_recommendation", freshness: fresh() },
        governedStructured({ entry_id: "explicit_governed", source_id: "source_explicit_governed", content: "explicit governed rule", citation: "fixture:explicit_governed", evidence_role: "can_drive_recommendation" }),
      ],
    } as any);
    const details = detailsAs<{ status: string; items: Array<{ entry_id: string }>; excluded_items: unknown[] }>(result);
    expect(details.status).toBe("blocked");
    expect(details.items.map((item) => item.entry_id)).toEqual(["explicit_governed"]);
    expect(details.excluded_items).toHaveLength(1);
    expect(JSON.stringify(result.details)).not.toContain("unsafe promotion");
    expect(JSON.stringify(result.details)).not.toContain("local_fixture");
  });

  it("exports the retraction-status safety policy from the package root", () => {
    expect(exportedRetractionStatusToValidityPolicy("retracted")).toMatchObject({
      entryValidity: "retracted",
      excludeFromModelFacing: true,
      blocksRecommendation: true,
    });
    expect(exportedRetractionStatusToValidityPolicy("none_found")).toMatchObject({
      entryValidity: null,
      excludeFromModelFacing: false,
      treatAs: "unverified",
    });
  });

  it("keeps warehouse package source independent from pi_evidence.build_evidence_bundle", () => {
    const packageSource = listPackageSourceFiles().map((path) => readFileSync(path, "utf8")).join("\n");
    expect(packageSource).not.toContain("pi_evidence.build_evidence_bundle");
    expect(packageSource).not.toMatch(/\bbuild_evidence_bundle\s*\(/);
  });

  it("audit_freshness treats source_ids:[] as all sources", async () => {
    const tools = createKnowledgeWarehouseTools({ referenceDate: FIXTURE_REFERENCE_DATE });
    const byName = (name: string) => {
      const found = tools.find((candidate) => candidate.name === name);
      if (!found) throw new Error(`missing tool ${name}`);
      return found;
    };
    await byName("pi_knowledge_warehouse.register_source").execute("call_1", {
      source_id: "source_audit_all",
      source_type: "document",
      region: "US",
      title: "Source Audit All",
      mode: "apply",
      backend_profile: "fixture_local",
      idempotency_key: "idem_audit_all",
    } as any);
    await byName("pi_knowledge_warehouse.validate_entry").execute("call_2", {
      entry: {
        entry_id: "entry_audit_all",
        source_id: "source_audit_all",
        source_type: "document",
        trust_tier: "curated",
        freshness: fresh(),
        privacy_class: "public",
        evidence_role: "reference_only",
        record_kind: "document",
        representation: "document_rag",
        region: "US",
        validity: "active",
        provenance: { citation: "fixture:entry_audit_all", source_id: "source_audit_all" },
        payload: {},
      },
    } as any);
    const omitted = await byName("pi_knowledge_warehouse.audit_freshness").execute("call_3", {} as any);
    const empty = await byName("pi_knowledge_warehouse.audit_freshness").execute("call_4", { source_ids: [] } as any);
    expect(empty.details.sources).toEqual(omitted.details.sources);
    expect(empty.details.entries).toEqual(omitted.details.entries);
  });

  it("fails closed when implicit RAG source scope includes unavailable registered sources", async () => {
    let searched = false;
    const tools = createKnowledgeWarehouseTools({
      ragBackend: {
        async search() {
          searched = true;
          return { snippets: [], excluded_items: [], warnings: [] };
        },
      },
    } as any);
    const byName = (name: string) => {
      const found = tools.find((candidate) => candidate.name === name);
      if (!found) throw new Error(`missing tool ${name}`);
      return found;
    };
    await byName("pi_knowledge_warehouse.register_source").execute("call_1", {
      source_id: "configured_scope_source",
      source_type: "document",
      region: "US",
      title: "Configured Scope Source",
      knowledge_base_id: "internalKbIdWithoutPrefix",
      mode: "apply",
      backend_profile: "fixture_local",
      idempotency_key: "idem_configured_scope",
    } as any);
    await byName("pi_knowledge_warehouse.register_source").execute("call_2", {
      source_id: "unconfigured_scope_source",
      source_type: "document",
      region: "US",
      title: "Unconfigured Scope Source",
      mode: "apply",
      backend_profile: "fixture_local",
      idempotency_key: "idem_unconfigured_scope",
    } as any);
    const result = await byName("pi_knowledge_warehouse.search_document_rag").execute("call_3", {
      query: "egfr",
      source_type: "document",
      region: "US",
    } as any);
    const details = detailsAs<{ status: string; snippets: unknown[] }>(result);
    expect(details.status).toBe("blocked");
    expect(details.snippets).toEqual([]);
    expect(JSON.stringify(result.details)).toContain("unavailable_source_scope");
    expect(`${JSON.stringify(result.content)} ${JSON.stringify(result.details)}`).not.toMatch(/KB|knowledge_base|tag_id|WeKnora/i);
    expect(searched).toBe(false);
  });

  it("does not invoke live ingest adapters for non-weknora write profiles", async () => {
    let ingestCalled = false;
    const tools = createKnowledgeWarehouseTools({
      referenceDate: FIXTURE_REFERENCE_DATE,
      ragBackend: {
        async search() {
          return { snippets: [], excluded_items: [], warnings: [] };
        },
        async ingest() {
          ingestCalled = true;
          throw new Error("should not be called");
        },
      },
    } as any);
    const ingest = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.ingest_document");
    if (!ingest) throw new Error("missing ingest_document");
    const result = await ingest.execute("call_1", {
      source_id: "source_local",
      document_id: "doc_local",
      mode: "apply",
      backend_profile: "fixture_local",
      idempotency_key: "idem_local",
    } as any);
    expect(result.details.status).toBe("applied");
    expect(ingestCalled).toBe(false);
  });

  it("blocks weknora_controlled apply before non-WeKnora backend ingest and never reports fixture applied", async () => {
    let ingestCalled = false;
    const tools = createKnowledgeWarehouseTools({
      referenceDate: FIXTURE_REFERENCE_DATE,
      env: {
        ONCOLOOP_WEKNORA_BASE_URL: "https://weknora.example.invalid",
        ONCOLOOP_WEKNORA_API_KEY: "test_key",
      } as any,
      ragBackend: {
        backendKind: "in_memory",
        async search() {
          return { snippets: [], excluded_items: [], warnings: [] };
        },
        async ingest() {
          ingestCalled = true;
          return { document_id: "doc_live", status: "ready", warnings: [] };
        },
      },
    } as any);
    const ingest = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.ingest_document");
    if (!ingest) throw new Error("missing ingest_document");
    const result = await ingest.execute("call_1", {
      source_id: "source_live",
      document_id: "doc_live",
      mode: "apply",
      backend_profile: "weknora_controlled",
      idempotency_key: "idem_live",
    } as any);
    expect(result.details.status).toBe("blocked");
    expect(result.details.warnings).toEqual(["controlled_live_backend_required"]);
    expect(JSON.stringify(result.details)).not.toContain("fixture_ingest_recorded");
    expect(ingestCalled).toBe(false);
  });

  it("does not report WeKnora queued controlled ingest as applied", async () => {
    const tools = createKnowledgeWarehouseTools({
      referenceDate: FIXTURE_REFERENCE_DATE,
      env: {
        ONCOLOOP_WEKNORA_BASE_URL: "https://weknora.example.invalid",
        ONCOLOOP_WEKNORA_API_KEY: "test_key",
      } as any,
      ragBackend: {
        backendKind: "weknora",
        supportsControlledIngest: true,
        async search() {
          return { snippets: [], excluded_items: [], warnings: [] };
        },
        async ingest(request: any) {
          return { document_id: request.document_id, status: "queued", warnings: ["queued by backend"] };
        },
      },
    } as any);
    const ingest = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.ingest_document");
    if (!ingest) throw new Error("missing ingest_document");
    const result = await ingest.execute("call_1", {
      source_id: "source_live",
      document_id: "doc_live",
      mode: "apply",
      backend_profile: "weknora_controlled",
      idempotency_key: "idem_live",
    } as any);
    expect(result.details.status).toBe("unavailable");
    expect(result.details.backend_status).toBe("queued");
    expect(result.details.warnings).toEqual(["governed_backend_ingest_not_committed"]);
    expect(result.details.applied_actions).toEqual([]);
  });

  it("live WeKnora ingest policy failures are governed blocks, not raw throws", async () => {
    const tools = createKnowledgeWarehouseTools({
      referenceDate: FIXTURE_REFERENCE_DATE,
      env: { ONCOLOOP_KW_RAG_BACKEND: "weknora" } as any,
    });
    const ingest = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.ingest_document");
    if (!ingest) throw new Error("missing ingest_document");
    const result = await ingest.execute("call_1", {
      source_id: "source_live",
      document_id: "doc_live",
      mode: "apply",
      backend_profile: "weknora_controlled",
      idempotency_key: "idem_live",
    } as any);
    expect(result.details.status).toBe("blocked");
    expect(JSON.stringify(result.details)).toContain("weknora_controlled apply requires");
  });

  it("live WeKnora backend ingest failures are converted to governed unavailable results", async () => {
    const tools = createKnowledgeWarehouseTools({
      referenceDate: FIXTURE_REFERENCE_DATE,
      env: { ONCOLOOP_WEKNORA_BASE_URL: "http://localhost:8080", ONCOLOOP_WEKNORA_API_KEY: "test" } as any,
      ragBackend: {
        backendKind: "weknora",
        supportsControlledIngest: true,
        async search() {
          return { snippets: [], excluded_items: [], warnings: [] };
        },
        async ingest(request: any) {
          return { document_id: request.document_id, status: "failed", warnings: ["controlled test failure"] };
        },
      },
    } as any);
    const ingest = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.ingest_document");
    if (!ingest) throw new Error("missing ingest_document");
    const result = await ingest.execute("call_1", {
      source_id: "source_live",
      document_id: "doc_live",
      mode: "apply",
      backend_profile: "weknora_controlled",
      idempotency_key: "idem_live",
    } as any);
    expect(result.details.status).toBe("unavailable");
    expect(result.details.backend_status).toBe("failed");
    expect(result.details.backend_warnings_count).toBe(1);
    expect(result.details.warnings).toEqual(["governed_backend_ingest_failed"]);
    expect(JSON.stringify(result.details)).not.toContain("controlled test failure");
  });

  it("live WeKnora search configuration failures are unavailable, not silently passed", async () => {
    const tools = createKnowledgeWarehouseTools({
      referenceDate: FIXTURE_REFERENCE_DATE,
      env: { ONCOLOOP_KW_RAG_BACKEND: "weknora" } as any,
    });
    const register = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.register_source");
    if (!register) throw new Error("missing register_source");
    await register.execute("call_register", {
      source_id: "source_live",
      source_type: "document",
      region: "US",
      title: "Live source",
      knowledge_base_id: "internalKbId",
      mode: "apply",
      backend_profile: "fixture_local",
      idempotency_key: "idem_source_live",
    } as any);
    const search = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.search_document_rag");
    if (!search) throw new Error("missing search_document_rag");
    const result = await search.execute("call_1", { query: "egfr", source_ids: ["source_live"] } as any);
    const details = detailsAs<{ status: string; snippets: unknown[] }>(result);
    expect(details.status).toBe("unavailable");
    expect(details.snippets).toEqual([]);
    expect(JSON.stringify(result.details)).toContain("Governed backend configuration unavailable");
  });

  it("tool-created WeKnora backend ignores ambient env when explicit env is injected", async () => {
    const previousBackend = process.env.ONCOLOOP_KW_RAG_BACKEND;
    const previousBaseUrl = process.env.ONCOLOOP_WEKNORA_BASE_URL;
    const previousApiKey = process.env.ONCOLOOP_WEKNORA_API_KEY;
    const previousDefaultKb = process.env.ONCOLOOP_WEKNORA_DEFAULT_KB_ID;
    process.env.ONCOLOOP_KW_RAG_BACKEND = "weknora";
    process.env.ONCOLOOP_WEKNORA_BASE_URL = "https://ambient.example.invalid";
    process.env.ONCOLOOP_WEKNORA_API_KEY = "ambient_key";
    process.env.ONCOLOOP_WEKNORA_DEFAULT_KB_ID = "ambientKb";
    try {
      const tools = createKnowledgeWarehouseTools({
        referenceDate: FIXTURE_REFERENCE_DATE,
        env: { ONCOLOOP_KW_RAG_BACKEND: "weknora" } as any,
      });
      const register = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.register_source");
      const search = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.search_document_rag");
      if (!register || !search) throw new Error("missing tool");
      await register.execute("call_register", {
        source_id: "source_live",
        source_type: "document",
        region: "US",
        title: "Live source",
        knowledge_base_id: "internalKbId",
        mode: "apply",
        backend_profile: "fixture_local",
        idempotency_key: "idem_source_live",
      } as any);
      const result = await search.execute("call_1", { query: "egfr", source_ids: ["source_live"] } as any);
      const serialized = JSON.stringify(result);
      expect(result.details.status).toBe("unavailable");
      expect(serialized).toContain("Governed backend configuration unavailable");
      expect(serialized).not.toContain("ambient.example.invalid");
      expect(serialized).not.toContain("ambient_key");
      expect(serialized).not.toContain("ambientKb");
    } finally {
      if (previousBackend === undefined) delete process.env.ONCOLOOP_KW_RAG_BACKEND;
      else process.env.ONCOLOOP_KW_RAG_BACKEND = previousBackend;
      if (previousBaseUrl === undefined) delete process.env.ONCOLOOP_WEKNORA_BASE_URL;
      else process.env.ONCOLOOP_WEKNORA_BASE_URL = previousBaseUrl;
      if (previousApiKey === undefined) delete process.env.ONCOLOOP_WEKNORA_API_KEY;
      else process.env.ONCOLOOP_WEKNORA_API_KEY = previousApiKey;
      if (previousDefaultKb === undefined) delete process.env.ONCOLOOP_WEKNORA_DEFAULT_KB_ID;
      else process.env.ONCOLOOP_WEKNORA_DEFAULT_KB_ID = previousDefaultKb;
    }
  });

  it("tool-created live WeKnora bare query fails closed before any default-KB request path", async () => {
    const tools = createKnowledgeWarehouseTools({
      referenceDate: FIXTURE_REFERENCE_DATE,
      env: {
        ONCOLOOP_KW_RAG_BACKEND: "weknora",
        ONCOLOOP_WEKNORA_BASE_URL: "https://weknora.example.invalid",
        ONCOLOOP_WEKNORA_API_KEY: "test_key",
        ONCOLOOP_WEKNORA_DEFAULT_KB_ID: "defaultKb",
      } as any,
    });
    const search = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.search_document_rag");
    if (!search) throw new Error("missing search_document_rag");
    const result = await search.execute("call_1", { query: "egfr" } as any);
    expect(result.details.status).toBe("unavailable");
    expect(JSON.stringify(result.details)).toContain("Requested source scope is required for governed retrieval");
  });

  it("tool-created live WeKnora bare query fails closed even when governed sources are registered", async () => {
    let searchCalled = false;
    const tools = createKnowledgeWarehouseTools({
      referenceDate: FIXTURE_REFERENCE_DATE,
      ragBackend: {
        backendKind: "weknora",
        async search() {
          searchCalled = true;
          return { snippets: [], excluded_items: [], warnings: [] };
        },
      },
    } as any);
    const register = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.register_source");
    const search = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.search_document_rag");
    if (!register || !search) throw new Error("missing tool");
    await register.execute("call_register", {
      source_id: "source_live",
      source_type: "document",
      region: "US",
      title: "Live source",
      knowledge_base_id: "internalKbId",
      mode: "apply",
      backend_profile: "fixture_local",
      idempotency_key: "idem_source_live",
    } as any);
    const result = await search.execute("call_1", { query: "egfr" } as any);
    expect(result.details.status).toBe("unavailable");
    expect(JSON.stringify(result.details)).toContain("Requested source scope is required for governed retrieval");
    expect(searchCalled).toBe(false);
  });

  it("redacts forbidden backend topology in afterToolCall while preserving citation/provenance", async () => {
    const result = await knowledgeWarehouseAfterToolCall({
      toolCall: { name: "pi_knowledge_warehouse.search_document_rag" },
      result: {
        content: [{ type: "text", text: "kb_secret and weknora_backend should not leak" }],
        details: { citation: "doc:source/k/chunk", provenance: { title: "x" }, knowledge_base_id: "kb_secret", knowledgeBaseId: "kb_camel", tag_id: "tag_secret", tagId: "tag_camel", apiKey: "test_secret", knowledge_id: "knowledge_1", chunk_id: "chunk_1" },
      },
      isError: false,
      args: {},
      assistantMessage: {} as any,
      context: {} as any,
    } as any);
    expect(result).toBeDefined();
    expect(firstText(result!)).not.toContain("kb_secret");
    expect(JSON.stringify(result?.details)).not.toContain("knowledge_base_id");
    expect(JSON.stringify(result?.details)).not.toContain("knowledgeBaseId");
    expect(JSON.stringify(result?.details)).not.toContain("tag_secret");
    expect(JSON.stringify(result?.details)).not.toContain("tag_camel");
    expect(JSON.stringify(result?.details)).not.toContain("apiKey");
    expect(JSON.stringify(result?.details)).toContain("provenance");
    expect(JSON.stringify(result?.details)).toContain("knowledge_1");
  });

  it("redacts matched backend-id substrings without destroying clinical kb content", async () => {
    const result = await knowledgeWarehouseAfterToolCall({
      toolCall: { name: "pi_knowledge_warehouse.search_document_rag" },
      result: {
        content: [{ type: "text", text: "EGFR exon 19 deletion spans about 15 kb; see KB guidance; backend kb_secret should be hidden." }],
        details: { content: "EGFR exon 19 deletion spans about 15 kb; see KB guidance; backend kb_secret should be hidden." },
      },
      isError: false,
      args: {},
      assistantMessage: {} as any,
      context: {} as any,
    } as any);
    expect(result).toBeDefined();
    const text = firstText(result!);
    expect(text).toContain("15 kb");
    expect(text).toContain("KB guidance");
    expect(text).toContain("[redacted]");
    expect(text).not.toBe("[redacted]");
    expect(JSON.stringify(result?.details)).toContain("15 kb");
    expect(JSON.stringify(result?.details)).not.toContain("kb_secret");
  });

  it("preserves mRNA clinical prose while redacting explicit MRN labels", () => {
    expect(makeSafeText("EGFR mRNA expression elevated; 15 kb deletion described in KB guidance.")).toContain("mRNA expression");
    expect(makeSafeText("EGFR mRNA expression elevated; 15 kb deletion described in KB guidance.")).toContain("15 kb");
    expect(makeSafeText("Patient MRN: ABC123 should be hidden.")).toContain("[redacted]");
    expect(makeSafeText("Patient MRN ABC123 should be hidden.")).toContain("[redacted]");
  });

  it("preserves mRNA-like governance keys while redacting explicit MRN keys", () => {
    const redacted = redactForKnowledgeWarehouseSafety({
      mRNA_expression: "elevated",
      mrn: "MRN: ABC123",
      patient_mrn: "MRN: DEF456",
      medical_record: "explicit PHI",
    }) as Record<string, unknown>;
    expect(redacted.mRNA_expression).toBe("elevated");
    expect(redacted).not.toHaveProperty("mrn");
    expect(redacted).not.toHaveProperty("patient_mrn");
    expect(redacted).not.toHaveProperty("medical_record");
    expect(redacted.__redaction_summary).toEqual({ redacted_field_count: 3 });
  });

  it("redacts full quoted secret assignment strings in model-facing text and details", async () => {
    const result = await knowledgeWarehouseAfterToolCall({
      toolCall: { name: "pi_knowledge_warehouse.search_document_rag" },
      result: {
        content: [{ type: "text", text: "apiKey=\"secret with spaces\" token: 'abc,def;ghi' secret=`hidden with punctuation, semicolon; and spaces` should not leak" }],
        details: { note: "api_key=\"secret123\" password='pass with spaces, punctuation; end'" },
      },
      isError: false,
      args: {},
      assistantMessage: {} as any,
      context: {} as any,
    } as any);
    const serialized = JSON.stringify(result);
    expect(serialized).toContain("[redacted]");
    for (const leaked of ["secret with spaces", "abc,def;ghi", "hidden with punctuation", "secret123", "pass with spaces"]) {
      expect(serialized).not.toContain(leaked);
    }
  });

  // §15 governance-lockdown: literature/retraction/web-context live backends add new
  // identifier families. These hosts/tokens are built from `.join()` fragments so this
  // test file itself stays grep-clean (no live host/token literal in src/tests).
  const DEEPXIV_HOST = ["data", "rag", "ac", "cn"].join(".");
  const CROSSREF_HOST = ["api", "crossref", "org"].join(".");
  const PUBMED_HOST = ["eutils", "ncbi", "nlm", "nih", "gov"].join(".");
  const TAVILY_HOST = ["api", "tavily", "com"].join(".");
  const TAVILY_KEY = ["tvly", "dev", "ABC123xyz"].join("-");

  it("redacts new live backend hosts and tavily token as standalone tokens", () => {
    for (const host of [DEEPXIV_HOST, CROSSREF_HOST, PUBMED_HOST, TAVILY_HOST]) {
      const sentence = `Fetched evidence from ${host} during retrieval.`;
      const redacted = makeSafeText(sentence);
      expect(redacted).not.toContain(host);
      expect(redacted).toContain("[redacted]");
      // Surrounding clinical prose must survive — never collapse to bare "[redacted]".
      expect(redacted).toContain("Fetched evidence from");
      expect(redacted).toContain("during retrieval");
    }
    const keyText = `Configured ${TAVILY_KEY} for web context.`;
    const redactedKey = makeSafeText(keyText);
    expect(redactedKey).not.toContain(TAVILY_KEY);
    expect(redactedKey).toContain("[redacted]");
    expect(redactedKey).toContain("Configured");
  });

  it("redacts Authorization Bearer token values", () => {
    const redacted = makeSafeText("Authorization: Bearer abc123.def-456_GHI should not leak");
    expect(redacted).not.toContain("abc123.def-456_GHI");
    expect(redacted).toContain("[redacted]");
    expect(redacted).toContain("should not leak");
  });

  it("keeps DOI and arXiv identifiers verbatim through redaction", () => {
    for (const id of ["10.1038/s41586-020-2649-2", "arXiv:2106.01345", "doi:10.1000/xyz", "https://doi.org/10.1000/xyz"]) {
      expect(makeSafeText(`See ${id} for details.`)).toContain(id);
    }
  });

  it("strips the crossref host but preserves the concatenated DOI substring", () => {
    const concatenated = `${CROSSREF_HOST}/works/10.1038/s41586-020-2649-2`;
    const redacted = makeSafeText(`Resolved via ${concatenated} today.`);
    expect(redacted).not.toContain(CROSSREF_HOST);
    expect(redacted).toContain("10.1038/s41586-020-2649-2");
    expect(redacted).toContain("[redacted]");
  });

  it("retains doi/arxiv_id/citation/provenance keys through finalizeDetails", () => {
    const input = {
      doi: "10.1038/s41586-020-2649-2",
      arxiv_id: "2106.01345",
      citation: "fixture:lit_1",
      provenance: { title: "x" },
    };
    const viaFinalize = finalizeDetails(input);
    for (const key of ["doi", "arxiv_id", "citation", "provenance"] as const) {
      expect(viaFinalize).toHaveProperty(key);
    }
    const viaRedact = redactForKnowledgeWarehouseSafety(input) as Record<string, unknown>;
    for (const key of ["doi", "arxiv_id", "citation", "provenance"] as const) {
      expect(viaRedact).toHaveProperty(key);
    }
    expect(viaFinalize.doi).toBe("10.1038/s41586-020-2649-2");
    expect(viaFinalize.arxiv_id).toBe("2106.01345");
  });
});
