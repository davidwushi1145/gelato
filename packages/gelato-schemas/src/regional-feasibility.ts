export const REGIONAL_FEASIBILITY_CONTEXT_SCHEMA_VERSION_V1 = "regional_feasibility_context.v1" as const;
export const REGIONAL_FEASIBILITY_POLICY_VERSION_V1 = "regional_feasibility_policy.v1" as const;
export const REGIONAL_FEASIBILITY_ACCESS_SCOPE_V1 = "regional_guideline_proxy" as const;
export const REGIONAL_FEASIBILITY_SITE_VERIFICATION_STATUS_V1 = "not_performed" as const;
export const REGIONAL_GUIDELINE_FEASIBILITY_CLAIM_SCHEMA_VERSION_V1 = "regional_guideline_feasibility_claim.v1" as const;

export const REGIONAL_RESOURCE_TYPES_V1 = [
  "specialty_center",
  "equipment",
  "diagnostic_capability",
  "procedure_capability",
  "institutional_approval",
  "referral_path",
  "other",
] as const;
export const REGIONAL_RESOURCE_REQUIREMENTS_V1 = ["required", "conditional"] as const;
export const REGIONAL_FEASIBILITY_REQUIREMENTS_V1 = ["regional_proxy_sufficient", "site_verification_required"] as const;
export const REGIONAL_FEASIBILITY_EVALUATION_STATUSES_V1 = ["evaluated", "not_applicable", "not_evaluated"] as const;
export const REGIONAL_GUIDELINE_APPLICABILITY_STATUSES_V1 = ["applicable", "not_applicable", "uncertain", "not_evaluated"] as const;
export const REGIONAL_FEASIBILITY_VALUES_V1 = ["favorable", "limited", "unknown"] as const;
export const REGIONAL_FEASIBILITY_CONFLICT_STATUSES_V1 = ["none", "unresolved"] as const;
export const REGIONAL_GUIDELINE_CLAIM_ALLOWED_USES_V1 = ["safety_check", "feasibility_review", "audit"] as const;

export type RegionalResourceTypeV1 = (typeof REGIONAL_RESOURCE_TYPES_V1)[number];
export type RegionalResourceRequirementV1 = (typeof REGIONAL_RESOURCE_REQUIREMENTS_V1)[number];
export type RegionalFeasibilityRequirementV1 = (typeof REGIONAL_FEASIBILITY_REQUIREMENTS_V1)[number];
export type RegionalFeasibilityEvaluationStatusV1 = (typeof REGIONAL_FEASIBILITY_EVALUATION_STATUSES_V1)[number];
export type RegionalGuidelineApplicabilityStatusV1 = (typeof REGIONAL_GUIDELINE_APPLICABILITY_STATUSES_V1)[number];
export type RegionalFeasibilityValueV1 = (typeof REGIONAL_FEASIBILITY_VALUES_V1)[number];
export type RegionalFeasibilityConflictStatusV1 = (typeof REGIONAL_FEASIBILITY_CONFLICT_STATUSES_V1)[number];
export type RegionalGuidelineClaimAllowedUseV1 = (typeof REGIONAL_GUIDELINE_CLAIM_ALLOWED_USES_V1)[number];

export interface RegionalResourceConstraintV1 {
  readonly resource_type: RegionalResourceTypeV1;
  readonly resource_code: string;
  readonly requirement: RegionalResourceRequirementV1;
  readonly site_attestation_required: boolean;
  readonly evidence_refs: readonly string[];
  /** Audit-only text; it is not decision authority. */
  readonly description?: string;
}

export interface RegionalFeasibilityAssessmentV1 {
  readonly candidate_id: string;
  readonly evaluation_status: RegionalFeasibilityEvaluationStatusV1;
  readonly guideline_applicability: RegionalGuidelineApplicabilityStatusV1;
  readonly regional_feasibility: RegionalFeasibilityValueV1;
  readonly evidence_conflict_status: RegionalFeasibilityConflictStatusV1;
  readonly feasibility_requirement: RegionalFeasibilityRequirementV1;
  readonly claim_ids: readonly string[];
  readonly evidence_refs: readonly string[];
  readonly resource_constraints: readonly RegionalResourceConstraintV1[];
}

