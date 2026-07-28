import {
  PLANNER_CONTEXT_SCHEMA_VERSION_V1,
  canonicalizeJsonV1,
  isPatientEvidenceRefV1,
  sha256DigestCanonicalJsonV1,
  sortSetLikeArrayV1,
  validateGovernedClinicalClaimV1,
  validatePlannerContextV1,
  validateTrustedEvidenceBundleArtifactV1,
  type ClinicalPredicateV1,
  type EvidenceBundleArtifactV1,
  type GovernedClinicalClaimV1,
  type PatientPredicateEvidenceV1,
  type PlannerContextSourcePartitionV1,
  type PlannerContextV1,
  type PlannerRunBindingV1,
  type ResolvedPlannerInputsV1,
} from "@gelato/schemas";

export interface BuildTrustedPlannerContextInput {
  locked_snapshot_ref: string;
  evidence_bundle_ref: string;
  binding: PlannerRunBindingV1;
  resolved: ResolvedPlannerInputsV1;
}

const PLANNER_CONTEXT_DIGEST_DOMAIN_V1 = {
  domain: "planner_context",
  schema_version: PLANNER_CONTEXT_SCHEMA_VERSION_V1,
  canonicalization: "oncoloop_canonical_json.v1",
  digest_algorithm: "sha-256",
  excluded_fields: ["planner_context_id", "planner_context_digest"],
} as const;

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalJsonEqual(left: unknown, right: unknown): boolean {
  if (left === undefined || right === undefined) return left === right;
  return canonicalizeJsonV1(left) === canonicalizeJsonV1(right);
}

function assertEqual(actual: unknown, expected: unknown, code: string): void {
  if (actual !== expected) throw new Error(code);
}

function bindingEquals(left: PlannerRunBindingV1, right: PlannerRunBindingV1): boolean {
  return canonicalJsonEqual(left, right);
}

function stringValue(value: unknown): string | undefined {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return undefined;
}

function stringArray(values: Iterable<string>): string[] {
  return sortSetLikeArrayV1([...new Set([...values].filter((value) => value.length > 0))]);
}

function requireLockedSnapshot(snapshot: unknown, binding: PlannerRunBindingV1): UnknownRecord {
  if (!isRecord(snapshot)) throw new Error("locked_snapshot_expected_object");
  if (snapshot.locked !== true) throw new Error("locked_snapshot_not_locked");
  for (const key of ["patient_id", "snapshot_id", "snapshot_digest", "state_version", "validation_id"] as const) {
    if (typeof snapshot[key] !== "string" || snapshot[key].length === 0) throw new Error(`locked_snapshot_missing_${key}`);
  }
  assertEqual(snapshot.patient_id, binding.patient_id, "locked_snapshot_patient_id_mismatch");
  assertEqual(snapshot.snapshot_id, binding.snapshot_id, "locked_snapshot_snapshot_id_mismatch");
  assertEqual(snapshot.snapshot_digest, binding.snapshot_digest, "locked_snapshot_digest_mismatch");
  return snapshot;
}

function evidenceBundleArtifactFrom(evidenceBundle: unknown): EvidenceBundleArtifactV1 | undefined {
  if (!isRecord(evidenceBundle)) return undefined;
  if (evidenceBundle.schema_version === "evidence_bundle_artifact.v1") return evidenceBundle as unknown as EvidenceBundleArtifactV1;
  if (isRecord(evidenceBundle.evidence_bundle_artifact)) return evidenceBundle.evidence_bundle_artifact as unknown as EvidenceBundleArtifactV1;
  return undefined;
}

function bundleBodyFrom(evidenceBundle: unknown, artifact?: EvidenceBundleArtifactV1): UnknownRecord {
  if (artifact && isRecord(artifact.bundle)) return artifact.bundle;
  if (isRecord(evidenceBundle)) return evidenceBundle;
  throw new Error("evidence_bundle_expected_object");
}

