import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BuildEvidenceBundleParams, KnowledgeContextRef } from "../src/schemas.ts";
import {
  ARTIFACT_INTEGRITY_ERROR_CODES,
  EVIDENCE_ALLOWED_USE_VALUES,
  KNOWLEDGE_FRESHNESS_CADENCE_VALUES,
  NORMALIZED_EVIDENCE_ROLE_VALUES,
  NORMALIZED_REPRESENTATION_VALUES,
  NORMALIZED_VALIDITY_VALUES,
  VISIBILITY_VALUES,
  artifactIntegrityErrorToResult,
  computeEffectiveEvidencePolicy,
  evaluateLegacyKnowledgePolicy,
  extractModelFacingEvidenceItems,
  isKnowledgeContextRef,
  makeBlockedEvidenceResultContract,
  normalizeFreshness,
  normalizeKnowledgePolicy,
  policySummaryWithoutCapabilityRef,
} from "../src/index.ts";
import { InMemoryKnowledgeContextResolver } from "../src/artifacts/knowledge-context-resolver.ts";
import type { InMemoryKnowledgeContextRecord } from "../src/artifacts/knowledge-context-resolver.ts";

const refBody = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq";
function makeRef(seed: string): string {
  const safeSeed = seed.replace(/[^A-Za-z0-9_-]/g, "_");
  return `kwctx_v1_${`${safeSeed}_${refBody}`.slice(0, 43).padEnd(43, "A")}`;
}
const validRef = makeRef("valid");

function validRecord(overrides: Partial<InMemoryKnowledgeContextRecord> = {}): InMemoryKnowledgeContextRecord {
  const binding = {
    ref: validRef,
    artifact_id: "artifact_1",
    artifact_hash: "hash_1",
    run_id: "run_1",
    stage: "cip",
    case_id: "case_1",
    snapshot_id: "snap_1",
    policy_version: "policy_v1",
    created_at: "2026-06-21T00:00:00.000Z",
    expires_at: "2026-06-22T00:00:00.000Z",
    issuer: "orchestrator" as const,
  };
  const artifact = {
    schema_version: "knowledge_context_artifact.v1" as const,
    artifact_id: "artifact_1",
    artifact_hash: "hash_1",
    run_id: "run_1",
    stage: "cip",
    snapshot_id: "snap_1",
    policy_version: "policy_v1",
    immutable: true as const,
    patient_scope: { case_id: "case_1" },
    created_at: "2026-06-21T00:00:00.000Z",
    items: [],
    excluded_items: [],
    blocked_entry_ids: [],
    warnings: [],
  };
  return { binding, artifact, ...overrides };
}

describe("pi-evidence PR-0 public schema contract", () => {
  it("keeps BuildEvidenceBundleParams closed while adding only capability-ref strictness inputs", () => {
    expect(BuildEvidenceBundleParams.additionalProperties).toBe(false);
    expect(BuildEvidenceBundleParams.properties).toHaveProperty("knowledge_context_ref");
    expect(BuildEvidenceBundleParams.properties).toHaveProperty("request_strict_knowledge_context");
    expect(BuildEvidenceBundleParams.properties).not.toHaveProperty("knowledge_context_items");
    expect(BuildEvidenceBundleParams.properties).not.toHaveProperty("warehouse_excluded_items");
    expect(BuildEvidenceBundleParams.properties).not.toHaveProperty("audit_refs");
    expect(BuildEvidenceBundleParams.properties).not.toHaveProperty("manifest_refs");
    expect(KnowledgeContextRef).toMatchObject({ pattern: "^kwctx_v1_[A-Za-z0-9_-]{43}$", minLength: 52, maxLength: 52 });
  });

  it("recognizes only scoped capability-shaped knowledge context refs", () => {
    expect(isKnowledgeContextRef(validRef)).toBe(true);
    expect(isKnowledgeContextRef(makeRef("AZaz09_-0123456789"))).toBe(true);
    for (const invalid of [
      "http://example.com/context",
      "/tmp/context.json",
      "../context.json",
      ".omx/state/foo.json",
      "kw:entry/claim",
      "kwctx_v1_short",
      JSON.stringify({ ref: validRef }),
      `kwctx_v1_${"a".repeat(42)}`,
      `kwctx_v1_${"a".repeat(44)}`,
    ]) {
      expect(isKnowledgeContextRef(invalid), invalid).toBe(false);
    }
  });
});

