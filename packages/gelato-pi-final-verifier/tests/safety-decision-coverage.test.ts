import { describe, expect, it } from "vitest";
import type { CandidatePackageV1, PlannerCandidateV1, SafetyCandidateDecisionV1 } from "@gelato/schemas";
import { verifyFinalVerifierCoreV1 } from "../src/core.ts";
import {
  coreOptionsFixture,
  candidatePackageFixture,
  restampCandidatePackage,
  revisedPackageFixture,
  safetyFeedbackFixture,
  sourceCandidatePackageFixture,
  verifyCoreArgs,
} from "./fixtures.ts";

async function verify(input: { current?: CandidatePackageV1; source?: CandidatePackageV1; decisions?: readonly SafetyCandidateDecisionV1[] } = {}) {
  const current = input.current ?? candidatePackageFixture();
  const source = input.source ?? (current.revision_number > 0 ? sourceCandidatePackageFixture() : current);
  const feedback = safetyFeedbackFixture({
    source_candidate_package_id: source.candidate_package_id,
    source_candidate_package_digest: source.package_digest,
    snapshot_digest: source.snapshot_digest,
    planner_context_digest: source.planner_context_digest,
    ...(input.decisions ? { decisions: input.decisions } : {}),
  });
  return verifyFinalVerifierCoreV1(
    { ...verifyCoreArgs, candidate_package_digest: current.package_digest },
    coreOptionsFixture({ candidatePackage: current, sourcePackage: source, feedback }),
  );
}

function reason(artifact: Awaited<ReturnType<typeof verify>>, code: string) {
  expect(artifact.display_allowed).toBe(false);
  expect(artifact.display_candidate_ids).toEqual([]);
  expect(artifact.reason_codes).toContain(code);
}

function secondCandidate(base: PlannerCandidateV1): PlannerCandidateV1 {
  return { ...structuredClone(base), candidate_id: "candidate_2", action: { ...structuredClone(base.action!), medication_code: "rxnorm:fixture-2" } } as PlannerCandidateV1;
}

function withoutAction(candidate: PlannerCandidateV1): PlannerCandidateV1 {
  const { action: _action, ...actionlessCandidate } = structuredClone(candidate);
  return actionlessCandidate as PlannerCandidateV1;
}

function asReferenceOnlySource(base: CandidatePackageV1, candidate: PlannerCandidateV1): CandidatePackageV1 {
  return restampCandidatePackage({
    ...base,
    candidates: [{ ...candidate, candidate_category: "reference_only", requires_safety_review: false }],
    readiness_buckets: {
      ready_for_safety_review: [],
      blocked_by_missing_information: [],
      reference_only: [candidate.candidate_id],
      abstain: [],
    },
  });
}