export interface RegionalFeasibilityContextV1 {
  readonly schema_version: typeof REGIONAL_FEASIBILITY_CONTEXT_SCHEMA_VERSION_V1;
  readonly policy_version: typeof REGIONAL_FEASIBILITY_POLICY_VERSION_V1;
  readonly access_scope: typeof REGIONAL_FEASIBILITY_ACCESS_SCOPE_V1;
  readonly site_verification_status: typeof REGIONAL_FEASIBILITY_SITE_VERIFICATION_STATUS_V1;
  readonly objective_site_requirement: "regional_proxy_sufficient" | "site_operational_verification_required";
  readonly assessments: readonly RegionalFeasibilityAssessmentV1[];
}

export interface RegionalGuidelineFeasibilityClaimV1 {
  readonly schema_version: typeof REGIONAL_GUIDELINE_FEASIBILITY_CLAIM_SCHEMA_VERSION_V1;
  readonly claim_id: string;
  readonly intervention_code: string;
  readonly region: string;
  readonly applicability_status: "applicable" | "not_applicable" | "uncertain";
  readonly regional_accessibility_signal: "regionally_favorable" | "regionally_limited" | "not_stated" | "unknown";
  readonly recommendation_grade?: string;
  readonly resource_constraints: readonly RegionalResourceConstraintV1[];
  readonly evidence_refs: readonly string[];
  readonly source_org: string;
  readonly source_version: string;
  readonly representation: "structured" | "hybrid";
  readonly evidence_role: "feasibility_constraint";
  readonly allowed_uses: readonly RegionalGuidelineClaimAllowedUseV1[];
  readonly validity: "active";
  readonly as_of: string;
  readonly expires_at: string;
  /** Audit-only reported claim; never real-time payer or formulary attestation. */
  readonly guideline_reported_reimbursement_signal?: "reported_included" | "reported_limited" | "not_reported";
}

export interface RegionalFeasibilityValidationIssueV1 {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export type RegionalFeasibilityValidationResultV1<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly RegionalFeasibilityValidationIssueV1[] };

export interface RegionalGuidelineFeasibilityClaimAuthorityV1 {
  readonly trusted_now: string | Date;
  readonly treatment_region: string;
  readonly practice_region: string;
}

const RESOURCE_KEYS = ["resource_type", "resource_code", "requirement", "site_attestation_required", "evidence_refs", "description"] as const;
const ASSESSMENT_KEYS = [
  "candidate_id",
  "evaluation_status",
  "guideline_applicability",
  "regional_feasibility",
  "evidence_conflict_status",
  "feasibility_requirement",
  "claim_ids",
  "evidence_refs",
  "resource_constraints",
] as const;
const CONTEXT_KEYS = ["schema_version", "policy_version", "access_scope", "site_verification_status", "objective_site_requirement", "assessments"] as const;
const CLAIM_KEYS = [
  "schema_version",
  "claim_id",
  "intervention_code",
  "region",
  "applicability_status",
  "regional_accessibility_signal",
  "recommendation_grade",
  "resource_constraints",
  "evidence_refs",
  "source_org",
  "source_version",
  "representation",
  "evidence_role",
  "allowed_uses",
  "validity",
  "as_of",
  "expires_at",
  "guideline_reported_reimbursement_signal",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEnum<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

interface StrictRfc3339UtcPartsV1 {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly fractionalNanoseconds: number;
}

function parseStrictRfc3339UtcV1(value: unknown): StrictRfc3339UtcPartsV1 | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/.exec(value);
  if (!match) return undefined;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fractionText = ""] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return undefined;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > (daysInMonth ?? 0)) return undefined;
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    fractionalNanoseconds: Number(fractionText.padEnd(9, "0")),
  };
}

export function isStrictRfc3339UtcV1(value: unknown): value is string {
  return parseStrictRfc3339UtcV1(value) !== undefined;
}

function strictRfc3339UtcEpochNanosecondsV1(value: string): bigint | undefined {
  const parts = parseStrictRfc3339UtcV1(value);
  if (!parts) return undefined;
  const date = new Date(0);
  date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  date.setUTCHours(parts.hour, parts.minute, parts.second, 0);
  return BigInt(date.getTime()) * 1_000_000n + BigInt(parts.fractionalNanoseconds);
}

