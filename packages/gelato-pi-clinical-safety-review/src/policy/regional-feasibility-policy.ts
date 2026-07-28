import {
  ONCOLOOP_PREF_SHA256_DIGEST_PATTERN_V1,
  canonicalizeJsonV1,
  canonicalizeRegionalFeasibilityAssessmentV1,
  canonicalizeRegionalFeasibilityAssessmentsV1,
  canonicalizeRegionalResourceConstraintV1,
  computeRegionalFeasibilityAssessmentDigestV1,
  validateRegionalFeasibilityAssessmentV1,
  validateRegionalResourceConstraintV1,
  type RegionalFeasibilityAssessmentV1,
  type RegionalFeasibilityContextV1,
  type RegionalResourceConstraintV1,
} from "@gelato/schemas";
import {
  REGIONAL_FEASIBILITY_POLICY_REASON_CODES_V1,
  type RegionalFeasibilityModeV1,
  type RegionalFeasibilityPolicyReasonCodeV1,
} from "../regional-feasibility-contract.ts";

export const REGIONAL_FEASIBILITY_AUDIT_RESULT_SCHEMA_VERSION_V1 = "regional_feasibility_audit_result.v1" as const;
export const REGIONAL_FEASIBILITY_CHECK_TYPE_V1 = "regional_guideline_feasibility" as const;
export const REGIONAL_FEASIBILITY_REVIEW_DOMAIN_V1 = "regional_feasibility_proxy" as const;
export const REQUIRED_SITE_CAPABILITY_QUESTION_V1 = "Has the required site capability been verified?" as const;

export type ActiveRegionalFeasibilityModeV1 = Exclude<RegionalFeasibilityModeV1, "disabled">;
export type RegionalFeasibilityEffectV1 = "no_effect" | "allow" | "warn" | "require_review";
export type RegionalFeasibilitySeverityV1 = "none" | "low" | "medium" | "high";

export interface RegionalFeasibilityAuditResultV1 {
  readonly schema_version: typeof REGIONAL_FEASIBILITY_AUDIT_RESULT_SCHEMA_VERSION_V1;
  readonly check_type: typeof REGIONAL_FEASIBILITY_CHECK_TYPE_V1;
  readonly review_domain: typeof REGIONAL_FEASIBILITY_REVIEW_DOMAIN_V1;
  readonly candidate_id: string;
  readonly effect: RegionalFeasibilityEffectV1;
  readonly severity: RegionalFeasibilitySeverityV1;
  readonly decision_applied: boolean;
  readonly reason_codes: readonly RegionalFeasibilityPolicyReasonCodeV1[];
  readonly added_safety_questions: readonly string[];
  readonly requested_information: readonly string[];
  readonly claim_ids: readonly string[];
  readonly evidence_refs: readonly string[];
  readonly resource_constraints: readonly RegionalResourceConstraintV1[];
  readonly assessment_digest: string;
}

declare const VERIFIED_REGIONAL_FEASIBILITY_AUDIT_RESULTS_V1: unique symbol;
export type VerifiedRegionalFeasibilityAuditResultsV1 = readonly RegionalFeasibilityAuditResultV1[] & {
  readonly [VERIFIED_REGIONAL_FEASIBILITY_AUDIT_RESULTS_V1]: true;
};

const verifiedRegionalFeasibilityAuditResultSets = new WeakSet<object>();

export interface EvaluateRegionalFeasibilityPolicyInputV1 {
  readonly assessment: RegionalFeasibilityAssessmentV1;
  readonly objective_site_requirement: RegionalFeasibilityContextV1["objective_site_requirement"];
  readonly mode: ActiveRegionalFeasibilityModeV1;
}

