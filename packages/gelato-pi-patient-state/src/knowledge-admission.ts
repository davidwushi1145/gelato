import { canonicalStringify } from "./canonical-json.ts";
import { isPatientEvidenceRefV1 } from "@gelato/schemas";
import type {
  EvidenceRef,
  GovernedKnowledgeEvidenceMetadata,
  PatientStateEvidencePolicyDecision,
  PatientStateInferenceBasis,
  PatientStateInferenceKind,
  PredicateRequirement,
  PredicateSatisfaction,
  StateAtom,
} from "./types.ts";

const ALLOWED_INFERENCE_KINDS = new Set<string>(["clinical_classification", "rule_derived_risk_flag"] satisfies PatientStateInferenceKind[]);
const LOCK_SUPPORT_ROLES = new Set(["can_drive_recommendation", "lock_support", "patient_state_inference"]);
const LOCK_SUPPORT_RECORD_KINDS = new Set(["claim", "record"]);
const LOCK_SUPPORT_REPRESENTATIONS = new Set(["structured", "hybrid"]);
const MODEL_SAFE_POLICY_STATUSES = new Set(["model_safe", "model_facing"]);
const LOCK_SUPPORT_GOVERNANCE_POLICY_STATUSES = new Set(["allowed", "model_safe", "model_facing"]);

function decision(reason_codes: string[] = [], warnings: string[] = []): PatientStateEvidencePolicyDecision {
  return { lock_ready: reason_codes.length === 0, reason_codes: [...new Set(reason_codes)], warnings: [...new Set(warnings)] };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function arrayOfStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function exactNonEmptyStringArray(value: unknown): { ids: string[]; valid: boolean } {
  if (!Array.isArray(value)) return { ids: [], valid: false };
  const ids = value.filter((item): item is string => typeof item === "string" && item.length > 0);
  return { ids, valid: ids.length === value.length };
}

const FORBIDDEN_GOVERNED_RAW_KEYS = new Set([
  "artifact_digest",
  "artifact_hash",
  "backend_id",
  "backend_identifier",
  "item_digest",
  "knowledge_base_id",
  "knowledge_context_ref",
  "provenance_hash",
  "raw_digest",
  "raw_ref",
]);

function containsRawGovernedMetadata(value: unknown, visited = new WeakSet<object>()): boolean {
  if (typeof value === "string") return /^kwctx_v1_[A-Za-z0-9_-]{43}$/.test(value);
  if (!value || typeof value !== "object") return false;
  if (visited.has(value)) return false;
  visited.add(value);
  if (Array.isArray(value)) return value.some((item) => containsRawGovernedMetadata(item, visited));
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.toLowerCase();
    if (FORBIDDEN_GOVERNED_RAW_KEYS.has(normalizedKey) || /backend.*id|id.*backend/.test(normalizedKey)) return true;
    if (containsRawGovernedMetadata(child, visited)) return true;
  }
  return false;
}

function governedMetadata(ref: EvidenceRef): GovernedKnowledgeEvidenceMetadata | undefined {
  if (ref.governed_knowledge) return ref.governed_knowledge;
  const metadata = asRecord((ref as unknown as Record<string, unknown>).metadata);
  if (!metadata) return undefined;
  return metadata as unknown as GovernedKnowledgeEvidenceMetadata;
}

function isoDurationToMs(value: string): number | undefined {
  const match = /^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(value);
  if (!match) return undefined;
  const [, weeks, days, hours, minutes, seconds] = match;
  if (!weeks && !days && !hours && !minutes && !seconds) return undefined;
  return (
    Number(weeks ?? 0) * 7 * 24 * 60 * 60 * 1000
    + Number(days ?? 0) * 24 * 60 * 60 * 1000
    + Number(hours ?? 0) * 60 * 60 * 1000
    + Number(minutes ?? 0) * 60 * 1000
    + Number(seconds ?? 0) * 1000
  );
}

function freshnessStatus(metadata: GovernedKnowledgeEvidenceMetadata | undefined, now?: string): string | undefined {
  const freshness = asRecord(metadata?.freshness);
  const status = stringValue(freshness?.status);
  if (status !== "fresh") return status;
  if (!now) return "unknown";
  const asOf = stringValue(freshness?.as_of);
  const freshnessSla = stringValue(freshness?.freshness_sla);
  if (!asOf || !freshnessSla) return "unknown";
  const asOfMs = Date.parse(asOf);
  const nowMs = Date.parse(now);
  const slaMs = isoDurationToMs(freshnessSla);
  if (!Number.isFinite(asOfMs) || !Number.isFinite(nowMs) || slaMs === undefined) return "unknown";
  if (asOfMs > nowMs) return "stale";
  return nowMs <= asOfMs + slaMs ? "fresh" : "stale";
}

