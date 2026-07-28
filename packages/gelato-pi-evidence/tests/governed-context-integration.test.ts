import { describe, expect, it } from "vitest";
import {
  KNOWLEDGE_CONTEXT_ARTIFACT_SCHEMA_VERSION_V1,
  KNOWLEDGE_CONTEXT_AUDIENCE_V1,
  KNOWLEDGE_CONTEXT_AUTHENTICITY_MECHANISM_V1,
  KNOWLEDGE_CONTEXT_ISSUER_V1,
  KNOWLEDGE_CONTEXT_LIMITS_POLICY_V1,
  KNOWLEDGE_CONTEXT_PRODUCER_V1,
  SUPPORTED_KNOWLEDGE_POLICY_VERSION_V1,
  SUPPORTED_RETRACTION_POLICY_VERSION_V1,
  computeKnowledgeContextArtifactDigestV1,
  computeKnowledgeContextArtifactMacV1,
  computeKnowledgeContextItemDigestV1,
  type KnowledgeContextArtifactV1,
  type KnowledgeContextScopeV1,
  type StrictEvidenceBundleInputV1,
} from "@gelato/schemas";
import { createKnowledgeWarehouseTools } from "../../gelato-pi-knowledge-warehouse/src/tools/knowledge-warehouse-tools.ts";
import { FIXTURE_REFERENCE_DATE, makeFixtureFreshness } from "../../gelato-pi-knowledge-warehouse/src/fixture-freshness.ts";
import {
  InMemoryKnowledgeContextArtifactStoreV1,
  MemoryKnowledgeContextAuditSinkV1,
  type KnowledgeContextRuntimeContextV1 as AgentKnowledgeContextRuntimeContextV1,
} from "../../../pi-agent/src/gelato/knowledge-context-artifact-store.ts";
import {
  createKnowledgeContextResolverFactoryV1,
  createStaticKnowledgeContextRuntimeContextProviderV1,
} from "../../../pi-agent/src/gelato/knowledge-context-resolver-factory.ts";
import { createEvidenceTools } from "../src/tools/evidence-tools.ts";
import { createInMemoryEvidenceBundleArtifactStoreV1 } from "../src/stores/in-memory-evidence-bundle-artifact-store.ts";
import type { TrustedKnowledgeContextResolverV1 } from "../src/artifacts/knowledge-context-consumer.ts";

const REF = "kwctx_v1_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq";
const NOW = "2026-06-22T08:01:00Z";
const ISSUED_AT = "2026-06-22T08:00:30Z";
const EXPIRES_AT = "2026-06-22T08:05:30Z";
const HMAC_KEY_ID = "test_key";
const HMAC_KEY = "test_secret";
const LOOKUP_KEY = "lookup_secret";