function validateResolvedInputBoundary(input: BuildTrustedPlannerContextInput): { snapshot: UnknownRecord; bundle: UnknownRecord; warnings: string[] } {
  const { locked_snapshot_ref, evidence_bundle_ref, binding, resolved } = input;
  if (!bindingEquals(resolved.binding, binding)) throw new Error("resolved_binding_mismatch");
  const attestation = resolved.resolver_attestation;
  if (!isRecord(attestation)) throw new Error("resolver_attestation_missing");
  assertEqual(attestation.resolved_by, "trusted_host", "resolver_attestation_not_trusted_host");
  assertEqual(attestation.snapshot_ref, locked_snapshot_ref, "resolver_snapshot_ref_mismatch");
  if (typeof attestation.evidence_bundle_ref !== "string" || attestation.evidence_bundle_ref.length === 0) throw new Error("resolver_evidence_bundle_ref_missing");
  if (evidence_bundle_ref.startsWith("evbundle_v1_") && attestation.evidence_bundle_ref !== evidence_bundle_ref) throw new Error("resolver_evidence_bundle_ref_mismatch");
  assertEqual(attestation.snapshot_digest, binding.snapshot_digest, "resolver_snapshot_digest_mismatch");
  assertEqual(attestation.evidence_bundle_digest, binding.evidence_bundle_digest, "resolver_evidence_bundle_digest_mismatch");

  const snapshot = requireLockedSnapshot(resolved.locked_snapshot, binding);
  const artifact = evidenceBundleArtifactFrom(resolved.evidence_bundle);
  const warnings: string[] = [];
  if (!artifact) throw new Error("evidence_bundle_artifact_missing");
  const validation = validateTrustedEvidenceBundleArtifactV1(artifact, { inputBoundary: "trusted_host_closure" });
  if (!validation.ok) throw new Error(`evidence_bundle_artifact_invalid:${validation.errors.map((error) => error.code).join(",")}`);
  assertEqual(validation.value.evidence_bundle_id, binding.evidence_bundle_id, "evidence_bundle_id_mismatch");
  assertEqual(validation.value.evidence_bundle_digest, binding.evidence_bundle_digest, "evidence_bundle_digest_mismatch");
  assertEqual(validation.value.evidence_bundle_ref, attestation.evidence_bundle_ref, "evidence_bundle_ref_mismatch");
  return { snapshot, bundle: bundleBodyFrom(resolved.evidence_bundle, artifact), warnings };
}

function evidenceRefIdentity(ref: UnknownRecord): string | undefined {
  const evidenceId = stringValue(ref.evidence_id);
  const citation = stringValue(ref.citation);
  const sourceType = stringValue(ref.source_type);
  const sourceAuthority = stringValue(ref.source_authority);
  if (sourceType && sourceAuthority && evidenceId) return `${sourceType}/${sourceAuthority}/${evidenceId}`;
  if (sourceType && sourceAuthority && citation) return `${sourceType}/${sourceAuthority}/${citation}`;
  return evidenceId ?? citation;
}

function evidenceRefSet(refs: unknown): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(refs)) return out;
  for (const ref of refs) {
    if (!isRecord(ref)) continue;
    const id = evidenceRefIdentity(ref);
    if (id) out.add(id);
  }
  return out;
}

function sameSet(left: Set<string>, right: Set<string>): boolean {
  if (left.size !== right.size) return false;
  for (const item of left) if (!right.has(item)) return false;
  return true;
}

const SNAPSHOT_ATOM_ARRAYS = [
  "observed_facts",
  "inferred_state",
  "patient_reported_beliefs_preferences",
  "uncertainty",
  "current_clinical_state",
  "treatment_history",
  "current_medications",
  "risks_and_red_flags",
  "care_context",
] as const;

function snapshotAtoms(snapshot: UnknownRecord): UnknownRecord[] {
  const atoms: UnknownRecord[] = [];
  const seen = new Set<string>();
  for (const key of SNAPSHOT_ATOM_ARRAYS) {
    const value = snapshot[key];
    if (!Array.isArray(value)) continue;
    for (const item of value) {
      if (!isRecord(item)) continue;
      const atomId = stringValue(item.atom_id) ?? `${key}:${atoms.length}`;
      if (seen.has(atomId)) continue;
      seen.add(atomId);
      atoms.push(item);
    }
  }
  return atoms;
}

