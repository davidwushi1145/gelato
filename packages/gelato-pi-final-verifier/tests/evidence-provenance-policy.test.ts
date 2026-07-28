import { describe, expect, it } from "vitest";
import {
  computeKnowledgeContextArtifactDigestV1,
  computeKnowledgeContextArtifactMacV1,
  computeKnowledgeContextItemDigestV1,
  sha256DigestCanonicalJsonV1,
  type EvidenceBundleArtifactV1,
  type EvidenceBundleContainerV2,
  type KnowledgeContextArtifactV1,
  type PlannerCandidateV1,
  type PlannerRunBindingV1,
  type StrictEvidenceBundleInputV1,
} from "@gelato/schemas";
import {
  assertAllowedKnowledgeEvidenceRefV1,
  assertAllowedPatientEvidenceRefV1,
  assertAllowedRecommendationEvidenceRefV1,
  assertResolvedEvidenceBundleV1,
  deriveResolvedEvidenceBundleV1,
  validateCandidateEvidenceCategoriesV1,
  verifyFinalVerifierCoreV1,
  type ResolvedEvidenceBundleV1,
} from "../src/core.ts";
import {
  BASE_EVIDENCE_ITEMS,
  KNOWLEDGE_CLAIM_CITATION,
  KNOWLEDGE_EVIDENCE_REF,
  PATIENT_EVIDENCE_REF,
  binding,
  candidatePackageFixture,
  coreOptionsFixture,
  evidenceArtifact,
  evidenceArtifactV2,
  evidenceContainerV2,
  resolvedEvidenceBundleFixture,
  restampCandidatePackage,
  verifyCoreArgs,
} from "./fixtures.ts";

const EVIDENCE_MODULE = "../../gelato-pi-evidence/src/index.ts";
const KNOWLEDGE_CONTEXT_REF = "kwctx_v1_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq";
const PRODUCER_RESOLVED_AT = "2026-07-08T00:00:00.000Z";
const PRODUCER_CASE_ID = "case_1";
const PRODUCER_EVENT_REF = "event_1";
const PRODUCER_SOURCE_AUTHORITY = "ehr_authoritative";
const PRODUCER_LEGACY_CITATION = `case:${PRODUCER_CASE_ID}/${PRODUCER_EVENT_REF}`;
const PRODUCER_DERIVED_ALIAS = `case_event/${PRODUCER_SOURCE_AUTHORITY}/${PRODUCER_LEGACY_CITATION}`;

type ProducerTool = { readonly name: string; readonly execute: (id: string, args: Record<string, unknown>) => Promise<{ readonly details: Record<string, unknown> }> };

type ProducerCaseEvent = {
  readonly case_id: string;
  readonly landmark_id: string;
  readonly event_ref: string;
  readonly event_index: number;
  readonly relative_time: string;
  readonly seconds_from_landmark: number;
  readonly source_event_table: string;
  readonly domain: string;
  readonly domain_decision: string;
  readonly model_facing_allowed: boolean;
  readonly report_only: boolean;
  readonly blocked_reason: string | null;
  readonly unsupported_reason: string | null;
  readonly payload_summary: string;
  readonly audit_note: string | null;
  readonly model_facing_semantics: readonly [];
};

function producerCaseEvent(overrides: Partial<ProducerCaseEvent> = {}): ProducerCaseEvent {
  return {
    case_id: PRODUCER_CASE_ID,
    landmark_id: "landmark_1",
    event_ref: PRODUCER_EVENT_REF,
    event_index: 0,
    relative_time: "P0D",
    seconds_from_landmark: 0,
    source_event_table: "medication_events",
    domain: "medication",
    domain_decision: "allow_model_facing",
    model_facing_allowed: true,
    report_only: false,
    blocked_reason: null,
    unsupported_reason: null,
    payload_summary: "Medication evidence for producer-backed final-verifier proof.",
    audit_note: null,
    model_facing_semantics: [],
    ...overrides,
  };
}

function producerKnowledgeItem(
  entryId: string,
  sourceId: string,
  overrides: Partial<Omit<StrictEvidenceBundleInputV1, "item_digest">> = {},
): StrictEvidenceBundleInputV1 {
  const claim = {
    claim_id: `claim_${entryId}`,
    knowledge_source_type: "guideline",
    claim_type: "systemic_therapy_support",
    applicability_conditions: [],
    exclusion_conditions: [],
    required_predicates: [],
    region: "US",
    source_version: "v1",
    upstream_evidence_role: "can_drive_recommendation",
    planner_claim_role: "candidate_support",
    allowed_uses: ["candidate_generation", "recommendation_support"],
    canonical_citation: entryId === KNOWLEDGE_EVIDENCE_REF ? KNOWLEDGE_CLAIM_CITATION : `Producer guideline ${entryId} v1`,
  };
  const body = {
    entry_id: entryId,
    source_id: sourceId,
    source_type: "guideline" as const,
    trust_tier: "authoritative" as const,
    freshness: { freshness_sla: "P30D", as_of: "2026-07-08T00:00:00Z", storage_mode: "stored_snapshot" as const },
    privacy_class: "public" as const,
    evidence_role: "can_drive_recommendation" as const,
    representation: "structured" as const,
    region: "US" as const,
    validity: "active" as const,
    citation: { kind: "structured_entry" as const, namespace: "guideline", source_id: sourceId, entry_id: entryId, version: "v1" },
    content: JSON.stringify({ governed_clinical_claim: claim }),
    governance: {
      blocked: false,
      visibility: "model_safe" as const,
      verification_status: "not_applicable" as const,
      retraction_status: "not_applicable" as const,
      allowed_uses: ["context_reference" as const, "candidate_generation" as const, "recommendation_support" as const, "audit" as const],
      policy_status: "allowed" as const,
      policy_codes: ["governance_checked" as const],
    },
    ...structuredClone(overrides),
  };
  return { ...body, item_digest: computeKnowledgeContextItemDigestV1(body) } as StrictEvidenceBundleInputV1;
}

const LOCAL_PROTOCOL_CITATION = "Site protocol knowledge_ref_1 v1";