function metadataValue(metadata: GovernedKnowledgeEvidenceMetadata | undefined, key: keyof GovernedKnowledgeEvidenceMetadata): string | undefined {
  return stringValue(metadata?.[key]);
}

export function mapKnowledgeClaimToPatientStateInferenceKind(claimType: unknown): PatientStateInferenceKind | null {
  if (claimType === "classification_rule") return "clinical_classification";
  if (claimType === "safety_rule") return "rule_derived_risk_flag";
  return null;
}

export function evaluateKnowledgeRefForPatientState(ref: EvidenceRef, now?: string): PatientStateEvidencePolicyDecision & { inference_kind?: PatientStateInferenceKind } {
  const reasons: string[] = [];
  if (ref.source_type !== "knowledge_context") reasons.push("knowledge_source_type_not_context");
  if (ref.source_authority !== "governed_knowledge_context") reasons.push("knowledge_source_authority_not_governed");
  if (!MODEL_SAFE_POLICY_STATUSES.has(ref.policy_status)) reasons.push("knowledge_policy_status_not_model_safe");
  if (!ref.citation) reasons.push("knowledge_citation_missing");

  const metadata = governedMetadata(ref);
  if (!metadata) reasons.push("knowledge_metadata_missing");
  if (containsRawGovernedMetadata(ref)) reasons.push("knowledge_raw_governed_metadata");

  const visibility = metadataValue(metadata, "visibility");
  if (visibility !== "model_safe" && visibility !== "model_facing") reasons.push("knowledge_visibility_not_model_safe");

  const governancePolicyStatus = metadataValue(metadata, "governance_policy_status");
  if (!LOCK_SUPPORT_GOVERNANCE_POLICY_STATUSES.has(governancePolicyStatus ?? "")) reasons.push("knowledge_governance_policy_not_allowed");

  if (metadataValue(metadata, "validity") !== "active") reasons.push("knowledge_validity_not_active");
  if (freshnessStatus(metadata, now) !== "fresh") reasons.push("knowledge_freshness_not_fresh");
  if (!LOCK_SUPPORT_REPRESENTATIONS.has(metadataValue(metadata, "representation") ?? "")) reasons.push("knowledge_representation_not_structured");
  if (!arrayOfStrings(metadata?.allowed_uses).includes("context_reference")) reasons.push("knowledge_allowed_use_missing_context_reference");
  if (!LOCK_SUPPORT_ROLES.has(metadataValue(metadata, "evidence_role") ?? "")) reasons.push("knowledge_evidence_role_not_lock_support");
  if (!LOCK_SUPPORT_RECORD_KINDS.has(metadataValue(metadata, "record_kind") ?? "")) reasons.push("knowledge_record_kind_not_claim_or_record");

  const inferenceKind = mapKnowledgeClaimToPatientStateInferenceKind(metadata?.claim_type);
  if (!inferenceKind) reasons.push("knowledge_claim_type_not_mappable");
  return { ...decision(reasons), ...(inferenceKind ? { inference_kind: inferenceKind } : {}) };
}

export function canonicalEvidenceRefsForAtom(atom: StateAtom): PatientStateEvidencePolicyDecision & { refs: EvidenceRef[] } {
  const reasons: string[] = [];
  const supporting = Array.isArray(atom.supporting_evidence_refs) ? atom.supporting_evidence_refs : undefined;
  const legacy = Array.isArray(atom.evidence_refs) ? atom.evidence_refs : undefined;
  const legacyBasis = Array.isArray(atom.basis_evidence_refs) ? atom.basis_evidence_refs : undefined;
  const refs = supporting ?? legacy ?? [];
  if (supporting && legacy && canonicalStringify(supporting) !== canonicalStringify(legacy)) reasons.push("evidence_ref_alias_conflict");
  const canonicalRefPayloads = new Set(refs.map((ref) => canonicalStringify(ref)));
  const nonCanonicalBasisRef = legacyBasis?.some((ref) => !canonicalRefPayloads.has(canonicalStringify(ref)));
  if (nonCanonicalBasisRef) reasons.push("basis_evidence_ref_not_canonical");
  const hiddenKnowledgeBasisRef = legacyBasis?.some((ref) =>
    ref && (ref.source_type === "knowledge_context" || ref.source_type === "knowledge_chunk" || ref.source_authority === "governed_knowledge_context")
    && !canonicalRefPayloads.has(canonicalStringify(ref))
  );
  if (hiddenKnowledgeBasisRef) reasons.push("knowledge_basis_ref_not_canonical");
  if (atom.inference_basis && asRecord(atom.inference_basis)?.evidence_refs) reasons.push("knowledge_inference_basis_full_ref_payload");
  return { ...decision(reasons), refs };
}

