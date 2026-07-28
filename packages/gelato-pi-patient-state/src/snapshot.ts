import { canonicalStringify, deepClone, deepFreeze, digestPatientState } from "./canonical-json.ts";
import { runPatientStatePipeline, type PatientStatePipelineInput } from "./pipeline/index.ts";
import { conceptKeyForAtom } from "./pipeline/atom-utils.ts";
import { defaultSnapshotStore, type SnapshotStore } from "./stores/snapshot-store.ts";
import { containsForbiddenPatientDecisionSource, containsForbiddenTreatmentRecommendation } from "./clinical-boundary.ts";
import { canonicalEvidenceRefsForAtom, isKnowledgeSupportedAtom, validateKnowledgeSupportedAtom } from "./knowledge-admission.ts";
import { PATIENT_STATE_DIGEST_SCHEMA_VERSION, type BeliefDeviationContributor, type BeliefDeviationResult, type EvidenceRef, type LockedPatientStateSnapshot, type PatientStateDiffResult, type PatientStateSnapshotDraft, type PatientStateValidationResult, type PatientStateValidationViolation, type StateAtom } from "./types.ts";

function idPart(value: string): string {
  return value.replace(/[^A-Za-z0-9_.:-]/g, "-").slice(0, 80);
}

function newId(prefix: string, seed: string): string {
  return `${prefix}-${idPart(seed)}-${digestPatientState(seed).slice("sha256:".length, "sha256:".length + 12)}`;
}

function flattenAtoms(snapshot: Pick<PatientStateSnapshotDraft, "observed_facts" | "inferred_state" | "patient_reported_beliefs_preferences" | "uncertainty">): StateAtom[] {
  return [
    ...(snapshot.observed_facts ?? []),
    ...(snapshot.inferred_state ?? []),
    ...(snapshot.patient_reported_beliefs_preferences ?? []),
    ...(snapshot.uncertainty ?? []),
  ];
}

function evidenceMapFor(atoms: StateAtom[]): Record<string, EvidenceRef[]> {
  const map: Record<string, EvidenceRef[]> = {};
  for (const atom of atoms) map[atom.atom_id] = canonicalEvidenceRefsForAtom(atom).refs;
  return map;
}

function derivedSnapshotFieldsFromAtoms(atoms: StateAtom[]): Pick<PatientStateSnapshotDraft, "current_clinical_state" | "treatment_history" | "current_medications" | "risks_and_red_flags" | "care_context" | "evidence_map"> {
  const observed = atoms.filter((atom) => atom.category === "observed_fact");
  const inferred = atoms.filter((atom) => atom.category === "inferred_state");
  const uncertainty = atoms.filter((atom) => atom.category === "uncertainty");
  return {
    current_clinical_state: observed.filter((atom) => ["diagnosis", "staging", "tumor_biology", "pathology", "genomics", "lab", "imaging", "performance_status", "symptom"].includes(atom.domain)),
    treatment_history: observed.filter((atom) => atom.domain === "medication" && atom.temporal.status !== "active"),
    current_medications: observed.filter((atom) => atom.domain === "medication" && atom.temporal.status === "active"),
    risks_and_red_flags: [...observed, ...inferred, ...uncertainty].filter((atom) => atom.domain === "risk_red_flag" || atom.category === "uncertainty"),
    care_context: atoms.filter((atom) => atom.domain === "care_context"),
    evidence_map: evidenceMapFor(atoms),
  };
}

function rebuildDerivedSnapshotFields<T extends PatientStateSnapshotDraft>(snapshot: T): T {
  const clone = deepClone(snapshot) as T;
  Object.assign(clone, derivedSnapshotFieldsFromAtoms(flattenAtoms(clone)));
  return clone;
}

function materializeEvidenceRefAliases<T extends PatientStateSnapshotDraft>(snapshot: T): T {
  const clone = deepClone(snapshot) as T;
  for (const field of ["observed_facts", "inferred_state", "patient_reported_beliefs_preferences", "uncertainty"] as const) {
    clone[field] = (clone[field] ?? []).map((atom) => {
      const refs = canonicalEvidenceRefsForAtom(atom).refs;
      return {
        ...atom,
        evidence_refs: refs,
        supporting_evidence_refs: refs,
      };
    }) as T[typeof field];
  }
  return rebuildDerivedSnapshotFields(clone);
}

