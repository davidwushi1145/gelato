import {
  canonicalizeJsonV1,
  computeRegionalFeasibilityAssessmentsDigestV1,
  validateCandidatePackageCanonicalIdentityV1,
  validateCanonicalSafetyContextArtifactV1,
  validateSafetyFeedbackV1,
  type CandidatePackageV1,
  type RegionalFeasibilityAssessmentV1,
} from "@gelato/schemas";
import {
  ABSENT_CONTEXT_DIGEST,
  ABSENT_REGIONAL_POLICY_VERSION,
  EMPTY_ASSESSMENTS_DIGEST,
  deriveAppliedFeedbackDecisionsDigestV1,
  deriveClinicalDecisionProjectionDigestV1,
} from "../feedback/regional-feasibility-digests.ts";
import { aggregateCandidateDecision, type CandidateAggregateV1 } from "../policy/decision-lattice.ts";
import { deriveActionableCandidateIds } from "../checks/aggregate.ts";
import { applyRegionalFeasibilityDecisioningV1 } from "../policy/apply-regional-feasibility-decisioning.ts";
import {
  evaluateRegionalFeasibilityPolicyV1,
  verifyRegionalFeasibilityAuditResultsV1,
} from "../policy/regional-feasibility-policy.ts";
import type { SafetyCheckFindingV1 } from "./safety-check-result.ts";
import {
  deriveRegionalFeasibilitySummaryV1,
  type CanonicalClinicalFindingProjectionV1,
  type ClinicalDecisionProjectionV1,
  type SafetyReviewPackageV1,
} from "./safety-review-package.ts";

const AUDIT_KEYS = [
  "schema_version",
  "mode",
  "context_status",
  "context_ref",
  "context_id",
  "context_digest",
  "regional_policy_version",
  "access_scope",
  "site_verification_status",
  "normalized_context",
  "normalized_assessments",
  "assessment_digest",
  "clinical_decision_projection",
  "results",
  "summary",
  "applied_feedback_decisions_digest",
] as const;
const AUDIT_PACKAGE_KEYS = [
  "schema_version", "safety_review_id", "binding", "source_candidate_package_id",
  "source_candidate_package_digest", "source_candidate_package_ref", "planner_context_id",
  "planner_context_digest", "snapshot_digest", "evidence_bundle_digest", "safety_policy_version",
  "generated_at", "aggregate_decision", "aggregate_severity", "check_results",
  "regional_feasibility_audit", "planner_feedback", "source_safety_attestation", "policy_summary",
] as const;
const PROJECTION_KEYS = ["schema_version", "candidate_ids", "findings", "decisions", "projection_digest"] as const;
const FINDING_KEYS = [
  "check_id",
  "check_type",
  "candidate_id",
  "decision",
  "severity",
  "reason_codes",
  "added_safety_questions",
  "requested_information",
] as const;
const CHECK_RESULT_KEYS = [
  "schema_version",
  "check_id",
  "check_type",
  "candidate_id",
  "decision",
  "severity",
  "reason_codes",
  "reasons",
  "patient_evidence_refs",
  "knowledge_evidence_refs",
  "structured_rule_refs",
  "added_safety_questions",
  "requested_information",
  "requires_human_review",
  "allowed_for_clinician_display",
  "suggested_revision",
] as const;
const SUMMARY_KEYS = ["mode", "evaluated_candidate_count", "require_review_count", "warning_count", "site_verification_status"] as const;
const MARKER_KEYS = ["mode", "decisioning_applied", "site_operational_verification_performed"] as const;
const CLINICAL_DECISIONS = ["allow", "warn", "require_review", "block", "abstain"] as const;
const CLINICAL_SEVERITIES = ["low", "medium", "high", "critical"] as const;
const CLINICAL_CHECK_TYPES = ["drug_allergy", "drug_interaction", "dose_range", "biomarker_prerequisite"] as const;
const OPAQUE_REF_PATTERN = /^(?!.*\.\.)[A-Za-z0-9_.:/-]{1,240}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertAllowedKeys(value: Record<string, unknown>, allowed: readonly string[], code: string): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw new Error(code);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

