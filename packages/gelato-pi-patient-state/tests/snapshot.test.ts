import { describe, expect, it } from "vitest";
import { evidenceRefFromItem } from "../src/pipeline/atom-utils.ts";
import { buildSnapshotDraft, computeBeliefDeviation, lockSnapshotDraft, validateSnapshotDraft } from "../src/snapshot.ts";
import { InMemorySnapshotStore } from "../src/stores/snapshot-store.ts";
import type { PatientStateSnapshotDraft, StateAtom } from "../src/types.ts";

function baseDraft(): PatientStateSnapshotDraft {
  return buildSnapshotDraft({
    patient_id: "p-lock",
    landmark_time: "T0",
    evidence_bundle: {
      items: [
        { citation: "case:p-lock/e001", text: "Allergy: no known drug allergies", policy_status: "model_safe" },
        { citation: "case:p-lock/e002", text: "ECOG performance status 0", policy_status: "model_safe" },
        { citation: "case:p-lock/e003", text: "Creatinine renal lab available", policy_status: "model_safe" },
      ],
    },
  });
}

function atom(overrides: Partial<StateAtom> = {}): StateAtom {
  return {
    atom_id: "atom-manual",
    patient_id: "p-lock",
    category: "observed_fact",
    domain: "diagnosis",
    assertion: "Diagnosis observed",
    temporal: { status: "active" },
    source_authority: "ehr_authoritative",
    evidence_refs: [{ evidence_id: "e", citation: "case:p/e", source_type: "case_event", source_authority: "ehr_authoritative", policy_status: "model_safe" }],
    confidence: 0.9,
    model_visibility: "model_safe",
    provenance: { created_by_tool: "test", tool_version: "test", created_at: new Date(0).toISOString(), audit_refs: ["case:p/e"] },
    ...overrides,
  };
}