export function compareStrictRfc3339UtcV1(left: string, right: string): number {
  const leftNanoseconds = strictRfc3339UtcEpochNanosecondsV1(left);
  const rightNanoseconds = strictRfc3339UtcEpochNanosecondsV1(right);
  if (leftNanoseconds === undefined || rightNanoseconds === undefined) throw new Error("invalid_rfc3339_utc_calendar_timestamp");
  return leftNanoseconds < rightNanoseconds ? -1 : leftNanoseconds > rightNanoseconds ? 1 : 0;
}

function isDenseArray<T = unknown>(value: unknown): value is T[] {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, index)) return false;
  }
  return true;
}

function assertDenseArray(value: readonly unknown[], path: string): void {
  if (!isDenseArray(value)) throw new Error(`sparse_array:${path}`);
}

function issue(errors: RegionalFeasibilityValidationIssueV1[], path: string, code: string, message: string): void {
  errors.push({ path, code, message });
}

function rejectUnknownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  errors: RegionalFeasibilityValidationIssueV1[],
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) issue(errors, `${path}.${key}`, "unknown_key", `${key} is not allowed`);
  }
}

function validateStringArray(
  value: unknown,
  path: string,
  errors: RegionalFeasibilityValidationIssueV1[],
  options: { readonly nonEmpty?: boolean } = {},
): value is readonly string[] {
  if (!isDenseArray(value) || !value.every(isNonEmptyString)) {
    issue(errors, path, "invalid_string_array", "value must be an array of non-empty strings");
    return false;
  }
  if (options.nonEmpty && value.length === 0) {
    issue(errors, path, "empty_string_array", "value must contain at least one string");
    return false;
  }
  return true;
}

function resourceIdentity(resource: Pick<RegionalResourceConstraintV1, "resource_type" | "resource_code">): string {
  return `${resource.resource_type}\0${resource.resource_code}`;
}

function validateResourceInto(value: unknown, path: string, errors: RegionalFeasibilityValidationIssueV1[]): void {
  if (!isRecord(value)) {
    issue(errors, path, "expected_object", "resource constraint must be an object");
    return;
  }
  rejectUnknownKeys(value, RESOURCE_KEYS, path, errors);
  if (!isEnum(value.resource_type, REGIONAL_RESOURCE_TYPES_V1)) issue(errors, `${path}.resource_type`, "invalid_resource_type", "unsupported resource type");
  if (!isNonEmptyString(value.resource_code)) issue(errors, `${path}.resource_code`, "invalid_resource_code", "resource code is required");
  if (!isEnum(value.requirement, REGIONAL_RESOURCE_REQUIREMENTS_V1)) issue(errors, `${path}.requirement`, "invalid_resource_requirement", "resource requirement must be required or conditional");
  if (typeof value.site_attestation_required !== "boolean") issue(errors, `${path}.site_attestation_required`, "invalid_boolean", "site_attestation_required must be boolean");
  validateStringArray(value.evidence_refs, `${path}.evidence_refs`, errors);
  if ("description" in value && value.description !== undefined && !isNonEmptyString(value.description)) issue(errors, `${path}.description`, "invalid_description", "description must be a non-empty string when present");
}

function requiredSiteAttestedResource(value: RegionalFeasibilityAssessmentV1): boolean {
  return value.resource_constraints.some((resource) => resource.requirement === "required" && resource.site_attestation_required);
}

