import { describe, expect, it } from "vitest";
import {
  PATIENT_STATE_REPLAY_PROJECTION_VERSION,
  assertPatientStateHostRefsOnly,
  assertPatientStateReplayEquivalent,
  patientStateReplayExclusionPointers,
  projectPatientStateReplay,
} from "../../src/index.js";

const arrays = {
  observed_facts: [{ assertion: "a", provenance: { created_at: "2026-07-12T00:00:00.000Z", source: "e1" } }],
  inferred_state: [{ assertion: "b", provenance: { created_at: "2026-07-12T00:00:00.000Z", source: "e2" } }],
  patient_reported_beliefs_preferences: [{ assertion: "c", provenance: { created_at: "2026-07-12T00:00:00.000Z", source: "e3" } }],
  uncertainty: [{ assertion: "d", provenance: { created_at: "2026-07-12T00:00:00.000Z", source: "e4" } }],
  current_clinical_state: [{ assertion: "e", provenance: { created_at: "2026-07-12T00:00:00.000Z", source: "e5" } }],
  treatment_history: [{ assertion: "f", provenance: { created_at: "2026-07-12T00:00:00.000Z", source: "e6" } }],
  current_medications: [{ assertion: "g", provenance: { created_at: "2026-07-12T00:00:00.000Z", source: "e7" } }],
  risks_and_red_flags: [{ assertion: "h", provenance: { created_at: "2026-07-12T00:00:00.000Z", source: "e8" } }],
  care_context: [{ assertion: "i", provenance: { created_at: "2026-07-12T00:00:00.000Z", source: "e9" } }],
};

function draft(time: string) {
  return {
    snapshot_id: "snapshot-1",
    snapshot_time: time,
    pipeline_trace: { trace_id: time },
    ...structuredClone(arrays),
  };
}

describe("patient_state_replay_projection.v1", () => {
  it("removes all and only the approved draft wall-clock pointers without mutating the exact object", () => {
    const exact = draft("2026-07-12T00:00:00.000Z");
    const before = structuredClone(exact);
    const projected = projectPatientStateReplay("draft", exact);
    expect(projected.schema_version).toBe(PATIENT_STATE_REPLAY_PROJECTION_VERSION);
    expect(projected.excluded_pointers).toHaveLength(11);
    expect(projected.excluded_pointers).toContain("/care_context/0/provenance/created_at");
    expect(exact).toEqual(before);
    expect(projected.value).not.toHaveProperty("snapshot_time");
    expect(projected.value.observed_facts[0]!.provenance).toEqual({ source: "e1" });
  });

  it("uses separate validation and locked reviewed path sets and rejects unreviewed paths", () => {
    const validation = {
      valid: true,
      validation_id: "v1",
      checked_at: "2026-07-12T00:00:00.000Z",
      snapshot_digest_preview: "sha256:preview",
    };
    expect(patientStateReplayExclusionPointers("validation", validation)).toEqual([
      "/validation_id",
      "/checked_at",
      "/snapshot_digest_preview",
    ]);
    const locked = { ...draft("2026-07-12T00:00:00.000Z"), locked_at: "2026-07-12T00:00:01.000Z", validation_id: "v1", snapshot_digest: "stable", state_version: "v1" };
    expect(patientStateReplayExclusionPointers("locked", locked)).toContain("/locked_at");
    expect(() => projectPatientStateReplay("locked", locked, ["/locked_at"])).toThrowError("patient_state_projection_unreviewed_path_set");
  });

  it("proves semantic replay equivalence while keeping refs-only external inputs", () => {
    const left = draft("2026-07-12T00:00:00.000Z");
    const right = draft("2026-07-12T00:00:02.000Z");
    for (const arrayName of Object.keys(arrays) as Array<keyof typeof arrays>) {
      right[arrayName][0]!.provenance.created_at = "2026-07-12T00:00:02.000Z";
    }
    expect(() => assertPatientStateReplayEquivalent("draft", left, right)).not.toThrow();
    expect(() => assertPatientStateHostRefsOnly({ evidence_bundle_ref: "e1", locked_snapshot_ref: "s1" })).not.toThrow();
    expect(() => assertPatientStateHostRefsOnly({ evidence_bundle_ref: "e1", snapshot: left })).toThrowError("patient_state_host_forbidden_body:snapshot");
  });

  it("retains locked clinical identity, evidence binding, state version, and digest", () => {
    const locked = {
      ...draft("2026-07-12T00:00:00.000Z"),
      patient_id: "patient-1",
      snapshot_digest: "sha256:locked",
      state_version: "state.v1",
      evidence_binding: { evidence_bundle_ref: "ev/1", evidence_bundle_digest: "sha256:evidence" },
      locked_at: "2026-07-12T00:00:01.000Z",
      validation_id: "validation-1",
    };
    const projected = projectPatientStateReplay("locked", locked);
    expect(projected.value).toMatchObject({
      patient_id: "patient-1",
      snapshot_digest: "sha256:locked",
      state_version: "state.v1",
      evidence_binding: locked.evidence_binding,
    });
    for (const mutation of [
      { snapshot_digest: "sha256:changed" },
      { state_version: "state.v2" },
      { evidence_binding: { evidence_bundle_ref: "ev/2", evidence_bundle_digest: "sha256:other" } },
      { observed_facts: [{ assertion: "clinically-different", provenance: locked.observed_facts[0]!.provenance }] },
    ]) {
      expect(() => assertPatientStateReplayEquivalent("locked", locked, { ...structuredClone(locked), ...mutation }))
        .toThrowError("patient_state_projection_semantic_mismatch");
    }
  });
});
