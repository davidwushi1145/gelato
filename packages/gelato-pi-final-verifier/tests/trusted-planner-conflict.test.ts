import { describe, expect, it } from "vitest";
import type { CandidatePackageV1, PlannerCandidateV1 } from "@gelato/schemas";
import { verifyFinalVerifierCoreV1 } from "../src/core.ts";
import { createFinalVerifierTools } from "../src/tools/final-verifier-tools.ts";
import {
  coreOptionsFixture,
  digest,
  restampCandidatePackage,
  revisedPackageFixture,
  safetyFeedbackFixture,
  sourceCandidatePackageFixture,
  verifyArgs,
  verifyCoreArgs,
} from "./fixtures.ts";

const CONFLICT_REASON = "planner_governed_claim_conflict_v1";
const EXACT_MARKERS = [
  "canonical_matcher_recomputed_from_planner_context",
  "claim_conflicts_with_binding_or_patient_predicates",
] as const;

function abstainCandidate(missingInformation: readonly string[] = EXACT_MARKERS): PlannerCandidateV1 {
  return {
    candidate_id: "candidate_1",
    candidate_category: "abstain",
    rationale: "free text is non-authoritative",
    planner_confidence: 0.1,
    patient_evidence_refs: [],
    knowledge_supports: [],
    missing_information: [...missingInformation],
    safety_questions: [],
    requires_safety_review: false,
  };
}

function trustedConflictSource(overrides: Partial<CandidatePackageV1> = {}): CandidatePackageV1 {
  return sourceCandidatePackageFixture({
    candidates: [abstainCandidate()],
    readiness_buckets: {
      ready_for_safety_review: [],
      blocked_by_missing_information: [],
      reference_only: [],
      abstain: ["candidate_1"],
    },
    policy_summary: {
      resolver_proven: true,
      generated_from: "trusted_context_resolver",
    },
    ...overrides,
  });
}

function revisedFrom(source: CandidatePackageV1, overrides: Partial<CandidatePackageV1> = {}): CandidatePackageV1 {
  return revisedPackageFixture({ sourcePackage: source, overrides });
}

async function verifyConflictLineage(input: {
  source?: CandidatePackageV1;
  current?: CandidatePackageV1;
  decisions?: ReturnType<typeof safetyFeedbackFixture>["decisions"];
  evidenceRefs?: readonly string[];
} = {}) {
  const source = input.source ?? trustedConflictSource();
  const current = input.current ?? revisedFrom(source);
  const feedback = safetyFeedbackFixture({
    source_candidate_package_id: source.candidate_package_id,
    source_candidate_package_digest: source.package_digest,
    snapshot_digest: source.snapshot_digest,
    planner_context_digest: source.planner_context_digest,
    decisions: input.decisions ?? [],
  });
  return verifyFinalVerifierCoreV1(
    { ...verifyCoreArgs, candidate_package_digest: current.package_digest },
    coreOptionsFixture({
      candidatePackage: current,
      sourcePackage: source,
      feedback,
      attestation: {
        aggregate_decision: input.decisions?.[0]?.decision ?? "abstain",
        aggregate_severity: input.decisions?.[0]?.severity ?? "low",
      },
      ...(input.evidenceRefs === undefined ? {} : { evidenceRefs: input.evidenceRefs }),
    }),
  );
}

function restampCurrent(current: CandidatePackageV1, overrides: Partial<CandidatePackageV1>): CandidatePackageV1 {
  return restampCandidatePackage({ ...structuredClone(current), ...structuredClone(overrides) });
}

