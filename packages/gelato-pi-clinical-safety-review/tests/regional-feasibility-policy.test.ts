import { describe, expect, it } from "vitest";
import type { RegionalFeasibilityAssessmentV1, RegionalResourceConstraintV1 } from "@gelato/schemas";
import { evaluateRegionalGuidelineFeasibilityV1 } from "../src/checks/regional-guideline-feasibility.ts";
import { verifyRegionalFeasibilityContextV1 } from "../src/context/regional-feasibility-context.ts";
import type { SafetyCheckFindingV1 } from "../src/contracts/safety-check-result.ts";
import { applyRegionalFeasibilityDecisioningV1 } from "../src/policy/apply-regional-feasibility-decisioning.ts";
import { aggregateCandidateDecision } from "../src/policy/decision-lattice.ts";
import {
  assertCanonicalRegionalFeasibilityAuditResultV1,
  evaluateRegionalFeasibilityPolicyV1,
  verifyRegionalFeasibilityAuditResultsV1,
  type RegionalFeasibilityAuditResultV1,
} from "../src/policy/regional-feasibility-policy.ts";
import {
  buildCandidatePackage,
  favorableRegionalAssessment,
  readyCandidateWithAction,
  readyMedicationCandidate,
} from "./fixtures.ts";

const requiredResource: RegionalResourceConstraintV1 = {
  resource_type: "equipment",
  resource_code: "infusion-chair",
  requirement: "required",
  site_attestation_required: true,
  evidence_refs: ["evidence:resource"],
};

function evaluate(
  overrides: Partial<RegionalFeasibilityAssessmentV1> = {},
  options: { objective?: "regional_proxy_sufficient" | "site_operational_verification_required"; mode?: "audit_only_v1" | "decisioning_v1" } = {},
): RegionalFeasibilityAuditResultV1 {
  const assessment = favorableRegionalAssessment("cand-1", overrides);
  return evaluateRegionalFeasibilityPolicyV1({
    assessment,
    objective_site_requirement: options.objective ?? "regional_proxy_sufficient",
    mode: options.mode ?? "audit_only_v1",
  });
}

function verifiedEvaluation(
  overrides: Partial<RegionalFeasibilityAssessmentV1> = {},
  options: { objective?: "regional_proxy_sufficient" | "site_operational_verification_required"; mode?: "audit_only_v1" | "decisioning_v1" } = {},
) {
  const assessment = favorableRegionalAssessment("cand-1", overrides);
  const result = evaluateRegionalFeasibilityPolicyV1({
    assessment,
    objective_site_requirement: options.objective ?? "regional_proxy_sufficient",
    mode: options.mode ?? "decisioning_v1",
  });
  return verifyRegionalFeasibilityAuditResultsV1([result], [assessment]);
}

function clinicalFinding(
  candidateId: string,
  decision: SafetyCheckFindingV1["decision"],
  severity: SafetyCheckFindingV1["severity"],
  reason: string,
): SafetyCheckFindingV1 {
  return {
    check_id: `clinical:${candidateId}:${reason}`,
    check_type: "drug_interaction",
    candidate_id: candidateId,
    decision,
    severity,
    reason_codes: [reason],
    reasons: [],
    added_safety_questions: [`question:${reason}`],
    requested_information: [`information:${reason}`],
  };
}

