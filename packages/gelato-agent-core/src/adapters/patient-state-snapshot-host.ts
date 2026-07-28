import type { Pool, QueryResultRow } from "pg";
import {
  createPatientStateTools,
  type LockedPatientStateSnapshot,
  type PatientStateSnapshotDraft,
  type PatientStateToolResult,
  type PatientStateValidationResult,
  type SnapshotSelector,
  type SnapshotStore,
} from "@gelato/pi-patient-state";
import { digestCanonical } from "../runtime/canonical-identity.js";
import { PostgresExactArtifactFacade } from "./package-store-facades.js";
import { assertLockedSnapshotClinicalIdentity } from "../runtime/clinical-artifact-identity.js";
import { asPersistenceError } from "../runtime/errors.js";

const DRAFT_ARTIFACT_KIND = "patient_state_draft";
const VALIDATION_ARTIFACT_KIND = "patient_state_validation";
const LOCKED_ARTIFACT_KIND = "locked_snapshot";
const DRAFT_SCHEMA_VERSION = "patient_state_snapshot_draft.v1";
const VALIDATION_SCHEMA_VERSION = "patient_state_validation.v1";
const LOCKED_REF_PREFIX = "locked_snapshot_ref_";

interface ArtifactRefRow extends QueryResultRow {
  artifact_ref: string;
}

function jsonClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function deepFreeze<T>(value: T, visited = new WeakSet<object>()): T {
  if (value !== null && typeof value === "object") {
    if (visited.has(value)) return value;
    visited.add(value);
    for (const child of Object.values(value)) deepFreeze(child, visited);
    Object.freeze(value);
  }
  return value;
}

function frozenClone<T>(value: T): T {
  return deepFreeze(jsonClone(value));
}

function matches(snapshot: LockedPatientStateSnapshot, selector: SnapshotSelector): boolean {
  if (selector.snapshot_id && snapshot.snapshot_id !== selector.snapshot_id) return false;
  if (selector.patient_id && snapshot.patient_id !== selector.patient_id) return false;
  if (selector.landmark_time && snapshot.landmark_time !== selector.landmark_time) return false;
  return true;
}

function exactDigest(value: unknown): string {
  return digestCanonical(value);
}

export function patientStateDraftArtifactRef(snapshot: PatientStateSnapshotDraft): string {
  const exact = jsonClone(snapshot);
  return `patient_state:draft:${snapshot.snapshot_id}:${exactDigest(exact)}`;
}

export function patientStateValidationArtifactRef(snapshotId: string, validation: PatientStateValidationResult): string {
  const exact = jsonClone(validation);
  return `patient_state:validation:${snapshotId}:${validation.validation_id}:${exactDigest(exact)}`;
}

export function patientStateLockedArtifactRef(snapshotId: string): string {
  return `${LOCKED_REF_PREFIX}${exactDigest({ snapshot_id: snapshotId })}`;
}

/** Durable production host for the public PatientState SnapshotStore contract. */
export class PostgresPatientStateSnapshotHost implements SnapshotStore {
  readonly profile = "durable_external" as const;
  readonly pool: Pool;
  readonly facade: PostgresExactArtifactFacade;

  constructor(pool: Pool, facade: PostgresExactArtifactFacade) {
    this.pool = pool;
    this.facade = facade;
  }

  async putDraft(snapshot: PatientStateSnapshotDraft): Promise<void> {
    const exact = jsonClone(snapshot);
    const digest = exactDigest(exact);
    const status = await this.facade.putExact({
      artifactRef: patientStateDraftArtifactRef(exact),
      artifactKind: DRAFT_ARTIFACT_KIND,
      schemaVersion: DRAFT_SCHEMA_VERSION,
      semanticDigest: digest,
      bindingDigest: exactDigest({ patient_id: exact.patient_id, snapshot_id: exact.snapshot_id }),
      value: exact,
      outputSlot: "draft",
    });
    if (status === "conflict") throw new Error("patient_state_draft_ref_collision");
  }

  async putValidation(snapshotId: string, validation: PatientStateValidationResult): Promise<void> {
    const exact = jsonClone(validation);
    const digest = exactDigest(exact);
    const status = await this.facade.putExact({
      artifactRef: patientStateValidationArtifactRef(snapshotId, exact),
      artifactKind: VALIDATION_ARTIFACT_KIND,
      schemaVersion: VALIDATION_SCHEMA_VERSION,
      semanticDigest: digest,
      bindingDigest: exactDigest({
        snapshot_id: snapshotId,
        validation_id: exact.validation_id,
        snapshot_digest_preview: exact.snapshot_digest_preview ?? null,
      }),
      value: exact,
      outputSlot: "validation",
    });
    if (status === "conflict") throw new Error("patient_state_validation_ref_collision");
  }