describe("pi-evidence PR-0 stage policy contract", () => {
  it("does not let request strictness downgrade stage or runtime policy", () => {
    expect(computeEffectiveEvidencePolicy({ request_strict_knowledge_context: false }, { requireStrictKnowledgeContext: true }).requireStrictKnowledgeContext).toBe(true);
    expect(computeEffectiveEvidencePolicy({}, {}, { requireStrictKnowledgeContext: true }).requireStrictKnowledgeContext).toBe(true);
    expect(computeEffectiveEvidencePolicy({ request_strict_knowledge_context: true }).requireStrictKnowledgeContext).toBe(true);
    expect(computeEffectiveEvidencePolicy({ request_strict_knowledge_context: false }, { requireStrictKnowledgeContext: true }).warnings).toContain("REQUEST_STRICTNESS_DOWNGRADE_IGNORED");
  });

  it("defaults to fail-closed artifact and disabled legacy/mixed behavior", () => {
    const effective = computeEffectiveEvidencePolicy();
    expect(effective.failOnArtifactIntegrityError).toBe(true);
    expect(effective.allowLegacyLocalKnowledge).toBe(false);
    expect(effective.allowMixedGovernedAndLegacy).toBe(false);
    expect(effective.exposeBlockedItemsToModel).toBe(false);
  });

  it("blocks legacy local knowledge and governed+legacy mixing by default", () => {
    const effective = computeEffectiveEvidencePolicy();
    expect(evaluateLegacyKnowledgePolicy({ knowledge_collection_ids: ["legacy"] }, effective)).toMatchObject({ allowed: false, errors: ["LEGACY_KNOWLEDGE_DISABLED"] });
    expect(evaluateLegacyKnowledgePolicy({ knowledge_context_ref: validRef, knowledge_collection_ids: ["legacy"] }, effective).errors).toEqual([
      "LEGACY_KNOWLEDGE_DISABLED",
      "MIXED_GOVERNED_AND_LEGACY_DISABLED",
    ]);
  });

  it("only trusted dev/test runtime policy can enable legacy governed mixing", () => {
    const effective = computeEffectiveEvidencePolicy({}, { allowLegacyLocalKnowledge: true, allowMixedGovernedAndLegacy: true }, { kind: "test", allowLegacyLocalKnowledge: true, allowMixedGovernedAndLegacy: true });
    const decision = evaluateLegacyKnowledgePolicy({ knowledge_context_ref: validRef, knowledge_collection_ids: ["legacy"] }, effective);
    expect(decision.allowed).toBe(true);
    expect(decision.warnings).toContain("legacy_local_offline_fixture_enabled_by_runtime_policy");
  });
});

