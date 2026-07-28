import { createInterventionPlannerTools } from "../src/tools/intervention-planner-tools.ts";
import { stampCandidatePackageIdentityV1, type CandidatePackageV1, type PlannerRunBindingV1, type SafetyFeedbackV1 } from "@gelato/schemas";

export const TOOL_NAMES = [
  "pi_intervention_planner.build_context",
  "pi_intervention_planner.match_governed_claims",
  "pi_intervention_planner.generate_candidates",
  "pi_intervention_planner.rank_candidates",
  "pi_intervention_planner.revise_from_safety",
] as const;

export function plannerTools() {
  return createInterventionPlannerTools();
}

export function tool(name: string) {
  const found = plannerTools().find((item) => item.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

export const bindingFixture: PlannerRunBindingV1 = {
  run_id: "run-phase0",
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

export const candidatePackageFixture: CandidatePackageV1 = stampCandidatePackageIdentityV1({
  schema_version: "planner_candidate_package.v1",
  planner_context_id: "planner-context-1",
  planner_context_digest: "sha256:5555555555555555555555555555555555555555555555555555555555555555",
  binding: bindingFixture,
  snapshot_digest: bindingFixture.snapshot_digest,
  evidence_bundle_digest: bindingFixture.evidence_bundle_digest,
  objective_id: bindingFixture.objective_id,
  objective_digest: bindingFixture.objective_digest,
  treatment_region: bindingFixture.treatment_region,
  practice_region: bindingFixture.practice_region,
  generated_at: "2026-06-24T00:00:00.000Z",
  revision_number: 0,
  candidates: [
    {
      candidate_id: "cand-ready",
      action: { kind: "medication", medication_code: "rxnorm:example", medication_name: "Example therapy" },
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
    },
    {
      candidate_id: "cand-missing",
      candidate_category: "blocked_by_missing_information",
      rationale: "A prerequisite predicate is missing.",
      planner_confidence: 0.4,
      patient_evidence_refs: [],
      knowledge_supports: [],
      missing_information: ["biomarker_status"],
      safety_questions: [],
      requires_safety_review: false,
    },
  ],
  readiness_buckets: {
    ready_for_safety_review: ["cand-ready"],
    blocked_by_missing_information: ["cand-missing"],
    reference_only: [],
    abstain: [],
  },
  policy_summary: { phase: "phase0" },
});

export const safetyFeedbackFixture: SafetyFeedbackV1 = {
  schema_version: "safety_feedback.v1",
  safety_review_id: "safety-review-1",
  source_candidate_package_id: candidatePackageFixture.candidate_package_id,
  source_candidate_package_digest: candidatePackageFixture.package_digest,
  snapshot_digest: candidatePackageFixture.snapshot_digest,
  planner_context_digest: candidatePackageFixture.planner_context_digest,
  safety_policy_version: "safety_policy.v1",
  decisions: [
    {
      candidate_id: "cand-ready",
      decision: "require_review",
      severity: "medium",
      reason_codes: ["needs_specialist_review"],
      requested_information: ["renal_function"],
    },
  ],
};
