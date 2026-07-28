import { describe, expect, it } from "vitest";
import { SAFETY_DECISIONS_V1, SAFETY_SEVERITIES_V1, type SafetyDecisionV1, type SafetySeverityV1 } from "@gelato/schemas";
import { checkDrugAllergy } from "../src/checks/drug-allergy.ts";
import { evaluateCandidates } from "../src/checks/aggregate.ts";
import { aggregateReviewDecision } from "../src/policy/decision-lattice.ts";
import { extractSnapshotView } from "../src/context/safety-review-input.ts";
import { FIXTURE_SAFETY_RULE_SET_V1 } from "../src/rules/fixture-safety-rules.ts";
import {
  buildCandidatePackage,
  defaultSiteCheckArgs,
  emptySnapshot,
  readyMedicationCandidate,
  siteCheckHarness,
  snapshotWithAllergy,
} from "./fixtures.ts";

function expectVocab(decision: SafetyDecisionV1 | undefined, severity: SafetySeverityV1 | undefined): void {
  expect(SAFETY_DECISIONS_V1).toContain(decision);
  expect(SAFETY_SEVERITIES_V1).toContain(severity);
}

/** Run site_check on a single medication candidate against a raw snapshot stub. */
async function runMedication(medicationCode: string, snapshot: Record<string, unknown>) {
  const pkg = buildCandidatePackage([readyMedicationCandidate("cand-1", medicationCode)]);
  const { siteCheck } = siteCheckHarness(pkg, snapshot);
  const result = await siteCheck.execute("m", defaultSiteCheckArgs());
  expectVocab(result.details.aggregate_decision, result.details.aggregate_severity);
  return result;
}

const snapshotWith = (overrides: Record<string, unknown>): Record<string, unknown> => ({ ...emptySnapshot(), ...overrides });

