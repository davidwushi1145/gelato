import { describe, expect, it } from "vitest";
import { FINAL_VERIFICATION_RESULT_SCHEMA_VERSION_V1 } from "@gelato/schemas";
import {
  buildFinalVerificationArtifact,
  createInMemoryFinalVerificationStore,
  deriveResolvedEvidenceBundleV1,
  deriveFinalVerificationArtifactIdentityV1,
  finalVerificationArtifactSemanticDraftV1,
  verifyFinalVerifierCoreV1,
  type FinalVerificationArtifactV1,
  type FinalVerificationStoreV1,
} from "../src/core.ts";
import {
  buildFinalVerifierPackageV1,
  createInMemoryFinalVerifierPackageStore,
  type FinalVerifierPackageBuilderOptionsV1,
  type FinalVerifierPackageStoreV1,
} from "../src/package-builder.ts";
import type { FinalVerifierAuditEventV1, FinalVerifierStableErrorCategory } from "../src/types.ts";
import {
  binding,
  candidateDigest,
  candidatePackageFixture,
  coreOptionsFixture,
  digest,
  evidenceArtifactV2,
  evidenceContainerV2,
  KNOWLEDGE_CLAIM_CITATION,
  KNOWLEDGE_EVIDENCE_REF,
  lineageResolutionFixture,
  restampCandidatePackage,
  strictEvidenceItem,
  verifyCoreArgs,
} from "./fixtures.ts";

const SECRET = "SECRET_TOKEN_patient_Jane_Doe";

function auditHarness() {
  const events: FinalVerifierAuditEventV1[] = [];
  return {
    events,
    audit: { correlation_id: "audit-fv-err-001", sink: (event: FinalVerifierAuditEventV1) => { events.push(event); } },
  };
}

function expectCategory(value: { readonly reason_codes?: readonly string[] }, events: readonly FinalVerifierAuditEventV1[], category: FinalVerifierStableErrorCategory) {
  expect(value.reason_codes).toContain(category);
  expect(events).toContainEqual(expect.objectContaining({
    schema_version: "final_verifier_audit_event.v1",
    category,
    correlation_id: "audit-fv-err-001",
  }));
  expect(JSON.stringify({ value, events })).not.toContain(SECRET);
}

function storedBlockedArtifact(): { artifact: FinalVerificationArtifactV1; store: FinalVerificationStoreV1 } {
  const artifact = buildFinalVerificationArtifact({
    schema_version: FINAL_VERIFICATION_RESULT_SCHEMA_VERSION_V1,
    binding,
    source_candidate_package_id: candidatePackageFixture().candidate_package_id,
    source_candidate_package_digest: candidateDigest,
    execution_status: "passed",
    decision: "block",
    display_allowed: false,
    required_seams_checked: [],
    reason_codes: ["verification_blocked"],
    check_results: [],
    idempotency_key: digest("8"),
    checked_refs: {
      candidate_package_ref: "candidate_package_ref_1",
      candidate_package_digest: candidateDigest,
      locked_snapshot_ref: "locked_snapshot_ref_1",
      evidence_bundle_ref: "evidence_bundle_ref_1",
      safety_review_ref: "safety_review_ref_1",
      safety_feedback_ref: "safety_feedback_ref_1",
    },
    safety_review_id: "safety_review_v1_fixture",
    safety_feedback_digest: digest("9"),
    critical_safety_block: false,
    display_candidate_ids: [],
  });
  const store = createInMemoryFinalVerificationStore({ clock: () => "1970-01-01T00:00:00.000Z" });
  const draft = finalVerificationArtifactSemanticDraftV1(artifact);
  const identity = deriveFinalVerificationArtifactIdentityV1(draft);
  store.putIfAbsentFinalVerificationArtifactV1({ verification_id: identity.verification_id, expected_ref: identity.expected_ref, idempotency_fingerprint: identity.idempotency_fingerprint, draft });
  return { artifact, store };
}

function builderOptions(packageStore: FinalVerifierPackageStoreV1, audit: ReturnType<typeof auditHarness>["audit"]): FinalVerifierPackageBuilderOptionsV1 & { artifact: FinalVerificationArtifactV1 } {
  const { artifact, store } = storedBlockedArtifact();
  const candidatePackage = candidatePackageFixture();
  return {
    artifact,
    audit,
    finalVerificationStore: store,
    candidatePackageLineageResolver: {
      resolveCandidatePackageLineageV1: () => ({
        package: candidatePackage,
        lineage: {
          candidate_package_id: candidatePackage.candidate_package_id,
          candidate_package_digest: candidatePackage.package_digest,
          resolver_attestation: { resolved_by: "trusted_host", resolver_id: "taxonomy-fixture" },
        },
      }),
    },
    packageStore,
  };
}

