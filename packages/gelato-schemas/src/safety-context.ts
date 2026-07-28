import {
  ONCOLOOP_PREF_SHA256_DIGEST_PATTERN_V1,
  canonicalizeJsonV1,
  sha256DigestCanonicalJsonV1,
} from "./canonical-json.ts";
import { validatePlannerRunBindingV1, type PlannerRunBindingV1 } from "./planner-contract.ts";
import {
  canonicalizeRegionalFeasibilityAssessmentV1,
  canonicalizeRegionalFeasibilityAssessmentsV1,
  canonicalizeRegionalFeasibilityContextV1,
  compareStrictRfc3339UtcV1,
  isStrictRfc3339UtcV1,
  validateRegionalFeasibilityContextV1,
  type RegionalFeasibilityAssessmentV1,
  type RegionalFeasibilityContextV1,
} from "./regional-feasibility.ts";

export const SAFETY_CONTEXT_SCHEMA_VERSION_V1 = "safety_context.v1" as const;
export const SAFETY_CONTEXT_ID_MAX_LENGTH_V1 = 192 as const;
export const SAFETY_CONTEXT_REF_MAX_LENGTH_V1 = 240 as const;

const SAFETY_CONTEXT_ID_PATTERN_V1 = /^(?!.*\.\.)[A-Za-z0-9_.:-]+(?:\/[A-Za-z0-9_.:-]+)*$/;
const SAFETY_CONTEXT_REF_PATTERN_V1 = /^safety_context\/(?!.*\.\.)(?:[A-Za-z0-9_.:-]+\/)+[0-9a-f]{32}$/;

export const SAFETY_CONTEXT_DIGEST_DOMAIN_V1 = {
  namespace: "oncoloop.safety_context",
  version: 1,
} as const;
export const REGIONAL_FEASIBILITY_ASSESSMENT_DIGEST_DOMAIN_V1 = {
  namespace: "oncoloop.regional_feasibility.assessment",
  version: 1,
} as const;
export const REGIONAL_FEASIBILITY_ASSESSMENTS_DIGEST_DOMAIN_V1 = {
  namespace: "oncoloop.regional_feasibility.assessments",
  version: 1,
} as const;

export interface SafetyContextBindingV1 {
  readonly source_candidate_package_id: string;
  readonly source_candidate_package_digest: string;
  readonly snapshot_digest: string;
  readonly evidence_bundle_digest: string;
  readonly planner_context_digest: string;
  readonly objective_digest: string;
  readonly treatment_region: string;
  readonly practice_region: string;
}

export interface SafetyContextArtifactV1 {
  readonly schema_version: typeof SAFETY_CONTEXT_SCHEMA_VERSION_V1;
  readonly context_id: string;
  readonly context_digest: string;
  readonly binding: SafetyContextBindingV1;
  readonly regional_feasibility?: RegionalFeasibilityContextV1;
  readonly as_of: string;
  readonly expires_at: string;
}

export type SafetyContextDigestInputV1 = Omit<SafetyContextArtifactV1, "context_digest">;

export interface TrustedSafetyContextResolverArgsV1 {
  readonly safety_context_ref: string;
  readonly binding: PlannerRunBindingV1;
  readonly source_candidate_package_id: string;
  readonly source_candidate_package_digest: string;
  readonly planner_context_digest: string;
}

export type TrustedSafetyContextResolutionV1 =
  | { readonly status: "resolved"; readonly artifact: unknown }
  | { readonly status: "rejected"; readonly reason_code: "integrity_rejected" | "binding_rejected" }
  | { readonly status: "unavailable"; readonly reason_code: "not_found" | "store_unavailable" | "transient_failure" };

export type TrustedSafetyContextResolverV1 = (
  input: TrustedSafetyContextResolverArgsV1,
) => Promise<TrustedSafetyContextResolutionV1> | TrustedSafetyContextResolutionV1;

export interface SafetyContextValidationIssueV1 {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export type SafetyContextValidationResultV1<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly SafetyContextValidationIssueV1[] };