function producerLocalProtocolItem(): StrictEvidenceBundleInputV1 {
  const base = producerKnowledgeItem(KNOWLEDGE_EVIDENCE_REF, "local_protocol_source_1");
  const parsed = JSON.parse(base.content) as { governed_clinical_claim: Record<string, unknown> };
  parsed.governed_clinical_claim = {
    ...parsed.governed_clinical_claim,
    knowledge_source_type: "local_protocol",
    canonical_citation: LOCAL_PROTOCOL_CITATION,
  };
  return producerKnowledgeItem(KNOWLEDGE_EVIDENCE_REF, "local_protocol_source_1", {
    source_type: "structured_rule",
    content: JSON.stringify(parsed),
  });
}

function producerKnowledgeWithClaimCitation(entryId: string, sourceId: string, canonicalCitation: string, excluded = false) {
  const base = producerKnowledgeItem(entryId, sourceId);
  const parsed = JSON.parse(base.content) as { governed_clinical_claim: { canonical_citation: string } };
  parsed.governed_clinical_claim.canonical_citation = canonicalCitation;
  return producerKnowledgeItem(entryId, sourceId, {
    content: JSON.stringify(parsed),
    ...(excluded ? { governance: blockedKnowledgeGovernance() } : {}),
  });
}

function blockedKnowledgeGovernance(): StrictEvidenceBundleInputV1["governance"] {
  return {
    blocked: true,
    visibility: "model_safe",
    verification_status: "not_applicable",
    retraction_status: "not_applicable",
    allowed_uses: [],
    policy_status: "blocked",
    policy_codes: ["governance_checked"],
  };
}

function producerKnowledgeArtifact(items: readonly StrictEvidenceBundleInputV1[]): KnowledgeContextArtifactV1 {
  const body = {
    schema_version: "knowledge_context_artifact.v1" as const,
    producer: "pi-knowledge-warehouse" as const,
    issuer: "oncoloop-orchestrator" as const,
    audience: "pi-evidence" as const,
    scope: { kind: "single_tenant_case" as const, deployment_id: "dep_1", run_id: "run_1", case_id: PRODUCER_CASE_ID, stage: "cip" as const, snapshot_id: "snapshot_1" },
    policy_version: "knowledge_governance.v1" as const,
    governance_checked_at: "2026-07-08T00:00:00Z",
    governance_epoch: "epoch_1",
    retraction_policy_version: "retraction_policy.v1" as const,
    issued_at: "2026-07-08T00:00:00Z",
    expires_at: "2026-07-08T00:05:00Z",
    replay: { mode: "idempotent" as const, idempotency_key: `lane-c-${items.length}` },
    limits_policy: "knowledge_context_limits.v1" as const,
    items: [...items],
    warning_codes: [],
  };
  return {
    ...body,
    digest: computeKnowledgeContextArtifactDigestV1(body),
    authenticity: { mechanism: "hmac-sha256", key_id: "lane_c_test_key", mac: computeKnowledgeContextArtifactMacV1(body, "lane_c_test_key", "lane_c_test_secret") },
  };
}

async function producePersistedEvidence(input: {
  readonly events?: readonly ProducerCaseEvent[];
  readonly knowledge?: readonly StrictEvidenceBundleInputV1[];
  readonly query?: string;
} = {}) {
  const evidenceApi = await import(EVIDENCE_MODULE) as {
    readonly createInMemoryEvidenceBundleArtifactStoreV1: () => {
      readonly listRefsForTest: () => readonly string[];
      readonly resolve: (ref: string) => Promise<EvidenceBundleArtifactV1<EvidenceBundleContainerV2> | undefined>;
    };
    readonly createEvidenceTools: (options: Record<string, unknown>) => readonly ProducerTool[];
  };
  const events = [...(input.events ?? [producerCaseEvent()])];
  const store = evidenceApi.createInMemoryEvidenceBundleArtifactStoreV1();
  const caseStore = {
    async listCases() { return []; },
    async loadCase(caseId: string) { return { case_id: caseId, landmark_id: "landmark_1", summary: "lane-c", timeline: events, semantic_features: [] }; },
    async getTimeline() { return structuredClone(events); },
    async getSemanticFeatures() { return []; },
  };
  const knowledge = input.knowledge ? [...input.knowledge] : [];
  const tools = evidenceApi.createEvidenceTools({
    caseStore,
    source_authority: PRODUCER_SOURCE_AUTHORITY,
    evidenceBundleArtifactStore: store,
    ...(input.knowledge ? {
      knowledgeContextResolver: { async resolve() { return { ok: true, artifact: producerKnowledgeArtifact(knowledge) }; } },
      knowledgeContextRuntimeContext: { deployment_id: "dep_1", run_id: "run_1", case_id: PRODUCER_CASE_ID, stage: "cip", snapshot_id: "snapshot_1", policy_version: "knowledge_governance.v1", now: "2026-07-08T00:00:00Z" },
    } : {}),
  });
  const build = tools.find((tool) => tool.name === "pi_evidence.build_evidence_bundle");
  if (!build) throw new Error("pi_evidence.build_evidence_bundle_missing");
  const result = await build.execute("g018-lane-c-produce", {
    case_id: PRODUCER_CASE_ID,
    query: input.query ?? "medication evidence producer proof",
    policy_mode: "model_facing",
    ...(input.knowledge ? { knowledge_context_ref: KNOWLEDGE_CONTEXT_REF } : {}),
  });
  expect(result.details.status, JSON.stringify(result.details)).toBe("passed");
  const ref = result.details.evidence_bundle_ref;
  expect(typeof ref).toBe("string");
  const refs = store.listRefsForTest();
  expect(refs).toEqual([ref]);
  const artifact = await store.resolve(String(ref));
  expect(artifact).toBeDefined();
  if (!artifact) throw new Error("producer_persisted_readback_missing");
  expect(artifact.evidence_bundle_ref).toBe(ref);
  return { artifact };
}

function producerBinding(artifact: EvidenceBundleArtifactV1<EvidenceBundleContainerV2>): PlannerRunBindingV1 {
  return {
    ...binding,
    case_id: PRODUCER_CASE_ID,
    evidence_bundle_id: artifact.evidence_bundle_id,
    evidence_bundle_digest: artifact.evidence_bundle_digest,
  };
}