function assertStringArray(value: unknown, code: string, allowEmpty = true): asserts value is readonly string[] {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0) || !value.every(isNonEmptyString)) throw new Error(code);
}

function projectionFinding(value: unknown): CanonicalClinicalFindingProjectionV1 {
  if (!isRecord(value)) throw new Error("regional_feasibility_clinical_projection_invalid");
  assertAllowedKeys(value, FINDING_KEYS, "regional_feasibility_clinical_projection_invalid");
  if (!isNonEmptyString(value.check_id)
    || !(CLINICAL_CHECK_TYPES as readonly unknown[]).includes(value.check_type)
    || !isNonEmptyString(value.candidate_id)
    || !(CLINICAL_DECISIONS as readonly unknown[]).includes(value.decision)
    || !(CLINICAL_SEVERITIES as readonly unknown[]).includes(value.severity)) {
    throw new Error("regional_feasibility_clinical_projection_invalid");
  }
  assertStringArray(value.reason_codes, "regional_feasibility_clinical_projection_invalid", false);
  if ("added_safety_questions" in value) assertStringArray(value.added_safety_questions, "regional_feasibility_clinical_projection_invalid", false);
  if ("requested_information" in value) assertStringArray(value.requested_information, "regional_feasibility_clinical_projection_invalid", false);
  return value as unknown as CanonicalClinicalFindingProjectionV1;
}

function findingForAggregation(finding: CanonicalClinicalFindingProjectionV1): SafetyCheckFindingV1 {
  return {
    check_id: finding.check_id,
    check_type: finding.check_type,
    candidate_id: finding.candidate_id,
    decision: finding.decision,
    severity: finding.severity,
    reason_codes: finding.reason_codes,
    reasons: [],
    ...(finding.added_safety_questions === undefined ? {} : { added_safety_questions: finding.added_safety_questions }),
    ...(finding.requested_information === undefined ? {} : { requested_information: finding.requested_information }),
  };
}

function assertPersistedClinicalCheck(value: unknown): asserts value is Record<string, unknown> {
  if (!isRecord(value)) throw new Error("regional_feasibility_common_check_result_invalid");
  assertAllowedKeys(value, CHECK_RESULT_KEYS, "regional_feasibility_common_check_result_invalid");
  if (value.schema_version !== "clinical_safety_check_result.v1"
    || !isNonEmptyString(value.check_id)
    || !(CLINICAL_CHECK_TYPES as readonly unknown[]).includes(value.check_type)
    || !isNonEmptyString(value.candidate_id)
    || !(CLINICAL_DECISIONS as readonly unknown[]).includes(value.decision)
    || !(CLINICAL_SEVERITIES as readonly unknown[]).includes(value.severity)
    || "review_domain" in value) {
    throw new Error("regional_feasibility_common_check_result_invalid");
  }
  assertStringArray(value.reason_codes, "regional_feasibility_common_check_result_invalid", false);
  if ("added_safety_questions" in value) {
    assertStringArray(value.added_safety_questions, "regional_feasibility_common_check_result_invalid", false);
  }
  if ("requested_information" in value) {
    assertStringArray(value.requested_information, "regional_feasibility_common_check_result_invalid", false);
  }
}

function optionalOrderedField(value: Record<string, unknown>, key: "added_safety_questions" | "requested_information") {
  return key in value ? { present: true, value: value[key] } : { present: false };
}

function assertTrustedCandidatePackageBinding(
  artifact: SafetyReviewPackageV1,
  candidatePackage: CandidatePackageV1,
): readonly string[] {
  const validation = validateCandidatePackageCanonicalIdentityV1(candidatePackage);
  if (!validation.ok
    || typeof artifact.source_candidate_package_ref !== "string"
    || !OPAQUE_REF_PATTERN.test(artifact.source_candidate_package_ref)
    || candidatePackage.candidate_package_id !== artifact.source_candidate_package_id
    || candidatePackage.package_digest !== artifact.source_candidate_package_digest
    || canonicalizeJsonV1(candidatePackage.binding) !== canonicalizeJsonV1(artifact.binding)
    || candidatePackage.snapshot_digest !== artifact.snapshot_digest
    || candidatePackage.evidence_bundle_digest !== artifact.evidence_bundle_digest
    || candidatePackage.planner_context_id !== artifact.planner_context_id
    || candidatePackage.planner_context_digest !== artifact.planner_context_digest) {
    throw new Error("regional_feasibility_trusted_candidate_package_mismatch");
  }
  return deriveActionableCandidateIds(candidatePackage);
}

