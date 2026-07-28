import {
  computeRegionalFeasibilityAssessmentsDigestV1,
  sha256DigestCanonicalJsonV1,
  type SafetyCandidateDecisionV1,
} from "@gelato/schemas";
import type { ClinicalDecisionProjectionV1 } from "../contracts/safety-review-package.ts";

export const CLINICAL_DECISION_PROJECTION_DIGEST_DOMAIN_V1 = {
  namespace: "oncoloop.regional_feasibility.clinical_decision_projection",
  version: 1,
} as const;

export const APPLIED_FEEDBACK_DECISIONS_DIGEST_DOMAIN_V1 = {
  namespace: "oncoloop.regional_feasibility.applied_feedback_decisions",
  version: 1,
} as const;

export const ABSENT_CONTEXT_DIGEST_DOMAIN_V1 = {
  namespace: "oncoloop.regional_feasibility.context_absent",
  version: 1,
} as const;

export function deriveClinicalDecisionProjectionDigestV1(
  projection: Omit<ClinicalDecisionProjectionV1, "projection_digest">,
): string {
  return sha256DigestCanonicalJsonV1({
    digest_domain: CLINICAL_DECISION_PROJECTION_DIGEST_DOMAIN_V1,
    projection,
  });
}

export function deriveAppliedFeedbackDecisionsDigestV1(
  decisions: readonly SafetyCandidateDecisionV1[],
): string {
  return sha256DigestCanonicalJsonV1({
    digest_domain: APPLIED_FEEDBACK_DECISIONS_DIGEST_DOMAIN_V1,
    decisions,
  });
}

export const ABSENT_CONTEXT_DIGEST = sha256DigestCanonicalJsonV1({
  digest_domain: ABSENT_CONTEXT_DIGEST_DOMAIN_V1,
  context_status: "absent",
});
export const EMPTY_ASSESSMENTS_DIGEST = computeRegionalFeasibilityAssessmentsDigestV1([]);
export const ABSENT_REGIONAL_POLICY_VERSION = "regional_feasibility_policy.absent.v1" as const;
