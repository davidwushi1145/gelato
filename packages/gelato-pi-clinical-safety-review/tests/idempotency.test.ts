import { describe, expect, it } from "vitest";
import { createFixtureSafetyRuleProvider, FIXTURE_SAFETY_RULE_SET_V1 } from "../src/rules/fixture-safety-rules.ts";
import { contraindicatedPackage, defaultSiteCheckArgs, siteCheckHarness, snapshotWithAllergy } from "./fixtures.ts";

describe("safety_review_id idempotency (D)", () => {
  it("same package + rules + snapshot → same safety_review_id and feedback ref", async () => {
    const pkg = contraindicatedPackage();
    const snapshot = snapshotWithAllergy();
    const first = await siteCheckHarness(pkg, snapshot).siteCheck.execute("d-1", defaultSiteCheckArgs());
    const second = await siteCheckHarness(pkg, snapshot).siteCheck.execute("d-2", defaultSiteCheckArgs());
    expect(first.details.safety_review_id).toBe(second.details.safety_review_id);
    expect(first.details.safety_feedback_ref).toBe(second.details.safety_feedback_ref);
    expect(first.details.safety_review_id).toBe("safety_review_v1_2f9af5a4a56800f1cd4bb4b7349be800");
    expect(first.details.safety_feedback_ref).toBe("safetyfb_v1_139e0482b50c56d251d81d9622887ef4");
    expect(first.details.safety_review_ref).toBe("safetyreview_v1_b934231e6a9de61a4f8cd174a0f8743f");
  });

  it("replays the same review against one store when trusted clock time advances", async () => {
    const pkg = contraindicatedPackage();
    const snapshot = snapshotWithAllergy();
    const timestamps = ["2026-06-26T00:00:00.000Z", "2026-06-26T00:00:01.000Z"];
    const { siteCheck, reviewStore } = siteCheckHarness(pkg, snapshot, {
      trustedRuntimeClock: () => timestamps.shift() ?? "2026-06-26T00:00:01.000Z",
    });

    const first = await siteCheck.execute("d-replay-1", defaultSiteCheckArgs());
    const second = await siteCheck.execute("d-replay-2", defaultSiteCheckArgs());

    expect(second.details.status).toBe(first.details.status);
    expect(second.details.safety_review_ref).toBe(first.details.safety_review_ref);
    expect(second.details.safety_feedback_ref).toBe(first.details.safety_feedback_ref);
    expect(reviewStore.resolve({
      safety_review_ref: first.details.safety_review_ref!,
      binding: pkg.binding,
    })?.generated_at).toBe("2026-06-26T00:00:00.000Z");
  });

  it("changed normalized check inputs (snapshot) → different safety_review_id", async () => {
    const pkg = contraindicatedPackage();
    const baseline = await siteCheckHarness(pkg, snapshotWithAllergy()).siteCheck.execute("d-3", defaultSiteCheckArgs());
    const changedSnapshot = { ...snapshotWithAllergy(), active_medications: [{ medication_code: "rxnorm:unrelated" }] };
    const changed = await siteCheckHarness(pkg, changedSnapshot).siteCheck.execute("d-4", defaultSiteCheckArgs());
    expect(changed.details.safety_review_id).not.toBe(baseline.details.safety_review_id);
  });

  it("changed normalized rule set → different safety_review_id", async () => {
    const pkg = contraindicatedPackage();
    const baseline = await siteCheckHarness(pkg, snapshotWithAllergy()).siteCheck.execute("d-5", defaultSiteCheckArgs());
    const altRules = createFixtureSafetyRuleProvider({ ...FIXTURE_SAFETY_RULE_SET_V1, rule_set_id: "fixture_safety_rules.v2" });
    const changed = await siteCheckHarness(pkg, snapshotWithAllergy(), { ruleProvider: altRules }).siteCheck.execute("d-6", defaultSiteCheckArgs());
    expect(changed.details.safety_review_id).not.toBe(baseline.details.safety_review_id);
  });
});
