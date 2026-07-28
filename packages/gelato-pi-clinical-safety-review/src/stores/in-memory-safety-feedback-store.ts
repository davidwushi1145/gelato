import {
  computeSafetyFeedbackDigestV1,
  type SafetyFeedbackV1,
  type TrustedSafetyFeedbackResolution,
  type TrustedSafetyFeedbackResolverArgs,
  type TrustedSafetyFeedbackStore,
} from "@gelato/schemas";

export interface InMemorySafetyFeedbackStore extends TrustedSafetyFeedbackStore {
  put: (feedback: SafetyFeedbackV1) => string;
  resolve: (input: TrustedSafetyFeedbackResolverArgs) => TrustedSafetyFeedbackResolution;
}

/**
 * Reference implementation of the SHARED TrustedSafetyFeedbackStore (requirement
 * E). The SAME instance is handed to site_check (which calls `put`) and to the
 * planner's revise_from_safety (which calls `resolve`). The ref is derived from
 * the feedback digest (`safetyfb_v1_<hex>`) so an identical feedback yields an
 * identical ref. `resolve` fails closed when source_candidate_package_id mismatches.
 */
export function createInMemorySafetyFeedbackStore(): InMemorySafetyFeedbackStore {
  const records = new Map<string, { feedback: SafetyFeedbackV1; digest: string }>();
  return {
    put(feedback: SafetyFeedbackV1): string {
      const digest = computeSafetyFeedbackDigestV1(feedback);
      const ref = `safetyfb_v1_${digest.slice("sha256:".length, "sha256:".length + 32)}`;
      records.set(ref, { feedback, digest });
      return ref;
    },
    resolve({ safety_feedback_ref, source_candidate_package_id, binding }: TrustedSafetyFeedbackResolverArgs): TrustedSafetyFeedbackResolution {
      const record = records.get(safety_feedback_ref);
      if (!record) throw new Error("safety_feedback_ref_unresolved");
      if (record.feedback.source_candidate_package_id !== source_candidate_package_id) throw new Error("safety_feedback_source_candidate_package_id_mismatch");
      // Defense-in-depth binding linkage, symmetric with the audit store's guard and
      // with the not-found / source-mismatch throws above: the shared put(feedback)=>ref
      // signature never persists the call binding, so verify the stored feedback's
      // snapshot_digest against the resolver binding and fail closed (throw) on mismatch.
      if (record.feedback.snapshot_digest !== binding.snapshot_digest) throw new Error("safety_feedback_snapshot_digest_binding_mismatch");
      return { safety_feedback: record.feedback, safety_feedback_digest: record.digest };
    },
  };
}
