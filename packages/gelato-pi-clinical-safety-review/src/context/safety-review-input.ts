import {
  canonicalizeJsonV1,
  validateCandidatePackageCanonicalIdentityV1,
  type CandidatePackageV1,
  type PlannerRunBindingV1,
} from "@gelato/schemas";
import { normalizeCategoricalStatus, normalizeMedicationCode, normalizeSubstanceCode } from "../checks/normalize-medication.ts";

/**
 * Normalized, structural view of the locked snapshot. The snapshot itself stays
 * typed `unknown` at the resolver boundary (D2: no hard dependency on
 * `LockedPatientStateSnapshot`); only the fields the checks actually read are
 * extracted, defensively.
 */
export interface SafetySnapshotBiomarkerV1 {
  readonly code: string;
  readonly status: string;
}

export interface SafetySnapshotPlannedDoseV1 {
  readonly medication_code: string;
  /** Absent when the snapshot entry carries no readable numeric dose (incomparable → fail closed in dose-range). */
  readonly dose?: number;
  /** Absent when the snapshot entry carries no readable unit (incomparable → fail closed in dose-range). */
  readonly unit?: string;
}

export interface SafetySnapshotViewV1 {
  readonly allergy_codes: readonly string[];
  readonly active_medication_codes: readonly string[];
  readonly biomarkers: readonly SafetySnapshotBiomarkerV1[];
  readonly planned_doses: readonly SafetySnapshotPlannedDoseV1[];
  /**
   * True when the snapshot carried allergy facts that could not be resolved to a
   * code (real patient-state allergy atoms often have no `normalized.code`). The
   * allergy check can then never rule out a contraindication, so it must fail
   * closed to require_review rather than silently allow.
   */
  readonly unresolved_allergy_facts: boolean;
  /**
   * True when the snapshot carried active-medication facts that could not be
   * resolved to a code. The interaction check must fail closed to require_review
   * rather than silently allow an unverifiable drug-drug interaction.
   */
  readonly unresolved_active_medication_facts: boolean;
}

