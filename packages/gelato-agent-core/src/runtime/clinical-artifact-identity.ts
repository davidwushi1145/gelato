import { createHash } from "node:crypto";
import {
  validateEvidenceBundleContainerV2,
  validateTrustedEvidenceBundleArtifactV1,
  type EvidenceBundleArtifactV1,
  type EvidenceBundleContainerV2,
} from "@gelato/schemas";
import {
  PATIENT_STATE_DIGEST_SCHEMA_VERSION,
  validateSnapshotDraft,
  type LockedPatientStateSnapshot,
  type PatientStateSnapshotDraft,
} from "@gelato/pi-patient-state";
import { canonicalJson, digestCanonical, type JsonValue } from "./canonical-identity.js";

type UnknownRecord = Record<string, unknown>;

function record(value: unknown, code: string): UnknownRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(code);
  return value as UnknownRecord;
}

function jsonClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function sameDigest(left: string, right: string): boolean {
  return left.replace(/^sha256:/, "") === right.replace(/^sha256:/, "");
}

function stripPatientStateDigestEphemeral(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripPatientStateDigestEphemeral);
  if (typeof value !== "object" || value === null) return value;
  const result: UnknownRecord = {};
  for (const [key, child] of Object.entries(value as UnknownRecord)) {
    if (["pipeline_trace", "snapshot_time", "locked_at", "validation_id", "snapshot_digest", "state_version"].includes(key)
      || key === "created_at") continue;
    result[key] = stripPatientStateDigestEphemeral(child);
  }
  return result;
}

function patientStateDigest(value: unknown): string {
  const canonical = canonicalJson(value as JsonValue);
  return `sha256:${createHash("sha256").update(`${PATIENT_STATE_DIGEST_SCHEMA_VERSION}:${canonical}`).digest("hex")}`;
}

/** Private trusted-host boundary check. It deliberately validates the full
 * canonical clinical body instead of accepting the artifact's identity
 * scalars as proof of that body. */
export function assertEvidenceBundleClinicalIdentity(
  value: unknown,
  expected?: Readonly<{ artifactRef?: string; semanticDigest?: string }>,
): asserts value is EvidenceBundleArtifactV1<EvidenceBundleContainerV2> {
  const validation = validateTrustedEvidenceBundleArtifactV1<EvidenceBundleContainerV2>(value, {
    inputBoundary: "trusted_host_closure",
  });
  if (!validation.ok || !validateEvidenceBundleContainerV2(validation.value.bundle).ok) {
    throw new Error("evidence_bundle_clinical_identity_invalid");
  }
  const artifact = validation.value;
  if ((expected?.artifactRef !== undefined && artifact.evidence_bundle_ref !== expected.artifactRef)
    || (expected?.semanticDigest !== undefined && !sameDigest(artifact.evidence_bundle_digest, expected.semanticDigest))) {
    throw new Error("evidence_bundle_clinical_identity_invalid");
  }
}

/** Rebuilds the package's locked digest domain from validated core atoms and
 * their derived projections/evidence map. Ambient lock fields are excluded by
 * the same rules used by the PatientState package. */
export function assertLockedSnapshotClinicalIdentity(
  value: unknown,
  expected?: Readonly<{ artifactRef?: string; semanticDigest?: string; schemaVersion?: string }>,
): asserts value is LockedPatientStateSnapshot {
  const locked = record(value, "locked_snapshot_clinical_identity_invalid");
  if (locked.locked !== true
    || typeof locked.patient_id !== "string" || locked.patient_id.length === 0
    || typeof locked.snapshot_id !== "string" || locked.snapshot_id.length === 0
    || typeof locked.snapshot_digest !== "string"
    || typeof locked.state_version !== "string"
    || typeof locked.validation_id !== "string" || locked.validation_id.length === 0
    || typeof locked.locked_at !== "string" || locked.locked_at.length === 0
    || locked.digest_schema_version !== PATIENT_STATE_DIGEST_SCHEMA_VERSION) {
    throw new Error("locked_snapshot_clinical_identity_invalid");
  }

  const draft = jsonClone(locked) as UnknownRecord;
  delete draft.locked_at;
  delete draft.validation_id;
  delete draft.state_version;
  delete draft.snapshot_digest;
  delete draft.digest_schema_version;
  draft.locked = false;
  const validation = validateSnapshotDraft(draft as unknown as PatientStateSnapshotDraft, {
    validation_time: typeof locked.locked_at === "string" ? locked.locked_at : undefined,
  });
  if (!validation.valid || !validation.lock_ready) throw new Error("locked_snapshot_clinical_identity_invalid");

  const digestInput = stripPatientStateDigestEphemeral(draft) as UnknownRecord;
  digestInput.locked = true;
  digestInput.digest_schema_version = PATIENT_STATE_DIGEST_SCHEMA_VERSION;
  const digest = patientStateDigest(digestInput);
  const expectedRef = `locked_snapshot_ref_${digestCanonical({ snapshot_id: locked.snapshot_id })}`;
  const expectedStateVersion = `psv-${digest.slice("sha256:".length, "sha256:".length + 12)}`;
  if (locked.snapshot_digest !== digest
    || locked.state_version !== expectedStateVersion
    || (expected?.artifactRef !== undefined && expected.artifactRef !== expectedRef)
    || (expected?.semanticDigest !== undefined && !sameDigest(expected.semanticDigest, digest))
    || (expected?.schemaVersion !== undefined && expected.schemaVersion !== PATIENT_STATE_DIGEST_SCHEMA_VERSION)) {
    throw new Error("locked_snapshot_clinical_identity_invalid");
  }
}
