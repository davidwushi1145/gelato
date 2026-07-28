import { describe, expect, it } from "vitest";
import { assertFinalVerifierLineageResolutionV1, computeSourceSafetyAttestationDigestV1, sha256DigestCanonicalJsonV1, type FinalVerifierLineageResolutionV1 } from "@gelato/schemas";
import { verifyFinalVerifierCoreV1 } from "../src/core.ts";
import {
  binding,
  coreOptionsFixture,
  createFinalVerifierCallCounters,
  digest,
  lineageResolutionFixture,
  revisedPackageFixture,
  sourceCandidatePackageFixture,
  verifyArgs,
  verifyCoreArgs,
} from "./fixtures.ts";

function assertResolution(resolution: unknown, expectedDigest = verifyArgs.candidate_package_digest) {
  return assertFinalVerifierLineageResolutionV1({
    resolution,
    binding_digest: sha256DigestCanonicalJsonV1(binding),
    candidate_package_ref: verifyArgs.candidate_package_ref,
    expected_current_candidate_package_digest: expectedDigest,
    safety_review_ref: verifyArgs.safety_review_ref,
    safety_feedback_ref: verifyArgs.safety_feedback_ref,
  });
}

function mutate(resolution: FinalVerifierLineageResolutionV1, patch: Partial<FinalVerifierLineageResolutionV1>): FinalVerifierLineageResolutionV1 {
  return { ...structuredClone(resolution), ...structuredClone(patch) };
}