function assertClinicalProjection(
  artifact: SafetyReviewPackageV1,
  candidatePackage: CandidatePackageV1,
  mode: "audit_only_v1" | "decisioning_v1",
): readonly CandidateAggregateV1[] {
  const projection = artifact.regional_feasibility_audit?.clinical_decision_projection;
  if (!isRecord(projection)) throw new Error("regional_feasibility_clinical_projection_invalid");
  assertAllowedKeys(projection, PROJECTION_KEYS, "regional_feasibility_clinical_projection_invalid");
  if (projection.schema_version !== "clinical_decision_projection.v1"
    || !Array.isArray(projection.candidate_ids)
    || !projection.candidate_ids.every(isNonEmptyString)
    || new Set(projection.candidate_ids).size !== projection.candidate_ids.length
    || !Array.isArray(projection.findings)
    || !Array.isArray(projection.decisions)
    || !isNonEmptyString(projection.projection_digest)) {
    throw new Error("regional_feasibility_clinical_projection_invalid");
  }
  const findings = projection.findings.map(projectionFinding);
  const typedProjection = projection as unknown as ClinicalDecisionProjectionV1;
  const { projection_digest: _digest, ...digestInput } = typedProjection;
  if (deriveClinicalDecisionProjectionDigestV1(digestInput) !== typedProjection.projection_digest) {
    throw new Error("regional_feasibility_clinical_projection_digest_mismatch");
  }
  if (findings.length !== artifact.check_results.length) throw new Error("regional_feasibility_clinical_projection_check_mismatch");
  for (let index = 0; index < findings.length; index += 1) {
    const finding = findings[index];
    const check = artifact.check_results[index] as unknown;
    assertPersistedClinicalCheck(check);
    if (canonicalizeJsonV1({
        check_id: check.check_id,
        check_type: check.check_type,
        candidate_id: check.candidate_id,
        decision: check.decision,
        severity: check.severity,
        reason_codes: check.reason_codes,
        added_safety_questions: optionalOrderedField(check, "added_safety_questions"),
        requested_information: optionalOrderedField(check, "requested_information"),
      }) !== canonicalizeJsonV1({
        check_id: finding.check_id,
        check_type: finding.check_type,
        candidate_id: finding.candidate_id,
        decision: finding.decision,
        severity: finding.severity,
        reason_codes: finding.reason_codes,
        added_safety_questions: optionalOrderedField(finding as unknown as Record<string, unknown>, "added_safety_questions"),
        requested_information: optionalOrderedField(finding as unknown as Record<string, unknown>, "requested_information"),
      })) {
      throw new Error("regional_feasibility_clinical_projection_check_mismatch");
    }
  }
  const candidateIds = assertTrustedCandidatePackageBinding(artifact, candidatePackage);
  if (canonicalizeJsonV1(typedProjection.candidate_ids) !== canonicalizeJsonV1(candidateIds)
    || findings.some((finding) => !candidateIds.includes(finding.candidate_id))) {
    throw new Error("regional_feasibility_clinical_projection_candidate_mismatch");
  }
  const aggregates = candidateIds.map((candidateId) => aggregateCandidateDecision(
    candidateId,
    findings.filter((finding) => finding.candidate_id === candidateId).map(findingForAggregation),
  ));
  const decisions = aggregates.map((aggregate) => aggregate.dto);
  if (canonicalizeJsonV1(decisions) !== canonicalizeJsonV1(typedProjection.decisions)
    || mode === "audit_only_v1" && canonicalizeJsonV1(decisions) !== canonicalizeJsonV1(artifact.planner_feedback.decisions)) {
    throw new Error("regional_feasibility_audit_only_decision_leakage");
  }
  return aggregates;
}

