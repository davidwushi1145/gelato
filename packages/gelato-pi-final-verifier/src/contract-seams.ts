import {
  FINAL_VERIFICATION_REQUIRED_SEAMS_V1,
  FINAL_VERIFIER_STRUCTURED_INDICATION_POLICY_V1,
  actionHasStructuredIndicationV1,
  assertSourceSafetyReviewAttestationV1,
  type CandidatePackageV1,
  type FinalVerifierLineageAttestationV1,
  type FinalVerifierLineageResolutionV1,
  type FinalVerifierLineageResolverV1,
  type FinalVerifierPipelineHandoffV1,
  type FinalVerificationRequiredSeamV1,
  type FinalVerifierVerifyContractV1,
  type SitePolicyAttestationV1,
  type SourceSafetyReviewAttestationResolverV1,
  type SourceSafetyReviewAttestationV1,
} from "@gelato/schemas";

export interface CandidatePackageLineageResolverV1 {
  readonly resolveCandidatePackageLineageV1: (input: {
    readonly candidate_package_ref: string;
    readonly expected_candidate_package_digest: string;
  }) => Promise<{
    readonly package: CandidatePackageV1;
    readonly lineage: {
      readonly candidate_package_id: string;
      readonly candidate_package_digest: string;
      readonly resolver_attestation?: {
        readonly resolved_by: "trusted_host";
        readonly resolver_id: string;
      };
    };
  }> | {
    readonly package: CandidatePackageV1;
    readonly lineage: {
      readonly candidate_package_id: string;
      readonly candidate_package_digest: string;
      readonly resolver_attestation?: {
        readonly resolved_by: "trusted_host";
        readonly resolver_id: string;
      };
    };
  };
}

export type {
  FinalVerifierLineageAttestationV1,
  FinalVerifierLineageResolutionV1,
  FinalVerifierLineageResolverV1,
  FinalVerifierPipelineHandoffV1,
  FinalVerificationRequiredSeamV1,
  FinalVerifierVerifyContractV1,
  SitePolicyAttestationV1,
  SourceSafetyReviewAttestationResolverV1,
  SourceSafetyReviewAttestationV1,
};

export const FINAL_VERIFIER_CONTRACT_FREEZE_GATES = [
  {
    gate_id: "tool-name-convergence.v1",
    contract_surface: "tool registry runtime/canonical names",
    required_distinct_reviewer_roles: 2,
    freezes: ["pi_final_verifier.verify", "pi_final_verifier.build_package", "oncoloop_final_verifier_verify", "oncoloop_final_verifier_build_package"],
  },
  {
    gate_id: "prompt-abstention-policy.v1",
    contract_surface: "final-verifier prompt, abstention, no-safety-pass and display policy",
    required_distinct_reviewer_roles: 2,
    freezes: ["structured indication fail-closed", "refs-only trust", "abstain/block display policy", "bilingual disclaimer obligation"],
  },
] as const;

export type FinalVerifierContractFreezeGateId = typeof FINAL_VERIFIER_CONTRACT_FREEZE_GATES[number]["gate_id"];

export interface FinalVerifierContractReviewRecord {
  readonly gate_id: FinalVerifierContractFreezeGateId;
  readonly reviewer_role: string;
  readonly reviewer_id: string;
  readonly verdict: "approve" | "changes_requested";
  readonly reviewed_at: string;
  readonly artifact_ref: string;
}

export function isFinalVerifierContractGateFrozen(
  gateId: FinalVerifierContractFreezeGateId,
  reviews: readonly FinalVerifierContractReviewRecord[],
): boolean {
  const approvingRoles = new Set(
    reviews
      .filter((review) => review.gate_id === gateId && review.verdict === "approve" && review.reviewer_role.length > 0 && review.reviewer_id.length > 0 && review.artifact_ref.length > 0)
      .map((review) => review.reviewer_role),
  );
  const gate = FINAL_VERIFIER_CONTRACT_FREEZE_GATES.find((candidate) => candidate.gate_id === gateId);
  return Boolean(gate) && approvingRoles.size >= (gate?.required_distinct_reviewer_roles ?? Number.POSITIVE_INFINITY);
}

export const FINAL_VERIFIER_G002_CONTRACT_SEAMS = {
  requiredSeams: FINAL_VERIFICATION_REQUIRED_SEAMS_V1,
  structuredIndicationPolicy: FINAL_VERIFIER_STRUCTURED_INDICATION_POLICY_V1,
  lineageResolverRequired: true,
  hasStructuredIndication: actionHasStructuredIndicationV1,
} as const;

