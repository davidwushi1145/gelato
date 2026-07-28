import { canonicalizeJsonV1, computeSafetyContextDigestV1, deriveSafetyContextRefV1, type TrustedSafetyContextResolverV1 } from "@gelato/schemas";
import { describe, expect, it, vi } from "vitest";
import { assertRegionalFeasibilityAuditV1 } from "../src/contracts/regional-feasibility-audit.ts";
import { createClinicalSafetyReviewTools } from "../src/tools/clinical-safety-review-tools.ts";
import { createInMemorySafetyReviewStore } from "../src/stores/in-memory-safety-review-store.ts";
import {
  ABSENT_CONTEXT_DIGEST,
  ABSENT_REGIONAL_POLICY_VERSION,
  EMPTY_ASSESSMENTS_DIGEST,
  deriveClinicalDecisionProjectionDigestV1,
} from "../src/feedback/regional-feasibility-digests.ts";
import {
  buildCandidatePackage,
  defaultSiteCheckArgs,
  emptySnapshot,
  readyMedicationCandidate,
  safetyContextArtifact,
  siteCheckHarness,
} from "./fixtures.ts";

const REF = "safety-context-ref-1";

function pkg() {
  return buildCandidatePackage([readyMedicationCandidate("cand-1", "rxnorm:safe-drug")]);
}

function hostilePkg() {
  return buildCandidatePackage([
    readyMedicationCandidate("cand-b", "rxnorm:fentanyl"),
    readyMedicationCandidate("cand-a", "rxnorm:osimertinib"),
  ]);
}

function trustedBinding(candidatePackage: ReturnType<typeof pkg>) {
  return { candidate_package_ref: "candidate-package-ref-1", candidate_package: candidatePackage };
}

async function auditRun(input: {
  readonly candidatePackage?: ReturnType<typeof pkg>;
  readonly resolver?: TrustedSafetyContextResolverV1;
  readonly args?: Record<string, unknown>;
  readonly clock?: () => string | Date;
  readonly mergedContext?: unknown;
} = {}) {
  const candidatePackage = input.candidatePackage ?? pkg();
  let resolver = input.resolver;
  let defaultContextRef = REF;
  if (resolver !== undefined && input.args === undefined) {
    try {
      const resolution = await resolver({
        safety_context_ref: REF,
        binding: candidatePackage.binding,
        source_candidate_package_id: candidatePackage.candidate_package_id,
        source_candidate_package_digest: candidatePackage.package_digest,
        planner_context_digest: candidatePackage.planner_context_digest,
      });
      resolver = () => resolution;
      if (resolution.status === "resolved") {
        try { defaultContextRef = deriveSafetyContextRefV1(resolution.artifact as never); } catch { /* malformed stays resolver-rejected */ }
      }
    } catch (error) {
      resolver = () => { throw error; };
    }
  }
  const harness = siteCheckHarness(candidatePackage, emptySnapshot(), {
    regionalFeasibilityMode: "audit_only_v1",
    ...(resolver === undefined ? {} : { trustedSafetyContextResolver: resolver }),
    ...(input.clock === undefined ? {} : { trustedRuntimeClock: input.clock }),
    ...(input.mergedContext === undefined ? {} : {
      trustedSafetyReviewInputResolver: () => ({ locked_snapshot: emptySnapshot(), safety_context: input.mergedContext }),
    }),
  });
  const result = await harness.siteCheck.execute("g004", input.args ?? { ...defaultSiteCheckArgs(), safety_context_ref: defaultContextRef });
  const review = result.details.safety_review_ref === undefined
    ? undefined
    : harness.reviewStore.resolve({ safety_review_ref: result.details.safety_review_ref, binding: candidatePackage.binding });
  return { ...harness, candidatePackage, result, review };
}