describe("pi-evidence PR-0 artifact resolver contract", () => {
  it("resolves only matching scoped artifact refs", async () => {
    const resolver = new InMemoryKnowledgeContextResolver([validRecord()]);
    const result = await resolver.resolve(validRef, { run_id: "run_1", stage: "cip", case_id: "case_1", snapshot_id: "snap_1", policy_version: "policy_v1", now: "2026-06-21T01:00:00.000Z" });
    expect(result.ok).toBe(true);
  });

  it("fails closed on missing, expired, replayed, scope, and policy mismatches", async () => {
    const expired = validRecord({ binding: { ...validRecord().binding, ref: makeRef("expired"), expires_at: "2026-06-20T00:00:00.000Z" } });
    const replayed = validRecord({ binding: { ...validRecord().binding, ref: makeRef("replayed"), one_time: true, consumed_at: "2026-06-21T01:00:00.000Z" } });
    const invalidExpiry = validRecord({ binding: { ...validRecord().binding, ref: makeRef("badexpiry"), expires_at: "not-a-date" } });
    const resolver = new InMemoryKnowledgeContextResolver([validRecord(), expired, replayed, invalidExpiry]);
    expect(await resolver.resolve(makeRef("missing"), { run_id: "run_1", stage: "cip", now: "2026-06-21T01:00:00.000Z" })).toMatchObject({ ok: false, code: "ARTIFACT_REF_NOT_FOUND" });
    expect(await resolver.resolve(expired.binding.ref, { run_id: "run_1", stage: "cip", now: "2026-06-21T01:00:00.000Z" })).toMatchObject({ ok: false, code: "ARTIFACT_REF_EXPIRED" });
    expect(await resolver.resolve(invalidExpiry.binding.ref, { run_id: "run_1", stage: "cip", now: "2026-06-21T01:00:00.000Z" })).toMatchObject({ ok: false, code: "ARTIFACT_REF_EXPIRED" });
    expect(await resolver.resolve(validRef, { run_id: "run_1", stage: "cip", now: "not-a-date" })).toMatchObject({ ok: false, code: "ARTIFACT_REF_EXPIRED" });
    expect(await resolver.resolve(replayed.binding.ref, { run_id: "run_1", stage: "cip", now: "2026-06-21T01:00:00.000Z" })).toMatchObject({ ok: false, code: "ARTIFACT_REF_REPLAYED" });
    expect(await resolver.resolve(validRef, { run_id: "other", stage: "cip", now: "2026-06-21T01:00:00.000Z" })).toMatchObject({ ok: false, code: "ARTIFACT_SCOPE_MISMATCH" });
    expect(await resolver.resolve(validRef, { run_id: "run_1", stage: "cip", now: "2026-06-21T01:00:00.000Z" })).toMatchObject({ ok: false, code: "ARTIFACT_SCOPE_MISMATCH" });
    expect(await resolver.resolve(validRef, { run_id: "run_1", stage: "cip", case_id: "case_1", now: "2026-06-21T01:00:00.000Z" })).toMatchObject({ ok: false, code: "ARTIFACT_SCOPE_MISMATCH" });
    expect(await resolver.resolve(validRef, { run_id: "run_1", stage: "cip", case_id: "other", snapshot_id: "snap_1", now: "2026-06-21T01:00:00.000Z" })).toMatchObject({ ok: false, code: "ARTIFACT_SCOPE_MISMATCH" });
    expect(await resolver.resolve(validRef, { run_id: "run_1", stage: "cip", case_id: "case_1", snapshot_id: "other", now: "2026-06-21T01:00:00.000Z" })).toMatchObject({ ok: false, code: "ARTIFACT_SCOPE_MISMATCH" });
    expect(await resolver.resolve(validRef, { run_id: "run_1", stage: "cip", case_id: "case_1", snapshot_id: "snap_1", policy_version: "other", now: "2026-06-21T01:00:00.000Z" })).toMatchObject({ ok: false, code: "ARTIFACT_POLICY_VERSION_MISMATCH" });
  });

  it("enforces one-time capability consumption and artifact immutability/hash binding", async () => {
    const oneTimeRef = makeRef("onetime");
    const oneTime = validRecord({ binding: { ...validRecord().binding, ref: oneTimeRef, one_time: true } });
    const hashMismatch = validRecord({
      binding: { ...validRecord().binding, ref: makeRef("hashmismatch"), artifact_hash: "expected_hash" },
      artifact: { ...validRecord().artifact, artifact_hash: "actual_hash" },
    });
    const mutable = validRecord({
      binding: { ...validRecord().binding, ref: makeRef("mutable") },
      artifact: { ...validRecord().artifact, immutable: false as true },
    });
    const artifactIdMismatch = validRecord({
      binding: { ...validRecord().binding, ref: makeRef("idmismatch") },
      artifact: { ...validRecord().artifact, artifact_id: "artifact_other" },
    });
    const policyMismatch = validRecord({
      binding: { ...validRecord().binding, ref: makeRef("policymismatch"), policy_version: "policy_v2" },
      artifact: { ...validRecord().artifact, policy_version: "policy_v1" },
    });
    const resolver = new InMemoryKnowledgeContextResolver([oneTime, hashMismatch, mutable, artifactIdMismatch, policyMismatch]);
    const runtime = { run_id: "run_1", stage: "cip", case_id: "case_1", snapshot_id: "snap_1", policy_version: "policy_v1", now: "2026-06-21T01:00:00.000Z" };

    expect(await resolver.resolve(oneTimeRef, runtime)).toMatchObject({ ok: true });
    expect(await resolver.resolve(oneTimeRef, runtime)).toMatchObject({ ok: false, code: "ARTIFACT_REF_REPLAYED" });
    expect(await resolver.resolve(hashMismatch.binding.ref, runtime)).toMatchObject({ ok: false, code: "ARTIFACT_HASH_MISMATCH" });
    expect(await resolver.resolve(mutable.binding.ref, runtime)).toMatchObject({ ok: false, code: "ARTIFACT_UNSAFE_PAYLOAD" });
    expect(await resolver.resolve(artifactIdMismatch.binding.ref, runtime)).toMatchObject({ ok: false, code: "ARTIFACT_HASH_MISMATCH" });
    expect(await resolver.resolve(policyMismatch.binding.ref, { ...runtime, policy_version: undefined })).toMatchObject({ ok: false, code: "ARTIFACT_POLICY_VERSION_MISMATCH" });
  });

  it("maps every artifact integrity error to terminal fail-closed result semantics", () => {
    for (const code of ARTIFACT_INTEGRITY_ERROR_CODES) {
      const mapped = artifactIntegrityErrorToResult(code);
      expect(mapped.terminate, code).toBe(true);
      expect(["blocked", "failed"]).toContain(mapped.status);
    }
  });
});

