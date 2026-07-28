import {
  canonicalizeRegionalFeasibilityContextV1,
  computeSafetyContextDigestV1,
  stampCandidatePackageIdentityV1,
  type CandidatePackageV1,
  type InterventionActionV1,
  type PlannerCandidateV1,
  type PlannerRunBindingV1,
  type RegionalFeasibilityAssessmentV1,
  type SafetyContextArtifactV1,
} from "@gelato/schemas";
import { createClinicalSafetyReviewTools, type ClinicalSafetyReviewToolOptions } from "../src/tools/clinical-safety-review-tools.ts";
import { createInMemorySafetyFeedbackStore, type InMemorySafetyFeedbackStore } from "../src/stores/in-memory-safety-feedback-store.ts";
import { createInMemorySafetyReviewStore, type InMemorySafetyReviewStore } from "../src/stores/in-memory-safety-review-store.ts";

export const CONTRA_MEDICATION_CODE = "rxnorm:contra-drug";
export const SAFE_MEDICATION_CODE = "rxnorm:safe-drug";

export const bindingFixture: PlannerRunBindingV1 = {
  run_id: "run-safety-0",
  case_id: "case-1",
  patient_id: "patient-1",
  snapshot_id: "snapshot-1",
  snapshot_digest: "sha256:1111111111111111111111111111111111111111111111111111111111111111",
  evidence_bundle_id: "evidence_bundle_v1_22222222222222222222222222222222",
  evidence_bundle_digest: "sha256:2222222222222222222222222222222222222222222222222222222222222222",
  objective_id: "objective-1",
  objective_type: "systemic_therapy",
  objective_digest: "sha256:3333333333333333333333333333333333333333333333333333333333333333",
  treatment_region: "US",
  practice_region: "US",
  patient_state_schema_version: "patient_state.v1",
  evidence_policy_version: "evidence_policy.v1",
};

export function readyMedicationCandidate(candidateId: string, medicationCode: string): PlannerCandidateV1 {
  return {
    candidate_id: candidateId,
    action: { kind: "medication", medication_code: medicationCode, medication_name: medicationCode },
    candidate_category: "ready_for_safety_review",
    rationale: "Structured governed claim and patient evidence are present.",
    planner_confidence: 0.7,
    patient_evidence_refs: ["patient-evidence:1"],
    knowledge_supports: [
      {
        evidence_ref: "knowledge:1",
        source_type: "guideline",
        trust_tier: "governed",
        upstream_evidence_role: "can_drive_recommendation",
        planner_claim_role: "candidate_support",
        region: "US",
        canonical_citation: "Example governed source v1",
      },
    ],
    missing_information: [],
    safety_questions: ["Review contraindications."],
    requires_safety_review: true,
  };
}

/** A ready_for_safety_review candidate carrying an arbitrary (test/procedure) action. */
export function readyCandidateWithAction(candidateId: string, action: InterventionActionV1): PlannerCandidateV1 {
  return { ...readyMedicationCandidate(candidateId, "rxnorm:placeholder"), action };
}

export function buildCandidatePackage(candidates: PlannerCandidateV1[], binding: PlannerRunBindingV1 = bindingFixture): CandidatePackageV1 {
  const readiness_buckets = {
    ready_for_safety_review: candidates.filter((candidate) => candidate.candidate_category === "ready_for_safety_review").map((candidate) => candidate.candidate_id),
    blocked_by_missing_information: candidates.filter((candidate) => candidate.candidate_category === "blocked_by_missing_information").map((candidate) => candidate.candidate_id),
    reference_only: candidates.filter((candidate) => candidate.candidate_category === "reference_only").map((candidate) => candidate.candidate_id),
    abstain: candidates.filter((candidate) => candidate.candidate_category === "abstain").map((candidate) => candidate.candidate_id),
  };
  return stampCandidatePackageIdentityV1({
    schema_version: "planner_candidate_package.v1",
    planner_context_id: "planner-context-1",
    planner_context_digest: "sha256:5555555555555555555555555555555555555555555555555555555555555555",
    binding,
    snapshot_digest: binding.snapshot_digest,
    evidence_bundle_digest: binding.evidence_bundle_digest,
    objective_id: binding.objective_id,
    objective_digest: binding.objective_digest,
    treatment_region: binding.treatment_region,
    practice_region: binding.practice_region,
    generated_at: "2026-06-24T00:00:00.000Z",
    revision_number: 0,
    candidates,
    readiness_buckets,
    policy_summary: { phase: "phase0" },
  });
}

/** Package with one contraindicated (allergy) candidate and one safe candidate. */
export function contraindicatedPackage(): CandidatePackageV1 {
  return buildCandidatePackage([
    readyMedicationCandidate("cand-contra", CONTRA_MEDICATION_CODE),
    readyMedicationCandidate("cand-safe", SAFE_MEDICATION_CODE),
  ]);
}

