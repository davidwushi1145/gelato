import { describe, expect, it } from "vitest";
import type { SafetySeverityV1 } from "@gelato/schemas";
import { aggregateCandidateDecision, aggregateReviewDecision, maxSeverity, type CandidateAggregateV1 } from "../src/policy/decision-lattice.ts";
import type { SafetyCheckFindingV1, SafetyCheckTypeV1 } from "../src/contracts/safety-check-result.ts";

function finding(decision: SafetyCheckFindingV1["decision"], severity: SafetySeverityV1, extra: Partial<SafetyCheckFindingV1> = {}): SafetyCheckFindingV1 {
  return {
    check_id: "c",
    check_type: "drug_allergy" as SafetyCheckTypeV1,
    candidate_id: "x",
    decision,
    severity,
    reason_codes: ["reason"],
    reasons: [],
    ...extra,
  };
}

function candidateAggregate(decision: CandidateAggregateV1["decision"], severity: SafetySeverityV1): CandidateAggregateV1 {
  return aggregateCandidateDecision("x", decision === "allow" ? [] : [finding(decision, severity)]);
}

describe("decision lattice (F)", () => {
  it("max severity orders low < medium < high < critical", () => {
    expect(maxSeverity("low", "critical")).toBe("critical");
    expect(maxSeverity("high", "medium")).toBe("high");
    expect(maxSeverity("low", "low")).toBe("low");
  });

  describe("per-candidate aggregation", () => {
    it("no findings → allow / low with a no_safety_findings reason code", () => {
      const result = aggregateCandidateDecision("x", []);
      expect(result.decision).toBe("allow");
      expect(result.severity).toBe("low");
      expect(result.dto.reason_codes).toEqual(["no_safety_findings"]);
    });

    it("a critical block dominates a concurrent warn", () => {
      const result = aggregateCandidateDecision("x", [finding("warn", "medium"), finding("block", "critical")]);
      expect(result.decision).toBe("block");
      expect(result.severity).toBe("critical");
    });

    it("require_review dominates warn", () => {
      const result = aggregateCandidateDecision("x", [finding("warn", "low"), finding("require_review", "medium")]);
      expect(result.decision).toBe("require_review");
      expect(result.severity).toBe("medium");
    });

    it("warn when only warnings exist", () => {
      const result = aggregateCandidateDecision("x", [finding("warn", "medium")]);
      expect(result.decision).toBe("warn");
      expect(result.severity).toBe("medium");
    });
  });

  describe("review-level aggregation", () => {
    it("no actionable candidate → abstain", () => {
      expect(aggregateReviewDecision([])).toEqual({ decision: "abstain", severity: "low", terminate: false });
    });

    it("critical block → block + terminate", () => {
      const review = aggregateReviewDecision([candidateAggregate("allow", "low"), candidateAggregate("block", "critical")]);
      expect(review.decision).toBe("block");
      expect(review.severity).toBe("critical");
      expect(review.terminate).toBe(true);
    });

    it("non-critical block → block without terminate", () => {
      const review = aggregateReviewDecision([candidateAggregate("block", "high"), candidateAggregate("warn", "medium")]);
      expect(review.decision).toBe("block");
      expect(review.terminate).toBe(false);
    });

    it("any require_review (no block) → require_review", () => {
      const review = aggregateReviewDecision([candidateAggregate("warn", "low"), candidateAggregate("require_review", "medium")]);
      expect(review.decision).toBe("require_review");
      expect(review.terminate).toBe(false);
    });

    it("any warn (no block/require_review) → warn", () => {
      const review = aggregateReviewDecision([candidateAggregate("allow", "low"), candidateAggregate("warn", "medium")]);
      expect(review.decision).toBe("warn");
    });

    it("all allow → allow", () => {
      const review = aggregateReviewDecision([candidateAggregate("allow", "low"), candidateAggregate("allow", "low")]);
      expect(review.decision).toBe("allow");
      expect(review.terminate).toBe(false);
    });
  });
});