function validateAssessmentInto(value: unknown, path: string, errors: RegionalFeasibilityValidationIssueV1[]): void {
  if (!isRecord(value)) {
    issue(errors, path, "expected_object", "regional feasibility assessment must be an object");
    return;
  }
  rejectUnknownKeys(value, ASSESSMENT_KEYS, path, errors);
  if (!isNonEmptyString(value.candidate_id)) issue(errors, `${path}.candidate_id`, "invalid_candidate_id", "candidate_id is required");
  if (!isEnum(value.evaluation_status, REGIONAL_FEASIBILITY_EVALUATION_STATUSES_V1)) issue(errors, `${path}.evaluation_status`, "invalid_evaluation_status", "unsupported evaluation status");
  if (!isEnum(value.guideline_applicability, REGIONAL_GUIDELINE_APPLICABILITY_STATUSES_V1)) issue(errors, `${path}.guideline_applicability`, "invalid_guideline_applicability", "unsupported guideline applicability");
  if (!isEnum(value.regional_feasibility, REGIONAL_FEASIBILITY_VALUES_V1)) issue(errors, `${path}.regional_feasibility`, "invalid_regional_feasibility", "unsupported regional feasibility value");
  if (!isEnum(value.evidence_conflict_status, REGIONAL_FEASIBILITY_CONFLICT_STATUSES_V1)) issue(errors, `${path}.evidence_conflict_status`, "invalid_conflict_status", "unsupported evidence conflict status");
  if (!isEnum(value.feasibility_requirement, REGIONAL_FEASIBILITY_REQUIREMENTS_V1)) issue(errors, `${path}.feasibility_requirement`, "invalid_feasibility_requirement", "unsupported feasibility requirement");
  validateStringArray(value.claim_ids, `${path}.claim_ids`, errors);
  validateStringArray(value.evidence_refs, `${path}.evidence_refs`, errors);

  if (!isDenseArray(value.resource_constraints)) {
    issue(errors, `${path}.resource_constraints`, "invalid_resource_constraints", "resource_constraints must be an array");
  } else {
    const identities = new Set<string>();
    value.resource_constraints.forEach((resource, index) => {
      validateResourceInto(resource, `${path}.resource_constraints[${index}]`, errors);
      if (isRecord(resource) && isEnum(resource.resource_type, REGIONAL_RESOURCE_TYPES_V1) && isNonEmptyString(resource.resource_code)) {
        const identity = resourceIdentity(resource as unknown as RegionalResourceConstraintV1);
        if (identities.has(identity)) issue(errors, `${path}.resource_constraints[${index}]`, "duplicate_resource_identity", "resource identities must be unique");
        identities.add(identity);
      }
    });
  }

  if (!isEnum(value.evaluation_status, REGIONAL_FEASIBILITY_EVALUATION_STATUSES_V1)
    || !isEnum(value.guideline_applicability, REGIONAL_GUIDELINE_APPLICABILITY_STATUSES_V1)
    || !isEnum(value.regional_feasibility, REGIONAL_FEASIBILITY_VALUES_V1)
    || !isEnum(value.evidence_conflict_status, REGIONAL_FEASIBILITY_CONFLICT_STATUSES_V1)
    || !isEnum(value.feasibility_requirement, REGIONAL_FEASIBILITY_REQUIREMENTS_V1)
    || !isDenseArray(value.claim_ids)
    || !isDenseArray(value.evidence_refs)
    || !isDenseArray(value.resource_constraints)) return;

  const assessment = value as unknown as RegionalFeasibilityAssessmentV1;
  if (assessment.evaluation_status === "not_applicable") {
    if (assessment.guideline_applicability !== "not_evaluated") issue(errors, `${path}.guideline_applicability`, "invalid_not_applicable_state", "candidate-out-of-scope assessments must use not_evaluated applicability");
    if (assessment.regional_feasibility !== "unknown") issue(errors, `${path}.regional_feasibility`, "invalid_not_applicable_state", "candidate-out-of-scope assessments must use unknown feasibility");
    if (assessment.evidence_conflict_status !== "none") issue(errors, `${path}.evidence_conflict_status`, "invalid_not_applicable_state", "candidate-out-of-scope assessments cannot carry conflicts");
    if (assessment.feasibility_requirement !== "regional_proxy_sufficient") issue(errors, `${path}.feasibility_requirement`, "invalid_not_applicable_state", "candidate-out-of-scope assessments must be proxy sufficient");
    if (assessment.claim_ids.length > 0 || assessment.evidence_refs.length > 0 || assessment.resource_constraints.length > 0) issue(errors, path, "invalid_not_applicable_authority", "candidate-out-of-scope assessments cannot carry claim, evidence, or resource authority");
    return;
  }

  if (assessment.evaluation_status === "not_evaluated") {
    if (assessment.guideline_applicability !== "not_evaluated" && assessment.guideline_applicability !== "uncertain") issue(errors, `${path}.guideline_applicability`, "invalid_not_evaluated_state", "not-evaluated assessments may only use not_evaluated or uncertain applicability");
    if (assessment.regional_feasibility !== "unknown") issue(errors, `${path}.regional_feasibility`, "invalid_not_evaluated_state", "not-evaluated assessments must use unknown feasibility");
    if (assessment.evidence_conflict_status !== "none") issue(errors, `${path}.evidence_conflict_status`, "invalid_not_evaluated_state", "not-evaluated assessments cannot carry conflicts");
    if (assessment.claim_ids.length > 0 || assessment.evidence_refs.length > 0 || assessment.resource_constraints.length > 0) issue(errors, path, "invalid_not_evaluated_authority", "not-evaluated assessments cannot carry decision-driving claim, evidence, or resource authority");
    return;
  }

  if (assessment.guideline_applicability === "not_evaluated") issue(errors, `${path}.guideline_applicability`, "invalid_evaluated_state", "evaluated assessments cannot use not_evaluated applicability");
  if (assessment.claim_ids.length === 0 || assessment.evidence_refs.length === 0) issue(errors, path, "evaluated_authority_required", "evaluated assessments require governed claim and evidence refs");
  if (assessment.guideline_applicability !== "applicable" && assessment.regional_feasibility !== "unknown") issue(errors, `${path}.regional_feasibility`, "invalid_applicability_feasibility", "non-applicable or uncertain guidelines require unknown feasibility");
  if (assessment.guideline_applicability === "not_applicable") {
    if (assessment.evidence_conflict_status !== "none") issue(errors, `${path}.evidence_conflict_status`, "invalid_guideline_not_applicable_state", "explicitly non-applicable guidelines cannot carry conflicts");
    if (assessment.resource_constraints.length > 0) issue(errors, `${path}.resource_constraints`, "invalid_guideline_not_applicable_state", "explicitly non-applicable guidelines cannot carry resources");
  }
  if (assessment.evidence_conflict_status === "unresolved" && assessment.regional_feasibility !== "unknown") issue(errors, `${path}.evidence_conflict_status`, "invalid_conflict_feasibility", "unresolved conflict requires unknown regional feasibility");
  if (requiredSiteAttestedResource(assessment) && assessment.feasibility_requirement !== "site_verification_required") issue(errors, `${path}.feasibility_requirement`, "required_resource_site_verification_required", "required site-attested resources force site verification");
}