export const FINAL_VERIFIER_LOCAL_PROOF_CHECK_IDS_V1 = [
  "candidate_package_canonical_identity",
  "source_candidate_package_canonical_identity",
  "candidate_revision_immutable_projection",
  "per_candidate_safety_decision_coverage",
  "display_candidate_set_binding",
] as const;

export type FinalVerifierLocalProofCheckIdV1 = typeof FINAL_VERIFIER_LOCAL_PROOF_CHECK_IDS_V1[number];

export interface AtomicSafetyUnlockReadinessInputV1 {
  readonly artifact: { readonly valid: true };
  readonly proof: { readonly valid: true };
  readonly store: { readonly artifact_store_ready: true; readonly package_store_ready: true };
  readonly ref: { readonly valid: true };
  readonly evidence: { readonly valid: true };
  readonly site_policy: { readonly valid: true };
}

export interface AtomicSafetyUnlockReadinessResultV1 {
  readonly ready: true;
}

function exactReadinessRecord(value: unknown, keys: readonly string[], code: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(code);
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== keys.length || keys.some((key) => !Object.hasOwn(record, key)) || Object.keys(record).some((key) => !keys.includes(key))) throw new Error(code);
  return record;
}

export function assertAtomicSafetyUnlockReadyV1(input: unknown): AtomicSafetyUnlockReadinessResultV1 {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("atomic_safety_artifact_invalid");
  const root = input as Record<string, unknown>;
  const rootKeys = ["artifact", "proof", "store", "ref", "evidence", "site_policy"];
  if (Object.keys(root).some((key) => !rootKeys.includes(key))) throw new Error("atomic_safety_artifact_invalid");
  const artifact = exactReadinessRecord(root.artifact, ["valid"], "atomic_safety_artifact_invalid");
  if (artifact.valid !== true) throw new Error("atomic_safety_artifact_invalid");
  const proof = exactReadinessRecord(root.proof, ["valid"], "atomic_safety_proof_invalid");
  if (proof.valid !== true) throw new Error("atomic_safety_proof_invalid");
  const store = exactReadinessRecord(root.store, ["artifact_store_ready", "package_store_ready"], "atomic_safety_store_invalid");
  if (store.artifact_store_ready !== true || store.package_store_ready !== true) throw new Error("atomic_safety_store_invalid");
  const ref = exactReadinessRecord(root.ref, ["valid"], "atomic_safety_ref_invalid");
  if (ref.valid !== true) throw new Error("atomic_safety_ref_invalid");
  const evidence = exactReadinessRecord(root.evidence, ["valid"], "atomic_safety_evidence_invalid");
  if (evidence.valid !== true) throw new Error("atomic_safety_evidence_invalid");
  const sitePolicy = exactReadinessRecord(root.site_policy, ["valid"], "atomic_safety_site_policy_invalid");
  if (sitePolicy.valid !== true) throw new Error("atomic_safety_site_policy_invalid");
  return { ready: true };
}

export const FINAL_VERIFIER_REQUIRED_PROOF_POLICY_V1 = {
  policy_id: "final_verifier_required_proof_uniqueness.v1",
  shared_required_seams: FINAL_VERIFICATION_REQUIRED_SEAMS_V1,
  local_proof_check_ids: FINAL_VERIFIER_LOCAL_PROOF_CHECK_IDS_V1,
  required_final_result_count_per_check_id: 1,
  required_status: "pass",
  duplicate_or_conflict_effect: "fail_closed",
} as const;

export const FINAL_VERIFIER_G003_PIPELINE_SEAMS = {
  safetyReviewAttestationRequired: true,
  safetyReviewAttestationMustBeResolverProven: true,
  feedbackOnlyCannotAllowDisplay: true,
  criticalSafetyBlockPackagePath: "HumanReview",
  criticalSafetyBlockTerminatesBeforeFinalVerifier: false,
  assertSafetyReviewAttestation: assertSourceSafetyReviewAttestationV1,
} as const;

export function assertCriticalSafetyBlockHumanReviewHandoffV1(handoff: FinalVerifierPipelineHandoffV1): FinalVerifierPipelineHandoffV1 {
  if (handoff.critical_safety_block !== true) throw new Error("handoff_is_not_critical_safety_block");
  if (handoff.package_path !== "HumanReview") throw new Error("critical_safety_block_must_target_human_review_package");
  if (handoff.terminate_before_final_verifier !== false) throw new Error("critical_safety_block_must_not_terminate_before_final_verifier");
  if (!handoff.safety_review_ref || !handoff.safety_feedback_ref) throw new Error("critical_safety_block_missing_safety_refs");
  return handoff;
}
