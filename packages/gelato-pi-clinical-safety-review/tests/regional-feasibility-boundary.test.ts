import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { makeSafetyCheckResult } from "../src/contracts/safety-check-result.ts";
import { createClinicalSafetyReviewTools } from "../src/tools/clinical-safety-review-tools.ts";
import { evaluateRegionalFeasibilityPolicyV1 } from "../src/policy/regional-feasibility-policy.ts";
import { favorableRegionalAssessment } from "./fixtures.ts";

describe("regional feasibility trusted decisioning boundary", () => {
  it("keeps decisioning unavailable implicitly but exposes the explicit v2 trusted factory path", () => {
    const runtimeSources = [
      "packages/gelato-pi-clinical-safety-review/src/tools/clinical-safety-review-tools.ts",
      "packages/gelato-pi-clinical-safety-review/extensions/gelato-clinical-safety-review.ts",
      "packages/gelato-agent-core/src/runtime/composition-root.ts",
    ].map((file) => fs.readFileSync(file, "utf8")).join("\n");
    expect(runtimeSources).toContain("applyRegionalFeasibilityDecisioningV1");
    expect(runtimeSources).toContain("consumeTrustedSafetyContextV1");
    expect(() => createClinicalSafetyReviewTools({ regionalFeasibilityMode: "decisioning_v1" }))
      .toThrow("regional_feasibility_decisioning_policy_invalid");
    expect(() => createClinicalSafetyReviewTools({
      regionalFeasibilityMode: "decisioning_v1",
      safetyPolicyVersion: "safety_policy.v1",
    })).toThrow("regional_feasibility_decisioning_policy_invalid");
    expect(() => createClinicalSafetyReviewTools({
      regionalFeasibilityMode: "decisioning_v1",
      safetyPolicyVersion: "safety_policy.v2",
    })).not.toThrow();
  });

  it("keeps regional results out of the persisted clinical check-result contract", () => {
    const regional = evaluateRegionalFeasibilityPolicyV1({
      assessment: favorableRegionalAssessment("cand-1"),
      objective_site_requirement: "regional_proxy_sufficient",
      mode: "decisioning_v1",
    });
    expect(JSON.stringify(regional)).toContain("regional_feasibility_proxy");
    expect(() => makeSafetyCheckResult({
      check_id: "regional:cand-1",
      check_type: "regional_guideline_feasibility",
      candidate_id: "cand-1",
      decision: "allow",
      severity: "low",
      reason_codes: ["regional_feasibility_favorable"],
      reasons: [],
    })).toThrow("regional_feasibility_finding_cannot_be_persisted_as_clinical_check_result");
  });

  it("persists canonical clinical question/request evidence and omits empty optionals", () => {
    const finding = {
      check_id: "biomarker:cand-1",
      check_type: "biomarker_prerequisite" as const,
      candidate_id: "cand-1",
      decision: "require_review" as const,
      severity: "medium" as const,
      reason_codes: ["biomarker_required"],
      reasons: ["A governed prerequisite is missing."],
      added_safety_questions: ["Confirm the governed prerequisite."],
      requested_information: ["biomarker:required"],
    };
    const result = makeSafetyCheckResult(finding);
    expect(result.added_safety_questions).toEqual(finding.added_safety_questions);
    expect(result.requested_information).toEqual(finding.requested_information);
    expect(result.added_safety_questions).not.toBe(finding.added_safety_questions);
    expect(result.requested_information).not.toBe(finding.requested_information);
    expect(makeSafetyCheckResult({
      ...finding,
      added_safety_questions: [],
      requested_information: [],
    })).not.toHaveProperty("added_safety_questions");
    expect(makeSafetyCheckResult({
      ...finding,
      added_safety_questions: [],
      requested_information: [],
    })).not.toHaveProperty("requested_information");
  });

  it("adapter-facing policy results expose no host persistence or terminal authority", () => {
    const source = fs.readFileSync("packages/gelato-pi-clinical-safety-review/src/policy/regional-feasibility-policy.ts", "utf8");
    expect(source).not.toMatch(/postgres|database|repository|human_approval|gate_a_report/i);
    const result = evaluateRegionalFeasibilityPolicyV1({
      assessment: favorableRegionalAssessment("cand-1"),
      objective_site_requirement: "regional_proxy_sufficient",
      mode: "decisioning_v1",
    });
    expect(result).not.toHaveProperty("terminate");
    expect(result.effect).not.toBe("block");
    expect(result.severity).not.toBe("critical");
  });
});