export function validateRegionalResourceConstraintV1(value: unknown): RegionalFeasibilityValidationResultV1<RegionalResourceConstraintV1> {
  const errors: RegionalFeasibilityValidationIssueV1[] = [];
  validateResourceInto(value, "$", errors);
  return errors.length === 0 ? { ok: true, value: value as RegionalResourceConstraintV1 } : { ok: false, errors };
}

export function validateRegionalFeasibilityAssessmentV1(value: unknown): RegionalFeasibilityValidationResultV1<RegionalFeasibilityAssessmentV1> {
  const errors: RegionalFeasibilityValidationIssueV1[] = [];
  validateAssessmentInto(value, "$", errors);
  return errors.length === 0 ? { ok: true, value: value as RegionalFeasibilityAssessmentV1 } : { ok: false, errors };
}

export function validateRegionalFeasibilityContextV1(value: unknown): RegionalFeasibilityValidationResultV1<RegionalFeasibilityContextV1> {
  const errors: RegionalFeasibilityValidationIssueV1[] = [];
  if (!isRecord(value)) return { ok: false, errors: [{ path: "$", code: "expected_object", message: "regional feasibility context must be an object" }] };
  rejectUnknownKeys(value, CONTEXT_KEYS, "$", errors);
  if (value.schema_version !== REGIONAL_FEASIBILITY_CONTEXT_SCHEMA_VERSION_V1) issue(errors, "$.schema_version", "invalid_schema_version", "unsupported regional feasibility context schema");
  if (value.policy_version !== REGIONAL_FEASIBILITY_POLICY_VERSION_V1) issue(errors, "$.policy_version", "invalid_policy_version", "unsupported regional feasibility policy");
  if (value.access_scope !== REGIONAL_FEASIBILITY_ACCESS_SCOPE_V1) issue(errors, "$.access_scope", "invalid_access_scope", "regional context is limited to the regional guideline proxy scope");
  if (value.site_verification_status !== REGIONAL_FEASIBILITY_SITE_VERIFICATION_STATUS_V1) issue(errors, "$.site_verification_status", "invalid_site_verification_status", "regional context cannot claim site verification");
  if (value.objective_site_requirement !== "regional_proxy_sufficient" && value.objective_site_requirement !== "site_operational_verification_required") issue(errors, "$.objective_site_requirement", "invalid_objective_site_requirement", "unsupported objective site requirement");
  if (!isDenseArray(value.assessments)) {
    issue(errors, "$.assessments", "invalid_assessments", "assessments must be an array");
  } else {
    const candidateIds = new Set<string>();
    value.assessments.forEach((assessment, index) => {
      validateAssessmentInto(assessment, `$.assessments[${index}]`, errors);
      if (isRecord(assessment) && isNonEmptyString(assessment.candidate_id)) {
        if (candidateIds.has(assessment.candidate_id)) issue(errors, `$.assessments[${index}].candidate_id`, "duplicate_assessment_identity", "candidate assessment identities must be unique");
        candidateIds.add(assessment.candidate_id);
      }
    });

    if (value.objective_site_requirement === "site_operational_verification_required" || value.objective_site_requirement === "regional_proxy_sufficient") {
      for (const [index, candidateAssessment] of value.assessments.entries()) {
        const validated = validateRegionalFeasibilityAssessmentV1(candidateAssessment);
        if (!validated.ok || validated.value.evaluation_status === "not_applicable") continue;
        if (value.objective_site_requirement === "site_operational_verification_required" && validated.value.feasibility_requirement !== "site_verification_required") {
          issue(errors, `$.assessments[${index}].feasibility_requirement`, "objective_site_verification_required", "site-operational objectives force site verification for every in-scope assessment");
        }
        if (value.objective_site_requirement === "regional_proxy_sufficient"
          && validated.value.feasibility_requirement === "site_verification_required"
          && !requiredSiteAttestedResource(validated.value)) {
          issue(errors, `$.assessments[${index}].feasibility_requirement`, "unsupported_site_verification_requirement", "without a site-operational objective, only a required site-attested resource may force site verification");
        }
      }
    }
  }
  return errors.length === 0 ? { ok: true, value: value as unknown as RegionalFeasibilityContextV1 } : { ok: false, errors };
}

