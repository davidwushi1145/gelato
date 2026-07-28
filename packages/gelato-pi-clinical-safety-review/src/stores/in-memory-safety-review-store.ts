import {
  assertSourceSafetyReviewAttestationV1,
  aggregateSafetyFeedbackDecisionsV1,
  canonicalizeJsonV1,
  sha256DigestCanonicalJsonV1,
  type CandidatePackageV1,
  type PlannerRunBindingV1,
  type SourceSafetyReviewAttestationV1,
} from "@gelato/schemas";
import { canonicalizeSafetyReviewReplayV1, CLINICAL_SAFETY_REVIEW_PACKAGE_SCHEMA_VERSION_V1, deriveCanonicalSafetyReviewRefV1, type SafetyReviewPackageV1 } from "../contracts/safety-review-package.ts";
import { assertRegionalFeasibilityAuditV1 } from "../contracts/regional-feasibility-audit.ts";

/** Trusted package + source-attestation store used by downstream final-verifier lineage resolution. */
export interface TrustedSafetyReviewCandidateBindingV1 {
  readonly candidate_package_ref: string;
  readonly candidate_package: CandidatePackageV1;
}

export interface TrustedSafetyReviewStore {
  put: (artifact: SafetyReviewPackageV1, trustedCandidateBinding?: TrustedSafetyReviewCandidateBindingV1) => Promise<string> | string;
  resolve: (input: { safety_review_ref: string; binding: PlannerRunBindingV1 }) => Promise<SafetyReviewPackageV1 | undefined> | SafetyReviewPackageV1 | undefined;
  resolveSourceSafetyReviewAttestationV1: (input: {
    safety_review_ref: string;
    safety_feedback_ref: string;
    binding: PlannerRunBindingV1;
  }) => Promise<SourceSafetyReviewAttestationV1> | SourceSafetyReviewAttestationV1;
}

export interface InMemorySafetyReviewStore extends TrustedSafetyReviewStore {
  put: (artifact: SafetyReviewPackageV1, trustedCandidateBinding?: TrustedSafetyReviewCandidateBindingV1) => string;
  resolve: (input: { safety_review_ref: string; binding: PlannerRunBindingV1 }) => SafetyReviewPackageV1 | undefined;
  resolveSourceSafetyReviewAttestationV1: (input: {
    safety_review_ref: string;
    safety_feedback_ref: string;
    binding: PlannerRunBindingV1;
  }) => SourceSafetyReviewAttestationV1;
}

function assertCanonicalPackage(artifact: SafetyReviewPackageV1, trustedCandidateBinding?: TrustedSafetyReviewCandidateBindingV1): void {
  if (artifact.schema_version !== CLINICAL_SAFETY_REVIEW_PACKAGE_SCHEMA_VERSION_V1) throw new Error("safety_review_package_schema_version_mismatch");
  assertRegionalFeasibilityAuditV1(artifact, trustedCandidateBinding?.candidate_package);
  if (artifact.regional_feasibility_audit !== undefined
    && artifact.source_candidate_package_ref !== trustedCandidateBinding?.candidate_package_ref) {
    throw new Error("safety_review_candidate_package_ref_mismatch");
  }
  const expectedRef = deriveCanonicalSafetyReviewRefV1(artifact);
  const aggregate = aggregateSafetyFeedbackDecisionsV1(artifact.planner_feedback.decisions);
  if (artifact.aggregate_decision !== aggregate.decision) throw new Error("safety_review_aggregate_decision_mismatch");
  if (artifact.aggregate_severity !== aggregate.severity) throw new Error("safety_review_aggregate_severity_mismatch");
  const attestation = assertSourceSafetyReviewAttestationV1({
    attestation: artifact.source_safety_attestation,
    binding_digest: sha256DigestCanonicalJsonV1(artifact.binding),
    safety_review_ref: expectedRef,
    safety_review_id: artifact.safety_review_id,
    safety_feedback_ref: artifact.source_safety_attestation.safety_feedback_ref,
    source_candidate_package_id: artifact.source_candidate_package_id,
    source_candidate_package_digest: artifact.source_candidate_package_digest,
    snapshot_digest: artifact.snapshot_digest,
    evidence_bundle_digest: artifact.evidence_bundle_digest,
    safety_policy_version: artifact.safety_policy_version,
    aggregate_decision: aggregate.decision,
    aggregate_severity: aggregate.severity,
  });
  if (attestation.review_completed_at !== artifact.generated_at) throw new Error("safety_review_completion_time_mismatch");
  if (artifact.planner_feedback.safety_review_id !== artifact.safety_review_id) throw new Error("safety_review_feedback_review_id_mismatch");
  if (artifact.planner_feedback.source_candidate_package_id !== artifact.source_candidate_package_id) throw new Error("safety_review_feedback_source_candidate_package_id_mismatch");
  if (artifact.planner_feedback.source_candidate_package_digest !== artifact.source_candidate_package_digest) throw new Error("safety_review_feedback_source_candidate_package_digest_mismatch");
  if (artifact.planner_feedback.snapshot_digest !== artifact.snapshot_digest) throw new Error("safety_review_feedback_snapshot_digest_mismatch");
  if (artifact.planner_feedback.safety_policy_version !== artifact.safety_policy_version) throw new Error("safety_review_feedback_policy_version_mismatch");
}