describe("regional feasibility policy matrix (POL-001..021)", () => {
  it("POL-001 maps favorable applicable proxy evidence to allow/low", () => {
    const result = evaluate();
    expect(result).toMatchObject({ effect: "allow", severity: "low", decision_applied: false, reason_codes: ["regional_feasibility_favorable"] });
  });

  it("POL-002 maps limited access to warn/medium", () => {
    expect(evaluate({ regional_feasibility: "limited" })).toMatchObject({
      effect: "warn",
      severity: "medium",
      reason_codes: ["regional_access_limited"],
    });
  });

  it("POL-003 maps required site-attested resources to review with canonical requests", () => {
    const result = evaluate({ feasibility_requirement: "site_verification_required", resource_constraints: [requiredResource] });
    expect(result).toMatchObject({
      effect: "require_review",
      severity: "medium",
      reason_codes: ["required_resource_unverified"],
      added_safety_questions: ["Has the required site capability been verified?"],
      requested_information: ["site_resource_attestation:infusion-chair"],
    });
  });

  it("POL-004 maps a direct-site objective to high review", () => {
    const result = evaluate(
      { feasibility_requirement: "site_verification_required" },
      { objective: "site_operational_verification_required" },
    );
    expect(result).toMatchObject({
      effect: "require_review",
      severity: "high",
      reason_codes: ["site_feasibility_unverified", "regional_feasibility_favorable"],
      added_safety_questions: [],
      requested_information: ["site_operational_feasibility_attestation"],
    });
  });

  it("POL-005 maps governed guideline non-applicability to high review", () => {
    expect(evaluate({ guideline_applicability: "not_applicable", regional_feasibility: "unknown" })).toMatchObject({
      effect: "require_review",
      severity: "high",
      reason_codes: ["regional_guideline_not_applicable"],
    });
  });

  it("POL-006 maps not-evaluated, uncertain, and unknown states to medium review", () => {
    const noAuthority = { claim_ids: [], evidence_refs: [], resource_constraints: [] } as const;
    expect(evaluate({ ...noAuthority, evaluation_status: "not_evaluated", guideline_applicability: "not_evaluated", regional_feasibility: "unknown" })).toMatchObject({ effect: "require_review", severity: "medium", reason_codes: ["regional_feasibility_unknown"] });
    expect(evaluate({ guideline_applicability: "uncertain", regional_feasibility: "unknown" })).toMatchObject({ effect: "require_review", severity: "medium", reason_codes: ["regional_feasibility_unknown"] });
    expect(evaluate({ regional_feasibility: "unknown" })).toMatchObject({ effect: "require_review", severity: "medium", reason_codes: ["regional_feasibility_unknown"] });
  });

  it("POL-007 maps unresolved evidence conflict to high review", () => {
    expect(evaluate({ regional_feasibility: "unknown", evidence_conflict_status: "unresolved" })).toMatchObject({
      effect: "require_review",
      severity: "high",
      reason_codes: ["regional_feasibility_evidence_conflict", "regional_feasibility_unknown"],
    });
  });

  it("POL-008 keeps candidate-out-of-scope as no-effect audit only", () => {
    const result = evaluate({
      evaluation_status: "not_applicable",
      guideline_applicability: "not_evaluated",
      regional_feasibility: "unknown",
      evidence_conflict_status: "none",
      feasibility_requirement: "regional_proxy_sufficient",
      claim_ids: [],
      evidence_refs: [],
      resource_constraints: [],
    }, { mode: "decisioning_v1" });
    expect(result).toMatchObject({ effect: "no_effect", severity: "none", decision_applied: false, reason_codes: ["regional_feasibility_not_applicable"] });
  });

  it("POL-009 accumulates objective-site, resource, and limited conditions in policy order", () => {
    const result = evaluate({
      regional_feasibility: "limited",
      feasibility_requirement: "site_verification_required",
      resource_constraints: [requiredResource],
    }, { objective: "site_operational_verification_required" });
    expect(result).toMatchObject({
      effect: "require_review",
      severity: "high",
      reason_codes: ["site_feasibility_unverified", "required_resource_unverified", "regional_access_limited"],
      added_safety_questions: ["Has the required site capability been verified?"],
      requested_information: ["site_operational_feasibility_attestation", "site_resource_attestation:infusion-chair"],
    });
  });

  it("POL-010 accumulates conflict, resource, and unknown in canonical order", () => {
    const result = evaluate({
      regional_feasibility: "unknown",
      evidence_conflict_status: "unresolved",
      feasibility_requirement: "site_verification_required",
      resource_constraints: [requiredResource],
    });
    expect(result).toMatchObject({
      effect: "require_review",
      severity: "high",
      reason_codes: ["regional_feasibility_evidence_conflict", "required_resource_unverified", "regional_feasibility_unknown"],
    });
  });

  it("POL-011 replays byte-identical and never normalizes noncanonical policy input", () => {
    const assessment = favorableRegionalAssessment("cand-1", { claim_ids: ["claim:a", "claim:b"] });
    expect(evaluateRegionalFeasibilityPolicyV1({ assessment, objective_site_requirement: "regional_proxy_sufficient", mode: "audit_only_v1" }))
      .toEqual(evaluateRegionalFeasibilityPolicyV1({ assessment, objective_site_requirement: "regional_proxy_sufficient", mode: "audit_only_v1" }));
    expect(() => evaluateRegionalFeasibilityPolicyV1({
      assessment: { ...assessment, claim_ids: ["claim:b", "claim:a"] },
      objective_site_requirement: "regional_proxy_sufficient",
      mode: "audit_only_v1",
    })).toThrow("regional_feasibility_policy_input_rejected");
  });

  it("POL-012 ignores audit-only resource descriptions for decision fields", () => {
    const base = evaluate({ feasibility_requirement: "site_verification_required", resource_constraints: [requiredResource] });
    const described = evaluate({ feasibility_requirement: "site_verification_required", resource_constraints: [{ ...requiredResource, description: "Free text is audit only." }] });
    const decisionFields = ({ effect, severity, reason_codes, added_safety_questions, requested_information }: RegionalFeasibilityAuditResultV1) => ({ effect, severity, reason_codes, added_safety_questions, requested_information });
    expect(decisionFields(described)).toEqual(decisionFields(base));
  });

  it("POL-013 has no reimbursement or recommendation-grade decision input", () => {
    const assessment = favorableRegionalAssessment("cand-1");
    const auditOnlyClaimMetadata = { recommendation_grade: "A", guideline_reported_reimbursement_signal: "reported_included" };
    expect(Object.keys(assessment)).not.toContain("recommendation_grade");
    expect(Object.keys(assessment)).not.toContain("guideline_reported_reimbursement_signal");
    expect(auditOnlyClaimMetadata).toBeDefined();
    expect(evaluate()).toMatchObject({ effect: "allow", reason_codes: ["regional_feasibility_favorable"] });
  });

  it("POL-014 rejects malformed proxy block/critical output", () => {
    expect(() => assertCanonicalRegionalFeasibilityAuditResultV1({ ...evaluate(), effect: "block", severity: "critical" }))
      .toThrow("regional_feasibility_audit_result_rejected");
    expect(() => assertCanonicalRegionalFeasibilityAuditResultV1({ ...evaluate(), effect: "require_review", severity: "high" }))
      .toThrow("regional_feasibility_audit_result_rejected");
  });

  it("POL-015 preserves a clinical block over regional allow or review", () => {
    const clinical = aggregateCandidateDecision("cand-1", [clinicalFinding("cand-1", "block", "critical", "clinical_block")]);
    expect(applyRegionalFeasibilityDecisioningV1([clinical], verifiedEvaluation())[0].dto).toMatchObject({ decision: "block", severity: "critical", reason_codes: ["clinical_block"] });
    expect(applyRegionalFeasibilityDecisioningV1([clinical], verifiedEvaluation({ regional_feasibility: "unknown" }))[0].dto).toMatchObject({ decision: "block", severity: "critical", reason_codes: ["clinical_block"] });
  });

  it("POL-016 preserves clinical warning and keeps favorable proxy non-contributing", () => {
    const clinical = aggregateCandidateDecision("cand-1", [clinicalFinding("cand-1", "warn", "medium", "clinical_warn")]);
    const [adapted] = applyRegionalFeasibilityDecisioningV1([clinical], verifiedEvaluation());
    expect(adapted.dto).toMatchObject({ decision: "warn", reason_codes: ["clinical_warn"] });
  });

  it("POL-017 replaces generic allow reason with regional favorable in decisioning", () => {
    const clinical = aggregateCandidateDecision("cand-1", []);
    const [adapted] = applyRegionalFeasibilityDecisioningV1([clinical], verifiedEvaluation());
    expect(adapted.dto).toEqual({ candidate_id: "cand-1", decision: "allow", severity: "low", reason_codes: ["regional_feasibility_favorable"] });
  });

  it("POL-018 keeps audit-only results unapplied and outside the clinical lattice", () => {
    const audit = verifiedEvaluation({}, { mode: "audit_only_v1" });
    expect(audit[0].decision_applied).toBe(false);
    expect(() => applyRegionalFeasibilityDecisioningV1([aggregateCandidateDecision("cand-1", [])], audit))
      .toThrow("regional_feasibility_decisioning_input_rejected");
  });

  it("POL-019 never converts no-effect into a lattice finding", () => {
    const clinical = aggregateCandidateDecision("cand-1", []);
    const noEffect = verifiedEvaluation({
      evaluation_status: "not_applicable",
      guideline_applicability: "not_evaluated",
      regional_feasibility: "unknown",
      evidence_conflict_status: "none",
      feasibility_requirement: "regional_proxy_sufficient",
      claim_ids: [],
      evidence_refs: [],
      resource_constraints: [],
    }, { mode: "decisioning_v1" });
    const [adapted] = applyRegionalFeasibilityDecisioningV1([clinical], noEffect);
    expect(adapted).toBe(clinical);
    expect(adapted.findings).toHaveLength(0);
  });

  it("POL-020 preserves clinical finding order and appends the regional contributor", () => {
    const first = clinicalFinding("cand-1", "warn", "medium", "clinical_first");
    const second = clinicalFinding("cand-1", "warn", "medium", "clinical_second");
    const clinical = aggregateCandidateDecision("cand-1", [first, second]);
    const [adapted] = applyRegionalFeasibilityDecisioningV1([clinical], verifiedEvaluation({ regional_feasibility: "limited" }));
    expect(adapted.findings.map((finding) => finding.check_id)).toEqual([
      first.check_id,
      second.check_id,
      "regional_guideline_feasibility:cand-1",
    ]);
    expect(adapted.dto.reason_codes).toEqual(["clinical_first", "clinical_second", "regional_access_limited"]);
  });

  it("POL-021 rejects duplicate or noncanonical regional result sets", () => {
    const assessmentA = favorableRegionalAssessment("cand-a");
    const assessmentB = favorableRegionalAssessment("cand-b");
    const a = evaluateRegionalFeasibilityPolicyV1({ assessment: assessmentA, objective_site_requirement: "regional_proxy_sufficient", mode: "decisioning_v1" });
    const b = evaluateRegionalFeasibilityPolicyV1({ assessment: assessmentB, objective_site_requirement: "regional_proxy_sufficient", mode: "decisioning_v1" });
    const aggregates = [aggregateCandidateDecision("cand-a", []), aggregateCandidateDecision("cand-b", [])];
    expect(() => verifyRegionalFeasibilityAuditResultsV1([b, a], [assessmentB, assessmentA])).toThrow("regional_feasibility_audit_binding_rejected");
    expect(() => verifyRegionalFeasibilityAuditResultsV1([a, a], [assessmentA, assessmentA])).toThrow("regional_feasibility_audit_binding_rejected");
    expect(() => applyRegionalFeasibilityDecisioningV1(aggregates, [a, b] as never)).toThrow("regional_feasibility_audit_results_unverified");
  });

  it("evaluates medication, diagnostic_test, and procedure action kinds deterministically", () => {
    const candidatePackage = buildCandidatePackage([
      readyMedicationCandidate("cand-med", "rxnorm:1"),
      readyCandidateWithAction("cand-test", { kind: "diagnostic_test", test_code: "loinc:1" }),
      readyCandidateWithAction("cand-procedure", { kind: "procedure", procedure_code: "snomed:1" }),
    ]);
    const contextValue = {
      schema_version: "regional_feasibility_context.v1",
      policy_version: "regional_feasibility_policy.v1",
      access_scope: "regional_guideline_proxy",
      site_verification_status: "not_performed",
      objective_site_requirement: "regional_proxy_sufficient",
      assessments: [
        favorableRegionalAssessment("cand-med"),
        favorableRegionalAssessment("cand-procedure"),
        favorableRegionalAssessment("cand-test"),
      ],
    } as const;
    const context = verifyRegionalFeasibilityContextV1(contextValue, candidatePackage);
    const results = evaluateRegionalGuidelineFeasibilityV1({ candidate_package: candidatePackage, context, mode: "audit_only_v1" });
    expect(context.assessments.map((entry) => entry.action_kind)).toEqual(["medication", "procedure", "diagnostic_test"]);
    expect(results.map((result) => [result.candidate_id, result.effect])).toEqual([
      ["cand-med", "allow"],
      ["cand-procedure", "allow"],
      ["cand-test", "allow"],
    ]);
  });
});