function validateClaimInto(value: unknown, path: string, errors: RegionalFeasibilityValidationIssueV1[]): void {
  if (!isRecord(value)) {
    issue(errors, path, "expected_object", "regional guideline feasibility claim must be an object");
    return;
  }
  rejectUnknownKeys(value, CLAIM_KEYS, path, errors);
  if (value.schema_version !== REGIONAL_GUIDELINE_FEASIBILITY_CLAIM_SCHEMA_VERSION_V1) issue(errors, `${path}.schema_version`, "invalid_schema_version", "unsupported claim schema");
  for (const key of ["claim_id", "intervention_code", "region", "source_org", "source_version"] as const) {
    if (!isNonEmptyString(value[key])) issue(errors, `${path}.${key}`, "invalid_string", `${key} is required`);
  }
  if (!isEnum(value.applicability_status, ["applicable", "not_applicable", "uncertain"] as const)) issue(errors, `${path}.applicability_status`, "invalid_applicability_status", "unsupported claim applicability");
  if (!isEnum(value.regional_accessibility_signal, ["regionally_favorable", "regionally_limited", "not_stated", "unknown"] as const)) issue(errors, `${path}.regional_accessibility_signal`, "invalid_accessibility_signal", "unsupported regional accessibility signal");
  if (value.representation !== "structured" && value.representation !== "hybrid") issue(errors, `${path}.representation`, "ineligible_representation", "only structured or hybrid claims are eligible");
  if (value.evidence_role !== "feasibility_constraint") issue(errors, `${path}.evidence_role`, "ineligible_evidence_role", "only feasibility_constraint claims are eligible");
  if (value.validity !== "active") issue(errors, `${path}.validity`, "ineligible_validity", "only active claims are eligible");
  if (!isStrictRfc3339UtcV1(value.as_of)) issue(errors, `${path}.as_of`, "invalid_as_of", "as_of must be a valid RFC3339 UTC calendar timestamp");
  if (!isStrictRfc3339UtcV1(value.expires_at)) issue(errors, `${path}.expires_at`, "invalid_expires_at", "expires_at must be a valid RFC3339 UTC calendar timestamp");
  if (isStrictRfc3339UtcV1(value.as_of) && isStrictRfc3339UtcV1(value.expires_at) && compareStrictRfc3339UtcV1(value.as_of, value.expires_at) >= 0) issue(errors, path, "invalid_validity_window", "as_of must precede expires_at");
  validateStringArray(value.evidence_refs, `${path}.evidence_refs`, errors, { nonEmpty: true });
  if (!isDenseArray(value.allowed_uses) || !value.allowed_uses.every((item) => isEnum(item, REGIONAL_GUIDELINE_CLAIM_ALLOWED_USES_V1))) issue(errors, `${path}.allowed_uses`, "invalid_allowed_uses", "allowed_uses must be a dense array containing only supported values");
  if (!isDenseArray(value.resource_constraints)) issue(errors, `${path}.resource_constraints`, "invalid_resource_constraints", "resource_constraints must be a dense array");
  else {
    const identities = new Set<string>();
    value.resource_constraints.forEach((resource, index) => {
      validateResourceInto(resource, `${path}.resource_constraints[${index}]`, errors);
      if (isRecord(resource) && isEnum(resource.resource_type, REGIONAL_RESOURCE_TYPES_V1) && isNonEmptyString(resource.resource_code)) {
        const identity = resourceIdentity(resource as unknown as RegionalResourceConstraintV1);
        if (identities.has(identity)) issue(errors, `${path}.resource_constraints[${index}]`, "duplicate_resource_identity", "resource identities must be unique");
        identities.add(identity);
      }
    });
  }
  if ("recommendation_grade" in value && value.recommendation_grade !== undefined && !isNonEmptyString(value.recommendation_grade)) issue(errors, `${path}.recommendation_grade`, "invalid_recommendation_grade", "recommendation_grade must be non-empty when present");
  if ("guideline_reported_reimbursement_signal" in value && value.guideline_reported_reimbursement_signal !== undefined
    && !isEnum(value.guideline_reported_reimbursement_signal, ["reported_included", "reported_limited", "not_reported"] as const)) issue(errors, `${path}.guideline_reported_reimbursement_signal`, "invalid_reimbursement_signal", "unsupported audit-only reimbursement signal");
}