function toolFrom(tools: ReturnType<typeof createKnowledgeWarehouseTools> | ReturnType<typeof createEvidenceTools>, name: string) {
  const found = tools.find((tool) => tool.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

async function warehouseGovernedItems(): Promise<StrictEvidenceBundleInputV1[]> {
  const buildContext = toolFrom(createKnowledgeWarehouseTools({ referenceDate: FIXTURE_REFERENCE_DATE }), "pi_knowledge_warehouse.build_context");
  const result = await buildContext.execute("kw-build", {
    query: "ATC B01A",
    structured_items: [
      {
        entry_id: "rule_cross_pkg",
        source_id: "source_rule_cross_pkg",
        content: "Cross-package governed warehouse evidence for ATC B01A.",
        citation: "fixture:rule_cross_pkg",
        source_type: "structured_rule",
        trust_tier: "curated",
        privacy_class: "public",
        evidence_role: "can_drive_recommendation",
        representation: "structured",
        region: "global",
        validity: "active",
        freshness: makeFixtureFreshness(FIXTURE_REFERENCE_DATE),
      },
    ],
  } as never);
  expect(result.details.status).toBe("passed");
  return result.details.governed_items as StrictEvidenceBundleInputV1[];
}

function singleTenantScope(case_id = "synthetic_case_0001", stage: "pcsb" | "cip" | "snapshot" = "cip"): KnowledgeContextScopeV1 {
  return {
    kind: "single_tenant_case",
    deployment_id: "dep_1",
    run_id: "run_1",
    case_id,
    stage,
    snapshot_id: "snap_1",
  };
}

function tenantCaseScope(tenant_id = "tenant_a", stage: "pcsb" | "cip" | "snapshot" = "cip"): KnowledgeContextScopeV1 {
  return {
    kind: "tenant_case",
    tenant_id,
    workspace_id: "workspace_1",
    run_id: "run_1",
    case_id: "synthetic_case_0001",
    stage,
    snapshot_id: "snap_1",
  };
}

function runtime(overrides: Partial<AgentKnowledgeContextRuntimeContextV1> = {}): AgentKnowledgeContextRuntimeContextV1 {
  return {
    deployment_id: "dep_1",
    run_id: "run_1",
    case_id: "synthetic_case_0001",
    stage: "cip",
    snapshot_id: "snap_1",
    policy_version: SUPPORTED_KNOWLEDGE_POLICY_VERSION_V1,
    now: NOW,
    ...overrides,
  };
}

function artifactBody(items: StrictEvidenceBundleInputV1[], scope: KnowledgeContextScopeV1 = singleTenantScope(), overrides: Partial<Omit<KnowledgeContextArtifactV1, "digest" | "authenticity" | "items" | "scope">> = {}): Omit<KnowledgeContextArtifactV1, "digest" | "authenticity"> {
  return {
    schema_version: KNOWLEDGE_CONTEXT_ARTIFACT_SCHEMA_VERSION_V1,
    producer: KNOWLEDGE_CONTEXT_PRODUCER_V1,
    issuer: KNOWLEDGE_CONTEXT_ISSUER_V1,
    audience: KNOWLEDGE_CONTEXT_AUDIENCE_V1,
    scope,
    policy_version: SUPPORTED_KNOWLEDGE_POLICY_VERSION_V1,
    governance_checked_at: "2026-06-22T08:00:00Z",
    governance_epoch: "epoch_1",
    retraction_policy_version: SUPPORTED_RETRACTION_POLICY_VERSION_V1,
    issued_at: ISSUED_AT,
    expires_at: EXPIRES_AT,
    replay: { mode: "idempotent", idempotency_key: "integration_reuse" },
    limits_policy: KNOWLEDGE_CONTEXT_LIMITS_POLICY_V1,
    items,
    warning_codes: [],
    ...overrides,
  };
}

function signArtifact(body: Omit<KnowledgeContextArtifactV1, "digest" | "authenticity"> | Record<string, unknown>): KnowledgeContextArtifactV1 {
  return {
    ...body,
    digest: computeKnowledgeContextArtifactDigestV1(body),
    authenticity: {
      mechanism: KNOWLEDGE_CONTEXT_AUTHENTICITY_MECHANISM_V1,
      key_id: HMAC_KEY_ID,
      mac: computeKnowledgeContextArtifactMacV1(body, HMAC_KEY_ID, HMAC_KEY),
    },
  } as KnowledgeContextArtifactV1;
}

async function issueContext(args: {
  items?: StrictEvidenceBundleInputV1[];
  scope?: KnowledgeContextScopeV1;
  runtimeContext?: AgentKnowledgeContextRuntimeContextV1;
  expires_at?: string;
  replay?: { mode: "one_time" } | { mode: "idempotent"; idempotency_key: string };
} = {}) {
  const items = args.items ?? await warehouseGovernedItems();
  const auditSink = new MemoryKnowledgeContextAuditSinkV1();
  const store = new InMemoryKnowledgeContextArtifactStoreV1({
    signingKeyId: HMAC_KEY_ID,
    hmacKeys: { [HMAC_KEY_ID]: HMAC_KEY },
    lookupKey: LOOKUP_KEY,
    auditSink,
    now: () => NOW,
  });
  const body = artifactBody(items, args.scope, {
    ...(args.expires_at ? { expires_at: args.expires_at } : {}),
    ...(args.replay ? { replay: args.replay } : {}),
  });
  const issued = await store.issueArtifact({ artifact: body, ref: REF, now: ISSUED_AT });
  const runtimeContext = args.runtimeContext ?? runtime();
  const resolver = createKnowledgeContextResolverFactoryV1({
    artifactStore: store,
    runtimeContextProvider: createStaticKnowledgeContextRuntimeContextProviderV1(runtimeContext),
  }) as TrustedKnowledgeContextResolverV1;
  return { auditSink, issued, resolver, runtimeContext, store };
}

async function evidenceBundle(
  resolver: TrustedKnowledgeContextResolverV1,
  args: Record<string, unknown> = {},
  runtimeContext: AgentKnowledgeContextRuntimeContextV1 = runtime(),
) {
  const buildBundle = toolFrom(createEvidenceTools({ knowledgeContextResolver: resolver, knowledgeContextRuntimeContext: runtimeContext, evidenceBundleArtifactStore: createInMemoryEvidenceBundleArtifactStoreV1() }), "pi_evidence.build_evidence_bundle");
  return buildBundle.execute("evidence-build", {
    query: "ATC B01A",
    knowledge_context_ref: REF,
    ...args,
  } as never);
}

describe("cross-package governed context no-network integration", () => {
  it("runs warehouse fixture -> pi-agent artifact/ref -> pi-evidence bundle without leaking raw refs", async () => {
    const { auditSink, resolver } = await issueContext();
    const result = await evidenceBundle(resolver, {
      case_id: "synthetic_case_0001",
      case_domains: ["medication"],
      policy_mode: "model_facing",
    });
    const serialized = JSON.stringify(result);
    const items = result.details.items as Array<{ source_type: string; citation: string }>;

    expect(result.details.status).toBe("passed");
    expect(items.some((item) => item.citation.startsWith("case:"))).toBe(true);
    expect(items.some((item) => item.source_type === "knowledge_context" && item.citation === "fixture:source_rule_cross_pkg/rule_cross_pkg")).toBe(true);
    expect(result.details.policy_summary).toMatchObject({ knowledge_context_item_count: 1, knowledge_context_excluded_count: 0 });
    expect(serialized).not.toContain(REF);
    expect(JSON.stringify(auditSink.events)).not.toContain(REF);
    expect(auditSink.events.some((event) => event.event === "knowledge_context_ref_resolved")).toBe(true);
  });

  it("fails closed for cross-tenant, case, and stage mismatches", async () => {
    const tenantScoped = await issueContext({
      scope: tenantCaseScope("tenant_a"),
      runtimeContext: runtime({ deployment_id: undefined, tenant_id: "tenant_b", workspace_id: "workspace_1" }),
    });
    const wrongCase = await issueContext({ runtimeContext: runtime({ case_id: "synthetic_case_9999" }) });
    const wrongStage = await issueContext({ runtimeContext: runtime({ stage: "pcsb" }) });

    for (const context of [tenantScoped, wrongCase, wrongStage]) {
      const result = await evidenceBundle(context.resolver, { case_id: "synthetic_case_0001" }, context.runtimeContext);
      expect(result.details.status).toBe("blocked");
      expect(result.details.code).toBe("KNOWLEDGE_CONTEXT_REJECTED");
      expect(JSON.stringify(result)).not.toContain("case:synthetic_case_0001");
      expect(JSON.stringify(result)).not.toContain(REF);
    }
  });

  it("fails closed for expiry, replay, and ref/digest revocation", async () => {
    const expired = await issueContext({ expires_at: "2026-06-22T08:00:45Z", runtimeContext: runtime({ now: "2026-06-22T08:02:00Z" }) });
    const expiredResult = await evidenceBundle(expired.resolver, {}, expired.runtimeContext);
    expect(expiredResult.details).toMatchObject({ status: "blocked", code: "KNOWLEDGE_CONTEXT_REJECTED" });

    const oneTime = await issueContext({ replay: { mode: "one_time" } });
    expect((await evidenceBundle(oneTime.resolver)).details.status).toBe("passed");
    const replayed = await evidenceBundle(oneTime.resolver);
    expect(replayed.details).toMatchObject({ status: "blocked", code: "KNOWLEDGE_CONTEXT_REJECTED" });

    const refRevoked = await issueContext();
    await refRevoked.store.revokeRef(REF, NOW, "test revocation");
    expect((await evidenceBundle(refRevoked.resolver)).details).toMatchObject({ status: "blocked", code: "KNOWLEDGE_CONTEXT_REJECTED" });

    const digestRevoked = await issueContext();
    await digestRevoked.store.revokeArtifactDigest(digestRevoked.issued.artifact_digest, NOW, "digest revocation");
    expect((await evidenceBundle(digestRevoked.resolver)).details).toMatchObject({ status: "blocked", code: "KNOWLEDGE_CONTEXT_REJECTED" });
  });

  it("fails closed for unsupported artifact versions", async () => {
    const context = await issueContext();
    context.store.unsafeMutateArtifactForTest(context.issued.artifact_digest, (artifact) => {
      const { digest: _digest, authenticity: _authenticity, ...body } = artifact;
      return signArtifact({ ...body, schema_version: "knowledge_context_artifact.v2" });
    });

    const result = await evidenceBundle(context.resolver);
    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("KNOWLEDGE_CONTEXT_INCOMPATIBLE");
    expect(JSON.stringify(result)).not.toContain(REF);
  });

  it("fails closed for malicious citation namespaces without leaking item content", async () => {
    const context = await issueContext();
    context.store.unsafeMutateArtifactForTest(context.issued.artifact_digest, (artifact) => {
      const maliciousBody = {
        ...artifact.items[0],
        citation: {
          kind: "opaque",
          issuer: KNOWLEDGE_CONTEXT_PRODUCER_V1,
          namespace: "backend-secret",
          opaque_id: "raw_backend_identifier",
        },
        content: "malicious citation content must not leak",
      };
      const maliciousItem = {
        ...maliciousBody,
        item_digest: computeKnowledgeContextItemDigestV1(maliciousBody),
      };
      const { digest: _digest, authenticity: _authenticity, ...body } = artifact;
      return signArtifact({ ...body, items: [maliciousItem] });
    });

    const result = await evidenceBundle(context.resolver, { case_id: "synthetic_case_0001" });
    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("KNOWLEDGE_CONTEXT_REJECTED");
    expect(JSON.stringify(result)).not.toContain("malicious citation content");
    expect(JSON.stringify(result)).not.toContain("raw_backend_identifier");
    expect(JSON.stringify(result)).not.toContain(REF);
  });

  it("G018-SOURCE-004 persists governed included/excluded rows with authoritative case lineage and raw legacy citations", async () => {
    const [included] = await warehouseGovernedItems();
    const excludedBody = {
      ...included,
      entry_id: "rule_cross_pkg_superseded",
      validity: "superseded" as const,
      citation: { ...included.citation, entry_id: "rule_cross_pkg_superseded" },
    };
    const { item_digest: _oldDigest, ...excludedWithoutDigest } = excludedBody;
    const excluded = { ...excludedWithoutDigest, item_digest: computeKnowledgeContextItemDigestV1(excludedWithoutDigest) } as StrictEvidenceBundleInputV1;
    const context = await issueContext({ items: [included, excluded] });
    const artifactStore = createInMemoryEvidenceBundleArtifactStoreV1();
    const build = toolFrom(createEvidenceTools({
      knowledgeContextResolver: context.resolver,
      knowledgeContextRuntimeContext: context.runtimeContext,
      evidenceBundleArtifactStore: artifactStore,
    }), "pi_evidence.build_evidence_bundle");
    const result = await build.execute("g018-strict-preservation", {
      case_id: "synthetic_case_0001",
      query: "ATC B01A",
      knowledge_context_ref: REF,
      policy_mode: "model_facing",
    } as never);
    expect(result.details.status).toBe("passed");
    const persisted = await artifactStore.resolve(result.details.evidence_bundle_ref!);
    expect(persisted?.bundle.canonical.knowledge.included).toEqual([included]);
    expect(persisted?.bundle.canonical.knowledge.excluded).toEqual([excluded]);
    expect(persisted?.bundle.canonical.knowledge.included[0]?.item_digest).toEqual(included.item_digest);
    const caseRows = [
      ...persisted!.bundle.canonical.case_events.included,
      ...persisted!.bundle.canonical.case_events.excluded,
    ];
    expect(persisted!.bundle.canonical.case_events.included).toHaveLength(1);
    expect(persisted!.bundle.canonical.case_events.excluded).toHaveLength(3);
    expect(caseRows.every((row) => row.source_authority === "ehr_authoritative")).toBe(true);
    for (const row of caseRows) {
      const legacyCitation = `case:${row.case_id}/${row.event_ref}`;
      const legacyRows = row.disposition === "included" ? persisted!.bundle.items : persisted!.bundle.excluded_items;
      expect(legacyRows[row.legacy_index]?.citation).toBe(legacyCitation);
      expect(row.canonical_citation).toBe(`case_event/ehr_authoritative/${legacyCitation}`);
      expect(row.canonical_citation).not.toBe(legacyCitation);
      expect(row.original_event).toMatchObject({ case_id: row.case_id, event_ref: row.event_ref });
    }
    expect(JSON.stringify(result.details)).not.toMatch(/original_event|canonical|item_digest/);
    expect(result.details).not.toHaveProperty("evidence_bundle_artifact");
  });
});
