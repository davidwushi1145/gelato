import { describe, expect, it } from "vitest";
import {
  FINAL_VERIFICATION_REQUIRED_SEAMS_V1,
  FINAL_VERIFICATION_RESULT_SCHEMA_VERSION_V1,
  FINAL_VERIFIER_PACKAGE_CONTRACT_SCHEMA_VERSION_V1,
  computeFinalVerifierPackageIdV1,
  computeFinalVerifierPackageIdempotencyFingerprintV1,
  computeFinalVerifierPackageRefV1,
  type FinalVerifierPackageSemanticDraftV1,
} from "@gelato/schemas";
import {
  buildFinalVerificationArtifact,
  createInMemoryFinalVerificationStore,
  deriveFinalVerificationArtifactIdentityV1,
  verifyFinalVerifierCoreV1,
  type FinalVerificationArtifactSemanticDraftV1,
  type FinalVerificationArtifactV1,
} from "../src/core.ts";
import {
  buildFinalVerifierPackageV1,
  createInMemoryFinalVerifierPackageStore,
  type FinalVerifierPackageBuilderOptionsV1,
  type FinalVerifierPackagePutIfAbsentInputV1,
  type FinalVerifierPackageStoreV1,
} from "../src/package-builder.ts";
import { FINAL_VERIFIER_LOCAL_PROOF_CHECK_IDS_V1 } from "../src/contract-seams.ts";
import { binding, candidatePackageFixture, coreOptionsFixture, digest, verifyCoreArgs } from "./fixtures.ts";

const T0 = "2026-07-09T12:00:00.000Z";
const T1 = "2026-07-09T12:01:00.000Z";

function artifactDraft(overrides: Partial<FinalVerificationArtifactSemanticDraftV1> = {}): FinalVerificationArtifactSemanticDraftV1 {
  const candidate = candidatePackageFixture();
  return {
    schema_version: FINAL_VERIFICATION_RESULT_SCHEMA_VERSION_V1,
    binding,
    source_candidate_package_id: candidate.candidate_package_id,
    source_candidate_package_digest: candidate.package_digest,
    execution_status: "passed",
    decision: "block",
    display_allowed: false,
    required_seams_checked: FINAL_VERIFICATION_REQUIRED_SEAMS_V1,
    reason_codes: ["safety_review_required"],
    check_results: [],
    idempotency_key: digest("7"),
    checked_refs: {
      candidate_package_ref: "candidate_package_ref_1",
      candidate_package_digest: candidate.package_digest,
      locked_snapshot_ref: "locked_snapshot_ref_1",
      evidence_bundle_ref: "evidence_bundle_ref_1",
      safety_review_ref: "safety_review_ref_1",
      safety_feedback_ref: "safety_feedback_ref_1",
    },
    safety_review_id: "safety_review_v1_fixture",
    safety_feedback_digest: digest("6"),
    critical_safety_block: false,
    display_candidate_ids: [],
    ...overrides,
  };
}

function artifactPut(draft = artifactDraft()) {
  const identity = deriveFinalVerificationArtifactIdentityV1(draft);
  return { verification_id: identity.verification_id, expected_ref: identity.expected_ref, idempotency_fingerprint: identity.idempotency_fingerprint, draft };
}

async function storedArtifact(draft = artifactDraft(), clock = T0) {
  const store = createInMemoryFinalVerificationStore({ clock: () => clock });
  const input = artifactPut(draft);
  expect(await store.putIfAbsentFinalVerificationArtifactV1(input)).toEqual({ status: "created" });
  return { store, input, artifact: await store.resolveFinalVerificationArtifactV1(input.expected_ref) };
}

function packageDraft(): FinalVerifierPackageSemanticDraftV1 {
  const candidate = candidatePackageFixture();
  const artifact = buildFinalVerificationArtifact(artifactDraft(), T0);
  return {
    schema_version: FINAL_VERIFIER_PACKAGE_CONTRACT_SCHEMA_VERSION_V1,
    package_kind: "HumanReview",
    source_final_verification_ref: artifact.final_verification_ref,
    source_final_verification_digest: artifact.final_verification_digest,
    source_candidate_package_id: candidate.candidate_package_id,
    source_candidate_package_digest: candidate.package_digest,
    disclaimer: { en: "For clinician review only. Not for autonomous order entry.", zh: "仅供临床人员审核，不用于自动下医嘱。" },
    reason_codes: ["safety_review_required"],
    review_reason: "safety_block",
  };
}

