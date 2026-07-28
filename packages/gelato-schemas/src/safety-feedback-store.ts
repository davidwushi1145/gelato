import type { PlannerRunBindingV1, SafetyFeedbackV1 } from "./planner-contract.ts";

/**
 * Shared trusted safety-feedback store / resolver contract (D1).
 *
 * Promoted out of `@gelato/pi-intervention-planner` so the producer
 * (`pi_clinical_safety_review.site_check`) and the consumer
 * (`pi_intervention_planner.revise_from_safety`) bind to a single
 * source-of-truth interface instead of two structurally-compatible copies
 * that can drift apart.
 *
 * Round-trip:
 *   producer: `put(feedback) -> safety_feedback_ref`
 *   consumer: `resolve({ safety_feedback_ref, binding, source_candidate_package_id })`
 *             -> `SafetyFeedbackV1 | TrustedSafetyFeedbackResolution`
 *
 * The host MUST wire the SAME store instance / ref namespace into both packages.
 */
export interface TrustedSafetyFeedbackResolverArgs {
  safety_feedback_ref: string;
  binding: PlannerRunBindingV1;
  source_candidate_package_id: string;
}

export interface TrustedSafetyFeedbackResolution {
  safety_feedback: SafetyFeedbackV1;
  safety_feedback_digest?: string;
}

export interface TrustedSafetyFeedbackStore {
  put?: (safetyFeedback: SafetyFeedbackV1) => Promise<string> | string;
  resolve?: (
    input: TrustedSafetyFeedbackResolverArgs,
  ) => Promise<SafetyFeedbackV1 | TrustedSafetyFeedbackResolution> | SafetyFeedbackV1 | TrustedSafetyFeedbackResolution;
}
