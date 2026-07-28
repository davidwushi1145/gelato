import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import {
  CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES,
  SOURCE_SAFETY_REVIEW_ATTESTATION_SCHEMA_VERSION_V1,
  type FinalVerifierPipelineHandoffV1,
  type ClinicalSafetyReviewRuntimeToolName,
  type SafetyDecisionV1,
  type SafetySeverityV1,
} from "@gelato/schemas";
import type { RegionalFeasibilitySummaryV1 } from "./contracts/safety-review-package.ts";

export const CLINICAL_SAFETY_REVIEW_POLICY_ID = "oncoloop-pi-clinical-safety-review-v1";
export const CLINICAL_SAFETY_REVIEW_PACKAGE_NAME = "@gelato/pi-clinical-safety-review";

/** Public runtime tool name for the single P0 surface (site_check). */
export type ClinicalSafetyReviewToolName = ClinicalSafetyReviewRuntimeToolName;

/** P0 public runtime tools mirror the schemas registry exactly. */
export const PUBLIC_CLINICAL_SAFETY_REVIEW_TOOL_NAMES = CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES;

/** Status enum includes `unavailable` (like evidence/planner); it is never coerced to `passed`. */
export type ClinicalSafetyReviewToolStatus = "passed" | "blocked" | "failed" | "unavailable";

export interface ClinicalSafetyReviewToolDetails {
  status: ClinicalSafetyReviewToolStatus;
  code?: string;
  policyId: typeof CLINICAL_SAFETY_REVIEW_POLICY_ID;
  packageName: typeof CLINICAL_SAFETY_REVIEW_PACKAGE_NAME;
  toolName: string;
  policyTags: string[];
  auditId?: string;
  reason?: string;
  safety_review_id?: string;
  safety_feedback_ref?: string;
  safety_review_ref?: string;
  source_safety_attestation_schema_version?: typeof SOURCE_SAFETY_REVIEW_ATTESTATION_SCHEMA_VERSION_V1;
  final_verifier_handoff?: FinalVerifierPipelineHandoffV1;
  aggregate_decision?: SafetyDecisionV1;
  aggregate_severity?: SafetySeverityV1;
  safety_review_audit_ref?: string;
  regional_feasibility_summary?: RegionalFeasibilitySummaryV1;
}

export interface ClinicalSafetyReviewCompletedToolDetails extends ClinicalSafetyReviewToolDetails {
  status: "passed" | "blocked";
  safety_review_id: string;
  safety_feedback_ref: string;
  safety_review_ref: string;
  source_safety_attestation_schema_version: typeof SOURCE_SAFETY_REVIEW_ATTESTATION_SCHEMA_VERSION_V1;
  final_verifier_handoff: FinalVerifierPipelineHandoffV1;
  aggregate_decision: SafetyDecisionV1;
  aggregate_severity: SafetySeverityV1;
}

export type ClinicalSafetyReviewToolResult = AgentToolResult<ClinicalSafetyReviewToolDetails>;

export function isClinicalSafetyReviewToolName(name: string): boolean {
  return name.startsWith("pi_clinical_safety_review.");
}
