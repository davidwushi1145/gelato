import { canonicalizeJsonV1, sha256DigestCanonicalJsonV1 } from "@gelato/schemas";
import type { AdoptedOutputValidator, StageArtifactOutput } from "../runtime/artifact-store.js";

export const PATIENT_STATE_REPLAY_PROJECTION_VERSION = "patient_state_replay_projection.v1" as const;

export type PatientStateReplayArtifactKind = "draft" | "validation" | "locked";

const ATOM_ARRAYS = [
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

const ROOT_PATHS: Readonly<Record<PatientStateReplayArtifactKind, readonly string[]>> = Object.freeze({
  draft: Object.freeze(["/snapshot_time", "/pipeline_trace"]),
  validation: Object.freeze(["/validation_id", "/checked_at", "/snapshot_digest_preview"]),
  locked: Object.freeze(["/snapshot_time", "/pipeline_trace", "/locked_at", "/validation_id"]),
});

export interface PatientStateReplayProjection<T = unknown> {
  readonly schema_version: typeof PATIENT_STATE_REPLAY_PROJECTION_VERSION;
  readonly artifact_kind: PatientStateReplayArtifactKind;
  readonly excluded_pointers: readonly string[];
  readonly value: T;
  readonly semantic_digest: string;
}

export type PatientStateRecoveryReplay = Partial<Readonly<Record<PatientStateReplayArtifactKind, unknown>>>;

const RECOVERY_ARTIFACT_KINDS: Readonly<Record<string, PatientStateReplayArtifactKind>> = Object.freeze({
  patient_state_draft: "draft",
  patient_state_validation: "validation",
  locked_snapshot: "locked",
});

function record(value: unknown, code: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(code);
  return value as Record<string, unknown>;
}

function decodePointerToken(token: string): string {
  return token.replaceAll("~1", "/").replaceAll("~0", "~");
}

function removePointer(root: unknown, pointer: string): void {
  if (!pointer.startsWith("/") || pointer === "/") throw new Error(`patient_state_projection_unknown_path:${pointer}`);
  const tokens = pointer.slice(1).split("/").map(decodePointerToken);
  let current: unknown = root;
  for (const token of tokens.slice(0, -1)) {
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(token) || Number(token) >= current.length) throw new Error(`patient_state_projection_unknown_path:${pointer}`);
      current = current[Number(token)];
    } else {
      const parent = record(current, `patient_state_projection_unknown_path:${pointer}`);
      if (!Object.hasOwn(parent, token)) throw new Error(`patient_state_projection_unknown_path:${pointer}`);
      current = parent[token];
    }
  }
  const leaf = tokens.at(-1)!;
  const parent = record(current, `patient_state_projection_unknown_path:${pointer}`);
  if (!Object.hasOwn(parent, leaf)) throw new Error(`patient_state_projection_unknown_path:${pointer}`);
  delete parent[leaf];
}

export function patientStateReplayExclusionPointers(
  kind: PatientStateReplayArtifactKind,
  value: unknown,
): readonly string[] {
  const body = record(value, "patient_state_projection_expected_object");
  const pointers = [...ROOT_PATHS[kind]];
  if (kind !== "validation") {
    for (const arrayName of ATOM_ARRAYS) {
      const atoms = body[arrayName];
      if (!Array.isArray(atoms)) throw new Error(`patient_state_projection_unknown_path:/${arrayName}`);
      for (let index = 0; index < atoms.length; index += 1) {
        pointers.push(`/${arrayName}/${index}/provenance/created_at`);
      }
    }
  }
  return Object.freeze(pointers);
}

export function projectPatientStateReplay<T>(
  kind: PatientStateReplayArtifactKind,
  value: T,
  reviewedPointers?: readonly string[],
): PatientStateReplayProjection<T> {
  const expected = patientStateReplayExclusionPointers(kind, value);
  const pointers = reviewedPointers ?? expected;
  if (canonicalizeJsonV1(pointers) !== canonicalizeJsonV1(expected)) {
    throw new Error("patient_state_projection_unreviewed_path_set");
  }
  const projected = structuredClone(value);
  for (const pointer of pointers) removePointer(projected, pointer);
  return Object.freeze({
    schema_version: PATIENT_STATE_REPLAY_PROJECTION_VERSION,
    artifact_kind: kind,
    excluded_pointers: Object.freeze([...pointers]),
    value: projected,
    semantic_digest: sha256DigestCanonicalJsonV1(projected),
  });
}

export function assertPatientStateHostRefsOnly(input: unknown): asserts input is Record<string, unknown> {
  const body = record(input, "patient_state_host_input_expected_object");
  for (const forbidden of ["evidence_bundle", "semantic_features", "snapshot", "validation"] as const) {
    if (Object.hasOwn(body, forbidden)) throw new Error(`patient_state_host_forbidden_body:${forbidden}`);
  }
}

export function assertPatientStateReplayEquivalent(
  kind: PatientStateReplayArtifactKind,
  left: unknown,
  right: unknown,
): void {
  const leftProjection = projectPatientStateReplay(kind, left);
  const rightProjection = projectPatientStateReplay(kind, right);
  if (leftProjection.semantic_digest !== rightProjection.semantic_digest) {
    throw new Error("patient_state_projection_semantic_mismatch");
  }
}

/** Recovery validator for exact orphan outputs using only the reviewed replay projection. */
export function createPatientStateRecoveryEquivalenceValidator(replay: PatientStateRecoveryReplay): AdoptedOutputValidator {
  return (outputs: readonly StageArtifactOutput[]): void => {
    for (const output of outputs) {
      const kind = RECOVERY_ARTIFACT_KINDS[output.artifact.artifactKind];
      if (kind === undefined) throw new Error(`patient_state_recovery_artifact_kind_unsupported:${output.artifact.artifactKind}`);
      const replayed = replay[kind];
      if (replayed === undefined) throw new Error(`patient_state_recovery_replay_missing:${kind}`);
      assertPatientStateReplayEquivalent(kind, JSON.parse(output.artifact.canonicalText), replayed);
    }
  };
}
