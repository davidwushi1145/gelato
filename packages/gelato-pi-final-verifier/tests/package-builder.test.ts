import { describe, expect, it } from "vitest";
import { FINAL_VERIFICATION_REQUIRED_SEAMS_V1, FINAL_VERIFICATION_RESULT_SCHEMA_VERSION_V1, type CandidatePackageV1, type PlannerCandidateV1 } from "@gelato/schemas";
import {
  buildFinalVerificationArtifact,
  createInMemoryFinalVerificationStore,
  deriveFinalVerificationArtifactIdentityV1,
  finalVerificationArtifactSemanticDraftV1,
  type FinalVerificationArtifactV1,
} from "../src/core.ts";
import {
  buildFinalVerifierPackageV1,
  createInMemoryFinalVerifierPackageStore,
  type FinalVerifierPackageBuilderOptionsV1,
} from "../src/package-builder.ts";
import { createFinalVerifierTools } from "../src/tools/final-verifier-tools.ts";
import { FINAL_VERIFIER_LOCAL_PROOF_CHECK_IDS_V1, assertAtomicSafetyUnlockReadyV1 } from "../src/contract-seams.ts";
import { binding, candidatePackageFixture, digest, expectDefined, expectString, restampCandidatePackage } from "./fixtures.ts";

const allProofPasses = [...FINAL_VERIFICATION_REQUIRED_SEAMS_V1, ...FINAL_VERIFIER_LOCAL_PROOF_CHECK_IDS_V1]
  .map((check_id) => ({ check_id, status: "pass" as const, reason_code: `${check_id}_passed` }));

const REQUIRED_BILINGUAL_DISCLAIMER = {
  en: "For clinician review only. Not for autonomous order entry.",
  zh: "仅供临床人员审核，不用于自动下医嘱。",
} as const;

function artifactFixture(overrides: Partial<FinalVerificationArtifactV1> = {}, candidatePackage = candidatePackageFixture()): FinalVerificationArtifactV1 {
  return buildFinalVerificationArtifact({
    schema_version: FINAL_VERIFICATION_RESULT_SCHEMA_VERSION_V1,
    binding,
    source_candidate_package_id: candidatePackage.candidate_package_id,
    source_candidate_package_digest: candidatePackage.package_digest,
    execution_status: "passed",
    decision: "block",
    display_allowed: false,
    display_candidate_ids: [],
    required_seams_checked: FINAL_VERIFICATION_REQUIRED_SEAMS_V1,
    reason_codes: ["safety_review_required"],
    check_results: [],
    idempotency_key: digest("7"),
    checked_refs: {
      candidate_package_ref: "candidate_package_ref_1",
      candidate_package_digest: candidatePackage.package_digest,
      locked_snapshot_ref: "locked_snapshot_ref_1",
      evidence_bundle_ref: "evidence_bundle_ref_1",
      safety_review_ref: "safety_review_ref_1",
      safety_feedback_ref: "safety_feedback_ref_1",
    },
    safety_review_id: "safety_review_v1_fixture",
    safety_feedback_digest: digest("6"),
    critical_safety_block: false,
    ...overrides,
  });
}

