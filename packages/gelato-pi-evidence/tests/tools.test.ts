import { describe, expect, it } from "vitest";
import type { EvidenceBundleArtifactV1, EvidenceBundleContainerV2, EvidenceGovernanceV1, KnowledgeContextArtifactV1, KnowledgeContextWarningCodeV1, StrictEvidenceBundleInputV1 } from "@gelato/schemas";
import {
  canonicalizeJsonV1,
  computeKnowledgeContextArtifactDigestV1,
  computeKnowledgeContextArtifactMacV1,
  computeKnowledgeContextItemDigestV1,
  validateEvidenceBundleContainerV2,
  validateTrustedEvidenceBundleArtifactV1,
} from "@gelato/schemas";
import { createEvidenceTools } from "../src/tools/evidence-tools.ts";
import { FixtureCasePackStore, type CasePackStore } from "../src/stores/case-pack-store.ts";
import { FixtureKnowledgeStore } from "../src/stores/knowledge-store.ts";
import type { KnowledgeStore } from "../src/stores/knowledge-store.ts";
import type { TrustedEvidenceBundleArtifactStoreV1 } from "../src/stores/in-memory-evidence-bundle-artifact-store.ts";
import type { KnowledgeContextRuntimeContextV1, TrustedKnowledgeContextResolverV1 } from "../src/artifacts/knowledge-context-consumer.ts";
import { createInMemoryEvidenceBundleArtifactStoreV1 } from "../src/index.ts";

function createTestEvidenceTools(options: Parameters<typeof createEvidenceTools>[0] = {}) {
  return createEvidenceTools({ evidenceBundleArtifactStore: createInMemoryEvidenceBundleArtifactStoreV1(), ...options });
}