function assertSummary(value: unknown, expected: unknown): void {
  if (!isRecord(value)) throw new Error("regional_feasibility_summary_invalid");
  assertAllowedKeys(value, SUMMARY_KEYS, "regional_feasibility_summary_invalid");
  if (Object.keys(value).length !== SUMMARY_KEYS.length || canonicalizeJsonV1(value) !== canonicalizeJsonV1(expected)) {
    throw new Error("regional_feasibility_summary_invalid");
  }
}

function assertMarker(artifact: SafetyReviewPackageV1, auditPresent: boolean): void {
  const summary = artifact.policy_summary as unknown as Record<string, unknown>;
  const hasMarker = "regional_feasibility_proxy" in summary;
  if (!auditPresent) {
    if (hasMarker) throw new Error("regional_feasibility_policy_marker_invalid");
    return;
  }
  const marker = summary.regional_feasibility_proxy;
  if (!isRecord(marker)) throw new Error("regional_feasibility_policy_marker_invalid");
  assertAllowedKeys(marker, MARKER_KEYS, "regional_feasibility_policy_marker_invalid");
  const auditMode = artifact.regional_feasibility_audit?.mode;
  if (Object.keys(marker).length !== MARKER_KEYS.length
    || marker.mode !== auditMode
    || marker.decisioning_applied !== (auditMode === "decisioning_v1")
    || marker.site_operational_verification_performed !== false) {
    throw new Error("regional_feasibility_policy_marker_invalid");
  }
}

function sameCoverage(candidateIds: readonly string[], assessments: readonly RegionalFeasibilityAssessmentV1[]): boolean {
  const assessmentIds = assessments.map((assessment) => assessment.candidate_id);
  return assessmentIds.length === candidateIds.length
    && new Set(assessmentIds).size === assessmentIds.length
    && candidateIds.every((candidateId) => assessmentIds.includes(candidateId));
}

