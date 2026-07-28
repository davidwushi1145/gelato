import { readFileSync } from "node:fs";
import { computeKnowledgeContextItemDigestV1 } from "@gelato/schemas";
import { describe, expect, it } from "vitest";
import {
  KNOWLEDGE_CONTEXT_RESOLVE_PRECEDENCE_V1,
  InMemoryKnowledgeContextArtifactStoreV1,
  MemoryKnowledgeContextAuditSinkV1,
  computeKnowledgeContextRefLookupHashV1,
  generateKnowledgeContextRefV1,
  type KnowledgeContextRuntimeContextV1,
} from "../../src/gelato/knowledge-context-artifact-store.ts";
import {
  createKnowledgeContextResolverFactoryV1,
  createStaticKnowledgeContextRuntimeContextProviderV1,
} from "../../src/gelato/knowledge-context-resolver-factory.ts";

const LOOKUP_KEY = "server-lookup-key-for-tests";
const HMAC_KEYS = { key_1: "artifact-signing-key-for-tests" };
const FIXED_NOW = "2026-06-22T08:03:00Z" as const;

const runtimeContext: KnowledgeContextRuntimeContextV1 = {
  deployment_id: "dep_1",
  run_id: "run_1",
  case_id: "case_1",
  stage: "cip",
  snapshot_id: "snap_1",
  policy_version: "knowledge_governance.v1",
  now: FIXED_NOW,
};

