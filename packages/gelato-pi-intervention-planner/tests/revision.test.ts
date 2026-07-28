import { describe, expect, it } from "vitest";
import {
  computeSafetyFeedbackDigestV1,
  stampCandidatePackageIdentityV1,
  validateCandidatePackageCanonicalIdentityV1,
  type CandidatePackageV1,
  type PlannerCandidateV1,
  type SafetyFeedbackV1,
} from "@gelato/schemas";
import { RankCandidatesParams, ReviseFromSafetyParams } from "../src/schemas.ts";
import { assertClosedArgs } from "../src/policy/validators.ts";
import { buildRevisedCandidatePackageFromSafety, createInterventionPlannerTools, type InterventionPlannerToolOptions, type TrustedRevisionStorePutArgs } from "../src/tools/intervention-planner-tools.ts";
import { bindingFixture, candidatePackageFixture, safetyFeedbackFixture } from "./fixtures.ts";

function revisionTool(options: InterventionPlannerToolOptions = {}) {
  const found = createInterventionPlannerTools(options).find((item) => item.name === "pi_intervention_planner.revise_from_safety");
  if (!found) throw new Error("missing revise_from_safety tool");
  return found;
}

function restampPackage(source: CandidatePackageV1, patch: Partial<Omit<CandidatePackageV1, "candidate_package_id" | "package_digest">> = {}): CandidatePackageV1 {
  const { candidate_package_id: _id, package_digest: _digest, ...base } = source;
  return stampCandidatePackageIdentityV1({ ...base, ...patch });
}

function readyOnlyPackage(): CandidatePackageV1 {
  const ready = candidatePackageFixture.candidates.find((candidate) => candidate.candidate_id === "cand-ready")!;
  return restampPackage(candidatePackageFixture, {
    candidates: [ready],
    readiness_buckets: {
      ready_for_safety_review: [ready.candidate_id],
      blocked_by_missing_information: [],
      reference_only: [],
      abstain: [],
    },
  });
}

function twoReadyPackage(): CandidatePackageV1 {
  const ready = candidatePackageFixture.candidates.find((candidate) => candidate.candidate_id === "cand-ready")!;
  const second = { ...ready, candidate_id: "cand-ready-2" };
  return restampPackage(candidatePackageFixture, {
    candidates: [ready, second],
    readiness_buckets: {
      ready_for_safety_review: [ready.candidate_id, second.candidate_id],
      blocked_by_missing_information: [],
      reference_only: [],
      abstain: [],
    },
  });
}

function referenceOnlyPackage(): CandidatePackageV1 {
  const source = candidatePackageFixture.candidates.find((candidate) => candidate.candidate_id === "cand-missing")!;
  const refCandidate: PlannerCandidateV1 = {
    ...source,
    candidate_id: "cand-reference",
    candidate_category: "reference_only",
    rationale: "Reference-only material cannot drive an action.",
    missing_information: [],
  };
  return restampPackage(candidatePackageFixture, {
    candidates: [refCandidate],
    readiness_buckets: {
      ready_for_safety_review: [],
      blocked_by_missing_information: [],
      reference_only: [refCandidate.candidate_id],
      abstain: [],
    },
  });
}

function feedbackFor(source: CandidatePackageV1, decisions: SafetyFeedbackV1["decisions"], patch: Partial<SafetyFeedbackV1> = {}): SafetyFeedbackV1 {
  return {
    schema_version: "safety_feedback.v1",
    safety_review_id: "safety-review-1",
    source_candidate_package_id: source.candidate_package_id,
    source_candidate_package_digest: source.package_digest,
    snapshot_digest: source.snapshot_digest,
    planner_context_digest: source.planner_context_digest,
    safety_policy_version: "safety_policy.v1",
    decisions,
    ...patch,
  };
}

function memoryRevisionStore() {
  const records = new Map<string, { fingerprint: string; candidate_package: CandidatePackageV1; candidate_package_ref: string }>();
  const calls: TrustedRevisionStorePutArgs[] = [];
  return {
    calls,
    records,
    store: {
      putIfAbsent(input: TrustedRevisionStorePutArgs) {
        calls.push(input);
        const existing = records.get(input.idempotency_key);
        if (!existing) {
          const candidate_package_ref = `revision-ref-${records.size + 1}`;
          records.set(input.idempotency_key, { fingerprint: input.fingerprint, candidate_package: input.candidate_package, candidate_package_ref });
          return { status: "created" as const, candidate_package: input.candidate_package, candidate_package_ref, fingerprint: input.fingerprint };
        }
        if (existing.fingerprint !== input.fingerprint) return { status: "conflict" as const, existing_fingerprint: existing.fingerprint };
        return { status: "replayed" as const, candidate_package: existing.candidate_package, candidate_package_ref: existing.candidate_package_ref, fingerprint: existing.fingerprint };
      },
    },
  };
}