describe("pi-evidence PR-0 normalized DTO and downgrade contract", () => {
  it("exports explicit enum values", () => {
    expect(VISIBILITY_VALUES).toEqual(["model_safe", "audit_only", "blocked"]);
    expect(EVIDENCE_ALLOWED_USE_VALUES).toEqual(["context_reference", "candidate_generation", "recommendation_support", "hypothesis_generation", "safety_check", "audit"]);
    expect(KNOWLEDGE_FRESHNESS_CADENCE_VALUES).toEqual(["realtime", "daily", "weekly", "monthly", "quarterly", "annual", "ad_hoc", "static"]);
    expect(NORMALIZED_VALIDITY_VALUES).toEqual(["active", "superseded", "withdrawn", "retracted", "provisional"]);
    expect(NORMALIZED_EVIDENCE_ROLE_VALUES).toEqual(["can_drive_recommendation", "reference_only", "hypothesis_generating", "feasibility_constraint"]);
    expect(NORMALIZED_REPRESENTATION_VALUES).toEqual(["structured", "document_rag", "hybrid", "unknown"]);
  });

  it("normalizes freshness and prevents stale/unknown recommendation support", () => {
    expect(normalizeFreshness({ is_stale: true }).status).toBe("stale");
    expect(normalizeFreshness({ is_stale: false, as_of: "2026-06-21", freshness_sla: "P45D" }).status).toBe("fresh");
    expect(normalizeFreshness({ status: "fresh", update_cadence: "weekly" }).source_update_cadence).toBe("weekly");
    expect(normalizeFreshness({ status: "fresh", update_cadence: "hourly" }).source_update_cadence).toBeUndefined();
    expect(normalizeFreshness(undefined).status).toBe("unknown");
    expect(normalizeKnowledgePolicy({ evidence_role: "can_drive_recommendation", freshness: "unknown" }).allowed_uses).not.toContain("recommendation_support");
  });

  it("downgrades non-canonical and non-driving knowledge roles", () => {
    expect(normalizeKnowledgePolicy({ evidence_role: "candidate_only", freshness: "fresh" })).toMatchObject({ evidence_role: "hypothesis_generating" });
    expect(normalizeKnowledgePolicy({ evidence_role: "can_drive_recommendation", source_type: "literature", freshness: "fresh" })).toMatchObject({ evidence_role: "reference_only" });
    expect(normalizeKnowledgePolicy({ evidence_role: "can_drive_recommendation", source_type: "cohort_pattern", freshness: "fresh" })).toMatchObject({ evidence_role: "hypothesis_generating" });
    expect(normalizeKnowledgePolicy({ evidence_role: "can_drive_recommendation", representation: "document_rag", freshness: "fresh" }).allowed_uses).not.toContain("recommendation_support");
    expect(normalizeKnowledgePolicy({ evidence_role: "can_drive_recommendation", representation: "unknown", freshness: "fresh" }).allowed_uses).not.toContain("recommendation_support");
  });

  it("enforces validity and use restriction defaults", () => {
    expect(normalizeKnowledgePolicy({ evidence_role: "can_drive_recommendation", validity: "withdrawn", freshness: "fresh" })).toMatchObject({ visibility: "blocked", allowed_uses: [] });
    expect(normalizeKnowledgePolicy({ evidence_role: "can_drive_recommendation", validity: "superseded", freshness: "fresh" })).toMatchObject({ visibility: "audit_only" });
    const metadataOnly = normalizeKnowledgePolicy({ evidence_role: "can_drive_recommendation", freshness: "fresh", use_restrictions: { copyright_status: "metadata_only" } });
    expect(metadataOnly.allowed_uses).toEqual(["context_reference", "audit"]);
  });
});

