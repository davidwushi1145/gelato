import { describe, expect, it } from "vitest";
import type { CandidatePackageV1 } from "@gelato/schemas";
import { createClinicalSafetyReviewTools } from "../src/tools/clinical-safety-review-tools.ts";
import { createInMemorySafetyFeedbackStore } from "../src/stores/in-memory-safety-feedback-store.ts";
import { createInMemorySafetyReviewStore } from "../src/stores/in-memory-safety-review-store.ts";
import {
  createInterventionPlannerTools,
  type InterventionPlannerToolOptions,
} from "../../gelato-pi-intervention-planner/src/index.ts";
import type { TrustedRevisionStorePutArgs } from "../../gelato-pi-intervention-planner/src/tools/intervention-planner-tools.ts";
import type { SafetyRuleSetV1 } from "../src/rules/rule-provider.ts";
import { bindingFixture, buildCandidatePackage, defaultSiteCheckArgs, emptySnapshot, readyMedicationCandidate, siteCheckHarness, SITE_CHECK_CLOCK } from "./fixtures.ts";

function emptyRuleSet(): SafetyRuleSetV1 {
  return {
    rule_set_id: "custom-test-rules",
    allergy_rules: [], interaction_rules: [], dose_rules: [], biomarker_rules: [],
    renal_hepatic_dose_rules: [], duplicate_therapy_rules: [], high_alert_medication_rules: [],
    baseline_test_rules: [], regulatory_gate_rules: [], duplicate_test_rules: [],
    contrast_safety_rules: [], sedation_risk_rules: [], peri_procedure_anticoag_rules: [],
  };
}

function memoryRevisionStore() {
  const records = new Map<string, { fingerprint: string; candidate_package: CandidatePackageV1; candidate_package_ref: string }>();
  return {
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
  };
}

describe("Gate 5 — status (tool completion) vs aggregate_decision (clinical outcome)", () => {
  it("require_review: status=passed, decision=require_review, planner moves candidate to blocked_by_missing_information (not removed)", async () => {
    // osimertinib has a regulatory gate (EGFR positive); an emptySnapshot (no EGFR) -> require_review.
    const pkg = buildCandidatePackage([readyMedicationCandidate("cand-rr", "rxnorm:osimertinib")]);
    const sharedFeedbackStore = createInMemorySafetyFeedbackStore();
    const [siteCheck] = createClinicalSafetyReviewTools({
      trustedRuntimeClock: SITE_CHECK_CLOCK,
      trustedCandidatePackageResolver: () => pkg,
      trustedSafetyReviewInputResolver: () => ({ locked_snapshot: emptySnapshot() }),
      trustedSafetyFeedbackStore: sharedFeedbackStore,
      trustedSafetyReviewStore: createInMemorySafetyReviewStore(),
    });
    const result = await siteCheck.execute("g5", defaultSiteCheckArgs());

    // "status passed" means the safety TOOL completed and produced valid feedback; it is
    // NOT a clinical clearance. The clinical outcome lives in aggregate_decision / feedback.
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
    const ref = result.details.safety_feedback_ref as string;
    const resolved = sharedFeedbackStore.resolve({ safety_feedback_ref: ref, binding: bindingFixture, source_candidate_package_id: pkg.candidate_package_id });
    expect(resolved.safety_feedback.decisions.find((decision) => decision.candidate_id === "cand-rr")?.decision).toBe("require_review");

    const plannerTools = createInterventionPlannerTools({
      trustedRuntimeClock: SITE_CHECK_CLOCK,
      trustedCandidatePackageStore: { resolve: () => pkg },
      trustedSafetyFeedbackStore: sharedFeedbackStore,
      trustedRevisionStore: memoryRevisionStore(),
      expectedSafetyPolicyVersion: "safety_policy.v1",
      revisionPolicyVersion: "planner_safety_revision_policy.v1",
    } satisfies InterventionPlannerToolOptions);
    const revise = plannerTools.find((tool) => tool.name === "pi_intervention_planner.revise_from_safety");
    if (!revise) throw new Error("missing revise_from_safety");
    const reviseResult = await revise.execute("g5-revise", { binding: bindingFixture, candidate_package_ref: "candidate-package-ref-1", safety_feedback_ref: ref });
    const revised = reviseResult.details.candidate_package as CandidatePackageV1;
    expect(revised.readiness_buckets.blocked_by_missing_information).toContain("cand-rr");
    expect(revised.candidates.map((candidate) => candidate.candidate_id)).toContain("cand-rr"); // require_review keeps the candidate, only downgrades it
  });
});

describe("Gate 6 — custom ruleProvider on the documented normalized-code contract", () => {
  it("normalized custom rule codes + uppercase snapshot codes still fire (snapshot-side F1 normalization)", async () => {
    // Rule supplies normalized (lowercase) allergen per the SafetyRuleSetV1 contract;
    // the snapshot records the allergy in conventional uppercase. They must still match.
    const ruleSet: SafetyRuleSetV1 = { ...emptyRuleSet(), allergy_rules: [{ medication_code: "rxnorm:customdrug", allergen_codes: ["allergen:custommarker"], rule_ref: "rule:custom:allergy" }] };
    const pkg = buildCandidatePackage([readyMedicationCandidate("cand-c", "rxnorm:customdrug")]);
    const { siteCheck } = siteCheckHarness(pkg, { ...emptySnapshot(), allergies: [{ substance_code: "ALLERGEN:CustomMarker" }] }, { ruleProvider: { getRuleSet: () => ruleSet } });
    const result = await siteCheck.execute("g6a", defaultSiteCheckArgs());
    expect(result.details.aggregate_decision).toBe("block");
  });

  it("custom regulatory gate + absent biomarker -> require_review (fail-safe, never allow)", async () => {
    const ruleSet: SafetyRuleSetV1 = { ...emptyRuleSet(), regulatory_gate_rules: [{ action_code: "rxnorm:customgated", required_biomarker_code: "biomarker:custommarker", required_status: "positive", rule_ref: "rule:custom:gate" }] };
    const pkg = buildCandidatePackage([readyMedicationCandidate("cand-g", "rxnorm:customgated")]);
    const { siteCheck } = siteCheckHarness(pkg, emptySnapshot(), { ruleProvider: { getRuleSet: () => ruleSet } });
    const result = await siteCheck.execute("g6b", defaultSiteCheckArgs());
    expect(result.details.aggregate_decision).toBe("require_review");
  });
});
