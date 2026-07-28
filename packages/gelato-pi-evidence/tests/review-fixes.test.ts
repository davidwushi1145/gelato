import { describe, expect, it } from "vitest";
import { computeKnowledgeContextItemDigestV1, type StrictEvidenceBundleInputV1 } from "@gelato/schemas";
import { createEvidenceAfterToolCall } from "../src/guardrails.ts";
import { assertNoDeniedArguments } from "../src/policy/validators.ts";
import { assertConsumerSafe, finalizeDetails, makeSafeText, redactForEvidenceSafety } from "../src/redaction.ts";
import { searchCaseEvents } from "../src/retrieval/case-search.ts";
import { buildBundle } from "../src/retrieval/bundle.ts";
import { scoreTokenOverlap } from "../src/retrieval/tokenize.ts";
import type { CasePackStore } from "../src/stores/case-pack-store.ts";
import { FixtureKnowledgeStore } from "../src/stores/knowledge-store.ts";
import { createEvidenceTools } from "../src/tools/evidence-tools.ts";
import { createInMemoryEvidenceBundleArtifactStoreV1 } from "../src/stores/in-memory-evidence-bundle-artifact-store.ts";
import type { CaseRecord, CaseSummary, ClinicalEvent, EvidenceToolDetails, SemanticFeature } from "../src/types.ts";

const feature: SemanticFeature = {
  domain: "medication",
  concept_system: "ATC",
  vocab_token: "ATC_L3:B01A",
  feature_count: 1,
  presence: true,
  source_event_count: 1,
  unknown_bucket_applied: false,
};

const chineseEvent: ClinicalEvent = {
  case_id: "case_cn",
  landmark_id: "landmark_cn",
  event_ref: "e001",
  event_index: 1,
  relative_time: "-1h",
  source_event_table: "pharmacy",
  domain: "medication",
  domain_decision: "model_input_reuse_candidate",
  model_facing_allowed: true,
  report_only: false,
  blocked_reason: null,
  unsupported_reason: null,
  payload_summary: "患者接受抗凝治疗，ATC B01A 证据片段。",
  audit_note: null,
  model_facing_semantics: [feature],
};

function excludedKnowledge(entryId: string): StrictEvidenceBundleInputV1 {
  const body = {
    entry_id: entryId,
    source_id: "review-source",
    source_type: "guideline" as const,
    trust_tier: "authoritative" as const,
    freshness: { freshness_sla: "P30D", as_of: "2026-07-01T00:00:00Z", storage_mode: "stored_snapshot" as const },
    privacy_class: "public" as const,
    evidence_role: "reference_only" as const,
    representation: "structured" as const,
    region: "US" as const,
    validity: "active" as const,
    citation: { kind: "structured_entry" as const, namespace: "guideline", source_id: "review-source", entry_id: entryId, version: "v1" },
    content: JSON.stringify({ entry_id: entryId }),
    governance: {
      blocked: true,
      visibility: "model_safe" as const,
      verification_status: "not_applicable" as const,
      retraction_status: "not_applicable" as const,
      allowed_uses: [],
      policy_status: "blocked" as const,
      policy_codes: ["governance_checked" as const],
    },
  };
  return { ...body, item_digest: computeKnowledgeContextItemDigestV1(body) };
}

class ChineseCaseStore implements CasePackStore {
  async listCases(): Promise<CaseSummary[]> {
    return [{ case_id: "case_cn", landmark_id: "landmark_cn", split: "public", event_count: 1, model_safe_semantic_count: 1, audit_only_count: 0, report_only_count: 0 }];
  }

  async loadCase(): Promise<CaseRecord> {
    return { case_id: "case_cn", landmark_id: "landmark_cn", summary: "中文病例", timeline: [chineseEvent], semantic_features: [feature] };
  }

  async getTimeline(): Promise<ClinicalEvent[]> {
    return [chineseEvent];
  }

  async getSemanticFeatures(): Promise<SemanticFeature[]> {
    return [feature];
  }
}