function tool(name: string) {
  const found = createTestEvidenceTools().find((item) => item.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

function authorityBoundaryCounters() {
  const counters = {
    caseStore: 0,
    artifactPut: 0,
    artifactResolve: 0,
    knowledgeStore: 0,
    knowledgeResolver: 0,
  };
  const caseStore: CasePackStore = {
    async listCases() { counters.caseStore++; return []; },
    async loadCase() { counters.caseStore++; throw new Error("case store must not run"); },
    async getTimeline() { counters.caseStore++; return []; },
    async getSemanticFeatures() { counters.caseStore++; return []; },
  };
  const knowledgeStore: KnowledgeStore = {
    async prepareIngest() { counters.knowledgeStore++; throw new Error("knowledge store must not run"); },
    async upsertCollection() { counters.knowledgeStore++; throw new Error("knowledge store must not run"); },
    async search() { counters.knowledgeStore++; return []; },
  };
  const evidenceBundleArtifactStore: TrustedEvidenceBundleArtifactStoreV1 = {
    async putIfAbsent() { counters.artifactPut++; return { status: "conflict" }; },
    async resolve() { counters.artifactResolve++; return undefined; },
  };
  const knowledgeContextResolver: TrustedKnowledgeContextResolverV1 = {
    async resolve() {
      counters.knowledgeResolver++;
      return { ok: false, code: "ARTIFACT_REF_NOT_FOUND", audit_message: "Knowledge context reference was not found" };
    },
  };
  return { counters, caseStore, evidenceBundleArtifactStore, knowledgeContextResolver, knowledgeStore };
}

const validKnowledgeContextRef = "kwctx_v1_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq";
const governedRuntimeContext: KnowledgeContextRuntimeContextV1 = {
  deployment_id: "dep_1",
  run_id: "run_1",
  case_id: "synthetic_case_0001",
  stage: "cip",
  snapshot_id: "snap_1",
  policy_version: "knowledge_governance.v1",
  now: "2026-06-22T08:01:00Z",
};

function governedItem(overrides: Partial<Omit<StrictEvidenceBundleInputV1, "item_digest">> = {}): StrictEvidenceBundleInputV1 {
  const governance: EvidenceGovernanceV1 = {
    blocked: false,
    visibility: "model_safe",
    verification_status: "not_applicable",
    retraction_status: "not_applicable",
    allowed_uses: ["context_reference", "candidate_generation", "recommendation_support", "audit"],
    policy_status: "allowed",
    policy_codes: ["governance_checked"],
  };
  const body = {
    entry_id: "rule_1",
    source_id: "source_rule_1",
    source_type: "structured_rule",
    trust_tier: "curated",
    freshness: { freshness_sla: "P30D", as_of: "2026-06-22T00:00:00Z", storage_mode: "stored_snapshot" },
    privacy_class: "public",
    evidence_role: "can_drive_recommendation",
    representation: "structured",
    region: "global",
    validity: "active",
    citation: { kind: "structured_entry", namespace: "clinical_rule", source_id: "source_rule_1", entry_id: "rule_1", version: "v1" },
    content: "governed structured evidence for ATC B01A.",
    governance,
    ...overrides,
  } as Omit<StrictEvidenceBundleInputV1, "item_digest">;
  return { ...body, item_digest: computeKnowledgeContextItemDigestV1(body) };
}

function governedArtifact(items: StrictEvidenceBundleInputV1[], warning_codes: KnowledgeContextWarningCodeV1[] = []): KnowledgeContextArtifactV1 {
  const body = {
    schema_version: "knowledge_context_artifact.v1",
    producer: "pi-knowledge-warehouse",
    issuer: "oncoloop-orchestrator",
    audience: "pi-evidence",
    scope: {
      kind: "single_tenant_case",
      deployment_id: "dep_1",
      run_id: "run_1",
      case_id: "synthetic_case_0001",
      stage: "cip",
      snapshot_id: "snap_1",
    },
    policy_version: "knowledge_governance.v1",
    governance_checked_at: "2026-06-22T08:00:00Z",
    governance_epoch: "epoch_1",
    retraction_policy_version: "retraction_policy.v1",
    issued_at: "2026-06-22T08:00:30Z",
    expires_at: "2026-06-22T08:05:30Z",
    replay: { mode: "idempotent", idempotency_key: "test_reuse" },
    limits_policy: "knowledge_context_limits.v1",
    items,
    warning_codes,
  } as Omit<KnowledgeContextArtifactV1, "digest" | "authenticity">;
  return {
    ...body,
    digest: computeKnowledgeContextArtifactDigestV1(body),
    authenticity: {
      mechanism: "hmac-sha256",
      key_id: "test_key",
      mac: computeKnowledgeContextArtifactMacV1(body, "test_key", "test_secret"),
    },
  };
}

function resolverFor(artifact: KnowledgeContextArtifactV1): TrustedKnowledgeContextResolverV1 {
  return {
    async resolve() {
      return { ok: true, ref_lookup_hash: "lookup-hash", artifact_digest: artifact.digest.value, artifact };
    },
  };
}

describe("pi-evidence tools", () => {
  it("lists and loads safe cases without forbidden fields", async () => {
    const list = await tool("pi_evidence.list_cases").execute("call-1", { limit: 10 });
    expect(list.details.case_count).toBe(10);
    expect(JSON.stringify(list)).not.toMatch(/subject_id|hadm_id|sealed_oracles|provenance_hash|true split/i);

    const loaded = await tool("pi_evidence.load_case").execute("call-2", { case_id: "synthetic_case_0001", policy_mode: "model_facing" });
    expect(loaded.details.case_id).toBe("synthetic_case_0001");
    expect((loaded.details.timeline as unknown[]).length).toBe(1);
    expect(JSON.stringify(loaded.details)).toContain("case:synthetic_case_0001/e001");
    expect(JSON.stringify(loaded.details)).not.toMatch(/timestamp|absolute|oracle|label/i);
  });

  it("returns audit timeline policy boundaries without making them model-facing", async () => {
    const result = await tool("pi_evidence.get_case_timeline").execute("call-1", { case_id: "synthetic_case_0001", policy_mode: "audit", max_events: 10 });
    const events = result.details.events as Array<{ policy_status: string; domain: string }>;
    expect(events.map((event) => event.policy_status)).toEqual(expect.arrayContaining(["model_facing", "audit_only", "report_only"]));
    expect(events.find((event) => event.domain === "lab")?.policy_status).toBe("audit_only");
    expect(events.find((event) => event.domain === "diagnosis")?.policy_status).toBe("report_only");
  });

  it("searches case events and returns event_ref citations", async () => {
    const result = await tool("pi_evidence.search_case_events").execute("call-1", {
      case_id: "synthetic_case_0001",
      query: "anticoagulant medication ATC B01A",
      domains: ["medication"],
      semantic_filters: ["ATC_L3:B01A"],
      policy_mode: "model_facing",
      top_k: 5,
    });
    const items = result.details.items as Array<{ event_ref: string; citation: string; policy_status: string }>;
    expect(items[0]).toMatchObject({ event_ref: "e001", citation: "case:synthetic_case_0001/e001", policy_status: "model_facing" });
  });

  it("keeps model-facing exclusions metadata-only", async () => {
    const result = await tool("pi_evidence.search_case_events").execute("call-1", {
      case_id: "synthetic_case_0001",
      query: "before landmark",
      policy_mode: "model_facing",
      top_k: 5,
    });
    const excluded = result.details.excluded_items as Array<Record<string, unknown>>;
    expect(excluded.length).toBeGreaterThan(0);
    expect(excluded.some((item) => item.policy_status === "audit_only")).toBe(true);
    expect(excluded.some((item) => item.policy_status === "report_only")).toBe(true);
    expect(JSON.stringify(excluded)).not.toMatch(/Laboratory candidate|Diagnosis-coded row|relative_time|model_facing_semantics|payload_summary/i);
    expect(excluded.every((item) => typeof item.reason === "string" && typeof item.citation === "string")).toBe(true);
  });

  it("returns only medication ATC semantic features", async () => {
    const result = await tool("pi_evidence.get_semantic_features").execute("call-1", { case_id: "synthetic_case_0001" });
    expect(JSON.stringify(result.details.features)).toContain("ATC_L3:B01A");
    await expect(tool("pi_evidence.get_semantic_features").execute("call-2", { case_id: "synthetic_case_0001", domain: "lab" })).rejects.toThrow(/Only medication ATC/);
  });

  it("prepares, plans, applies, and searches knowledge evidence with citations", async () => {
    const tools = createEvidenceTools();
    const prepare = tools.find((item) => item.name === "pi_evidence.prepare_knowledge_ingest")!;
    const upsert = tools.find((item) => item.name === "pi_evidence.upsert_knowledge_collection")!;
    const search = tools.find((item) => item.name === "pi_evidence.search_knowledge_evidence")!;

    const prepared = await prepare.execute("call-1", {
      collection_id: "drug_reference",
      documents: [{ title: "Anticoagulants", source: "Fixture", version: "v1", doc_type: "drug_reference", text: "Anticoagulant ATC B01A reference evidence chunk." }],
      dry_run: true,
    });
    const manifestId = (prepared.details.manifest as { manifest_id: string }).manifest_id;
    const planned = await upsert.execute("call-2", { collection_id: "drug_reference", manifest_id: manifestId });
    expect(planned.details.mode).toBe("plan");
    await expect(upsert.execute("call-3", { collection_id: "drug_reference", manifest_id: manifestId, mode: "apply", backend_profile: "local_dev_index" })).rejects.toThrow(/idempotency_key/);
    const applied = await upsert.execute("call-4", { collection_id: "drug_reference", manifest_id: manifestId, mode: "apply", backend_profile: "local_dev_index", idempotency_key: "test-key" });
    expect(applied.details.status).toBe("applied");
    const found = await search.execute("call-5", { query: "ATC B01A", collection_ids: ["drug_reference"], top_k: 5 });
    const items = found.details.items as Array<{ doc_id: string; chunk_id: string; citation: string }>;
    expect(items[0].doc_id).toMatch(/^doc_/);
    expect(items[0].chunk_id).toContain("chunk_001");
    expect(items[0].citation).toMatch(/^doc:/);
  });

  it("builds namespace-preserving evidence bundles", async () => {
    const artifactStore = createInMemoryEvidenceBundleArtifactStoreV1();
    const tools = createTestEvidenceTools({
      evidenceBundleArtifactStore: artifactStore,
      knowledgeStore: new FixtureKnowledgeStore(),
      stagePolicy: { allowLegacyLocalKnowledge: true, allowMixedGovernedAndLegacy: true },
      runtimeProfile: { kind: "test", allowLegacyLocalKnowledge: true, allowMixedGovernedAndLegacy: true },
    });
    const prepare = tools.find((item) => item.name === "pi_evidence.prepare_knowledge_ingest")!;
    const upsert = tools.find((item) => item.name === "pi_evidence.upsert_knowledge_collection")!;
    const bundleTool = tools.find((item) => item.name === "pi_evidence.build_evidence_bundle")!;
    const prepared = await prepare.execute("call-1", { collection_id: "guidelines", documents: [{ title: "ATC guide", source: "Fixture", text: "ATC B01A anticoagulant knowledge evidence." }] });
    const manifestId = (prepared.details.manifest as { manifest_id: string }).manifest_id;
    await upsert.execute("call-2", { collection_id: "guidelines", manifest_id: manifestId, mode: "apply", backend_profile: "local_dev_index", idempotency_key: "bundle-key" });
    const result = await bundleTool.execute("call-3", { case_id: "synthetic_case_0001", query: "ATC B01A anticoagulant", case_domains: ["medication"], knowledge_collection_ids: ["guidelines"], policy_mode: "model_facing" });
    const items = result.details.items as Array<{ citation: string; event_ref?: string; chunk_id?: string }>;
    expect(items.some((item) => item.citation.startsWith("case:"))).toBe(true);
    expect(items.some((item) => item.citation.startsWith("doc:"))).toBe(true);
    expect(items.every((item) => !(item.event_ref && item.chunk_id))).toBe(true);
    expect(result.details.policy_summary).toMatchObject({ evidence_only: true, diagnosis_prediction_recommendation: false });
    expect(result.details.evidence_bundle_id).toMatch(/^evidence_bundle_v1_[0-9a-f]{32}$/);
    expect(result.details.evidence_bundle_ref).toMatch(/^evbundle_v1_[0-9a-f]{43}$/);
    expect(result.details.evidence_bundle_digest).toBe("[redacted]");

    const persisted = await artifactStore.resolve(result.details.evidence_bundle_ref);
    expect(persisted.evidence_bundle_digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(validateTrustedEvidenceBundleArtifactV1(persisted, { inputBoundary: "trusted_host_closure" }).ok).toBe(true);
    expect(validateTrustedEvidenceBundleArtifactV1(persisted, { inputBoundary: "caller_json" })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "untrusted_evidence_bundle_artifact_boundary" })]),
    });
  });

  it("treats knowledge_context_ref as a real fail-closed source", async () => {
    const bundleTool = tool("pi_evidence.build_evidence_bundle");
    const unavailable = await bundleTool.execute("call-ref", {
      query: "governed context",
      knowledge_context_ref: validKnowledgeContextRef,
    });
    expect(unavailable.details.status).toBe("unavailable");
    expect(unavailable.details.code).toBe("KNOWLEDGE_CONTEXT_UNAVAILABLE");
    expect(JSON.stringify(unavailable.content)).not.toContain(validKnowledgeContextRef);
    expect(JSON.stringify(unavailable.details)).not.toContain(validKnowledgeContextRef);

    const invalid = await bundleTool.execute("call-bad-ref", {
      case_id: "synthetic_case_0001",
      query: "case plus bad governed context",
      knowledge_context_ref: "kwctx_bad",
    });
    expect(invalid.details.status).toBe("blocked");
    expect(invalid.details.code).toBe("INVALID_KNOWLEDGE_CONTEXT_REF");
    expect(JSON.stringify(invalid)).not.toMatch(/case:synthetic_case_0001|Built evidence bundle|kwctx_bad/);
  });

  it("rejects legacy local knowledge in build bundle unless explicitly enabled", async () => {
    const result = await tool("pi_evidence.build_evidence_bundle").execute("call-legacy", {
      query: "legacy knowledge",
      knowledge_collection_ids: ["guidelines"],
    });
    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("LEGACY_KNOWLEDGE_DISABLED");
  });

  it("rejects governed plus legacy mixed mode by default", async () => {
    const result = await tool("pi_evidence.build_evidence_bundle").execute("call-mixed", {
      query: "mixed governed and legacy",
      knowledge_context_ref: validKnowledgeContextRef,
      knowledge_collection_ids: ["guidelines"],
    });
    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("MIXED_GOVERNED_AND_LEGACY_DISABLED");
    expect(JSON.stringify(result)).not.toContain(validKnowledgeContextRef);
  });

  it("resolves a trusted governed context ref and merges converted knowledge with case evidence", async () => {
    let runtimeSeen: KnowledgeContextRuntimeContextV1 | undefined;
    const resolver: TrustedKnowledgeContextResolverV1 = {
      async resolve(ref, runtimeContext) {
        expect(ref).toBe(validKnowledgeContextRef);
        runtimeSeen = runtimeContext;
        const artifact = governedArtifact([governedItem()]);
        return { ok: true, ref_lookup_hash: "lookup-hash", artifact_digest: artifact.digest.value, artifact };
      },
    };
    const bundleTool = createTestEvidenceTools({
      knowledgeContextResolver: resolver,
      knowledgeContextRuntimeContext: governedRuntimeContext,
    }).find((item) => item.name === "pi_evidence.build_evidence_bundle")!;

    const result = await bundleTool.execute("call-governed", {
      case_id: "synthetic_case_0001",
      query: "ATC B01A",
      case_domains: ["medication"],
      knowledge_context_ref: validKnowledgeContextRef,
      policy_mode: "model_facing",
    });
    const serialized = JSON.stringify(result);
    const items = result.details.items as Array<{ source_type: string; citation: string; metadata?: Record<string, unknown> }>;

    expect(result.details.status).toBe("passed");
    expect(runtimeSeen).toEqual(governedRuntimeContext);
    expect(items.some((item) => item.citation.startsWith("case:"))).toBe(true);
    expect(items.some((item) => item.source_type === "knowledge_context" && item.citation === "structured:clinical_rule/source_rule_1/rule_1")).toBe(true);
    const governed = items.find((item) => item.source_type === "knowledge_context")!;
    expect(governed.metadata?.allowed_uses).toContain("recommendation_support");
    expect(governed.metadata).toMatchObject({
      freshness: { status: "fresh", freshness_sla: "P30D", as_of: "2026-06-22T00:00:00Z", storage_mode: "stored_snapshot" },
      visibility: "model_safe",
      record_kind: "claim",
      claim_type: "classification_rule",
      privacy_class: "public",
      policy_version: "knowledge_governance.v1",
      validity: "active",
      representation: "structured",
      governance_policy_status: "allowed",
    });
    expect(governed.metadata?.governance_policy_codes).toContain("governance_checked");
    expect(governed.metadata).not.toHaveProperty("item_digest");
    expect(result.details.policy_summary).toMatchObject({ knowledge_context_item_count: 1, knowledge_context_excluded_count: 0 });
    expect(serialized).not.toContain(validKnowledgeContextRef);
    expect(serialized).not.toContain("knowledge_context_ref");
    expect(serialized).not.toContain("item_digest");
  });

  it("excludes governed items whose freshness SLA is stale at trusted runtime now", async () => {
    const staleItem = governedItem({
      freshness: { freshness_sla: "P30D", as_of: "2026-04-01T00:00:00Z", storage_mode: "stored_snapshot" },
      content: "stale governed structured evidence must not become model-facing.",
    });
    const bundleTool = createTestEvidenceTools({
      knowledgeContextResolver: resolverFor(governedArtifact([staleItem])),
      knowledgeContextRuntimeContext: governedRuntimeContext,
    }).find((item) => item.name === "pi_evidence.build_evidence_bundle")!;

    const result = await bundleTool.execute("call-stale-governed", {
      query: "stale governed knowledge",
      knowledge_context_ref: validKnowledgeContextRef,
    });

    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("KNOWLEDGE_CONTEXT_EMPTY");
    expect(result.details.warnings).toContain("KNOWLEDGE_CONTEXT_ALL_ITEMS_EXCLUDED");
    expect(JSON.stringify(result)).not.toContain("stale governed structured evidence");
  });

  it("excludes governed items whose freshness as_of is future-dated at trusted runtime now", async () => {
    const futureItem = governedItem({
      freshness: { freshness_sla: "P30D", as_of: "2999-01-01T00:00:00Z", storage_mode: "stored_snapshot" },
      content: "future-dated governed structured evidence must not become model-facing.",
    });
    const bundleTool = createTestEvidenceTools({
      knowledgeContextResolver: resolverFor(governedArtifact([futureItem])),
      knowledgeContextRuntimeContext: governedRuntimeContext,
    }).find((item) => item.name === "pi_evidence.build_evidence_bundle")!;

    const result = await bundleTool.execute("call-future-governed", {
      query: "future governed knowledge",
      knowledge_context_ref: validKnowledgeContextRef,
    });

    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("KNOWLEDGE_CONTEXT_EMPTY");
    expect(result.details.warnings).toContain("KNOWLEDGE_CONTEXT_ALL_ITEMS_EXCLUDED");
    expect(JSON.stringify(result)).not.toContain("future-dated governed structured evidence");
  });

  it("requires trusted runtime now before emitting governed freshness as model-facing", async () => {
    const bundleTool = createTestEvidenceTools({
      knowledgeContextResolver: resolverFor(governedArtifact([governedItem()])),
    }).find((item) => item.name === "pi_evidence.build_evidence_bundle")!;

    const result = await bundleTool.execute("call-missing-runtime-now", {
      query: "governed without runtime now",
      knowledge_context_ref: validKnowledgeContextRef,
    });

    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("KNOWLEDGE_CONTEXT_EMPTY");
    expect(result.details.warnings).toContain("KNOWLEDGE_CONTEXT_ALL_ITEMS_EXCLUDED");
    expect(JSON.stringify(result)).not.toContain("governed structured evidence for ATC B01A");
  });

  it("renders governed citations from structured identities instead of caller-forged strings", async () => {
    const artifact = governedArtifact([
      governedItem({
        entry_id: "fixture_item",
        source_id: "source_fixture",
        citation: { kind: "governed_fixture", fixture_id: "fixture_safe", entry_id: "fixture_item", fixture_version: "v1" },
      }),
      governedItem({
        entry_id: "doc_item",
        source_id: "source_doc",
        representation: "document_rag",
        evidence_role: "reference_only",
        citation: { kind: "document_chunk", namespace: "document_rag", doc_id: "doc_safe", chunk_id: "chunk_safe", source_id: "source_doc" },
        governance: {
          ...governedItem().governance,
          allowed_uses: ["context_reference", "audit"],
          policy_status: "downgraded",
          policy_codes: ["governance_checked", "document_reference_only"],
        },
      }),
    ]);
    const bundleTool = createTestEvidenceTools({
      knowledgeContextResolver: resolverFor(artifact),
      knowledgeContextRuntimeContext: governedRuntimeContext,
    }).find((item) => item.name === "pi_evidence.build_evidence_bundle")!;

    const result = await bundleTool.execute("call-citations", {
      query: "governed citations",
      knowledge_context_ref: validKnowledgeContextRef,
    });
    const citations = (result.details.items as Array<{ citation: string; metadata?: Record<string, unknown> }>).map((item) => item.citation);
    expect(citations).toEqual(["doc:doc_safe/chunk_safe", "fixture:fixture_safe/fixture_item"]);
    const firstMetadata = (result.details.items as Array<{ metadata?: Record<string, unknown> }>)[0].metadata;
    expect(firstMetadata?.allowed_uses).not.toContain("recommendation_support");
    expect(firstMetadata).toMatchObject({ record_kind: "document", claim_type: "reference_knowledge" });
  });

  it("blocks ref-only requests when a valid artifact has no usable model-facing knowledge", async () => {
    const auditOnly = governedItem({
      content: "audit-only governed content must not leak",
      governance: {
        blocked: false,
        visibility: "audit_only",
        verification_status: "unverified",
        retraction_status: "unknown",
        allowed_uses: ["context_reference", "audit"],
        policy_status: "downgraded",
        policy_codes: ["governance_checked", "retraction_unknown_unverified"],
      },
    });
    const bundleTool = createTestEvidenceTools({
      knowledgeContextResolver: resolverFor(governedArtifact([auditOnly])),
      knowledgeContextRuntimeContext: governedRuntimeContext,
    }).find((item) => item.name === "pi_evidence.build_evidence_bundle")!;

    const result = await bundleTool.execute("call-empty", {
      query: "ref only",
      knowledge_context_ref: validKnowledgeContextRef,
    });
    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("KNOWLEDGE_CONTEXT_EMPTY");
    expect(result.details.warnings).toContain("KNOWLEDGE_CONTEXT_ALL_ITEMS_EXCLUDED");
    expect(JSON.stringify(result)).not.toContain("audit-only governed content");
    expect(JSON.stringify(result)).not.toContain(validKnowledgeContextRef);
  });

  it("keeps valid all-excluded governed context as a warning when case evidence remains", async () => {
    const auditOnly = governedItem({
      governance: {
        ...governedItem().governance,
        visibility: "audit_only",
        allowed_uses: ["context_reference", "audit"],
        policy_status: "downgraded",
        policy_codes: ["governance_checked", "visibility_audit_only"],
      },
    });
    const bundleTool = createTestEvidenceTools({
      knowledgeContextResolver: resolverFor(governedArtifact([auditOnly])),
      knowledgeContextRuntimeContext: governedRuntimeContext,
    }).find((item) => item.name === "pi_evidence.build_evidence_bundle")!;

    const result = await bundleTool.execute("call-case-plus-excluded", {
      case_id: "synthetic_case_0001",
      query: "ATC B01A",
      case_domains: ["medication"],
      knowledge_context_ref: validKnowledgeContextRef,
    });
    expect(result.details.status).toBe("passed");
    expect(result.details.warnings).toContain("KNOWLEDGE_CONTEXT_ALL_ITEMS_EXCLUDED");
    expect(result.details.policy_summary).toMatchObject({ knowledge_context_item_count: 0, knowledge_context_excluded_count: 1 });
    expect((result.details.items as Array<{ citation: string }>).every((item) => item.citation.startsWith("case:"))).toBe(true);
  });

  it("enforces strict governed-context policy before returning case-only bundles", async () => {
    const bundleTool = createTestEvidenceTools({
      stagePolicy: { requireKnowledgeContext: true },
    }).find((item) => item.name === "pi_evidence.build_evidence_bundle")!;
    const result = await bundleTool.execute("call-strict-missing-ref", {
      case_id: "synthetic_case_0001",
      query: "ATC B01A",
      case_domains: ["medication"],
    });
    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("KNOWLEDGE_CONTEXT_REQUIRED");
  });

  it("enforces usable governed-context policy when all governed items are excluded", async () => {
    const auditOnly = governedItem({
      governance: {
        ...governedItem().governance,
        visibility: "audit_only",
        allowed_uses: ["context_reference", "audit"],
        policy_status: "downgraded",
        policy_codes: ["governance_checked", "visibility_audit_only"],
      },
    });
    const bundleTool = createTestEvidenceTools({
      knowledgeContextResolver: resolverFor(governedArtifact([auditOnly])),
      knowledgeContextRuntimeContext: governedRuntimeContext,
      stagePolicy: { requireUsableKnowledge: true },
    }).find((item) => item.name === "pi_evidence.build_evidence_bundle")!;
    const result = await bundleTool.execute("call-strict-all-excluded", {
      case_id: "synthetic_case_0001",
      query: "ATC B01A",
      case_domains: ["medication"],
      knowledge_context_ref: validKnowledgeContextRef,
    });
    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("KNOWLEDGE_CONTEXT_ALL_ITEMS_EXCLUDED");
    expect(JSON.stringify(result)).not.toContain("governed structured evidence");
  });

  it("excludes superseded governed items even when producer governance is model_safe", async () => {
    const superseded = governedItem({ validity: "superseded" });
    const bundleTool = createTestEvidenceTools({
      knowledgeContextResolver: resolverFor(governedArtifact([superseded])),
      knowledgeContextRuntimeContext: governedRuntimeContext,
    }).find((item) => item.name === "pi_evidence.build_evidence_bundle")!;
    const result = await bundleTool.execute("call-superseded-governed", {
      case_id: "synthetic_case_0001",
      query: "ATC B01A",
      case_domains: ["medication"],
      knowledge_context_ref: validKnowledgeContextRef,
    });
    expect(result.details.status).toBe("passed");
    expect(result.details.warnings).toContain("KNOWLEDGE_CONTEXT_ALL_ITEMS_EXCLUDED");
    expect(result.details.policy_summary).toMatchObject({ knowledge_context_item_count: 0, knowledge_context_excluded_count: 1 });
    expect((result.details.items as Array<{ source_type: string }>).every((item) => item.source_type !== "knowledge_context")).toBe(true);
  });

  it("rejects governed artifacts with duplicate citation identity but different item digests", async () => {
    const left = governedItem();
    const right = governedItem({ content: "conflicting governed content should not leak" });
    const bundleTool = createTestEvidenceTools({
      knowledgeContextResolver: resolverFor(governedArtifact([left, right])),
      knowledgeContextRuntimeContext: governedRuntimeContext,
    }).find((item) => item.name === "pi_evidence.build_evidence_bundle")!;

    const result = await bundleTool.execute("call-conflict", {
      case_id: "synthetic_case_0001",
      query: "ATC B01A",
      case_domains: ["medication"],
      knowledge_context_ref: validKnowledgeContextRef,
    });
    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("KNOWLEDGE_CONTEXT_REJECTED");
    expect(JSON.stringify(result)).not.toContain("case:synthetic_case_0001");
    expect(JSON.stringify(result)).not.toContain("conflicting governed content");
  });

  it("maps resolver rejection and incompatible artifacts to stable fail-closed codes", async () => {
    const rejectingTool = createTestEvidenceTools({
      knowledgeContextResolver: {
        async resolve() {
          return { ok: false, code: "ARTIFACT_SCOPE_MISMATCH", audit_message: "scope mismatch internals" };
        },
      },
      knowledgeContextRuntimeContext: governedRuntimeContext,
    }).find((item) => item.name === "pi_evidence.build_evidence_bundle")!;
    const rejected = await rejectingTool.execute("call-rejected", {
      query: "reject",
      knowledge_context_ref: validKnowledgeContextRef,
    });
    expect(rejected.details.status).toBe("blocked");
    expect(rejected.details.code).toBe("KNOWLEDGE_CONTEXT_REJECTED");
    expect(JSON.stringify(rejected)).not.toContain("scope mismatch internals");

    const incompatibleArtifact = { ...governedArtifact([governedItem()]), schema_version: "knowledge_context_artifact.v0" } as unknown as KnowledgeContextArtifactV1;
    const incompatibleTool = createTestEvidenceTools({
      knowledgeContextResolver: resolverFor(incompatibleArtifact),
      knowledgeContextRuntimeContext: governedRuntimeContext,
    }).find((item) => item.name === "pi_evidence.build_evidence_bundle")!;
    const incompatible = await incompatibleTool.execute("call-incompatible", {
      query: "incompatible",
      knowledge_context_ref: validKnowledgeContextRef,
    });
    expect(incompatible.details.status).toBe("blocked");
    expect(incompatible.details.code).toBe("KNOWLEDGE_CONTEXT_INCOMPATIBLE");
    expect(JSON.stringify(incompatible)).not.toContain(validKnowledgeContextRef);
  });

  it("keeps bundle excluded_items payload-free in model-facing mode", async () => {
    const result = await tool("pi_evidence.build_evidence_bundle").execute("call-1", {
      case_id: "synthetic_case_0001",
      query: "before landmark",
      policy_mode: "model_facing",
    });
    const excluded = result.details.excluded_items as Array<Record<string, unknown>>;
    expect(excluded.length).toBeGreaterThan(0);
    expect(JSON.stringify(excluded)).not.toMatch(/Laboratory candidate|Diagnosis-coded row|relative_time|model_facing_semantics|payload_summary/i);
  });

  it("rejects idempotency key reuse for different upsert operations", async () => {
    const tools = createEvidenceTools();
    const prepare = tools.find((item) => item.name === "pi_evidence.prepare_knowledge_ingest")!;
    const upsert = tools.find((item) => item.name === "pi_evidence.upsert_knowledge_collection")!;
    const first = await prepare.execute("call-1", { collection_id: "guidelines_a", documents: [{ title: "A", source: "Fixture", text: "first evidence chunk" }] });
    const second = await prepare.execute("call-2", { collection_id: "guidelines_b", documents: [{ title: "B", source: "Fixture", text: "second evidence chunk" }] });
    const firstManifest = (first.details.manifest as { manifest_id: string }).manifest_id;
    const secondManifest = (second.details.manifest as { manifest_id: string }).manifest_id;
    await upsert.execute("call-3", { collection_id: "guidelines_a", manifest_id: firstManifest, mode: "apply", backend_profile: "local_dev_index", idempotency_key: "same-key" });
    await expect(upsert.execute("call-4", { collection_id: "guidelines_b", manifest_id: secondManifest, mode: "apply", backend_profile: "local_dev_index", idempotency_key: "same-key" })).rejects.toThrow(/different operation/);
  });

  it("audits policy and reports excluded evidence", async () => {
    const result = await tool("pi_evidence.audit_evidence_policy").execute("call-1", { case_id: "synthetic_case_0001", policy_mode: "model_facing" });
    expect(result.details.policy_summary).toMatchObject({ audit_only_domains: ["lab", "transfer", "careunit"] });
    expect((result.details.excluded as unknown[]).length).toBeGreaterThan(0);
  });
});

