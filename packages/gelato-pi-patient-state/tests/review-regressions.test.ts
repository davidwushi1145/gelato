import { describe, expect, it } from "vitest";
import { assertConsumerSafe } from "../src/redaction.ts";
import { stateConflictDetect } from "../src/pipeline/state-conflict-detect.ts";
import { buildSnapshotDraft, diffSnapshots, getLockedSnapshot, lockSnapshotDraft, validateSnapshotDraft } from "../src/snapshot.ts";
import { InMemorySnapshotStore } from "../src/stores/snapshot-store.ts";
import { createPatientStateTools } from "../src/tools/patient-state-tools.ts";
import type { PatientStatePipelineContext } from "../src/pipeline/pipeline-types.ts";
import { PUBLIC_PATIENT_STATE_TOOL_NAMES, type LockedPatientStateSnapshot, type PatientStateSnapshotDraft, type StateAtom } from "../src/types.ts";

function baseDraft(patient_id = "p-review", landmark_time = "T0"): PatientStateSnapshotDraft {
  return buildSnapshotDraft({
    patient_id,
    landmark_time,
    evidence_bundle: {
      items: [
        { citation: `case:${patient_id}/allergy`, text: "Allergy: no known drug allergies", policy_status: "model_safe" },
        { citation: `case:${patient_id}/ecog`, text: "ECOG performance status 0", policy_status: "model_safe" },
        { citation: `case:${patient_id}/renal`, text: "Creatinine renal lab available", policy_status: "model_safe" },
      ],
    },
  });
}

function atom(overrides: Partial<StateAtom> = {}): StateAtom {
  const patient_id = overrides.patient_id ?? "p-review";
  return {
    atom_id: overrides.atom_id ?? "atom-review",
    patient_id,
    category: "observed_fact",
    domain: "diagnosis",
    assertion: "Diagnosis observed",
    temporal: { status: "active" },
    source_authority: "ehr_authoritative",
    evidence_refs: [{ evidence_id: "e", citation: `case:${patient_id}/e`, source_type: "case_event", source_authority: "ehr_authoritative", policy_status: "model_safe" }],
    confidence: 0.9,
    model_visibility: "model_safe",
    provenance: { created_by_tool: "test", tool_version: "test", created_at: new Date(0).toISOString(), audit_refs: [`case:${patient_id}/e`] },
    ...overrides,
  };
}

function addObservedAtom(draft: PatientStateSnapshotDraft, stateAtom: StateAtom): void {
  draft.observed_facts.push(stateAtom);
  draft.evidence_map[stateAtom.atom_id] = stateAtom.evidence_refs;
}

async function lockedFromDraft(draft: PatientStateSnapshotDraft, store = new InMemorySnapshotStore()): Promise<LockedPatientStateSnapshot> {
  const validation = validateSnapshotDraft(draft);
  expect(validation.valid, JSON.stringify(validation.violations)).toBe(true);
  return lockSnapshotDraft(draft, validation, store);
}