const BINDING_KEYS = [
  "source_candidate_package_id",
  "source_candidate_package_digest",
  "snapshot_digest",
  "evidence_bundle_digest",
  "planner_context_digest",
  "objective_digest",
  "treatment_region",
  "practice_region",
] as const;
const ARTIFACT_KEYS = ["schema_version", "context_id", "context_digest", "binding", "regional_feasibility", "as_of", "expires_at"] as const;
const RESOLVER_ARGS_KEYS = ["safety_context_ref", "binding", "source_candidate_package_id", "source_candidate_package_digest", "planner_context_digest"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptySafeString(value: unknown): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.length <= 240
    && value.trim() === value
    && /^(?!.*\.\.)[A-Za-z0-9_.:/-]+$/.test(value);
}

export function isSafetyContextIdV1(value: unknown): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.length <= SAFETY_CONTEXT_ID_MAX_LENGTH_V1
    && SAFETY_CONTEXT_ID_PATTERN_V1.test(value);
}

export function isSafetyContextRefV1(value: unknown): value is string {
  return typeof value === "string"
    && value.length <= SAFETY_CONTEXT_REF_MAX_LENGTH_V1
    && SAFETY_CONTEXT_REF_PATTERN_V1.test(value);
}

function isDigest(value: unknown): value is string {
  return typeof value === "string" && ONCOLOOP_PREF_SHA256_DIGEST_PATTERN_V1.test(value);
}

function issue(errors: SafetyContextValidationIssueV1[], path: string, code: string, message: string): void {
  errors.push({ path, code, message });
}

function rejectUnknownKeys(value: Record<string, unknown>, allowed: readonly string[], path: string, errors: SafetyContextValidationIssueV1[]): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) issue(errors, `${path}.${key}`, "unknown_key", `${key} is not allowed`);
  }
}

function validateBindingInto(value: unknown, path: string, errors: SafetyContextValidationIssueV1[]): void {
  if (!isRecord(value)) {
    issue(errors, path, "expected_object", "safety context binding must be an object");
    return;
  }
  rejectUnknownKeys(value, BINDING_KEYS, path, errors);
  for (const key of BINDING_KEYS) {
    if (key.endsWith("_digest")) {
      if (!isDigest(value[key])) issue(errors, `${path}.${key}`, "invalid_digest", `${key} must be sha256:<64 lowercase hex chars>`);
    } else if (!isNonEmptySafeString(value[key])) issue(errors, `${path}.${key}`, "invalid_string", `${key} is required`);
  }
}

export function canonicalizeSafetyContextPayloadV1(payload: SafetyContextDigestInputV1): SafetyContextDigestInputV1 {
  return {
    schema_version: payload.schema_version,
    context_id: payload.context_id,
    binding: {
      source_candidate_package_id: payload.binding.source_candidate_package_id,
      source_candidate_package_digest: payload.binding.source_candidate_package_digest,
      snapshot_digest: payload.binding.snapshot_digest,
      evidence_bundle_digest: payload.binding.evidence_bundle_digest,
      planner_context_digest: payload.binding.planner_context_digest,
      objective_digest: payload.binding.objective_digest,
      treatment_region: payload.binding.treatment_region,
      practice_region: payload.binding.practice_region,
    },
    ...(payload.regional_feasibility === undefined ? {} : { regional_feasibility: canonicalizeRegionalFeasibilityContextV1(payload.regional_feasibility) }),
    as_of: payload.as_of,
    expires_at: payload.expires_at,
  };
}

export function computeSafetyContextDigestV1(payload: SafetyContextDigestInputV1): string {
  return sha256DigestCanonicalJsonV1({
    digest_domain: SAFETY_CONTEXT_DIGEST_DOMAIN_V1,
    safety_context: canonicalizeSafetyContextPayloadV1(payload),
  });
}

export function computeRegionalFeasibilityAssessmentDigestV1(assessment: RegionalFeasibilityAssessmentV1): string {
  return sha256DigestCanonicalJsonV1({
    digest_domain: REGIONAL_FEASIBILITY_ASSESSMENT_DIGEST_DOMAIN_V1,
    assessment: canonicalizeRegionalFeasibilityAssessmentV1(assessment),
  });
}

