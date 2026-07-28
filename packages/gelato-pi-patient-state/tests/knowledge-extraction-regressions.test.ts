import { describe, expect, it } from "vitest";
import { inferredStateGenerate } from "../src/pipeline/inferred-state-generate.ts";
import { stateAtomExtract } from "../src/pipeline/state-atom-extract.ts";
import { buildSnapshotDraft, computeBeliefDeviation, lockSnapshotDraft, validateSnapshotDraft } from "../src/snapshot.ts";
import { createPatientStateTools } from "../src/tools/patient-state-tools.ts";
import type { EvidenceRef, PatientStateSnapshotDraft, StateAtom } from "../src/types.ts";

const governedKnowledgeItem = {
  evidence_id: "kw-renal-rule",
  source_type: "knowledge_context",
  source_authority: "governed_knowledge_context",
  citation: "structured:renal_rules/source_renal/rule_ckd_stage_3",
  text: "Structured renal classification rule: eGFR below 60 for at least 3 months supports CKD stage 3 classification.",
  policy_status: "model_facing",
  metadata: {
    freshness: { status: "fresh", as_of: "2026-06-23T00:00:00Z", freshness_sla: "P10000D" },
    visibility: "model_safe",
    record_kind: "claim",
    claim_type: "classification_rule",
    governed_source_type: "structured_rule",
    trust_tier: "curated",
    evidence_role: "can_drive_recommendation",
    representation: "structured",
    region: "global",
    validity: "active",
    allowed_uses: ["context_reference", "audit"],
    governance_policy_status: "model_facing",
    governance_policy_codes: ["governance_checked"],
  },
} as const;

const patientEgfrItem = {
  evidence_id: "case-egfr",
  source_type: "case_event",
  source_authority: "ehr_authoritative",
  citation: "case:p-kw/eGFR",
  text: "Recent renal lab eGFR is 42 mL/min/1.73m2.",
  policy_status: "model_safe",
} as const;

function codes(snapshot: PatientStateSnapshotDraft): string[] {
  return validateSnapshotDraft(snapshot).violations.map((violation) => violation.code);
}

function normalizedFromText(text: string): StateAtom["normalized"] | undefined {
  const draft = buildSnapshotDraft({
    patient_id: "p-biomarker-regression",
    evidence_bundle: {
      items: [{ evidence_id: "biomarker-regression", citation: "case:p-biomarker-regression/e1", source_type: "case_event", text, policy_status: "model_safe" }],
    },
  });
  return draft.observed_facts[0]?.normalized ?? draft.uncertainty[0]?.normalized;
}

function observedAtomWithRef(patient_id: string, ref: EvidenceRef): StateAtom {
  return {
    atom_id: `atom-${ref.evidence_id}`,
    patient_id,
    category: "observed_fact",
    domain: "lab",
    assertion: ref.summary ?? "Observed patient evidence",
    temporal: { status: "active" },
    source_authority: "ehr_authoritative",
    evidence_refs: [ref],
    supporting_evidence_refs: [ref],
    confidence: 0.9,
    model_visibility: "model_safe",
    provenance: { created_by_tool: "test", tool_version: "test", created_at: new Date(0).toISOString(), audit_refs: [ref.citation] },
  };
}

function manualKnowledgeSupportedAtom(overrides: Partial<StateAtom> & Record<string, unknown> = {}): StateAtom {
  return {
    atom_id: "atom-renal-classification",
    patient_id: "p-kw-validation",
    category: "inferred_state",
    domain: "lab",
    assertion: "Patient meets renal classification rule criteria based on eGFR evidence.",
    temporal: { status: "active" },
    source_authority: "agent_inferred",
    evidence_refs: [patientEgfrItem as any, governedKnowledgeItem as any],
    supporting_evidence_refs: [patientEgfrItem, governedKnowledgeItem],
    basis_evidence_refs: [patientEgfrItem as any, governedKnowledgeItem as any],
    inference_basis: {
      inference_kind: "clinical_classification",
      patient_evidence_ids: ["case-egfr"],
      knowledge_evidence_ids: ["kw-renal-rule"],
      knowledge_claim_ref: "structured:renal_rules/source_renal/rule_ckd_stage_3",
      required_predicates: [{ predicate_id: "egfr_below_60", description: "eGFR < 60" }],
      predicate_satisfactions: [{ predicate_id: "egfr_below_60", status: "satisfied", patient_evidence_ids: ["case-egfr"] }],
    },
    confidence: 0.86,
    assumptions: ["Knowledge-supported inference requires human review before downstream planning"],
    model_visibility: "model_safe",
    provenance: { created_by_tool: "test", tool_version: "test", created_at: new Date(0).toISOString(), audit_refs: ["case:p-kw/eGFR", "structured:renal_rules/source_renal/rule_ckd_stage_3"] },
    ...overrides,
  } as StateAtom;
}