function refsForAtom(atom: UnknownRecord, warnings: string[]): UnknownRecord[] {
  const supporting = Array.isArray(atom.supporting_evidence_refs) ? atom.supporting_evidence_refs.filter(isRecord) : undefined;
  const legacy = Array.isArray(atom.evidence_refs) ? atom.evidence_refs.filter(isRecord) : undefined;
  if (supporting && legacy && !sameSet(evidenceRefSet(supporting), evidenceRefSet(legacy))) {
    warnings.push(`patient_evidence_ref_conflict:${stringValue(atom.atom_id) ?? "unknown_atom"}`);
    return [];
  }
  return supporting ?? legacy ?? [];
}

function atomIsUsablePatientFact(atom: UnknownRecord): boolean {
  if (atom.model_visibility && atom.model_visibility !== "model_safe") return false;
  if (isRecord(atom.temporal) && atom.temporal.status && atom.temporal.status !== "active") return false;
  return true;
}

function predicateForAtom(atom: UnknownRecord, patientRefs: readonly string[]): PatientPredicateEvidenceV1 | undefined {
  if (!atomIsUsablePatientFact(atom) || patientRefs.length === 0 || !isRecord(atom.normalized)) return undefined;
  const code = stringValue(atom.normalized.code) ?? stringValue(atom.normalized.display) ?? stringValue(atom.domain);
  const value = stringValue(atom.normalized.value);
  if (!code || value === undefined) return undefined;
  const domain = stringValue(atom.domain)?.toLowerCase();
  let predicate: ClinicalPredicateV1;
  if (domain === "staging") {
    predicate = { kind: "stage_in", allowed_stages: [value] };
  } else if (domain === "lab" && typeof atom.normalized.value === "number") {
    predicate = { kind: "organ_function_threshold", measurement_code: code, operator: ">=", value: atom.normalized.value, unit: stringValue(atom.normalized.unit) ?? "unknown" };
  } else {
    predicate = { kind: "biomarker_equals", biomarker_code: code, expected_value: value };
  }
  return {
    predicate,
    status: "satisfied",
    patient_evidence_refs: [...patientRefs],
    reason_codes: ["derived_from_locked_snapshot_patient_evidence"],
  };
}

function collectPatientEvidence(snapshot: UnknownRecord): { patient_evidence_refs: string[]; patient_predicates: PatientPredicateEvidenceV1[]; warnings: string[] } {
  const patientRefs = new Set<string>();
  const predicates: PatientPredicateEvidenceV1[] = [];
  const warnings: string[] = [];
  for (const atom of snapshotAtoms(snapshot)) {
    const refs = refsForAtom(atom, warnings);
    const usableRefs = refs.filter((ref) => isPatientEvidenceRefV1(ref)).map(evidenceRefIdentity).filter((value): value is string => typeof value === "string" && value.length > 0);
    for (const ref of usableRefs) patientRefs.add(ref);
    const predicate = predicateForAtom(atom, usableRefs);
    if (predicate) predicates.push(predicate);
  }
  return {
    patient_evidence_refs: stringArray(patientRefs),
    patient_predicates: sortSetLikeArrayV1(predicates),
    warnings: stringArray(warnings),
  };
}

function sourceRefForItem(item: UnknownRecord): string {
  return stringValue(item.citation)
    ?? stringValue(item.entry_id)
    ?? stringValue(item.doc_id)
    ?? stringValue(item.chunk_id)
    ?? "unknown_source";
}

function metadataForItem(item: UnknownRecord): UnknownRecord {
  return isRecord(item.metadata) ? item.metadata : {};
}