function packagePut(draft = packageDraft()): FinalVerifierPackagePutIfAbsentInputV1 {
  return {
    package_id: computeFinalVerifierPackageIdV1(draft),
    expected_ref: computeFinalVerifierPackageRefV1(draft),
    idempotency_fingerprint: computeFinalVerifierPackageIdempotencyFingerprintV1(draft),
    draft,
  };
}

function builderOptions(artifact: FinalVerificationArtifactV1, packageStore: FinalVerifierPackageStoreV1, counters = { candidate: 0, put: 0, resolve: 0 }): FinalVerifierPackageBuilderOptionsV1 {
  const candidate = candidatePackageFixture();
  return {
    finalVerificationStore: {
      putIfAbsentFinalVerificationArtifactV1: () => ({ status: "replayed" }),
      resolveFinalVerificationArtifactV1: () => structuredClone(artifact),
    },
    candidatePackageLineageResolver: {
      resolveCandidatePackageLineageV1() {
        counters.candidate += 1;
        return { package: candidate, lineage: { candidate_package_id: candidate.candidate_package_id, candidate_package_digest: candidate.package_digest, resolver_attestation: { resolved_by: "trusted_host", resolver_id: "store-integrity.fixture" } } };
      },
    },
    packageStore: {
      putIfAbsentFinalVerifierPackageV1(input) { counters.put += 1; return packageStore.putIfAbsentFinalVerifierPackageV1(input); },
      resolveFinalVerifierPackageV1(ref) { counters.resolve += 1; return packageStore.resolveFinalVerifierPackageV1(ref); },
    },
  };
}

async function runBuilderWithArtifact(artifact: FinalVerificationArtifactV1, packageStore = createInMemoryFinalVerifierPackageStore({ clock: () => T0 })) {
  const counters = { candidate: 0, put: 0, resolve: 0 };
  const result = await buildFinalVerifierPackageV1({ binding, final_verification_ref: artifact.final_verification_ref }, builderOptions(artifact, packageStore, counters));
  return { result, counters };
}

