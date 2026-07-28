import { sha256DigestCanonicalJsonV1 } from "@gelato/schemas";
import type { ActiveRegionalFeasibilityModeV1 } from "../policy/regional-feasibility-policy.ts";

export const CLINICAL_SAFETY_REVIEW_ID_DOMAIN_V1 = "clinical_safety_review_id.v1" as const;

export interface StableSafetyReviewIdInputV1 {
  readonly source_candidate_package_id: string;
  readonly source_candidate_package_digest: string;
  readonly snapshot_digest: string;
  readonly planner_context_digest: string;
  readonly safety_policy_version: string;
  readonly normalized_rule_set_digest: string;
  readonly normalized_check_inputs_digest: string;
  readonly regional_feasibility?: {
    readonly mode: ActiveRegionalFeasibilityModeV1;
    readonly context_digest: string;
    readonly regional_policy_version: string;
    readonly assessment_digest: string;
  };
}

/**
 * Deterministic, clock-independent safety_review_id (requirement D). Same lineage
 * + same policy + same normalized rule/check inputs → same id → same feedback
 * digest → planner replays the same revision.
 */
export function deriveStableSafetyReviewId(input: StableSafetyReviewIdInputV1): string {
  const digest = sha256DigestCanonicalJsonV1({ domain: CLINICAL_SAFETY_REVIEW_ID_DOMAIN_V1, ...input });
  return `safety_review_v1_${digest.slice("sha256:".length, "sha256:".length + 32)}`;
}