function resolveProducerArtifact(artifact: EvidenceBundleArtifactV1<EvidenceBundleContainerV2>) {
  const localBinding = producerBinding(artifact);
  const resolution = deriveResolvedEvidenceBundleV1({
    binding: localBinding,
    artifact,
    requested_evidence_bundle_ref: artifact.evidence_bundle_ref,
    resolved_at: PRODUCER_RESOLVED_AT,
    resolver_id: "lane_c_persisted_store.v1",
  });
  return assertResolvedEvidenceBundleV1({ resolution, binding: localBinding, evidence_bundle_ref: artifact.evidence_bundle_ref, required_allowed_use: "recommendation_support" });
}

const HISTORICAL_LEGACY_ARTIFACT = Object.freeze({
  schema_version: "evidence_bundle_artifact.v1",
  evidence_bundle_id: "evidence_bundle_v1_3ca67191bc587134d5771c621bb9623b",
  evidence_bundle_ref: "evbundle_v1_3ca67191bc587134d5771c621bb9623b79dad0b9873",
  evidence_bundle_digest: "sha256:3ca67191bc587134d5771c621bb9623b79dad0b98730d287c4a142709e25b595",
  bundle: { items: [], excluded_items: [] },
  digest_domain: {
    domain: "evidence_bundle",
    schema_version: "evidence_bundle_artifact.v1",
    canonicalization: "oncoloop_canonical_json.v1",
    digest_algorithm: "sha-256",
    excluded_fields: ["evidence_bundle_id", "evidence_bundle_ref", "evidence_bundle_digest", "evidence_bundle_artifact", "resolver_attestation"],
  },
  resolver_attestation: {
    resolved_by: "trusted_host",
    evidence_bundle_ref: "evbundle_v1_3ca67191bc587134d5771c621bb9623b79dad0b9873",
    evidence_bundle_digest: "sha256:3ca67191bc587134d5771c621bb9623b79dad0b98730d287c4a142709e25b595",
  },
});

function resolve(bundle = resolvedEvidenceBundleFixture()) {
  return assertResolvedEvidenceBundleV1({ resolution: bundle, binding, evidence_bundle_ref: evidenceArtifact.evidence_bundle_ref, required_allowed_use: "recommendation_support" });
}

async function localProtocolCoreSubject(): Promise<{
  readonly args: typeof verifyCoreArgs;
  readonly current: ReturnType<typeof candidatePackageFixture>;
  readonly localBinding: PlannerRunBindingV1;
  readonly options: ReturnType<typeof coreOptionsFixture>;
  readonly resolvedEvidence: ResolvedEvidenceBundleV1;
}> {
  const { artifact } = await producePersistedEvidence({ knowledge: [producerLocalProtocolItem()] });
  const localBinding = producerBinding(artifact);
  const resolvedEvidence = resolveProducerArtifact(artifact);
  const base = candidatePackageFixture();
  const sourceCandidate = base.candidates[0]!;
  const current = restampCandidatePackage({
    ...base,
    binding: localBinding,
    snapshot_digest: localBinding.snapshot_digest,
    evidence_bundle_digest: localBinding.evidence_bundle_digest,
    candidates: [{
      ...sourceCandidate,
      action: {
        ...sourceCandidate.action!,
        indication: {
          ...sourceCandidate.action!.indication!,
          source_evidence_refs: [PRODUCER_DERIVED_ALIAS],
        },
      },
      patient_evidence_refs: [PRODUCER_DERIVED_ALIAS],
      knowledge_supports: [{
        ...sourceCandidate.knowledge_supports[0]!,
        source_type: "local_protocol",
        canonical_citation: LOCAL_PROTOCOL_CITATION,
      }],
    }],
  });
  const args = {
    ...verifyCoreArgs,
    binding: localBinding,
    candidate_package_digest: current.package_digest,
    evidence_bundle_ref: artifact.evidence_bundle_ref,
  };
  const options = coreOptionsFixture({
    candidatePackage: current,
    sourcePackage: current,
    resolvedEvidenceBundle: resolvedEvidence,
  });
  return { args, current, localBinding, options, resolvedEvidence };
}

function mutateNormalized(mutator: (bundle: ResolvedEvidenceBundleV1) => void): ResolvedEvidenceBundleV1 {
  const value = structuredClone(resolvedEvidenceBundleFixture());
  mutator(value);
  return value;
}

function evidenceBundleAt(asOf: string, evaluatedAt: string, freshnessSla = "P30D") {
  const original = structuredClone(BASE_EVIDENCE_ITEMS[0]);
  const body = { ...original, freshness: { ...original.freshness, as_of: asOf, freshness_sla: freshnessSla } };
  const item = { ...body, item_digest: computeKnowledgeContextItemDigestV1(body) };
  const artifact = evidenceArtifactV2(evidenceContainerV2({ knowledgeIncluded: [item] }));
  const localBinding = { ...binding, evidence_bundle_id: artifact.evidence_bundle_id, evidence_bundle_digest: artifact.evidence_bundle_digest };
  return {
    artifact,
    binding: localBinding,
    resolution: deriveResolvedEvidenceBundleV1({
      binding: localBinding,
      artifact,
      requested_evidence_bundle_ref: artifact.evidence_bundle_ref,
      resolved_at: evaluatedAt,
      resolver_id: "fixture",
    }),
  };
}