export function computeRegionalFeasibilityAssessmentsDigestV1(assessments: readonly RegionalFeasibilityAssessmentV1[]): string {
  return sha256DigestCanonicalJsonV1({
    digest_domain: REGIONAL_FEASIBILITY_ASSESSMENTS_DIGEST_DOMAIN_V1,
    assessments: canonicalizeRegionalFeasibilityAssessmentsV1(assessments),
  });
}

export function validateSafetyContextArtifactV1(value: unknown): SafetyContextValidationResultV1<SafetyContextArtifactV1> {
  const errors: SafetyContextValidationIssueV1[] = [];
  if (!isRecord(value)) return { ok: false, errors: [{ path: "$", code: "expected_object", message: "safety context artifact must be an object" }] };
  rejectUnknownKeys(value, ARTIFACT_KEYS, "$", errors);
  if (value.schema_version !== SAFETY_CONTEXT_SCHEMA_VERSION_V1) issue(errors, "$.schema_version", "invalid_schema_version", "unsupported safety context schema");
  if (!isSafetyContextIdV1(value.context_id)) issue(errors, "$.context_id", "invalid_context_id", "context_id must contain safe non-empty path segments and be at most 192 characters");
  if (!isDigest(value.context_digest)) issue(errors, "$.context_digest", "invalid_context_digest", "context_digest must be sha256:<64 lowercase hex chars>");
  validateBindingInto(value.binding, "$.binding", errors);
  if ("regional_feasibility" in value && value.regional_feasibility !== undefined) {
    const regional = validateRegionalFeasibilityContextV1(value.regional_feasibility);
    if (!regional.ok) errors.push(...regional.errors.map((error) => ({ ...error, path: `$.regional_feasibility${error.path.slice(1)}` })));
  }
  if (!isStrictRfc3339UtcV1(value.as_of)) issue(errors, "$.as_of", "invalid_as_of", "as_of must be a valid RFC3339 UTC calendar timestamp");
  if (!isStrictRfc3339UtcV1(value.expires_at)) issue(errors, "$.expires_at", "invalid_expires_at", "expires_at must be a valid RFC3339 UTC calendar timestamp");
  if (isStrictRfc3339UtcV1(value.as_of) && isStrictRfc3339UtcV1(value.expires_at) && compareStrictRfc3339UtcV1(value.as_of, value.expires_at) >= 0) issue(errors, "$", "invalid_validity_window", "as_of must precede expires_at");

  if (errors.length === 0) {
    try {
      const { context_digest: _contextDigest, ...payload } = value as unknown as SafetyContextArtifactV1;
      if (computeSafetyContextDigestV1(payload) !== value.context_digest) issue(errors, "$.context_digest", "context_digest_mismatch", "context_digest does not match the canonical context payload");
    } catch {
      issue(errors, "$", "context_canonicalization_failed", "safety context payload could not be canonicalized");
    }
  }
  return errors.length === 0 ? { ok: true, value: value as unknown as SafetyContextArtifactV1 } : { ok: false, errors };
}

export function validateCanonicalSafetyContextArtifactV1(value: unknown): SafetyContextValidationResultV1<SafetyContextArtifactV1> {
  const validated = validateSafetyContextArtifactV1(value);
  if (!validated.ok) return validated;
  const { context_digest, ...payload } = validated.value;
  const canonicalPayload = canonicalizeSafetyContextPayloadV1(payload);
  const canonicalArtifact: SafetyContextArtifactV1 = {
    schema_version: canonicalPayload.schema_version,
    context_id: canonicalPayload.context_id,
    context_digest,
    binding: canonicalPayload.binding,
    ...(canonicalPayload.regional_feasibility === undefined ? {} : { regional_feasibility: canonicalPayload.regional_feasibility }),
    as_of: canonicalPayload.as_of,
    expires_at: canonicalPayload.expires_at,
  };
  if (canonicalizeJsonV1(value) !== canonicalizeJsonV1(canonicalArtifact)) {
    return { ok: false, errors: [{ path: "$", code: "noncanonical_safety_context", message: "stored safety context must already equal its canonical representation" }] };
  }
  return { ok: true, value: canonicalArtifact };
}