describe("medication-action internal checks (decision surface)", () => {
  it("drug allergy → block / critical / persisted HumanReview handoff", async () => {
    const result = await runMedication("rxnorm:contra-drug", snapshotWithAllergy());
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
    expect(result.details.aggregate_severity).toBe("critical");
    expect(result.terminate).toBeUndefined();
    expect(typeof result.details.safety_review_ref).toBe("string");
    expect(result.details.final_verifier_handoff).toMatchObject({
      package_path: "HumanReview",
      critical_safety_block: true,
      terminate_before_final_verifier: false,
    });
  });

  it("drug interaction → warn (monitorable)", async () => {
    const result = await runMedication("rxnorm:simvastatin", snapshotWith({ active_medications: [{ medication_code: "rxnorm:clarithromycin" }] }));
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("warn");
    expect(result.details.aggregate_severity).toBe("medium");
  });

  it("drug interaction → block (contraindicated)", async () => {
    const result = await runMedication("rxnorm:warfarin", snapshotWith({ active_medications: [{ medication_code: "rxnorm:aspirin" }] }));
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
    expect(result.details.aggregate_severity).toBe("high");
    expect(result.terminate).toBeUndefined();
  });

  it("dose range → block (above safe maximum)", async () => {
    const result = await runMedication("rxnorm:methotrexate", snapshotWith({ planned_doses: [{ medication_code: "rxnorm:methotrexate", dose: 50, unit: "mg" }] }));
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
    expect(result.details.aggregate_severity).toBe("high");
  });

  it("renal/hepatic dose → require_review (moderate impairment)", async () => {
    const result = await runMedication("rxnorm:cisplatin", snapshotWith({ biomarkers: [{ code: "organ:renal_function", status: "moderate" }] }));
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
    expect(result.details.aggregate_severity).toBe("medium");
  });

  it("renal/hepatic dose → block (severe impairment)", async () => {
    const result = await runMedication("rxnorm:cisplatin", snapshotWith({ biomarkers: [{ code: "organ:renal_function", status: "severe" }] }));
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
    expect(result.details.aggregate_severity).toBe("high");
  });

  it("duplicate therapy → warn (same governed class)", async () => {
    const result = await runMedication("rxnorm:lisinopril", snapshotWith({ active_medications: [{ medication_code: "rxnorm:enalapril" }] }));
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("warn");
  });

  it("duplicate therapy → block (same governed class, block rule)", async () => {
    const result = await runMedication("rxnorm:enoxaparin", snapshotWith({ active_medications: [{ medication_code: "rxnorm:dalteparin" }] }));
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
    expect(result.details.aggregate_severity).toBe("high");
  });

  it("high-alert medication → warn", async () => {
    const result = await runMedication("rxnorm:insulin-regular", emptySnapshot());
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("warn");
  });

  it("high-alert medication → require_review", async () => {
    const result = await runMedication("rxnorm:fentanyl", emptySnapshot());
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("missing biomarker prerequisite → require_review", async () => {
    const result = await runMedication("rxnorm:trastuzumab", emptySnapshot());
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("regulatory gate mismatch → block", async () => {
    const result = await runMedication("rxnorm:osimertinib", snapshotWith({ biomarkers: [{ code: "biomarker:egfr", status: "negative" }] }));
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
    expect(result.details.aggregate_severity).toBe("high");
  });

  it("missing required baseline test → require_review", async () => {
    const result = await runMedication("rxnorm:doxorubicin", emptySnapshot());
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });
});

describe("drug-allergy rule-mapped vs intrinsic path (L4)", () => {
  it("carries the governed rule id on the rule-mapped allergen path", () => {
    const view = extractSnapshotView({ allergies: [{ substance_code: "allergen:penicillin" }] });
    const finding = checkDrugAllergy("cand-1", "rxnorm:penicillin", view, FIXTURE_SAFETY_RULE_SET_V1);
    expect(finding?.decision).toBe("block");
    expect(finding?.severity).toBe("critical");
    expect(finding?.structured_rule_refs).toContain("rule:allergy:penicillin");
    expect(finding?.structured_rule_refs).not.toContain("intrinsic:self_allergen");
  });

  it("falls back to the intrinsic self-allergen ref when no rule maps the allergen", () => {
    const view = extractSnapshotView({ allergies: [{ substance_code: "rxnorm:contra-drug" }] });
    const finding = checkDrugAllergy("cand-1", "rxnorm:contra-drug", view, FIXTURE_SAFETY_RULE_SET_V1);
    expect(finding?.decision).toBe("block");
    expect(finding?.structured_rule_refs).toEqual(["intrinsic:self_allergen"]);
  });
});

describe("candidate + review aggregation across a warn and a block (F)", () => {
  it("rolls a warn candidate and a block candidate up to a review block", () => {
    const pkg = buildCandidatePackage([
      readyMedicationCandidate("cand-block", "rxnorm:warfarin"),
      readyMedicationCandidate("cand-warn", "rxnorm:simvastatin"),
    ]);
    const view = extractSnapshotView({ active_medications: [{ medication_code: "rxnorm:aspirin" }, { medication_code: "rxnorm:clarithromycin" }] });
    const evaluation = evaluateCandidates(pkg, view, FIXTURE_SAFETY_RULE_SET_V1);

    const blockAggregate = evaluation.aggregates.find((entry) => entry.candidate_id === "cand-block");
    const warnAggregate = evaluation.aggregates.find((entry) => entry.candidate_id === "cand-warn");
    expect(blockAggregate?.decision).toBe("block");
    expect(blockAggregate?.severity).toBe("high");
    expect(warnAggregate?.decision).toBe("warn");
    expectVocab(blockAggregate?.decision, blockAggregate?.severity);
    expectVocab(warnAggregate?.decision, warnAggregate?.severity);

    const review = aggregateReviewDecision(evaluation.aggregates);
    expect(review.decision).toBe("block");
    expect(review.terminate).toBe(false);
  });
});
