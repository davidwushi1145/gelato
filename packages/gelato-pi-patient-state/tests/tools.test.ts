import { describe, expect, it } from "vitest";
import { createPatientStateTools } from "../src/tools/patient-state-tools.ts";
import { InMemorySnapshotStore } from "../src/stores/snapshot-store.ts";
import { INTERNAL_PATIENT_STATE_CAPABILITIES, type PatientStateSnapshotDraft } from "../src/types.ts";

function tools(store = new InMemorySnapshotStore()) {
  return createPatientStateTools({ snapshotStore: store });
}

function tool(name: string, store = new InMemorySnapshotStore()) {
  const found = tools(store).find((item) => item.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

const evidenceBundle = {
  items: [
    { source_type: "case_event", citation: "case:p001/e001", text: "Allergy: no known drug allergies", policy_status: "model_safe" },
    { source_type: "case_event", citation: "case:p001/e002", text: "ECOG performance status 1", policy_status: "model_safe" },
    { source_type: "case_event", citation: "case:p001/e003", text: "Creatinine 0.9 renal lab available", policy_status: "model_safe" },
    { source_type: "case_event", citation: "case:p001/e004", text: "Medication list includes supportive antiemetic", policy_status: "model_safe" },
  ],
};

describe("pi-patient-state tools", () => {
  it("builds, validates, locks, retrieves, diffs, and scores a model-safe state", async () => {
    const store = new InMemorySnapshotStore();
    const build = await tool("pi_patient_state.build_snapshot", store).execute("call-build", { patient_id: "p001", landmark_time: "T0", evidence_bundle: evidenceBundle });
    expect(build.details.status).toBe("passed");
    const draft = build.details.state as PatientStateSnapshotDraft;
    expect(draft.locked).toBe(false);
    expect(build.details.pipeline_trace?.trace_schema_version).toBe("patient-state-pipeline-trace.v1");
    expect(build.details.pipeline_trace?.steps.map((step) => step.name)).toEqual([...INTERNAL_PATIENT_STATE_CAPABILITIES]);
    expect(build.details.pipeline_trace?.steps.every((step) => step.step_id && step.input_hash && step.result_hash)).toBe(true);
    expect(JSON.stringify(build)).not.toMatch(/recommend chemotherapy|prescribe|raw ehr|subject_id/i);

    const original = JSON.stringify(draft);
    const validated = await tool("pi_patient_state.validate_snapshot", store).execute("call-validate", { snapshot: draft });
    expect(validated.details.validation?.valid).toBe(true);
    expect(validated.details.validation?.lock_ready).toBe(true);
    expect(JSON.stringify(draft)).toBe(original);

    const lockedResult = await tool("pi_patient_state.lock_snapshot", store).execute("call-lock", { snapshot: draft, validation: validated.details.validation });
    expect(lockedResult.details.status).toBe("passed");
    expect(lockedResult.details.state?.locked).toBe(true);
    expect(lockedResult.details.snapshot_digest).toMatch(/^sha256:/);

    const loaded = await tool("pi_patient_state.get_locked_snapshot", store).execute("call-get", { snapshot_id: lockedResult.details.snapshot_id });
    expect(loaded.details.state_version).toBe(lockedResult.details.state_version);

    const diff = await tool("pi_patient_state.diff_snapshots", store).execute("call-diff", { before: loaded.details.state, after: loaded.details.state });
    expect(diff.details.diff?.added_atoms).toEqual([]);
    expect(diff.details.diff?.removed_atoms).toEqual([]);

    const bds = await tool("pi_patient_state.compute_belief_deviation", store).execute("call-bds", { snapshot: loaded.details.state });
    expect(bds.details.belief_deviation?.score).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(bds)).not.toMatch(/treatment recommendation|guideline candidate/i);
  });

  it("turns missing data into uncertainty instead of fabricated facts", async () => {
    const result = await tool("pi_patient_state.build_snapshot").execute("call-build-missing", {
      patient_id: "p002",
      evidence_bundle: { items: [{ citation: "case:p002/e001", text: "Medication list includes supportive antiemetic", policy_status: "model_safe" }] },
    });
    const state = result.details.state as PatientStateSnapshotDraft;
    expect(state.uncertainty.length).toBeGreaterThan(0);
    expect(state.review_flags).toEqual(expect.arrayContaining([expect.stringMatching(/^missing_information:/)]));
    expect(state.observed_facts.map((atom) => atom.domain)).not.toContain("performance_status");
  });

  it("rejects draft snapshots for locked-only diff and belief-deviation public tools", async () => {
    const build = await tool("pi_patient_state.build_snapshot").execute("call-build-draft-bds", { patient_id: "p003", evidence_bundle: evidenceBundle });
    const draft = build.details.state as PatientStateSnapshotDraft;
    const bds = await tool("pi_patient_state.compute_belief_deviation").execute("call-bds-draft", { snapshot: draft });
    expect(bds.details.status).toBe("failed");
    expect(bds.details.reason).toBe("snapshot_not_locked");

    const diff = await tool("pi_patient_state.diff_snapshots").execute("call-diff-draft", { before: draft, after: draft });
    expect(diff.details.status).toBe("failed");
    expect(diff.details.reason).toBe("snapshot_not_locked");
  });
});