function fixture(artifact = artifactFixture(), candidatePackage = candidatePackageFixture()) {
  const finalVerificationStore = createInMemoryFinalVerificationStore({ clock: () => "1970-01-01T00:00:00.000Z" });
  const draft = finalVerificationArtifactSemanticDraftV1(artifact);
  const identity = deriveFinalVerificationArtifactIdentityV1(draft);
  finalVerificationStore.putIfAbsentFinalVerificationArtifactV1({
    verification_id: identity.verification_id,
    expected_ref: identity.expected_ref,
    idempotency_fingerprint: identity.idempotency_fingerprint,
    draft,
  });
  const packageStore = createInMemoryFinalVerifierPackageStore();
  const counters = { candidateResolver: 0, packagePut: 0, packageResolve: 0 };
  const options: FinalVerifierPackageBuilderOptionsV1 = {
    finalVerificationStore,
    candidatePackageLineageResolver: {
      resolveCandidatePackageLineageV1() {
        counters.candidateResolver += 1;
        return {
          package: candidatePackage,
          lineage: {
            candidate_package_id: candidatePackage.candidate_package_id,
            candidate_package_digest: String(candidatePackage.package_digest),
            resolver_attestation: { resolved_by: "trusted_host", resolver_id: "fixture" },
          },
        };
      },
    },
    packageStore: {
      putIfAbsentFinalVerifierPackageV1(pkg) {
        counters.packagePut += 1;
        return packageStore.putIfAbsentFinalVerifierPackageV1(pkg);
      },
      resolveFinalVerifierPackageV1(ref) {
        counters.packageResolve += 1;
        return packageStore.resolveFinalVerifierPackageV1(ref);
      },
    },
  };
  return { artifact, options, counters, packageStore };
}