describe("Stage A canonical evidence provenance and site policy", () => {
  it("FV-EVIDENCE-POLICY-001 accepts canonical allowed active fresh evidence", () => {
    const bundle = resolve();
    expect(assertAllowedRecommendationEvidenceRefV1(bundle, PATIENT_EVIDENCE_REF).category).toBe("case_event");
    expect(assertAllowedRecommendationEvidenceRefV1(bundle, KNOWLEDGE_EVIDENCE_REF).status).toMatchObject({ validity: "active", freshness: "fresh", policy: "allowed" });
  });

  it("FV-EVIDENCE-POLICY-002 rejects unknown evidence refs", () => {
    expect(() => assertAllowedRecommendationEvidenceRefV1(resolve(), "unknown_ref")).toThrow("evidence_ref_unresolved");
  });

  it("FV-EVIDENCE-POLICY-003 rejects excluded item and citation aliases", () => {
    const item = structuredClone(BASE_EVIDENCE_ITEMS[0]);
    const artifact = evidenceArtifactV2(evidenceContainerV2({ knowledgeIncluded: [], knowledgeExcluded: [item] }));
    const localBinding = { ...binding, evidence_bundle_id: artifact.evidence_bundle_id, evidence_bundle_digest: artifact.evidence_bundle_digest };
    const derived = deriveResolvedEvidenceBundleV1({ binding: localBinding, artifact, requested_evidence_bundle_ref: artifact.evidence_bundle_ref, resolved_at: "2026-07-08T00:00:00Z", resolver_id: "fixture" });
    const accepted = assertResolvedEvidenceBundleV1({ resolution: derived, binding: localBinding, evidence_bundle_ref: artifact.evidence_bundle_ref, required_allowed_use: "recommendation_support" });
    expect(() => assertAllowedRecommendationEvidenceRefV1(accepted, KNOWLEDGE_EVIDENCE_REF)).toThrow("blocked_evidence_ref_rejected");
    expect(() => assertAllowedRecommendationEvidenceRefV1(accepted, accepted.normalized.excluded_items[0]!.canonical_citation)).toThrow("blocked_evidence_ref_rejected");
  });

  it.each(["superseded", "retracted", "withdrawn", "blocked", "provisional"] as const)("FV-EVIDENCE-POLICY-004 rejects %s normalized validity", (validity) => {
    const bundle = resolve();
    const hostile = structuredClone(bundle);
    (hostile.normalized.items.find((item) => item.evidence_ref === KNOWLEDGE_EVIDENCE_REF)!.status as { validity: string }).validity = validity;
    expect(() => assertAllowedRecommendationEvidenceRefV1(hostile, KNOWLEDGE_EVIDENCE_REF)).toThrow("blocked_evidence_ref_rejected");
  });

  it.each(["stale", "unknown"] as const)("FV-EVIDENCE-POLICY-005 rejects %s freshness", (freshness) => {
    const hostile = structuredClone(resolve());
    (hostile.normalized.items.find((item) => item.evidence_ref === KNOWLEDGE_EVIDENCE_REF)!.status as { freshness: string }).freshness = freshness;
    expect(() => assertAllowedRecommendationEvidenceRefV1(hostile, KNOWLEDGE_EVIDENCE_REF)).toThrow("blocked_evidence_ref_rejected");
  });

  it.each([
    ["equal boundary", "2026-07-08T00:00:00Z", "2026-07-08T00:00:00Z", "P30D", "fresh", true],
    ["inside SLA", "2026-07-01T00:00:00Z", "2026-07-30T23:59:59Z", "P30D", "fresh", true],
    ["SLA boundary", "2026-07-01T00:00:00Z", "2026-07-31T00:00:00Z", "P30D", "fresh", true],
    ["outside SLA", "2026-07-01T00:00:00Z", "2026-07-31T00:00:01Z", "P30D", "stale", false],
    ["fractional-second SLA boundary", "2026-07-01T00:00:00.000Z", "2026-07-01T00:00:00.500Z", "PT0.5S", "fresh", true],
    ["outside fractional-second SLA", "2026-07-01T00:00:00.000Z", "2026-07-01T00:00:00.501Z", "PT0.5S", "stale", false],
    ["sub-millisecond SLA fails closed", "2026-07-01T00:00:00.000Z", "2026-07-01T00:00:00.000Z", "PT0.0005S", "unknown", false],
    ["near-millisecond SLA fails closed without numeric rounding", "2026-07-01T00:00:00.000Z", "2026-07-01T00:00:00.001Z", "PT0.00099999999999999999S", "unknown", false],
    ["sub-millisecond timestamp fails closed", "2026-07-01T00:00:00.000Z", "2026-07-01T00:00:00.0009Z", "PT0.001S", "unknown", false],
    ["future as_of", "2026-07-08T00:00:01Z", "2026-07-08T00:00:00Z", "P30D", "unknown", false],
  ] as const)("FV-EVIDENCE-POLICY-005 canonical timestamp window: %s", (_label, asOf, evaluatedAt, sla, expectedFreshness, accepted) => {
    const fixture = evidenceBundleAt(asOf, evaluatedAt, sla);
    const resolved = assertResolvedEvidenceBundleV1({
      resolution: fixture.resolution,
      binding: fixture.binding,
      evidence_bundle_ref: fixture.artifact.evidence_bundle_ref,
      required_allowed_use: "recommendation_support",
    });
    expect(resolved.normalized.items.find((item) => item.category === "knowledge")!.status.freshness).toBe(expectedFreshness);
    if (accepted) {
      expect(assertAllowedRecommendationEvidenceRefV1(resolved, KNOWLEDGE_EVIDENCE_REF).status.freshness).toBe("fresh");
    } else {
      expect(() => assertAllowedRecommendationEvidenceRefV1(resolved, KNOWLEDGE_EVIDENCE_REF)).toThrow("blocked_evidence_ref_rejected");
    }
  });

  it("FV-EVIDENCE-POLICY-005 invalid timestamps fail closed", () => {
    expect(() => evidenceBundleAt("not-a-timestamp", "2026-07-08T00:00:00Z")).toThrow(/evidence_bundle_container_v2_invalid/);

    const invalidEvaluatedAt = evidenceBundleAt("2026-07-08T00:00:00Z", "not-a-timestamp");
    expect(invalidEvaluatedAt.resolution.normalized.items.find((item) => item.category === "knowledge")!.status.freshness).toBe("unknown");
    expect(() => assertResolvedEvidenceBundleV1({
      resolution: invalidEvaluatedAt.resolution,
      binding: invalidEvaluatedAt.binding,
      evidence_bundle_ref: invalidEvaluatedAt.artifact.evidence_bundle_ref,
      required_allowed_use: "recommendation_support",
    })).toThrow(/resolver_attestation_invalid/);
  });

  it("FV-EVIDENCE-POLICY-006 requires literal recommendation_support", () => {
    const hostile = structuredClone(resolve());
    (hostile.normalized.items.find((item) => item.evidence_ref === KNOWLEDGE_EVIDENCE_REF) as unknown as { allowed_uses: string[] }).allowed_uses = ["recommendation-support"];
    expect(() => assertAllowedRecommendationEvidenceRefV1(hostile, KNOWLEDGE_EVIDENCE_REF)).toThrow("blocked_evidence_ref_rejected");
  });

  it("FV-EVIDENCE-POLICY-007 rejects candidate-controlled source_type before site-policy resolution", async () => {
    const base = candidatePackageFixture();
    const candidate = { ...base.candidates[0]!, knowledge_supports: [{ ...base.candidates[0]!.knowledge_supports[0]!, source_type: "local_protocol" as const }] };
    const current = restampCandidatePackage({ ...base, candidates: [candidate] });
    let sitePolicyCalls = 0;
    const spoofed = await verifyFinalVerifierCoreV1({ ...verifyCoreArgs, candidate_package_digest: current.package_digest }, {
      ...coreOptionsFixture({ candidatePackage: current, sourcePackage: current }),
      sitePolicy: { site_id: "site_1", policy_id: "protocol_1", policy_version: "v1" },
      sitePolicyAttestationResolver: {
        resolveSitePolicyAttestationV1: () => {
          sitePolicyCalls += 1;
          throw new Error("candidate_source_type_must_not_reach_site_policy");
        },
      },
    });
    expect(spoofed.reason_codes).toContain("governed_claim_source_type_mismatch");
    expect(sitePolicyCalls).toBe(0);
  });

  it("FV-EVIDENCE-POLICY-007 genuine local_protocol requires and accepts trusted site policy attestation", async () => {
    const subject = await localProtocolCoreSubject();
    const missing = await verifyFinalVerifierCoreV1(subject.args, subject.options);
    expect(missing.reason_codes).toContain("site_policy_attestation_missing");

    const item = assertAllowedRecommendationEvidenceRefV1(subject.resolvedEvidence, KNOWLEDGE_EVIDENCE_REF);
    const positive = await verifyFinalVerifierCoreV1(subject.args, {
      ...subject.options,
      sitePolicy: { site_id: "site_1", policy_id: "protocol_1", policy_version: "v1" },
      sitePolicyAttestationResolver: {
        resolveSitePolicyAttestationV1: () => ({
          schema_version: "site_policy_attestation.v1",
          site_id: "site_1", policy_id: "protocol_1", policy_version: "v1",
          evidence_bundle_ref: subject.args.evidence_bundle_ref,
          evidence_bundle_digest: subject.localBinding.evidence_bundle_digest,
          evidence_ref: item.evidence_ref,
          source_id: item.source_id!, source_digest: item.source_digest,
          effective_from: "2026-07-01T00:00:00Z", effective_until: "2026-08-01T00:00:00Z",
          allowed_uses: ["recommendation_support"], status: "active",
          resolver_attestation: { resolved_by: "trusted_host", resolver_id: "site-policy.v1", requested_site_id: "site_1", requested_policy_id: "protocol_1", requested_evidence_ref: item.evidence_ref, requested_source_id: item.source_id!, requested_source_digest: item.source_digest, resolved_at: "2026-07-08T00:00:00Z" },
        }),
      },
    });
    expect(positive.reason_codes).toEqual([]);
    expect(positive.display_allowed).toBe(true);
    expect(positive.display_candidate_ids).toEqual(["candidate_1"]);
  });

  it("FV-EVIDENCE-POLICY-008 rejects untrusted/mismatched site policy", async () => {
    const subject = await localProtocolCoreSubject();
    const artifact = await verifyFinalVerifierCoreV1(subject.args, {
      ...subject.options,
      sitePolicy: { site_id: "site_1", policy_id: "protocol_1", policy_version: "v1" },
      sitePolicyAttestationResolver: { resolveSitePolicyAttestationV1: () => { throw new Error("untrusted"); } },
    });
    expect(artifact.reason_codes).toContain("site_policy_attestation_invalid");
  });

  it("FV-EVIDENCE-POLICY-008 rejects a guideline candidate projected from genuine local-protocol evidence", async () => {
    const subject = await localProtocolCoreSubject();
    const candidate = structuredClone(subject.current.candidates[0]!);
    (candidate.knowledge_supports as unknown as Array<{ source_type: string }>)[0]!.source_type = "guideline";
    expect(() => validateCandidateEvidenceCategoriesV1(candidate, subject.resolvedEvidence)).toThrow("governed_claim_source_type_mismatch");
  });

  it("FV-EVIDENCE-POLICY-009 caller normalized metadata cannot substitute for artifact derivation", () => {
    const hostile = mutateNormalized((bundle) => { (bundle.normalized.items[0]!.status as { freshness: string }).freshness = "stale"; });
    expect(() => assertResolvedEvidenceBundleV1({ resolution: hostile, binding, evidence_bundle_ref: evidenceArtifact.evidence_bundle_ref, required_allowed_use: "recommendation_support" })).toThrow("evidence_normalized_rows_not_derived");
  });

  it("FV-EVIDENCE-POLICY-010 rejects source/current evidence projection mutation", async () => {
    const source = candidatePackageFixture();
    const candidate = { ...source.candidates[0]!, patient_evidence_refs: ["patient_ref_1", "knowledge_ref_1"] };
    const current = restampCandidatePackage({ ...source, candidates: [candidate] });
    const artifact = await verifyFinalVerifierCoreV1({ ...verifyCoreArgs, candidate_package_digest: current.package_digest }, coreOptionsFixture({ candidatePackage: current, sourcePackage: source }));
    expect(artifact.reason_codes).toContain("candidate_package_lineage_provenance_unverifiable");
  });

  it("rejects invalid strict item digest without restamping the persisted outer artifact", async () => {
    const { artifact } = await producePersistedEvidence({ knowledge: [producerKnowledgeItem(KNOWLEDGE_EVIDENCE_REF, "knowledge_source_1")] });
    const invalid = structuredClone(artifact);
    const item = invalid.bundle.canonical.knowledge.included[0]!;
    (item as { content: string }).content = "tampered after persisted readback";
    expect(() => resolveProducerArtifact(invalid)).toThrow("evidence_bundle_artifact_invalid");
    expect(computeKnowledgeContextItemDigestV1(item).value).not.toBe(item.item_digest.value);
    expect(sha256DigestCanonicalJsonV1(producerBinding(artifact))).toMatch(/^sha256:/);
  });
});