describe("Stage A split sibling lineage resolution", () => {
  it.each([
    ["FV-RESOLVER-001 missing resolver attestation", (value: FinalVerifierLineageResolutionV1) => ({ ...value, lineage_attestation: { ...value.lineage_attestation, resolver_attestation: undefined } })],
    ["FV-RESOLVER-002 wrong resolved_by", (value: FinalVerifierLineageResolutionV1) => ({ ...value, lineage_attestation: { ...value.lineage_attestation, resolver_attestation: { ...value.lineage_attestation.resolver_attestation, resolved_by: "caller" } } })],
    ["FV-RESOLVER-003 empty resolver id", (value: FinalVerifierLineageResolutionV1) => ({ ...value, lineage_attestation: { ...value.lineage_attestation, resolver_attestation: { ...value.lineage_attestation.resolver_attestation, resolver_id: "" } } })],
    ["FV-RESOLVER-004 request echo mismatch", (value: FinalVerifierLineageResolutionV1) => ({ ...value, lineage_attestation: { ...value.lineage_attestation, requested_candidate_package_ref: "candidate_package_ref_wrong" } })],
    ["FV-RESOLVER-005 current id mismatch", (value: FinalVerifierLineageResolutionV1) => ({ ...value, lineage_attestation: { ...value.lineage_attestation, resolved_current_candidate_package_id: "candidate_package_v1_00000000000000000000000000000000" } })],
    ["FV-RESOLVER-006 current digest mismatch", (value: FinalVerifierLineageResolutionV1) => ({ ...value, lineage_attestation: { ...value.lineage_attestation, resolved_current_candidate_package_digest: digest("f") } })],
    ["FV-RESOLVER-007 malformed digest", (value: FinalVerifierLineageResolutionV1) => ({ ...value, lineage_attestation: { ...value.lineage_attestation, source_safety_attestation_digest: "sha256:no" } })],
  ])("%s", (_label, transform) => {
    const resolution = lineageResolutionFixture();
    expect(() => assertResolution(transform(resolution) as unknown)).toThrow();
  });

  it("FV-RESOLVER-008 rejects incomplete current package schema", () => {
    const resolution = lineageResolutionFixture();
    const { candidates: _removed, ...incomplete } = resolution.current_package;
    expect(() => assertResolution(mutate(resolution, { current_package: incomplete as typeof resolution.current_package }))).toThrow();
  });

  it("FV-RESOLVER-009 revised response requires source_package", () => {
    const source = sourceCandidatePackageFixture();
    const current = revisedPackageFixture({ sourcePackage: source });
    const resolution = lineageResolutionFixture({ currentPackage: current, sourcePackage: source });
    const { source_package: _removed, ...partial } = resolution;
    expect(() => assertResolution(partial, current.package_digest)).toThrow(/revision_markers_incomplete/);
  });

  it("FV-RESOLVER-010 rejects noncanonical source package", () => {
    const source = sourceCandidatePackageFixture();
    const current = revisedPackageFixture({ sourcePackage: source });
    const resolution = lineageResolutionFixture({ currentPackage: current, sourcePackage: source });
    expect(() => assertResolution(mutate(resolution, { source_package: { ...source, package_digest: digest("9") } }), current.package_digest)).toThrow();
  });

  it("FV-RESOLVER-011 rejects source metadata/attestation mismatch", () => {
    const source = sourceCandidatePackageFixture();
    const current = revisedPackageFixture({ sourcePackage: source });
    const resolution = lineageResolutionFixture({ currentPackage: current, sourcePackage: source });
    expect(() => assertResolution(mutate(resolution, { source_safety_attestation: { ...resolution.source_safety_attestation, safety_policy_version: "forged" } }), current.package_digest)).toThrow();
  });

  it("FV-RESOLVER-012 rejects boolean/digest-only forged provenance before downstream", async () => {
    const counters = createFinalVerifierCallCounters();
    const options = coreOptionsFixture({ counters });
    const artifact = await verifyFinalVerifierCoreV1(verifyCoreArgs, {
      ...options,
      finalVerifierLineageResolver: { resolveFinalVerifierLineageV1: () => ({ verified: true, provenance_ok: true, fingerprint: digest("1") }) as unknown as FinalVerifierLineageResolutionV1 },
    });
    expect(artifact.reason_codes).toContain("candidate_package_lineage_provenance_unverifiable");
    expect(counters.finalVerifierLineageResolver).toBe(0);
    expect(counters.lockedSnapshotResolver + counters.evidenceBundleResolver + counters.safetyFeedbackResolver + counters.finalVerificationStorePut).toBe(0);
  });

  it("FV-RESOLVER-013 rejects revision invariant mismatch", () => {
    const source = sourceCandidatePackageFixture();
    const current = revisedPackageFixture({ sourcePackage: source, revisionNumber: 2 });
    const resolution = lineageResolutionFixture({ currentPackage: current, sourcePackage: source });
    expect(() => assertResolution(resolution, current.package_digest)).toThrow(/revision_number_mismatch/);
  });

  it.each([
    ["FV-RESOLVER-014 supersedes only", { revision_number: 0, supersedes_package_id: "candidate_package_v1_00000000000000000000000000000000", revision_metadata: undefined }],
    ["FV-RESOLVER-018 revision number only", { revision_number: 1, supersedes_package_id: undefined, revision_metadata: undefined }],
  ])("%s rejects partial markers", (_label, currentPatch) => {
    const base = sourceCandidatePackageFixture();
    const current = { ...base, ...currentPatch };
    const resolution = lineageResolutionFixture({ currentPackage: current as typeof base, sourcePackage: base });
    expect(() => assertResolution(resolution, current.package_digest)).toThrow();
  });

  it("FV-RESOLVER-015 accepts legal producer ref bound separately from package ID", () => {
    const resolution = lineageResolutionFixture();
    const accepted = assertResolution(resolution);
    expect(accepted.current_package.candidate_package_id).not.toBe(verifyArgs.candidate_package_ref);
  });

  it("FV-RESOLVER-016 revised happy path unlocks only the immutable retained candidate", async () => {
    const source = sourceCandidatePackageFixture();
    const current = revisedPackageFixture({ sourcePackage: source });
    const artifact = await verifyFinalVerifierCoreV1({ ...verifyCoreArgs, candidate_package_digest: current.package_digest }, coreOptionsFixture({ candidatePackage: current, sourcePackage: source }));
    expect(artifact.execution_status).toBe("passed");
    expect(artifact.reason_codes).toEqual([]);
    expect(artifact.display_allowed).toBe(true);
    expect(artifact.display_candidate_ids).toEqual(["candidate_1"]);
  });

  it("FV-RESOLVER-017 accepts exact unrevised resolution without source_package", () => {
    const resolution = lineageResolutionFixture();
    expect(resolution.source_package).toBeUndefined();
    expect(assertResolution(resolution).current_package.candidate_package_id).toBe(resolution.current_package.candidate_package_id);
  });

  it("FV-RESOLVER-017 accepts a supplied canonical-equal cloned source_package", async () => {
    const resolution = lineageResolutionFixture();
    const supplied = { ...structuredClone(resolution), source_package: structuredClone(resolution.current_package) };
    expect(assertResolution(supplied).source_package).toEqual(resolution.current_package);
    const artifact = await verifyFinalVerifierCoreV1(verifyCoreArgs, coreOptionsFixture({ lineageResolution: supplied }));
    expect(artifact.reason_codes).toEqual([]);
    expect(artifact.display_allowed).toBe(true);
  });

  it("FV-RESOLVER-018 rejects equal identity markers with a semantically mismatched source body", async () => {
    const resolution = lineageResolutionFixture();
    const current = structuredClone(resolution.current_package);
    const source = {
      ...current,
      candidates: current.candidates.map((candidate, index) => index === 0
        ? { ...candidate, rationale: "semantic mismatch under stale canonical identity" }
        : candidate),
    };
    const supplied = { ...structuredClone(resolution), source_package: source };
    expect(() => assertResolution(supplied)).toThrow();
    const artifact = await verifyFinalVerifierCoreV1(verifyCoreArgs, coreOptionsFixture({ lineageResolution: supplied }));
    expect(artifact.reason_codes).toContain("candidate_package_lineage_provenance_unverifiable");
    expect(artifact.display_allowed).toBe(false);
  });

  it("FV-RESOLVER-019 and FV-SAFETY-REF-008 bind canonical sibling source attestation digest", () => {
    const resolution = lineageResolutionFixture();
    expect(resolution.lineage_attestation.source_safety_attestation_digest).toBe(computeSourceSafetyAttestationDigestV1(resolution.source_safety_attestation));
    const accepted = assertResolution(resolution);
    expect(accepted.lineage_attestation.source_candidate_package_id).toBe(accepted.current_package.candidate_package_id);
  });
});