describe("governed knowledge extraction regressions", () => {
  it("does not assign a later biomarker status to an earlier biomarker", () => {
    expect(normalizedFromText("EGFR is negative and ALK is positive")).toMatchObject({ code: "EGFR", value: "negative" });
    expect(normalizedFromText("EGFR status pending and ALK is positive")).toMatchObject({ code: "ALK", value: "positive" });
    expect(normalizedFromText("EGFR status unknown and ALK is positive")).not.toEqual(expect.objectContaining({ code: "EGFR", value: "positive" }));
  });

  it("preserves simple biomarker normalization controls", () => {
    expect(normalizedFromText("EGFR positive")).toMatchObject({ code: "EGFR", value: "positive" });
    expect(normalizedFromText("ALK negative")).toMatchObject({ code: "ALK", value: "negative" });
    expect(normalizedFromText("MSI high")).toMatchObject({ code: "MSI", value: "high" });
    expect(normalizedFromText("EGFR is negative; ALK is positive")).toMatchObject({ code: "EGFR", value: "negative" });
  });

  it("separates renal eGFR labs from EGFR gene biomarkers and preserves explicit lab units", () => {
    expect(normalizedFromText("Recent renal lab eGFR is 42 ml/min/1.73m².")).toMatchObject({ code: "egfr", value: 42, unit: "ml/min/1.73m²" });
    expect(normalizedFromText("eGFR: 42 mL/min/1.73m2")).toMatchObject({ code: "egfr", value: 42, unit: "mL/min/1.73m2" });
    expect(normalizedFromText("egfr 42 mL/min/1.73m2")).toMatchObject({ code: "egfr", value: 42, unit: "mL/min/1.73m2" });
    expect(normalizedFromText("eGFR low")).toBeUndefined();
    expect(normalizedFromText("EGFR 19")).not.toEqual(expect.objectContaining({ code: "egfr" }));
    expect(normalizedFromText("EGFR exon 19")).not.toEqual(expect.objectContaining({ code: "egfr" }));
    expect(normalizedFromText("egfr 19 deletion positive")).toMatchObject({ code: "EGFR", value: "positive" });
    expect(normalizedFromText("egfr 19 deletion positive")).not.toEqual(expect.objectContaining({ code: "egfr" }));
  });

  it("does not treat the bare noun mutation or unitless creatinine as established positive/comparable evidence", () => {
    expect(normalizedFromText("EGFR mutation negative")).toMatchObject({ code: "EGFR", value: "negative" });
    expect(normalizedFromText("BRCA mutation not detected")).toMatchObject({ code: "BRCA", value: "negative" });
    expect(normalizedFromText("EGFR mutation detected")).toMatchObject({ code: "EGFR", value: "mutated" });
    expect(normalizedFromText("EGFR mutation")).toBeUndefined();
    expect(normalizedFromText("creatinine 3")).toMatchObject({ code: "creatinine", value: 3 });
    expect(normalizedFromText("creatinine 3")).not.toHaveProperty("unit");
    expect(normalizedFromText("creatinine 1.2 mg/dL")).toMatchObject({ code: "creatinine", value: 1.2, unit: "mg/dL" });
    expect(normalizedFromText("creatinine 132.6 μmol/L")).toMatchObject({ code: "creatinine", value: 132.6, unit: "μmol/L" });
  });

  it("preserves knowledge_context evidence refs without downcasting or atomizing knowledge-only input", () => {
    const result = stateAtomExtract({
      patient_id: "p-kw-extract",
      evidence_bundle: { items: [governedKnowledgeItem as any] },
    });

    expect(result.context.evidence_refs).toHaveLength(1);
    expect(result.context.evidence_refs[0]).toMatchObject({
      evidence_id: "kw-renal-rule",
      source_type: "knowledge_context",
      source_authority: "governed_knowledge_context",
      policy_status: "model_safe",
    });
    expect(result.context.atoms).toEqual([]);
  });

  it("keeps generic knowledge-only bundles out of lockable patient-state atoms", () => {
    const draft = buildSnapshotDraft({
      patient_id: "p-kw-only",
      evidence_bundle: { items: [governedKnowledgeItem as any] },
    });

    expect(draft.observed_facts).toEqual([]);
    expect(draft.inferred_state).toEqual([]);
    expect(validateSnapshotDraft(draft).lock_ready).toBe(false);
  });

  it("fails closed for unknown governed source types instead of falling back to case_event", () => {
    const result = stateAtomExtract({
      patient_id: "p-unknown-source",
      evidence_bundle: { items: [{ ...governedKnowledgeItem, source_type: "unexpected_governed_source", citation: "opaque:test/unknown/source" } as any] },
    });

    expect(result.context.evidence_refs[0]?.source_type).not.toBe("case_event");
    expect(result.context.evidence_refs[0]?.source_authority).not.toBe("ehr_authoritative");
    expect(result.context.atoms).toEqual([]);
    expect([...result.warnings, ...result.context.review_flags].join("\n")).toMatch(/unknown_source_type|unsupported_source_type|fail/i);
  });

  it("rejects legacy knowledge_chunk from production patient-state lock", () => {
    const draft = buildSnapshotDraft({
      patient_id: "p-knowledge-chunk",
      evidence_bundle: { items: [{ ...governedKnowledgeItem, source_type: "knowledge_chunk", citation: "doc:guideline/chunk_1" } as any] },
    });

    expect(draft.observed_facts).toEqual([]);
    expect(codes(draft)).toContain("knowledge_chunk_not_allowed");
  });

  it("blocks failed, blocked, or unavailable evidence tool results at the public tool boundary", async () => {
    const buildTool = createPatientStateTools().find((tool) => tool.name === "pi_patient_state.build_snapshot")!;
    for (const status of ["blocked", "failed", "unavailable"] as const) {
      const result = await buildTool.execute(`call-${status}`, {
        patient_id: `p-tool-${status}`,
        evidence_bundle: {
          details: { status, code: "UPSTREAM_NOT_USABLE" },
          items: [patientEgfrItem],
        },
      });
      expect(result.details.status, status).not.toBe("passed");
      expect(result.details.state, status).toBeUndefined();
      expect(result.details.reason, status).toMatch(/evidence_tool_result_not_successful|upstream/i);
    }
  });

  it("unwraps strict passed evidence tool result envelopes at the public tool boundary", async () => {
    const buildTool = createPatientStateTools().find((tool) => tool.name === "pi_patient_state.build_snapshot")!;
    const raw = await buildTool.execute("call-raw-bundle", {
      patient_id: "p-tool-passed-raw",
      evidence_bundle: { items: [patientEgfrItem] },
    });
    const enveloped = await buildTool.execute("call-passed-envelope", {
      patient_id: "p-tool-passed-envelope",
      evidence_bundle: {
        content: [{ type: "text", text: "passed evidence bundle" }],
        details: { status: "passed", items: [patientEgfrItem], warnings: ["envelope-warning"] },
      },
    });

    expect(enveloped.details.status).toBe("passed");
    expect(enveloped.details.state?.observed_facts.map((atom) => atom.assertion)).toEqual(raw.details.state?.observed_facts.map((atom) => atom.assertion));
    expect(enveloped.details.state?.observed_facts.length).toBeGreaterThan(0);
  });

  it("rejects passed evidence tool result envelopes without usable details.items", async () => {
    const buildTool = createPatientStateTools().find((tool) => tool.name === "pi_patient_state.build_snapshot")!;
    const result = await buildTool.execute("call-passed-envelope-no-items", {
      patient_id: "p-tool-passed-envelope-no-items",
      evidence_bundle: {
        content: [{ type: "text", text: "passed evidence bundle without items" }],
        details: { status: "passed" },
      },
    });

    expect(result.details.status).toBe("failed");
    expect(result.details.state).toBeUndefined();
    expect(result.details.reason).toMatch(/evidence_tool_result_missing_items|upstream/i);
  });

  it("rejects top-level-only passed evidence tool envelopes even when details.items exists", async () => {
    const buildTool = createPatientStateTools().find((tool) => tool.name === "pi_patient_state.build_snapshot")!;
    const result = await buildTool.execute("call-top-level-passed-envelope", {
      patient_id: "p-tool-top-level-passed-envelope",
      evidence_bundle: {
        status: "passed",
        details: { items: [patientEgfrItem] },
      },
    });

    expect(result.details.status).toBe("failed");
    expect(result.details.state).toBeUndefined();
    expect(result.details.reason).toMatch(/evidence_tool_result_missing_items|strict details.status|upstream/i);
  });
});