describe("Gelato knowledge context artifact store", () => {
  it("keeps Gelato schema coupling out of the generic pi-agent runtime entry point", () => {
    const packageJson = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    const publicIndex = readFileSync(new URL("../../src/index.ts", import.meta.url), "utf8");
    const buildTsconfig = JSON.parse(readFileSync(new URL("../../tsconfig.build.json", import.meta.url), "utf8"));
    expect(packageJson.dependencies).not.toHaveProperty("@gelato/schemas");
    expect(packageJson.devDependencies).toHaveProperty("@gelato/schemas");
    expect(packageJson.peerDependencies).toEqual({ "@gelato/schemas": "*" });
    expect(packageJson.peerDependenciesMeta).toEqual({ "@gelato/schemas": { optional: true } });
    expect(packageJson.exports).toHaveProperty("./gelato");
    expect(packageJson.exports).toHaveProperty("./gelato/testing");
    expect(packageJson.exports).toHaveProperty("./oncoloop");
    expect(packageJson.exports).toHaveProperty("./oncoloop/testing");
    expect(packageJson.files).not.toEqual(expect.arrayContaining(["!dist/oncoloop", "!dist/oncoloop/**"]));
    expect(packageJson.scripts.build).toMatch(/clean/);
    expect(packageJson.scripts.prepack).toBe("npm run build");
    expect(publicIndex).not.toContain("./gelato/");
    expect(publicIndex).not.toContain("./oncoloop/");
    expect(buildTsconfig.exclude).not.toContain("src/gelato/**/*.ts");
    expect(buildTsconfig.exclude).not.toContain("src/oncoloop/**/*.ts");
  });

  it("issues opaque CSPRNG refs, stores only HMAC lookup hashes, resolves once, and redacts audit", async () => {
    const audit = new MemoryKnowledgeContextAuditSinkV1();
    const store = new InMemoryKnowledgeContextArtifactStoreV1({
      lookupKey: LOOKUP_KEY,
      signingKeyId: "key_1",
      hmacKeys: HMAC_KEYS,
      auditSink: audit,
      now: () => FIXED_NOW,
      randomBytes: (size) => new Uint8Array(size).fill(7),
    });
    const issued = await store.issueArtifact({ artifact: validArtifactBody("one_time") });

    expect(issued.ref).toMatch(/^kwctx_v1_[A-Za-z0-9_-]{43}$/);
    expect(issued.ref_lookup_hash).toBe(computeKnowledgeContextRefLookupHashV1(issued.ref, LOOKUP_KEY));
    expect(issued.ref_lookup_hash).not.toContain(issued.ref);
    expect(JSON.stringify(store.redactedSnapshotForTest())).not.toContain(issued.ref);
    expect(JSON.stringify(audit.events)).not.toContain(issued.ref);
    expect(JSON.stringify(audit.events)).not.toContain("Use guideline-concordant evidence only");
    await expect(store.issueArtifact({ artifact: validArtifactBody("idempotent", "entry_dup"), ref: issued.ref })).rejects.toThrow(/write-once/);

    const resolver = createKnowledgeContextResolverFactoryV1({
      artifactStore: store,
      runtimeContextProvider: createStaticKnowledgeContextRuntimeContextProviderV1(runtimeContext),
    });
    const first = await resolver.resolve(issued.ref);
    expect(first).toMatchObject({ ok: true, ref_lookup_hash: issued.ref_lookup_hash, artifact_digest: issued.artifact_digest });
    const second = await resolver.resolve(issued.ref);
    expect(second).toMatchObject({ ok: false, code: "ARTIFACT_REF_REPLAYED" });
  });

  it("keeps idempotent refs reusable but rejects scope mismatches and revocations", async () => {
    const store = createStore();
    const issued = await store.issueArtifact({ artifact: validArtifactBody("idempotent") });
    const resolver = createKnowledgeContextResolverFactoryV1({ artifactStore: store });

    expect(await resolver.resolve(issued.ref, { ...runtimeContext, case_id: "other_case" })).toMatchObject({ ok: false, code: "ARTIFACT_SCOPE_MISMATCH" });
    expect(await resolver.resolve(issued.ref, runtimeContext)).toMatchObject({ ok: true });
    expect(await resolver.resolve(issued.ref, runtimeContext)).toMatchObject({ ok: true });

    await store.revokeRef(issued.ref, FIXED_NOW, "test revocation");
    expect(await resolver.resolve(issued.ref, runtimeContext)).toMatchObject({ ok: false, code: "ARTIFACT_REF_REVOKED" });

    const secondStore = createStore();
    const second = await secondStore.issueArtifact({ artifact: validArtifactBody("idempotent", "entry_2") });
    await secondStore.revokeArtifactDigest(second.artifact_digest, FIXED_NOW, "digest revoked");
    const secondResolver = createKnowledgeContextResolverFactoryV1({ artifactStore: secondStore });
    expect(await secondResolver.resolve(second.ref, runtimeContext)).toMatchObject({ ok: false, code: "ARTIFACT_DIGEST_REVOKED" });
  });

  it("does not copy free-form revocation reasons into redacted audit events", async () => {
    const audit = new MemoryKnowledgeContextAuditSinkV1();
    const store = new InMemoryKnowledgeContextArtifactStoreV1({
      lookupKey: LOOKUP_KEY,
      signingKeyId: "key_1",
      hmacKeys: HMAC_KEYS,
      auditSink: audit,
      now: () => FIXED_NOW,
    });
    const issued = await store.issueArtifact({ artifact: validArtifactBody("idempotent") });
    const sensitiveReason = `manual revoke ${issued.ref} /var/artifacts/raw.json raw_backend_identifier Use guideline-concordant evidence only`;

    await store.revokeRef(issued.ref, FIXED_NOW, sensitiveReason);
    await store.revokeArtifactDigest(issued.artifact_digest, FIXED_NOW, sensitiveReason);

    const serializedAudit = JSON.stringify(audit.events);
    expect(serializedAudit).not.toContain(issued.ref);
    expect(serializedAudit).not.toContain("/var/artifacts/raw.json");
    expect(serializedAudit).not.toContain("raw_backend_identifier");
    expect(serializedAudit).not.toContain("Use guideline-concordant evidence only");
    expect(audit.events).toContainEqual(expect.objectContaining({
      event: "knowledge_context_ref_revoked",
      message: "knowledge context ref revoked",
    }));
    expect(audit.events).toContainEqual(expect.objectContaining({
      event: "knowledge_context_artifact_revoked",
      message: "knowledge context artifact revoked",
    }));
  });

  it("fails closed on malformed refs, digest tampering, and HMAC tampering", async () => {
    const store = createStore();
    const issued = await store.issueArtifact({ artifact: validArtifactBody("idempotent") });
    const resolver = createKnowledgeContextResolverFactoryV1({ artifactStore: store });

    expect(await resolver.resolve("kwctx_bad", runtimeContext)).toMatchObject({ ok: false, code: "ARTIFACT_REF_MALFORMED" });

    store.unsafeMutateArtifactForTest(issued.artifact_digest, (artifact) => ({
      ...artifact,
      items: [{ ...artifact.items[0], content: "tampered model-facing content" }],
    }));
    expect(await resolver.resolve(issued.ref, runtimeContext)).toMatchObject({ ok: false, code: "ARTIFACT_HASH_MISMATCH" });

    const macStore = createStore();
    const macIssued = await macStore.issueArtifact({ artifact: validArtifactBody("idempotent", "entry_3") });
    macStore.unsafeMutateArtifactForTest(macIssued.artifact_digest, (artifact) => ({
      ...artifact,
      authenticity: { ...artifact.authenticity, mac: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
    }));
    const macResolver = createKnowledgeContextResolverFactoryV1({ artifactStore: macStore });
    expect(await macResolver.resolve(macIssued.ref, runtimeContext)).toMatchObject({ ok: false, code: "ARTIFACT_HMAC_MISMATCH" });
  });

  it("generates valid refs from injected random bytes without semantic encoding", () => {
    const ref = generateKnowledgeContextRefV1((size) => new Uint8Array(size).fill(1));
    expect(ref).toMatch(/^kwctx_v1_[A-Za-z0-9_-]{43}$/);
    expect(ref).not.toContain("tenant");
    expect(ref).not.toContain("case");
  });

  it("uses the canonical integrity-before-policy/revocation/replay precedence without consuming rejected one-time refs", async () => {
    expect(KNOWLEDGE_CONTEXT_RESOLVE_PRECEDENCE_V1).toEqual([
      "runtime_clock", "ref_format", "ref_lookup", "immutable_digest_binding", "schema_or_unsafe_payload", "artifact_digest", "artifact_hmac",
      "policy_version", "expiry", "runtime_scope", "ref_revocation", "artifact_revocation", "one_time_replay", "success",
    ]);
    const store = createStore();
    const issued = await store.issueArtifact({ artifact: validArtifactBody("one_time") });
    await store.revokeRef(issued.ref, FIXED_NOW, "overlap");
    store.unsafeMutateArtifactForTest(issued.artifact_digest, (artifact) => ({
      ...artifact,
      items: [{ ...artifact.items[0], content: "tampered before revocation and replay" }],
    }));

    const rejected = await store.resolveArtifact(issued.ref, { ...runtimeContext, case_id: "wrong_case" });
    expect(rejected).toMatchObject({ ok: false, code: "ARTIFACT_HASH_MISMATCH" });
    expect(store.redactedSnapshotForTest().ref_records[0]).not.toHaveProperty("replay_reserved_at");
  });

  it("rolls back one-time reservation when redacted audit persistence fails", async () => {
    let failAudit = false;
    const events: unknown[] = [];
    const store = new InMemoryKnowledgeContextArtifactStoreV1({
      lookupKey: LOOKUP_KEY,
      signingKeyId: "key_1",
      hmacKeys: HMAC_KEYS,
      now: () => FIXED_NOW,
      auditSink: {
        emit(event) {
          if (failAudit) throw new Error("sensitive backend failure");
          events.push(event);
        },
      },
    });
    const issued = await store.issueArtifact({ artifact: validArtifactBody("one_time") });
    failAudit = true;
    expect(await store.resolveArtifact(issued.ref, runtimeContext)).toMatchObject({ ok: false, code: "ARTIFACT_INTERNAL_ERROR" });
    expect(store.redactedSnapshotForTest().ref_records[0]).not.toHaveProperty("replay_reserved_at");
    failAudit = false;
    expect(await store.resolveArtifact(issued.ref, runtimeContext)).toMatchObject({ ok: true });
    expect(events).toHaveLength(2);
  });

  it("rejects a malformed runtime clock without reserving a one-time ref", async () => {
    const store = createStore();
    const issued = await store.issueArtifact({ artifact: validArtifactBody("one_time") });

    expect(await store.resolveArtifact(issued.ref, { ...runtimeContext, now: "not-rfc3339" }))
      .toMatchObject({ ok: false, code: "ARTIFACT_INTERNAL_ERROR" });
    expect(store.redactedSnapshotForTest().ref_records[0]).not.toHaveProperty("replay_reserved_at");
    expect(await store.resolveArtifact(issued.ref, runtimeContext)).toMatchObject({ ok: true });
  });
});

function createStore() {
  return new InMemoryKnowledgeContextArtifactStoreV1({
    lookupKey: LOOKUP_KEY,
    signingKeyId: "key_1",
    hmacKeys: HMAC_KEYS,
    now: () => FIXED_NOW,
  });
}

function validGovernance() {
  return {
    blocked: false,
    visibility: "model_safe" as const,
    verification_status: "verified" as const,
    retraction_status: "not_applicable" as const,
    allowed_uses: ["context_reference", "recommendation_support", "audit"] as Array<"context_reference" | "recommendation_support" | "audit">,
    policy_status: "allowed" as const,
    policy_codes: ["governance_checked"] as Array<"governance_checked">,
  };
}

function validStrictItem(entryId = "entry_1") {
  const body = {
    entry_id: entryId,
    source_id: "source_1",
    source_type: "guideline" as const,
    trust_tier: "authoritative" as const,
    freshness: { freshness_sla: "P30D", as_of: "2026-06-22T00:00:00Z", storage_mode: "stored_snapshot" as const },
    privacy_class: "public" as const,
    evidence_role: "can_drive_recommendation" as const,
    representation: "structured" as const,
    region: "US" as const,
    validity: "active" as const,
    citation: { kind: "structured_entry" as const, namespace: "guideline" as const, source_id: "source_1", entry_id: entryId, version: "v1" },
    content: "Use guideline-concordant evidence only.",
    governance: validGovernance(),
  };
  return { ...body, item_digest: computeKnowledgeContextItemDigestV1(body) };
}

function validArtifactBody(replayMode: "one_time" | "idempotent", entryId = "entry_1") {
  return {
    schema_version: "knowledge_context_artifact.v1" as const,
    producer: "pi-knowledge-warehouse" as const,
    issuer: "oncoloop-orchestrator" as const,
    audience: "pi-evidence" as const,
    scope: { kind: "single_tenant_case" as const, deployment_id: "dep_1", run_id: "run_1", case_id: "case_1", stage: "cip" as const, snapshot_id: "snap_1" },
    policy_version: "knowledge_governance.v1" as const,
    governance_checked_at: "2026-06-22T08:00:00Z",
    governance_epoch: "epoch_1",
    retraction_policy_version: "retraction_policy.v1" as const,
    issued_at: "2026-06-22T08:00:30Z",
    expires_at: "2026-06-22T08:05:30Z",
    replay: replayMode === "one_time" ? { mode: "one_time" as const } : { mode: "idempotent" as const, idempotency_key: `idem_${entryId}` },
    limits_policy: "knowledge_context_limits.v1" as const,
    items: [validStrictItem(entryId)],
    warning_codes: [],
  };
}