function evidenceTool(name: string) {
  const tools = createEvidenceTools();
  const found = tools.find((tool) => tool.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

describe("pi-evidence review fix regressions", () => {
  it("canonicalizes excluded item order before building the bundle", () => {
    const eventA = { ...chineseEvent, event_ref: "e-a", event_index: 1 };
    const eventB = { ...chineseEvent, event_ref: "e-b", event_index: 2 };
    const excludedA = { source_type: "case_event" as const, case_id: "case_cn", event_ref: "e-a", policy_status: "model_facing" as const, citation: "case:case_cn/e-a", reason: "excluded" };
    const excludedB = { source_type: "case_event" as const, case_id: "case_cn", event_ref: "e-b", policy_status: "model_facing" as const, citation: "case:case_cn/e-b", reason: "excluded" };
    const base = {
      sourceAuthority: "ehr_authoritative" as const,
      query: "stable",
      caseItems: [],
      caseIncludedEvents: [],
      knowledgeItems: [],
      canonicalKnowledgeIncluded: [],
      canonicalKnowledgeExcluded: [],
      warnings: [],
    };

    const forward = buildBundle({ ...base, excludedItems: [excludedA, excludedB], caseExcludedEvents: [eventA, eventB] });
    const reverse = buildBundle({ ...base, excludedItems: [excludedB, excludedA], caseExcludedEvents: [eventB, eventA] });

    expect(reverse).toEqual(forward);
    expect(forward.excluded_items.map((item) => item.citation)).toEqual(["case:case_cn/e-a", "case:case_cn/e-b"]);
  });

  it("canonicalizes coupled governed-knowledge exclusions before digest construction", () => {
    const rowA = excludedKnowledge("a");
    const rowB = excludedKnowledge("b");
    const excludedA = { source_type: "knowledge_context" as const, policy_status: "blocked" as const, citation: "structured:guideline/review-source/a", reason: "excluded" };
    const excludedB = { source_type: "knowledge_context" as const, policy_status: "blocked" as const, citation: "structured:guideline/review-source/b", reason: "excluded" };
    const base = {
      sourceAuthority: "ehr_authoritative" as const,
      query: "stable",
      caseItems: [],
      caseIncludedEvents: [],
      caseExcludedEvents: [],
      knowledgeItems: [],
      canonicalKnowledgeIncluded: [],
      warnings: [],
    };

    const forward = buildBundle({ ...base, excludedItems: [excludedA, excludedB], canonicalKnowledgeExcluded: [rowA, rowB] });
    const reverse = buildBundle({ ...base, excludedItems: [excludedB, excludedA], canonicalKnowledgeExcluded: [rowB, rowA] });

    expect(reverse).toEqual(forward);
  });

  it("keeps token overlap scores normalized under repeated text tokens", () => {
    expect(scoreTokenOverlap("foo", "foo foo")).toBe(1);
    expect(scoreTokenOverlap("alpha beta", "alpha alpha alpha beta")).toBe(1);
    expect(scoreTokenOverlap("alpha beta gamma", "alpha alpha beta")).toBeCloseTo(2 / 3);
  });

  it("generates partial-match grams for non-Han CJK scripts", () => {
    expect(scoreTokenOverlap("か", "かな")).toBeGreaterThan(0);
    expect(scoreTokenOverlap("カ", "カナ")).toBeGreaterThan(0);
    expect(scoreTokenOverlap("한", "한글")).toBeGreaterThan(0);
  });

  it("redacts Date and RegExp objects before generic object traversal", () => {
    expect(redactForEvidenceSafety(new Date("2026-01-01T00:00:00.000Z"))).toBe("[redacted]");
    expect(redactForEvidenceSafety(/answer_key/i)).toBe("[redacted]");
    expect(finalizeDetails({ observed_at: new Date("2026-01-01T00:00:00.000Z"), safePattern: /safe/u } as unknown as EvidenceToolDetails, "safe")).toMatchObject({
      observed_at: "[redacted]",
      safePattern: "[redacted]",
    });
  });

  it("redacts underscore oracle markers in model-facing strings and details", async () => {
    for (const marker of ["expected_outputs", "answer_keys", "true_split", "benchmark_cancer_type"]) {
      expect(makeSafeText(`contains ${marker}`)).toBe("[redacted]");
      expect(() => assertConsumerSafe(`contains ${marker}`)).toThrow(/forbidden string/);
    }

    const finalized = finalizeDetails({
      safe: "safe",
      output: "expected_outputs",
      nested: { marker: "benchmark_cancer_type" },
    } as unknown as EvidenceToolDetails, "safe");
    expect(finalized).toMatchObject({
      safe: "safe",
      output: "[redacted]",
      nested: { marker: "[redacted]" },
    });

    const after = createEvidenceAfterToolCall();
    const wrapped = await after({
      toolCall: { type: "toolCall", id: "call-oracle", name: "pi_evidence.search_knowledge_evidence", arguments: {} },
      result: {
        content: [{ type: "text", text: "expected_outputs" }],
        details: { status: "passed", marker: "answer_keys" },
      },
      isError: false,
    } as never);
    expect(wrapped?.content?.[0]?.text).toBe("[redacted]");
    expect(wrapped?.details).toMatchObject({ marker: "[redacted]" });
  });

  it("scores multilingual case and knowledge evidence", async () => {
    const caseResult = await searchCaseEvents(new ChineseCaseStore(), {
      case_id: "case_cn",
      query: "抗凝治疗 B01A",
      policyMode: "model_facing",
    });
    expect(caseResult.items[0]).toMatchObject({ event_ref: "e001", citation: "case:case_cn/e001" });

    const store = new FixtureKnowledgeStore();
    const manifest = await store.prepareIngest({
      collection_id: "cn_guidelines",
      documents: [{ title: "抗凝指南", source: "Fixture", text: "抗凝治疗参考证据，ATC B01A。" }],
    });
    await store.upsertCollection({ collection_id: "cn_guidelines", manifest_id: manifest.manifest.manifest_id, mode: "apply", backend_profile: "local_dev_index", idempotency_key: "cn-apply" });
    const chunks = await store.search({ collection_ids: ["cn_guidelines"], query: "抗凝 B01A" });
    expect(chunks[0]).toMatchObject({ source: "Fixture", retrieval_score: expect.any(Number) });
  });

  it("keeps traversal and redaction bounded for cycles and large arrays", () => {
    const cyclic: Record<string, unknown> = { safe: "value" };
    cyclic.self = cyclic;
    expect(() => assertConsumerSafe(cyclic)).not.toThrow();
    expect(() => assertNoDeniedArguments(cyclic)).not.toThrow();

    const large = Array.from({ length: 70_000 }, (_, index) => `safe-${index}`);
    expect(() => assertConsumerSafe(large)).not.toThrow();
    expect(() => assertNoDeniedArguments(large)).not.toThrow();

    const details: Record<string, unknown> = { status: "passed" };
    details.self = details;
    const finalized = finalizeDetails(details as EvidenceToolDetails, "safe");
    expect(JSON.stringify(finalized)).toContain("redacted circular reference");
  });

  it("allows prose ellipses while blocking traversal paths and denied segments", async () => {
    expect(() => assertNoDeniedArguments({ documents: [{ text: "First sentence... second sentence.", source: "Fixture" }] })).not.toThrow();
    expect(() => assertNoDeniedArguments({ query: "Use ../ only as prose notation, not as a path." })).not.toThrow();
    expect(() => assertNoDeniedArguments({ path: "../sealed" })).toThrow(/path traversal/);
    expect(() => assertNoDeniedArguments({ paths: ["../sealed"] })).toThrow(/path traversal/);
    expect(() => assertNoDeniedArguments({ documents: [{ files: ["../sealed"] }] })).toThrow(/path traversal/);
    expect(() => assertNoDeniedArguments({ case_id: "../../sealed_oracles/x" })).toThrow(/path traversal|unsafe argument/);

    await expect(evidenceTool("pi_evidence.prepare_knowledge_ingest").execute("call-ellipsis", {
      collection_id: "ellipsis",
      documents: [{ source: "Fixture", text: "First sentence... second sentence with anticoagulant evidence." }],
    })).resolves.toMatchObject({ details: { status: "planned" } });
  });

  it("honors default deidentify before manifest/search exposure", async () => {
    const tools = createEvidenceTools();
    const prepare = tools.find((tool) => tool.name === "pi_evidence.prepare_knowledge_ingest")!;
    const upsert = tools.find((tool) => tool.name === "pi_evidence.upsert_knowledge_collection")!;
    const search = tools.find((tool) => tool.name === "pi_evidence.search_knowledge_evidence")!;
    const prepared = await prepare.execute("call-prepare", {
      collection_id: "deid",
      documents: [{
        path: "/tmp/Patient_ID_ABC123.pdf",
        source: "Fixture",
        text: "Patient Name: John Doe. Anticoagulant evidence chunk.",
        metadata: {
          source_url: "https://example.test/Patient-ID-ABC123",
          tags: ["Patient ID: ABC123"],
        },
      }],
    });
    expect(JSON.stringify(prepared.details)).not.toMatch(/John Doe|ABC123/);
    const manifestId = (prepared.details.manifest as { manifest_id: string }).manifest_id;
    await upsert.execute("call-apply", { collection_id: "deid", manifest_id: manifestId, mode: "apply", backend_profile: "local_dev_index", idempotency_key: "deid-key" });
    const found = await search.execute("call-search", { collection_ids: ["deid"], query: "Anticoagulant" });
    expect(JSON.stringify(found.details)).not.toMatch(/John Doe|ABC123/);
    expect((found.details.items as unknown[]).length).toBe(1);

    const optOutAttempt = await prepare.execute("call-prepare-opt-out", {
      collection_id: "deid_opt_out",
      deidentify: false,
      documents: [{
        path: "/tmp/Patient_ID_ABC123.pdf",
        source: "Fixture",
        text: "Patient Name: John Doe. Anticoagulant evidence chunk.",
        metadata: { tags: ["Patient ID: ABC123"] },
      }],
    });
    expect(JSON.stringify(optOutAttempt.details)).not.toMatch(/John Doe|ABC123/);
  });

  it("keeps raw identity hashing separate from redacted presentation fields", async () => {
    const store = new FixtureKnowledgeStore();
    const manifest = await store.prepareIngest({
      collection_id: "aliasing",
      documents: [
        { path: "/tmp/Patient_ID_ABC123.pdf", source: "Fixture", text: "aliasing anticoagulant evidence" },
        { path: "/tmp/Patient_ID_DEF456.pdf", source: "Fixture", text: "aliasing anticoagulant evidence" },
      ],
    });
    expect(JSON.stringify(manifest)).not.toMatch(/ABC123|DEF456/);
    expect(new Set(manifest.documents.map((doc) => doc.doc_id)).size).toBe(2);

    await store.upsertCollection({ collection_id: "aliasing", manifest_id: manifest.manifest.manifest_id, mode: "apply", backend_profile: "local_dev_index", idempotency_key: "aliasing-key" });
    const chunks = await store.search({ collection_ids: ["aliasing"], query: "aliasing anticoagulant" });
    expect(chunks).toHaveLength(2);
    expect(new Set(chunks.map((chunk) => chunk.chunk_id)).size).toBe(2);

    const duplicateIdentity = await store.prepareIngest({
      collection_id: "aliasing_duplicates",
      documents: [
        { title: "Same", source: "Fixture", text: "first duplicate anticoagulant evidence" },
        { title: "Same", source: "Fixture", text: "second duplicate anticoagulant evidence" },
      ],
    });
    expect(new Set(duplicateIdentity.documents.map((doc) => doc.doc_id)).size).toBe(2);
    await store.upsertCollection({ collection_id: "aliasing_duplicates", manifest_id: duplicateIdentity.manifest.manifest_id, mode: "apply", backend_profile: "local_dev_index", idempotency_key: "aliasing-duplicates-key" });
    expect(await store.search({ collection_ids: ["aliasing_duplicates"], query: "duplicate anticoagulant" })).toHaveLength(2);
  });

  it("plans updates, canonical manifests, non-destructive apply, and audit-only reconcile", async () => {
    const store = new FixtureKnowledgeStore();
    const first = await store.prepareIngest({
      collection_id: "maintenance",
      documents: [
        { title: "A", source: "Fixture", text: "alpha anticoagulant evidence" },
        { title: "B", source: "Fixture", text: "beta anticoagulant evidence" },
      ],
    });
    const reversed = await store.prepareIngest({
      collection_id: "maintenance",
      documents: [
        { title: "B", source: "Fixture", text: "beta anticoagulant evidence" },
        { title: "A", source: "Fixture", text: "alpha anticoagulant evidence" },
      ],
    });
    expect(reversed.manifest.manifest_id).toBe(first.manifest.manifest_id);

    await store.upsertCollection({ collection_id: "maintenance", manifest_id: first.manifest.manifest_id, mode: "apply", backend_profile: "local_dev_index", idempotency_key: "maint-1" });
    const changed = await store.prepareIngest({ collection_id: "maintenance", documents: [{ title: "A", source: "Fixture", text: "alpha changed anticoagulant evidence" }] });
    const plan = await store.upsertCollection({ collection_id: "maintenance", manifest_id: changed.manifest.manifest_id });
    expect(plan.planned_actions).toEqual(expect.arrayContaining([expect.objectContaining({ action: "update" })]));
    const applied = await store.upsertCollection({ collection_id: "maintenance", manifest_id: changed.manifest.manifest_id, mode: "apply", backend_profile: "local_dev_index", idempotency_key: "maint-2" });
    expect(applied.applied_actions).toEqual(expect.arrayContaining([expect.objectContaining({ action: "update" })]));
    expect(await store.search({ collection_ids: ["maintenance"], query: "beta" })).toHaveLength(1);

    const reconcile = await store.upsertCollection({ collection_id: "maintenance", manifest_id: changed.manifest.manifest_id, mode: "reconcile" });
    expect(reconcile.reconcile_summary.to_delete).toBe(1);
    expect(reconcile.planned_actions).toEqual(expect.arrayContaining([expect.objectContaining({ action: "delete" })]));
    expect(reconcile.warnings.join(" ")).toMatch(/audit-only/i);
    expect(await store.search({ collection_ids: ["maintenance"], query: "beta" })).toHaveLength(1);

    const sameTextDifferentTitle = await store.prepareIngest({ collection_id: "maintenance", documents: [{ title: "C", source: "Fixture", text: "alpha changed anticoagulant evidence" }] });
    expect(sameTextDifferentTitle.manifest.manifest_id).not.toBe(changed.manifest.manifest_id);
  });

  it("treats reversed-order reapply as idempotent for the same canonical manifest", async () => {
    const store = new FixtureKnowledgeStore();
    const first = await store.prepareIngest({
      collection_id: "idempotency_order",
      documents: [
        { title: "A", source: "Fixture", text: "alpha stable anticoagulant evidence" },
        { title: "B", source: "Fixture", text: "beta stable anticoagulant evidence" },
      ],
    });
    await store.upsertCollection({ collection_id: "idempotency_order", manifest_id: first.manifest.manifest_id, mode: "apply", backend_profile: "local_dev_index", idempotency_key: "same-logical-manifest" });

    const reversed = await store.prepareIngest({
      collection_id: "idempotency_order",
      documents: [
        { title: "B", source: "Fixture", text: "beta stable anticoagulant evidence" },
        { title: "A", source: "Fixture", text: "alpha stable anticoagulant evidence" },
      ],
    });
    expect(reversed.manifest.manifest_id).toBe(first.manifest.manifest_id);

    const replay = await store.upsertCollection({ collection_id: "idempotency_order", manifest_id: reversed.manifest.manifest_id, mode: "apply", backend_profile: "local_dev_index", idempotency_key: "same-logical-manifest" });
    expect(replay.applied_actions).toEqual(expect.arrayContaining([expect.objectContaining({ action: "idempotent_replay" })]));
  });

  it("deduplicates requested knowledge collections without dropping distinct chunks inside a collection", async () => {
    const store = new FixtureKnowledgeStore();
    const first = await store.prepareIngest({
      collection_id: "dedupe_a",
      documents: [{ title: "A", source: "Fixture", text: "shared evidence alpha" }],
    });
    const second = await store.prepareIngest({
      collection_id: "dedupe_b",
      documents: [{ title: "B", source: "Fixture", text: "shared evidence beta" }],
    });
    await store.upsertCollection({ collection_id: "dedupe_a", manifest_id: first.manifest.manifest_id, mode: "apply", backend_profile: "local_dev_index", idempotency_key: "dedupe-a" });
    await store.upsertCollection({ collection_id: "dedupe_b", manifest_id: second.manifest.manifest_id, mode: "apply", backend_profile: "local_dev_index", idempotency_key: "dedupe-b" });

    const chunks = await store.search({ collection_ids: ["dedupe_a", "dedupe_a", "dedupe_b"], query: "shared evidence", top_k: 2 });
    expect(chunks.map((chunk) => chunk.collection_id)).toEqual(["dedupe_a", "dedupe_b"]);
    expect(new Set(chunks.map((chunk) => chunk.chunk_id)).size).toBe(chunks.length);

    const duplicateIdentity = await store.prepareIngest({
      collection_id: "dedupe_preserves_distinct_chunks",
      documents: [
        { title: "Same", source: "Fixture", text: "distinct shared evidence one" },
        { title: "Same", source: "Fixture", text: "distinct shared evidence two" },
      ],
    });
    await store.upsertCollection({ collection_id: "dedupe_preserves_distinct_chunks", manifest_id: duplicateIdentity.manifest.manifest_id, mode: "apply", backend_profile: "local_dev_index", idempotency_key: "dedupe-preserves-distinct" });
    expect(await store.search({ collection_ids: ["dedupe_preserves_distinct_chunks", "dedupe_preserves_distinct_chunks"], query: "distinct shared evidence", top_k: 5 })).toHaveLength(2);
  });

  it("omits empty filters and suppresses zero-score knowledge in search and bundles", async () => {
    const tools = createEvidenceTools({
      evidenceBundleArtifactStore: createInMemoryEvidenceBundleArtifactStoreV1(),
      stagePolicy: { allowLegacyLocalKnowledge: true },
      runtimeProfile: { kind: "test", allowLegacyLocalKnowledge: true },
    });
    const prepare = tools.find((tool) => tool.name === "pi_evidence.prepare_knowledge_ingest")!;
    const upsert = tools.find((tool) => tool.name === "pi_evidence.upsert_knowledge_collection")!;
    const search = tools.find((tool) => tool.name === "pi_evidence.search_knowledge_evidence")!;
    const bundle = tools.find((tool) => tool.name === "pi_evidence.build_evidence_bundle")!;
    const prepared = await prepare.execute("call-prepare", {
      collection_id: "filters",
      documents: [{ title: "Filter doc", source: "Fixture", doc_type: "drug_reference", text: "Anticoagulant ATC B01A reference evidence chunk." }],
    });
    const manifestId = (prepared.details.manifest as { manifest_id: string }).manifest_id;
    await upsert.execute("call-apply", { collection_id: "filters", manifest_id: manifestId, mode: "apply", backend_profile: "local_dev_index", idempotency_key: "filters-key" });

    const withEmptyFilters = await search.execute("call-search", { collection_ids: ["filters"], query: "B01A", filters: { doc_type: [] } });
    expect((withEmptyFilters.details.items as unknown[]).length).toBe(1);

    const missed = await search.execute("call-miss", { collection_ids: ["filters"], query: "unrelatedxyz" });
    expect(missed.details.items).toEqual([]);
    expect(missed.details.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/No matching knowledge evidence/)]));

    const bundled = await bundle.execute("call-bundle", { query: "unrelatedxyz", knowledge_collection_ids: ["filters"] });
    expect(bundled.details.items).toEqual([]);
    expect(bundled.details.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/No matching knowledge evidence/)]));
  });

  it("stamps authoritative after-hook metadata last", async () => {
    const after = createEvidenceAfterToolCall();
    const wrapped = await after({
      toolCall: { type: "toolCall", id: "call-1", name: "pi_evidence.search_knowledge_evidence", arguments: {} },
      result: {
        content: [{ type: "text", text: "safe" }],
        details: {
          policyId: "bad",
          packageName: "bad",
          toolName: "bad",
          status: "blocked",
          policyTags: ["bad"],
        },
      },
      isError: false,
    } as never);
    expect(wrapped?.details).toMatchObject({
      policyId: "oncoloop-pi-evidence-v1",
      packageName: "@gelato/pi-evidence",
      toolName: "pi_evidence.search_knowledge_evidence",
      status: "passed",
      policyTags: ["evidence-policy"],
    });
  });

  it("preserves trusted unavailable status through the after-hook", async () => {
    const after = createEvidenceAfterToolCall();
    const wrapped = await after({
      toolCall: { type: "toolCall", id: "call-unavailable", name: "pi_evidence.build_evidence_bundle", arguments: {} },
      result: {
        content: [{ type: "text", text: "unavailable: governed knowledge context unavailable" }],
        details: {
          policyId: "oncoloop-pi-evidence-v1",
          packageName: "@gelato/pi-evidence",
          toolName: "pi_evidence.build_evidence_bundle",
          status: "unavailable",
          policyTags: ["evidence-bundle", "fail-closed"],
          code: "KNOWLEDGE_CONTEXT_UNAVAILABLE",
        },
      },
      isError: false,
    } as never);
    expect(wrapped?.details).toMatchObject({
      status: "unavailable",
      code: "KNOWLEDGE_CONTEXT_UNAVAILABLE",
    });
  });
});
