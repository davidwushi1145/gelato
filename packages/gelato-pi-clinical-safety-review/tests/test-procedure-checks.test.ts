import { describe, expect, it } from "vitest";
import { SAFETY_DECISIONS_V1, SAFETY_SEVERITIES_V1, type InterventionActionV1, type SafetyDecisionV1, type SafetySeverityV1 } from "@gelato/schemas";
import {
  buildCandidatePackage,
  defaultSiteCheckArgs,
  emptySnapshot,
  readyCandidateWithAction,
  siteCheckHarness,
} from "./fixtures.ts";

function expectVocab(decision: SafetyDecisionV1 | undefined, severity: SafetySeverityV1 | undefined): void {
  expect(SAFETY_DECISIONS_V1).toContain(decision);
  expect(SAFETY_SEVERITIES_V1).toContain(severity);
}

/** Run site_check on a single test/procedure candidate against a raw snapshot stub. */
async function runAction(action: InterventionActionV1, snapshot: Record<string, unknown>) {
  const pkg = buildCandidatePackage([readyCandidateWithAction("cand-1", action)]);
  const { siteCheck } = siteCheckHarness(pkg, snapshot);
  const result = await siteCheck.execute("tp", defaultSiteCheckArgs());
  expectVocab(result.details.aggregate_decision, result.details.aggregate_severity);
  return result;
}

const snapshotWith = (overrides: Record<string, unknown>): Record<string, unknown> => ({ ...emptySnapshot(), ...overrides });
const test = (test_code: string, test_name: string): InterventionActionV1 => ({ kind: "diagnostic_test", test_code, test_name });
const procedure = (procedure_code: string, procedure_name: string): InterventionActionV1 => ({ kind: "procedure", procedure_code, procedure_name });

describe("diagnostic-test internal checks (decision surface)", () => {
  it("duplicate test → warn when a recent result is already on file", async () => {
    const result = await runAction(test("test:ct-chest", "CT chest"), snapshotWith({ biomarkers: [{ code: "test:ct-chest", status: "completed" }] }));
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("warn");
  });

  it("contrast safety → require_review on moderate renal impairment", async () => {
    const result = await runAction(test("test:ct-with-contrast", "CT with contrast"), snapshotWith({ biomarkers: [{ code: "organ:renal_function", status: "moderate" }] }));
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
    expect(result.details.aggregate_severity).toBe("medium");
  });

  it("contrast safety → block on severe renal impairment", async () => {
    const result = await runAction(test("test:ct-with-contrast", "CT with contrast"), snapshotWith({ biomarkers: [{ code: "organ:renal_function", status: "severe" }] }));
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
    expect(result.details.aggregate_severity).toBe("high");
  });

  it("sedation risk → require_review for a sedation-bearing test", async () => {
    const result = await runAction(test("test:colonoscopy", "Colonoscopy"), emptySnapshot());
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });
});

describe("procedure internal checks (decision surface)", () => {
  it("peri-procedure anticoagulation → warn on an active anticoagulant", async () => {
    const result = await runAction(procedure("procedure:core-biopsy", "Core biopsy"), snapshotWith({ active_medications: [{ medication_code: "rxnorm:apixaban" }] }));
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("warn");
    expect(result.details.aggregate_severity).toBe("medium");
  });

  it("peri-procedure anticoagulation → block for a high-bleeding-risk procedure", async () => {
    const result = await runAction(procedure("procedure:neurosurgery", "Neurosurgery"), snapshotWith({ active_medications: [{ medication_code: "rxnorm:rivaroxaban" }] }));
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
    expect(result.details.aggregate_severity).toBe("high");
    expect(result.terminate).toBeUndefined();
  });

  it("sedation risk → require_review for a sedation-bearing procedure", async () => {
    const result = await runAction(procedure("procedure:bronchoscopy", "Bronchoscopy"), emptySnapshot());
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("required baseline test → require_review for a procedure missing its baseline test", async () => {
    const result = await runAction(procedure("procedure:liver-biopsy", "Liver biopsy"), emptySnapshot());
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });
});