function validateDerivedSnapshotFields(snapshot: PatientStateSnapshotDraft, atoms: StateAtom[], violations: PatientStateValidationViolation[]): void {
  const expected = derivedSnapshotFieldsFromAtoms(atoms);
  const atomById = new Map(atoms.map((atom) => [atom.atom_id, atom]));
  for (const field of ["current_clinical_state", "treatment_history", "current_medications", "risks_and_red_flags", "care_context"] as const) {
    if (!Array.isArray(snapshot[field])) {
      addViolation(violations, "malformed_projection", "Snapshot projection arrays must be arrays derived from core StateAtoms", undefined, "error", field);
      continue;
    }
    for (const projectedAtom of snapshot[field]) {
      const coreAtom = atomById.get(projectedAtom?.atom_id);
      if (!coreAtom || canonicalStringify(projectedAtom) !== canonicalStringify(coreAtom) || !expected[field].some((atom) => atom.atom_id === projectedAtom.atom_id)) {
        addViolation(violations, "projection_mismatch", "Snapshot projection arrays must not contain atoms outside the validated core StateAtoms", projectedAtom, "error", field);
      }
    }
  }
  if (!snapshot.evidence_map || typeof snapshot.evidence_map !== "object" || Array.isArray(snapshot.evidence_map)) {
    addViolation(violations, "malformed_evidence_map", "Snapshot evidence_map must be derived from core StateAtom evidence_refs", undefined, "error", "evidence_map");
  } else if (canonicalStringify(snapshot.evidence_map) !== canonicalStringify(expected.evidence_map)) {
    addViolation(violations, "evidence_map_mismatch", "Snapshot evidence_map must exactly match evidence refs derived from core StateAtoms", undefined, "error", "evidence_map");
  }
}

function atomIdentityInput(atom: StateAtom): unknown {
  const clone = deepClone(atom) as unknown as Record<string, unknown>;
  const provenance = clone.provenance as Record<string, unknown> | undefined;
  if (provenance) delete provenance.created_at;
  return clone;
}

function snapshotContentSeed(input: PatientStatePipelineInput, atoms: StateAtom[], reviewFlags: string[]): string {
  return digestPatientState({
    patient_id: input.patient_id,
    landmark_time: input.landmark_time,
    atoms: atoms.map(atomIdentityInput),
    review_flags: [...new Set(reviewFlags)].sort(),
  });
}

function stripDigestEphemeral(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => stripDigestEphemeral(item));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (["pipeline_trace", "snapshot_time", "locked_at", "validation_id", "snapshot_digest", "state_version"].includes(key)) continue;
      if (key === "created_at") continue;
      out[key] = stripDigestEphemeral(child);
    }
    return out;
  }
  return value;
}


function assertNoForbiddenBuildInput(value: unknown): void {
  const stack: unknown[] = [value];
  const visited = new WeakSet<object>();
  while (stack.length) {
    const current = stack.pop();
    if (typeof current === "string" && containsForbiddenPatientDecisionSource(current)) throw new Error("cohort_memory is forbidden for patient-level state build inputs");
    if (current && typeof current === "object") {
      if (visited.has(current)) continue;
      visited.add(current);
      if (Array.isArray(current)) {
        for (const item of current) stack.push(item);
      } else {
        for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
          if (/cohort[_\s-]*memory/i.test(key)) throw new Error("cohort_memory is forbidden for patient-level state build inputs");
          stack.push(child);
        }
      }
    }
  }
}