describe("G004 mode and dedicated context matrix", () => {
  it("requires the explicit coordinated v2 policy for decisioning and rejects other policies or modes", () => {
    expect(() => createClinicalSafetyReviewTools({ regionalFeasibilityMode: "decisioning_v1" }))
      .toThrow("regional_feasibility_decisioning_policy_invalid");
    expect(() => createClinicalSafetyReviewTools({ regionalFeasibilityMode: "decisioning_v1", safetyPolicyVersion: "safety_policy.v1" }))
      .toThrow("regional_feasibility_decisioning_policy_invalid");
    expect(() => createClinicalSafetyReviewTools({ regionalFeasibilityMode: "decisioning_v1", safetyPolicyVersion: "safety_policy.v2" }))
      .not.toThrow();
    expect(() => createClinicalSafetyReviewTools({ regionalFeasibilityMode: "decisioning_v1", safetyPolicyVersion: "safety_policy.v3" }))
      .toThrow("regional_feasibility_decisioning_policy_invalid");
    expect(() => createClinicalSafetyReviewTools({ regionalFeasibilityMode: "unknown" as never }))
      .toThrow("regional_feasibility_mode_invalid");
  });

  it("applies verified regional results only on the explicit v2 decisioning path", async () => {
    const candidatePackage = pkg();
    const harness = siteCheckHarness(candidatePackage, emptySnapshot(), {
      regionalFeasibilityMode: "decisioning_v1",
      safetyPolicyVersion: "safety_policy.v2",
      trustedSafetyContextResolver: () => ({ status: "resolved", artifact: safetyContextArtifact(candidatePackage) }),
    });
    const artifact = safetyContextArtifact(candidatePackage);
    const result = await harness.siteCheck.execute("decisioning", { ...defaultSiteCheckArgs(), safety_context_ref: deriveSafetyContextRefV1(artifact) });
    expect(result.details.status).toBe("passed");
    const review = harness.reviewStore.resolve({ safety_review_ref: result.details.safety_review_ref!, binding: candidatePackage.binding })!;
    expect(review.safety_policy_version).toBe("safety_policy.v2");
    expect(review.regional_feasibility_audit?.mode).toBe("decisioning_v1");
    expect(review.regional_feasibility_audit?.applied_feedback_decisions_digest).toBeTypeOf("string");
    expect(review.regional_feasibility_audit?.clinical_decision_projection.decisions[0]).toMatchObject({
      candidate_id: "cand-1", decision: "allow", reason_codes: ["no_safety_findings"],
    });
    expect(review.planner_feedback.decisions[0]).toMatchObject({
      candidate_id: "cand-1", decision: "allow", reason_codes: ["regional_feasibility_favorable"],
    });
  });

  it("fails decisioning closed without a context ref or for unavailable/rejected context", async () => {
    const candidatePackage = pkg();
    const options = { regionalFeasibilityMode: "decisioning_v1" as const, safetyPolicyVersion: "safety_policy.v2" };
    const missing = siteCheckHarness(candidatePackage, emptySnapshot(), options);
    const missingFeedbackPut = vi.spyOn(missing.feedbackStore, "put");
    const missingReviewPut = vi.spyOn(missing.reviewStore, "put");
    const missingResult = await missing.siteCheck.execute("missing", defaultSiteCheckArgs());
    expect(missingResult.details).toMatchObject({ status: "blocked", code: "REGIONAL_FEASIBILITY_CONTEXT_REQUIRED" });
    expect(missingFeedbackPut).not.toHaveBeenCalled();
    expect(missingReviewPut).not.toHaveBeenCalled();
    expect(missingResult.details).not.toHaveProperty("safety_feedback_ref");
    expect(missingResult.details).not.toHaveProperty("safety_review_ref");
    expect(missingResult.details).not.toHaveProperty("final_verifier_handoff");
    const unavailable = siteCheckHarness(candidatePackage, emptySnapshot(), {
      ...options,
      trustedSafetyContextResolver: () => ({ status: "unavailable", reason_code: "not_found" }),
    });
    expect((await unavailable.siteCheck.execute("unavailable", { ...defaultSiteCheckArgs(), safety_context_ref: REF })).details)
      .toMatchObject({ status: "unavailable", code: "REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE" });
    const rejected = siteCheckHarness(candidatePackage, emptySnapshot(), {
      ...options,
      trustedSafetyContextResolver: () => ({ status: "resolved", artifact: {} } as never),
    });
    expect((await rejected.siteCheck.execute("rejected", { ...defaultSiteCheckArgs(), safety_context_ref: REF })).details)
      .toMatchObject({ status: "blocked", code: "REGIONAL_FEASIBILITY_CONTEXT_REJECTED" });
  });

  it("preserves base-dependency and candidate-trust error precedence", async () => {
    const [withoutResolver] = createClinicalSafetyReviewTools({ regionalFeasibilityMode: "audit_only_v1" });
    const baseFailure = await withoutResolver.execute("base-first", {
      ...defaultSiteCheckArgs(), request_strict_safety_context: true,
    });
    expect(baseFailure.details.code).toBe("CLINICAL_SAFETY_REVIEW_INPUT_UNAVAILABLE");

    const contextResolver = vi.fn();
    const stores = siteCheckHarness(pkg(), emptySnapshot());
    const [candidateBlocked] = createClinicalSafetyReviewTools({
      regionalFeasibilityMode: "audit_only_v1",
      trustedRuntimeClock: () => "2026-06-26T00:00:00.000Z",
      trustedCandidatePackageResolver: () => { throw new Error("candidate rejected"); },
      trustedSafetyReviewInputResolver: () => ({ locked_snapshot: emptySnapshot() }),
      trustedSafetyContextResolver: contextResolver,
      trustedSafetyFeedbackStore: stores.feedbackStore,
      trustedSafetyReviewStore: stores.reviewStore,
    });
    const candidateFailure = await candidateBlocked.execute("candidate-first", { ...defaultSiteCheckArgs(), safety_context_ref: REF });
    expect(candidateFailure.details.code).toBe("CLINICAL_SAFETY_REVIEW_CANDIDATE_PACKAGE_BLOCKED");
    expect(contextResolver).not.toHaveBeenCalled();
  });

  it("records only the formal absent sentinel for audit-only non-strict calls without a ref", async () => {
    const resolver = vi.fn();
    const { result, review } = await auditRun({ resolver, args: defaultSiteCheckArgs() });
    expect(result.details.status).toBe("passed");
    expect(result.details.regional_feasibility_summary).toEqual({
      mode: "audit_only_v1",
      evaluated_candidate_count: 0,
      require_review_count: 0,
      warning_count: 0,
      site_verification_status: "not_performed",
    });
    expect(review?.regional_feasibility_audit).toMatchObject({
      context_status: "absent",
      context_digest: ABSENT_CONTEXT_DIGEST,
      regional_policy_version: ABSENT_REGIONAL_POLICY_VERSION,
      assessment_digest: EMPTY_ASSESSMENTS_DIGEST,
      normalized_assessments: [],
      results: [],
    });
    expect(review?.regional_feasibility_audit).not.toHaveProperty("context_ref");
    expect(review?.regional_feasibility_audit).not.toHaveProperty("normalized_context");
    expect(resolver).not.toHaveBeenCalled();
  });

  it("resolves a valid context and preserves every clinical decision surface", async () => {
    const candidatePackage = pkg();
    const baseline = siteCheckHarness(candidatePackage, emptySnapshot());
    const baselineResult = await baseline.siteCheck.execute("baseline", defaultSiteCheckArgs());
    const baselineReview = baseline.reviewStore.resolve({ safety_review_ref: baselineResult.details.safety_review_ref!, binding: candidatePackage.binding })!;
    const resolver = vi.fn(() => ({ status: "resolved" as const, artifact: safetyContextArtifact(candidatePackage) }));
    const audited = await auditRun({ candidatePackage, resolver });

    expect(audited.result.details.status).toBe("passed");
    expect(audited.result.details.safety_review_id).not.toBe(baselineResult.details.safety_review_id);
    expect(audited.review?.check_results).toEqual(baselineReview.check_results);
    expect(audited.review?.planner_feedback.decisions).toEqual(baselineReview.planner_feedback.decisions);
    expect(audited.review?.aggregate_decision).toBe(baselineReview.aggregate_decision);
    expect(audited.review?.aggregate_severity).toBe(baselineReview.aggregate_severity);
    expect(audited.result.details.final_verifier_handoff?.package_path).toBe(baselineResult.details.final_verifier_handoff?.package_path);
    expect(audited.review?.regional_feasibility_audit?.results).toMatchObject([{ candidate_id: "cand-1", decision_applied: false }]);
    expect(canonicalizeJsonV1(audited.review?.check_results)).not.toContain("regional_guideline_feasibility");
    expect(resolver).toHaveBeenCalledTimes(1);
  });

  it.each(["not_found", "store_unavailable", "transient_failure"] as const)(
    "maps dedicated resolver %s to the same sanitized unavailable result",
    async (reason_code) => {
      const { result } = await auditRun({ resolver: () => ({ status: "unavailable", reason_code }) });
      expect(result.details).toMatchObject({
        status: "unavailable",
        code: "REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE",
        reason: "Trusted regional feasibility context is unavailable.",
      });
      expect(result.details).not.toHaveProperty("safety_review_id");
    },
  );

  it("sanitizes thrown resolver text and rejects malformed resolutions", async () => {
    const thrown = await auditRun({ resolver: () => { throw new Error("SECRET:/var/db/context patient-77"); } });
    expect(thrown.result.details.code).toBe("REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE");
    expect(JSON.stringify(thrown.result)).not.toMatch(/SECRET|\/var\/db|patient-77|stack/i);

    const malformed = await auditRun({ resolver: () => ({ status: "resolved", artifact: {}, secret: "/var/db/context" } as never) });
    expect(malformed.result.details).toMatchObject({ status: "blocked", code: "REGIONAL_FEASIBILITY_CONTEXT_REJECTED" });
    expect(JSON.stringify(malformed.result)).not.toMatch(/\/var\/db|secret|stack/i);
  });

  it("sanitizes a throwing trusted clock and rejects a context missing the regional section", async () => {
    const candidatePackage = pkg();
    const clockFailure = await auditRun({
      candidatePackage,
      clock: () => { throw new Error("CLOCK_SECRET:/var/run/clock"); },
      resolver: () => ({ status: "resolved", artifact: safetyContextArtifact(candidatePackage) }),
    });
    expect(clockFailure.result.details.code).toBe("REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE");
    expect(JSON.stringify(clockFailure.result)).not.toMatch(/CLOCK_SECRET|\/var\/run|stack/i);

    const missingRegional = await auditRun({
      candidatePackage,
      resolver: () => ({
        status: "resolved",
        artifact: safetyContextArtifact(candidatePackage, [], { regional_feasibility: undefined }),
      }),
    });
    expect(missingRegional.result.details).toMatchObject({ status: "blocked", code: "REGIONAL_FEASIBILITY_CONTEXT_REJECTED" });
  });

  it("ignores a merged valid-looking context and requires the dedicated resolver", async () => {
    const candidatePackage = pkg();
    const { result } = await auditRun({ candidatePackage, mergedContext: safetyContextArtifact(candidatePackage) });
    expect(result.details).toMatchObject({ status: "unavailable", code: "REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE" });
  });

  it("does not permit strict=true to fall back to the absent sentinel", async () => {
    const { result, review } = await auditRun({ args: { ...defaultSiteCheckArgs(), request_strict_safety_context: true } });
    expect(result.details).toMatchObject({ status: "unavailable", code: "CLINICAL_SAFETY_REVIEW_STRICT_SAFETY_CONTEXT_REQUIRED" });
    expect(result.details).not.toHaveProperty("safety_review_id");
    expect(review).toBeUndefined();
  });

  it("validates disabled strict context through the dedicated seam but retains legacy identity", async () => {
    const candidatePackage = pkg();
    const baseline = siteCheckHarness(candidatePackage, emptySnapshot());
    const baselineResult = await baseline.siteCheck.execute("baseline", defaultSiteCheckArgs());
    const coreOnly = safetyContextArtifact(candidatePackage, [], { regional_feasibility: undefined });
    const disabled = siteCheckHarness(candidatePackage, emptySnapshot(), {
      regionalFeasibilityMode: "disabled",
      trustedSafetyContextResolver: () => ({ status: "resolved", artifact: coreOnly }),
    });
    const result = await disabled.siteCheck.execute("strict", {
      ...defaultSiteCheckArgs(), safety_context_ref: deriveSafetyContextRefV1(coreOnly), request_strict_safety_context: true,
    });
    expect(result.details.status).toBe("passed");
    expect(result.details.safety_review_id).toBe(baselineResult.details.safety_review_id);
    expect(result.details.safety_feedback_ref).toBe(baselineResult.details.safety_feedback_ref);
  });

  it("uses one target clock read for context TTL and persisted review time", async () => {
    const candidatePackage = pkg();
    const clock = vi.fn(() => "2026-06-26T03:04:05.000Z");
    const { result, review } = await auditRun({
      candidatePackage,
      clock,
      resolver: () => ({ status: "resolved", artifact: safetyContextArtifact(candidatePackage) }),
    });
    expect(result.details.status).toBe("passed");
    expect(clock).toHaveBeenCalledTimes(1);
    expect(review?.generated_at).toBe("2026-06-26T03:04:05.000Z");
    expect(review?.source_safety_attestation.review_completed_at).toBe(review?.generated_at);
  });

  it("keeps non-disabled identity stable across trusted-clock replay", async () => {
    const candidatePackage = pkg();
    const clock = vi.fn()
      .mockReturnValueOnce("2026-06-26T00:00:00.000Z")
      .mockReturnValueOnce("2026-06-26T01:00:00.000Z");
    const contextArtifact = safetyContextArtifact(candidatePackage);
    const harness = siteCheckHarness(candidatePackage, emptySnapshot(), {
      regionalFeasibilityMode: "audit_only_v1",
      trustedRuntimeClock: clock,
      trustedSafetyContextResolver: () => ({ status: "resolved", artifact: contextArtifact }),
    });
    const contextRef = deriveSafetyContextRefV1(contextArtifact);
    const first = await harness.siteCheck.execute("first", { ...defaultSiteCheckArgs(), safety_context_ref: contextRef });
    const second = await harness.siteCheck.execute("second", { ...defaultSiteCheckArgs(), safety_context_ref: contextRef });
    expect(second.details.safety_review_id).toBe(first.details.safety_review_id);
    expect(second.details.safety_feedback_ref).toBe(first.details.safety_feedback_ref);
    expect(second.details.safety_review_ref).toBe(first.details.safety_review_ref);
    expect(clock).toHaveBeenCalledTimes(2);
  });

  it("changes integrated identity when canonical context or regional policy changes", async () => {
    const candidatePackage = pkg();
    const original = safetyContextArtifact(candidatePackage);
    const changedPolicy = safetyContextArtifact(candidatePackage, undefined, {
      regional_feasibility: { ...original.regional_feasibility!, policy_version: "regional_feasibility_policy.v2" },
      context_id: "safety-context-policy-v2",
    });
    const first = await auditRun({ candidatePackage, resolver: () => ({ status: "resolved", artifact: original }) });
    const second = await auditRun({ candidatePackage, resolver: () => ({ status: "resolved", artifact: changedPolicy }) });
    expect(second.result.details.safety_review_id).not.toBe(first.result.details.safety_review_id);
    expect(second.result.details.safety_feedback_ref).not.toBe(first.result.details.safety_feedback_ref);
    expect(second.result.details.safety_review_ref).not.toBe(first.result.details.safety_review_ref);
  });
});