export function createInMemorySafetyReviewStore(): InMemorySafetyReviewStore {
  const records = new Map<string, { artifact: SafetyReviewPackageV1; trustedCandidateBinding?: TrustedSafetyReviewCandidateBindingV1 }>();
  const resolveRecord = ({ safety_review_ref, binding }: { safety_review_ref: string; binding: PlannerRunBindingV1 }): SafetyReviewPackageV1 | undefined => {
    const stored = records.get(safety_review_ref);
    if (!stored) return undefined;
    const { artifact: record, trustedCandidateBinding } = stored;
    // Fail closed on binding mismatch (L3), symmetric with the feedback store.
    if (canonicalizeJsonV1(record.binding) !== canonicalizeJsonV1(binding)) return undefined;
    assertCanonicalPackage(record, trustedCandidateBinding);
    return structuredClone(record);
  };
  return {
    put(artifact: SafetyReviewPackageV1, trustedCandidateBinding?: TrustedSafetyReviewCandidateBindingV1): string {
      assertCanonicalPackage(artifact, trustedCandidateBinding);
      const ref = deriveCanonicalSafetyReviewRefV1(artifact);
      const existing = records.get(ref);
      if (existing) {
        assertCanonicalPackage(existing.artifact, existing.trustedCandidateBinding);
        const sameCandidateBinding = existing.trustedCandidateBinding === undefined && trustedCandidateBinding === undefined
          || existing.trustedCandidateBinding !== undefined && trustedCandidateBinding !== undefined
            && canonicalizeJsonV1(existing.trustedCandidateBinding) === canonicalizeJsonV1(trustedCandidateBinding);
        if (canonicalizeSafetyReviewReplayV1(existing.artifact) !== canonicalizeSafetyReviewReplayV1(artifact)
          || !sameCandidateBinding) {
          throw new Error("safety_review_ref_collision");
        }
        return ref;
      }
      records.set(ref, {
        artifact: structuredClone(artifact),
        ...(trustedCandidateBinding === undefined ? {} : { trustedCandidateBinding: structuredClone(trustedCandidateBinding) }),
      });
      return ref;
    },
    resolve: resolveRecord,
    resolveSourceSafetyReviewAttestationV1({ safety_review_ref, safety_feedback_ref, binding }): SourceSafetyReviewAttestationV1 {
      const record = resolveRecord({ safety_review_ref, binding });
      if (!record) throw new Error("safety_review_ref_unresolved");
      if (record.source_safety_attestation.safety_feedback_ref !== safety_feedback_ref) throw new Error("safety_review_feedback_ref_mismatch");
      return record.source_safety_attestation;
    },
  };
}