describe("Stage C FV-ERR-001..016 stable taxonomy", () => {
  it("FV-ERR-001 final-verifier lineage resolver error", async () => {
    const audit = auditHarness();
    const base = coreOptionsFixture();
    const result = await verifyFinalVerifierCoreV1(verifyCoreArgs, { ...base, audit: audit.audit, finalVerifierLineageResolver: { resolveFinalVerifierLineageV1: () => { throw new Error(SECRET); } } });
    expect(result.execution_status).toBe("unavailable");
    expectCategory(result, audit.events, "final_verifier_lineage_resolver_error");
  });

  it("FV-ERR-002 final-verifier lineage validation error", async () => {
    const audit = auditHarness();
    const base = coreOptionsFixture();
    const malformed = { ...lineageResolutionFixture(), lineage_attestation: { forged: SECRET } };
    const result = await verifyFinalVerifierCoreV1(verifyCoreArgs, { ...base, audit: audit.audit, finalVerifierLineageResolver: { resolveFinalVerifierLineageV1: () => malformed as never } });
    expect(result.execution_status).toBe("blocked");
    expectCategory(result, audit.events, "final_verifier_lineage_validation_error");
  });

  it("FV-ERR-003 locked snapshot resolver error", async () => {
    const audit = auditHarness();
    const base = coreOptionsFixture();
    const result = await verifyFinalVerifierCoreV1(verifyCoreArgs, { ...base, audit: audit.audit, lockedSnapshotResolver: { resolveLockedSnapshotV1: () => { throw new Error(SECRET); } } });
    expect(result.execution_status).toBe("unavailable");
    expectCategory(result, audit.events, "locked_snapshot_resolver_error");
  });

  it("FV-ERR-004 evidence bundle resolver error", async () => {
    const audit = auditHarness();
    const base = coreOptionsFixture();
    const result = await verifyFinalVerifierCoreV1(verifyCoreArgs, { ...base, audit: audit.audit, evidenceBundleResolver: { resolveEvidenceBundleV1: () => { throw new Error(SECRET); } } });
    expect(result.execution_status).toBe("unavailable");
    expectCategory(result, audit.events, "evidence_bundle_resolver_error");
  });

  it("FV-ERR-005 evidence bundle validation error", async () => {
    const audit = auditHarness();
    const base = coreOptionsFixture();
    const result = await verifyFinalVerifierCoreV1(verifyCoreArgs, { ...base, audit: audit.audit, evidenceBundleResolver: { resolveEvidenceBundleV1: () => ({ forged: SECRET }) as never } });
    expectCategory(result, audit.events, "evidence_bundle_validation_error");
  });

  it("FV-ERR-006 site-policy attestation error", async () => {
    const audit = auditHarness();
    const localCitation = `Local protocol ${KNOWLEDGE_CLAIM_CITATION}`;
    const localItem = strictEvidenceItem(KNOWLEDGE_EVIDENCE_REF, "local_protocol_source_1", {
      sourceType: "structured_rule",
      claim: { knowledge_source_type: "local_protocol", canonical_citation: localCitation },
    });
    const evidenceArtifact = evidenceArtifactV2(evidenceContainerV2({ knowledgeIncluded: [localItem] }));
    const localBinding = {
      ...binding,
      evidence_bundle_id: evidenceArtifact.evidence_bundle_id,
      evidence_bundle_digest: evidenceArtifact.evidence_bundle_digest,
    };
    const basePackage = candidatePackageFixture();
    const local = restampCandidatePackage({
      ...basePackage,
      binding: localBinding,
      evidence_bundle_digest: localBinding.evidence_bundle_digest,
      candidates: [{
        ...basePackage.candidates[0]!,
        knowledge_supports: [{
          ...basePackage.candidates[0]!.knowledge_supports[0]!,
          source_type: "local_protocol",
          canonical_citation: localCitation,
        }],
      }],
    });
    const resolvedEvidenceBundle = deriveResolvedEvidenceBundleV1({
      binding: localBinding,
      artifact: evidenceArtifact,
      requested_evidence_bundle_ref: evidenceArtifact.evidence_bundle_ref,
      resolved_at: "2026-07-08T00:00:00Z",
      resolver_id: "taxonomy-local-protocol.v1",
    });
    const base = coreOptionsFixture({ candidatePackage: local, sourcePackage: local, resolvedEvidenceBundle });
    const result = await verifyFinalVerifierCoreV1({
      ...verifyCoreArgs,
      binding: localBinding,
      candidate_package_digest: local.package_digest,
      evidence_bundle_ref: evidenceArtifact.evidence_bundle_ref,
    }, {
      ...base,
      audit: audit.audit,
      sitePolicy: { site_id: "site_1", policy_id: "policy_1", policy_version: "v1" },
      sitePolicyAttestationResolver: { resolveSitePolicyAttestationV1: () => { throw new Error(SECRET); } },
    });
    expectCategory(result, audit.events, "site_policy_attestation_error");
  });

  it("FV-ERR-007 safety feedback resolver error", async () => {
    const audit = auditHarness();
    const base = coreOptionsFixture();
    const result = await verifyFinalVerifierCoreV1(verifyCoreArgs, { ...base, audit: audit.audit, safetyFeedbackResolver: () => { throw new Error(SECRET); } });
    expect(result.execution_status).toBe("unavailable");
    expectCategory(result, audit.events, "safety_feedback_resolver_error");
  });

  it("FV-ERR-008 source safety-review attestation error", async () => {
    const audit = auditHarness();
    const base = coreOptionsFixture();
    const malformed = { ...lineageResolutionFixture(), source_safety_attestation: { forged: SECRET } };
    const result = await verifyFinalVerifierCoreV1(verifyCoreArgs, { ...base, audit: audit.audit, finalVerifierLineageResolver: { resolveFinalVerifierLineageV1: () => malformed as never } });
    expectCategory(result, audit.events, "source_safety_review_attestation_error");
  });

  it.each([
    ["FV-ERR-009", "final_verification_store_write_error", { putIfAbsentFinalVerificationArtifactV1: () => { throw new Error(SECRET); }, resolveFinalVerificationArtifactV1: () => { throw new Error("not reached"); } }],
    ["FV-ERR-010", "final_verification_store_read_error", { putIfAbsentFinalVerificationArtifactV1: () => ({ status: "created" as const }), resolveFinalVerificationArtifactV1: () => { throw new Error(SECRET); } }],
    ["FV-ERR-011", "final_verification_store_integrity_error", { putIfAbsentFinalVerificationArtifactV1: () => ({ status: "created" as const }), resolveFinalVerificationArtifactV1: () => ({ forged: SECRET }) as never }],
  ] as const)("%s maps %s", async (_id, category, finalVerificationStore) => {
    const audit = auditHarness();
    const result = await verifyFinalVerifierCoreV1(verifyCoreArgs, { ...coreOptionsFixture(), audit: audit.audit, finalVerificationStore });
    expectCategory(result, audit.events, category);
  });

  it("FV-ERR-012 final verification construction error", async () => {
    const audit = auditHarness();
    const result = await verifyFinalVerifierCoreV1({ ...verifyCoreArgs, binding: { ...binding, run_id: "" } } as typeof verifyCoreArgs, { ...coreOptionsFixture(), audit: audit.audit });
    expect(result.execution_status).toBe("failed");
    expectCategory(result, audit.events, "final_verification_construction_error");
  });

  it("FV-ERR-013 package construction error is not flattened into lineage unavailable", async () => {
    const audit = auditHarness();
    const options = builderOptions(createInMemoryFinalVerifierPackageStore(), audit.audit);
    const result = await buildFinalVerifierPackageV1({ binding, final_verification_ref: options.artifact.final_verification_ref }, { ...options, disclaimer: { en: SECRET, zh: "短" } });
    expect(result.execution_status).toBe("failed");
    expectCategory(result, audit.events, "final_verifier_package_construction_error");
    expect(result.reason_codes).not.toContain("final_verifier_lineage_resolver_error");
  });

  it.each([
    ["FV-ERR-014", "final_verifier_package_store_write_error", { putIfAbsentFinalVerifierPackageV1: () => { throw new Error(SECRET); }, resolveFinalVerifierPackageV1: () => { throw new Error("not reached"); } }],
    ["FV-ERR-015", "final_verifier_package_store_read_error", { putIfAbsentFinalVerifierPackageV1: () => ({ status: "created" as const }), resolveFinalVerifierPackageV1: () => { throw new Error(SECRET); } }],
    ["FV-ERR-016", "final_verifier_package_store_integrity_error", { putIfAbsentFinalVerifierPackageV1: () => ({ status: "created" as const }), resolveFinalVerifierPackageV1: () => ({ forged: SECRET }) as never }],
  ] as const)("%s maps %s", async (_id, category, packageStore) => {
    const audit = auditHarness();
    const options = builderOptions(packageStore, audit.audit);
    const result = await buildFinalVerifierPackageV1({ binding, final_verification_ref: options.artifact.final_verification_ref }, options);
    expectCategory(result, audit.events, category);
  });
});