describe("Stage A per-candidate safety decision and revision coverage", () => {
  it("FV-SAFETY-001 rejects a missing decision", async () => reason(await verify({ decisions: [] }), "safety_decision_missing"));

  it("FV-SAFETY-002 rejects an added ready candidate without a source decision", async () => {
    const source = sourceCandidatePackageFixture();
    const added = secondCandidate(source.candidates[0]!);
    const current = revisedPackageFixture({ sourcePackage: source, overrides: { candidates: [...source.candidates, added], readiness_buckets: { ...source.readiness_buckets, ready_for_safety_review: ["candidate_1", "candidate_2"] } } });
    reason(await verify({ current, source }), "revised_candidate_injected");
  });

  it("FV-SAFETY-003 rejects duplicate allow decisions", async () => {
    const allow = { candidate_id: "candidate_1", decision: "allow", severity: "low", reason_codes: ["allow"] } as const;
    reason(await verify({ decisions: [allow, allow] }), "safety_decision_duplicate");
  });

  it("FV-SAFETY-004 rejects conflicting duplicate decisions", async () => {
    reason(await verify({ decisions: [
      { candidate_id: "candidate_1", decision: "allow", severity: "low", reason_codes: [] },
      { candidate_id: "candidate_1", decision: "block", severity: "critical", reason_codes: [] },
    ] }), "safety_decision_conflict");
  });

  it("FV-SAFETY-005 rejects an unknown candidate decision", async () => {
    reason(await verify({ decisions: [
      { candidate_id: "candidate_1", decision: "allow", severity: "low", reason_codes: [] },
      { candidate_id: "candidate_unknown", decision: "allow", severity: "low", reason_codes: [] },
    ] }), "safety_decision_unknown_candidate");
  });

  it.each(["warn", "require_review", "block", "abstain"] as const)("FV-SAFETY-006 keeps %s non-display", async (decision) => {
    const artifact = await verify({ decisions: [{ candidate_id: "candidate_1", decision, severity: decision === "block" ? "critical" : "high", reason_codes: [] }] });
    expect(artifact.display_candidate_ids).toEqual([]);
    expect(artifact.decision).not.toBe("allow_display");
  });

  it("FV-SAFETY-007 rejects revised candidate injection", async () => {
    const source = sourceCandidatePackageFixture();
    const added = secondCandidate(source.candidates[0]!);
    const current = revisedPackageFixture({ sourcePackage: source, overrides: { candidates: [...source.candidates, added], readiness_buckets: { ...source.readiness_buckets, ready_for_safety_review: ["candidate_1", "candidate_2"] } } });
    reason(await verify({ current, source }), "revised_candidate_injected");
  });

  it("FV-SAFETY-008 rejects retained action mutation", async () => {
    const source = sourceCandidatePackageFixture();
    const candidate = { ...source.candidates[0]!, action: { ...source.candidates[0]!.action!, medication_code: "rxnorm:mutated" } } as PlannerCandidateV1;
    const current = revisedPackageFixture({ sourcePackage: source, overrides: { candidates: [candidate] } });
    reason(await verify({ current, source }), "revised_candidate_action_mutated");
  });

  it("FV-SAFETY-008 accepts an immutable projection when both retained actions are omitted", async () => {
    const base = sourceCandidatePackageFixture();
    const source = asReferenceOnlySource(base, withoutAction(base.candidates[0]!));
    const current = revisedPackageFixture({ sourcePackage: source });
    const artifact = await verify({ current, source, decisions: [] });
    expect(artifact.check_results).toContainEqual({
      check_id: "candidate_revision_immutable_projection",
      status: "pass",
      reason_code: "candidate_revision_immutable_projection_passed",
    });
  });

  it("FV-SAFETY-008 rejects adding an action to an actionless retained candidate", async () => {
    const base = sourceCandidatePackageFixture();
    const source = asReferenceOnlySource(base, withoutAction(base.candidates[0]!));
    const candidate = { ...source.candidates[0]!, action: structuredClone(base.candidates[0]!.action) } as PlannerCandidateV1;
    const current = revisedPackageFixture({ sourcePackage: source, overrides: { candidates: [candidate] } });
    reason(await verify({ current, source, decisions: [] }), "revised_candidate_action_mutated");
  });

  it("FV-SAFETY-008 rejects removing an action from a retained candidate", async () => {
    const base = sourceCandidatePackageFixture();
    const source = asReferenceOnlySource(base, base.candidates[0]!);
    const current = revisedPackageFixture({ sourcePackage: source, overrides: { candidates: [withoutAction(source.candidates[0]!)] } });
    reason(await verify({ current, source, decisions: [] }), "revised_candidate_action_mutated");
  });

  it("FV-SAFETY-008 accepts canonically equal retained actions with reordered object keys", async () => {
    const source = sourceCandidatePackageFixture();
    const action = source.candidates[0]!.action!;
    const reorderedAction = Object.fromEntries(Object.entries(structuredClone(action)).reverse()) as PlannerCandidateV1["action"];
    const candidate = { ...source.candidates[0]!, action: reorderedAction } as PlannerCandidateV1;
    const current = revisedPackageFixture({ sourcePackage: source, overrides: { candidates: [candidate] } });
    const artifact = await verify({ current, source });
    expect(artifact.check_results).toContainEqual({
      check_id: "candidate_revision_immutable_projection",
      status: "pass",
      reason_code: "candidate_revision_immutable_projection_passed",
    });
  });

  it("FV-SAFETY-009 rejects retained patient evidence mutation", async () => {
    const source = sourceCandidatePackageFixture();
    const candidate = { ...source.candidates[0]!, patient_evidence_refs: ["patient_ref_1", "patient_ref_2"] };
    const current = revisedPackageFixture({ sourcePackage: source, overrides: { candidates: [candidate] } });
    reason(await verify({ current, source }), "revised_candidate_patient_evidence_mutated");
  });

  it("FV-SAFETY-010 rejects retained knowledge support mutation", async () => {
    const source = sourceCandidatePackageFixture();
    const support = { ...source.candidates[0]!.knowledge_supports[0]!, canonical_citation: "mutated" };
    const candidate = { ...source.candidates[0]!, knowledge_supports: [support] };
    const current = revisedPackageFixture({ sourcePackage: source, overrides: { candidates: [candidate] } });
    reason(await verify({ current, source }), "revised_candidate_knowledge_support_mutated");
  });

  it("FV-SAFETY-011 rejects revision metadata that disagrees with actual deletion", async () => {
    const source = sourceCandidatePackageFixture();
    const current = revisedPackageFixture({ sourcePackage: source, removedCandidateIds: ["candidate_1"] });
    reason(await verify({ current, source }), "revision_removed_candidate_ids_mismatch");
  });

  it("FV-SAFETY-011 accepts planner-canonical warn retention while requiring downgraded metadata", async () => {
    const source = sourceCandidatePackageFixture();
    const current = revisedPackageFixture({ sourcePackage: source, downgradedCandidateIds: ["candidate_1"] });
    const artifact = await verify({
      current,
      source,
      decisions: [{ candidate_id: "candidate_1", decision: "warn", severity: "medium", reason_codes: ["monitor"] }],
    });
    expect(artifact.reason_codes).not.toContain("revision_downgraded_candidate_ids_mismatch");
    expect(artifact.check_results).toContainEqual({
      check_id: "candidate_revision_immutable_projection",
      status: "pass",
      reason_code: "candidate_revision_immutable_projection_passed",
    });
  });

  it("FV-SAFETY-011 accepts planner-canonical require_review readiness downgrade", async () => {
    const source = sourceCandidatePackageFixture();
    const downgraded = {
      ...source.candidates[0]!,
      candidate_category: "blocked_by_missing_information" as const,
      missing_information: ["safety_review_required:cardiology"],
      requires_safety_review: false,
    };
    const current = revisedPackageFixture({
      sourcePackage: source,
      downgradedCandidateIds: ["candidate_1"],
      overrides: {
        candidates: [downgraded],
        readiness_buckets: {
          ready_for_safety_review: [],
          blocked_by_missing_information: ["candidate_1"],
          reference_only: [],
          abstain: [],
        },
      },
    });
    const artifact = await verify({
      current,
      source,
      decisions: [{ candidate_id: "candidate_1", decision: "require_review", severity: "high", reason_codes: ["cardiology"], requested_information: ["baseline_qtc"] }],
    });
    expect(artifact.check_results).toContainEqual({
      check_id: "candidate_revision_immutable_projection",
      status: "pass",
      reason_code: "candidate_revision_immutable_projection_passed",
    });
  });

  it.each(["block", "abstain"] as const)("FV-SAFETY-011 accepts planner-canonical %s deletion in removed metadata", async (decision) => {
    const source = sourceCandidatePackageFixture();
    const current = revisedPackageFixture({
      sourcePackage: source,
      removedCandidateIds: ["candidate_1"],
      overrides: {
        candidates: [],
        readiness_buckets: { ready_for_safety_review: [], blocked_by_missing_information: [], reference_only: [], abstain: [] },
      },
    });
    const artifact = await verify({
      current,
      source,
      decisions: [{ candidate_id: "candidate_1", decision, severity: decision === "block" ? "critical" : "medium", reason_codes: ["stop"] }],
    });
    expect(artifact.check_results).toContainEqual({
      check_id: "candidate_revision_immutable_projection",
      status: "pass",
      reason_code: "candidate_revision_immutable_projection_passed",
    });
  });

  it("FV-SAFETY-011 rejects deleting an allow candidate from current", async () => {
    const source = sourceCandidatePackageFixture();
    const current = revisedPackageFixture({
      sourcePackage: source,
      overrides: {
        candidates: [],
        readiness_buckets: { ready_for_safety_review: [], blocked_by_missing_information: [], reference_only: [], abstain: [] },
      },
    });
    reason(await verify({ current, source }), "revision_removed_candidate_ids_mismatch");
  });

  it.each(["block", "abstain"] as const)("FV-SAFETY-011 rejects retained %s candidates even when falsely declared downgraded", async (decision) => {
    const source = sourceCandidatePackageFixture();
    const retained = {
      ...source.candidates[0]!,
      candidate_category: "blocked_by_missing_information" as const,
      requires_safety_review: false,
    };
    const current = revisedPackageFixture({
      sourcePackage: source,
      downgradedCandidateIds: ["candidate_1"],
      overrides: {
        candidates: [retained],
        readiness_buckets: {
          ready_for_safety_review: [],
          blocked_by_missing_information: ["candidate_1"],
          reference_only: [],
          abstain: [],
        },
      },
    });
    reason(await verify({
      current,
      source,
      decisions: [{ candidate_id: "candidate_1", decision, severity: decision === "block" ? "critical" : "medium", reason_codes: ["stop"] }],
    }), "revision_removed_candidate_ids_mismatch");
  });

  it.each([
    ["overlap", ["candidate_1"], ["candidate_1"], "revision_metadata_sets_overlap"],
    ["unknown", ["candidate_unknown"], [], "revision_metadata_unknown_candidate"],
  ] as const)("FV-SAFETY-011 rejects %s revision metadata", async (_label, removed, downgraded, expectedReason) => {
    const source = sourceCandidatePackageFixture();
    const current = revisedPackageFixture({ sourcePackage: source, removedCandidateIds: removed, downgradedCandidateIds: downgraded });
    reason(await verify({ current, source }), expectedReason);
  });

  it("FV-SAFETY-012 never emits a partial display set", async () => {
    const source = sourceCandidatePackageFixture();
    const added = secondCandidate(source.candidates[0]!);
    const twoSource = restampCandidatePackage({ ...source, candidates: [...source.candidates, added], readiness_buckets: { ...source.readiness_buckets, ready_for_safety_review: ["candidate_1", "candidate_2"] } });
    const artifact = await verify({ current: twoSource, source: twoSource, decisions: [
      { candidate_id: "candidate_1", decision: "allow", severity: "low", reason_codes: [] },
      { candidate_id: "candidate_2", decision: "warn", severity: "medium", reason_codes: [] },
    ] });
    expect(artifact.display_candidate_ids).toEqual([]);
  });

  it("FV-SAFETY-013 validates structured indication evidence refs", async () => {
    const base = candidatePackageFixture();
    const candidate = { ...base.candidates[0]!, action: { ...base.candidates[0]!.action!, indication: { display: "x", source_evidence_refs: ["missing_ref"] } } } as PlannerCandidateV1;
    const current = restampCandidatePackage({ ...base, candidates: [candidate] });
    reason(await verify({ current, source: current }), "evidence_ref_unresolved");
  });

  it("FV-SAFETY-014 derives unrevised source proof from current and unlocks the exact complete set", async () => {
    const artifact = await verify();
    expect(artifact.check_results).toContainEqual({ check_id: "source_candidate_package_canonical_identity", status: "pass", reason_code: "source_candidate_package_canonical_identity_passed" });
    expect(artifact.reason_codes).toEqual([]);
    expect(artifact.display_allowed).toBe(true);
    expect(artifact.display_candidate_ids).toEqual(["candidate_1"]);
  });
});