export function buildSnapshotDraft(input: PatientStatePipelineInput): PatientStateSnapshotDraft {
  assertNoForbiddenBuildInput(input);
  const snapshotTime = new Date().toISOString();
  const context = runPatientStatePipeline({ ...input, compilation_time: input.compilation_time ?? snapshotTime });
  const atoms = context.atoms;
  const observed = atoms.filter((atom) => atom.category === "observed_fact");
  const inferred = atoms.filter((atom) => atom.category === "inferred_state");
  const preferences = atoms.filter((atom) => atom.category === "patient_reported_belief_preference");
  const uncertainty = atoms.filter((atom) => atom.category === "uncertainty");
  const seed = `${input.patient_id}:${input.landmark_time ?? "unknown"}:${snapshotContentSeed(input, atoms, context.review_flags)}`;
  const derivedFields = derivedSnapshotFieldsFromAtoms(atoms);
  return {
    patient_id: input.patient_id,
    snapshot_id: newId("pss", seed),
    snapshot_time: snapshotTime,
    landmark_time: input.landmark_time,
    observed_facts: observed,
    inferred_state: inferred,
    patient_reported_beliefs_preferences: preferences,
    uncertainty,
    ...derivedFields,
    locked: false,
    review_flags: [...new Set(context.review_flags)],
    pipeline_trace: context.pipeline_trace,
  };
}

function addViolation(violations: PatientStateValidationViolation[], code: string, message: string, atom?: StateAtom, severity: PatientStateValidationViolation["severity"] = "error", field?: string): void {
  violations.push({ code, message, atom_id: atom?.atom_id, severity, field });
}

function isModelSafeEvidenceStatus(status: unknown): boolean {
  return status === "model_safe" || status === "model_facing";
}

export interface PatientStateValidationOptions {
  validation_time?: string;
}

