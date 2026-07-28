import type { PlannerRunBindingV1, PrefixedSha256DigestV1, SafetyFeedbackV1 } from "@gelato/schemas";

/**
 * Store envelope for a planner-facing SafetyFeedbackV1 (plan §3). The digest is
 * computed by `computeSafetyFeedbackDigestV1(feedback)` and lives HERE in the
 * envelope, never inside the feedback DTO itself.
 */
export interface StoredSafetyFeedbackArtifactV1 {
  readonly ref: string;
  readonly digest: PrefixedSha256DigestV1;
  readonly created_at: string;
  readonly binding: PlannerRunBindingV1;
  readonly source_candidate_package_id: string;
  readonly safety_review_id: string;
  readonly feedback: SafetyFeedbackV1;
}