/** Semantic readback validation for the optional G004 audit-only section. */
export function assertRegionalFeasibilityAuditV1(
  artifact: SafetyReviewPackageV1,
  trustedCandidatePackage?: CandidatePackageV1,
): void {
  const feedbackValidation = validateSafetyFeedbackV1(artifact.planner_feedback);
  if (!feedbackValidation.ok) throw new Error("regional_feasibility_feedback_invalid");
  for (const check of artifact.check_results as readonly unknown[]) assertPersistedClinicalCheck(check);

  const audit = artifact.regional_feasibility_audit;
  assertMarker(artifact, audit !== undefined);
  if (audit === undefined) {
    if (artifact.source_candidate_package_ref !== undefined) throw new Error("regional_feasibility_candidate_package_ref_forbidden_without_audit");
    return;
  }
  assertAllowedKeys(artifact as unknown as Record<string, unknown>, AUDIT_PACKAGE_KEYS, "regional_feasibility_audit_package_invalid");
  if (Object.keys(artifact).length !== AUDIT_PACKAGE_KEYS.length) throw new Error("regional_feasibility_audit_package_invalid");
  if (trustedCandidatePackage === undefined) throw new Error("regional_feasibility_trusted_candidate_package_required");
  if (!isRecord(audit)) throw new Error("regional_feasibility_audit_invalid");
  assertAllowedKeys(audit, AUDIT_KEYS, "regional_feasibility_audit_invalid");
  if (audit.schema_version !== "regional_feasibility_audit.v1"
    || (audit.mode !== "audit_only_v1" && audit.mode !== "decisioning_v1")
    || audit.access_scope !== "regional_guideline_proxy"
    || audit.site_verification_status !== "not_performed"
    || !Array.isArray(audit.normalized_assessments)
    || !Array.isArray(audit.results)
    || (audit.mode === "audit_only_v1") !== !("applied_feedback_decisions_digest" in audit)) {
    throw new Error("regional_feasibility_audit_invalid");
  }
  const aggregates = assertClinicalProjection(artifact, trustedCandidatePackage, audit.mode);
  const candidateIds = aggregates.map((aggregate) => aggregate.candidate_id);

  if (audit.context_status === "absent") {
    if (audit.mode === "decisioning_v1") throw new Error("regional_feasibility_absent_context_invalid");
    if ("context_ref" in audit || "context_id" in audit || "normalized_context" in audit
      || audit.context_digest !== ABSENT_CONTEXT_DIGEST
      || audit.regional_policy_version !== ABSENT_REGIONAL_POLICY_VERSION
      || audit.assessment_digest !== EMPTY_ASSESSMENTS_DIGEST
      || audit.normalized_assessments.length !== 0
      || audit.results.length !== 0) {
      throw new Error("regional_feasibility_absent_context_invalid");
    }
    assertSummary(audit.summary, deriveRegionalFeasibilitySummaryV1({ mode: "audit_only_v1", assessments: [], results: [] }));
    return;
  }

  if (audit.context_status !== "resolved"
    || !isNonEmptyString(audit.context_ref)
    || !OPAQUE_REF_PATTERN.test(audit.context_ref)
    || !isNonEmptyString(audit.context_id)
    || !isRecord(audit.normalized_context)) {
    throw new Error("regional_feasibility_resolved_context_invalid");
  }
  const validatedContext = validateCanonicalSafetyContextArtifactV1(audit.normalized_context);
  if (!validatedContext.ok || validatedContext.value.regional_feasibility === undefined) {
    throw new Error("regional_feasibility_resolved_context_invalid");
  }
  const context = validatedContext.value;
  const regional = context.regional_feasibility;
  if (regional === undefined) throw new Error("regional_feasibility_resolved_context_invalid");
  if (audit.context_id !== context.context_id
    || audit.context_digest !== context.context_digest
    || audit.regional_policy_version !== regional.policy_version
    || canonicalizeJsonV1(audit.normalized_assessments) !== canonicalizeJsonV1(regional.assessments)
    || audit.assessment_digest !== computeRegionalFeasibilityAssessmentsDigestV1(regional.assessments)
    || !sameCoverage(candidateIds, regional.assessments)
    || context.binding.source_candidate_package_id !== artifact.source_candidate_package_id
    || context.binding.source_candidate_package_digest !== artifact.source_candidate_package_digest
    || context.binding.snapshot_digest !== artifact.snapshot_digest
    || context.binding.evidence_bundle_digest !== artifact.evidence_bundle_digest
    || context.binding.planner_context_digest !== artifact.planner_context_digest
    || context.binding.objective_digest !== artifact.binding.objective_digest
    || context.binding.treatment_region !== artifact.binding.treatment_region
    || context.binding.practice_region !== artifact.binding.practice_region) {
    throw new Error("regional_feasibility_resolved_context_binding_mismatch");
  }

  verifyRegionalFeasibilityAuditResultsV1(audit.results, regional.assessments);
  const expectedResults = regional.assessments.map((assessment) => evaluateRegionalFeasibilityPolicyV1({
    assessment,
    objective_site_requirement: regional.objective_site_requirement,
    mode: audit.mode,
  }));
  const verifiedExpectedResults = verifyRegionalFeasibilityAuditResultsV1(expectedResults, regional.assessments);
  if (canonicalizeJsonV1(audit.results) !== canonicalizeJsonV1(expectedResults)) {
    throw new Error("regional_feasibility_audit_result_mismatch");
  }
  assertSummary(audit.summary, deriveRegionalFeasibilitySummaryV1({
    mode: audit.mode,
    assessments: regional.assessments,
    results: expectedResults,
  }));
  if (audit.mode === "decisioning_v1") {
    const applied = applyRegionalFeasibilityDecisioningV1(aggregates, verifiedExpectedResults).map((aggregate) => aggregate.dto);
    if (canonicalizeJsonV1(applied) !== canonicalizeJsonV1(artifact.planner_feedback.decisions)
      || audit.applied_feedback_decisions_digest !== deriveAppliedFeedbackDecisionsDigestV1(applied)) {
      throw new Error("regional_feasibility_decisioning_readback_mismatch");
    }
  }
}
