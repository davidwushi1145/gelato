import type { PlannerPolicySummary } from "../types.ts";

export const INTERVENTION_PLANNER_DEFAULT_POLICY_TAGS = [
  "intervention-planner",
  "candidate-only",
  "fixture-backed",
  "evidence-bound",
  "requires-downstream-safety-review",
  "no-final-recommendation",
] as const;

export const NON_RECOMMENDATION_NOTICE = "Reference material only; clinician review and safety review are required before any care decision.";

export const FORBIDDEN_PUBLIC_SURFACE_TERMS = [
  "RecommendationPackage",
  "final_verifier",
  "final verifier",
  "clinical_safety_review",
  "safety self-call",
  "oncoloop_clinical_safety_review",
  "oncoloop_final_verify_recommendation",
  "oncoloop_recommendation_verify",
  "oncoloop_recommendation_package_build",
] as const;

export const FORBIDDEN_REFERENCE_ONLY_LANGUAGE = [
  /\brecommended\b/i,
  /\brecommendation\b/i,
  /建议使用/u,
  /推荐方案/u,
] as const;

export function defaultPlannerPolicySummary(): PlannerPolicySummary {
  return {
    candidate_only: true,
    final_recommendation_package_allowed: false,
    safety_self_call_allowed: false,
    live_knowledge_dependency: false,
    downstream_safety_review_required: true,
  };
}