describe("G014 Stage D package-builder atomic safety unlock", () => {
  const ready = {
    artifact: { valid: true }, proof: { valid: true },
    store: { artifact_store_ready: true, package_store_ready: true },
    ref: { valid: true }, evidence: { valid: true }, site_policy: { valid: true },
  } as const;

  it.each([
    ["artifact", { ...ready, artifact: undefined }, "atomic_safety_artifact_invalid"],
    ["proof", { ...ready, proof: { valid: false } }, "atomic_safety_proof_invalid"],
    ["store", { ...ready, store: { artifact_store_ready: true } }, "atomic_safety_store_invalid"],
    ["ref", { ...ready, ref: undefined }, "atomic_safety_ref_invalid"],
    ["evidence", { ...ready, evidence: { valid: false } }, "atomic_safety_evidence_invalid"],
    ["site policy", { ...ready, site_policy: undefined }, "atomic_safety_site_policy_invalid"],
  ])("FV-ATOMIC-002 classifies partial unlock readiness for %s", (_label, input, code) => {
    expect(() => assertAtomicSafetyUnlockReadyV1(input)).toThrow(code);
  });

  it("FV-ATOMIC-003 accepts the complete readiness contract without a legacy unconditional gate", () => {
    expect(() => assertAtomicSafetyUnlockReadyV1(ready)).not.toThrow();
  });
  it.each([
    ["decision", { decision: "allow_display" as const }],
    ["display flag", { display_allowed: true }],
    ["display ids", { display_candidate_ids: ["candidate_1"] }],
  ])("FV-ATOMIC-001 blocks a trusted artifact requesting display by %s before downstream access", async (_label, overrides) => {
    const subject = fixture(artifactFixture(overrides));
    const result = await buildFinalVerifierPackageV1({ binding, final_verification_ref: subject.artifact.final_verification_ref }, subject.options);
    expect(result).toMatchObject({
      execution_status: "blocked",
      reason_codes: ["atomic_safety_artifact_invalid"],
      source_final_verification_ref: subject.artifact.final_verification_ref,
      source_final_verification_digest: subject.artifact.final_verification_digest,
    });
    expect(subject.counters).toEqual({ candidateResolver: 0, packagePut: 0, packageResolve: 0 });
  });

  it("FV-SEAM-PROOF-006 fails closed when one required proof is missing", async () => {
    const artifact = artifactFixture({
      decision: "allow_display",
      display_allowed: true,
      display_candidate_ids: ["candidate_1"],
      reason_codes: [],
      check_results: allProofPasses.filter((check) => check.check_id !== "display_candidate_set_binding"),
    });
    const subject = fixture(artifact);
    const result = await buildFinalVerifierPackageV1({ binding, final_verification_ref: artifact.final_verification_ref }, subject.options);
    expect(result.reason_codes).toEqual(["atomic_safety_proof_invalid"]);
    expect(subject.counters).toEqual({ candidateResolver: 0, packagePut: 0, packageResolve: 0 });
  });

  it("FV-ATOMIC-004 builds and reads back an exact Recommendation projection", async () => {
    const candidatePackage = candidatePackageFixture();
    const artifact = artifactFixture({ decision: "allow_display", display_allowed: true, display_candidate_ids: ["candidate_1"], reason_codes: [], check_results: allProofPasses }, candidatePackage);
    const subject = fixture(artifact, candidatePackage);
    const result = await buildFinalVerifierPackageV1({ binding, final_verification_ref: artifact.final_verification_ref }, subject.options);
    expect(result).toMatchObject({ execution_status: "passed", package_kind: "Recommendation", decision: "allow_display", display_allowed: true, reason_codes: [] });
    expect(subject.counters).toEqual({ candidateResolver: 1, packagePut: 1, packageResolve: 1 });
    const stored = expectDefined(await subject.packageStore.resolveFinalVerifierPackageV1(expectString(result.package_ref, "package_ref")));
    expect(stored.package_kind).toBe("Recommendation");
    if (stored.package_kind !== "Recommendation") throw new Error("recommendation_package_missing");
    expect(stored.recommendation_items.map((item) => item.candidate_id)).toEqual(artifact.display_candidate_ids);
    expect(stored.recommendation_items).toEqual([{
      candidate_id: "candidate_1",
      action: candidatePackage.candidates[0]!.action,
      patient_evidence_refs: candidatePackage.candidates[0]!.patient_evidence_refs,
      knowledge_evidence_refs: candidatePackage.candidates[0]!.knowledge_supports.map((support) => support.evidence_ref),
    }]);
    expect(stored.disclaimer).toEqual(REQUIRED_BILINGUAL_DISCLAIMER);
  });

  it.each(["blocked", "failed", "unavailable"] as const)("rejects a non-passed %s artifact before candidate or package-store access while preserving source evidence", async (executionStatus) => {
    const artifact = artifactFixture({
      execution_status: executionStatus,
      reason_codes: [`source_${executionStatus}`],
    });
    const subject = fixture(artifact);
    const result = await buildFinalVerifierPackageV1(
      { binding, final_verification_ref: artifact.final_verification_ref },
      { ...subject.options, disclaimer: { en: "invalid", zh: "invalid" } },
    );
    expect(result).toEqual({
      execution_status: executionStatus,
      source_final_verification_ref: artifact.final_verification_ref,
      source_final_verification_digest: artifact.final_verification_digest,
      decision: artifact.decision,
      display_allowed: false,
      reason_codes: [`source_${executionStatus}`],
    });
    expect(subject.counters).toEqual({ candidateResolver: 0, packagePut: 0, packageResolve: 0 });
  });

  it.each([
    { en: "For clinician review only; do not use this text to place orders.", zh: REQUIRED_BILINGUAL_DISCLAIMER.zh },
    { en: REQUIRED_BILINGUAL_DISCLAIMER.en, zh: "仅供临床决策支持，必须由临床医生独立复核。" },
  ])("rejects alternate disclaimer wording before package construction", async (disclaimer) => {
    const artifact = artifactFixture();
    const subject = fixture(artifact);
    const result = await buildFinalVerifierPackageV1(
      { binding, final_verification_ref: artifact.final_verification_ref },
      { ...subject.options, disclaimer },
    );
    expect(result).toEqual({ execution_status: "failed", reason_codes: ["final_verifier_package_construction_error"] });
    expect(subject.counters).toEqual({ candidateResolver: 0, packagePut: 0, packageResolve: 0 });
  });

  it("FV-ATOMIC-005 rejects a digest-bound but mismatched display candidate before package store", async () => {
    const candidatePackage = candidatePackageFixture();
    const artifact = artifactFixture({ decision: "allow_display", display_allowed: true, display_candidate_ids: ["candidate_unknown"], reason_codes: [], check_results: allProofPasses }, candidatePackage);
    const subject = fixture(artifact, candidatePackage);
    const result = await buildFinalVerifierPackageV1({ binding, final_verification_ref: artifact.final_verification_ref }, subject.options);
    expect(result).toEqual({ execution_status: "blocked", reason_codes: ["display_candidate_set_mismatch"] });
    expect(subject.counters).toEqual({ candidateResolver: 1, packagePut: 0, packageResolve: 0 });
  });

  it("FV-ATOMIC-006 rejects a partial display set for a two-candidate package", async () => {
    const base = candidatePackageFixture();
    const second = { ...structuredClone(base.candidates[0]!), candidate_id: "candidate_2", action: { ...structuredClone(base.candidates[0]!.action), medication_code: "rxnorm:fixture-2" } } as PlannerCandidateV1;
    const candidatePackage: CandidatePackageV1 = restampCandidatePackage({ ...base, candidates: [...base.candidates, second], readiness_buckets: { ...base.readiness_buckets, ready_for_safety_review: ["candidate_1", "candidate_2"] } });
    const artifact = artifactFixture({ decision: "allow_display", display_allowed: true, display_candidate_ids: ["candidate_1"], reason_codes: [], check_results: allProofPasses }, candidatePackage);
    const subject = fixture(artifact, candidatePackage);
    const result = await buildFinalVerifierPackageV1({ binding, final_verification_ref: artifact.final_verification_ref }, subject.options);
    expect(result.reason_codes).toEqual(["display_candidate_set_mismatch"]);
    expect(subject.counters).toEqual({ candidateResolver: 1, packagePut: 0, packageResolve: 0 });
  });

  it("FV-MIGRATION-001 rejects an old artifact without display_candidate_ids before downstream access", async () => {
    const current = artifactFixture();
    const { display_candidate_ids: _removed, ...legacy } = current;
    const counters = { candidateResolver: 0, packagePut: 0, packageResolve: 0 };
    const options: FinalVerifierPackageBuilderOptionsV1 = {
      finalVerificationStore: {
        putIfAbsentFinalVerificationArtifactV1: () => ({ status: "created" }),
        resolveFinalVerificationArtifactV1: () => legacy as unknown as FinalVerificationArtifactV1,
      },
      candidatePackageLineageResolver: {
        resolveCandidatePackageLineageV1: () => {
          counters.candidateResolver += 1;
          throw new Error("must not resolve");
        },
      },
      packageStore: {
        putIfAbsentFinalVerifierPackageV1: () => { counters.packagePut += 1; return { status: "created" }; },
        resolveFinalVerifierPackageV1: () => { counters.packageResolve += 1; throw new Error("missing"); },
      },
    };
    const result = await buildFinalVerifierPackageV1({ binding, final_verification_ref: current.final_verification_ref }, options);
    expect(result.reason_codes).toEqual(["final_verification_store_integrity_error"]);
    expect(counters).toEqual({ candidateResolver: 0, packagePut: 0, packageResolve: 0 });
  });

  it("trusted non-display critical artifacts still build HumanReview with continuity", async () => {
    const artifact = artifactFixture({ critical_safety_block: true, reason_codes: ["critical_drug_interaction"] });
    const subject = fixture(artifact);
    const result = await buildFinalVerifierPackageV1({ binding, final_verification_ref: artifact.final_verification_ref }, subject.options);
    expect(result).toMatchObject({ execution_status: "passed", package_kind: "HumanReview", decision: "block", display_allowed: false });
    expect(subject.counters).toEqual({ candidateResolver: 1, packagePut: 1, packageResolve: 1 });
    const stored = expectDefined(await subject.packageStore.resolveFinalVerifierPackageV1(expectString(result.package_ref, "package_ref")));
    expect(stored.package_kind).toBe("HumanReview");
    if (stored.package_kind !== "HumanReview") throw new Error("human_review_package_missing");
    expect(stored.review_reason).toBe("critical_safety_block");
  });

  it("trusted non-safety verification blocks retain a verification-blocked HumanReview reason", async () => {
    const artifact = artifactFixture({ decision: "block", reason_codes: ["verification_blocked"] });
    const subject = fixture(artifact);
    const result = await buildFinalVerifierPackageV1({ binding, final_verification_ref: artifact.final_verification_ref }, subject.options);
    expect(result).toMatchObject({ execution_status: "passed", package_kind: "HumanReview", decision: "block", display_allowed: false });
    const stored = expectDefined(await subject.packageStore.resolveFinalVerifierPackageV1(expectString(result.package_ref, "package_ref")));
    expect(stored.package_kind).toBe("HumanReview");
    if (stored.package_kind !== "HumanReview") throw new Error("human_review_package_missing");
    expect(stored.review_reason).toBe("verification_blocked");
  });

  it.each([
    [
      "critical safety dominates conflict",
      artifactFixture({ critical_safety_block: true, reason_codes: ["guideline_conflict"] }),
      candidatePackageFixture(),
      "HumanReview",
    ],
    [
      "critical safety dominates missing information",
      artifactFixture({ critical_safety_block: true, reason_codes: ["critical_missing_information"] }),
      candidatePackageFixture(),
      "HumanReview",
    ],
    [
      "revision-required safety review dominates conflict",
      artifactFixture({ decision: "require_revision", reason_codes: ["review_required", "guideline_conflict"] }),
      candidatePackageFixture(),
      "HumanReview",
    ],
    [
      "conflict precedes generic block",
      artifactFixture({ decision: "block", reason_codes: ["check_result_conflict"] }),
      candidatePackageFixture(),
      "ConflictEvidence",
    ],
    [
      "missing-information reason precedes generic block",
      artifactFixture({ decision: "block", reason_codes: ["critical_missing_information"] }),
      candidatePackageFixture(),
      "NeedMoreInformation",
    ],
    [
      "residual abstain",
      artifactFixture({ decision: "abstain", reason_codes: [] }),
      candidatePackageFixture(),
      "Abstention",
    ],
  ] as const)("package-kind precedence: %s", async (_label, artifact, candidatePackage, expectedKind) => {
    const subject = fixture(artifact, candidatePackage);
    const result = await buildFinalVerifierPackageV1({ binding, final_verification_ref: artifact.final_verification_ref }, subject.options);
    expect(result).toMatchObject({ execution_status: "passed", package_kind: expectedKind, display_allowed: false });
  });

  it("package-kind precedence: missing-information bucket precedes generic block", async () => {
    const base = candidatePackageFixture();
    const candidatePackage = candidatePackageFixture({
      candidates: [{
        ...base.candidates[0]!,
        candidate_category: "blocked_by_missing_information",
        missing_information: ["biomarker_status"],
        requires_safety_review: false,
      }],
      readiness_buckets: { ready_for_safety_review: [], blocked_by_missing_information: ["candidate_1"], reference_only: [], abstain: [] },
    });
    const artifact = artifactFixture({ decision: "block", reason_codes: [] }, candidatePackage);
    const subject = fixture(artifact, candidatePackage);
    const result = await buildFinalVerifierPackageV1({ binding, final_verification_ref: artifact.final_verification_ref }, subject.options);
    expect(result).toMatchObject({ execution_status: "passed", package_kind: "NeedMoreInformation", display_allowed: false });
  });

  it("tool path exposes Recommendation only after readiness succeeds", async () => {
    const artifact = artifactFixture({ decision: "allow_display", display_allowed: true, display_candidate_ids: ["candidate_1"], reason_codes: [], check_results: allProofPasses });
    const subject = fixture(artifact);
    const [, buildPackage] = createFinalVerifierTools({ trustedPackageBuilder: subject.options });
    const result = await buildPackage.execute("atomic-tool", { binding, final_verification_ref: artifact.final_verification_ref });
    expect(result.details).toMatchObject({
      schema_version: "final_verifier_tool_envelope.v2",
      execution_status: "passed",
      status: "passed",
      presentation_status: "passed",
      decision: "allow_display",
      display_allowed: true,
      package_kind: "Recommendation",
      reason_codes: [],
    });
    expect(subject.counters).toEqual({ candidateResolver: 1, packagePut: 1, packageResolve: 1 });
  });
});