export function validateSnapshotDraft(snapshotUnknown: unknown, options: PatientStateValidationOptions = {}): PatientStateValidationResult {
  const snapshot = snapshotUnknown as PatientStateSnapshotDraft;
  const validationId = newId("validation", canonicalStringify(snapshotUnknown));
  const validationTime = options.validation_time ?? new Date().toISOString();
  const violations: PatientStateValidationViolation[] = [];
  const missing = new Set<string>();
  const conflicts = new Set<string>();
  const reviewFlags = new Set<string>(Array.isArray(snapshot?.review_flags) ? snapshot.review_flags : []);

  if (!snapshot || typeof snapshot !== "object") {
    addViolation(violations, "invalid_snapshot", "Snapshot must be an object", undefined, "error");
  }
  if (typeof snapshot?.patient_id !== "string" || !snapshot.patient_id) addViolation(violations, "missing_patient_id", "Snapshot requires patient_id", undefined, "error", "patient_id");
  if ((snapshot as any)?.locked === true) addViolation(violations, "already_locked", "validate_snapshot expects a draft, not locked content", undefined, "warning", "locked");

  const atoms = snapshot && typeof snapshot === "object" ? flattenAtoms({
    observed_facts: Array.isArray(snapshot.observed_facts) ? snapshot.observed_facts : [],
    inferred_state: Array.isArray(snapshot.inferred_state) ? snapshot.inferred_state : [],
    patient_reported_beliefs_preferences: Array.isArray(snapshot.patient_reported_beliefs_preferences) ? snapshot.patient_reported_beliefs_preferences : [],
    uncertainty: Array.isArray(snapshot.uncertainty) ? snapshot.uncertainty : [],
  }) : [];

  if (snapshot && typeof snapshot === "object") validateDerivedSnapshotFields(snapshot, atoms, violations);

  for (const atom of atoms) {
    const canonical = canonicalEvidenceRefsForAtom(atom);
    for (const code of canonical.reason_codes) addViolation(violations, code, "StateAtom evidence refs must use a single canonical supporting_evidence_refs payload", atom, "error", "supporting_evidence_refs");
    const atomEvidenceRefs = canonical.refs;
    const knowledgeDecision = validateKnowledgeSupportedAtom(atom, validationTime);
    for (const code of knowledgeDecision.reason_codes) addViolation(violations, code, "Knowledge-supported inferred state failed governed admission validation", atom, "error", "inference_basis");
    if (atom.patient_id !== snapshot.patient_id) addViolation(violations, "atom_patient_mismatch", "StateAtom patient_id must match snapshot patient_id", atom, "error", "patient_id");
    if (containsForbiddenTreatmentRecommendation(atom.assertion) || (isKnowledgeSupportedAtom(atom) && /\b(?:eligible|eligibility|dose|candidate intervention|regulatory approval)\b/i.test(atom.assertion))) addViolation(violations, "treatment_recommendation_leak", "Patient-state atom contains treatment recommendation-like text", atom);
    if (atom.source_authority === "cohort_memory") addViolation(violations, "forbidden_cohort_memory", "Cohort memory cannot be used for patient-level state", atom, "error", "source_authority");
    if (atomEvidenceRefs.some((ref) => ref.source_type === "knowledge_chunk")) addViolation(violations, "knowledge_chunk_not_allowed", "knowledge_chunk evidence cannot support production patient-state lock", atom, "error", "evidence_refs");
    if (atomEvidenceRefs.some((ref) => ref.source_type === "unknown" || ref.source_authority === "unknown")) addViolation(violations, "unknown_source_type", "Unknown evidence source types cannot support production patient-state lock", atom, "error", "evidence_refs");
    if (atom.model_visibility !== "model_safe" || atomEvidenceRefs.some((ref) => !isModelSafeEvidenceStatus(ref.policy_status))) addViolation(violations, "non_model_safe_evidence", "Patient-state atoms must not expose audit-only, report-only, or blocked evidence as model-safe state", atom, "error", "model_visibility");
    if (atom.category === "observed_fact" && atomEvidenceRefs.length === 0) addViolation(violations, "unbound_observed_fact", "Observed facts require evidence_refs before lock", atom, "error", "evidence_refs");
    if (atom.category === "inferred_state") {
      if (!isKnowledgeSupportedAtom(atom) && (!Array.isArray(atom.basis_evidence_refs) || atom.basis_evidence_refs.length === 0)) addViolation(violations, "inference_missing_basis", "Inferred state requires basis_evidence_refs", atom, "error", "basis_evidence_refs");
      if (!Array.isArray(atom.assumptions) || atom.assumptions.length === 0) addViolation(violations, "inference_missing_assumptions", "Inferred state requires assumptions", atom, "error", "assumptions");
      if (atom.confidence < 0.5) addViolation(violations, "low_confidence_inference", "Low-confidence inference requires review", atom, "warning", "confidence");
    }
    if (atom.category === "uncertainty") {
      if (!atom.uncertainty?.uncertainty_type || !atom.uncertainty.explanation) addViolation(violations, "malformed_uncertainty", "Uncertainty atoms require type and explanation", atom, "error", "uncertainty");
      if (atom.uncertainty?.uncertainty_type === "missing_information") missing.add(atom.domain === "uncertainty" ? atom.assertion : atom.domain);
    }
    if (atom.conflict_group_id || atom.temporal?.status === "contradicted") conflicts.add(atom.conflict_group_id ?? atom.atom_id);
    if (atom.source_authority === "derived_memory" && atom.temporal?.status !== "contradicted") {
      const atomConcept = conceptKeyForAtom(atom);
      const ehrSameConcept = atoms.some((candidate) => candidate.patient_id === atom.patient_id && candidate.source_authority === "ehr_authoritative" && candidate.atom_id !== atom.atom_id && conceptKeyForAtom(candidate) === atomConcept);
      if (ehrSameConcept) addViolation(violations, "derived_memory_authority_override", "Derived memory cannot override EHR-authoritative state for the same clinical concept", atom, "error", "source_authority");
    }
  }

  for (const flag of reviewFlags) {
    if (flag.startsWith("missing_information:")) missing.add(flag.slice("missing_information:".length));
    if (flag.startsWith("unresolved_conflict:")) conflicts.add(flag.slice("unresolved_conflict:".length));
    if (flag.startsWith("knowledge_chunk_not_allowed:")) addViolation(violations, "knowledge_chunk_not_allowed", "knowledge_chunk evidence cannot support production patient-state lock", undefined, "error", "review_flags");
    if (flag.startsWith("unknown_source_type:")) addViolation(violations, "unknown_source_type", "Unknown evidence source types cannot support production patient-state lock", undefined, "error", "review_flags");
  }

  const hasErrors = violations.some((violation) => violation.severity === "error");
  const hasLockablePatientStateAtom = atoms.some((atom) => atom.category !== "uncertainty");
  return {
    validation_id: validationId,
    valid: !hasErrors,
    lock_ready: !hasErrors && hasLockablePatientStateAtom,
    checked_at: validationTime,
    violations,
    missing_information: [...missing],
    unresolved_conflicts: [...conflicts],
    review_flags: [...reviewFlags],
    snapshot_digest_preview: digestPatientState(snapshotUnknown),
  };
}