/** Shape returned by the trusted merged input resolver (snapshot + optional bundle). */
export interface ResolvedSafetyReviewInputsV1 {
  readonly locked_snapshot: unknown;
  readonly evidence_bundle?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function readCode(entry: unknown, keys: readonly string[]): string | undefined {
  if (typeof entry === "string" && entry.length > 0) return entry;
  if (!isRecord(entry)) return undefined;
  for (const key of keys) {
    const candidate = entry[key];
    if (typeof candidate === "string" && candidate.length > 0) return candidate;
  }
  return undefined;
}

function readNumber(entry: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const candidate = entry[key];
    if (typeof candidate === "number" && Number.isFinite(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Read a status/result value that may be encoded as a string, number, or boolean
 * (a completed test result such as `{ value: 55 }` is a real, non-pending result;
 * accepting only strings would mis-file it as the "unknown" sentinel).
 */
function readStatusValue(entry: unknown, keys: readonly string[]): string | undefined {
  if (!isRecord(entry)) return undefined;
  for (const key of keys) {
    const candidate = entry[key];
    if (typeof candidate === "string" && candidate.length > 0) return candidate;
    if (typeof candidate === "number" && Number.isFinite(candidate)) return String(candidate);
    if (typeof candidate === "boolean") return String(candidate);
  }
  return undefined;
}

/**
 * Normalize an observation status/result token; anything unreadable or empty
 * (including padded " unknown ") lands on the "unknown" sentinel so downstream
 * gates fail safe.
 */
function normalizeObservationStatus(status: string | undefined): string {
  const normalized = normalizeCategoricalStatus(status ?? "");
  return normalized.length > 0 ? normalized : "unknown";
}

/**
 * StateAtom lifecycle statuses that mark a medication as definitively NOT active
 * (`StateAtomStatus`). A medication is treated as active — and so drives
 * interaction/duplicate checks — unless its lifecycle is one of these; an
 * absent, `active`, `unknown`, or unrecognized lifecycle is included (fail closed).
 */
const INACTIVE_MEDICATION_LIFECYCLES = new Set(["historical", "resolved", "superseded", "contradicted"]);

function isInactiveMedicationLifecycle(lifecycle: string | undefined): boolean {
  return lifecycle !== undefined && INACTIVE_MEDICATION_LIFECYCLES.has(lifecycle);
}

/**
 * StateAtom channels of a patient-state snapshot (core channels plus the
 * derived projections; projections are subsets of the core channels, so
 * scanning both only dedupes). See `LockedPatientStateSnapshot` in
 * Gelato pi-patient-state — kept as string keys here because the snapshot
 * stays `unknown` at this boundary (D2: no hard type dependency).
 */
const STATE_ATOM_CHANNEL_KEYS = [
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

interface ExtractedAtomV1 {
  readonly channel: string;
  readonly domain: string;
  /** Absent when the atom carries no `normalized.code` (real allergy/medication atoms often do not). */
  readonly code?: string;
  readonly status: string;
  /** Original assertion text, when available, for conservative uncoded-fact classification. */
  readonly assertion?: string;
  readonly lifecycle?: string;
}

/**
 * Read the fields the safety checks need from one StateAtom-shaped entry. The
 * code is intentionally optional: a real allergy or medication atom frequently
 * has no `normalized.code`, and the caller must treat an uncoded safety-critical
 * atom as an unresolved fact (fail closed) rather than silently drop it.
 */
function readStateAtom(entry: unknown, channel: string): ExtractedAtomV1 | undefined {
  if (!isRecord(entry)) return undefined;
  const domain = typeof entry.domain === "string" && entry.domain.length > 0 ? entry.domain : undefined;
  if (!domain) return undefined;
  const assertion = typeof entry.assertion === "string" && entry.assertion.length > 0 ? entry.assertion : undefined;
  const normalized = isRecord(entry.normalized) ? entry.normalized : undefined;
  const code = normalized ? readCode(normalized, ["code"]) : undefined;
  const status = normalized ? readStatusValue(normalized, ["value"]) : undefined;
  const temporal = isRecord(entry.temporal) ? entry.temporal : undefined;
  const lifecycle = temporal ? readCode(temporal, ["status"]) : undefined;
  return {
    channel,
    domain,
    ...(code ? { code } : {}),
    status: normalizeObservationStatus(status),
    ...(assertion ? { assertion } : {}),
    ...(lifecycle ? { lifecycle: normalizeObservationStatus(lifecycle) } : {}),
  };
}

function isConservativeNegativeAllergyAssertion(assertion: string | undefined): boolean {
  if (!assertion) return false;
  const trimmed = assertion.trim().toLowerCase();
  if (trimmed.includes("?")) return false;
  if (/\b(?:possible|uncertain|unknown|maybe|reported|suspected)\b/.test(trimmed)) return false;
  if (/\brule[-\s]+out\b/.test(trimmed)) return false;

  const normalized = trimmed
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (
    normalized === "nkda" ||
    normalized === "no known drug allergies" ||
    normalized === "no known allergies" ||
    normalized === "allergy no known drug allergies" ||
    normalized === "allergies no known drug allergies"
  );
}

/** Extract the normalized facts the internal checks read; tolerant to absent fields. */
export function extractSnapshotView(snapshot: unknown): SafetySnapshotViewV1 {
  const record = isRecord(snapshot) ? snapshot : {};

  const allergyCodes = new Set<string>();
  const medicationCodes = new Set<string>();
  let unresolvedAllergyFacts = false;
  let unresolvedActiveMedicationFacts = false;
  const biomarkers: SafetySnapshotBiomarkerV1[] = [];
  const biomarkerKeys = new Set<string>();
  const addBiomarker = (code: string, status: string): void => {
    // NUL separator: normalized codes/statuses can contain spaces but never NUL.
    const key = `${code}\u0000${status}`;
    if (biomarkerKeys.has(key)) return;
    biomarkerKeys.add(key);
    biomarkers.push({ code, status });
  };

  // Pass 1 — real patient-state snapshots: StateAtom channels with codes under
  // `atom.normalized.code`. A locked snapshot has NO flat allergies/biomarkers
  // arrays, so skipping this pass would extract an empty view and silently
  // fail open on every contraindication check.
  for (const channel of STATE_ATOM_CHANNEL_KEYS) {
    for (const entry of asArray(record[channel])) {
      const atom = readStateAtom(entry, channel);
      if (!atom) continue;
      if (atom.domain === "allergy") {
        // A recorded allergy stays disqualifying regardless of lifecycle status.
        // An allergy atom with no resolvable code cannot be matched to a rule, so
        // surface it as an unresolved fact — never silently drop it.
        if (atom.code) allergyCodes.add(normalizeSubstanceCode(atom.code));
        else if (atom.channel === "uncertainty" || !isConservativeNegativeAllergyAssertion(atom.assertion)) {
          unresolvedAllergyFacts = true;
        }
        continue;
      }
      if (atom.domain === "medication") {
        // current_medications is the active projection by construction; elsewhere
        // a medication is active unless its lifecycle is definitively inactive, so
        // ambiguous/unrecognized lifecycles still drive interaction checks (fail
        // closed). An active medication with no resolvable code is an unresolved
        // fact, not "no active medication".
        const active = atom.channel === "current_medications" || !isInactiveMedicationLifecycle(atom.lifecycle);
        if (!active) continue;
        if (atom.code) medicationCodes.add(normalizeMedicationCode(atom.code));
        else unresolvedActiveMedicationFacts = true;
        continue;
      }
      // Every other domain lands on the observation channel the checks read as
      // "biomarkers" (biomarker gates, organ function, completed tests). An
      // uncoded observation cannot be matched; the biomarker-gated checks already
      // fail closed to require_review when the expected code is absent.
      if (atom.code) addBiomarker(normalizeMedicationCode(atom.code), atom.status);
    }
  }

  // Pass 2 — flat stub shape (tests / simple hosts): top-level arrays with
  // direct code fields. Both passes feed the same sets, so mixed shapes merge.
  for (const entry of asArray(record.allergies)) {
    const code = readCode(entry, ["substance_code", "code", "allergen_code"]);
    if (code) allergyCodes.add(normalizeSubstanceCode(code));
    if (isRecord(entry)) {
      for (const sub of asArray(entry.substance_codes)) {
        if (typeof sub === "string" && sub.length > 0) allergyCodes.add(normalizeSubstanceCode(sub));
      }
    }
  }

  // current_medications appears in both passes: StateAtom entries are consumed by
  // pass 1 and carry no flat code fields, so pass 2 only picks up flat-shaped hosts.
  // `active_medications` / `current_medications` assert active membership by their
  // name (matching pass 1's current_medications handling), so their entries are
  // always active; only the generic `medications` list may mix lifecycles, so an
  // explicit inactive status is honored there (entries with no status stay included).
  for (const key of ["active_medications", "medications", "current_medications"] as const) {
    const honorInactiveStatus = key === "medications";
    for (const entry of asArray(record[key])) {
      const code = readCode(entry, ["medication_code", "code"]);
      if (!code) continue;
      if (honorInactiveStatus) {
        const temporalLifecycle = isRecord(entry) && isRecord(entry.temporal) ? readCode(entry.temporal, ["status", "lifecycle"]) : undefined;
        const lifecycle = temporalLifecycle ?? readCode(entry, ["status", "lifecycle"]);
        if (lifecycle && isInactiveMedicationLifecycle(normalizeObservationStatus(lifecycle))) continue;
      }
      medicationCodes.add(normalizeMedicationCode(code));
    }
  }

  for (const entry of asArray(record.biomarkers)) {
    const code = readCode(entry, ["biomarker_code", "code"]);
    if (!code) continue;
    const status = readStatusValue(entry, ["status", "value", "result"]);
    // Normalize observation/biomarker/test codes the SAME way as medication/allergy
    // codes so biomarker-gated checks match conventional uppercase coding (e.g.
    // `biomarker:EGFR`). An absent/unreadable status stays the "unknown" sentinel so
    // the regulatory gate can fail safe (require_review) rather than silently allow.
    addBiomarker(normalizeMedicationCode(code), normalizeObservationStatus(status));
  }

  const plannedDoses: SafetySnapshotPlannedDoseV1[] = [];
  for (const entry of asArray(record.planned_doses)) {
    if (!isRecord(entry)) continue;
    const code = readCode(entry, ["medication_code", "code"]);
    // Without a medication code the entry can never match a dose rule; with one,
    // keep it even when dose/unit are unreadable so dose-range can escalate the
    // incomparable dose to require_review instead of silently allowing it.
    if (!code) continue;
    const dose = readNumber(entry, ["dose", "value", "amount"]);
    const unit = readCode(entry, ["unit"]);
    plannedDoses.push({
      medication_code: normalizeMedicationCode(code),
      ...(dose !== undefined ? { dose } : {}),
      ...(unit ? { unit } : {}),
    });
  }

  return {
    allergy_codes: [...allergyCodes].sort(),
    active_medication_codes: [...medicationCodes].sort(),
    biomarkers: [...biomarkers].sort((left, right) => (left.code < right.code ? -1 : left.code > right.code ? 1 : left.status < right.status ? -1 : left.status > right.status ? 1 : 0)),
    planned_doses: [...plannedDoses].sort((left, right) => (left.medication_code < right.medication_code ? -1 : left.medication_code > right.medication_code ? 1 : 0)),
    unresolved_allergy_facts: unresolvedAllergyFacts,
    unresolved_active_medication_facts: unresolvedActiveMedicationFacts,
  };
}

function bindingEquals(left: PlannerRunBindingV1, right: PlannerRunBindingV1): boolean {
  return canonicalizeJsonV1(left) === canonicalizeJsonV1(right);
}

/**
 * Validate a resolver-proven candidate package against the call binding (B/G).
 * Recomputes canonical identity (digest/id) so a tampered or stale package fails
 * closed, and asserts the package binding/lineage equals the call binding.
 */
export function assertResolvedCandidatePackage(pkg: unknown, binding: PlannerRunBindingV1): CandidatePackageV1 {
  const validation = validateCandidatePackageCanonicalIdentityV1(pkg);
  if (!validation.ok) throw new Error(`candidate_package_invalid:${validation.errors.map((error) => error.code).join(",")}`);
  const candidatePackage = validation.value;
  if (!bindingEquals(candidatePackage.binding, binding)) throw new Error("candidate_package_binding_mismatch");
  if (candidatePackage.snapshot_digest !== binding.snapshot_digest) throw new Error("candidate_package_snapshot_digest_binding_mismatch");
  if (candidatePackage.evidence_bundle_digest !== binding.evidence_bundle_digest) throw new Error("candidate_package_evidence_bundle_digest_binding_mismatch");
  if (candidatePackage.objective_id !== binding.objective_id) throw new Error("candidate_package_objective_id_binding_mismatch");
  if (candidatePackage.objective_digest !== binding.objective_digest) throw new Error("candidate_package_objective_digest_binding_mismatch");
  if (candidatePackage.treatment_region !== binding.treatment_region) throw new Error("candidate_package_treatment_region_binding_mismatch");
  if (candidatePackage.practice_region !== binding.practice_region) throw new Error("candidate_package_practice_region_binding_mismatch");
  return candidatePackage;
}

/**
 * Validate the resolved snapshot against the binding; ties snapshot to the run.
 * Mirrors the planner's own trusted boundary (`requireLockedSnapshot` in
 * oncoloop-pi-intervention-planner): an unlocked draft, or a snapshot missing or
 * mismatching its identity fields, must never drive contraindication checks (M2).
 */
export function assertResolvedSnapshot(snapshot: unknown, binding: PlannerRunBindingV1): SafetySnapshotViewV1 {
  if (!isRecord(snapshot)) throw new Error("locked_snapshot_expected_object");
  if (snapshot.locked !== true) throw new Error("locked_snapshot_not_locked");
  for (const key of ["patient_id", "snapshot_id", "snapshot_digest", "state_version", "validation_id"] as const) {
    if (typeof snapshot[key] !== "string" || snapshot[key].length === 0) throw new Error(`locked_snapshot_missing_${key}`);
  }
  if (snapshot.patient_id !== binding.patient_id) throw new Error("locked_snapshot_patient_id_binding_mismatch");
  if (snapshot.snapshot_id !== binding.snapshot_id) throw new Error("locked_snapshot_snapshot_id_binding_mismatch");
  if (snapshot.snapshot_digest !== binding.snapshot_digest) throw new Error("locked_snapshot_digest_binding_mismatch");
  return extractSnapshotView(snapshot);
}

/**
 * Validate the resolved evidence bundle's identity against the binding when the
 * resolver returns one. P0 checks do not read bundle content yet, so absence is
 * tolerated; but a PRESENT bundle whose identity contradicts the binding is a
 * resolver fault and must fail closed before any future consumer trusts it.
 */
export function assertResolvedEvidenceBundle(evidenceBundle: unknown, binding: PlannerRunBindingV1): void {
  if (evidenceBundle === undefined || evidenceBundle === null) return;
  if (!isRecord(evidenceBundle)) throw new Error("evidence_bundle_expected_object");
  // Accept either the bare bundle artifact or a wrapper carrying it (the same
  // shapes the planner boundary reads).
  const artifact = isRecord(evidenceBundle.evidence_bundle_artifact) ? evidenceBundle.evidence_bundle_artifact : evidenceBundle;
  const bundleId = artifact.evidence_bundle_id;
  const bundleDigest = artifact.evidence_bundle_digest;
  if (typeof bundleId !== "string" || bundleId.length === 0) throw new Error("evidence_bundle_missing_evidence_bundle_id");
  if (typeof bundleDigest !== "string" || bundleDigest.length === 0) throw new Error("evidence_bundle_missing_evidence_bundle_digest");
  if (bundleId !== binding.evidence_bundle_id) throw new Error("evidence_bundle_id_binding_mismatch");
  if (bundleDigest !== binding.evidence_bundle_digest) throw new Error("evidence_bundle_digest_binding_mismatch");
}
