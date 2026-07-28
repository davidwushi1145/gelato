import { computeKnowledgeContextItemDigestV1 } from "@gelato/schemas";
import {
  createKnowledgeContextArtifactStoreV1,
  type KnowledgeContextAuditEventV1,
  type KnowledgeContextRuntimeContextV1,
} from "@earendil-works/pi-agent-core/gelato";
import { runKnowledgeContextStoreConformanceV1 } from "@earendil-works/pi-agent-core/gelato/testing";
import { afterEach, expect, it } from "vitest";
import { PostgresKnowledgeContextPersistenceV1 } from "../../src/index.js";
import { createIsolatedDatabase, describePostgres, type IsolatedDatabase } from "./test-database.js";

const LOOKUP_KEY = "postgres-knowledge-lookup-key";
const HMAC_KEYS = { key_1: "postgres-artifact-signing-key" };
const NOW = "2026-06-22T08:03:00Z" as const;
const runtime: KnowledgeContextRuntimeContextV1 = {
  deployment_id: "dep_1",
  run_id: "run_1",
  case_id: "case_1",
  stage: "cip",
  snapshot_id: "snap_1",
  policy_version: "knowledge_governance.v1",
  now: NOW,
};

describePostgres("PostgresKnowledgeContextPersistenceV1", () => {
  let database: IsolatedDatabase | undefined;

  afterEach(async () => {
    await database?.cleanup();
    database = undefined;
  });

  it("passes the shared pi-agent conformance runner with a redacted PostgreSQL transcript", async () => {
    database = await createIsolatedDatabase();
    const events: KnowledgeContextAuditEventV1[] = [];
    const persistence = new PostgresKnowledgeContextPersistenceV1(database.pool, {
      onAuditCommitted: (event) => { events.push(structuredClone(event)); },
    });
    const store = createKnowledgeContextArtifactStoreV1({
      persistence,
      lookupKey: LOOKUP_KEY,
      signingKeyId: "key_1",
      hmacKeys: HMAC_KEYS,
      now: () => NOW,
      randomBytes: (size) => new Uint8Array(size).fill(7),
    });
    await runKnowledgeContextStoreConformanceV1({
      adapter: { createStore: () => store, auditEvents: () => events },
      assertions: {
        ok: (value, message) => expect(value, message).toBeTruthy(),
        equal: (actual, expected, message) => expect(actual, message).toEqual(expected),
      },
      artifact: validArtifactBody("one_time"),
      runtime,
    });
    const normalize = (event: KnowledgeContextAuditEventV1) => JSON.parse(JSON.stringify({
      ...event,
      at: new Date(event.at).toISOString(),
    }));
    expect((await persistence.listAuditEvents()).map(normalize)).toEqual(events.map(normalize));
  });

  it("atomically permits one winner under concurrent one-time resolution and stores no raw ref", async () => {
    database = await createIsolatedDatabase({ max: 16 });
    const persistence = new PostgresKnowledgeContextPersistenceV1(database.pool);
    const store = createKnowledgeContextArtifactStoreV1({
      persistence,
      lookupKey: LOOKUP_KEY,
      signingKeyId: "key_1",
      hmacKeys: HMAC_KEYS,
      now: () => NOW,
    });
    const issued = await store.issueArtifact({ artifact: validArtifactBody("one_time") });
    const results = await Promise.all(Array.from({ length: 32 }, () => store.resolveArtifact(issued.ref, runtime)));
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok).every((result) => result.code === "ARTIFACT_REF_REPLAYED")).toBe(true);

    const durable = JSON.stringify({
      artifacts: (await database.pool.query("SELECT * FROM oncoloop_knowledge_context_artifacts")).rows,
      refs: (await database.pool.query("SELECT * FROM oncoloop_knowledge_context_refs")).rows,
      audit: (await database.pool.query("SELECT * FROM oncoloop_knowledge_context_audit")).rows,
    });
    expect(durable).not.toContain(issued.ref);
  });

  it("retries only serialization/deadlock twice and recovers an ambiguous commit by audit/effect readback", async () => {
    database = await createIsolatedDatabase();
    const retryAttempts: number[] = [];
    const retrying = new PostgresKnowledgeContextPersistenceV1(database.pool, {
      beforeCommit: ({ attempt }) => {
        retryAttempts.push(attempt);
        if (attempt < 2) throw Object.assign(new Error("retryable transaction conflict"), { code: attempt === 0 ? "40001" : "40P01" });
      },
    });
    const retryStore = createKnowledgeContextArtifactStoreV1({
      persistence: retrying,
      lookupKey: LOOKUP_KEY,
      signingKeyId: "key_1",
      hmacKeys: HMAC_KEYS,
      now: () => NOW,
      randomBytes: (size) => new Uint8Array(size).fill(8),
    });
    await expect(retryStore.issueArtifact({ artifact: validArtifactBody("idempotent") })).resolves.toMatchObject({ artifact_digest: expect.any(String) });
    expect(retryAttempts).toEqual([0, 1, 2]);

    let ambiguous = true;
    const recovering = new PostgresKnowledgeContextPersistenceV1(database.pool, {
      afterCommit: () => {
        if (ambiguous) {
          ambiguous = false;
          throw Object.assign(new Error("commit acknowledgement lost"), { code: "08006" });
        }
      },
    });
    const recoveryStore = createKnowledgeContextArtifactStoreV1({
      persistence: recovering,
      lookupKey: LOOKUP_KEY,
      signingKeyId: "key_1",
      hmacKeys: HMAC_KEYS,
      now: () => NOW,
      randomBytes: (size) => new Uint8Array(size).fill(9),
    });
    await expect(recoveryStore.issueArtifact({ artifact: validArtifactBody("idempotent") })).resolves.toMatchObject({ artifact_digest: expect.any(String) });
    expect(ambiguous).toBe(false);

    let nonRetryAttempts = 0;
    const nonRetrying = new PostgresKnowledgeContextPersistenceV1(database.pool, {
      beforeCommit: () => {
        nonRetryAttempts += 1;
        throw Object.assign(new Error("not retryable"), { code: "23505" });
      },
    });
    const nonRetryStore = createKnowledgeContextArtifactStoreV1({
      persistence: nonRetrying,
      lookupKey: LOOKUP_KEY,
      signingKeyId: "key_1",
      hmacKeys: HMAC_KEYS,
      now: () => NOW,
      randomBytes: (size) => new Uint8Array(size).fill(10),
    });
    await expect(nonRetryStore.issueArtifact({ artifact: validArtifactBody("idempotent") })).rejects.toThrow("not retryable");
    expect(nonRetryAttempts).toBe(1);
  });
});

