import { deepClone, deepFreeze } from "../canonical-json.ts";
import type { LockedPatientStateSnapshot } from "../types.ts";

export interface SnapshotSelector {
  snapshot_id?: string;
  patient_id?: string;
  landmark_time?: string;
}

export type SnapshotStoreProfile = "fixture_in_memory" | "durable_external";

export interface SnapshotStore {
  readonly profile: SnapshotStoreProfile;
  putLocked(snapshot: LockedPatientStateSnapshot): Promise<LockedPatientStateSnapshot>;
  getLocked(selector: SnapshotSelector): Promise<LockedPatientStateSnapshot | null>;
  listLocked(patientId?: string): Promise<LockedPatientStateSnapshot[]>;
}

function matches(snapshot: LockedPatientStateSnapshot, selector: SnapshotSelector): boolean {
  if (selector.snapshot_id && snapshot.snapshot_id !== selector.snapshot_id) return false;
  if (selector.patient_id && snapshot.patient_id !== selector.patient_id) return false;
  if (selector.landmark_time && snapshot.landmark_time !== selector.landmark_time) return false;
  return true;
}

export class InMemorySnapshotStore implements SnapshotStore {
  readonly profile = "fixture_in_memory" as const;
  private readonly snapshots = new Map<string, LockedPatientStateSnapshot>();

  async putLocked(snapshot: LockedPatientStateSnapshot): Promise<LockedPatientStateSnapshot> {
    const existing = this.snapshots.get(snapshot.snapshot_id);
    if (existing && existing.snapshot_digest === snapshot.snapshot_digest && existing.state_version === snapshot.state_version) return existing;
    if (existing && (existing.snapshot_digest !== snapshot.snapshot_digest || existing.state_version !== snapshot.state_version)) {
      throw new Error("Locked snapshot mutation under an existing snapshot_id is forbidden");
    }
    const frozen = deepFreeze(deepClone(snapshot));
    this.snapshots.set(snapshot.snapshot_id, frozen);
    return frozen;
  }

  async getLocked(selector: SnapshotSelector): Promise<LockedPatientStateSnapshot | null> {
    if (!selector.snapshot_id && !selector.patient_id) return null;
    if (selector.snapshot_id) return this.snapshots.get(selector.snapshot_id) ?? null;
    const matchesList = [...this.snapshots.values()].filter((snapshot) => matches(snapshot, selector));
    matchesList.sort((a, b) => b.locked_at.localeCompare(a.locked_at));
    return matchesList[0] ?? null;
  }

  async listLocked(patientId?: string): Promise<LockedPatientStateSnapshot[]> {
    return [...this.snapshots.values()]
      .filter((snapshot) => !patientId || snapshot.patient_id === patientId)
      .sort((a, b) => a.locked_at.localeCompare(b.locked_at));
  }
}

export const defaultSnapshotStore = new InMemorySnapshotStore();
