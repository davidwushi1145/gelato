import type { Pool } from "pg";
import {
  buildSnapshotDraft,
  InMemorySnapshotStore,
  lockSnapshotDraft,
  validateSnapshotDraft,
  type LockedPatientStateSnapshot,
} from "@gelato/pi-patient-state";
import { describe, expect, it, vi } from "vitest";
import { PostgresPatientStateSnapshotHost } from "../../src/adapters/patient-state-snapshot-host.js";
import type { ExactArtifactSpec, PostgresExactArtifactFacade } from "../../src/adapters/package-store-facades.js";

async function lockedSnapshot(): Promise<LockedPatientStateSnapshot> {
  const draft = buildSnapshotDraft({
    patient_id: "patient-race",
    landmark_time: "T0",
    evidence_bundle: {
      items: [
        { citation: "case:patient-race/allergy", text: "Allergy: no known drug allergies", policy_status: "model_safe" },
        { citation: "case:patient-race/ecog", text: "ECOG performance status 0", policy_status: "model_safe" },
        { citation: "case:patient-race/renal", text: "Creatinine renal lab available", policy_status: "model_safe" },
      ],
    },
  });
  return lockSnapshotDraft(draft, validateSnapshotDraft(draft), new InMemorySnapshotStore());
}

describe("PostgresPatientStateSnapshotHost race recovery", () => {
  it("relinks the authoritative race winner instead of the timestamp-different candidate", async () => {
    const candidate = await lockedSnapshot();
    const authoritative = { ...candidate, locked_at: "2026-07-12T00:00:00.000Z" };
    const resolveExact = vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(authoritative);
    const putExact = vi.fn()
      .mockResolvedValueOnce("conflict")
      .mockResolvedValueOnce("replayed");
    const facade = { resolveExact, putExact } as unknown as PostgresExactArtifactFacade;
    const host = new PostgresPatientStateSnapshotHost({} as Pool, facade);

    await expect(host.putLocked(candidate)).resolves.toEqual(authoritative);
    expect(putExact).toHaveBeenCalledTimes(2);
    expect((putExact.mock.calls[0]![0] as ExactArtifactSpec<LockedPatientStateSnapshot>).value).toEqual(candidate);
    expect((putExact.mock.calls[1]![0] as ExactArtifactSpec<LockedPatientStateSnapshot>).value).toEqual(authoritative);
  });
});