export function isPatientEvidenceRef(ref: EvidenceRef | undefined): boolean {
  return isPatientEvidenceRefV1(ref);
}

function isGovernedKnowledgeRef(ref: EvidenceRef | undefined): boolean {
  return Boolean(ref && (ref.source_type === "knowledge_context" || ref.source_authority === "governed_knowledge_context"));
}

function normalizeRequirement(value: unknown): PredicateRequirement | undefined {
  const record = asRecord(value);
  const predicateId = stringValue(record?.predicate_id);
  return predicateId ? { predicate_id: predicateId, ...(stringValue(record?.description) ? { description: stringValue(record?.description) } : {}) } : undefined;
}

function normalizeSatisfaction(value: unknown): PredicateSatisfaction | undefined {
  const record = asRecord(value);
  const predicateId = stringValue(record?.predicate_id);
  const status = stringValue(record?.status) as PredicateSatisfaction["status"] | undefined;
  if (!predicateId || !status) return undefined;
  return { predicate_id: predicateId, status, patient_evidence_ids: exactNonEmptyStringArray(record?.patient_evidence_ids).ids };
}

export function validateKnowledgeInferenceBasis(basisUnknown: unknown, evidenceRefs: EvidenceRef[], now?: string): PatientStateEvidencePolicyDecision {
  const reasons: string[] = [];
  const basis = asRecord(basisUnknown) as PatientStateInferenceBasis | undefined;
  if (!basis) return decision(["knowledge_inference_basis_missing"]);
  if ("evidence_refs" in basis || "supporting_evidence_refs" in basis || "patient_evidence_refs" in basis || "knowledge_evidence_refs" in basis) {
    reasons.push("knowledge_inference_basis_full_ref_payload");
  }

  const evidenceById = new Map(evidenceRefs.map((ref) => [ref.evidence_id, ref]));
  const evidenceCountById = new Map<string, number>();
  for (const ref of evidenceRefs) evidenceCountById.set(ref.evidence_id, (evidenceCountById.get(ref.evidence_id) ?? 0) + 1);
  const knowledgeIdArray = exactNonEmptyStringArray(basis.knowledge_evidence_ids);
  const patientIdArray = exactNonEmptyStringArray(basis.patient_evidence_ids);
  const knowledgeIds = knowledgeIdArray.ids;
  const patientIds = patientIdArray.ids;
  const knowledgeRefs = knowledgeIds.map((id) => evidenceById.get(id)).filter((ref): ref is EvidenceRef => Boolean(ref));

  const knowledgeIdSet = new Set(knowledgeIds);
  const patientIdSet = new Set(patientIds);
  for (const ref of evidenceRefs) {
    if (isGovernedKnowledgeRef(ref)) {
      if (!knowledgeIdSet.has(ref.evidence_id)) reasons.push("knowledge_support_ref_unbound");
    } else if (!isPatientEvidenceRef(ref)) {
      reasons.push("knowledge_patient_evidence_not_allowlisted");
    } else if (!patientIdSet.has(ref.evidence_id)) {
      reasons.push("knowledge_support_ref_unbound");
    }
  }

  if (!knowledgeIdArray.valid || knowledgeIds.length === 0 || knowledgeRefs.length !== knowledgeIds.length || knowledgeIdSet.size !== knowledgeIds.length || knowledgeIds.some((id) => (evidenceCountById.get(id) ?? 0) !== 1)) reasons.push("knowledge_evidence_id_unresolved");
  if (!patientIdArray.valid) reasons.push("knowledge_inference_predicate_contract_violation");
  if (patientIds.length === 0) reasons.push("knowledge_patient_evidence_missing");
  if (new Set(patientIds).size !== patientIds.length) reasons.push("knowledge_inference_predicate_contract_violation");
  for (const id of patientIds) {
    if ((evidenceCountById.get(id) ?? 0) !== 1) reasons.push("knowledge_inference_predicate_contract_violation");
    if (!isPatientEvidenceRef(evidenceById.get(id))) reasons.push("knowledge_patient_evidence_not_allowlisted");
  }

  const knowledgeDecisions = knowledgeRefs.map((ref) => evaluateKnowledgeRefForPatientState(ref, now));
  for (const refDecision of knowledgeDecisions) reasons.push(...refDecision.reason_codes);
  const expectedKinds = [...new Set(knowledgeDecisions.map((item) => item.inference_kind).filter((item): item is PatientStateInferenceKind => Boolean(item)))];
  if (!ALLOWED_INFERENCE_KINDS.has(String(basis.inference_kind))) reasons.push("forbidden_knowledge_inference_taxonomy");
  if (expectedKinds.length > 0 && !expectedKinds.includes(basis.inference_kind as PatientStateInferenceKind)) reasons.push("knowledge_claim_mapping_mismatch");

  const claimRef = stringValue(basis.knowledge_claim_ref);
  if (!claimRef || !knowledgeRefs.some((ref) => ref.evidence_id === claimRef || ref.citation === claimRef)) reasons.push("knowledge_claim_ref_unbound");

  const rawRequirements = Array.isArray(basis.required_predicates) ? basis.required_predicates : [];
  const normalizedRequirements = rawRequirements.map(normalizeRequirement).filter((item): item is PredicateRequirement => Boolean(item));
  if (!Array.isArray(basis.required_predicates) || normalizedRequirements.length === 0 || normalizedRequirements.length !== rawRequirements.length) {
    reasons.push("knowledge_inference_predicate_contract_violation");
  }
  const requirements = normalizedRequirements.map((item) => item.predicate_id);
  const rawSatisfactions = Array.isArray(basis.predicate_satisfactions) ? basis.predicate_satisfactions : [];
  const normalizedSatisfactions = rawSatisfactions.map(normalizeSatisfaction).filter((item): item is PredicateSatisfaction => Boolean(item));
  if (!Array.isArray(basis.predicate_satisfactions) || normalizedSatisfactions.length !== rawSatisfactions.length) {
    reasons.push("knowledge_inference_predicate_contract_violation");
  }
  if (rawSatisfactions.some((item) => !exactNonEmptyStringArray(asRecord(item)?.patient_evidence_ids).valid)) {
    reasons.push("knowledge_inference_predicate_contract_violation");
  }
  const seenSatisfactions = new Map<string, number>();
  for (const satisfaction of normalizedSatisfactions) seenSatisfactions.set(satisfaction.predicate_id, (seenSatisfactions.get(satisfaction.predicate_id) ?? 0) + 1);
  const boundPatientEvidenceCounts = new Map<string, number>();
  for (const required of requirements) {
    const matches = normalizedSatisfactions.filter((item) => item.predicate_id === required);
    if (matches.length !== 1) reasons.push("knowledge_inference_predicate_contract_violation");
    const match = matches[0];
    if (!match || match.status !== "satisfied" || match.patient_evidence_ids.length !== 1) reasons.push("knowledge_inference_predicate_contract_violation");
    for (const id of match?.patient_evidence_ids ?? []) {
      boundPatientEvidenceCounts.set(id, (boundPatientEvidenceCounts.get(id) ?? 0) + 1);
      if (!patientIds.includes(id)) reasons.push("knowledge_inference_predicate_contract_violation");
      if (!isPatientEvidenceRef(evidenceById.get(id))) reasons.push("knowledge_patient_evidence_not_allowlisted");
    }
  }
  for (const id of patientIds) {
    if ((boundPatientEvidenceCounts.get(id) ?? 0) !== 1) reasons.push("knowledge_inference_predicate_contract_violation");
  }
  for (const satisfaction of normalizedSatisfactions) {
    if (!requirements.includes(satisfaction.predicate_id) || (seenSatisfactions.get(satisfaction.predicate_id) ?? 0) > 1 || satisfaction.status !== "satisfied") {
      reasons.push("knowledge_inference_predicate_contract_violation");
    }
  }

  return decision(reasons);
}