export function deriveSafetyContextRefV1(artifact: SafetyContextArtifactV1): string {
  const validated = validateCanonicalSafetyContextArtifactV1(artifact);
  if (!validated.ok) throw new Error("safety_context_artifact_invalid");
  const ref = `safety_context/${validated.value.context_id}/${validated.value.context_digest.slice(7, 39)}`;
  if (!isSafetyContextRefV1(ref)) throw new Error("safety_context_ref_invalid");
  return ref;
}

export function validateTrustedSafetyContextResolverArgsV1(value: unknown): SafetyContextValidationResultV1<TrustedSafetyContextResolverArgsV1> {
  const errors: SafetyContextValidationIssueV1[] = [];
  if (!isRecord(value)) return { ok: false, errors: [{ path: "$", code: "expected_object", message: "resolver args must be an object" }] };
  rejectUnknownKeys(value, RESOLVER_ARGS_KEYS, "$", errors);
  if (!isNonEmptySafeString(value.safety_context_ref)) issue(errors, "$.safety_context_ref", "invalid_safety_context_ref", "safety_context_ref must be an opaque safe ref");
  if (!isNonEmptySafeString(value.source_candidate_package_id)) issue(errors, "$.source_candidate_package_id", "invalid_source_candidate_package_id", "source candidate package id is required");
  if (!isDigest(value.source_candidate_package_digest)) issue(errors, "$.source_candidate_package_digest", "invalid_source_candidate_package_digest", "source candidate package digest is invalid");
  if (!isDigest(value.planner_context_digest)) issue(errors, "$.planner_context_digest", "invalid_planner_context_digest", "planner context digest is invalid");
  const binding = validatePlannerRunBindingV1(value.binding);
  if (!binding.ok) errors.push(...binding.errors.map((error) => ({ ...error, path: `$.binding${error.path.slice(1)}` })));
  if (errors.length > 0 || !binding.ok) return { ok: false, errors };
  return {
    ok: true,
    value: {
      safety_context_ref: value.safety_context_ref as string,
      binding: binding.value,
      source_candidate_package_id: value.source_candidate_package_id as string,
      source_candidate_package_digest: value.source_candidate_package_digest as string,
      planner_context_digest: value.planner_context_digest as string,
    },
  };
}

export function validateTrustedSafetyContextResolutionV1(value: unknown): SafetyContextValidationResultV1<TrustedSafetyContextResolutionV1> {
  if (!isRecord(value)) return { ok: false, errors: [{ path: "$", code: "expected_object", message: "resolver result must be an object" }] };
  if (value.status === "resolved") {
    const errors: SafetyContextValidationIssueV1[] = [];
    rejectUnknownKeys(value, ["status", "artifact"], "$", errors);
    if (!("artifact" in value) || value.artifact === undefined) issue(errors, "$.artifact", "missing_artifact", "resolved result requires an artifact");
    return errors.length === 0 ? { ok: true, value: { status: "resolved", artifact: value.artifact } } : { ok: false, errors };
  }
  if (value.status === "unavailable") {
    const errors: SafetyContextValidationIssueV1[] = [];
    rejectUnknownKeys(value, ["status", "reason_code"], "$", errors);
    if (value.reason_code !== "not_found" && value.reason_code !== "store_unavailable" && value.reason_code !== "transient_failure") issue(errors, "$.reason_code", "invalid_unavailable_reason", "unsupported unavailable reason code");
    return errors.length === 0 ? { ok: true, value: value as unknown as TrustedSafetyContextResolutionV1 } : { ok: false, errors };
  }
  if (value.status === "rejected") {
    const errors: SafetyContextValidationIssueV1[] = [];
    rejectUnknownKeys(value, ["status", "reason_code"], "$", errors);
    if (value.reason_code !== "integrity_rejected" && value.reason_code !== "binding_rejected") issue(errors, "$.reason_code", "invalid_rejected_reason", "unsupported rejected reason code");
    return errors.length === 0 ? { ok: true, value: value as unknown as TrustedSafetyContextResolutionV1 } : { ok: false, errors };
  }
  return { ok: false, errors: [{ path: "$.status", code: "invalid_resolution_status", message: "resolver status must be resolved, rejected, or unavailable" }] };
}