describe("approved resolver-proven Planner conflict propagation", () => {
  it("adds only the stable reason after the exact trusted source/current predicate passes", async () => {
    const artifact = await verifyConflictLineage();

    expect(artifact.execution_status).toBe("passed");
    expect(artifact.decision).toBe("abstain");
    expect(artifact.display_allowed).toBe(false);
    expect(artifact.reason_codes).toEqual([CONFLICT_REASON]);
  });

  it.each([
    {
      name: "free-text conflict without the exact marker pair",
      markers: ["possible conflict in rationale"],
    },
    {
      name: "substring marker",
      markers: ["canonical_matcher_recomputed_from_planner_context", "claim_conflicts_with_binding"],
    },
    {
      name: "case-variant marker",
      markers: ["canonical_matcher_recomputed_from_planner_context", "CLAIM_CONFLICTS_WITH_BINDING_OR_PATIENT_PREDICATES"],
    },
  ])("rejects $name", async ({ markers }) => {
    const source = trustedConflictSource({ candidates: [abstainCandidate(markers)] });
    const artifact = await verifyConflictLineage({ source });
    expect(artifact.reason_codes).not.toContain(CONFLICT_REASON);
  });

  it.each([
    { name: "unproven resolver", policy: { resolver_proven: false, generated_from: "trusted_context_resolver" } },
    { name: "direct compatibility provenance", policy: { resolver_proven: true, generated_from: "non_production_direct_context_compat" } },
  ])("rejects $name", async ({ policy }) => {
    const source = trustedConflictSource({ policy_summary: policy });
    const artifact = await verifyConflictLineage({ source });
    expect(artifact.reason_codes).not.toContain(CONFLICT_REASON);
  });

  it("rejects source/current marker asymmetry", async () => {
    const source = trustedConflictSource();
    const current = revisedFrom(source);
    const asymmetricCurrent = restampCurrent(current, {
      candidates: [abstainCandidate([EXACT_MARKERS[0]])],
    });
    const artifact = await verifyConflictLineage({ source, current: asymmetricCurrent });
    expect(artifact.reason_codes).not.toContain(CONFLICT_REASON);
  });

  it("rejects markers split across different abstain candidates", async () => {
    const first = abstainCandidate([EXACT_MARKERS[0]]);
    const second = { ...abstainCandidate([EXACT_MARKERS[1]]), candidate_id: "candidate_2" };
    const source = trustedConflictSource({
      candidates: [first, second],
      readiness_buckets: {
        ready_for_safety_review: [],
        blocked_by_missing_information: [],
        reference_only: [],
        abstain: [first.candidate_id, second.candidate_id],
      },
    });
    const artifact = await verifyConflictLineage({ source });
    expect(artifact.reason_codes).not.toContain(CONFLICT_REASON);
  });

  it("requires a distinct validated current revision", async () => {
    const source = trustedConflictSource();
    const artifact = await verifyConflictLineage({ source, current: source });
    expect(artifact.reason_codes).not.toContain(CONFLICT_REASON);
  });

  it("rejects an actionable/Safety-reviewable marker carrier", async () => {
    const source = trustedConflictSource({
      candidates: [{
        ...abstainCandidate(),
        action: { kind: "diagnostic_test", test_code: "caller_spoof", test_name: "Not trusted for conflict discovery" },
        requires_safety_review: true,
      }],
      readiness_buckets: {
        ready_for_safety_review: ["candidate_1"],
        blocked_by_missing_information: [],
        reference_only: [],
        abstain: [],
      },
    });
    const current = revisedFrom(source);
    const artifact = await verifyConflictLineage({
      source,
      current,
      decisions: [{ candidate_id: "candidate_1", decision: "allow", severity: "low", reason_codes: ["no_safety_findings"] }],
    });
    expect(artifact.reason_codes).not.toContain(CONFLICT_REASON);
  });

  it("does not reclassify an unrelated evidence failure", async () => {
    const artifact = await verifyConflictLineage({ evidenceRefs: [] });
    expect(artifact.reason_codes).not.toContain(CONFLICT_REASON);
    expect(artifact.reason_codes).toContain("evidence_bundle_validation_error");
  });

  it("does not reclassify digest or Safety-attestation tampering", async () => {
    const source = trustedConflictSource();
    const current = revisedFrom(source);
    const feedback = safetyFeedbackFixture({
      source_candidate_package_id: source.candidate_package_id,
      source_candidate_package_digest: source.package_digest,
      snapshot_digest: source.snapshot_digest,
      planner_context_digest: source.planner_context_digest,
      decisions: [],
    });
    const options = coreOptionsFixture({
      candidatePackage: current,
      sourcePackage: source,
      feedback,
      attestation: { aggregate_decision: "allow", aggregate_severity: "low" },
    });

    const digestTamper = await verifyFinalVerifierCoreV1(
      { ...verifyCoreArgs, candidate_package_digest: digest("f") },
      options,
    );
    expect(digestTamper.reason_codes).not.toContain(CONFLICT_REASON);
    expect(digestTamper.execution_status).toBe("unavailable");

    const attestationTamper = await verifyFinalVerifierCoreV1(
      { ...verifyCoreArgs, candidate_package_digest: current.package_digest },
      options,
    );
    expect(attestationTamper.reason_codes).not.toContain(CONFLICT_REASON);
    expect(attestationTamper.reason_codes).toContain("source_safety_attestation_aggregate_mismatch");
  });

  it("rejects caller-supplied marker bodies at the closed public tool boundary", async () => {
    const [verify] = createFinalVerifierTools({ trustedResolvers: coreOptionsFixture() });
    if (!verify) throw new Error("verify_tool_missing");
    const result = await verify.execute("caller-spoof", {
      ...verifyArgs,
      caller_conflict_markers: EXACT_MARKERS,
    });
    expect(result.details.reason_codes).toEqual(["final_verifier_arguments_invalid"]);
    expect(result.details.reason_codes).not.toContain(CONFLICT_REASON);
  });
});