describe("patient-state snapshot contracts", () => {
  it("keeps validate_snapshot read-only even for invalid drafts", () => {
    const draft = baseDraft();
    draft.observed_facts.push(atom({ atom_id: "unbound", evidence_refs: [] }));
    const before = JSON.stringify(draft);
    const validation = validateSnapshotDraft(draft);
    expect(validation.valid).toBe(false);
    expect(validation.violations.map((violation) => violation.code)).toContain("unbound_observed_fact");
    expect(JSON.stringify(draft)).toBe(before);
  });

  it("deep-freezes locked snapshots and rejects mutation under the same id", async () => {
    const store = new InMemorySnapshotStore();
    const draft = baseDraft();
    const validation = validateSnapshotDraft(draft);
    const locked = await lockSnapshotDraft(draft, validation, store);
    expect(Object.isFrozen(locked)).toBe(true);
    expect(Object.isFrozen(locked.observed_facts)).toBe(true);
    expect(() => { (locked as any).patient_id = "mutated"; }).toThrow();
    const changed = JSON.parse(JSON.stringify(locked));
    changed.state_version = "psv-mutated";
    await expect(store.putLocked(changed)).rejects.toThrow(/mutation/);
  });


  it("rejects stale or mismatched validation results at lock time", async () => {
    const store = new InMemorySnapshotStore();
    const validDraft = baseDraft();
    const validValidation = validateSnapshotDraft(validDraft);
    const invalidDraft = baseDraft();
    invalidDraft.observed_facts.push(atom({ atom_id: "unsafe-tx", assertion: "Consider pembrolizumab treatment", evidence_refs: [{ evidence_id: "e2", citation: "case:p/e2", source_type: "case_event", source_authority: "ehr_authoritative", policy_status: "model_safe" }] }));
    await expect(lockSnapshotDraft(invalidDraft, validValidation, store)).rejects.toThrow(/does not match|recomputed validation failed/);
  });

  it("preserves derived source authority and rejects cohort-memory build inputs", () => {
    const derivedDraft = buildSnapshotDraft({
      patient_id: "p-source",
      evidence_bundle: { items: [{ citation: "memory:p-source/1", text: "Derived memory says historical medication stopped", source_authority: "derived_memory", source_type: "derived_memory" }] },
    });
    expect(derivedDraft.observed_facts[0]?.source_authority).toBe("derived_memory");
    expect(() => buildSnapshotDraft({
      patient_id: "p-cohort",
      evidence_bundle: { items: [{ citation: "cohort:p/1", text: "cohort pattern", source_authority: "cohort_memory" }] },
    })).toThrow(/cohort_memory/);
  });

  it("preserves cohort-memory authority when normalizing source type for evidence refs", () => {
    const cohortRef = evidenceRefFromItem({
      citation: "cohort:p-source/1",
      text: "Cohort memory pattern",
      source_type: "cohort_memory",
      policy_status: "model_safe",
    }, 0, "ehr_authoritative");
    expect(cohortRef.source_type).toBe("derived_memory");
    expect(cohortRef.source_authority).toBe("cohort_memory");

    const unknownRef = evidenceRefFromItem({
      citation: "unknown:p-source/1",
      text: "Unknown source payload",
      source_type: "unsupported_source",
      source_authority: "ehr_authoritative",
      policy_status: "model_safe",
    }, 1, "ehr_authoritative");
    expect(unknownRef.source_type).toBe("unknown");
    expect(unknownRef.source_authority).toBe("unknown");

    const unknownGovernedAuthorityRef = evidenceRefFromItem({
      citation: "unknown:p-source/2",
      text: "Unknown source with privileged authority",
      source_type: "unsupported_source",
      source_authority: "governed_knowledge_context",
      policy_status: "model_safe",
    }, 2, "ehr_authoritative");
    expect(unknownGovernedAuthorityRef.source_type).toBe("unknown");
    expect(unknownGovernedAuthorityRef.source_authority).toBe("unknown");
  });

  it("catches broader treatment recommendation language", () => {
    const phrases = [
      "Consider pembrolizumab treatment",
      "Escalate therapy",
      "Offer endocrine therapy",
      "Plan FOLFOX",
      "Systemic therapy should be initiated",
    ];
    for (const [index, phrase] of phrases.entries()) {
      const draft = baseDraft();
      draft.observed_facts.push(atom({ atom_id: `tx-${index}`, assertion: phrase, evidence_refs: [{ evidence_id: `e${index}`, citation: `case:p/e${index}`, source_type: "case_event", source_authority: "ehr_authoritative", policy_status: "model_safe" }] }));
      const validation = validateSnapshotDraft(draft);
      expect(validation.valid, phrase).toBe(false);
      expect(validation.violations.map((violation) => violation.code), phrase).toContain("treatment_recommendation_leak");
    }
  });

  it("rejects cohort memory, treatment-like content, and derived-memory authority override", () => {
    const draft = baseDraft();
    draft.observed_facts.push(atom({ atom_id: "cohort", source_authority: "cohort_memory" }));
    draft.observed_facts.push(atom({ atom_id: "tx", assertion: "Recommend chemotherapy treatment now" }));
    draft.observed_facts.push(atom({ atom_id: "ehr-stage", domain: "staging", assertion: "Stage II from EHR", source_authority: "ehr_authoritative" }));
    draft.observed_facts.push(atom({ atom_id: "mem-stage", domain: "staging", assertion: "Stage II from derived memory", source_authority: "derived_memory" }));
    const validation = validateSnapshotDraft(draft);
    expect(validation.valid).toBe(false);
    expect(validation.violations.map((violation) => violation.code)).toEqual(expect.arrayContaining([
      "forbidden_cohort_memory",
      "treatment_recommendation_leak",
      "derived_memory_authority_override",
    ]));
  });

  it("does not promote low-confidence inference into observed facts", async () => {
    const draft = baseDraft();
    draft.inferred_state.push(atom({
      atom_id: "infer-low",
      category: "inferred_state",
      domain: "risk_red_flag",
      assertion: "May need human follow-up",
      confidence: 0.2,
      assumptions: ["weak signal"],
      basis_evidence_refs: [{ evidence_id: "e", citation: "case:p/e", source_type: "case_event", source_authority: "ehr_authoritative", policy_status: "model_safe" }],
    }));
    draft.evidence_map["infer-low"] = draft.inferred_state.at(-1)!.evidence_refs;
    expect(draft.observed_facts.map((item) => item.atom_id)).not.toContain("infer-low");
    const validation = validateSnapshotDraft(draft);
    expect(validation.violations.find((violation) => violation.code === "low_confidence_inference")?.severity).toBe("warning");
    const locked = await lockSnapshotDraft(draft, validation, new InMemorySnapshotStore());
    expect(computeBeliefDeviation(locked).contributors.map((item) => item.code)).toContain("inference_load");
  });
});