const EFFECT_ORDER: Readonly<Record<RegionalFeasibilityEffectV1, number>> = {
  no_effect: 0,
  allow: 1,
  warn: 2,
  require_review: 3,
};
const SEVERITY_ORDER: Readonly<Record<RegionalFeasibilitySeverityV1, number>> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
};
const REASON_ORDER = new Map(REGIONAL_FEASIBILITY_POLICY_REASON_CODES_V1.map((code, index) => [code, index]));
const REASON_OUTCOME: Readonly<Record<RegionalFeasibilityPolicyReasonCodeV1, readonly [RegionalFeasibilityEffectV1, RegionalFeasibilitySeverityV1]>> = {
  regional_feasibility_not_applicable: ["no_effect", "none"],
  regional_feasibility_evidence_conflict: ["require_review", "high"],
  site_feasibility_unverified: ["require_review", "high"],
  regional_guideline_not_applicable: ["require_review", "high"],
  required_resource_unverified: ["require_review", "medium"],
  regional_feasibility_unknown: ["require_review", "medium"],
  regional_access_limited: ["warn", "medium"],
  regional_feasibility_favorable: ["allow", "low"],
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function resourceIdentity(resource: RegionalResourceConstraintV1): string {
  return `${resource.resource_type}\0${resource.resource_code}`;
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareCodeUnits);
}

