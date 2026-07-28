import {
  GOVERNED_CLAIM_MATCH_RESULT_SCHEMA_VERSION_V1,
  canonicalizeJsonV1,
  sha256DigestCanonicalJsonV1,
  sortSetLikeArrayV1,
  validateGovernedClaimMatchResultV1,
  validatePlannerContextV1,
  type ClinicalPredicateV1,
  type GovernedClaimMatchEntryV1,
  type GovernedClaimMatchResultV1,
  type GovernedClaimMatchStatusV1,
  type GovernedClinicalClaimV1,
  type PatientPredicateEvidenceV1,
  type PlannerContextSourcePartitionV1,
  type PlannerContextV1,
  type PlannerRunBindingV1,
} from "@gelato/schemas";
import { computePlannerContextDigestV1 } from "./planner-context.ts";

export interface CanonicalGovernedClaimMatchInput {
  context: PlannerContextV1;
  binding: PlannerRunBindingV1;
  generated_from: GovernedClaimMatchResultV1["generated_from"];
  additional_reason_codes?: readonly string[];
}

function normalized(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function bindingEquals(left: PlannerRunBindingV1, right: PlannerRunBindingV1): boolean {
  return canonicalizeJsonV1(left) === canonicalizeJsonV1(right);
}

function predicateLabel(predicate: ClinicalPredicateV1): string {
  if (predicate.kind === "biomarker_equals") return `biomarker_equals:${predicate.biomarker_code}=${predicate.expected_value}`;
  if (predicate.kind === "stage_in") return `stage_in:${predicate.allowed_stages.join("|")}`;
  return `organ_function_threshold:${predicate.measurement_code}${predicate.operator}${predicate.value}${predicate.unit}`;
}

function compareThreshold(actual: number, operator: ClinicalPredicateV1 & { kind: "organ_function_threshold" }): boolean {
  if (operator.operator === ">=") return actual >= operator.value;
  if (operator.operator === ">") return actual > operator.value;
  if (operator.operator === "<=") return actual <= operator.value;
  return actual < operator.value;
}

function roundClinicalValue(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

const UNKNOWN_UNIT_VALUES = new Set(["", "unknown", "unk", "n/a", "na", "not available"]);

function normalizedMeasurementCode(value: unknown): string {
  return normalized(value).replace(/[\s_-]+/g, "");
}

function normalizeMeasurementUnit(value: unknown): string | undefined {
  const raw = String(value ?? "").trim();
  const folded = raw
    .replace(/μ/g, "µ")
    .replace(/\s+/g, " ")
    .toLowerCase();
  if (UNKNOWN_UNIT_VALUES.has(folded)) return undefined;
  const compact = folded.replace(/\s+/g, "");
  if (["mg/dl", "mgperdl", "milligram/deciliter", "milligrams/deciliter"].includes(compact)) return "mg/dL";
  if (["µmol/l", "umol/l", "micromol/l", "micromole/l", "micromoles/l"].includes(compact)) return "µmol/L";
  if (["iu/l", "u/l", "unit/l", "units/l"].includes(compact)) return "IU/L";
  if (["ml/min/1.73m2", "ml/min/1.73m^2", "ml/min/1.73m²"].includes(compact)) return "mL/min/1.73m2";
  return undefined;
}

type ComparableOrganFunctionValue =
  | { readonly kind: "comparable"; readonly valueInThresholdUnit: number }
  | { readonly kind: "missing_unit" }
  | { readonly kind: "incompatible_unit" };

const ORGAN_FUNCTION_UNIT_CONVERSIONS: readonly {
  readonly measurementCode: string;
  readonly fromUnit: string;
  readonly toUnit: string;
  readonly convert: (value: number) => number;
}[] = [
  // Mayo Clinic Laboratories SI guidance lists creatinine mg/dL × 0.0884 = mmol/L,
  // equivalent to mg/dL × 88.4 = µmol/L. Keep this private registry
  // measurement-specific; do not broaden it without source notes and regression tests.
  { measurementCode: "creatinine", fromUnit: "mg/dL", toUnit: "µmol/L", convert: (value) => value * 88.4 },
  { measurementCode: "creatinine", fromUnit: "µmol/L", toUnit: "mg/dL", convert: (value) => value / 88.4 },
];

function convertOrganFunctionValue(measurementCode: string, value: number, fromUnit: string, toUnit: string): number | undefined {
  const conversion = ORGAN_FUNCTION_UNIT_CONVERSIONS.find((item) => item.measurementCode === measurementCode && item.fromUnit === fromUnit && item.toUnit === toUnit);
  return conversion ? roundClinicalValue(conversion.convert(value)) : undefined;
}

function comparableOrganFunctionValue(
  candidate: ClinicalPredicateV1 & { kind: "organ_function_threshold" },
  threshold: ClinicalPredicateV1 & { kind: "organ_function_threshold" },
): ComparableOrganFunctionValue {
  const candidateUnit = normalizeMeasurementUnit(candidate.unit);
  const thresholdUnit = normalizeMeasurementUnit(threshold.unit);
  if (!candidateUnit || !thresholdUnit) return { kind: "missing_unit" };
  if (candidateUnit === thresholdUnit) return { kind: "comparable", valueInThresholdUnit: candidate.value };

  const measurementCode = normalizedMeasurementCode(threshold.measurement_code);
  const converted = convertOrganFunctionValue(measurementCode, candidate.value, candidateUnit, thresholdUnit);
  if (converted !== undefined) return { kind: "comparable", valueInThresholdUnit: converted };

  return { kind: "incompatible_unit" };
}

type PredicateEvaluation = { satisfied: boolean; missing?: string; conflict?: string; patientRefs: string[]; label: string };

function evaluatePredicate(predicate: ClinicalPredicateV1, patientPredicates: readonly PatientPredicateEvidenceV1[]): PredicateEvaluation {
  const label = predicateLabel(predicate);
  if (predicate.kind === "biomarker_equals") {
    const sameCode = patientPredicates.filter((candidate) => candidate.predicate.kind === "biomarker_equals" && normalized(candidate.predicate.biomarker_code) === normalized(predicate.biomarker_code));
    const satisfiedSameCode = sameCode.filter((candidate) => candidate.status === "satisfied" && candidate.predicate.kind === "biomarker_equals");
    const satisfiedValues = new Set(
      satisfiedSameCode.map((candidate) => normalized((candidate.predicate as ClinicalPredicateV1 & { kind: "biomarker_equals" }).expected_value)),
    );
    const hasNonSatisfiedEvidence = sameCode.some((candidate) => candidate.status !== "satisfied");
    if (satisfiedValues.size > 1 || hasNonSatisfiedEvidence) return { satisfied: false, conflict: label, patientRefs: sortSetLikeArrayV1(sameCode.flatMap((candidate) => [...candidate.patient_evidence_refs])), label };
    const exact = satisfiedSameCode.find((candidate) => candidate.predicate.kind === "biomarker_equals" && normalized(candidate.predicate.expected_value) === normalized(predicate.expected_value));
    if (exact) return { satisfied: true, patientRefs: [...exact.patient_evidence_refs], label };
    if (sameCode.length > 0) return { satisfied: false, conflict: label, patientRefs: sortSetLikeArrayV1(sameCode.flatMap((candidate) => [...candidate.patient_evidence_refs])), label };
    return { satisfied: false, missing: label, patientRefs: [], label };
  }
  if (predicate.kind === "stage_in") {
    const stages = patientPredicates.filter((candidate) => candidate.predicate.kind === "stage_in");
    for (const candidate of stages) {
      if (candidate.predicate.kind !== "stage_in" || candidate.status !== "satisfied") continue;
      const intersects = candidate.predicate.allowed_stages.some((stage) => predicate.allowed_stages.map(normalized).includes(normalized(stage)));
      if (intersects) return { satisfied: true, patientRefs: [...candidate.patient_evidence_refs], label };
    }
    if (stages.length > 0) return { satisfied: false, conflict: label, patientRefs: sortSetLikeArrayV1(stages.flatMap((candidate) => [...candidate.patient_evidence_refs])), label };
    return { satisfied: false, missing: label, patientRefs: [], label };
  }
  const measurements = patientPredicates.filter((candidate) => candidate.predicate.kind === "organ_function_threshold" && normalized(candidate.predicate.measurement_code) === normalized(predicate.measurement_code));
  let hasConflictEvidence = false;
  let hasMissingUnitEvidence = false;
  let satisfyingRefs: string[] | undefined;
  for (const candidate of measurements) {
    if (candidate.predicate.kind !== "organ_function_threshold") continue;
    const comparable = comparableOrganFunctionValue(candidate.predicate, predicate);
    if (comparable.kind === "missing_unit") {
      hasMissingUnitEvidence = true;
      continue;
    }
    if (candidate.status !== "satisfied") {
      hasConflictEvidence = true;
      continue;
    }
    if (comparable.kind === "comparable") {
      if (compareThreshold(comparable.valueInThresholdUnit, predicate)) satisfyingRefs = [...(satisfyingRefs ?? []), ...candidate.patient_evidence_refs];
      else hasConflictEvidence = true;
      continue;
    }
    hasConflictEvidence = true;
  }
  if (hasConflictEvidence) return { satisfied: false, conflict: label, patientRefs: sortSetLikeArrayV1(measurements.flatMap((candidate) => [...candidate.patient_evidence_refs])), label };
  if (satisfyingRefs) return { satisfied: true, patientRefs: sortSetLikeArrayV1(satisfyingRefs), label };
  if (measurements.length > 0 || hasMissingUnitEvidence) return { satisfied: false, missing: label, patientRefs: sortSetLikeArrayV1(measurements.flatMap((candidate) => [...candidate.patient_evidence_refs])), label };
  return { satisfied: false, missing: label, patientRefs: [], label };
}

function claimIsReferenceOnly(claim: GovernedClinicalClaimV1): boolean {
  return claim.planner_claim_role === "reference_only"
    || claim.upstream_evidence_role !== "can_drive_recommendation"
    || !(claim.allowed_uses.includes("candidate_generation") || claim.allowed_uses.includes("treatment_planning") || claim.allowed_uses.includes("intervention_planning"));
}

function regionConflicts(claim: GovernedClinicalClaimV1, binding: PlannerRunBindingV1): string[] {
  if (!claim.region) return [];
  const claimRegion = normalized(claim.region);
  return claimRegion === normalized(binding.treatment_region) || claimRegion === normalized(binding.practice_region)
    ? []
    : [`region:${claim.region}`];
}

function matchEntryForClaim(claim: GovernedClinicalClaimV1, binding: PlannerRunBindingV1, context: PlannerContextV1): GovernedClaimMatchEntryV1 {
  const conflicts = [...regionConflicts(claim, binding)];
  const missing: string[] = [];
  const satisfied: string[] = [];
  const patientRefs = new Set<string>();
  const requiredPredicates = [...claim.applicability_conditions, ...claim.required_predicates];
  for (const predicate of requiredPredicates) {
    const evaluation = evaluatePredicate(predicate, context.patient_predicates);
    if (evaluation.satisfied) {
      satisfied.push(evaluation.label);
      for (const ref of evaluation.patientRefs) patientRefs.add(ref);
    } else if (evaluation.conflict) {
      conflicts.push(evaluation.conflict);
      for (const ref of evaluation.patientRefs) patientRefs.add(ref);
    } else if (evaluation.missing) {
      missing.push(evaluation.missing);
    }
  }
  for (const predicate of claim.exclusion_conditions) {
    const evaluation = evaluatePredicate(predicate, context.patient_predicates);
    if (evaluation.satisfied) {
      conflicts.push(`exclusion:${evaluation.label}`);
      for (const ref of evaluation.patientRefs) patientRefs.add(ref);
    } else if (evaluation.conflict) {
      conflicts.push(`exclusion:${evaluation.conflict}`);
      for (const ref of evaluation.patientRefs) patientRefs.add(ref);
    }
  }
  if (claim.planner_claim_role === "candidate_support" && !claim.action_payload) missing.push("structured_action_payload");
  let matchStatus: GovernedClaimMatchStatusV1 = "matched";
  const reasonCodes = ["canonical_matcher_recomputed_from_planner_context"];
  if (claimIsReferenceOnly(claim)) {
    matchStatus = "reference_only";
    reasonCodes.push("claim_not_candidate_driving_reference_only");
  } else if (conflicts.length > 0) {
    matchStatus = "conflict";
    reasonCodes.push("claim_conflicts_with_binding_or_patient_predicates");
  } else if (missing.length > 0) {
    matchStatus = "missing_prerequisites";
    reasonCodes.push("claim_missing_required_patient_predicates");
  } else {
    reasonCodes.push("claim_matched_required_patient_predicates");
  }
  return {
    match_id: `governed_match_v1_${sha256DigestCanonicalJsonV1({ claim_id: claim.claim_id, context_digest: context.planner_context_digest, matchStatus, missing, conflicts }).slice("sha256:".length, "sha256:".length + 32)}`,
    claim_id: claim.claim_id,
    match_status: matchStatus,
    patient_evidence_refs: stringArray(patientRefs),
    knowledge_evidence_refs: [claim.canonical_citation],
    satisfied_predicates: stringArray(satisfied),
    missing_prerequisites: stringArray(missing),
    conflicts: stringArray(conflicts),
    reason_codes: reasonCodes,
  };
}

function stringArray(values: Iterable<string>): string[] {
  return sortSetLikeArrayV1([...new Set([...values].filter((value) => value.length > 0))]);
}

function sourcePartitionEntry(partition: PlannerContextSourcePartitionV1, status: GovernedClaimMatchStatusV1, context: PlannerContextV1): GovernedClaimMatchEntryV1 {
  return {
    match_id: `governed_match_v1_${sha256DigestCanonicalJsonV1({ source_ref: partition.source_ref, status, context_digest: context.planner_context_digest }).slice("sha256:".length, "sha256:".length + 32)}`,
    claim_id: partition.source_ref,
    match_status: status,
    patient_evidence_refs: [],
    knowledge_evidence_refs: [partition.source_ref],
    satisfied_predicates: [],
    missing_prerequisites: status === "missing_prerequisites" ? [...partition.reason_codes] : [],
    conflicts: status === "conflict" ? [...partition.reason_codes] : [],
    reason_codes: [...partition.reason_codes, "classified_from_planner_context_partition"],
  };
}

function entriesFromContextPartitions(context: PlannerContextV1): { missing: GovernedClaimMatchEntryV1[]; referenceOnly: GovernedClaimMatchEntryV1[]; abstain: GovernedClaimMatchEntryV1[]; conflicts: GovernedClaimMatchEntryV1[] } {
  const missing: GovernedClaimMatchEntryV1[] = [];
  const referenceOnly: GovernedClaimMatchEntryV1[] = [];
  const abstain: GovernedClaimMatchEntryV1[] = [];
  const conflicts: GovernedClaimMatchEntryV1[] = [];
  for (const partition of context.source_partitions) {
    if (partition.partition === "missing_prerequisites") missing.push(sourcePartitionEntry(partition, "missing_prerequisites", context));
    if (partition.partition === "reference_only") referenceOnly.push(sourcePartitionEntry(partition, "reference_only", context));
    if (partition.partition === "abstain") abstain.push(sourcePartitionEntry(partition, "abstain", context));
    if (partition.partition === "excluded") conflicts.push(sourcePartitionEntry(partition, "conflict", context));
  }
  return { missing, referenceOnly, abstain, conflicts };
}

function assertContextIntegrity(context: PlannerContextV1, binding: PlannerRunBindingV1): PlannerContextV1 {
  const validation = validatePlannerContextV1(context);
  if (!validation.ok) throw new Error(`planner_context_invalid:${validation.errors.map((error) => `${error.path}:${error.code}`).join(",")}`);
  if (!bindingEquals(validation.value.binding, binding)) throw new Error("planner_context_binding_mismatch");
  const digest = computePlannerContextDigestV1(validation.value);
  if (digest !== validation.value.planner_context_digest) throw new Error("planner_context_digest_mismatch");
  return validation.value;
}

export function matchGovernedClaimsCanonicalV1(input: CanonicalGovernedClaimMatchInput): GovernedClaimMatchResultV1 {
  const context = assertContextIntegrity(input.context, input.binding);
  const matches: GovernedClaimMatchEntryV1[] = [];
  const missing: GovernedClaimMatchEntryV1[] = [];
  const conflicts: GovernedClaimMatchEntryV1[] = [];
  const referenceOnly: GovernedClaimMatchEntryV1[] = [];
  const abstain: GovernedClaimMatchEntryV1[] = [];
  for (const claim of context.governed_claims) {
    const entry = matchEntryForClaim(claim, input.binding, context);
    if (entry.match_status === "matched") matches.push(entry);
    if (entry.match_status === "missing_prerequisites") missing.push(entry);
    if (entry.match_status === "conflict") conflicts.push(entry);
    if (entry.match_status === "reference_only") referenceOnly.push(entry);
    if (entry.match_status === "abstain") abstain.push(entry);
  }
  const partitionEntries = entriesFromContextPartitions(context);
  missing.push(...partitionEntries.missing);
  conflicts.push(...partitionEntries.conflicts);
  referenceOnly.push(...partitionEntries.referenceOnly);
  abstain.push(...partitionEntries.abstain);
  if (matches.length === 0 && missing.length === 0 && conflicts.length === 0 && referenceOnly.length === 0 && abstain.length === 0) {
    abstain.push(sourcePartitionEntry({ partition: "abstain", source_ref: context.planner_context_id, reason_codes: ["no_governed_claims_or_context_partitions"] }, "abstain", context));
  }
  const resultBase = {
    schema_version: GOVERNED_CLAIM_MATCH_RESULT_SCHEMA_VERSION_V1,
    binding: input.binding,
    result_id: "",
    planner_context_id: context.planner_context_id,
    planner_context_digest: context.planner_context_digest,
    result_role: "public_explanatory_non_authoritative" as const,
    authoritative_for_candidate_generation: false as const,
    generated_from: input.generated_from,
    matches: sortSetLikeArrayV1(matches),
    missing_prerequisites: sortSetLikeArrayV1(missing),
    conflicts: sortSetLikeArrayV1(conflicts),
    reference_only: sortSetLikeArrayV1(referenceOnly),
    abstain: sortSetLikeArrayV1(abstain),
    warnings: stringArray([...context.warnings, "public_match_governed_claims_output_is_explanatory_not_authoritative"]),
    reason_codes: stringArray(["public_match_result_non_authoritative", "canonical_matcher_recomputed_from_trusted_context", ...(input.additional_reason_codes ?? [])]),
  } satisfies Omit<GovernedClaimMatchResultV1, "result_id"> & { result_id: string };
  const result: GovernedClaimMatchResultV1 = {
    ...resultBase,
    result_id: `governed_claim_match_result_v1_${sha256DigestCanonicalJsonV1({ ...resultBase, result_id: undefined }).slice("sha256:".length, "sha256:".length + 32)}`,
  };
  const validation = validateGovernedClaimMatchResultV1(result);
  if (!validation.ok) throw new Error(`governed_claim_match_result_invalid:${validation.errors.map((error) => `${error.path}:${error.code}`).join(",")}`);
  return validation.value;
}
