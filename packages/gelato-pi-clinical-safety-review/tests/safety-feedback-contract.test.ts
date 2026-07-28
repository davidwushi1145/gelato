import { describe, expect, it } from "vitest";
import { computeSafetyFeedbackDigestV1, validateSafetyFeedbackV1, type SafetyCandidateDecisionV1 } from "@gelato/schemas";
import { buildSafetyFeedback } from "../src/feedback/build-safety-feedback.ts";
import { aggregateCandidateDecision } from "../src/policy/decision-lattice.ts";
import { contraindicatedPackage } from "./fixtures.ts";

const EXPECTED_FEEDBACK_KEYS = [
  "schema_version",
  "safety_review_id",
  "source_candidate_package_id",
  "source_candidate_package_digest",
  "snapshot_digest",
  "planner_context_digest",
  "safety_policy_version",
  "decisions",
].sort();

const ALLOWED_DECISION_KEYS = ["candidate_id", "decision", "severity", "reason_codes", "added_safety_questions", "requested_information"];

describe("safety feedback contract (A)", () => {
  const pkg = contraindicatedPackage();
  const decisions: SafetyCandidateDecisionV1[] = [
    { candidate_id: "cand-safe", decision: "allow", severity: "low", reason_codes: ["no_safety_findings"] },
    { candidate_id: "cand-contra", decision: "block", severity: "critical", reason_codes: ["drug_allergy_contraindication"] },
  ];
  const feedback = buildSafetyFeedback({ candidatePackage: pkg, safetyReviewId: "safety_review_v1_test", safetyPolicyVersion: "safety_policy.v1", decisions });

  it("produces feedback that passes validateSafetyFeedbackV1", () => {
    expect(validateSafetyFeedbackV1(feedback).ok).toBe(true);
  });

  it("uses exactly the imported SafetyFeedbackV1 key set and reads lineage from the package", () => {
    expect(Object.keys(feedback).sort()).toEqual(EXPECTED_FEEDBACK_KEYS);
    expect(feedback.source_candidate_package_id).toBe(pkg.candidate_package_id);
    expect(feedback.source_candidate_package_digest).toBe(pkg.package_digest);
    expect(feedback.snapshot_digest).toBe(pkg.snapshot_digest);
    expect(feedback.planner_context_digest).toBe(pkg.planner_context_digest);
  });

  it("never includes forbidden top-level keys", () => {
    for (const forbidden of ["safety_feedback_id", "safety_feedback_digest", "created_at", "suggested_revision", "revision_policy_version", "action", "action_payload"]) {
      expect(forbidden in feedback).toBe(false);
    }
  });

  it("never includes forbidden or unknown decision keys", () => {
    for (const decision of feedback.decisions) {
      for (const forbidden of ["suggested_revision", "action", "action_payload"]) expect(forbidden in decision).toBe(false);
      for (const key of Object.keys(decision)) expect(ALLOWED_DECISION_KEYS).toContain(key);
    }
  });

  it("computes a stable digest that is not embedded in the DTO", () => {
    expect(computeSafetyFeedbackDigestV1(feedback)).toBe(computeSafetyFeedbackDigestV1(feedback));
    expect("safety_feedback_digest" in feedback).toBe(false);
  });

  it("omits empty optional decision arrays (R6) instead of emitting []", () => {
    const allow = aggregateCandidateDecision("cand-safe", []);
    expect(allow.dto.decision).toBe("allow");
    expect("added_safety_questions" in allow.dto).toBe(false);
    expect("requested_information" in allow.dto).toBe(false);

    const warn = aggregateCandidateDecision("cand-x", [
      { check_id: "c", check_type: "drug_interaction", candidate_id: "cand-x", decision: "warn", severity: "medium", reason_codes: ["drug_interaction_monitor"], reasons: [], added_safety_questions: ["Confirm monitoring."] },
    ]);
    expect(warn.dto.added_safety_questions).toEqual(["Confirm monitoring."]);
    expect("requested_information" in warn.dto).toBe(false);

    const review = aggregateCandidateDecision("cand-y", [
      { check_id: "c", check_type: "biomarker_prerequisite", candidate_id: "cand-y", decision: "require_review", severity: "medium", reason_codes: ["biomarker_prerequisite_unmet:x"], reasons: [], requested_information: ["x"], added_safety_questions: ["Confirm x."] },
    ]);
    expect(review.dto.requested_information).toEqual(["x"]);
    expect(review.dto.added_safety_questions).toEqual(["Confirm x."]);
  });

  it("LOCK-005 pins exact allow/warn/review/block DTO keys and omission behavior", () => {
    const allow = aggregateCandidateDecision("cand-allow", []).dto;
    const warn = aggregateCandidateDecision("cand-warn", [{
      check_id: "warn-check",
      check_type: "drug_interaction",
      candidate_id: "cand-warn",
      decision: "warn",
      severity: "medium",
      reason_codes: ["warn-reason"],
      reasons: [],
      added_safety_questions: ["warn-question"],
    }]).dto;
    const review = aggregateCandidateDecision("cand-review", [{
      check_id: "review-check",
      check_type: "biomarker_prerequisite",
      candidate_id: "cand-review",
      decision: "require_review",
      severity: "high",
      reason_codes: ["review-reason"],
      reasons: [],
      added_safety_questions: ["review-question"],
      requested_information: ["review-information"],
    }]).dto;
    const block = aggregateCandidateDecision("cand-block", [{
      check_id: "block-check",
      check_type: "drug_allergy",
      candidate_id: "cand-block",
      decision: "block",
      severity: "critical",
      reason_codes: ["block-reason"],
      reasons: [],
    }]).dto;

    expect(allow).toEqual({ candidate_id: "cand-allow", decision: "allow", severity: "low", reason_codes: ["no_safety_findings"] });
    expect(warn).toEqual({ candidate_id: "cand-warn", decision: "warn", severity: "medium", reason_codes: ["warn-reason"], added_safety_questions: ["warn-question"] });
    expect(review).toEqual({ candidate_id: "cand-review", decision: "require_review", severity: "high", reason_codes: ["review-reason"], added_safety_questions: ["review-question"], requested_information: ["review-information"] });
    expect(block).toEqual({ candidate_id: "cand-block", decision: "block", severity: "critical", reason_codes: ["block-reason"] });
    expect(Object.keys(allow)).toEqual(["candidate_id", "decision", "severity", "reason_codes"]);
    expect(Object.keys(warn)).toEqual(["candidate_id", "decision", "severity", "reason_codes", "added_safety_questions"]);
    expect(Object.keys(review)).toEqual(["candidate_id", "decision", "severity", "reason_codes", "added_safety_questions", "requested_information"]);
    expect(Object.keys(block)).toEqual(["candidate_id", "decision", "severity", "reason_codes"]);
  });
});
