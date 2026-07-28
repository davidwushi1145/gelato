import { describe, expect, it } from "vitest";
import { computeSafetyFeedbackDigestV1 } from "@gelato/schemas";
import { createClinicalSafetyReviewTools } from "../src/tools/clinical-safety-review-tools.ts";
import { bindingFixture, contraindicatedPackage, defaultSiteCheckArgs, siteCheckHarness, snapshotWithAllergy, SITE_CHECK_CLOCK } from "./fixtures.ts";

describe("shared safety feedback store integration (E)", () => {
  it("round-trips: site_check put() then store.resolve() returns the identical feedback + digest", async () => {
    const pkg = contraindicatedPackage();
    const { siteCheck, feedbackStore } = siteCheckHarness(pkg, snapshotWithAllergy());
    const result = await siteCheck.execute("e-1", defaultSiteCheckArgs());
    const ref = result.details.safety_feedback_ref;
    expect(typeof ref).toBe("string");

    const resolved = feedbackStore.resolve({ safety_feedback_ref: ref as string, binding: bindingFixture, source_candidate_package_id: pkg.candidate_package_id });
    expect(resolved.safety_feedback.source_candidate_package_id).toBe(pkg.candidate_package_id);
    expect(resolved.safety_feedback.safety_review_id).toBe(result.details.safety_review_id);
    expect(resolved.safety_feedback_digest).toBe(computeSafetyFeedbackDigestV1(resolved.safety_feedback));
  });

  it("carries the per-candidate decisions in the resolved feedback (L5)", async () => {
    const pkg = contraindicatedPackage();
    const { siteCheck, feedbackStore } = siteCheckHarness(pkg, snapshotWithAllergy());
    const result = await siteCheck.execute("e-l5", defaultSiteCheckArgs());
    const ref = result.details.safety_feedback_ref as string;
    const resolved = feedbackStore.resolve({ safety_feedback_ref: ref, binding: bindingFixture, source_candidate_package_id: pkg.candidate_package_id });
    const decisions = resolved.safety_feedback.decisions;
    const contra = decisions.find((decision) => decision.candidate_id === "cand-contra");
    const safe = decisions.find((decision) => decision.candidate_id === "cand-safe");
    expect(contra?.decision).toBe("block");
    expect(contra?.severity).toBe("critical");
    expect(safe?.decision).toBe("allow");
  });

  it("fails closed when source_candidate_package_id does not match", async () => {
    const pkg = contraindicatedPackage();
    const { siteCheck, feedbackStore } = siteCheckHarness(pkg, snapshotWithAllergy());
    const result = await siteCheck.execute("e-2", defaultSiteCheckArgs());
    const ref = result.details.safety_feedback_ref as string;
    expect(() => feedbackStore.resolve({ safety_feedback_ref: ref, binding: bindingFixture, source_candidate_package_id: "candidate_package_v1_wrong" })).toThrow(/source_candidate_package_id_mismatch/);
  });

  it("returns unavailable (never passed) when the shared feedback store is not configured", async () => {
    const pkg = contraindicatedPackage();
    const [siteCheck] = createClinicalSafetyReviewTools({
      trustedRuntimeClock: SITE_CHECK_CLOCK,
      trustedCandidatePackageResolver: () => pkg,
      trustedSafetyReviewInputResolver: () => ({ locked_snapshot: snapshotWithAllergy() }),
    });
    const result = await siteCheck.execute("e-3", defaultSiteCheckArgs());
    expect(result.details.status).toBe("unavailable");
    expect(result.details.status).not.toBe("passed");
    expect(result.details.safety_feedback_ref).toBeUndefined();
  });
});