export function validateRegionalGuidelineFeasibilityClaimV1(value: unknown): RegionalFeasibilityValidationResultV1<RegionalGuidelineFeasibilityClaimV1> {
  const errors: RegionalFeasibilityValidationIssueV1[] = [];
  validateClaimInto(value, "$", errors);
  return errors.length === 0 ? { ok: true, value: value as RegionalGuidelineFeasibilityClaimV1 } : { ok: false, errors };
}

export function validateRegionalGuidelineFeasibilityClaimAuthorityV1(
  value: unknown,
  authority: RegionalGuidelineFeasibilityClaimAuthorityV1,
): RegionalFeasibilityValidationResultV1<RegionalGuidelineFeasibilityClaimV1> {
  const validated = validateRegionalGuidelineFeasibilityClaimV1(value);
  if (!validated.ok) return validated;
  const errors: RegionalFeasibilityValidationIssueV1[] = [];
  const trustedNow = authority.trusted_now instanceof Date
    ? Number.isFinite(authority.trusted_now.getTime()) ? BigInt(authority.trusted_now.getTime()) * 1_000_000n : undefined
    : isStrictRfc3339UtcV1(authority.trusted_now) ? strictRfc3339UtcEpochNanosecondsV1(authority.trusted_now) : undefined;
  if (trustedNow === undefined) issue(errors, "$.authority.trusted_now", "invalid_trusted_now", "trusted_now must be a valid timestamp");
  else {
    const asOf = strictRfc3339UtcEpochNanosecondsV1(validated.value.as_of)!;
    const expiresAt = strictRfc3339UtcEpochNanosecondsV1(validated.value.expires_at)!;
    if (asOf > trustedNow) issue(errors, "$.as_of", "future_claim", "future-dated claims cannot drive an assessment");
    if (trustedNow >= expiresAt) issue(errors, "$.expires_at", "stale_claim", "expired claims cannot drive an assessment");
  }
  if (validated.value.region !== authority.treatment_region && validated.value.region !== authority.practice_region) issue(errors, "$.region", "region_mismatch", "claim region must match treatment or practice region");
  if (!validated.value.allowed_uses.includes("safety_check") && !validated.value.allowed_uses.includes("feasibility_review")) issue(errors, "$.allowed_uses", "decision_use_not_allowed", "claim must explicitly allow safety_check or feasibility_review");
  return errors.length === 0 ? validated : { ok: false, errors };
}