function lockedDigestInput(snapshot: PatientStateSnapshotDraft, _validation: PatientStateValidationResult): unknown {
  const clone = stripDigestEphemeral(snapshot) as Record<string, unknown>;
  clone.locked = true;
  clone.digest_schema_version = PATIENT_STATE_DIGEST_SCHEMA_VERSION;
  return clone;
}

export async function lockSnapshotDraft(snapshot: PatientStateSnapshotDraft, validation: PatientStateValidationResult, store: SnapshotStore = defaultSnapshotStore): Promise<LockedPatientStateSnapshot> {
  const recomputed = validateSnapshotDraft(snapshot);
  if (!validation?.valid || !validation.lock_ready) throw new Error("Cannot lock invalid or not lock-ready PatientStateSnapshot draft");
  if (validation.validation_id !== recomputed.validation_id || validation.snapshot_digest_preview !== recomputed.snapshot_digest_preview) {
    throw new Error("Validation result does not match the PatientStateSnapshot draft being locked");
  }
  if (!recomputed.valid || !recomputed.lock_ready) throw new Error("Cannot lock snapshot because recomputed validation failed");
  if (snapshot.locked) throw new Error("Snapshot is already locked");
  const lockInput = materializeEvidenceRefAliases(snapshot);
  const now = new Date().toISOString();
  const digest = digestPatientState(lockedDigestInput(lockInput, validation));
  const locked: LockedPatientStateSnapshot = {
    ...lockInput,
    locked: true,
    locked_at: now,
    validation_id: validation.validation_id,
    state_version: `psv-${digest.slice("sha256:".length, "sha256:".length + 12)}`,
    snapshot_digest: digest,
    digest_schema_version: PATIENT_STATE_DIGEST_SCHEMA_VERSION,
  };
  return store.putLocked(deepFreeze(locked));
}

export async function getLockedSnapshot(selector: { snapshot_id?: string; patient_id?: string; landmark_time?: string }, store: SnapshotStore = defaultSnapshotStore): Promise<LockedPatientStateSnapshot | null> {
  if (!selector.snapshot_id && !selector.patient_id) return null;
  return store.getLocked(selector);
}

function atomMap(atoms: StateAtom[]): Map<string, StateAtom> {
  return new Map(atoms.map((atom) => [atom.atom_id, atom]));
}

const CORE_ATOM_DIFF_FIELDS = ["patient_id", "category", "domain", "assertion", "normalized", "temporal", "source_authority", "evidence_refs", "supporting_evidence_refs", "confidence", "uncertainty", "assumptions", "basis_evidence_refs", "inference_basis", "model_visibility", "conflict_group_id"] as const;

