import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  REGIONAL_FEASIBILITY_ASSESSMENTS_DIGEST_DOMAIN_V1,
  REGIONAL_FEASIBILITY_ASSESSMENT_DIGEST_DOMAIN_V1,
  SAFETY_CONTEXT_DIGEST_DOMAIN_V1,
  computeRegionalFeasibilityAssessmentDigestV1,
  computeRegionalFeasibilityAssessmentsDigestV1,
  computeSafetyContextDigestV1,
  sha256DigestCanonicalJsonV1,
} from "@gelato/schemas";
import type { ClinicalDecisionProjectionV1 } from "../src/contracts/safety-review-package.ts";
import {
  ABSENT_CONTEXT_DIGEST,
  ABSENT_CONTEXT_DIGEST_DOMAIN_V1,
  ABSENT_REGIONAL_POLICY_VERSION,
  APPLIED_FEEDBACK_DECISIONS_DIGEST_DOMAIN_V1,
  CLINICAL_DECISION_PROJECTION_DIGEST_DOMAIN_V1,
  EMPTY_ASSESSMENTS_DIGEST,
  deriveAppliedFeedbackDecisionsDigestV1,
  deriveClinicalDecisionProjectionDigestV1,
} from "../src/feedback/regional-feasibility-digests.ts";
import { deriveStableSafetyReviewId } from "../src/feedback/safety-review-id.ts";
import { verifySafetyContextArtifactV1 } from "../src/context/safety-context-consumer.ts";
import {
  buildCandidatePackage,
  favorableRegionalAssessment,
  readyMedicationCandidate,
  safetyContextArtifact,
} from "./fixtures.ts";