function resolverOptions(source: CandidatePackageV1, feedback: SafetyFeedbackV1, options: InterventionPlannerToolOptions = {}) {
  const revision = memoryRevisionStore();
  return {
    revision,
    options: {
      trustedRuntimeClock: () => "2026-06-25T00:00:00.000Z",
      trustedCandidatePackageStore: { resolve: () => source },
      trustedSafetyFeedbackStore: { resolve: () => ({ safety_feedback: feedback, safety_feedback_digest: computeSafetyFeedbackDigestV1(feedback) }) },
      trustedRevisionStore: revision.store,
      ...options,
    } satisfies InterventionPlannerToolOptions,
  };
}

async function revise(source: CandidatePackageV1, feedback: SafetyFeedbackV1, options: InterventionPlannerToolOptions = {}) {
  const resolved = resolverOptions(source, feedback, options);
  const result = await revisionTool(resolved.options).execute("revise-test", {
    binding: source.binding,
    candidate_package_ref: "candidate-package-ref-1",
    safety_feedback_ref: "safety-feedback-ref-1",
  });
  return { result, revision: resolved.revision };
}

describe("intervention-planner Goal 3 safety revision", () => {
  it("exposes a production refs-only parameter contract", () => {
    expect(Object.keys(ReviseFromSafetyParams.properties)).toEqual(["binding", "candidate_package_ref", "safety_feedback_ref"]);
    expect(ReviseFromSafetyParams.required).toEqual(["binding", "candidate_package_ref", "safety_feedback_ref"]);
  });

  it("blocks direct JSON by default, allows explicit compat with warning, and rejects direct+ref ambiguity", async () => {
    const directDefault = await revisionTool().execute("rev-direct-default", {
      binding: candidatePackageFixture.binding,
      candidate_package: candidatePackageFixture,
      safety_feedback: safetyFeedbackFixture,
    });
    expect(directDefault.details.status).toBe("blocked");
    expect(directDefault.details.reason_codes).toContain("direct_revision_json_untrusted");

    const revision = memoryRevisionStore();
    const directCompat = await revisionTool({
      allowDirectRevisionCompat: true,
      trustedRuntimeClock: () => "2026-06-25T00:00:00.000Z",
      trustedRevisionStore: revision.store,
    }).execute("rev-direct-compat", {
      binding: candidatePackageFixture.binding,
      candidate_package: candidatePackageFixture,
      safety_feedback: safetyFeedbackFixture,
    });
    expect(directCompat.details.status).toBe("passed");
    expect(directCompat.details.reason_codes).toContain("direct_revision_json_untrusted_compat");
    expect(directCompat.details.warnings).toContain("non_production_direct_revision_compat_used");

    const directAndRef = await revisionTool({
      allowDirectRevisionCompat: true,
      trustedRuntimeClock: () => "2026-06-25T00:00:00.000Z",
      trustedRevisionStore: memoryRevisionStore().store,
    }).execute("rev-direct-and-ref", {
      binding: candidatePackageFixture.binding,
      candidate_package_ref: "candidate-package-ref-1",
      safety_feedback_ref: "safety-feedback-ref-1",
      candidate_package: candidatePackageFixture,
      safety_feedback: safetyFeedbackFixture,
    });
    expect(directAndRef.details.status).toBe("blocked");
    expect(directAndRef.details.reason_codes).toContain("revision_ref_direct_json_mutually_exclusive");
  });

  it("returns unavailable when production candidate-package or safety-feedback resolvers are absent", async () => {
    const noPackageResolver = await revisionTool().execute("rev-no-package-resolver", {
      binding: candidatePackageFixture.binding,
      candidate_package_ref: "candidate-package-ref-1",
      safety_feedback_ref: "safety-feedback-ref-1",
    });
    expect(noPackageResolver.details.status).toBe("unavailable");
    expect(noPackageResolver.details.reason_codes).toContain("trusted_candidate_package_resolver_unavailable");
    expect(noPackageResolver.details.candidate_package).toBeUndefined();

    const noFeedbackResolver = await revisionTool({
      trustedCandidatePackageStore: { resolve: () => candidatePackageFixture },
    }).execute("rev-no-feedback-resolver", {
      binding: candidatePackageFixture.binding,
      candidate_package_ref: "candidate-package-ref-1",
      safety_feedback_ref: "safety-feedback-ref-1",
    });
    expect(noFeedbackResolver.details.status).toBe("unavailable");
    expect(noFeedbackResolver.details.reason_codes).toContain("trusted_safety_feedback_resolver_unavailable");
    expect(noFeedbackResolver.details.candidate_package).toBeUndefined();
  });

  it("applies allow and warn without changing retained action/evidence/support/id", async () => {
    const sourceBefore = JSON.stringify(candidatePackageFixture);
    const warn = feedbackFor(candidatePackageFixture, [{
      candidate_id: "cand-ready",
      decision: "warn",
      severity: "medium",
      reason_codes: ["monitor_toxicity"],
      added_safety_questions: ["Confirm ECOG before use."],
    }]);
    const { result } = await revise(candidatePackageFixture, warn);
    expect(result.details.status).toBe("passed");
    const revised = result.details.candidate_package as CandidatePackageV1;
    const sourceReady = candidatePackageFixture.candidates[0];
    const revisedReady = revised.candidates.find((candidate) => candidate.candidate_id === "cand-ready")!;
    expect(revisedReady.candidate_category).toBe(sourceReady.candidate_category);
    expect(revisedReady.action).toEqual(sourceReady.action);
    expect(revisedReady.patient_evidence_refs).toEqual(sourceReady.patient_evidence_refs);
    expect(revisedReady.knowledge_supports).toEqual(sourceReady.knowledge_supports);
    expect(revisedReady.safety_questions).toEqual(expect.arrayContaining(["Confirm ECOG before use.", "safety_reason:monitor_toxicity"]));
    expect(revised.revision_metadata?.downgraded_candidate_ids).toEqual(["cand-ready"]);
    expect(JSON.stringify(candidatePackageFixture)).toBe(sourceBefore);
    expect(candidatePackageFixture.package_digest).toBe(JSON.parse(sourceBefore).package_digest);

    const allow = feedbackFor(candidatePackageFixture, [{ candidate_id: "cand-ready", decision: "allow", severity: "low", reason_codes: ["acceptable"] }], { safety_review_id: "safety-review-allow" });
    const allowResult = await revise(candidatePackageFixture, allow);
    expect(allowResult.result.details.status).toBe("passed");
    const allowPackage = allowResult.result.details.candidate_package as CandidatePackageV1;
    expect(allowPackage.candidates.find((candidate) => candidate.candidate_id === "cand-ready")?.safety_questions).toEqual(sourceReady.safety_questions);
    expect(allowPackage.revision_metadata?.downgraded_candidate_ids).toEqual([]);
  });

  it("moves require_review ready candidates to missing-information and preserves clinical fields", async () => {
    const feedback = feedbackFor(candidatePackageFixture, [{
      candidate_id: "cand-ready",
      decision: "require_review",
      severity: "high",
      reason_codes: ["cardiology_review_required"],
      requested_information: ["baseline_qtc"],
    }]);
    const { result } = await revise(candidatePackageFixture, feedback);
    expect(result.details.status).toBe("passed");
    expect(result.details.planning_outcome).toBe("missing_information");
    const revised = result.details.candidate_package as CandidatePackageV1;
    const moved = revised.candidates.find((candidate) => candidate.candidate_id === "cand-ready")!;
    expect(moved.candidate_category).toBe("blocked_by_missing_information");
    expect(moved.requires_safety_review).toBe(false);
    expect(moved.action).toEqual(candidatePackageFixture.candidates[0].action);
    expect(moved.patient_evidence_refs).toEqual(candidatePackageFixture.candidates[0].patient_evidence_refs);
    expect(moved.knowledge_supports).toEqual(candidatePackageFixture.candidates[0].knowledge_supports);
    expect(moved.missing_information).toEqual(expect.arrayContaining(["baseline_qtc", "safety_review_required:cardiology_review_required"]));
    expect(revised.readiness_buckets.ready_for_safety_review).toEqual([]);
    expect(revised.readiness_buckets.blocked_by_missing_information).toEqual(expect.arrayContaining(["cand-ready", "cand-missing"]));
    expect(revised.policy_summary.downstream_safety_review_required).toBe(true);
  });

  it("removes block/abstain targets and derives planning outcome from remaining revised buckets", async () => {
    const block = feedbackFor(candidatePackageFixture, [{ candidate_id: "cand-ready", decision: "block", severity: "critical", reason_codes: ["contraindicated"] }]);
    const blockResult = await revise(candidatePackageFixture, block);
    expect(blockResult.result.details.status).toBe("passed");
    expect(blockResult.result.details.planning_outcome).toBe("missing_information");
    const blockedPackage = blockResult.result.details.candidate_package as CandidatePackageV1;
    expect(blockedPackage.candidates.map((candidate) => candidate.candidate_id)).not.toContain("cand-ready");
    expect(blockedPackage.revision_metadata?.removed_candidate_ids).toEqual(["cand-ready"]);
    expect(blockedPackage.revision_metadata?.block_reason_codes).toEqual(["contraindicated"]);

    const sourceReadyOnly = readyOnlyPackage();
    const abstain = feedbackFor(sourceReadyOnly, [{ candidate_id: "cand-ready", decision: "abstain", severity: "medium", reason_codes: ["insufficient_safe_path"] }]);
    const abstainResult = await revise(sourceReadyOnly, abstain);
    expect(abstainResult.result.details.status).toBe("passed");
    expect(abstainResult.result.details.planning_outcome).toBe("abstain");
    expect((abstainResult.result.details.candidate_package as CandidatePackageV1).candidates).toEqual([]);

    const sourceReference = referenceOnlyPackage();
    const referenceResult = await revise(sourceReference, feedbackFor(sourceReference, []));
    expect(referenceResult.result.details.status).toBe("passed");
    expect(referenceResult.result.details.planning_outcome).toBe("reference_only");
  });

  it("enforces canonical source-aware decision coverage before construction or persistence", async () => {
    const sourceReady = readyOnlyPackage();
    const readyWithoutDecision = feedbackFor(sourceReady, []);
    expect(() => buildRevisedCandidatePackageFromSafety({
      source: sourceReady,
      safetyFeedback: readyWithoutDecision,
      binding: sourceReady.binding,
      generatedAt: "2026-06-25T00:00:00.000Z",
      revisionPolicyVersion: "planner_safety_revision_policy.v1",
    })).toThrow(/missing_decisions|missing_candidate_decision/);
    const missing = await revise(sourceReady, readyWithoutDecision);
    expect(missing.result.details.status).toBe("blocked");
    expect(missing.result.details.reason_codes).toContain("safety_feedback_integrity_or_lineage_blocked");
    expect(missing.revision.calls).toHaveLength(0);

    const sourceTwoReady = twoReadyPackage();
    const incomplete = await revise(sourceTwoReady, feedbackFor(sourceTwoReady, [{
      candidate_id: "cand-ready",
      decision: "allow",
      severity: "low",
      reason_codes: ["incomplete_ready_set"],
    }]));
    expect(incomplete.result.details.status).toBe("blocked");
    expect(incomplete.result.details.reason_codes).toContain("safety_feedback_integrity_or_lineage_blocked");
    expect(incomplete.revision.calls).toHaveLength(0);

    const sourceReference = referenceOnlyPackage();
    const synthetic = feedbackFor(sourceReference, [{
      candidate_id: "cand-reference",
      decision: "allow",
      severity: "low",
      reason_codes: ["synthetic_non_actionable_decision"],
    }]);
    const nonActionable = await revise(sourceReference, synthetic);
    expect(nonActionable.result.details.status).toBe("blocked");
    expect(nonActionable.result.details.reason_codes).toContain("safety_feedback_integrity_or_lineage_blocked");
    expect(nonActionable.revision.calls).toHaveLength(0);

    const validEmpty = await revise(sourceReference, feedbackFor(sourceReference, []));
    expect(validEmpty.result.details.status).toBe("passed");
    expect(validEmpty.revision.calls).toHaveLength(1);

    const complete = await revise(sourceReady, feedbackFor(sourceReady, [{
      candidate_id: "cand-ready",
      decision: "allow",
      severity: "low",
      reason_codes: ["complete_ready_set"],
    }]));
    expect(complete.result.details.status).toBe("passed");
    expect(complete.revision.calls).toHaveLength(1);
  });

  it("applies source-aware validation in direct compatibility mode", async () => {
    const source = readyOnlyPackage();
    const revision = memoryRevisionStore();
    const result = await revisionTool({
      allowDirectRevisionCompat: true,
      trustedRuntimeClock: () => "2026-06-25T00:00:00.000Z",
      trustedRevisionStore: revision.store,
    }).execute("rev-direct-source-aware", {
      binding: source.binding,
      candidate_package: source,
      safety_feedback: feedbackFor(source, []),
    });
    expect(result.details.status).toBe("blocked");
    expect(result.details.reason_codes).toContain("safety_feedback_integrity_or_lineage_blocked");
    expect(revision.calls).toHaveLength(0);

    const zeroActionable = referenceOnlyPackage();
    const validRevision = memoryRevisionStore();
    const valid = await revisionTool({
      allowDirectRevisionCompat: true,
      trustedRuntimeClock: () => "2026-06-25T00:00:00.000Z",
      trustedRevisionStore: validRevision.store,
    }).execute("rev-direct-zero-actionable", {
      binding: zeroActionable.binding,
      candidate_package: zeroActionable,
      safety_feedback: feedbackFor(zeroActionable, []),
    });
    expect(valid.details.status).toBe("passed");
    expect(validRevision.calls).toHaveLength(1);
  });

  it("fails closed for duplicate/unknown decisions, action injection, lineage, and policy mismatches", async () => {
    const duplicate = feedbackFor(candidatePackageFixture, [
      { candidate_id: "cand-ready", decision: "allow", severity: "low", reason_codes: ["ok"] },
      { candidate_id: "cand-ready", decision: "warn", severity: "medium", reason_codes: ["dup"] },
    ]);
    const duplicateResult = await revise(candidatePackageFixture, duplicate);
    expect(duplicateResult.result.details.status).toBe("blocked");
    expect(duplicateResult.result.details.reason_codes).toEqual(expect.arrayContaining(["candidate_package_or_safety_feedback_lineage_blocked"]));
    expect(duplicateResult.revision.calls).toHaveLength(0);

    const unknown = feedbackFor(candidatePackageFixture, [{ candidate_id: "ghost", decision: "block", severity: "critical", reason_codes: ["unknown"] }]);
    const unknownResult = await revise(candidatePackageFixture, unknown);
    expect(unknownResult.result.details.status).toBe("blocked");
    expect(unknownResult.result.details.reason_codes).toEqual(expect.arrayContaining(["safety_feedback_integrity_or_lineage_blocked"]));
    expect(unknownResult.revision.calls).toHaveLength(0);

    const actionInjection = feedbackFor(candidatePackageFixture, [{ candidate_id: "cand-ready", decision: "warn", severity: "medium", reason_codes: ["bad"], action_payload: { kind: "medication", medication_code: "new" } } as any]);
    const actionResult = await revise(candidatePackageFixture, actionInjection);
    expect(actionResult.result.details.status).toBe("blocked");
    expect(actionResult.result.details.reason_codes).toEqual(expect.arrayContaining(["safety_feedback_integrity_or_lineage_blocked"]));

    const lineageMismatch = feedbackFor(candidatePackageFixture, [{ candidate_id: "cand-ready", decision: "allow", severity: "low", reason_codes: ["ok"] }], {
      source_candidate_package_digest: "sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    });
    const lineageResult = await revise(candidatePackageFixture, lineageMismatch);
    expect(lineageResult.result.details.status).toBe("blocked");
    expect(lineageResult.result.details.reason_codes).toEqual(expect.arrayContaining(["candidate_package_or_safety_feedback_lineage_blocked"]));

    const policyMismatch = feedbackFor(candidatePackageFixture, [{ candidate_id: "cand-ready", decision: "allow", severity: "low", reason_codes: ["ok"] }], {
      safety_policy_version: "safety_policy.v2",
    });
    const policyResult = await revise(candidatePackageFixture, policyMismatch);
    expect(policyResult.result.details.status).toBe("blocked");
    expect(policyResult.result.details.reason_codes).toContain("safety_policy_version_mismatch");

    const coordinatedV2 = await revise(candidatePackageFixture, policyMismatch, {
      expectedSafetyPolicyVersion: "safety_policy.v2",
    });
    expect(coordinatedV2.result.details.status).toBe("passed");
    expect(coordinatedV2.revision.calls).toHaveLength(1);
  });

  it("creates canonical immutable revised packages with lineage metadata", async () => {
    const sourceBefore = JSON.stringify(candidatePackageFixture);
    const feedback = feedbackFor(candidatePackageFixture, [{ candidate_id: "cand-ready", decision: "warn", severity: "medium", reason_codes: ["monitor"] }]);
    const { result } = await revise(candidatePackageFixture, feedback);
    expect(result.details.status).toBe("passed");
    const revised = result.details.candidate_package as CandidatePackageV1;
    expect(validateCandidatePackageCanonicalIdentityV1(revised).ok).toBe(true);
    expect(revised.revision_number).toBe(candidatePackageFixture.revision_number + 1);
    expect(revised.supersedes_package_id).toBe(candidatePackageFixture.candidate_package_id);
    expect(revised.candidate_package_id).not.toBe(candidatePackageFixture.candidate_package_id);
    expect(revised.package_digest).not.toBe(candidatePackageFixture.package_digest);
    expect(revised.revision_metadata).toMatchObject({
      source_safety_review_id: feedback.safety_review_id,
      source_candidate_package_id: candidatePackageFixture.candidate_package_id,
      source_candidate_package_digest: candidatePackageFixture.package_digest,
      removed_candidate_ids: [],
      downgraded_candidate_ids: ["cand-ready"],
    });
    expect(RankCandidatesParams.properties.candidate_package.properties.revision_metadata.required).toEqual(expect.arrayContaining([
      "source_candidate_package_id",
      "source_candidate_package_digest",
    ]));
    expect(() => assertClosedArgs({ binding: revised.binding, candidate_package: revised }, RankCandidatesParams, "pi_intervention_planner.rank_candidates")).not.toThrow();
    const { source_candidate_package_id: _id, ...metadataWithoutSourceId } = revised.revision_metadata!;
    expect(() => assertClosedArgs({
      binding: revised.binding,
      candidate_package: { ...revised, revision_metadata: metadataWithoutSourceId },
    }, RankCandidatesParams, "pi_intervention_planner.rank_candidates")).toThrow(/source_candidate_package_id/);
    expect(JSON.stringify(candidatePackageFixture)).toBe(sourceBefore);
  });

  it("replays identical idempotency keys and fails closed on fingerprint conflicts", async () => {
    const feedback = feedbackFor(candidatePackageFixture, [{ candidate_id: "cand-ready", decision: "warn", severity: "medium", reason_codes: ["monitor"] }]);
    const revision = memoryRevisionStore();
    const options: InterventionPlannerToolOptions = {
      trustedRuntimeClock: () => "2026-06-25T00:00:00.000Z",
      trustedCandidatePackageStore: { resolve: () => candidatePackageFixture },
      trustedSafetyFeedbackStore: { resolve: () => feedback },
      trustedRevisionStore: revision.store,
    };
    const first = await revisionTool(options).execute("rev-first", { binding: candidatePackageFixture.binding, candidate_package_ref: "candidate-package-ref-1", safety_feedback_ref: "safety-feedback-ref-1" });
    expect(first.details.status).toBe("passed");
    expect(first.details.reason_codes).toContain("revision_idempotency_created");
    const firstPackage = first.details.candidate_package as CandidatePackageV1;

    const replay = await revisionTool({ ...options, trustedRuntimeClock: () => "2026-06-25T00:00:05.000Z" }).execute("rev-replay", { binding: candidatePackageFixture.binding, candidate_package_ref: "candidate-package-ref-1", safety_feedback_ref: "safety-feedback-ref-1" });
    expect(replay.details.status).toBe("passed");
    expect(replay.details.reason_codes).toContain("revision_idempotency_replayed");
    expect((replay.details.candidate_package as CandidatePackageV1).package_digest).toBe(firstPackage.package_digest);

    const conflictFeedback = feedbackFor(candidatePackageFixture, [{ candidate_id: "cand-ready", decision: "block", severity: "critical", reason_codes: ["contraindicated"] }]);
    const conflict = await revisionTool({
      ...options,
      trustedSafetyFeedbackStore: { resolve: () => conflictFeedback },
    }).execute("rev-conflict", { binding: candidatePackageFixture.binding, candidate_package_ref: "candidate-package-ref-1", safety_feedback_ref: "safety-feedback-ref-1" });
    expect(conflict.details.status).toBe("blocked");
    expect(conflict.details.reason_codes).toContain("revision_idempotency_conflict");
  });
});