describe("governed knowledge snapshot validation regressions", () => {
  it("rejects full EvidenceRef payload embedded inside ID-only inference_basis", () => {
    const draft = buildSnapshotDraft({ patient_id: "p-kw-validation", evidence_bundle: { items: [patientEgfrItem as any] } });
    draft.inferred_state.push(manualKnowledgeSupportedAtom({
      inference_basis: {
        inference_kind: "clinical_classification",
        patient_evidence_ids: ["case-egfr"],
        knowledge_evidence_ids: ["kw-renal-rule"],
        knowledge_claim_ref: "structured:renal_rules/source_renal/rule_ckd_stage_3",
        evidence_refs: [governedKnowledgeItem],
        required_predicates: [],
        predicate_satisfactions: [],
      },
    } as any));

    expect(codes(draft)).toContain("knowledge_inference_basis_full_ref_payload");
  });

  it("rejects missing, duplicate, unknown, and not_satisfied predicate bindings", () => {
    const badCases = [
      ["missing", []],
      ["duplicate", [
        { predicate_id: "egfr_below_60", status: "satisfied", patient_evidence_ids: ["case-egfr"] },
        { predicate_id: "egfr_below_60", status: "satisfied", patient_evidence_ids: ["case-egfr"] },
      ]],
      ["unknown", [{ predicate_id: "unknown_predicate", status: "satisfied", patient_evidence_ids: ["case-egfr"] }]],
      ["not_satisfied", [{ predicate_id: "egfr_below_60", status: "not_satisfied", patient_evidence_ids: ["case-egfr"] }]],
    ] as const;

    for (const [label, predicate_satisfactions] of badCases) {
      const draft = buildSnapshotDraft({ patient_id: `p-predicate-${label}`, evidence_bundle: { items: [patientEgfrItem as any] } });
      draft.inferred_state.push(manualKnowledgeSupportedAtom({
        patient_id: `p-predicate-${label}`,
        inference_basis: {
          inference_kind: "clinical_classification",
          patient_evidence_ids: ["case-egfr"],
          knowledge_evidence_ids: ["kw-renal-rule"],
          knowledge_claim_ref: "structured:renal_rules/source_renal/rule_ckd_stage_3",
          required_predicates: [{ predicate_id: "egfr_below_60", description: "eGFR < 60" }],
          predicate_satisfactions,
        },
      } as any));
      expect(codes(draft), label).toContain("knowledge_inference_predicate_contract_violation");
    }
  });

  it("rejects unbound claim refs, claim-kind mismatches, and non-patient evidence predicate bindings", () => {
    const cases: Array<[string, Partial<Record<string, unknown>>, string]> = [
      ["claim-ref", { knowledge_claim_ref: "structured:other/source/rule" }, "knowledge_claim_ref_unbound"],
      ["kind-mismatch", { inference_kind: "rule_derived_risk_flag" }, "knowledge_claim_mapping_mismatch"],
      ["patient-evidence", { patient_evidence_ids: ["kw-renal-rule"], predicate_satisfactions: [{ predicate_id: "egfr_below_60", status: "satisfied", patient_evidence_ids: ["kw-renal-rule"] }] }, "knowledge_patient_evidence_not_allowlisted"],
      ["empty-predicates", { required_predicates: [], predicate_satisfactions: [] }, "knowledge_inference_predicate_contract_violation"],
      ["multi-patient-binding", { patient_evidence_ids: ["case-egfr", "case-other"], predicate_satisfactions: [{ predicate_id: "egfr_below_60", status: "satisfied", patient_evidence_ids: ["case-egfr", "case-other"] }] }, "knowledge_inference_predicate_contract_violation"],
      ["unbound-patient-id", { patient_evidence_ids: ["case-egfr", "case-other"] }, "knowledge_inference_predicate_contract_violation"],
      ["duplicate-patient-id", { patient_evidence_ids: ["case-egfr", "case-egfr"] }, "knowledge_inference_predicate_contract_violation"],
      ["null-patient-id", { patient_evidence_ids: ["case-egfr", null] }, "knowledge_inference_predicate_contract_violation"],
      ["empty-patient-id", { patient_evidence_ids: ["case-egfr", ""] }, "knowledge_inference_predicate_contract_violation"],
      ["null-knowledge-id", { knowledge_evidence_ids: ["kw-renal-rule", null] }, "knowledge_evidence_id_unresolved"],
      ["empty-knowledge-id", { knowledge_evidence_ids: ["kw-renal-rule", ""] }, "knowledge_evidence_id_unresolved"],
      ["null-predicate-patient-id", { predicate_satisfactions: [{ predicate_id: "egfr_below_60", status: "satisfied", patient_evidence_ids: ["case-egfr", null] }] }, "knowledge_inference_predicate_contract_violation"],
      ["empty-predicate-patient-id", { predicate_satisfactions: [{ predicate_id: "egfr_below_60", status: "satisfied", patient_evidence_ids: ["case-egfr", ""] }] }, "knowledge_inference_predicate_contract_violation"],
    ];

    for (const [label, basisOverrides, expectedCode] of cases) {
      const draft = buildSnapshotDraft({ patient_id: `p-${label}`, evidence_bundle: { items: [patientEgfrItem as any] } });
      const atom = manualKnowledgeSupportedAtom({ patient_id: `p-${label}` }) as any;
      atom.inference_basis = { ...atom.inference_basis, ...basisOverrides };
      draft.inferred_state.push(atom);
      expect(codes(draft), label).toContain(expectedCode);
    }
  });

  it("rejects unknown patient evidence provenance in direct snapshot validation", () => {
    const unknownPatientEvidence = { ...patientEgfrItem, source_type: "unknown", source_authority: "unknown" } as any;
    const draft = buildSnapshotDraft({ patient_id: "p-unknown-direct", evidence_bundle: { items: [patientEgfrItem as any] } });
    const atom = manualKnowledgeSupportedAtom({
      patient_id: "p-unknown-direct",
      evidence_refs: [unknownPatientEvidence, governedKnowledgeItem as any],
      supporting_evidence_refs: [unknownPatientEvidence, governedKnowledgeItem],
      basis_evidence_refs: [unknownPatientEvidence, governedKnowledgeItem as any],
      inference_basis: {
        inference_kind: "clinical_classification",
        patient_evidence_ids: ["case-egfr"],
        knowledge_evidence_ids: ["kw-renal-rule"],
        knowledge_claim_ref: "structured:renal_rules/source_renal/rule_ckd_stage_3",
        required_predicates: [{ predicate_id: "egfr_below_60", description: "eGFR < 60" }],
        predicate_satisfactions: [{ predicate_id: "egfr_below_60", status: "satisfied", patient_evidence_ids: ["case-egfr"] }],
      },
    } as any);
    draft.inferred_state.push(atom);
    draft.evidence_map[atom.atom_id] = atom.supporting_evidence_refs!;

    expect(codes(draft)).toEqual(expect.arrayContaining(["unknown_source_type", "knowledge_patient_evidence_not_allowlisted"]));
  });

  it("rejects direct governed refs with forged fresh status but stale as_of plus SLA", () => {
    const draft = buildSnapshotDraft({ patient_id: "p-forged-freshness", evidence_bundle: { items: [patientEgfrItem as any] } });
    const staleKnowledge = {
      ...governedKnowledgeItem,
      metadata: {
        ...governedKnowledgeItem.metadata,
        freshness: { status: "fresh", as_of: "2020-01-01T00:00:00Z", freshness_sla: "P1D" },
      },
    } as any;
    const atom = manualKnowledgeSupportedAtom({
      patient_id: "p-forged-freshness",
      evidence_refs: [patientEgfrItem as any, staleKnowledge],
      supporting_evidence_refs: [patientEgfrItem, staleKnowledge],
      basis_evidence_refs: [patientEgfrItem as any, staleKnowledge],
    } as any);
    draft.inferred_state.push(atom);
    draft.evidence_map[atom.atom_id] = atom.supporting_evidence_refs!;

    expect(codes(draft)).toContain("knowledge_freshness_not_fresh");
  });

  it("rejects direct governed refs carrying raw capability or backend metadata before lock", () => {
    const rawKnowledge = {
      ...governedKnowledgeItem,
      knowledge_context_ref: "kwctx_v1_SHOULD_NOT_LEAK_SHOULD_NOT_LEAK_SHOULD_NOT_LEAK",
      knowledge_base_id: "backend-kb-123",
      item_digest: "sha256:raw-digest-should-not-leak",
      provenance_hash: "raw-provenance-hash",
      metadata: {
        ...governedKnowledgeItem.metadata,
        knowledge_context_ref: "kwctx_v1_SHOULD_NOT_LEAK_SHOULD_NOT_LEAK_SHOULD_NOT_LEAK",
        knowledge_base_id: "backend-kb-123",
        item_digest: "sha256:raw-digest-should-not-leak",
        provenance_hash: "raw-provenance-hash",
      },
    } as any;
    const draft = buildSnapshotDraft({ patient_id: "p-direct-raw-governed", evidence_bundle: { items: [patientEgfrItem as any] } });
    const atom = manualKnowledgeSupportedAtom({
      patient_id: "p-direct-raw-governed",
      evidence_refs: [patientEgfrItem as any, rawKnowledge],
      supporting_evidence_refs: [patientEgfrItem, rawKnowledge],
      basis_evidence_refs: [patientEgfrItem as any, rawKnowledge],
    } as any);
    draft.inferred_state.push(atom);
    draft.evidence_map[atom.atom_id] = atom.supporting_evidence_refs!;

    const validation = validateSnapshotDraft(draft);
    expect(validation.valid).toBe(false);
    expect(validation.lock_ready).toBe(false);
    expect(validation.violations.map((violation) => violation.code)).toContain("knowledge_raw_governed_metadata");
  });

  it("uses trusted validation time instead of caller-forged snapshot_time for governed freshness", () => {
    const draft = buildSnapshotDraft({ patient_id: "p-forged-snapshot-time", evidence_bundle: { items: [patientEgfrItem as any] } });
    draft.snapshot_time = "2020-01-01T12:00:00Z";
    const staleKnowledge = {
      ...governedKnowledgeItem,
      metadata: {
        ...governedKnowledgeItem.metadata,
        freshness: { status: "fresh", as_of: "2020-01-01T00:00:00Z", freshness_sla: "P1D" },
      },
    } as any;
    const atom = manualKnowledgeSupportedAtom({
      patient_id: "p-forged-snapshot-time",
      evidence_refs: [patientEgfrItem as any, staleKnowledge],
      supporting_evidence_refs: [patientEgfrItem, staleKnowledge],
      basis_evidence_refs: [patientEgfrItem as any, staleKnowledge],
    } as any);
    draft.inferred_state.push(atom);
    draft.evidence_map[atom.atom_id] = atom.supporting_evidence_refs!;

    expect(codes(draft)).toContain("knowledge_freshness_not_fresh");
  });

  it("generates predicate-bound patient_evidence_ids without extra unbound patient refs", () => {
    const draft = buildSnapshotDraft({
      patient_id: "p-generated-basis",
      evidence_bundle: {
        items: [
          patientEgfrItem as any,
          { ...patientEgfrItem, evidence_id: "case-creatinine", citation: "case:p-kw/creatinine", text: "Recent creatinine is 1.6 mg/dL." } as any,
          governedKnowledgeItem as any,
        ],
      },
    });
    const knowledgeAtom = draft.inferred_state.find((item) => item.inference_basis?.knowledge_evidence_ids?.includes("kw-renal-rule"));

    expect(knowledgeAtom?.inference_basis?.patient_evidence_ids).toEqual(["case-egfr"]);
    expect(knowledgeAtom?.supporting_evidence_refs?.map((ref) => ref.evidence_id)).toEqual(["case-egfr", "kw-renal-rule"]);
    expect(knowledgeAtom?.inference_basis?.predicate_satisfactions).toEqual([
      { predicate_id: "patient_classification_evidence_bound", status: "satisfied", patient_evidence_ids: ["case-egfr"] },
    ]);
    expect(validateSnapshotDraft(draft).valid).toBe(true);
  });

  it("rejects extra governed support refs omitted from ID-only inference_basis", () => {
    const draft = buildSnapshotDraft({ patient_id: "p-unbound-governed-support", evidence_bundle: { items: [patientEgfrItem as any] } });
    const extraKnowledge = { ...governedKnowledgeItem, evidence_id: "kw-extra-rule", citation: "structured:renal_rules/source_renal/extra_rule" } as any;
    const atom = manualKnowledgeSupportedAtom({
      patient_id: "p-unbound-governed-support",
      evidence_refs: [patientEgfrItem as any, governedKnowledgeItem as any, extraKnowledge],
      supporting_evidence_refs: [patientEgfrItem, governedKnowledgeItem, extraKnowledge],
      basis_evidence_refs: [patientEgfrItem as any, governedKnowledgeItem as any, extraKnowledge],
    } as any);
    draft.inferred_state.push(atom);
    draft.evidence_map[atom.atom_id] = atom.supporting_evidence_refs!;

    expect(codes(draft)).toContain("knowledge_support_ref_unbound");
  });

  it("rejects extra patient support refs omitted from predicate-bound inference_basis", () => {
    const extraPatient = { ...patientEgfrItem, evidence_id: "case-creatinine", citation: "case:p-kw/creatinine", text: "Recent creatinine is 1.6 mg/dL." } as any;
    const draft = buildSnapshotDraft({ patient_id: "p-unbound-patient-support", evidence_bundle: { items: [patientEgfrItem as any, extraPatient] } });
    const atom = manualKnowledgeSupportedAtom({
      patient_id: "p-unbound-patient-support",
      evidence_refs: [patientEgfrItem as any, extraPatient, governedKnowledgeItem as any],
      supporting_evidence_refs: [patientEgfrItem, extraPatient, governedKnowledgeItem],
      basis_evidence_refs: [patientEgfrItem as any, extraPatient, governedKnowledgeItem as any],
    } as any);
    draft.inferred_state.push(atom);
    draft.evidence_map[atom.atom_id] = atom.supporting_evidence_refs!;

    expect(codes(draft)).toContain("knowledge_support_ref_unbound");
  });

  it("locks canonical supporting_evidence_refs while preserving legacy evidence_refs for downstream readers", async () => {
    const draft = buildSnapshotDraft({ patient_id: "p-support-only-lock", evidence_bundle: { items: [patientEgfrItem as any] } });
    const observed = draft.observed_facts[0]!;
    observed.supporting_evidence_refs = observed.evidence_refs;
    delete (observed as any).evidence_refs;
    draft.evidence_map[observed.atom_id] = observed.supporting_evidence_refs;

    const validation = validateSnapshotDraft(draft);
    expect(validation.valid).toBe(true);
    expect(validation.lock_ready).toBe(true);

    const locked = await lockSnapshotDraft(draft, validation);
    const lockedObserved = locked.observed_facts.find((atom) => atom.atom_id === observed.atom_id)!;
    expect(lockedObserved.evidence_refs).toEqual(lockedObserved.supporting_evidence_refs);
    expect(() => computeBeliefDeviation(locked)).not.toThrow();
  });

  it("does not generate review inferred state from unsupported patient ref authority pairs", () => {
    const invalidRef = {
      evidence_id: "sem-invalid-authority",
      citation: "semantic:invalid-authority",
      source_type: "semantic_feature",
      source_authority: "ehr_authoritative",
      policy_status: "model_safe",
      summary: "Semantic feature with unsupported authority pair",
    } as EvidenceRef;
    const atom = observedAtomWithRef("p-invalid-generator-ref", invalidRef);

    const result = inferredStateGenerate({
      patient_id: "p-invalid-generator-ref",
      compilation_time: "2026-06-24T00:00:00Z",
      atoms: [atom],
      review_flags: ["manual_review_required"],
      missing_information: [],
      unresolved_conflicts: [],
      warnings: [],
      evidence_refs: [invalidRef],
    });

    expect(result.context.atoms).toHaveLength(1);
    expect(result.context.atoms.some((candidate) => candidate.provenance.created_by_tool === "inferred_state_generate")).toBe(false);
  });

  it("still generates review inferred state from allowlisted patient refs", () => {
    const validRef = {
      evidence_id: "case-valid-authority",
      citation: "case:p-generator/valid",
      source_type: "case_event",
      source_authority: "ehr_authoritative",
      policy_status: "model_safe",
      summary: "Allowlisted case evidence",
    } as EvidenceRef;
    const atom = observedAtomWithRef("p-valid-generator-ref", validRef);

    const result = inferredStateGenerate({
      patient_id: "p-valid-generator-ref",
      compilation_time: "2026-06-24T00:00:00Z",
      atoms: [atom],
      review_flags: ["manual_review_required"],
      missing_information: [],
      unresolved_conflicts: [],
      warnings: [],
      evidence_refs: [validRef],
    });

    const generated = result.context.atoms.find((candidate) => candidate.provenance.created_by_tool === "inferred_state_generate");
    expect(generated?.evidence_refs).toEqual([validRef]);
  });

  it("rejects legacy basis_evidence_refs that hide governed knowledge outside canonical refs", () => {
    const draft = buildSnapshotDraft({ patient_id: "p-hidden-basis-kw", evidence_bundle: { items: [patientEgfrItem as any] } });
    const atom = manualKnowledgeSupportedAtom({
      patient_id: "p-hidden-basis-kw",
      evidence_refs: [patientEgfrItem as any],
      supporting_evidence_refs: [patientEgfrItem],
      basis_evidence_refs: [patientEgfrItem as any, governedKnowledgeItem as any],
      inference_basis: undefined,
    } as any);
    draft.inferred_state.push(atom);
    draft.evidence_map[atom.atom_id] = atom.supporting_evidence_refs!;

    expect(codes(draft)).toContain("knowledge_basis_ref_not_canonical");
  });

  it("rejects legacy basis_evidence_refs governed knowledge even when forged to collide with canonical patient ref identity", () => {
    const draft = buildSnapshotDraft({ patient_id: "p-hidden-basis-collision", evidence_bundle: { items: [patientEgfrItem as any] } });
    const atom = manualKnowledgeSupportedAtom({
      patient_id: "p-hidden-basis-collision",
      evidence_refs: [patientEgfrItem as any],
      supporting_evidence_refs: [patientEgfrItem],
      basis_evidence_refs: [{ ...governedKnowledgeItem, evidence_id: "case-egfr", citation: "case:p-kw/eGFR" } as any],
      inference_basis: undefined,
    } as any);
    draft.inferred_state.push(atom);
    draft.evidence_map[atom.atom_id] = atom.supporting_evidence_refs!;

    expect(codes(draft)).toContain("knowledge_basis_ref_not_canonical");
  });

  it("rejects non-knowledge legacy basis_evidence_refs that drift from canonical refs", () => {
    const draft = buildSnapshotDraft({ patient_id: "p-non-knowledge-basis-drift", evidence_bundle: { items: [patientEgfrItem as any] } });
    const atom: StateAtom = {
      atom_id: "atom-non-knowledge-inference",
      patient_id: "p-non-knowledge-basis-drift",
      category: "inferred_state",
      domain: "risk_red_flag",
      assertion: "Patient state requires review based on case evidence.",
      temporal: { status: "active" },
      source_authority: "agent_inferred",
      evidence_refs: [patientEgfrItem as any],
      supporting_evidence_refs: [patientEgfrItem],
      basis_evidence_refs: [{ ...patientEgfrItem, evidence_id: "case-other", citation: "case:p-kw/other" } as any],
      confidence: 0.6,
      assumptions: ["review-only inference"],
      model_visibility: "model_safe",
      provenance: { created_by_tool: "test", tool_version: "test", created_at: new Date(0).toISOString(), audit_refs: ["case:p-kw/eGFR"] },
    } as StateAtom;
    draft.inferred_state.push(atom);
    draft.evidence_map[atom.atom_id] = atom.supporting_evidence_refs!;

    expect(codes(draft)).toContain("basis_evidence_ref_not_canonical");
  });

  it("rejects missing canonical evidence_map entries", () => {
    const draft = buildSnapshotDraft({ patient_id: "p-evidence-map-missing", evidence_bundle: { items: [patientEgfrItem as any] } });
    delete draft.evidence_map[draft.observed_facts[0]!.atom_id];

    expect(codes(draft)).toContain("evidence_map_mismatch");
  });

  it("rejects treatment-like governed inference taxonomy even with otherwise admissible refs", () => {
    const draft = buildSnapshotDraft({ patient_id: "p-treatment-taxonomy", evidence_bundle: { items: [patientEgfrItem as any] } });
    draft.inferred_state.push(manualKnowledgeSupportedAtom({
      domain: "medication",
      assertion: "Patient is eligible for dose adjustment candidate intervention.",
      inference_basis: {
        inference_kind: "treatment_eligibility",
        patient_evidence_ids: ["case-egfr"],
        knowledge_evidence_ids: ["kw-renal-rule"],
        knowledge_claim_ref: "structured:renal_rules/source_renal/rule_ckd_stage_3",
        required_predicates: [{ predicate_id: "egfr_below_60", description: "eGFR < 60" }],
        predicate_satisfactions: [{ predicate_id: "egfr_below_60", status: "satisfied", patient_evidence_ids: ["case-egfr"] }],
      },
    } as any));

    expect(codes(draft)).toEqual(expect.arrayContaining(["forbidden_knowledge_inference_taxonomy", "treatment_recommendation_leak"]));
  });

  it("rejects knowledge-supported atoms smuggled into observed projections", () => {
    const draft = buildSnapshotDraft({ patient_id: "p-projection-kw", evidence_bundle: { items: [patientEgfrItem as any] } });
    draft.observed_facts.push(manualKnowledgeSupportedAtom({
      patient_id: "p-projection-kw",
      atom_id: "observed-kw-smuggle",
      category: "observed_fact",
      source_authority: "agent_inferred",
    } as any));

    expect(codes(draft)).toContain("forbidden_knowledge_projection");
  });

  it("keeps governed raw capability refs and digests out of patient-state serialized output", () => {
    const draft = buildSnapshotDraft({
      patient_id: "p-raw-leak",
      evidence_bundle: {
        items: [{
          ...governedKnowledgeItem,
          knowledge_context_ref: "kwctx_v1_SHOULD_NOT_LEAK",
          knowledge_base_id: "backend-kb-123",
          item_digest: "sha256:raw-digest-should-not-leak",
          provenance_hash: "raw-provenance-hash",
          metadata: { ...governedKnowledgeItem.metadata, item_digest: "sha256:raw-digest-should-not-leak" },
        } as any],
      },
    });

    expect(JSON.stringify(draft)).not.toMatch(/kwctx_v1_|knowledge_context_ref|knowledge_base_id|backend-kb-123|raw-provenance-hash|item_digest|raw-digest-should-not-leak/);
  });
});