function canonicalScalarRefs(values: readonly string[]): string[] {
  assertDenseArray(values, "scalar_refs");
  return [...new Set(values)].sort();
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function canonicalizeRegionalResourceConstraintV1(resource: RegionalResourceConstraintV1): RegionalResourceConstraintV1 {
  return {
    resource_type: resource.resource_type,
    resource_code: resource.resource_code,
    requirement: resource.requirement,
    site_attestation_required: resource.site_attestation_required,
    evidence_refs: canonicalScalarRefs(resource.evidence_refs),
    ...(resource.description === undefined ? {} : { description: resource.description }),
  };
}

function canonicalizeResources(resources: readonly RegionalResourceConstraintV1[]): RegionalResourceConstraintV1[] {
  assertDenseArray(resources, "resource_constraints");
  const identities = new Set<string>();
  const canonical = resources.map((resource) => {
    const identity = resourceIdentity(resource);
    if (identities.has(identity)) throw new Error(`duplicate_resource_identity:${identity}`);
    identities.add(identity);
    return canonicalizeRegionalResourceConstraintV1(resource);
  });
  return canonical.sort((left, right) => compareCodeUnits(resourceIdentity(left), resourceIdentity(right)));
}

export function canonicalizeRegionalFeasibilityAssessmentV1(assessment: RegionalFeasibilityAssessmentV1): RegionalFeasibilityAssessmentV1 {
  return {
    candidate_id: assessment.candidate_id,
    evaluation_status: assessment.evaluation_status,
    guideline_applicability: assessment.guideline_applicability,
    regional_feasibility: assessment.regional_feasibility,
    evidence_conflict_status: assessment.evidence_conflict_status,
    feasibility_requirement: assessment.feasibility_requirement,
    claim_ids: canonicalScalarRefs(assessment.claim_ids),
    evidence_refs: canonicalScalarRefs(assessment.evidence_refs),
    resource_constraints: canonicalizeResources(assessment.resource_constraints),
  };
}

export function canonicalizeRegionalFeasibilityAssessmentsV1(assessments: readonly RegionalFeasibilityAssessmentV1[]): RegionalFeasibilityAssessmentV1[] {
  assertDenseArray(assessments, "assessments");
  const candidateIds = new Set<string>();
  const canonical = assessments.map((assessment) => {
    if (candidateIds.has(assessment.candidate_id)) throw new Error(`duplicate_assessment_identity:${assessment.candidate_id}`);
    candidateIds.add(assessment.candidate_id);
    return canonicalizeRegionalFeasibilityAssessmentV1(assessment);
  });
  return canonical.sort((left, right) => compareCodeUnits(left.candidate_id, right.candidate_id));
}

export function canonicalizeRegionalFeasibilityContextV1(context: RegionalFeasibilityContextV1): RegionalFeasibilityContextV1 {
  return {
    schema_version: context.schema_version,
    policy_version: context.policy_version,
    access_scope: context.access_scope,
    site_verification_status: context.site_verification_status,
    objective_site_requirement: context.objective_site_requirement,
    assessments: canonicalizeRegionalFeasibilityAssessmentsV1(context.assessments),
  };
}

export function canonicalizeRegionalGuidelineFeasibilityClaimV1(claim: RegionalGuidelineFeasibilityClaimV1): RegionalGuidelineFeasibilityClaimV1 {
  assertDenseArray(claim.allowed_uses, "allowed_uses");
  const useOrder = new Map(REGIONAL_GUIDELINE_CLAIM_ALLOWED_USES_V1.map((value, index) => [value, index]));
  return {
    schema_version: claim.schema_version,
    claim_id: claim.claim_id,
    intervention_code: claim.intervention_code,
    region: claim.region,
    applicability_status: claim.applicability_status,
    regional_accessibility_signal: claim.regional_accessibility_signal,
    ...(claim.recommendation_grade === undefined ? {} : { recommendation_grade: claim.recommendation_grade }),
    resource_constraints: canonicalizeResources(claim.resource_constraints),
    evidence_refs: canonicalScalarRefs(claim.evidence_refs),
    source_org: claim.source_org,
    source_version: claim.source_version,
    representation: claim.representation,
    evidence_role: claim.evidence_role,
    allowed_uses: [...new Set(claim.allowed_uses)].sort((left, right) => (useOrder.get(left) ?? 0) - (useOrder.get(right) ?? 0)),
    validity: claim.validity,
    as_of: claim.as_of,
    expires_at: claim.expires_at,
    ...(claim.guideline_reported_reimbursement_signal === undefined ? {} : { guideline_reported_reimbursement_signal: claim.guideline_reported_reimbursement_signal }),
  };
}