describe("regional feasibility canonical digests and identity", () => {
  it("DIGEST-001 uses the exact schemas-owned context domain and payload exclusion", () => {
    const candidatePackage = buildCandidatePackage([readyMedicationCandidate("cand-1", "rxnorm:1")]);
    const artifact = safetyContextArtifact(candidatePackage);
    const { context_digest, ...payload } = artifact;
    expect(context_digest).toBe(sha256DigestCanonicalJsonV1({
      digest_domain: SAFETY_CONTEXT_DIGEST_DOMAIN_V1,
      safety_context: payload,
    }));
    expect(computeSafetyContextDigestV1({ ...payload, context_id: "safety-context-2" })).not.toBe(context_digest);
  });

  it("DIGEST-002 uses the exact individual-assessment domain and audit identity", () => {
    const assessment = favorableRegionalAssessment("cand-1");
    expect(computeRegionalFeasibilityAssessmentDigestV1(assessment)).toBe(sha256DigestCanonicalJsonV1({
      digest_domain: REGIONAL_FEASIBILITY_ASSESSMENT_DIGEST_DOMAIN_V1,
      assessment,
    }));
  });

  it("DIGEST-003 uses the exact ordered assessment-set domain including empty", () => {
    const assessment = favorableRegionalAssessment("cand-1");
    expect(computeRegionalFeasibilityAssessmentsDigestV1([assessment])).toBe(sha256DigestCanonicalJsonV1({
      digest_domain: REGIONAL_FEASIBILITY_ASSESSMENTS_DIGEST_DOMAIN_V1,
      assessments: [assessment],
    }));
    expect(EMPTY_ASSESSMENTS_DIGEST).toBe(computeRegionalFeasibilityAssessmentsDigestV1([]));
  });

  it("DIGEST-004 uses the exact target-owned projection domain and excludes only its digest", () => {
    const projection: Omit<ClinicalDecisionProjectionV1, "projection_digest"> = {
      schema_version: "clinical_decision_projection.v1",
      candidate_ids: ["cand-1"],
      findings: [{
        check_id: "clinical:1",
        check_type: "drug_interaction",
        candidate_id: "cand-1",
        decision: "warn",
        severity: "medium",
        reason_codes: ["clinical_warn"],
        added_safety_questions: ["question"],
        requested_information: ["information"],
      }],
      decisions: [{
        candidate_id: "cand-1",
        decision: "warn",
        severity: "medium",
        reason_codes: ["clinical_warn"],
        added_safety_questions: ["question"],
      }],
    };
    const digest = deriveClinicalDecisionProjectionDigestV1(projection);
    expect(digest).toBe(sha256DigestCanonicalJsonV1({
      digest_domain: CLINICAL_DECISION_PROJECTION_DIGEST_DOMAIN_V1,
      projection,
    }));
    expect(deriveClinicalDecisionProjectionDigestV1({ ...projection, candidate_ids: ["cand-2", "cand-1"] })).not.toBe(digest);
    expect(deriveClinicalDecisionProjectionDigestV1({ ...projection, findings: [{ ...projection.findings[0], added_safety_questions: ["changed"] }] })).not.toBe(digest);
    expect(deriveClinicalDecisionProjectionDigestV1({ ...projection, decisions: [{ ...projection.decisions[0], decision: "require_review" }] })).not.toBe(digest);
  });

  it("DIGEST-005 consumer and schemas owner compute byte-identical normal digests", () => {
    const candidatePackage = buildCandidatePackage([readyMedicationCandidate("cand-1", "rxnorm:1")]);
    const artifact = safetyContextArtifact(candidatePackage);
    const verified = verifySafetyContextArtifactV1({ artifact, candidate_package: candidatePackage, trusted_now: "2026-06-26T00:00:00.000Z" });
    expect(verified.context_digest).toBe(artifact.context_digest);
    expect(verified.regional_feasibility?.assessments[0].assessment_digest)
      .toBe(computeRegionalFeasibilityAssessmentDigestV1(artifact.regional_feasibility!.assessments[0]));
    expect(verified.assessment_digest).toBe(computeRegionalFeasibilityAssessmentsDigestV1(artifact.regional_feasibility!.assessments));
  });

  it("DIGEST-006 separates absent, assessment, set, projection, and applied domains", () => {
    const assessment = favorableRegionalAssessment("cand-1");
    const decisions = [{ candidate_id: "cand-1", decision: "allow", severity: "low", reason_codes: ["same"] }] as const;
    const projection = {
      schema_version: "clinical_decision_projection.v1" as const,
      candidate_ids: ["cand-1"],
      findings: [],
      decisions,
    };
    const values = new Set([
      ABSENT_CONTEXT_DIGEST,
      computeRegionalFeasibilityAssessmentDigestV1(assessment),
      computeRegionalFeasibilityAssessmentsDigestV1([assessment]),
      deriveClinicalDecisionProjectionDigestV1(projection),
      deriveAppliedFeedbackDecisionsDigestV1(decisions),
    ]);
    expect(values.size).toBe(5);
    expect(deriveAppliedFeedbackDecisionsDigestV1(decisions)).toBe(sha256DigestCanonicalJsonV1({
      digest_domain: APPLIED_FEEDBACK_DECISIONS_DIGEST_DOMAIN_V1,
      decisions,
    }));
  });

  it("ID-001..007 keeps legacy identity unchanged and binds every non-disabled component", () => {
    const base = {
      source_candidate_package_id: "package-1",
      source_candidate_package_digest: `sha256:${"1".repeat(64)}`,
      snapshot_digest: `sha256:${"2".repeat(64)}`,
      planner_context_digest: `sha256:${"3".repeat(64)}`,
      safety_policy_version: "safety_policy.v1",
      normalized_rule_set_digest: `sha256:${"4".repeat(64)}`,
      normalized_check_inputs_digest: `sha256:${"5".repeat(64)}`,
    } as const;
    const legacy = deriveStableSafetyReviewId(base);
    expect(deriveStableSafetyReviewId({ ...base })).toBe(legacy);
    const regional = {
      mode: "audit_only_v1" as const,
      context_digest: ABSENT_CONTEXT_DIGEST,
      regional_policy_version: ABSENT_REGIONAL_POLICY_VERSION,
      assessment_digest: EMPTY_ASSESSMENTS_DIGEST,
    };
    const withRegional = deriveStableSafetyReviewId({ ...base, regional_feasibility: regional });
    expect(withRegional).not.toBe(legacy);
    expect(deriveStableSafetyReviewId({ ...base, regional_feasibility: regional })).toBe(withRegional);
    expect(deriveStableSafetyReviewId({ ...base, regional_feasibility: { ...regional, mode: "decisioning_v1" } })).not.toBe(withRegional);
    expect(deriveStableSafetyReviewId({ ...base, regional_feasibility: { ...regional, context_digest: `sha256:${"a".repeat(64)}` } })).not.toBe(withRegional);
    expect(deriveStableSafetyReviewId({ ...base, regional_feasibility: { ...regional, regional_policy_version: "regional_feasibility_policy.v1" } })).not.toBe(withRegional);
    expect(deriveStableSafetyReviewId({ ...base, regional_feasibility: { ...regional, assessment_digest: `sha256:${"b".repeat(64)}` } })).not.toBe(withRegional);
  });

  it("ID-008 pins the formal absent constants and exact payload", () => {
    expect(ABSENT_CONTEXT_DIGEST).toBe(sha256DigestCanonicalJsonV1({
      digest_domain: ABSENT_CONTEXT_DIGEST_DOMAIN_V1,
      context_status: "absent",
    }));
    expect(ABSENT_CONTEXT_DIGEST_DOMAIN_V1).toEqual({ namespace: "oncoloop.regional_feasibility.context_absent", version: 1 });
    expect(ABSENT_REGIONAL_POLICY_VERSION).toBe("regional_feasibility_policy.absent.v1");
  });

  it("keeps target-owned projection helpers out of schemas", () => {
    const schemasSource = fs.readFileSync("packages/gelato-schemas/src/index.ts", "utf8")
      + fs.readdirSync("packages/gelato-schemas/src").map((file) => fs.readFileSync(`packages/gelato-schemas/src/${file}`, "utf8")).join("\n");
    expect(schemasSource).not.toMatch(/from\s+["']@oncoloop\/pi-clinical-safety-review/);
    expect(schemasSource).not.toContain("CLINICAL_DECISION_PROJECTION_DIGEST_DOMAIN_V1");
  });
});