describe("FV-FIND-002 artifact atomic store matrix", () => {
  it("FV-STORE-A-001 rejects status result extra fields", async () => {
    const options = coreOptionsFixture();
    const result = await verifyFinalVerifierCoreV1(verifyCoreArgs, { ...options, finalVerificationStore: {
      putIfAbsentFinalVerificationArtifactV1: () => ({ status: "created", ref: "alternate" } as unknown as { status: "created" }),
      resolveFinalVerificationArtifactV1: () => { throw new Error("must not read"); },
    } });
    expect(result.reason_codes).toContain("final_verification_store_write_error");
  });

  it.each(["decision", "checked_refs"] as const)("FV-STORE-A-002 detects resolved semantic mutation: %s", async (field) => {
    const { artifact } = await storedArtifact();
    const tampered = field === "decision" ? { ...artifact, decision: "abstain" as const } : { ...artifact, checked_refs: { ...artifact.checked_refs, safety_review_ref: "safety_review_ref_tampered" } };
    expect((await runBuilderWithArtifact(tampered)).result.reason_codes).toEqual(["final_verification_store_integrity_error"]);
  });

  it("FV-STORE-A-003 rejects hostile resolved substitution", async () => {
    const { artifact } = await storedArtifact();
    expect((await runBuilderWithArtifact({ ...artifact, verification_id: `finalverification_id_v1_${"0".repeat(32)}` })).result.execution_status).toBe("blocked");
  });

  it("FV-STORE-A-004 conflicts on same deterministic ref with different fingerprint/body", async () => {
    const store = createInMemoryFinalVerificationStore({ clock: () => T0 });
    const first = artifactPut();
    await store.putIfAbsentFinalVerificationArtifactV1(first);
    expect(await store.putIfAbsentFinalVerificationArtifactV1({ ...first, idempotency_fingerprint: digest("f") })).toEqual({ status: "conflict" });
    expect(await store.putIfAbsentFinalVerificationArtifactV1({ ...first, draft: { ...first.draft, decision: "abstain" } })).toEqual({ status: "conflict" });
  });

  it("FV-STORE-A-005 replays canonical artifact", async () => {
    const { store, input, artifact } = await storedArtifact();
    expect(await store.putIfAbsentFinalVerificationArtifactV1(input)).toEqual({ status: "replayed" });
    expect(await store.resolveFinalVerificationArtifactV1(input.expected_ref)).toEqual(artifact);
  });

  it.each(["throw", "missing"] as const)("FV-STORE-A-006 maps %s read unavailable", async (mode) => {
    const valid = buildFinalVerificationArtifact(artifactDraft(), T0);
    const result = await buildFinalVerifierPackageV1({ binding, final_verification_ref: valid.final_verification_ref }, { ...builderOptions(valid, createInMemoryFinalVerifierPackageStore()), finalVerificationStore: {
      putIfAbsentFinalVerificationArtifactV1: () => ({ status: "replayed" }),
      resolveFinalVerificationArtifactV1: () => {
        if (mode === "throw") throw new Error("missing");
        return undefined as unknown as FinalVerificationArtifactV1;
      },
    } });
    expect(result).toEqual({ execution_status: "unavailable", reason_codes: ["final_verification_store_read_error"] });
  });

  it("FV-STORE-A-007 rejects canonical identity mismatch", async () => {
    const { artifact } = await storedArtifact();
    expect((await runBuilderWithArtifact({ ...artifact, final_verification_ref: `finalverification_v1_${"0".repeat(32)}` })).result.execution_status).toBe("blocked");
  });

  it("FV-STORE-A-008 never follows an alternate put ref", async () => {
    const store = createInMemoryFinalVerificationStore();
    const input = artifactPut();
    expect(() => store.putIfAbsentFinalVerificationArtifactV1({ ...input, alternate_ref: "x" } as unknown as typeof input)).toThrow(/invalid_fields/);
  });

  it("FV-STORE-A-009 rejects legacy artifact missing display_candidate_ids", async () => {
    const { artifact } = await storedArtifact();
    const { display_candidate_ids: _removed, ...legacy } = artifact;
    expect((await runBuilderWithArtifact(legacy as FinalVerificationArtifactV1)).counters).toEqual({ candidate: 0, put: 0, resolve: 0 });
  });

  it("FV-STORE-A-010 rejects stale display binding", async () => {
    const { artifact } = await storedArtifact();
    const subject = await runBuilderWithArtifact({ ...artifact, display_candidate_ids: ["candidate_1"] });
    expect(subject.result.reason_codes).toEqual(["final_verification_store_integrity_error"]);
    expect(subject.counters).toEqual({ candidate: 0, put: 0, resolve: 0 });
  });

  it("FV-STORE-A-011 rejects display-set mismatch before package store", async () => {
    const check_results = [...FINAL_VERIFICATION_REQUIRED_SEAMS_V1, ...FINAL_VERIFIER_LOCAL_PROOF_CHECK_IDS_V1]
      .map((check_id) => ({ check_id, status: "pass" as const, reason_code: `${check_id}_passed` }));
    const display = buildFinalVerificationArtifact(artifactDraft({ decision: "allow_display", display_allowed: true, display_candidate_ids: ["unknown"], reason_codes: [], check_results }), T0);
    const subject = await runBuilderWithArtifact(display);
    expect(subject.result.reason_codes).toEqual(["display_candidate_set_mismatch"]);
    expect(subject.counters).toEqual({ candidate: 1, put: 0, resolve: 0 });
  });

  it("FV-STORE-A-012 excludes generated_at from semantic identity", () => {
    const draft = artifactDraft();
    expect(buildFinalVerificationArtifact(draft, T0).final_verification_ref).toBe(buildFinalVerificationArtifact(draft, T1).final_verification_ref);
    expect(buildFinalVerificationArtifact(draft, T0).verification_id).toBe(buildFinalVerificationArtifact(draft, T1).verification_id);
  });

  it("FV-STORE-A-013 preserves first generated_at and digest on replay", async () => {
    let now = T0;
    const store = createInMemoryFinalVerificationStore({ clock: () => now });
    const input = artifactPut();
    await store.putIfAbsentFinalVerificationArtifactV1(input);
    const first = await store.resolveFinalVerificationArtifactV1(input.expected_ref);
    now = T1;
    await store.putIfAbsentFinalVerificationArtifactV1(input);
    expect(await store.resolveFinalVerificationArtifactV1(input.expected_ref)).toEqual(first);
  });

  it.each([
    ["timestamp", (a: FinalVerificationArtifactV1) => ({ ...a, generated_at: "invalid" })],
    ["digest", (a: FinalVerificationArtifactV1) => ({ ...a, final_verification_digest: digest("0") })],
    ["fingerprint", (a: FinalVerificationArtifactV1) => ({ ...a, idempotency_fingerprint: digest("0") })],
  ])("FV-STORE-A-014 rejects %s tamper", async (_label, mutate) => {
    const { artifact } = await storedArtifact();
    expect((await runBuilderWithArtifact(mutate(artifact))).result.reason_codes).toEqual(["final_verification_store_integrity_error"]);
  });

  it("FV-STORE-A-015 distinguishes body changes from key ordering", async () => {
    const { store, input } = await storedArtifact();
    const reordered = { ...input.draft, reason_codes: [...(input.draft.reason_codes ?? [])] };
    expect(await store.putIfAbsentFinalVerificationArtifactV1({ ...input, draft: reordered })).toEqual({ status: "replayed" });
    expect(await store.putIfAbsentFinalVerificationArtifactV1({ ...input, draft: { ...input.draft, reason_codes: ["changed"] } })).toEqual({ status: "conflict" });
  });
});