describe("G018 V2 evidence consumer migration and aliases", () => {
  it("G018-MIGRATION-001 rejects a frozen immutable historical legacy artifact with producer rerun reason", () => {
    const artifact = HISTORICAL_LEGACY_ARTIFACT as unknown as EvidenceBundleArtifactV1<EvidenceBundleContainerV2>;
    const localBinding = producerBinding(artifact);
    expect(() => deriveResolvedEvidenceBundleV1({
      binding: localBinding,
      artifact,
      requested_evidence_bundle_ref: artifact.evidence_bundle_ref,
      resolved_at: PRODUCER_RESOLVED_AT,
      resolver_id: "historical_fixture.v1",
    })).toThrow("evidence_bundle_producer_rerun_required");
    expect(Object.isFrozen(HISTORICAL_LEGACY_ARTIFACT)).toBe(true);
  });

  it("G018-ALIAS-000 accepts exact V2 and derives category-safe aliases from persisted producer readback", async () => {
    const knowledge = producerKnowledgeItem(KNOWLEDGE_EVIDENCE_REF, "knowledge_source_1");
    const { artifact } = await producePersistedEvidence({ knowledge: [knowledge] });
    const resolved = resolveProducerArtifact(artifact);
    expect(assertAllowedPatientEvidenceRefV1(resolved, PRODUCER_DERIVED_ALIAS).category).toBe("case_event");
    expect(assertAllowedKnowledgeEvidenceRefV1(resolved, KNOWLEDGE_EVIDENCE_REF).category).toBe("knowledge");
    expect(assertAllowedKnowledgeEvidenceRefV1(resolved, KNOWLEDGE_CLAIM_CITATION).evidence_ref).toBe(KNOWLEDGE_EVIDENCE_REF);
  });

  it("G018-ALIAS-006 preserves raw legacy citation and exact derived composite without canonical-ID substitution", async () => {
    const { artifact } = await producePersistedEvidence();
    const legacy = artifact.bundle.items.find((item) => item.source_type === "case_event");
    const row = artifact.bundle.canonical.case_events.included[0]!;
    expect(legacy?.citation).toBe(PRODUCER_LEGACY_CITATION);
    expect(row.source_authority).toBe(PRODUCER_SOURCE_AUTHORITY);
    expect(row.canonical_citation).toBe(PRODUCER_DERIVED_ALIAS);
    expect(row.canonical_citation.endsWith(PRODUCER_LEGACY_CITATION)).toBe(true);
    expect(row.canonical_citation).not.toBe(PRODUCER_LEGACY_CITATION);

    const resolved = resolveProducerArtifact(artifact);
    for (const alias of [PRODUCER_EVENT_REF, PRODUCER_LEGACY_CITATION, row.canonical_id, `case_event/${PRODUCER_SOURCE_AUTHORITY}/${row.canonical_id}`]) {
      expect(() => assertAllowedPatientEvidenceRefV1(resolved, alias)).toThrow("evidence_ref_unresolved");
    }
  });

  it.each([
    ["wrong case", "case_event/ehr_authoritative/case:case_2/event_1"],
    ["wrong authority", "case_event/other/case:case_1/event_1"],
  ])("G018-ALIAS-004 rejects %s patient alias", async (_label, alias) => {
    const { artifact } = await producePersistedEvidence();
    expect(() => assertAllowedPatientEvidenceRefV1(resolveProducerArtifact(artifact), alias)).toThrow("evidence_ref_unresolved");
  });

  it("G018-ALIAS-001 rejects an independently persisted included knowledge collision", async () => {
    const { artifact } = await producePersistedEvidence({ knowledge: [
      producerKnowledgeItem("knowledge_a", "shared_alias"),
      producerKnowledgeItem("knowledge_b", "shared_alias"),
    ] });
    expect(() => resolveProducerArtifact(artifact)).toThrow("evidence_alias_collision");
  });

  it("G018-ALIAS-002 rejects an independently persisted excluded knowledge collision", async () => {
    const blocked = blockedKnowledgeGovernance();
    const { artifact } = await producePersistedEvidence({ knowledge: [
      producerKnowledgeItem("knowledge_control", "control_alias"),
      producerKnowledgeItem("knowledge_a", "shared_excluded_alias", { governance: blocked }),
      producerKnowledgeItem("knowledge_b", "shared_excluded_alias", { governance: blocked }),
    ] });
    expect(() => resolveProducerArtifact(artifact)).toThrow("evidence_alias_collision");
  });

  it("G018-ALIAS-002B rejects an independently persisted included-to-excluded knowledge alias collision", async () => {
    const blocked = blockedKnowledgeGovernance();
    const { artifact } = await producePersistedEvidence({ knowledge: [
      producerKnowledgeItem("knowledge_allowed", "shared_branch_alias"),
      producerKnowledgeItem("knowledge_excluded", "shared_branch_alias", { governance: blocked }),
    ] });
    expect(() => resolveProducerArtifact(artifact)).toThrow("evidence_alias_collision");
  });

  it.each(["included", "excluded"] as const)("G018-ALIAS-003 rejects an independently persisted %s cross-category collision", async (disposition) => {
    const colliding = producerKnowledgeWithClaimCitation("knowledge_case_collision", "knowledge_case_source", PRODUCER_DERIVED_ALIAS, disposition === "excluded");
    const knowledge = disposition === "excluded"
      ? [producerKnowledgeItem("knowledge_control", "control_alias"), colliding]
      : [colliding];
    const { artifact } = await producePersistedEvidence({ knowledge });
    expect(() => resolveProducerArtifact(artifact)).toThrow("evidence_alias_collision");
  });

  it("G018-ALIAS-007 rejects duplicate case aliases at the real producer boundary before persistence", async () => {
    const duplicate = producerCaseEvent();
    await expect(producePersistedEvidence({ events: [duplicate, duplicate] })).rejects.toThrow("evidence_bundle_container_v2_invalid");
  });

  it.each([
    ["parse", "{"],
    ["validation", JSON.stringify({ governed_clinical_claim: { claim_id: "only" } })],
  ])("G018-ALIAS-005 rejects governed claim %s failure from independently persisted producer input", async (_label, content) => {
    const hostile = producerKnowledgeItem("claim_hostile", "claim_source", { content });
    const { artifact } = await producePersistedEvidence({ knowledge: [hostile] });
    expect(() => resolveProducerArtifact(artifact)).toThrow("governed_claim_invalid");
  });

  it("accepts the fixed internal guideline fixture prose as context-only evidence", async () => {
    const fixture = producerKnowledgeItem("kw_guideline_fixture_001", "source_kw_guideline_fixture_001", {
      trust_tier: "local_fixture",
      citation: {
        kind: "governed_fixture",
        fixture_id: "source_kw_guideline_fixture_001",
        entry_id: "kw_guideline_fixture_001",
        fixture_version: "v1",
      },
      content: "Guideline claim fixture for oncology (US)",
    });
    const { artifact } = await producePersistedEvidence({ knowledge: [fixture] });
    const resolved = resolveProducerArtifact(artifact);
    const item = resolved.normalized.items.find((row) => row.entry_id === "kw_guideline_fixture_001");

    expect(item).toMatchObject({
      status: { policy: "downgraded" },
      allowed_uses: expect.not.arrayContaining(["recommendation_support"]),
      exclusion_markers: expect.arrayContaining(["policy_downgraded"]),
    });
  });

  it("G018-ALIAS-005 rejects governed claim caller citation mismatch after persisted derivation", async () => {
    const mismatch = producerKnowledgeItem(KNOWLEDGE_EVIDENCE_REF, "knowledge_source_1");
    const { artifact } = await producePersistedEvidence({ knowledge: [mismatch] });
    const candidate = structuredClone(candidatePackageFixture().candidates[0]!);
    (candidate as unknown as { patient_evidence_refs: string[] }).patient_evidence_refs = [];
    (candidate.action!.indication as unknown as { source_evidence_refs: string[] }).source_evidence_refs = [];
    (candidate as unknown as { knowledge_supports: typeof candidate.knowledge_supports }).knowledge_supports = [{ ...candidate.knowledge_supports[0]!, evidence_ref: KNOWLEDGE_EVIDENCE_REF, canonical_citation: "caller mismatch" }];
    expect(() => validateCandidateEvidenceCategoriesV1(candidate, resolveProducerArtifact(artifact))).toThrow("governed_claim_citation_mismatch");
  });

  it("G018-NORESTAMP-001 rejects one post-readback body mutation at the outer artifact boundary", async () => {
    const { artifact } = await producePersistedEvidence();
    const mutated = structuredClone(artifact);
    (mutated.bundle as { query: string }).query = "single post-readback mutation without restamp";
    expect(() => resolveProducerArtifact(mutated)).toThrow("evidence_bundle_artifact_invalid");
  });

  it.each([
    ["outer digest", (artifact: EvidenceBundleArtifactV1<EvidenceBundleContainerV2>) => { (artifact as unknown as { evidence_bundle_digest: string }).evidence_bundle_digest = `sha256:${"0".repeat(64)}`; }],
    ["outer domain", (artifact: EvidenceBundleArtifactV1<EvidenceBundleContainerV2>) => { (artifact as unknown as { digest_domain: { domain: string } }).digest_domain.domain = "wrong"; }],
  ])("G018-NORESTAMP-002 rejects %s mutation before projection or alias lookup", async (_label, mutate) => {
    const { artifact } = await producePersistedEvidence();
    const mutated = structuredClone(artifact);
    mutate(mutated);
    expect(() => resolveProducerArtifact(mutated)).toThrow("evidence_bundle_artifact_invalid");
  });
});