export function diffSnapshots(before: LockedPatientStateSnapshot, after: LockedPatientStateSnapshot): PatientStateDiffResult {
  const beforeMap = atomMap(flattenAtoms(before));
  const afterMap = atomMap(flattenAtoms(after));
  const added_atoms: StateAtom[] = [];
  const removed_atoms: StateAtom[] = [];
  const changed_atoms: Array<{ before: StateAtom; after: StateAtom; changed_fields: string[] }> = [];
  for (const [id, atom] of afterMap) {
    const prev = beforeMap.get(id);
    if (!prev) added_atoms.push(atom);
    else {
      const fields = CORE_ATOM_DIFF_FIELDS.filter((field) => canonicalStringify((prev as any)[field]) !== canonicalStringify((atom as any)[field]));
      if (fields.length === 0) continue;
      changed_atoms.push({ before: prev, after: atom, changed_fields: fields });
    }
  }
  for (const [id, atom] of beforeMap) if (!afterMap.has(id)) removed_atoms.push(atom);
  const beforeFlags = new Set(before.review_flags ?? []);
  const afterFlags = new Set(after.review_flags ?? []);
  return {
    before_snapshot_id: before.snapshot_id,
    after_snapshot_id: after.snapshot_id,
    added_atoms,
    removed_atoms,
    changed_atoms,
    evidence_changes: changed_atoms.filter((change) => change.changed_fields.includes("evidence_refs") || change.changed_fields.includes("supporting_evidence_refs") || change.changed_fields.includes("inference_basis")).map((change) => change.after.atom_id),
    uncertainty_changes: [...added_atoms, ...removed_atoms].filter((atom) => atom.category === "uncertainty").map((atom) => atom.atom_id),
    review_flag_changes: {
      added: [...afterFlags].filter((flag) => !beforeFlags.has(flag)),
      removed: [...beforeFlags].filter((flag) => !afterFlags.has(flag)),
    },
  };
}

export function computeBeliefDeviation(snapshot: LockedPatientStateSnapshot, baseline?: LockedPatientStateSnapshot): BeliefDeviationResult {
  const atoms = flattenAtoms(snapshot);
  const contributors: BeliefDeviationContributor[] = [];
  const add = (code: string, label: string, weight: number, atom_id?: string) => contributors.push({ code, label, weight, atom_id });
  for (const atom of atoms) {
    const atomEvidenceRefs = canonicalEvidenceRefsForAtom(atom).refs;
    if (atom.category === "observed_fact" && atomEvidenceRefs.length === 0) add("evidence_gap", "Observed fact lacks evidence", 0.25, atom.atom_id);
    if (atom.category === "uncertainty") add("uncertainty", atom.uncertainty?.explanation ?? atom.assertion, 0.08, atom.atom_id);
    if (atom.temporal.status === "contradicted" || atom.conflict_group_id) add("conflict", "Unresolved conflict", 0.2, atom.atom_id);
    if (atom.category === "inferred_state") add("inference_load", "Inferred-state load", 0.04, atom.atom_id);
  }
  for (const flag of snapshot.review_flags ?? []) {
    if (/missing_information/.test(flag)) add("missing_information", flag, 0.12);
    if (/unresolved_conflict/.test(flag)) add("review_conflict", flag, 0.18);
  }
  if (baseline && "snapshot_digest" in baseline && "snapshot_digest" in snapshot && baseline.snapshot_digest !== snapshot.snapshot_digest) add("lock_drift", "Locked snapshot digest differs from baseline", 0.1);
  const score = Math.min(1, Number(contributors.reduce((sum, contributor) => sum + contributor.weight, 0).toFixed(3)));
  const severity = score === 0 ? "none" : score < 0.25 ? "low" : score < 0.6 ? "medium" : "high";
  return { score, severity, contributors, computed_at: new Date().toISOString() };
}

export function snapshotCounts(snapshot: PatientStateSnapshotDraft | LockedPatientStateSnapshot): Record<string, number> {
  return {
    observed_facts: snapshot.observed_facts.length,
    inferred_state: snapshot.inferred_state.length,
    patient_reported_beliefs_preferences: snapshot.patient_reported_beliefs_preferences.length,
    uncertainty: snapshot.uncertainty.length,
    risks_and_red_flags: snapshot.risks_and_red_flags.length,
  };
}

export function evidenceCoverage(snapshot: PatientStateSnapshotDraft | LockedPatientStateSnapshot): { total_atoms: number; atoms_with_evidence: number; atoms_without_evidence: number } {
  const atoms = flattenAtoms(snapshot);
  const atoms_with_evidence = atoms.filter((atom) => canonicalEvidenceRefsForAtom(atom).refs.length > 0).length;
  return { total_atoms: atoms.length, atoms_with_evidence, atoms_without_evidence: atoms.length - atoms_with_evidence };
}