describe("G004 audit package semantic integrity", () => {
  async function validReview() {
    const candidatePackage = pkg();
    const run = await auditRun({
      candidatePackage,
      resolver: () => ({ status: "resolved", artifact: safetyContextArtifact(candidatePackage) }),
    });
    if (run.review === undefined) throw new Error("test_review_missing");
    return run.review;
  }

  async function hostileReview() {
    const candidatePackage = hostilePkg();
    const run = await auditRun({
      candidatePackage,
      resolver: () => ({ status: "resolved", artifact: safetyContextArtifact(candidatePackage) }),
    });
    if (run.review === undefined) throw new Error("hostile_test_review_missing");
    return run.review;
  }

  it("preserves trusted CandidatePackage source order for unsorted actionable candidates", async () => {
    const review = await hostileReview();
    expect(review.regional_feasibility_audit?.clinical_decision_projection.candidate_ids).toEqual(["cand-b", "cand-a"]);
    expect(review.regional_feasibility_audit?.clinical_decision_projection.decisions.map((entry) => entry.candidate_id)).toEqual(["cand-b", "cand-a"]);
    expect(review.planner_feedback.decisions.map((entry) => entry.candidate_id)).toEqual(["cand-b", "cand-a"]);
  });

  it("accepts canonical audit put/resolve and legacy absence", async () => {
    const review = await validReview();
    expect(() => assertRegionalFeasibilityAuditV1(review, pkg())).not.toThrow();
    const store = createInMemorySafetyReviewStore();
    const ref = store.put(review, trustedBinding(pkg()));
    expect(store.resolve({ safety_review_ref: ref, binding: review.binding })).toEqual(review);

    const { regional_feasibility_audit: _audit, ...legacyLike } = review;
    const markerless = { ...legacyLike, policy_summary: { ...legacyLike.policy_summary, regional_feasibility_proxy: undefined } } as never;
    delete (markerless as any).policy_summary.regional_feasibility_proxy;
    delete (markerless as any).source_candidate_package_ref;
    expect(() => assertRegionalFeasibilityAuditV1(markerless)).not.toThrow();
  });

  it("requires a canonical trusted candidate package for every audit artifact", async () => {
    const review = await validReview();
    expect(() => assertRegionalFeasibilityAuditV1(review))
      .toThrow("regional_feasibility_trusted_candidate_package_required");
    expect(() => createInMemorySafetyReviewStore().put(review))
      .toThrow("regional_feasibility_trusted_candidate_package_required");

    const candidate = pkg();
    const otherId = buildCandidatePackage([readyMedicationCandidate("cand-other", "rxnorm:safe-drug")]);
    const otherBinding = buildCandidatePackage(
      [readyMedicationCandidate("cand-1", "rxnorm:safe-drug")],
      { ...candidate.binding, run_id: "run-other-binding" },
    );
    for (const mismatch of [
      otherId,
      { ...candidate, package_digest: `sha256:${"0".repeat(64)}` },
      otherBinding,
    ]) {
      expect(() => createInMemorySafetyReviewStore().put(review, trustedBinding(mismatch as never)))
        .toThrow("regional_feasibility_trusted_candidate_package_mismatch");
    }
  });

  it.each(["extra", "omitted"] as const)(
    "rejects a fully redigested absent-context %s safe candidate against trusted package coverage",
    async (mutation) => {
      const candidatePackage = pkg();
      const run = await auditRun({ candidatePackage, args: defaultSiteCheckArgs() });
      if (run.review === undefined) throw new Error("absent_context_review_missing");
      const review = structuredClone(run.review) as any;
      const projection = review.regional_feasibility_audit.clinical_decision_projection;
      if (mutation === "extra") {
        const fakeDecision = {
          candidate_id: "cand-fake",
          decision: "allow",
          severity: "low",
          reason_codes: ["no_safety_findings"],
        };
        projection.candidate_ids.push("cand-fake");
        projection.candidate_ids.sort();
        projection.decisions.push(fakeDecision);
        projection.decisions.sort((left: any, right: any) => left.candidate_id.localeCompare(right.candidate_id));
        review.planner_feedback.decisions.push(fakeDecision);
        review.planner_feedback.decisions.sort((left: any, right: any) => left.candidate_id.localeCompare(right.candidate_id));
      } else {
        projection.candidate_ids.pop();
        projection.decisions.pop();
        review.planner_feedback.decisions.pop();
      }
      const { projection_digest: _digest, ...body } = projection;
      projection.projection_digest = deriveClinicalDecisionProjectionDigestV1(body);
      expect(() => createInMemorySafetyReviewStore().put(review, trustedBinding(candidatePackage)))
        .toThrow("regional_feasibility_clinical_projection_candidate_mismatch");
    },
  );

  it.each([
    ["assessment digest", (value: any) => { value.regional_feasibility_audit.results[0].assessment_digest = `sha256:${"f".repeat(64)}`; }],
    ["summary", (value: any) => { value.regional_feasibility_audit.summary.warning_count += 1; }],
    ["projection digest", (value: any) => { value.regional_feasibility_audit.clinical_decision_projection.projection_digest = `sha256:${"e".repeat(64)}`; }],
    ["projection candidate order", (value: any) => { value.regional_feasibility_audit.clinical_decision_projection.candidate_ids = []; }],
    ["audit-only planner decision", (value: any) => { value.planner_feedback.decisions[0].decision = "require_review"; }],
    ["mode", (value: any) => { value.regional_feasibility_audit.mode = "decisioning_v1"; }],
    ["applied flag", (value: any) => { value.regional_feasibility_audit.results[0].decision_applied = true; }],
    ["policy marker", (value: any) => { delete value.policy_summary.regional_feasibility_proxy; }],
    ["unsafe context ref", (value: any) => { value.regional_feasibility_audit.context_ref = "../../patient/secret"; }],
    ["common regional check", (value: any) => { value.check_results.push({ review_domain: "regional_feasibility_proxy" }); }],
  ])("rejects %s tampering before persistence/readback", async (_label, mutate) => {
    const review = structuredClone(await validReview());
    mutate(review);
    expect(() => createInMemorySafetyReviewStore().put(review, trustedBinding(pkg()))).toThrow();
  });

  it("rejects a same-ref regional body collision", async () => {
    const review = await validReview();
    const store = createInMemorySafetyReviewStore();
    store.put(review, trustedBinding(pkg()));
    const collision = structuredClone(review) as any;
    collision.regional_feasibility_audit.summary.require_review_count += 1;
    expect(() => store.put(collision, trustedBinding(pkg()))).toThrow();
  });

  it("rejects fully redigested question/request projection forgery against unchanged clinical checks", async () => {
    const review = structuredClone(await hostileReview()) as any;
    const projection = review.regional_feasibility_audit.clinical_decision_projection;
    const finding = projection.findings.find((entry: any) => entry.requested_information?.length > 0);
    const decision = projection.decisions.find((entry: any) => entry.candidate_id === finding.candidate_id);
    const plannerDecision = review.planner_feedback.decisions.find((entry: any) => entry.candidate_id === finding.candidate_id);
    finding.added_safety_questions = ["forged-question"];
    finding.requested_information = ["forged-request"];
    decision.added_safety_questions = ["forged-question"];
    decision.requested_information = ["forged-request"];
    plannerDecision.added_safety_questions = ["forged-question"];
    plannerDecision.requested_information = ["forged-request"];
    const { projection_digest: _digest, ...body } = projection;
    projection.projection_digest = deriveClinicalDecisionProjectionDigestV1(body);
    expect(() => createInMemorySafetyReviewStore().put(review, trustedBinding(hostilePkg())))
      .toThrow("regional_feasibility_clinical_projection_check_mismatch");
  });

  it("rejects fully redigested reversed projection and planner order", async () => {
    const review = structuredClone(await hostileReview()) as any;
    const projection = review.regional_feasibility_audit.clinical_decision_projection;
    projection.candidate_ids.reverse();
    projection.findings.reverse();
    projection.decisions.reverse();
    review.planner_feedback.decisions.reverse();
    const { projection_digest: _digest, ...body } = projection;
    projection.projection_digest = deriveClinicalDecisionProjectionDigestV1(body);
    expect(() => createInMemorySafetyReviewStore().put(review, trustedBinding(hostilePkg()))).toThrow();
  });

  it.each(["reordered", "omitted"] as const)("rejects %s planner decision order/content", async (mutation) => {
    const review = structuredClone(await hostileReview()) as any;
    if (mutation === "reordered") review.planner_feedback.decisions.reverse();
    else review.planner_feedback.decisions.pop();
    expect(() => createInMemorySafetyReviewStore().put(review, trustedBinding(hostilePkg())))
      .toThrow("regional_feasibility_audit_only_decision_leakage");
  });

  it("rejects an exact-looking extra no-findings decision outside resolved assessment coverage", async () => {
    const review = structuredClone(await hostileReview()) as any;
    const fakeDecision = {
      candidate_id: "cand-fake",
      decision: "allow",
      severity: "low",
      reason_codes: ["no_safety_findings"],
    };
    const projection = review.regional_feasibility_audit.clinical_decision_projection;
    projection.candidate_ids.push("cand-fake");
    projection.candidate_ids.sort();
    projection.decisions.push(fakeDecision);
    projection.decisions.sort((left: any, right: any) => left.candidate_id.localeCompare(right.candidate_id));
    review.planner_feedback.decisions.push(fakeDecision);
    review.planner_feedback.decisions.sort((left: any, right: any) => left.candidate_id.localeCompare(right.candidate_id));
    const { projection_digest: _digest, ...body } = projection;
    projection.projection_digest = deriveClinicalDecisionProjectionDigestV1(body);
    expect(() => createInMemorySafetyReviewStore().put(review, trustedBinding(hostilePkg())))
      .toThrow("regional_feasibility_clinical_projection_candidate_mismatch");
  });

  it("rejects a normalized-context digest substitution even when the shape stays valid", async () => {
    const review = structuredClone(await validReview()) as any;
    const { context_digest: _digest, ...payload } = review.regional_feasibility_audit.normalized_context;
    payload.context_id = "safety-context-tampered";
    review.regional_feasibility_audit.normalized_context = {
      ...payload,
      context_digest: computeSafetyContextDigestV1(payload),
    };
    expect(() => assertRegionalFeasibilityAuditV1(review, pkg())).toThrow();
  });

  it("exposes only the closed PHI-safe summary in tool details", async () => {
    const candidatePackage = pkg();
    const { result } = await auditRun({
      candidatePackage,
      resolver: () => ({ status: "resolved", artifact: safetyContextArtifact(candidatePackage) }),
    });
    const serialized = JSON.stringify(result.details);
    expect(Object.keys(result.details.regional_feasibility_summary ?? {})).toEqual([
      "mode", "evaluated_candidate_count", "require_review_count", "warning_count", "site_verification_status",
    ]);
    expect(serialized).not.toMatch(/claim:|evidence:|resource_constraints|normalized_context|assessment_digest/i);
  });
});