function canonicalResources(resources: readonly RegionalResourceConstraintV1[]): RegionalResourceConstraintV1[] {
  return resources
    .map((resource) => canonicalizeRegionalResourceConstraintV1(resource))
    .sort((left, right) => compareCodeUnits(resourceIdentity(left), resourceIdentity(right)));
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function assertCanonicalAssessment(assessment: RegionalFeasibilityAssessmentV1): void {
  const validated = validateRegionalFeasibilityAssessmentV1(assessment);
  if (!validated.ok) throw new Error("regional_feasibility_policy_input_rejected");
  let canonical: RegionalFeasibilityAssessmentV1;
  try {
    canonical = canonicalizeRegionalFeasibilityAssessmentV1(validated.value);
  } catch {
    throw new Error("regional_feasibility_policy_input_rejected");
  }
  if (canonicalizeJsonV1(assessment) !== canonicalizeJsonV1(canonical)) {
    throw new Error("regional_feasibility_policy_input_rejected");
  }
}

function assertVerifiedCanonicalAssessment(
  assessment: RegionalFeasibilityAssessmentV1,
  objectiveSiteRequirement: RegionalFeasibilityContextV1["objective_site_requirement"],
): void {
  assertCanonicalAssessment(assessment);
  if (objectiveSiteRequirement === "site_operational_verification_required"
    && assessment.evaluation_status !== "not_applicable"
    && assessment.feasibility_requirement !== "site_verification_required") {
    throw new Error("regional_feasibility_policy_input_rejected");
  }
}

function canonicalReasonCodes(values: readonly RegionalFeasibilityPolicyReasonCodeV1[]): RegionalFeasibilityPolicyReasonCodeV1[] {
  return [...new Set(values)].sort((left, right) => (REASON_ORDER.get(left) ?? Number.MAX_SAFE_INTEGER) - (REASON_ORDER.get(right) ?? Number.MAX_SAFE_INTEGER));
}

export function canonicalizeRegionalFeasibilityAuditResultV1(
  result: RegionalFeasibilityAuditResultV1,
): RegionalFeasibilityAuditResultV1 {
  return {
    schema_version: result.schema_version,
    check_type: result.check_type,
    review_domain: result.review_domain,
    candidate_id: result.candidate_id,
    effect: result.effect,
    severity: result.severity,
    decision_applied: result.decision_applied,
    reason_codes: canonicalReasonCodes(result.reason_codes),
    added_safety_questions: uniqueSorted(result.added_safety_questions),
    requested_information: uniqueSorted(result.requested_information),
    claim_ids: uniqueSorted(result.claim_ids),
    evidence_refs: uniqueSorted(result.evidence_refs),
    resource_constraints: canonicalResources(result.resource_constraints),
    assessment_digest: result.assessment_digest,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const RESULT_KEYS = [
  "schema_version",
  "check_type",
  "review_domain",
  "candidate_id",
  "effect",
  "severity",
  "decision_applied",
  "reason_codes",
  "added_safety_questions",
  "requested_information",
  "claim_ids",
  "evidence_refs",
  "resource_constraints",
  "assessment_digest",
] as const;

/**
 * Result-only shape/canonical invariant. It cannot authenticate
 * assessment_digest without assessment material; callers crossing into the
 * adapter must use verifyRegionalFeasibilityAuditResultsV1 instead.
 */
export function assertCanonicalRegionalFeasibilityAuditResultV1(
  value: unknown,
): asserts value is RegionalFeasibilityAuditResultV1 {
  if (!isRecord(value)
    || Object.keys(value).length !== RESULT_KEYS.length
    || Object.keys(value).some((key) => !(RESULT_KEYS as readonly string[]).includes(key))) {
    throw new Error("regional_feasibility_audit_result_rejected");
  }
  if (value.schema_version !== REGIONAL_FEASIBILITY_AUDIT_RESULT_SCHEMA_VERSION_V1
    || value.check_type !== REGIONAL_FEASIBILITY_CHECK_TYPE_V1
    || value.review_domain !== REGIONAL_FEASIBILITY_REVIEW_DOMAIN_V1
    || typeof value.candidate_id !== "string" || value.candidate_id.length === 0
    || !(["no_effect", "allow", "warn", "require_review"] as const).includes(value.effect as never)
    || !(["none", "low", "medium", "high"] as const).includes(value.severity as never)
    || typeof value.decision_applied !== "boolean"
    || !Array.isArray(value.reason_codes)
    || !value.reason_codes.every((code) => (REGIONAL_FEASIBILITY_POLICY_REASON_CODES_V1 as readonly unknown[]).includes(code))
    || !Array.isArray(value.added_safety_questions) || !value.added_safety_questions.every((item) => typeof item === "string" && item.length > 0)
    || !Array.isArray(value.requested_information) || !value.requested_information.every((item) => typeof item === "string" && item.length > 0)
    || !Array.isArray(value.claim_ids) || !value.claim_ids.every((item) => typeof item === "string" && item.length > 0)
    || !Array.isArray(value.evidence_refs) || !value.evidence_refs.every((item) => typeof item === "string" && item.length > 0)
    || !Array.isArray(value.resource_constraints)
    || !value.resource_constraints.every((resource) => validateRegionalResourceConstraintV1(resource).ok)
    || typeof value.assessment_digest !== "string"
    || !ONCOLOOP_PREF_SHA256_DIGEST_PATTERN_V1.test(value.assessment_digest)) {
    throw new Error("regional_feasibility_audit_result_rejected");
  }
  const validEffectSeverity = (value.effect === "no_effect" && value.severity === "none")
    || (value.effect === "allow" && value.severity === "low")
    || (value.effect === "warn" && value.severity === "medium")
    || (value.effect === "require_review" && (value.severity === "medium" || value.severity === "high"));
  const expectedOutcome = (value.reason_codes as RegionalFeasibilityPolicyReasonCodeV1[]).reduce(
    (current, reasonCode) => {
      const [effect, severity] = REASON_OUTCOME[reasonCode];
      return {
        effect: EFFECT_ORDER[effect] > EFFECT_ORDER[current.effect] ? effect : current.effect,
        severity: SEVERITY_ORDER[severity] > SEVERITY_ORDER[current.severity] ? severity : current.severity,
      };
    },
    { effect: "no_effect" as RegionalFeasibilityEffectV1, severity: "none" as RegionalFeasibilitySeverityV1 },
  );
  const resourceIdentities = new Set((value.resource_constraints as RegionalResourceConstraintV1[]).map(resourceIdentity));
  if (!validEffectSeverity
    || value.effect !== expectedOutcome.effect
    || value.severity !== expectedOutcome.severity
    || (value.reason_codes.includes("regional_feasibility_not_applicable") && value.reason_codes.length !== 1)
    || (value.effect === "no_effect" && value.decision_applied !== false)
    || resourceIdentities.size !== value.resource_constraints.length
    || value.reason_codes.length === 0
    || canonicalizeJsonV1(value) !== canonicalizeJsonV1(canonicalizeRegionalFeasibilityAuditResultV1(value as unknown as RegionalFeasibilityAuditResultV1))) {
    throw new Error("regional_feasibility_audit_result_rejected");
  }
}

export function assertCanonicalRegionalFeasibilityAuditResultsV1(
  values: unknown,
): asserts values is readonly RegionalFeasibilityAuditResultV1[] {
  if (!Array.isArray(values)) throw new Error("regional_feasibility_audit_results_rejected");
  let previousCandidateId: string | undefined;
  for (const value of values) {
    assertCanonicalRegionalFeasibilityAuditResultV1(value);
    if (previousCandidateId !== undefined && compareCodeUnits(previousCandidateId, value.candidate_id) >= 0) {
      throw new Error("regional_feasibility_audit_results_rejected");
    }
    previousCandidateId = value.candidate_id;
  }
}

/**
 * Closes the result-alone digest limitation by binding one canonical result to
 * the canonical assessment whose digest it claims. No error text is retained.
 */
export function assertRegionalFeasibilityAuditResultAssessmentBindingV1(
  result: unknown,
  assessment: RegionalFeasibilityAssessmentV1,
): asserts result is RegionalFeasibilityAuditResultV1 {
  try {
    assertCanonicalRegionalFeasibilityAuditResultV1(result);
    assertCanonicalAssessment(assessment);
    if (result.candidate_id !== assessment.candidate_id
      || result.assessment_digest !== computeRegionalFeasibilityAssessmentDigestV1(assessment)) {
      throw new Error("regional_feasibility_audit_binding_rejected");
    }
  } catch {
    throw new Error("regional_feasibility_audit_binding_rejected");
  }
}

/**
 * Verifies exact candidate order/cardinality and every assessment digest, then
 * returns a detached frozen result set recognized by the trusted adapter.
 */
export function verifyRegionalFeasibilityAuditResultsV1(
  results: unknown,
  assessments: readonly RegionalFeasibilityAssessmentV1[],
): VerifiedRegionalFeasibilityAuditResultsV1 {
  try {
    assertCanonicalRegionalFeasibilityAuditResultsV1(results);
    const canonicalAssessments = canonicalizeRegionalFeasibilityAssessmentsV1(assessments);
    if (canonicalizeJsonV1(assessments) !== canonicalizeJsonV1(canonicalAssessments)
      || results.length !== canonicalAssessments.length) {
      throw new Error("regional_feasibility_audit_binding_rejected");
    }
    for (let index = 0; index < canonicalAssessments.length; index += 1) {
      assertRegionalFeasibilityAuditResultAssessmentBindingV1(results[index], canonicalAssessments[index]);
    }

    const detached = structuredClone(results) as RegionalFeasibilityAuditResultV1[];
    assertCanonicalRegionalFeasibilityAuditResultsV1(detached);
    deepFreeze(detached);
    verifiedRegionalFeasibilityAuditResultSets.add(detached);
    return detached as unknown as VerifiedRegionalFeasibilityAuditResultsV1;
  } catch {
    throw new Error("regional_feasibility_audit_binding_rejected");
  }
}

export function assertVerifiedRegionalFeasibilityAuditResultsV1(
  results: unknown,
): asserts results is VerifiedRegionalFeasibilityAuditResultsV1 {
  if (typeof results !== "object" || results === null || !verifiedRegionalFeasibilityAuditResultSets.has(results)) {
    throw new Error("regional_feasibility_audit_results_unverified");
  }
}

/** Deterministic closed policy over one verified-canonical assessment. */
export function evaluateRegionalFeasibilityPolicyV1(
  input: EvaluateRegionalFeasibilityPolicyInputV1,
): RegionalFeasibilityAuditResultV1 {
  if (input.mode !== "audit_only_v1" && input.mode !== "decisioning_v1") {
    throw new Error("regional_feasibility_policy_mode_rejected");
  }
  assertVerifiedCanonicalAssessment(input.assessment, input.objective_site_requirement);

  const assessment = input.assessment;
  if (assessment.evaluation_status === "not_applicable") {
    return deepFreeze({
      schema_version: REGIONAL_FEASIBILITY_AUDIT_RESULT_SCHEMA_VERSION_V1,
      check_type: REGIONAL_FEASIBILITY_CHECK_TYPE_V1,
      review_domain: REGIONAL_FEASIBILITY_REVIEW_DOMAIN_V1,
      candidate_id: assessment.candidate_id,
      effect: "no_effect",
      severity: "none",
      decision_applied: false,
      reason_codes: ["regional_feasibility_not_applicable"],
      added_safety_questions: [],
      requested_information: [],
      claim_ids: [],
      evidence_refs: [],
      resource_constraints: [],
      assessment_digest: computeRegionalFeasibilityAssessmentDigestV1(assessment),
    });
  }

  let effect: RegionalFeasibilityEffectV1 = "no_effect";
  let severity: RegionalFeasibilitySeverityV1 = "none";
  const reasonCodes: RegionalFeasibilityPolicyReasonCodeV1[] = [];
  const questions: string[] = [];
  const requestedInformation: string[] = [];
  const add = (
    reasonCode: RegionalFeasibilityPolicyReasonCodeV1,
    candidateEffect: RegionalFeasibilityEffectV1,
    candidateSeverity: RegionalFeasibilitySeverityV1,
  ): void => {
    reasonCodes.push(reasonCode);
    if (EFFECT_ORDER[candidateEffect] > EFFECT_ORDER[effect]) effect = candidateEffect;
    if (SEVERITY_ORDER[candidateSeverity] > SEVERITY_ORDER[severity]) severity = candidateSeverity;
  };

  if (assessment.evidence_conflict_status === "unresolved") {
    add("regional_feasibility_evidence_conflict", "require_review", "high");
  }
  if (input.objective_site_requirement === "site_operational_verification_required") {
    add("site_feasibility_unverified", "require_review", "high");
    requestedInformation.push("site_operational_feasibility_attestation");
  }
  if (assessment.guideline_applicability === "not_applicable") {
    add("regional_guideline_not_applicable", "require_review", "high");
  }

  const requiredResources = assessment.resource_constraints.filter(
    (resource) => resource.requirement === "required" && resource.site_attestation_required,
  );
  if (requiredResources.length > 0) {
    add("required_resource_unverified", "require_review", "medium");
    questions.push(REQUIRED_SITE_CAPABILITY_QUESTION_V1);
    for (const resource of requiredResources) {
      requestedInformation.push(`site_resource_attestation:${resource.resource_code}`);
    }
  }

  const isUnknown = assessment.evaluation_status === "not_evaluated"
    || assessment.guideline_applicability === "uncertain"
    || (assessment.guideline_applicability !== "not_applicable" && assessment.regional_feasibility === "unknown");
  if (isUnknown) add("regional_feasibility_unknown", "require_review", "medium");
  if (assessment.regional_feasibility === "limited") {
    add("regional_access_limited", "warn", "medium");
  }
  if (assessment.guideline_applicability === "applicable"
    && assessment.regional_feasibility === "favorable"
    && requiredResources.length === 0) {
    add("regional_feasibility_favorable", "allow", "low");
  }

  if (effect === "no_effect" || severity === "none") {
    throw new Error("regional_feasibility_policy_output_rejected");
  }
  const result: RegionalFeasibilityAuditResultV1 = canonicalizeRegionalFeasibilityAuditResultV1({
    schema_version: REGIONAL_FEASIBILITY_AUDIT_RESULT_SCHEMA_VERSION_V1,
    check_type: REGIONAL_FEASIBILITY_CHECK_TYPE_V1,
    review_domain: REGIONAL_FEASIBILITY_REVIEW_DOMAIN_V1,
    candidate_id: assessment.candidate_id,
    effect,
    severity,
    decision_applied: input.mode === "decisioning_v1",
    reason_codes: reasonCodes,
    added_safety_questions: questions,
    requested_information: requestedInformation,
    claim_ids: assessment.claim_ids,
    evidence_refs: assessment.evidence_refs,
    resource_constraints: assessment.resource_constraints,
    assessment_digest: computeRegionalFeasibilityAssessmentDigestV1(assessment),
  });
  assertRegionalFeasibilityAuditResultAssessmentBindingV1(result, assessment);
  return deepFreeze(result);
}