describe("G018 category, case policy, and indication subset", () => {
  function patientOnlyCandidate(patientRefs: readonly string[], indicationRefs: readonly string[] = patientRefs): PlannerCandidateV1 {
    const candidate = structuredClone(candidatePackageFixture().candidates[0]!);
    (candidate as unknown as { patient_evidence_refs: readonly string[] }).patient_evidence_refs = patientRefs;
    (candidate as unknown as { knowledge_supports: readonly [] }).knowledge_supports = [];
    (candidate.action!.indication as unknown as { source_evidence_refs: readonly string[] }).source_evidence_refs = indicationRefs;
    return candidate;
  }

  it("G018-CASE-POLICY-001 proves producer-included case rows carry literal recommendation support", async () => {
    const { artifact } = await producePersistedEvidence();
    const row = artifact.bundle.canonical.case_events.included[0]!;
    expect(row.allowed_uses).toEqual({ schema_version: "case_event_allowed_uses.v1", values: ["patient_context", "recommendation_support"] });
    expect(assertAllowedPatientEvidenceRefV1(resolveProducerArtifact(artifact), row.canonical_citation).evidence_ref).toBe(row.canonical_citation);
  });

  it("G018-CASE-POLICY-002 rejects future/post-landmark included patient evidence", async () => {
    const { artifact } = await producePersistedEvidence({ events: [producerCaseEvent({ relative_time: "PT1S", seconds_from_landmark: 1 })] });
    expect(() => assertAllowedPatientEvidenceRefV1(resolveProducerArtifact(artifact), PRODUCER_DERIVED_ALIAS)).toThrow("blocked_evidence_ref_rejected");
  });

  it.each([
    ["report-only", producerCaseEvent({ event_ref: "event_report", domain: "diagnosis", domain_decision: "report_only", model_facing_allowed: false, report_only: true })],
    ["audit-only", producerCaseEvent({ event_ref: "event_audit", domain: "lab", domain_decision: "staging_only_candidate", model_facing_allowed: false })],
  ])("G018-CASE-POLICY-003 rejects an independently persisted %s excluded case row", async (_label, event) => {
    const { artifact } = await producePersistedEvidence({ events: [event] });
    const row = artifact.bundle.canonical.case_events.excluded[0]!;
    expect(() => assertAllowedPatientEvidenceRefV1(resolveProducerArtifact(artifact), row.canonical_citation)).toThrow("blocked_evidence_ref_rejected");
  });

  it("G018-CATEGORY-001 rejects cross-category refs", async () => {
    const knowledge = producerKnowledgeItem(KNOWLEDGE_EVIDENCE_REF, "knowledge_source_1");
    const { artifact } = await producePersistedEvidence({ knowledge: [knowledge] });
    const resolved = resolveProducerArtifact(artifact);
    expect(() => assertAllowedPatientEvidenceRefV1(resolved, KNOWLEDGE_EVIDENCE_REF)).toThrow("evidence_ref_category_mismatch");
    expect(() => assertAllowedKnowledgeEvidenceRefV1(resolved, PRODUCER_DERIVED_ALIAS)).toThrow("evidence_ref_category_mismatch");
  });

  it.each([
    ["indication-only", ["unproven_alias"]],
    ["bare", [PRODUCER_EVENT_REF]],
    ["new authority", ["case_event/other/case:case_1/event_1"]],
  ])("G018-CATEGORY-002 rejects %s escalation", async (_label, refs) => {
    const { artifact } = await producePersistedEvidence();
    const candidate = patientOnlyCandidate([PRODUCER_DERIVED_ALIAS], refs);
    expect(() => validateCandidateEvidenceCategoriesV1(candidate, resolveProducerArtifact(artifact))).toThrow(/indication_evidence_not_proven|evidence_ref_unresolved/);
  });

  it("G018-CATEGORY-003 rejects indication cross-category escalation through patient refs", async () => {
    const knowledge = producerKnowledgeItem(KNOWLEDGE_EVIDENCE_REF, "knowledge_source_1");
    const { artifact } = await producePersistedEvidence({ knowledge: [knowledge] });
    const candidate = patientOnlyCandidate([KNOWLEDGE_EVIDENCE_REF], [KNOWLEDGE_EVIDENCE_REF]);
    expect(() => validateCandidateEvidenceCategoriesV1(candidate, resolveProducerArtifact(artifact))).toThrow("evidence_ref_category_mismatch");
  });

  it("G018-CASE-POLICY-004 excluded indication evidence cannot escalate", async () => {
    const event = producerCaseEvent({ event_ref: "event_excluded_indication", domain: "diagnosis", domain_decision: "report_only", model_facing_allowed: false, report_only: true });
    const { artifact } = await producePersistedEvidence({ events: [event] });
    const excludedAlias = artifact.bundle.canonical.case_events.excluded[0]!.canonical_citation;
    const candidate = patientOnlyCandidate([excludedAlias], [excludedAlias]);
    expect(() => validateCandidateEvidenceCategoriesV1(candidate, resolveProducerArtifact(artifact))).toThrow("blocked_evidence_ref_rejected");
  });

  it("G018-CATEGORY-004 accepts indication as a proven candidate patient subset", async () => {
    const { artifact } = await producePersistedEvidence();
    const candidate = patientOnlyCandidate([PRODUCER_DERIVED_ALIAS], [PRODUCER_DERIVED_ALIAS]);
    expect(() => validateCandidateEvidenceCategoriesV1(candidate, resolveProducerArtifact(artifact))).not.toThrow();
  });

  it("G018-CATEGORY-005 accepts an indication alias for the same proven knowledge item", async () => {
    const knowledge = producerKnowledgeItem(KNOWLEDGE_EVIDENCE_REF, "knowledge_source_1");
    const { artifact } = await producePersistedEvidence({ knowledge: [knowledge] });
    const candidate = structuredClone(candidatePackageFixture().candidates[0]!);
    (candidate as unknown as { patient_evidence_refs: readonly string[] }).patient_evidence_refs = [];
    (candidate.action!.indication as unknown as { source_evidence_refs: readonly string[] }).source_evidence_refs = [KNOWLEDGE_CLAIM_CITATION];

    expect(() => validateCandidateEvidenceCategoriesV1(candidate, resolveProducerArtifact(artifact))).not.toThrow();
  });
});

