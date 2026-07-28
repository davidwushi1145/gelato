import { describe, expect, it } from "vitest";
import {
  bindingFixture,
  buildCandidatePackage,
  contraindicatedPackage,
  defaultSiteCheckArgs,
  emptySnapshot,
  readyMedicationCandidate,
  siteCheckHarness,
  snapshotWithAllergy,
} from "./fixtures.ts";

/** Run site_check on a single medication candidate against a raw snapshot stub. */
async function runMedication(medicationCode: string, snapshot: Record<string, unknown>) {
  const pkg = buildCandidatePackage([readyMedicationCandidate("cand-1", medicationCode)]);
  const { siteCheck } = siteCheckHarness(pkg, snapshot);
  return siteCheck.execute("fail-open", defaultSiteCheckArgs());
}

const snapshotWith = (overrides: Record<string, unknown>): Record<string, unknown> => ({ ...emptySnapshot(), ...overrides });

describe("F1 — observation/biomarker codes are normalized at the source (fail-open)", () => {
  it("blocks an EGFR-positive-gated agent when the snapshot uses uppercase EGFR coding and is negative", async () => {
    // Conventional uppercase coding must still match the lowercase governed gate rule.
    const result = await runMedication("rxnorm:osimertinib", snapshotWith({ biomarkers: [{ code: "biomarker:EGFR", status: "negative" }] }));
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
  });
});

describe("F2 — dose-range unit mismatch escalates instead of skipping (fail-open)", () => {
  it("require_review on a planned-vs-rule unit mismatch (no P0 unit converter)", async () => {
    // Planned 5 g vs governed max 25 mg: units differ, so the dose cannot be compared safely.
    const result = await runMedication("rxnorm:methotrexate", snapshotWith({ planned_doses: [{ medication_code: "rxnorm:methotrexate", dose: 5, unit: "g" }] }));
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });
});

describe("F3 + F5 — regulatory gate is three-state (fail-open + over-block)", () => {
  it("F3: require_review when the gated biomarker is absent from the snapshot", async () => {
    const result = await runMedication("rxnorm:osimertinib", emptySnapshot());
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("F5: require_review when the gated biomarker is observed but its status is unreadable/unknown", async () => {
    const result = await runMedication("rxnorm:osimertinib", snapshotWith({ biomarkers: [{ code: "biomarker:egfr" }] }));
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("regression guard: block when the gated biomarker is observed and contradicts the gate", async () => {
    const result = await runMedication("rxnorm:osimertinib", snapshotWith({ biomarkers: [{ code: "biomarker:egfr", status: "negative" }] }));
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
  });
});

describe("F4 — canonical safety-review persistence is mandatory", () => {
  it("returns sanitized unavailable with no canonical ref or handoff when persistence transport throws", async () => {
    const pkg = buildCandidatePackage([readyMedicationCandidate("cand-1", "rxnorm:safe-drug")]);
    const throwingReviewStore = {
      put: () => { throw new Error("secret persistence transport unavailable"); },
      resolve: () => undefined,
      resolveSourceSafetyReviewAttestationV1: () => { throw new Error("unreachable"); },
    };
    const { siteCheck } = siteCheckHarness(pkg, emptySnapshot(), { trustedSafetyReviewStore: throwingReviewStore });
    const result = await siteCheck.execute("f4-1", defaultSiteCheckArgs());
    expect(result.details.status).toBe("unavailable");
    expect(result.details.safety_feedback_ref).toBeUndefined();
    expect(result.details.safety_review_ref).toBeUndefined();
    expect(result.details.safety_review_audit_ref).toBeUndefined();
    expect(result.details.final_verifier_handoff).toBeUndefined();
    expect(result.terminate).toBeUndefined();
  });
});

describe("F6 — feedback store binding linkage (defense-in-depth)", () => {
  it("fails closed (throws) when the resolver binding snapshot_digest does not match the stored feedback", async () => {
    const pkg = contraindicatedPackage();
    const { siteCheck, feedbackStore } = siteCheckHarness(pkg, snapshotWithAllergy());
    const result = await siteCheck.execute("f6-1", defaultSiteCheckArgs());
    const ref = result.details.safety_feedback_ref as string;
    expect(typeof ref).toBe("string");

    // Regression guard: the matching binding still resolves to the stored feedback.
    const ok = feedbackStore.resolve({ safety_feedback_ref: ref, binding: bindingFixture, source_candidate_package_id: pkg.candidate_package_id });
    expect(ok.safety_feedback.source_candidate_package_id).toBe(pkg.candidate_package_id);

    // Binding linkage: a different snapshot_digest must fail closed (throw, consistent
    // with the store's not-found and source-mismatch guards).
    const mismatchedBinding = { ...bindingFixture, snapshot_digest: `sha256:${"9".repeat(64)}` };
    expect(() => feedbackStore.resolve({ safety_feedback_ref: ref, binding: mismatchedBinding, source_candidate_package_id: pkg.candidate_package_id })).toThrow(/snapshot_digest_binding_mismatch/);
  });
});