describe("pi-evidence PR-0 model content vs audit details contract", () => {
  it("keeps blocked evidence items out of model-facing content while retaining audit details", () => {
    const auditItem = { source_type: "knowledge_chunk" as const, text: "sensitive evidence text", policy_status: "model_facing" as const, citation: "doc:a/b", metadata: {}, doc_id: "a", chunk_id: "b" };
    const result = makeBlockedEvidenceResultContract({ reason: "integrity failure: sensitive evidence text", code: "ARTIFACT_SCOPE_MISMATCH", auditItems: [auditItem], terminate: true });
    expect(result.content.map((item) => item.text).join("\n")).not.toContain("sensitive evidence text");
    expect(result.details.items).toEqual([auditItem]);
    expect(result.details.reason).toContain("sensitive evidence text");
    expect(extractModelFacingEvidenceItems(result)).toEqual([]);
  });

  it("does not echo reusable knowledge_context_ref in policy summary", () => {
    expect(policySummaryWithoutCapabilityRef({ knowledge_context_ref: validRef, knowledge_context_artifact_id: "artifact_1" })).toEqual({ knowledge_context_artifact_id: "artifact_1" });
  });
});


describe("pi-evidence governed resolver wiring boundary", () => {
  it("wires only a host-injected trusted resolver and does not construct stores/resolvers from tool input", () => {
    const source = readFileSync(new URL("../src/tools/evidence-tools.ts", import.meta.url), "utf8");
    expect(source).toMatch(/knowledgeContextResolver/);
    expect(source).toMatch(/convertKnowledgeContextArtifactToEvidence/);
    expect(source).not.toMatch(/new InMemoryKnowledgeContextResolver|new InMemoryKnowledgeContextArtifactStore|createKnowledgeContextResolverFactory/);
    expect(source).not.toMatch(/args\\.knowledgeContextResolver|args\\.knowledge_context_items|args\\.warehouse_excluded_items/);
  });
});