function validGovernance() {
  return {
    blocked: false,
    visibility: "model_safe" as const,
    verification_status: "verified" as const,
    retraction_status: "not_applicable" as const,
    allowed_uses: ["context_reference", "recommendation_support", "audit"] as const,
    policy_status: "allowed" as const,
    policy_codes: ["governance_checked"] as const,
  };
}

function validStrictItem() {
  const body = {
    entry_id: "entry_1",
    source_id: "source_1",
    source_type: "guideline" as const,
    trust_tier: "authoritative" as const,
    freshness: { freshness_sla: "P30D", as_of: "2026-06-22T00:00:00Z", storage_mode: "stored_snapshot" as const },
    privacy_class: "public" as const,
    evidence_role: "can_drive_recommendation" as const,
    representation: "structured" as const,
    region: "US" as const,
    validity: "active" as const,
    citation: { kind: "structured_entry" as const, namespace: "guideline" as const, source_id: "source_1", entry_id: "entry_1", version: "v1" },
    content: "Use guideline-concordant evidence only.",
    governance: validGovernance(),
  };
  return { ...body, item_digest: computeKnowledgeContextItemDigestV1(body) };
}

function validArtifactBody(replayMode: "one_time" | "idempotent") {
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
    replay: replayMode === "one_time" ? { mode: "one_time" as const } : { mode: "idempotent" as const, idempotency_key: "idem_1" },
    limits_policy: "knowledge_context_limits.v1" as const,
    items: [validStrictItem()],
    warning_codes: [],
  };
}