export function isKnowledgeSupportedAtom(atom: StateAtom): boolean {
  const refs = canonicalEvidenceRefsForAtom(atom).refs;
  return refs.some((ref) => ref.source_type === "knowledge_context" || ref.source_authority === "governed_knowledge_context");
}

export function validateKnowledgeSupportedAtom(atom: StateAtom, now?: string): PatientStateEvidencePolicyDecision {
  const reasons: string[] = [];
  const canonical = canonicalEvidenceRefsForAtom(atom);
  reasons.push(...canonical.reason_codes);
  const hasKnowledge = canonical.refs.some((ref) => ref.source_type === "knowledge_context" || ref.source_authority === "governed_knowledge_context");
  if (!hasKnowledge) return decision(reasons, canonical.warnings);

  if (atom.category !== "inferred_state") reasons.push("forbidden_knowledge_projection");
  if (atom.source_authority !== "agent_inferred" && atom.source_authority !== "human_reviewed") reasons.push("knowledge_atom_authority_invalid");
  if (atom.model_visibility !== "model_safe") reasons.push("knowledge_atom_not_model_safe");

  const basisDecision = validateKnowledgeInferenceBasis(atom.inference_basis, canonical.refs, now);
  reasons.push(...basisDecision.reason_codes);
  return decision(reasons, canonical.warnings);
}