describe("G018 durable no-restamp consumer source proof", () => {
  it("G018-NORESTAMP-003 requires producer rerun for legacy input and rejects post-readback tampering", async () => {
    const legacy = HISTORICAL_LEGACY_ARTIFACT as unknown as EvidenceBundleArtifactV1<EvidenceBundleContainerV2>;
    expect(() => deriveResolvedEvidenceBundleV1({
      binding: producerBinding(legacy),
      artifact: legacy,
      requested_evidence_bundle_ref: legacy.evidence_bundle_ref,
      resolved_at: PRODUCER_RESOLVED_AT,
      resolver_id: "no_restamp_consumer.v1",
    })).toThrow("evidence_bundle_producer_rerun_required");

    const { artifact } = await producePersistedEvidence();
    const tampered = structuredClone(artifact);
    (tampered.bundle as { query: string }).query = "caller mutation after trusted readback";
    expect(() => resolveProducerArtifact(tampered)).toThrow("evidence_bundle_artifact_invalid");
  });

  it("G018-NORESTAMP-004 binds exact raw citation, derived alias, and canonical-ID rejection rules", async () => {
    const { artifact } = await producePersistedEvidence();
    const row = artifact.bundle.canonical.case_events.included[0]!;
    const rawCitation = `case:${row.case_id}/${row.event_ref}`;
    const derivedAlias = `case_event/${row.source_authority}/${rawCitation}`;
    expect(artifact.bundle.items[row.legacy_index]!.citation).toBe(rawCitation);
    expect(row.canonical_citation).toBe(derivedAlias);
    expect(rawCitation).not.toBe(derivedAlias);
    const resolved = resolveProducerArtifact(artifact);
    expect(assertAllowedPatientEvidenceRefV1(resolved, derivedAlias).evidence_ref).toBe(derivedAlias);
    expect(() => assertAllowedPatientEvidenceRefV1(resolved, rawCitation)).toThrow("evidence_ref_unresolved");
    expect(() => assertAllowedPatientEvidenceRefV1(resolved, row.canonical_id)).toThrow("evidence_ref_unresolved");
  });
});