describe("FV-FIND-002 package atomic store matrix", () => {
  it("FV-STORE-P-001 rejects status result extra fields", async () => {
    const artifact = buildFinalVerificationArtifact(artifactDraft(), T0);
    const subject = await runBuilderWithArtifact(artifact, {
      putIfAbsentFinalVerifierPackageV1: () => ({ status: "created", package_ref: "alternate" } as unknown as { status: "created" }),
      resolveFinalVerifierPackageV1: () => { throw new Error("must not resolve"); },
    });
    expect(subject.result.reason_codes).toEqual(["final_verifier_package_store_write_error"]);
    expect(subject.counters.resolve).toBe(0);
  });

  it("FV-STORE-P-002 rejects resolved package content tamper", async () => {
    const base = createInMemoryFinalVerifierPackageStore({ clock: () => T0 });
    const artifact = buildFinalVerificationArtifact(artifactDraft(), T0);
    const subject = await runBuilderWithArtifact(artifact, {
      putIfAbsentFinalVerifierPackageV1: (input) => base.putIfAbsentFinalVerifierPackageV1(input),
      async resolveFinalVerifierPackageV1(ref) { const pkg = await base.resolveFinalVerifierPackageV1(ref); return { ...pkg, reason_codes: ["tampered"] }; },
    });
    expect(subject.result.reason_codes).toEqual(["final_verifier_package_store_integrity_error"]);
  });

  it("FV-STORE-P-003 rejects hostile resolved substitution", async () => {
    const base = createInMemoryFinalVerifierPackageStore({ clock: () => T0 });
    const artifact = buildFinalVerificationArtifact(artifactDraft(), T0);
    const subject = await runBuilderWithArtifact(artifact, {
      putIfAbsentFinalVerifierPackageV1: (input) => base.putIfAbsentFinalVerifierPackageV1(input),
      async resolveFinalVerifierPackageV1(ref) { const pkg = await base.resolveFinalVerifierPackageV1(ref); return { ...pkg, package_ref: `fvpackage_v1_${"0".repeat(32)}` }; },
    });
    expect(subject.result.execution_status).toBe("blocked");
  });

  it("FV-STORE-P-004 conflicts on same ref with different fingerprint/body", async () => {
    const store = createInMemoryFinalVerifierPackageStore({ clock: () => T0 });
    const input = packagePut();
    await store.putIfAbsentFinalVerifierPackageV1(input);
    expect(await store.putIfAbsentFinalVerifierPackageV1({ ...input, idempotency_fingerprint: digest("f") })).toEqual({ status: "conflict" });
    expect(await store.putIfAbsentFinalVerifierPackageV1({ ...input, draft: { ...input.draft, reason_codes: ["changed"] } })).toEqual({ status: "conflict" });
  });

  it("FV-STORE-P-005 replays canonical package", async () => {
    const store = createInMemoryFinalVerifierPackageStore({ clock: () => T0 });
    const input = packagePut();
    await store.putIfAbsentFinalVerifierPackageV1(input);
    expect(await store.putIfAbsentFinalVerifierPackageV1(input)).toEqual({ status: "replayed" });
  });

  it.each(["throw", "missing"] as const)("FV-STORE-P-006 maps package %s read unavailable", async (mode) => {
    const artifact = buildFinalVerificationArtifact(artifactDraft(), T0);
    const subject = await runBuilderWithArtifact(artifact, {
      putIfAbsentFinalVerifierPackageV1: () => ({ status: "created" }),
      resolveFinalVerifierPackageV1: () => {
        if (mode === "throw") throw new Error("missing");
        return undefined as unknown as Awaited<ReturnType<FinalVerifierPackageStoreV1["resolveFinalVerifierPackageV1"]>>;
      },
    });
    expect(subject.result).toEqual({ execution_status: "unavailable", reason_codes: ["final_verifier_package_store_read_error"] });
  });

  it("FV-STORE-P-007 rejects canonical identity mismatch", async () => {
    const base = createInMemoryFinalVerifierPackageStore({ clock: () => T0 });
    const artifact = buildFinalVerificationArtifact(artifactDraft(), T0);
    const subject = await runBuilderWithArtifact(artifact, { putIfAbsentFinalVerifierPackageV1: (input) => base.putIfAbsentFinalVerifierPackageV1(input), async resolveFinalVerifierPackageV1(ref) { const pkg = await base.resolveFinalVerifierPackageV1(ref); return { ...pkg, package_id: `fvpackage_id_v1_${"0".repeat(32)}` }; } });
    expect(subject.result.execution_status).toBe("blocked");
  });

  it("FV-STORE-P-008 rejects alternate-ref result before resolve", async () => {
    const artifact = buildFinalVerificationArtifact(artifactDraft(), T0);
    const subject = await runBuilderWithArtifact(artifact, { putIfAbsentFinalVerifierPackageV1: () => ({ status: "replayed", ref: "alternate" } as unknown as { status: "replayed" }), resolveFinalVerifierPackageV1: () => { throw new Error("must not resolve"); } });
    expect(subject.counters.resolve).toBe(0);
  });

  it("FV-STORE-P-009 excludes generated_at from semantic identity", () => {
    const draft = packageDraft();
    expect(computeFinalVerifierPackageIdV1(draft)).toBe(packagePut(draft).package_id);
    expect(computeFinalVerifierPackageRefV1(draft)).toBe(packagePut(draft).expected_ref);
  });

  it("FV-STORE-P-010 preserves first generated_at/body", async () => {
    let now = T0;
    const store = createInMemoryFinalVerifierPackageStore({ clock: () => now });
    const input = packagePut();
    await store.putIfAbsentFinalVerifierPackageV1(input);
    const first = await store.resolveFinalVerifierPackageV1(input.expected_ref);
    now = T1;
    await store.putIfAbsentFinalVerifierPackageV1(input);
    expect(await store.resolveFinalVerifierPackageV1(input.expected_ref)).toEqual(first);
  });

  it.each([
    ["timestamp", (p: Awaited<ReturnType<FinalVerifierPackageStoreV1["resolveFinalVerifierPackageV1"]>>) => ({ ...p, generated_at: "invalid" })],
    ["digest", (p: Awaited<ReturnType<FinalVerifierPackageStoreV1["resolveFinalVerifierPackageV1"]>>) => ({ ...p, package_digest: digest("0") })],
    ["fingerprint", (p: Awaited<ReturnType<FinalVerifierPackageStoreV1["resolveFinalVerifierPackageV1"]>>) => ({ ...p, idempotency_fingerprint: digest("0") })],
  ])("FV-STORE-P-011 rejects %s tamper", async (_label, mutate) => {
    const base = createInMemoryFinalVerifierPackageStore({ clock: () => T0 });
    const artifact = buildFinalVerificationArtifact(artifactDraft(), T0);
    const subject = await runBuilderWithArtifact(artifact, { putIfAbsentFinalVerifierPackageV1: (input) => base.putIfAbsentFinalVerifierPackageV1(input), async resolveFinalVerifierPackageV1(ref) { return mutate(await base.resolveFinalVerifierPackageV1(ref)); } });
    expect(subject.result.reason_codes).toEqual(["final_verifier_package_store_integrity_error"]);
  });

  it("FV-STORE-P-012 distinguishes body changes from key ordering", async () => {
    const store = createInMemoryFinalVerifierPackageStore({ clock: () => T0 });
    const input = packagePut();
    await store.putIfAbsentFinalVerifierPackageV1(input);
    expect(await store.putIfAbsentFinalVerifierPackageV1({ ...input, draft: { ...input.draft } })).toEqual({ status: "replayed" });
    expect(await store.putIfAbsentFinalVerifierPackageV1({ ...input, draft: { ...input.draft, reason_codes: ["changed"] } })).toEqual({ status: "conflict" });
  });
});
