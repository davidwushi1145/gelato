import { describe, expect, it } from "vitest";
import { deriveRegionalFeasibilitySummaryV1 } from "../src/contracts/safety-review-package.ts";
import { applyRegionalFeasibilityDecisioningV1 } from "../src/policy/apply-regional-feasibility-decisioning.ts";
import { aggregateCandidateDecision } from "../src/policy/decision-lattice.ts";
import {
  assertCanonicalRegionalFeasibilityAuditResultV1,
  assertRegionalFeasibilityAuditResultAssessmentBindingV1,
  evaluateRegionalFeasibilityPolicyV1,
  verifyRegionalFeasibilityAuditResultsV1,
} from "../src/policy/regional-feasibility-policy.ts";
import { favorableRegionalAssessment } from "./fixtures.ts";

describe("regional feasibility audit/result contracts", () => {
  it("derives a closed PHI-safe count summary", () => {
    const favorable = favorableRegionalAssessment("cand-a");
    const unknown = favorableRegionalAssessment("cand-b", { regional_feasibility: "unknown" });
    const results = [favorable, unknown].map((assessment) => evaluateRegionalFeasibilityPolicyV1({
      assessment,
      objective_site_requirement: "regional_proxy_sufficient",
      mode: "audit_only_v1",
    }));
    const summary = deriveRegionalFeasibilitySummaryV1({ mode: "audit_only_v1", assessments: [favorable, unknown], results });
    expect(summary).toEqual({
      mode: "audit_only_v1",
      evaluated_candidate_count: 2,
      require_review_count: 1,
      warning_count: 0,
      site_verification_status: "not_performed",
    });
    expect(Object.keys(summary)).toEqual(["mode", "evaluated_candidate_count", "require_review_count", "warning_count", "site_verification_status"]);
    expect(JSON.stringify(summary)).not.toMatch(/claim:|evidence:|resource|patient|context_id/i);
  });

  it("enforces the exact closed audit-result key set", () => {
    const assessment = favorableRegionalAssessment("cand-1");
    const result = evaluateRegionalFeasibilityPolicyV1({
      assessment,
      objective_site_requirement: "regional_proxy_sufficient",
      mode: "audit_only_v1",
    });
    expect(() => assertCanonicalRegionalFeasibilityAuditResultV1(result)).not.toThrow();
    expect(() => assertCanonicalRegionalFeasibilityAuditResultV1({ ...result, terminate: true })).toThrow("regional_feasibility_audit_result_rejected");
    const { assessment_digest: _digest, ...missing } = result;
    expect(() => assertCanonicalRegionalFeasibilityAuditResultV1(missing)).toThrow("regional_feasibility_audit_result_rejected");
  });

  it("keeps governed audit authority out of transient findings and planner decisions", () => {
    const assessment = favorableRegionalAssessment("cand-1");
    const result = evaluateRegionalFeasibilityPolicyV1({
      assessment,
      objective_site_requirement: "regional_proxy_sufficient",
      mode: "decisioning_v1",
    });
    const verified = verifyRegionalFeasibilityAuditResultsV1([result], [assessment]);
    const [adapted] = applyRegionalFeasibilityDecisioningV1([aggregateCandidateDecision("cand-1", [])], verified);
    const transient = adapted.findings.at(-1)!;
    expect(transient).not.toHaveProperty("claim_ids");
    expect(transient).not.toHaveProperty("evidence_refs");
    expect(transient).not.toHaveProperty("resource_constraints");
    expect(adapted.dto).toEqual({ candidate_id: "cand-1", decision: "allow", severity: "low", reason_codes: ["regional_feasibility_favorable"] });
  });

  it("never exposes proxy terminal authority", () => {
    const result = evaluateRegionalFeasibilityPolicyV1({
      assessment: favorableRegionalAssessment("cand-1", { regional_feasibility: "unknown" }),
      objective_site_requirement: "regional_proxy_sufficient",
      mode: "decisioning_v1",
    });
    expect(result.effect).toBe("require_review");
    expect(result.severity).toBe("medium");
    expect(result).not.toHaveProperty("terminate");
    expect(result).not.toHaveProperty("final_verifier_handoff");
  });

  it("rejects a well-formed substituted assessment digest at every paired boundary", () => {
    const assessment = favorableRegionalAssessment("cand-1");
    const result = evaluateRegionalFeasibilityPolicyV1({
      assessment,
      objective_site_requirement: "regional_proxy_sufficient",
      mode: "decisioning_v1",
    });
    const forged = { ...result, assessment_digest: `sha256:${"f".repeat(64)}` };

    // Result-only validation is intentionally shape/canonical validation.
    expect(() => assertCanonicalRegionalFeasibilityAuditResultV1(forged)).not.toThrow();
    expect(() => assertRegionalFeasibilityAuditResultAssessmentBindingV1(forged, assessment))
      .toThrow("regional_feasibility_audit_binding_rejected");
    expect(() => verifyRegionalFeasibilityAuditResultsV1([forged], [assessment]))
      .toThrow("regional_feasibility_audit_binding_rejected");
    expect(() => verifyRegionalFeasibilityAuditResultsV1([result], [favorableRegionalAssessment("cand-other")]))
      .toThrow("regional_feasibility_audit_binding_rejected");
    expect(() => verifyRegionalFeasibilityAuditResultsV1([], [assessment]))
      .toThrow("regional_feasibility_audit_binding_rejected");
    expect(() => applyRegionalFeasibilityDecisioningV1(
      [aggregateCandidateDecision("cand-1", [])],
      [forged] as never,
    )).toThrow("regional_feasibility_audit_results_unverified");
  });
});