function candidateStructuredClaim(item: UnknownRecord): unknown {
  const metadata = metadataForItem(item);
  for (const key of ["governed_clinical_claim", "governed_claim", "structured_claim"] as const) {
    if (isRecord(item[key])) return item[key];
    if (isRecord(metadata[key])) return metadata[key];
  }
  const text = stringValue(item.text) ?? stringValue(item.content);
  if (text && /^\s*\{/.test(text)) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (isRecord(parsed)) {
        for (const key of ["governed_clinical_claim", "governed_claim", "structured_claim"] as const) {
          if (isRecord(parsed[key])) return parsed[key];
        }
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function partitionForItem(item: UnknownRecord, partition: PlannerContextSourcePartitionV1["partition"], reasonCodes: readonly string[]): PlannerContextSourcePartitionV1 {
  const metadata = metadataForItem(item);
  const plannerClaimRole = stringValue(metadata.planner_claim_role);
  return {
    partition,
    source_ref: sourceRefForItem(item),
    source_type: stringValue(item.source_type) ?? stringValue(metadata.governed_source_type),
    planner_claim_role: plannerClaimRole === "candidate_support" || plannerClaimRole === "prerequisite" || plannerClaimRole === "contraindication" || plannerClaimRole === "reference_only" ? plannerClaimRole : undefined,
    reason_codes: [...reasonCodes],
  };
}

function itemIsExcluded(item: UnknownRecord): boolean {
  const metadata = metadataForItem(item);
  return item.policy_status === "blocked"
    || item.policy_status === "audit_only"
    || item.policy_status === "report_only"
    || metadata.validity === "blocked"
    || metadata.validity === "retracted"
    || metadata.validity === "withdrawn"
    || metadata.validity === "superseded"
    || metadata.visibility === "audit_only"
    || metadata.visibility === "blocked";
}

function itemLooksGoverned(item: UnknownRecord): boolean {
  const metadata = metadataForItem(item);
  return item.source_type === "knowledge_context"
    || typeof metadata.governed_source_type === "string"
    || Array.isArray(metadata.allowed_uses)
    || typeof metadata.governance_policy_status === "string";
}

function itemIsReferenceOnly(item: UnknownRecord): boolean {
  const metadata = metadataForItem(item);
  return metadata.evidence_role === "reference_only"
    || metadata.evidence_role === "hypothesis_generating"
    || metadata.representation === "document_rag"
    || metadata.record_kind === "document"
    || metadata.record_kind === "cohort"
    || metadata.claim_type === "reference_knowledge"
    || item.source_type === "knowledge_chunk"
    || item.source_type === "literature"
    || item.source_authority === "cohort_memory"
    || metadata.source_type === "literature"
    || metadata.source_authority === "cohort_memory";
}

function collectRecords(bundle: UnknownRecord, keys: readonly string[]): UnknownRecord[] {
  const out: UnknownRecord[] = [];
  for (const key of keys) {
    const value = bundle[key];
    if (!Array.isArray(value)) continue;
    for (const item of value) if (isRecord(item)) out.push(item);
  }
  return out;
}

const EVIDENCE_ITEM_KEYS = ["items", "knowledgeItems", "knowledge_items", "governed_items"] as const;
const EXCLUDED_EVIDENCE_ITEM_KEYS = ["excluded_items", "excludedItems", "excluded_governed_items"] as const;

function evidenceItems(bundle: UnknownRecord): UnknownRecord[] {
  return collectRecords(bundle, EVIDENCE_ITEM_KEYS);
}

function excludedEvidenceItems(bundle: UnknownRecord): UnknownRecord[] {
  return collectRecords(bundle, EXCLUDED_EVIDENCE_ITEM_KEYS);
}

function collectGovernedClaims(bundle: UnknownRecord): { governed_claims: GovernedClinicalClaimV1[]; source_partitions: PlannerContextSourcePartitionV1[]; warnings: string[] } {
  const claims: GovernedClinicalClaimV1[] = [];
  const partitions: PlannerContextSourcePartitionV1[] = [];
  const warnings: string[] = [];
  for (const item of evidenceItems(bundle)) {
    if (itemIsExcluded(item)) {
      partitions.push(partitionForItem(item, "excluded", ["source_excluded_by_policy_or_validity"]));
      continue;
    }
    if (itemIsReferenceOnly(item)) {
      const hasStructuredClaim = candidateStructuredClaim(item) !== undefined;
      partitions.push(partitionForItem(item, "reference_only", [hasStructuredClaim ? "reference_only_source_with_structured_claim_not_candidate_driving" : "reference_only_no_structured_claim"]));
      if (hasStructuredClaim) warnings.push(`reference_only_structured_claim_ignored:${sourceRefForItem(item)}`);
      continue;
    }
    const structured = candidateStructuredClaim(item);
    if (structured !== undefined) {
      const validation = validateGovernedClinicalClaimV1(structured);
      if (validation.ok) {
        claims.push(validation.value);
        partitions.push(partitionForItem(item, "governed_claim", ["structured_governed_claim"]));
      } else {
        partitions.push(partitionForItem(item, "missing_prerequisites", ["invalid_structured_governed_claim"]));
        warnings.push(`invalid_structured_governed_claim:${sourceRefForItem(item)}`);
      }
      continue;
    }
    if (itemLooksGoverned(item)) {
      partitions.push(partitionForItem(item, "missing_prerequisites", ["missing_structured_governed_claim"]));
    } else {
      partitions.push(partitionForItem(item, "abstain", ["non_governed_context_not_candidate_driving"]));
    }
  }
  for (const item of excludedEvidenceItems(bundle)) partitions.push(partitionForItem(item, "excluded", ["source_excluded_by_upstream_evidence_policy"]));
  if (claims.length === 0) warnings.push("no_candidate_driving_structured_governed_claims");
  return {
    governed_claims: sortSetLikeArrayV1(claims),
    source_partitions: sortSetLikeArrayV1(partitions),
    warnings: stringArray(warnings),
  };
}

function contextDigestPayload(context: Omit<PlannerContextV1, "planner_context_id" | "planner_context_digest">): Record<string, unknown> {
  return {
    digest_domain: PLANNER_CONTEXT_DIGEST_DOMAIN_V1,
    context,
  };
}

export function computePlannerContextDigestV1(context: Omit<PlannerContextV1, "planner_context_id" | "planner_context_digest"> | PlannerContextV1): string {
  const { planner_context_id: _id, planner_context_digest: _digest, ...digestContext } = context as PlannerContextV1;
  return sha256DigestCanonicalJsonV1(contextDigestPayload(digestContext));
}

function computePlannerContextId(digest: string): string {
  return `planner_context_v1_${digest.slice("sha256:".length, "sha256:".length + 32)}`;
}

export function buildTrustedPlannerContextV1(input: BuildTrustedPlannerContextInput): PlannerContextV1 {
  const boundary = validateResolvedInputBoundary(input);
  const patient = collectPatientEvidence(boundary.snapshot);
  const governed = collectGovernedClaims(boundary.bundle);
  const missingPrerequisites = new Set<string>();
  if (governed.governed_claims.length === 0) missingPrerequisites.add("structured_governed_claim");
  for (const partition of governed.source_partitions) {
    if (partition.partition === "missing_prerequisites") for (const code of partition.reason_codes) missingPrerequisites.add(code);
  }
  const base: Omit<PlannerContextV1, "planner_context_id" | "planner_context_digest"> = {
    schema_version: PLANNER_CONTEXT_SCHEMA_VERSION_V1,
    binding: input.binding,
    governed_claims: governed.governed_claims,
    patient_evidence_refs: patient.patient_evidence_refs,
    source_partitions: governed.source_partitions,
    patient_predicates: patient.patient_predicates,
    missing_prerequisites: stringArray(missingPrerequisites),
    warnings: stringArray([...boundary.warnings, ...patient.warnings, ...governed.warnings]),
    policy_summary: {
      context_only: true,
      candidate_generation_enabled: false,
      governed_claim_count: governed.governed_claims.length,
      patient_evidence_ref_count: patient.patient_evidence_refs.length,
      reference_only_source_count: governed.source_partitions.filter((partition) => partition.partition === "reference_only").length,
      missing_prerequisite_source_count: governed.source_partitions.filter((partition) => partition.partition === "missing_prerequisites").length,
      excluded_source_count: governed.source_partitions.filter((partition) => partition.partition === "excluded").length,
      public_match_result_authoritative: false,
    },
  };
  const planner_context_digest = computePlannerContextDigestV1(base);
  const context: PlannerContextV1 = {
    ...base,
    planner_context_id: computePlannerContextId(planner_context_digest),
    planner_context_digest,
  };
  const validation = validatePlannerContextV1(context);
  if (!validation.ok) throw new Error(`planner_context_invalid:${validation.errors.map((error) => `${error.path}:${error.code}`).join(",")}`);
  return validation.value;
}