/** Locked-snapshot stub with a recorded allergy to the contraindicated medication. */
export function snapshotWithAllergy(binding: PlannerRunBindingV1 = bindingFixture, allergyCode: string = CONTRA_MEDICATION_CODE): Record<string, unknown> {
  return {
    ...emptySnapshot(binding),
    allergies: [{ substance_code: allergyCode }],
  };
}

/** Empty (no allergy/interaction/dose/biomarker findings) locked-snapshot stub. */
export function emptySnapshot(binding: PlannerRunBindingV1 = bindingFixture): Record<string, unknown> {
  return {
    locked: true,
    patient_id: binding.patient_id,
    snapshot_id: binding.snapshot_id,
    snapshot_digest: binding.snapshot_digest,
    state_version: "state-version-1",
    validation_id: "validation-1",
    allergies: [],
    active_medications: [],
    biomarkers: [],
    planned_doses: [],
  };
}

export const SITE_CHECK_CLOCK = () => "2026-06-26T00:00:00.000Z";

export function favorableRegionalAssessment(
  candidateId: string,
  overrides: Partial<RegionalFeasibilityAssessmentV1> = {},
): RegionalFeasibilityAssessmentV1 {
  return {
    candidate_id: candidateId,
    evaluation_status: "evaluated",
    guideline_applicability: "applicable",
    regional_feasibility: "favorable",
    evidence_conflict_status: "none",
    feasibility_requirement: "regional_proxy_sufficient",
    claim_ids: [`claim:${candidateId}`],
    evidence_refs: [`evidence:${candidateId}`],
    resource_constraints: [],
    ...overrides,
  };
}

export function safetyContextArtifact(
  candidatePackage: CandidatePackageV1,
  assessments: readonly RegionalFeasibilityAssessmentV1[] = candidatePackage.candidates
    .filter((candidate) => candidate.candidate_category === "ready_for_safety_review" && candidate.action !== undefined)
    .map((candidate) => favorableRegionalAssessment(candidate.candidate_id)),
  overrides: Partial<Omit<SafetyContextArtifactV1, "context_digest">> = {},
): SafetyContextArtifactV1 {
  const regional = canonicalizeRegionalFeasibilityContextV1({
    schema_version: "regional_feasibility_context.v1",
    policy_version: "regional_feasibility_policy.v1",
    access_scope: "regional_guideline_proxy",
    site_verification_status: "not_performed",
    objective_site_requirement: "regional_proxy_sufficient",
    assessments,
  });
  const payload: Omit<SafetyContextArtifactV1, "context_digest"> = {
    schema_version: "safety_context.v1",
    context_id: "safety-context-1",
    binding: {
      source_candidate_package_id: candidatePackage.candidate_package_id,
      source_candidate_package_digest: candidatePackage.package_digest,
      snapshot_digest: candidatePackage.binding.snapshot_digest,
      evidence_bundle_digest: candidatePackage.binding.evidence_bundle_digest,
      planner_context_digest: candidatePackage.planner_context_digest,
      objective_digest: candidatePackage.binding.objective_digest,
      treatment_region: candidatePackage.binding.treatment_region,
      practice_region: candidatePackage.binding.practice_region,
    },
    regional_feasibility: regional,
    as_of: "2026-06-25T00:00:00.000Z",
    expires_at: "2026-06-27T00:00:00.000Z",
    ...overrides,
  };
  return { ...payload, context_digest: computeSafetyContextDigestV1(payload) };
}

export function defaultSiteCheckArgs(binding: PlannerRunBindingV1 = bindingFixture): Record<string, unknown> {
  return {
    binding,
    candidate_package_ref: "candidate-package-ref-1",
    locked_snapshot_ref: "locked-snapshot-ref-1",
    evidence_bundle_ref: "evidence-bundle-ref-1",
  };
}

/** Wire a site_check tool against fixed resolvers + fresh canonical persistence stores. */
export function siteCheckHarness(
  candidatePackage: CandidatePackageV1,
  snapshot: unknown,
  overrides: Partial<ClinicalSafetyReviewToolOptions> = {},
): {
  siteCheck: ReturnType<typeof createClinicalSafetyReviewTools>[number];
  feedbackStore: InMemorySafetyFeedbackStore;
  reviewStore: InMemorySafetyReviewStore;
} {
  const feedbackStore = createInMemorySafetyFeedbackStore();
  const reviewStore = createInMemorySafetyReviewStore();
  const [siteCheck] = createClinicalSafetyReviewTools({
    trustedRuntimeClock: SITE_CHECK_CLOCK,
    trustedCandidatePackageResolver: () => candidatePackage,
    trustedSafetyReviewInputResolver: () => ({ locked_snapshot: snapshot }),
    trustedSafetyFeedbackStore: feedbackStore,
    trustedSafetyReviewStore: reviewStore,
    ...overrides,
  });
  return { siteCheck, feedbackStore, reviewStore };
}
