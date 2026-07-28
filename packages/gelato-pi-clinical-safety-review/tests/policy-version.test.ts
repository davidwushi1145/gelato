import { describe, expect, it } from "vitest";
import { bindingFixture, contraindicatedPackage, defaultSiteCheckArgs, siteCheckHarness, snapshotWithAllergy } from "./fixtures.ts";

describe("safety policy version (C)", () => {
  it("defaults safety_policy_version to safety_policy.v1 (the planner expectedSafetyPolicyVersion)", async () => {
    const pkg = contraindicatedPackage();
    const { siteCheck, feedbackStore } = siteCheckHarness(pkg, snapshotWithAllergy());
    const result = await siteCheck.execute("c-1", defaultSiteCheckArgs());
    const resolved = feedbackStore.resolve({ safety_feedback_ref: result.details.safety_feedback_ref as string, binding: bindingFixture, source_candidate_package_id: pkg.candidate_package_id });
    expect(resolved.safety_feedback.safety_policy_version).toBe("safety_policy.v1");
  });

  it("honors an explicit safetyPolicyVersion override", async () => {
    const pkg = contraindicatedPackage();
    const { siteCheck, feedbackStore } = siteCheckHarness(pkg, snapshotWithAllergy(), { safetyPolicyVersion: "safety_policy.v2" });
    const result = await siteCheck.execute("c-2", defaultSiteCheckArgs());
    const resolved = feedbackStore.resolve({ safety_feedback_ref: result.details.safety_feedback_ref as string, binding: bindingFixture, source_candidate_package_id: pkg.candidate_package_id });
    expect(resolved.safety_feedback.safety_policy_version).toBe("safety_policy.v2");
  });
});
