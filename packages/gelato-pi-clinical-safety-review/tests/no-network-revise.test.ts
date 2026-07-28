import { describe, expect, it } from "vitest";
import type { CandidatePackageV1 } from "@gelato/schemas";
import { createClinicalSafetyReviewTools } from "../src/tools/clinical-safety-review-tools.ts";
import { createInMemorySafetyFeedbackStore } from "../src/stores/in-memory-safety-feedback-store.ts";
import { createInMemorySafetyReviewStore } from "../src/stores/in-memory-safety-review-store.ts";
import { createInterventionPlannerTools, type InterventionPlannerToolOptions } from "../../gelato-pi-intervention-planner/src/index.ts";
import type { TrustedRevisionStorePutArgs } from "../../gelato-pi-intervention-planner/src/tools/intervention-planner-tools.ts";
import { bindingFixture, contraindicatedPackage, snapshotWithAllergy } from "./fixtures.ts";

const CLOCK = () => "2026-06-26T00:00:00.000Z";

function memoryRevisionStore() {
  const records = new Map<string, { fingerprint: string; candidate_package: CandidatePackageV1; candidate_package_ref: string }>();
  return {
    store: {
      putIfAbsent(input: TrustedRevisionStorePutArgs) {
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

describe("pi-clinical-safety-review no-network keystone: site_check -> revise_from_safety", () => {
  it("hands off a shared safety_feedback_ref that drives the planner to remove the blocked candidate", async () => {
    const candidatePackage = contraindicatedPackage();
    const snapshot = snapshotWithAllergy();
    const sharedFeedbackStore = createInMemorySafetyFeedbackStore();

    // --- producer: pi_clinical_safety_review.site_check ---
    const [siteCheck] = createClinicalSafetyReviewTools({
      trustedRuntimeClock: CLOCK,
      trustedCandidatePackageResolver: () => candidatePackage,
      trustedSafetyReviewInputResolver: () => ({ locked_snapshot: snapshot }),
      trustedSafetyFeedbackStore: sharedFeedbackStore,
      trustedSafetyReviewStore: createInMemorySafetyReviewStore(),
    });
    const siteResult = await siteCheck.execute("site-check-1", {
      binding: bindingFixture,
      candidate_package_ref: "candidate-package-ref-1",
      locked_snapshot_ref: "locked-snapshot-ref-1",
      evidence_bundle_ref: "evidence-bundle-ref-1",
    });

    expect(siteResult.details.status).toBe("blocked");
    expect(siteResult.details.aggregate_decision).toBe("block");
    expect(siteResult.details.aggregate_severity).toBe("critical");
    expect(siteResult.terminate).toBeUndefined();
    expect(typeof siteResult.details.safety_review_ref).toBe("string");
    expect(siteResult.details.final_verifier_handoff).toMatchObject({
      package_path: "HumanReview",
      critical_safety_block: true,
      terminate_before_final_verifier: false,
    });
    const safetyFeedbackRef = siteResult.details.safety_feedback_ref;
    expect(typeof safetyFeedbackRef).toBe("string");

    // --- consumer: pi_intervention_planner.revise_from_safety (SAME store) ---
    const revision = memoryRevisionStore();
    const plannerTools = createInterventionPlannerTools({
      trustedRuntimeClock: CLOCK,
      trustedCandidatePackageStore: { resolve: () => candidatePackage },
      trustedSafetyFeedbackStore: sharedFeedbackStore,
      trustedRevisionStore: revision.store,
      expectedSafetyPolicyVersion: "safety_policy.v1",
      revisionPolicyVersion: "planner_safety_revision_policy.v1",
    } satisfies InterventionPlannerToolOptions);
    const revise = plannerTools.find((item) => item.name === "pi_intervention_planner.revise_from_safety");
    if (!revise) throw new Error("missing revise_from_safety tool");

    const reviseResult = await revise.execute("revise-1", {
      binding: bindingFixture,
      candidate_package_ref: "candidate-package-ref-1",
      safety_feedback_ref: safetyFeedbackRef,
    });

    expect(reviseResult.details.status).toBe("passed");
    const revised = reviseResult.details.candidate_package as CandidatePackageV1;
    const revisedIds = revised.candidates.map((candidate) => candidate.candidate_id);
    expect(revisedIds).not.toContain("cand-contra");
    expect(revisedIds).toContain("cand-safe");
    expect(revised.revision_metadata?.removed_candidate_ids).toContain("cand-contra");
    expect(revised.readiness_buckets.ready_for_safety_review).not.toContain("cand-contra");
  });
});