describe("G018 evidence producer and trusted artifact store", () => {
  const bundleArgs = {
    case_id: "synthetic_case_0001",
    query: "ATC B01A",
    policy_mode: "model_facing",
  } as const;
  type TrustedArtifact = EvidenceBundleArtifactV1<EvidenceBundleContainerV2>;

  function bundleToolWithStore(
    evidenceBundleArtifactStore?: TrustedEvidenceBundleArtifactStoreV1,
    extra: Record<string, unknown> = {},
  ) {
    const options = {
      ...(evidenceBundleArtifactStore ? { evidenceBundleArtifactStore } : {}),
      ...extra,
    } as Parameters<typeof createEvidenceTools>[0];
    return createEvidenceTools(options).find((item) => item.name === "pi_evidence.build_evidence_bundle")!;
  }

  async function produceArtifact(args: Record<string, unknown> = {}) {
    const store = createInMemoryEvidenceBundleArtifactStoreV1();
    const result = await bundleToolWithStore(store).execute("g018-produce", { ...bundleArgs, ...args });
    expect(result.details.status).toBe("passed");
    const refs = store.listRefsForTest();
    expect(refs).toHaveLength(1);
    const artifact = await store.resolve(refs[0]!);
    expect(artifact).toBeDefined();
    return { artifact: artifact! };
  }

  function expectNoConsumableIdentity(result: { details: Record<string, unknown> }, secret?: string) {
    expect(result.details).not.toHaveProperty("evidence_bundle_ref");
    expect(result.details).not.toHaveProperty("evidence_bundle_id");
    expect(result.details).not.toHaveProperty("evidence_bundle_digest");
    expect(result.details).not.toHaveProperty("evidence_bundle_artifact");
    if (secret) expect(JSON.stringify(result)).not.toContain(secret);
  }

  async function expectProtocolInvalidPutResult(label: string, putResult: unknown, forbiddenPayloads: string[] = []) {
    let resolveCalls = 0;
    const store: TrustedEvidenceBundleArtifactStoreV1 = {
      async putIfAbsent() {
        return putResult as Awaited<ReturnType<TrustedEvidenceBundleArtifactStoreV1["putIfAbsent"]>>;
      },
      async resolve() {
        resolveCalls++;
        throw new Error("protocol-invalid put result must stop before resolve");
      },
    };
    const result = await bundleToolWithStore(store).execute(`g018-${label}`, bundleArgs);
    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("EVIDENCE_BUNDLE_STORE_PROTOCOL_INVALID");
    expect(resolveCalls).toBe(0);
    expectNoConsumableIdentity(result);
    for (const payload of forbiddenPayloads) expect(JSON.stringify(result)).not.toContain(payload);
    return result;
  }

  async function expectValidReadbackMismatch(
    mismatch: "ref" | "id" | "digest" | "full body",
    alternateQuery: string,
  ) {
    const { artifact: alternateArtifact } = await produceArtifact({ query: alternateQuery });
    expect(validateTrustedEvidenceBundleArtifactV1(alternateArtifact, { inputBoundary: "trusted_host_closure" })).toMatchObject({ ok: true });
    expect(validateEvidenceBundleContainerV2(alternateArtifact.bundle)).toMatchObject({ ok: true });

    let expected: TrustedArtifact | undefined;
    let resolveCalls = 0;
    const store: TrustedEvidenceBundleArtifactStoreV1 = {
      async putIfAbsent(artifact) {
        expected = structuredClone(artifact);
        return { status: "created" };
      },
      async resolve() {
        resolveCalls++;
        if (!expected) throw new Error("expected artifact was not captured");
        if (mismatch === "ref") expect(alternateArtifact.evidence_bundle_ref).not.toBe(expected.evidence_bundle_ref);
        if (mismatch === "id") expect(alternateArtifact.evidence_bundle_id).not.toBe(expected.evidence_bundle_id);
        if (mismatch === "digest") expect(alternateArtifact.evidence_bundle_digest).not.toBe(expected.evidence_bundle_digest);
        if (mismatch === "full body") expect(canonicalizeJsonV1(alternateArtifact.bundle)).not.toBe(canonicalizeJsonV1(expected.bundle));
        return alternateArtifact;
      },
    };
    const result = await bundleToolWithStore(store).execute(`g018-valid-wrong-${mismatch}`, bundleArgs);
    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("EVIDENCE_BUNDLE_STORE_READBACK_MISMATCH");
    expect(resolveCalls).toBe(1);
    expectNoConsumableIdentity(result, alternateQuery);
  }

  function expectExactCaseAuthority(artifact: TrustedArtifact) {
    for (const [disposition, rows] of [
      ["included", artifact.bundle.canonical.case_events.included],
      ["excluded", artifact.bundle.canonical.case_events.excluded],
    ] as const) {
      const legacyRows = disposition === "included" ? artifact.bundle.items : artifact.bundle.excluded_items;
      for (const row of rows) {
        const legacy = legacyRows[row.legacy_index]!;
        const rawCitation = `case:${row.case_id}/${row.event_ref}`;
        expect(row.source_authority).toBe("ehr_authoritative");
        expect(legacy.citation).toBe(rawCitation);
        expect(row.canonical_citation).toBe(`case_event/ehr_authoritative/${rawCitation}`);
        expect(row.canonical_citation).not.toBe(rawCitation);
      }
    }
  }

  it("G018-SOURCE-001 binds the default fixture store to the exact authority after validation", async () => {
    const { artifact } = await produceArtifact();
    expectExactCaseAuthority(artifact);
  });

  it("G018-SOURCE-002 accepts only the typed custom-store authority binding and threads it to canonical rows", async () => {
    const fixture = new FixtureCasePackStore();
    let timelineCalls = 0;
    const customStore: CasePackStore = {
      listCases: (args) => fixture.listCases(args),
      loadCase: (caseId) => fixture.loadCase(caseId),
      getTimeline: (caseId, filters) => {
        timelineCalls++;
        return fixture.getTimeline(caseId, filters);
      },
      getSemanticFeatures: (caseId) => fixture.getSemanticFeatures(caseId),
    };
    const artifactStore = createInMemoryEvidenceBundleArtifactStoreV1();
    const build = createEvidenceTools({
      caseStore: customStore,
      source_authority: "ehr_authoritative",
      evidenceBundleArtifactStore: artifactStore,
    }).find((item) => item.name === "pi_evidence.build_evidence_bundle")!;
    const result = await build.execute("g018-custom-authority", bundleArgs);
    expect(result.details.status).toBe("passed");
    expect(timelineCalls).toBe(1);
    const artifact = await artifactStore.resolve(artifactStore.listRefsForTest()[0]!);
    expect(artifact).toBeDefined();
    expectExactCaseAuthority(artifact!);
  });

  it("G018-SOURCE-003A rejects caller authority without a custom case store before all I/O", () => {
    for (const source_authority of ["ehr_authoritative", "EHR_AUTHORITATIVE", 7, null]) {
      const boundary = authorityBoundaryCounters();
      const hostileOptions: unknown = {
        source_authority,
        knowledgeStore: boundary.knowledgeStore,
        knowledgeContextResolver: boundary.knowledgeContextResolver,
        evidenceBundleArtifactStore: boundary.evidenceBundleArtifactStore,
      };
      expect(() => createEvidenceTools(hostileOptions as Parameters<typeof createEvidenceTools>[0]))
        .toThrowError("case_event_source_authority_unsupported");
      expect(boundary.counters).toEqual({
        caseStore: 0,
        artifactPut: 0,
        artifactResolve: 0,
        knowledgeStore: 0,
        knowledgeResolver: 0,
      });
    }
  });

  it("G018-SOURCE-003B rejects a custom case store with missing or undefined authority before all I/O", () => {
    for (const includeUndefined of [false, true]) {
      const boundary = authorityBoundaryCounters();
      const hostileOptions: unknown = {
        caseStore: boundary.caseStore,
        ...(includeUndefined ? { source_authority: undefined } : {}),
        knowledgeStore: boundary.knowledgeStore,
        knowledgeContextResolver: boundary.knowledgeContextResolver,
        evidenceBundleArtifactStore: boundary.evidenceBundleArtifactStore,
      };
      expect(() => createEvidenceTools(hostileOptions as Parameters<typeof createEvidenceTools>[0]))
        .toThrowError("case_event_source_authority_required");
      expect(boundary.counters).toEqual({
        caseStore: 0,
        artifactPut: 0,
        artifactResolve: 0,
        knowledgeStore: 0,
        knowledgeResolver: 0,
      });
    }
  });

  it("G018-SOURCE-003C rejects a custom case store with nonliteral authority before all I/O", () => {
    for (const source_authority of ["EHR_AUTHORITATIVE", "ehr-authoritative", "", 7, true, null, {}, []]) {
      const boundary = authorityBoundaryCounters();
      const hostileOptions: unknown = {
        caseStore: boundary.caseStore,
        source_authority,
        knowledgeStore: boundary.knowledgeStore,
        knowledgeContextResolver: boundary.knowledgeContextResolver,
        evidenceBundleArtifactStore: boundary.evidenceBundleArtifactStore,
      };
      expect(() => createEvidenceTools(hostileOptions as Parameters<typeof createEvidenceTools>[0]))
        .toThrowError("case_event_source_authority_unsupported");
      expect(boundary.counters).toEqual({
        caseStore: 0,
        artifactPut: 0,
        artifactResolve: 0,
        knowledgeStore: 0,
        knowledgeResolver: 0,
      });
    }
  });

  it("G018-STORE-001 accepts created only after exact persisted readback", async () => {
    const backing = createInMemoryEvidenceBundleArtifactStoreV1();
    const statuses: string[] = [];
    let captured: TrustedArtifact | undefined;
    const store: TrustedEvidenceBundleArtifactStoreV1 = {
      async putIfAbsent(artifact) {
        captured = structuredClone(artifact);
        const result = await backing.putIfAbsent(artifact);
        statuses.push(result.status);
        return result;
      },
      resolve: (ref) => backing.resolve(ref),
    };
    const result = await bundleToolWithStore(store).execute("g018-created", bundleArgs);
    expect(result.details.status).toBe("passed");
    expect(statuses).toEqual(["created"]);
    const readback = await backing.resolve(backing.listRefsForTest()[0]!);
    expect(canonicalizeJsonV1(readback)).toBe(canonicalizeJsonV1(captured));
    expect(result.details.evidence_bundle_ref).toBe(readback?.evidence_bundle_ref);
    expect(result.details.evidence_bundle_id).toBe(readback?.evidence_bundle_id);
  });

  it("G018-STORE-002 accepts replayed only when the first exact body is read back", async () => {
    const backing = createInMemoryEvidenceBundleArtifactStoreV1();
    const statuses: string[] = [];
    const store: TrustedEvidenceBundleArtifactStoreV1 = {
      async putIfAbsent(artifact) {
        const result = await backing.putIfAbsent(artifact);
        statuses.push(result.status);
        return result;
      },
      resolve: (ref) => backing.resolve(ref),
    };
    const build = bundleToolWithStore(store);
    const first = await build.execute("g018-created", bundleArgs);
    const firstBody = await backing.resolve(backing.listRefsForTest()[0]!);
    const second = await build.execute("g018-replayed", bundleArgs);
    const secondBody = await backing.resolve(backing.listRefsForTest()[0]!);
    expect(statuses).toEqual(["created", "replayed"]);
    expect(backing.listRefsForTest()).toHaveLength(1);
    expect(second.details.evidence_bundle_ref).toBe(first.details.evidence_bundle_ref);
    expect(canonicalizeJsonV1(secondBody)).toBe(canonicalizeJsonV1(firstBody));
  });

  it("G018-STORE-003 preserves direct in-memory created/replayed/conflict and rejects producer conflict", async () => {
    const { artifact } = await produceArtifact();
    const direct = createInMemoryEvidenceBundleArtifactStoreV1();
    expect(await direct.putIfAbsent(artifact)).toEqual({ status: "created" });
    expect(await direct.putIfAbsent(structuredClone(artifact))).toEqual({ status: "replayed" });
    const forgedArtifact: unknown = {
      ...artifact,
      bundle: { ...artifact.bundle, warnings: [...artifact.bundle.warnings, "same-ref different body"] },
    };
    expect(await direct.putIfAbsent(forgedArtifact as TrustedArtifact)).toEqual({ status: "conflict" });
    expect(canonicalizeJsonV1(await direct.resolve(artifact.evidence_bundle_ref))).toBe(canonicalizeJsonV1(artifact));

    let resolveCalls = 0;
    const conflictStore: TrustedEvidenceBundleArtifactStoreV1 = {
      async putIfAbsent() { return { status: "conflict" }; },
      async resolve() { resolveCalls++; return artifact; },
    };
    const result = await bundleToolWithStore(conflictStore).execute("g018-conflict", bundleArgs);
    expect(result.details).toMatchObject({ status: "blocked", code: "EVIDENCE_BUNDLE_STORE_CONFLICT" });
    expect(resolveCalls).toBe(0);
    expectNoConsumableIdentity(result);
  });

  it("G018-STORE-006 blocks an unknown string status before resolve without leaking its status payload", async () => {
    const statusPayload = "g018-unknown-string-status-sentinel";
    await expectProtocolInvalidPutResult("unknown-string-status", { status: statusPayload }, [statusPayload]);
  });

  it("G018-STORE-007 blocks an array status before resolve without leaking its status payload", async () => {
    const statusPayload = "g018-array-status-sentinel";
    await expectProtocolInvalidPutResult("array-status", [statusPayload], [statusPayload]);
  });

  it("G018-STORE-008 blocks a null status before resolve without leaking the null status shape", async () => {
    const result = await expectProtocolInvalidPutResult("null-status", null);
    expect(JSON.stringify(result)).not.toContain('"status":null');
  });

  it("G018-STORE-009 blocks an extra-field status object before resolve without leaking its payload", async () => {
    const statusPayload = "g018-extra-field-status-sentinel";
    await expectProtocolInvalidPutResult("extra-field-status-object", { status: "created", diagnostic: statusPayload }, [statusPayload]);
  });

  it("G018-STORE-010 blocks an empty status object before resolve without exposing identity", async () => {
    await expectProtocolInvalidPutResult("empty-status-object", {});
  });

  it("G018-STORE-011 blocks a non-object primitive status before resolve without leaking its payload", async () => {
    const statusPayload = "g018-primitive-status-sentinel";
    await expectProtocolInvalidPutResult("primitive-status", statusPayload, [statusPayload]);
  });

  it("G018-STORE-012 blocks an independently valid wrong-ref readback as mismatch", async () => {
    await expectValidReadbackMismatch("ref", "G018 valid alternate wrong ref sentinel");
  });

  it("G018-STORE-013 blocks an independently valid wrong-id readback as mismatch", async () => {
    await expectValidReadbackMismatch("id", "G018 valid alternate wrong id sentinel");
  });

  it("G018-STORE-014 blocks an independently valid wrong-digest readback as mismatch", async () => {
    await expectValidReadbackMismatch("digest", "G018 valid alternate wrong digest sentinel");
  });

  it("G018-STORE-015 blocks an independently valid wrong-full-body readback as mismatch", async () => {
    await expectValidReadbackMismatch("full body", "G018 valid alternate wrong full body sentinel");
  });

  it("G018-STORE-004 preserves the exact unavailable/protocol/readback error matrix without leaking identity or secrets", async () => {
    const missingStore = await bundleToolWithStore().execute("g018-store-unavailable", bundleArgs);
    expect(missingStore.details).toMatchObject({ status: "unavailable", code: "EVIDENCE_BUNDLE_STORE_UNAVAILABLE" });
    expectNoConsumableIdentity(missingStore);

    const { artifact: alternateArtifact } = await produceArtifact({ query: "ATC B01A alternate valid artifact" });
    type HostileCase = {
      label: string;
      status: "blocked" | "unavailable";
      code: string;
      expectedResolveCalls: number;
      put?: (expected: TrustedArtifact) => unknown;
      resolve?: (expected: TrustedArtifact) => TrustedArtifact | undefined;
    };
    const secret = "lane-b-secret-store-text";
    const cases: HostileCase[] = [
      {
        label: "put throw",
        status: "unavailable",
        code: "EVIDENCE_BUNDLE_STORE_WRITE_FAILED",
        expectedResolveCalls: 0,
        put: () => { throw new Error(secret); },
      },
      {
        label: "resolve throw",
        status: "unavailable",
        code: "EVIDENCE_BUNDLE_STORE_READ_FAILED",
        expectedResolveCalls: 1,
        resolve: () => { throw new Error(secret); },
      },
      {
        label: "missing readback",
        status: "unavailable",
        code: "EVIDENCE_BUNDLE_STORE_READBACK_MISSING",
        expectedResolveCalls: 1,
        resolve: () => undefined,
      },
      {
        label: "stale wrong ref",
        status: "blocked",
        code: "EVIDENCE_BUNDLE_STORE_READBACK_INVALID",
        expectedResolveCalls: 1,
        resolve: (expected) => ({ ...expected, evidence_bundle_ref: alternateArtifact.evidence_bundle_ref }),
      },
      {
        label: "stale wrong id",
        status: "blocked",
        code: "EVIDENCE_BUNDLE_STORE_READBACK_INVALID",
        expectedResolveCalls: 1,
        resolve: (expected) => ({ ...expected, evidence_bundle_id: alternateArtifact.evidence_bundle_id }),
      },
      {
        label: "stale wrong digest",
        status: "blocked",
        code: "EVIDENCE_BUNDLE_STORE_READBACK_INVALID",
        expectedResolveCalls: 1,
        resolve: (expected) => ({ ...expected, evidence_bundle_digest: alternateArtifact.evidence_bundle_digest }),
      },
      {
        label: "stale full body",
        status: "blocked",
        code: "EVIDENCE_BUNDLE_STORE_READBACK_INVALID",
        expectedResolveCalls: 1,
        resolve: (expected) => ({ ...expected, bundle: alternateArtifact.bundle }),
      },
      {
        label: "invalid container",
        status: "blocked",
        code: "EVIDENCE_BUNDLE_STORE_READBACK_INVALID",
        expectedResolveCalls: 1,
        resolve: (expected) => ({
          ...expected,
          bundle: { ...expected.bundle, schema_version: "evidence_bundle_container.v1" } as unknown as EvidenceBundleContainerV2,
        }),
      },
      {
        label: "invalid digest domain",
        status: "blocked",
        code: "EVIDENCE_BUNDLE_STORE_READBACK_INVALID",
        expectedResolveCalls: 1,
        resolve: (expected) => ({
          ...expected,
          digest_domain: { ...expected.digest_domain, domain: "hostile.digest.domain" },
        }),
      },
    ];

    for (const hostile of cases) {
      let expected: TrustedArtifact | undefined;
      let resolveCalls = 0;
      const store: TrustedEvidenceBundleArtifactStoreV1 = {
        async putIfAbsent(artifact) {
          expected = structuredClone(artifact);
          if (!hostile.put) return { status: "created" };
          return hostile.put(artifact) as unknown as Awaited<ReturnType<TrustedEvidenceBundleArtifactStoreV1["putIfAbsent"]>>;
        },
        async resolve() {
          resolveCalls++;
          if (!expected) throw new Error("expected artifact was not captured");
          return hostile.resolve ? hostile.resolve(expected) : expected;
        },
      };
      const result = await bundleToolWithStore(store).execute(`g018-${hostile.label}`, bundleArgs);
      expect(result.details, hostile.label).toMatchObject({ status: hostile.status, code: hostile.code });
      expect(resolveCalls, hostile.label).toBe(hostile.expectedResolveCalls);
      expectNoConsumableIdentity(result, secret);
    }
  });

  it("G018-STORE-005 exact-orders construct -> putIfAbsent -> resolve -> validate -> redact/result with full fields persisted first", async () => {
    const order: string[] = [];
    let captured: TrustedArtifact | undefined;
    const store: TrustedEvidenceBundleArtifactStoreV1 = {
      async putIfAbsent(artifact) {
        order.push("construct");
        captured = structuredClone(artifact);
        order.push("putIfAbsent");
        return { status: "created" };
      },
      async resolve() {
        order.push("resolve");
        if (!captured) throw new Error("artifact was not constructed before resolve");
        let validationObserved = false;
        const observeValidation = () => {
          if (!validationObserved) {
            validationObserved = true;
            order.push("validate");
          }
        };
        return new Proxy(structuredClone(captured), {
          get(target, property, receiver) {
            observeValidation();
            return Reflect.get(target, property, receiver);
          },
          ownKeys(target) {
            observeValidation();
            return Reflect.ownKeys(target);
          },
        });
      },
    };
    const result = await bundleToolWithStore(store).execute("g018-order", {
      case_id: bundleArgs.case_id,
      query: bundleArgs.query,
      policy_mode: bundleArgs.policy_mode,
    });
    order.push("redact/result");
    expect(order).toEqual(["construct", "putIfAbsent", "resolve", "validate", "redact/result"]);
    expect(result.details.status).toBe("passed");
    expect(captured).toBeDefined();

    const expectedTimeline = await new FixtureCasePackStore().getTimeline(bundleArgs.case_id, {
      policyMode: "debug",
      maxEvents: 100,
    });
    const persistedOriginalEvents = [
      ...captured!.bundle.canonical.case_events.included,
      ...captured!.bundle.canonical.case_events.excluded,
    ].map((row) => row.original_event).sort((left, right) => left.event_index - right.event_index);
    expect(persistedOriginalEvents).toEqual(expectedTimeline);
    expectExactCaseAuthority(captured!);
    expect(validateTrustedEvidenceBundleArtifactV1(captured!, { inputBoundary: "trusted_host_closure" })).toMatchObject({ ok: true });

    const visible = JSON.stringify(result.details);
    expect(visible).not.toMatch(/original_event|source_event_table|seconds_from_landmark|canonical_citation|item_digest/);
    expect(result.details).not.toHaveProperty("evidence_bundle_artifact");
    expect(result.details.evidence_bundle_digest).toBe("[redacted]");
    expect(result.details.items).toEqual(captured!.bundle.items);
    expect(result.details.excluded_items).toEqual(captured!.bundle.excluded_items);
  });
});