function patientStateTool(name: string, store: InMemorySnapshotStore) {
  const found = createPatientStateTools({ snapshotStore: store }).find((tool) => tool.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

describe("patient-state review regressions", () => {
  it("blocks treatment recommendations across newlines while allowing factual treatment history", () => {
    const newlineRecommendation = baseDraft("p-newline");
    newlineRecommendation.observed_facts.push(atom({
      patient_id: "p-newline",
      atom_id: "tx-newline",
      assertion: "Consider\nadditional pembrolizumab treatment",
    }));
    expect(validateSnapshotDraft(newlineRecommendation).violations.map((violation) => violation.code)).toContain("treatment_recommendation_leak");

    for (const [index, assertion] of ["paclitaxel was started in 2024", "carboplatin administered on cycle 1"].entries()) {
      const historyDraft = baseDraft(`p-history-${index}`);
      addObservedAtom(historyDraft, atom({
        patient_id: `p-history-${index}`,
        atom_id: `tx-history-${index}`,
        domain: "medication",
        assertion,
      }));
      const validation = validateSnapshotDraft(historyDraft);
      expect(validation.violations.map((violation) => violation.code), assertion).not.toContain("treatment_recommendation_leak");
      expect(validation.valid, JSON.stringify(validation.violations)).toBe(true);
    }
  });

  it("uses standalone phi/pii redaction keys without blocking graphiti-like terms", () => {
    expect(() => assertConsumerSafe({ phi: "unsafe" })).toThrow(/forbidden key/i);
    expect(() => assertConsumerSafe({ pii: "unsafe" })).toThrow(/forbidden key/i);
    expect(() => assertConsumerSafe({ graphiti: "architecture term", graphics: true, philosophical: "safe", dolphin: "safe", clipping: "safe" })).not.toThrow();
  });

  it("narrows derived-memory override validation to same patient and same clinical concept", () => {
    const unrelated = baseDraft("p-derived");
    addObservedAtom(unrelated, atom({ patient_id: "p-derived", atom_id: "ehr-htn", domain: "diagnosis", assertion: "Diagnosis: hypertension", source_authority: "ehr_authoritative" }));
    addObservedAtom(unrelated, atom({ patient_id: "p-derived", atom_id: "mem-dm", domain: "diagnosis", assertion: "Diagnosis: diabetes", source_authority: "derived_memory" }));
    const unrelatedValidation = validateSnapshotDraft(unrelated);
    expect(unrelatedValidation.violations.map((violation) => violation.code)).not.toContain("derived_memory_authority_override");
    expect(unrelatedValidation.valid, JSON.stringify(unrelatedValidation.violations)).toBe(true);

    const sameConcept = baseDraft("p-derived-conflict");
    sameConcept.observed_facts.push(atom({ patient_id: "p-derived-conflict", atom_id: "ehr-htn", domain: "diagnosis", assertion: "Diagnosis: hypertension", source_authority: "ehr_authoritative" }));
    sameConcept.observed_facts.push(atom({ patient_id: "p-derived-conflict", atom_id: "mem-htn", domain: "diagnosis", assertion: "Diagnosis: hypertension", source_authority: "derived_memory" }));
    expect(validateSnapshotDraft(sameConcept).violations.map((violation) => violation.code)).toContain("derived_memory_authority_override");

    const equivalentText = baseDraft("p-derived-equivalent");
    equivalentText.observed_facts.push(atom({ patient_id: "p-derived-equivalent", atom_id: "ehr-htn", domain: "diagnosis", assertion: "Diagnosis: hypertension", source_authority: "ehr_authoritative" }));
    equivalentText.observed_facts.push(atom({ patient_id: "p-derived-equivalent", atom_id: "mem-htn", domain: "diagnosis", assertion: "hypertension diagnosis documented from derived memory", source_authority: "derived_memory" }));
    expect(validateSnapshotDraft(equivalentText).violations.map((violation) => violation.code)).toContain("derived_memory_authority_override");
  });

  it("uses the same concept equivalence across conflict detection even when categories drift", () => {
    const ehr = atom({
      atom_id: "ehr-htn",
      category: "observed_fact",
      domain: "diagnosis",
      assertion: "Diagnosis: hypertension",
      source_authority: "ehr_authoritative",
    });
    const derivedInference = atom({
      atom_id: "mem-htn",
      category: "inferred_state",
      domain: "diagnosis",
      assertion: "hypertension diagnosis documented from derived memory",
      source_authority: "derived_memory",
      assumptions: ["derived memory may be stale"],
      basis_evidence_refs: [{ evidence_id: "e", citation: "case:p-review/e", source_type: "case_event", source_authority: "ehr_authoritative", policy_status: "model_safe" }],
    });
    const context: PatientStatePipelineContext = {
      patient_id: "p-review",
      atoms: [ehr, derivedInference],
      review_flags: [],
      missing_information: [],
      unresolved_conflicts: [],
      warnings: [],
      evidence_refs: [],
    };
    const result = stateConflictDetect(context).context;
    expect(result.unresolved_conflicts).toHaveLength(1);
    expect(result.atoms.find((item) => item.atom_id === "mem-htn")?.conflict_group_id).toBe("conflict-1");
    expect(result.atoms.find((item) => item.atom_id === "mem-htn")?.temporal.status).toBe("contradicted");
  });

  it("does not emit empty changed_fields when only non-core atom fields change", async () => {
    const locked = await lockedFromDraft(baseDraft("p-diff"));
    const after = JSON.parse(JSON.stringify(locked)) as LockedPatientStateSnapshot;
    after.observed_facts[0]!.provenance.created_at = new Date(Date.now() + 1000).toISOString();
    const diff = diffSnapshots(locked, after);
    expect(diff.changed_atoms).toEqual([]);

    after.observed_facts[0]!.assertion = `${after.observed_facts[0]!.assertion} updated`;
    const coreDiff = diffSnapshots(locked, after);
    expect(coreDiff.changed_atoms[0]?.changed_fields).toContain("assertion");
    expect(coreDiff.changed_atoms[0]?.changed_fields.length).toBeGreaterThan(0);

    const structural = JSON.parse(JSON.stringify(locked)) as LockedPatientStateSnapshot;
    structural.observed_facts[0]!.domain = "symptom";
    expect(diffSnapshots(locked, structural).changed_atoms[0]?.changed_fields).toContain("domain");
  });

  it("uses non-epoch provenance timestamps while keeping snapshot ids content-derived", async () => {
    const first = buildSnapshotDraft({ patient_id: "p-content", landmark_time: "T0", evidence_bundle: { items: [{ citation: "case:p-content/e1", text: "Allergy: no known drug allergies", policy_status: "model_safe" }] } });
    const second = buildSnapshotDraft({ patient_id: "p-content", landmark_time: "T0", evidence_bundle: { items: [{ citation: "case:p-content/e2", text: "Allergy: shellfish allergy", policy_status: "model_safe" }] } });
    expect(first.observed_facts[0]?.provenance.created_at).not.toBe(new Date(0).toISOString());
    expect(first.snapshot_id).not.toBe(second.snapshot_id);

    const store = new InMemorySnapshotStore();
    await lockedFromDraft(first, store);
    await lockedFromDraft(second, store);

    const idempotentStore = new InMemorySnapshotStore();
    const sameA = buildSnapshotDraft({ patient_id: "p-idempotent", landmark_time: "T0", evidence_bundle: { items: [{ citation: "case:p-idempotent/e1", text: "Allergy: no known drug allergies", policy_status: "model_safe" }] } });
    const sameB = buildSnapshotDraft({ patient_id: "p-idempotent", landmark_time: "T0", evidence_bundle: { items: [{ citation: "case:p-idempotent/e1", text: "Allergy: no known drug allergies", policy_status: "model_safe" }] } });
    expect(sameA.snapshot_id).toBe(sameB.snapshot_id);
    const lockedA = await lockedFromDraft(sameA, idempotentStore);
    const lockedB = await lockedFromDraft(sameB, idempotentStore);
    expect(lockedB.snapshot_digest).toBe(lockedA.snapshot_digest);
    expect(lockedB.state_version).toBe(lockedA.state_version);
    expect(lockedB.locked_at).toBe(lockedA.locked_at);
  });

  it("rejects empty locked-snapshot selectors below and at the public tool boundary", async () => {
    const store = new InMemorySnapshotStore();
    const locked = await lockedFromDraft(baseDraft("p-selector"), store);
    const lowerLevel = await getLockedSnapshot({}, store);
    expect(lowerLevel).toBeNull();

    const result = await patientStateTool("pi_patient_state.get_locked_snapshot", store).execute("call-empty-selector", {});
    expect(result.details.status).toBe("failed");
    expect(result.details.state).toBeUndefined();

    await expect(getLockedSnapshot({ snapshot_id: locked.snapshot_id }, store)).resolves.toMatchObject({ snapshot_id: locked.snapshot_id });
  });

  it("rejects projection-only atoms and evidence maps that diverge from validated core atoms", async () => {
    const draft = baseDraft("p-projection");
    draft.current_clinical_state.push(atom({
      patient_id: "p-other",
      atom_id: "projection-smuggled",
      assertion: "Consider\nchemotherapy treatment from report-only row",
      evidence_refs: [{ evidence_id: "report", citation: "case:p-other/report", source_type: "case_event", source_authority: "ehr_authoritative", policy_status: "report_only" }],
      model_visibility: "report_only",
    }));
    let validation = validateSnapshotDraft(draft);
    expect(validation.valid).toBe(false);
    expect(validation.violations.map((violation) => violation.code)).toContain("projection_mismatch");
    await expect(lockSnapshotDraft(draft, validation, new InMemorySnapshotStore())).rejects.toThrow(/Cannot lock invalid/);

    const evidenceMapTamper = baseDraft("p-evidence-map");
    evidenceMapTamper.evidence_map["projection-only"] = [{ evidence_id: "report", citation: "case:p-evidence-map/report", source_type: "case_event", source_authority: "ehr_authoritative", policy_status: "report_only" }];
    validation = validateSnapshotDraft(evidenceMapTamper);
    expect(validation.valid).toBe(false);
    expect(validation.violations.map((violation) => violation.code)).toContain("evidence_map_mismatch");
  });

  it("preserves report_only evidence policy and prevents it from locking as model-safe state", () => {
    const draft = buildSnapshotDraft({
      patient_id: "p-report-only",
      evidence_bundle: { items: [{ citation: "case:p-report-only/diagnosis", text: "Diagnosis-coded row for report inventory", policy_status: "report_only" }] },
    });
    expect(draft.observed_facts[0]?.evidence_refs[0]?.policy_status).toBe("report_only");
    expect(draft.observed_facts[0]?.model_visibility).toBe("report_only");
    const validation = validateSnapshotDraft(draft);
    expect(validation.valid).toBe(false);
    expect(validation.violations.map((violation) => violation.code)).toContain("non_model_safe_evidence");
  });

  it("rejects atom patient_id mismatches before lock", () => {
    const draft = baseDraft("p-owner");
    draft.observed_facts.push(atom({ patient_id: "p-other", atom_id: "wrong-patient", assertion: "Diagnosis observed for wrong patient" }));
    const validation = validateSnapshotDraft(draft);
    expect(validation.valid).toBe(false);
    expect(validation.violations.map((violation) => violation.code)).toContain("atom_patient_mismatch");
  });

  it("keeps exactly six public patient-state tools", () => {
    expect(createPatientStateTools().map((tool) => tool.name)).toEqual([...PUBLIC_PATIENT_STATE_TOOL_NAMES]);
    expect(PUBLIC_PATIENT_STATE_TOOL_NAMES).toHaveLength(6);
  });
});