  async putLocked(snapshot: LockedPatientStateSnapshot): Promise<LockedPatientStateSnapshot> {
    const artifactRef = patientStateLockedArtifactRef(snapshot.snapshot_id);
    assertLockedSnapshotClinicalIdentity(snapshot, {
      artifactRef,
      semanticDigest: snapshot.snapshot_digest,
      schemaVersion: snapshot.digest_schema_version,
    });
    const persist = (exact: LockedPatientStateSnapshot) => this.facade.putExact({
      artifactRef,
      artifactKind: LOCKED_ARTIFACT_KIND,
      schemaVersion: exact.digest_schema_version,
      semanticDigest: exact.snapshot_digest,
      bindingDigest: exactDigest({
        patient_id: exact.patient_id,
        snapshot_id: exact.snapshot_id,
        landmark_time: exact.landmark_time ?? null,
      }),
      value: exact,
      outputSlot: "locked_snapshot",
    });
    const existing = await this.resolveLocked(artifactRef);
    const exact = jsonClone(existing === null ? snapshot : this.assertCompatible(existing, snapshot));
    const status = await persist(exact);
    if (status === "conflict") {
      const raced = await this.resolveLocked(artifactRef);
      if (raced !== null) {
        const authoritative = jsonClone(this.assertCompatible(raced, snapshot));
        if (await persist(authoritative) !== "conflict") return frozenClone(authoritative);
      }
      throw new Error("Locked snapshot mutation under an existing snapshot_id is forbidden");
    }
    return frozenClone(exact);
  }

  async getLocked(selector: SnapshotSelector): Promise<LockedPatientStateSnapshot | null> {
    if (!selector.snapshot_id && !selector.patient_id) return null;
    if (selector.snapshot_id) {
      const snapshot = await this.resolveLocked(patientStateLockedArtifactRef(selector.snapshot_id));
      return snapshot !== null && matches(snapshot, selector) ? snapshot : null;
    }
    const snapshots = (await this.loadAllLocked()).filter((snapshot) => matches(snapshot, selector));
    snapshots.sort((left, right) => right.locked_at.localeCompare(left.locked_at));
    return snapshots[0] ?? null;
  }

  async listLocked(patientId?: string): Promise<LockedPatientStateSnapshot[]> {
    const snapshots = (await this.loadAllLocked()).filter((snapshot) => !patientId || snapshot.patient_id === patientId);
    snapshots.sort((left, right) => left.locked_at.localeCompare(right.locked_at));
    return snapshots;
  }

  private assertCompatible(existing: LockedPatientStateSnapshot, candidate: LockedPatientStateSnapshot): LockedPatientStateSnapshot {
    if (existing.snapshot_digest !== candidate.snapshot_digest || existing.state_version !== candidate.state_version) {
      throw new Error("Locked snapshot mutation under an existing snapshot_id is forbidden");
    }
    return existing;
  }

  private async resolveLocked(artifactRef: string): Promise<LockedPatientStateSnapshot | null> {
    const snapshot = await this.facade.resolveExact<LockedPatientStateSnapshot>({
      artifactRef,
      artifactKind: LOCKED_ARTIFACT_KIND,
    });
    if (snapshot !== undefined) assertLockedSnapshotClinicalIdentity(snapshot, { artifactRef });
    return snapshot === undefined ? null : frozenClone(snapshot);
  }

  private async loadAllLocked(): Promise<LockedPatientStateSnapshot[]> {
    let result;
    try {
      result = await this.pool.query<ArtifactRefRow>(
        "SELECT artifact_ref FROM oncoloop_artifacts WHERE artifact_kind = $1 AND artifact_ref LIKE $2 ORDER BY artifact_ref",
        [LOCKED_ARTIFACT_KIND, `${LOCKED_REF_PREFIX}%`],
      );
    } catch (error) {
      throw asPersistenceError(error);
    }
    const resolved = await Promise.all(result.rows.map((row) => this.resolveLocked(row.artifact_ref)));
    return resolved.filter((snapshot): snapshot is LockedPatientStateSnapshot => snapshot !== null);
  }
}

function resultDetails(result: PatientStateToolResult): PatientStateToolResult["details"] {
  return result.details;
}

/** Adds exact draft/validation persistence while leaving every public tool result unchanged. */
export function createPostgresPatientStateTools(host: PostgresPatientStateSnapshotHost): ReturnType<typeof createPatientStateTools> {
  return createPatientStateTools({ snapshotStore: host }).map((base) => ({
    ...base,
    async execute(...args: any[]) {
      const result = await (base.execute as (...executeArgs: any[]) => Promise<PatientStateToolResult>)(...args);
      const details = resultDetails(result);
      if (base.name === "pi_patient_state.build_snapshot" && details.state?.locked === false) {
        await host.putDraft(details.state);
      } else if (base.name === "pi_patient_state.validate_snapshot" && details.validation !== undefined) {
        await host.putValidation(details.snapshot_id ?? "unidentified", details.validation);
      }
      return result;
    },
  })) as ReturnType<typeof createPatientStateTools>;
}
