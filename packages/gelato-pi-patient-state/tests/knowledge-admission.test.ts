import { describe, expect, it } from "vitest";
import {
  canonicalEvidenceRefsForAtom,
  evaluateKnowledgeRefForPatientState,
  isPatientEvidenceRef,
  mapKnowledgeClaimToPatientStateInferenceKind,
  validateKnowledgeInferenceBasis,
  validateKnowledgeSupportedAtom,
} from "../src/knowledge-admission.ts";
import type { EvidenceRef, StateAtom } from "../src/types.ts";

const TEST_NOW = "2026-06-23T12:00:00Z";

function knowledgeRef(overrides: Record<string, unknown> = {}): EvidenceRef {
  return {
    evidence_id: "kw-renal-rule",
    citation: "structured:renal_rules/source_renal/rule_ckd_stage_3",
    source_type: "knowledge_context",
    source_authority: "governed_knowledge_context",
    policy_status: "model_safe",
    governed_knowledge: {
      freshness: { status: "fresh", as_of: "2026-06-23T00:00:00Z", freshness_sla: "P30D" },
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
    summary: "Renal classification rule",
    ...overrides,
  } as EvidenceRef;
}

function patientRef(overrides: Record<string, unknown> = {}): EvidenceRef {
  return {
    evidence_id: "case-egfr",
    citation: "case:p/eGFR",
    source_type: "case_event",
    source_authority: "ehr_authoritative",
    policy_status: "model_safe",
    summary: "eGFR 42",
    ...overrides,
  } as EvidenceRef;
}

function basis(overrides: Record<string, unknown> = {}) {
  return {
    inference_kind: "clinical_classification",
    patient_evidence_ids: ["case-egfr"],
    knowledge_evidence_ids: ["kw-renal-rule"],
    knowledge_claim_ref: "structured:renal_rules/source_renal/rule_ckd_stage_3",
    required_predicates: [{ predicate_id: "egfr_below_60", description: "eGFR < 60" }],
    predicate_satisfactions: [{ predicate_id: "egfr_below_60", status: "satisfied", patient_evidence_ids: ["case-egfr"] }],
    ...overrides,
  };
}

function atom(overrides: Record<string, unknown> = {}): StateAtom {
  const refs = [patientRef(), knowledgeRef()];
  return {
    atom_id: "atom-renal-classification",
    patient_id: "p-admission",
    category: "inferred_state",
    domain: "lab",
    assertion: "Renal classification is inferred from eGFR and governed structured knowledge.",
    temporal: { status: "active" },
    source_authority: "agent_inferred",
    evidence_refs: refs,
    supporting_evidence_refs: refs,
    inference_basis: basis(),
    basis_evidence_refs: refs,
    confidence: 0.86,
    assumptions: ["review-gated inference"],
    model_visibility: "model_safe",
    provenance: { created_by_tool: "test", tool_version: "test", created_at: new Date(0).toISOString(), audit_refs: refs.map((ref) => ref.citation) },
    ...overrides,
  } as StateAtom;
}

function expectRejected(result: { lock_ready: boolean; reason_codes: string[] }, code: string) {
  expect(result.lock_ready).toBe(false);
  expect(result.reason_codes).toContain(code);
}

describe("governed knowledge admission API", () => {
  it("maps only closed governed claim types to patient-state inference kinds", () => {
    expect(mapKnowledgeClaimToPatientStateInferenceKind("classification_rule")).toBe("clinical_classification");
    expect(mapKnowledgeClaimToPatientStateInferenceKind("safety_rule")).toBe("rule_derived_risk_flag");
    for (const claimType of ["treatment_eligibility", "dose_selection", "candidate_intervention", "regulatory_approval", "unknown"] as const) {
      expect(mapKnowledgeClaimToPatientStateInferenceKind(claimType)).toBeNull();
    }
  });

  it("admits only active fresh model-safe structured or hybrid governed knowledge refs", () => {
    expect(evaluateKnowledgeRefForPatientState(knowledgeRef(), TEST_NOW).lock_ready).toBe(true);
    expect(evaluateKnowledgeRefForPatientState(knowledgeRef({
      governed_knowledge: { ...(knowledgeRef() as any).governed_knowledge, freshness: { status: "fresh", as_of: "2026-06-01T00:00:00Z", freshness_sla: "P4W" } },
    }), TEST_NOW).lock_ready).toBe(true);
    expectRejected(evaluateKnowledgeRefForPatientState(knowledgeRef()), "knowledge_freshness_not_fresh");

    const failures: Array<[string, EvidenceRef, string]> = [
      ["source_type", knowledgeRef({ source_type: "knowledge_chunk" }), "knowledge_source_type_not_context"],
      ["source_authority", knowledgeRef({ source_authority: "ehr_authoritative" }), "knowledge_source_authority_not_governed"],
      ["policy_status", knowledgeRef({ policy_status: undefined }), "knowledge_policy_status_not_model_safe"],
      ["visibility", knowledgeRef({ governed_knowledge: { ...(knowledgeRef() as any).governed_knowledge, visibility: "audit_only" } }), "knowledge_visibility_not_model_safe"],
      ["governance_policy_status", knowledgeRef({ governed_knowledge: { ...(knowledgeRef() as any).governed_knowledge, governance_policy_status: "downgraded" } }), "knowledge_governance_policy_not_allowed"],
      ["missing_governance_policy_status", knowledgeRef({ governed_knowledge: { ...(knowledgeRef() as any).governed_knowledge, governance_policy_status: undefined } }), "knowledge_governance_policy_not_allowed"],
      ["validity", knowledgeRef({ governed_knowledge: { ...(knowledgeRef() as any).governed_knowledge, validity: "provisional" } }), "knowledge_validity_not_active"],
      ["freshness", knowledgeRef({ governed_knowledge: { ...(knowledgeRef() as any).governed_knowledge, freshness: { status: "stale" } } }), "knowledge_freshness_not_fresh"],
      ["forged_freshness", knowledgeRef({ governed_knowledge: { ...(knowledgeRef() as any).governed_knowledge, freshness: { status: "fresh", as_of: "2026-01-01T00:00:00Z", freshness_sla: "P1D" } } }), "knowledge_freshness_not_fresh"],
      ["future_freshness", knowledgeRef({ governed_knowledge: { ...(knowledgeRef() as any).governed_knowledge, freshness: { status: "fresh", as_of: "2999-01-01T00:00:00Z", freshness_sla: "P1D" } } }), "knowledge_freshness_not_fresh"],
      ["empty_freshness", knowledgeRef({ governed_knowledge: { ...(knowledgeRef() as any).governed_knowledge, freshness: {} } }), "knowledge_freshness_not_fresh"],
      ["representation", knowledgeRef({ governed_knowledge: { ...(knowledgeRef() as any).governed_knowledge, representation: "document_rag" } }), "knowledge_representation_not_structured"],
      ["allowed_uses", knowledgeRef({ governed_knowledge: { ...(knowledgeRef() as any).governed_knowledge, allowed_uses: ["audit"] } }), "knowledge_allowed_use_missing_context_reference"],
      ["evidence_role", knowledgeRef({ governed_knowledge: { ...(knowledgeRef() as any).governed_knowledge, evidence_role: "hypothesis_generating" } }), "knowledge_evidence_role_not_lock_support"],
      ["record_kind", knowledgeRef({ governed_knowledge: { ...(knowledgeRef() as any).governed_knowledge, record_kind: "document" } }), "knowledge_record_kind_not_claim_or_record"],
      ["claim_type", knowledgeRef({ governed_knowledge: { ...(knowledgeRef() as any).governed_knowledge, claim_type: "treatment_eligibility" } }), "knowledge_claim_type_not_mappable"],
      ["citation", knowledgeRef({ citation: "" }), "knowledge_citation_missing"],
    ];

    for (const [label, ref, code] of failures) expectRejected(evaluateKnowledgeRefForPatientState(ref, TEST_NOW), code);
  });

  it("canonicalizes malformed legacy basis refs without throwing", () => {
    for (const malformed of [null, undefined]) {
      expect(() => canonicalEvidenceRefsForAtom(atom({ basis_evidence_refs: [malformed] }))).not.toThrow();
      expect(canonicalEvidenceRefsForAtom(atom({ basis_evidence_refs: [malformed] })).reason_codes).toContain("basis_evidence_ref_not_canonical");
    }

    const result = canonicalEvidenceRefsForAtom(atom({
      evidence_refs: [patientRef()],
      supporting_evidence_refs: [patientRef()],
      basis_evidence_refs: [null, knowledgeRef()],
    }));
    expect(result.reason_codes).toEqual(expect.arrayContaining(["basis_evidence_ref_not_canonical", "knowledge_basis_ref_not_canonical"]));
  });

  it("exports the canonical patient evidence ref allowlist predicate", () => {
    expect(isPatientEvidenceRef(patientRef())).toBe(true);
    expect(isPatientEvidenceRef(patientRef({ source_type: "semantic_feature", source_authority: "ehr_authoritative" }))).toBe(false);
    expect(isPatientEvidenceRef(undefined)).toBe(false);
  });

  it("validates ID-only inference basis, predicate bindings, claim binding, and patient evidence allowlist", () => {
    const evidence = [patientRef(), knowledgeRef()];
    expect(validateKnowledgeInferenceBasis(basis(), evidence, TEST_NOW).lock_ready).toBe(true);

    expectRejected(validateKnowledgeInferenceBasis(basis({ evidence_refs: [knowledgeRef()] }), evidence, TEST_NOW), "knowledge_inference_basis_full_ref_payload");
    expectRejected(validateKnowledgeInferenceBasis(basis({ required_predicates: [], predicate_satisfactions: [] }), evidence, TEST_NOW), "knowledge_inference_predicate_contract_violation");
    expectRejected(validateKnowledgeInferenceBasis(basis({ required_predicates: [{ description: "missing id" }] }), evidence, TEST_NOW), "knowledge_inference_predicate_contract_violation");
    expectRejected(validateKnowledgeInferenceBasis(basis({ predicate_satisfactions: [] }), evidence, TEST_NOW), "knowledge_inference_predicate_contract_violation");
    expectRejected(validateKnowledgeInferenceBasis(basis({ predicate_satisfactions: [{ predicate_id: "egfr_below_60", status: "satisfied", patient_evidence_ids: ["case-egfr", "case-creatinine"] }] }), [patientRef(), patientRef({ evidence_id: "case-creatinine", citation: "case:p/creatinine" }), knowledgeRef()], TEST_NOW), "knowledge_inference_predicate_contract_violation");
    expectRejected(validateKnowledgeInferenceBasis(basis({ patient_evidence_ids: ["case-egfr", "case-creatinine"] }), [patientRef(), patientRef({ evidence_id: "case-creatinine", citation: "case:p/creatinine" }), knowledgeRef()], TEST_NOW), "knowledge_inference_predicate_contract_violation");
    expectRejected(validateKnowledgeInferenceBasis(basis({ patient_evidence_ids: ["case-egfr", "case-egfr"] }), evidence, TEST_NOW), "knowledge_inference_predicate_contract_violation");
    expectRejected(validateKnowledgeInferenceBasis(basis({ patient_evidence_ids: ["case-egfr", null] }), evidence, TEST_NOW), "knowledge_inference_predicate_contract_violation");
    expectRejected(validateKnowledgeInferenceBasis(basis({ patient_evidence_ids: ["case-egfr", ""] }), evidence, TEST_NOW), "knowledge_inference_predicate_contract_violation");
    expectRejected(validateKnowledgeInferenceBasis(basis({ knowledge_evidence_ids: ["kw-renal-rule", null] }), evidence, TEST_NOW), "knowledge_evidence_id_unresolved");
    expectRejected(validateKnowledgeInferenceBasis(basis({ knowledge_evidence_ids: ["kw-renal-rule", ""] }), evidence, TEST_NOW), "knowledge_evidence_id_unresolved");
    expectRejected(validateKnowledgeInferenceBasis(basis({ knowledge_evidence_ids: ["kw-renal-rule", "kw-renal-rule"] }), evidence, TEST_NOW), "knowledge_evidence_id_unresolved");
    expectRejected(validateKnowledgeInferenceBasis(basis({ predicate_satisfactions: [{ predicate_id: "egfr_below_60", status: "satisfied", patient_evidence_ids: ["case-egfr", null] }] }), evidence, TEST_NOW), "knowledge_inference_predicate_contract_violation");
    expectRejected(validateKnowledgeInferenceBasis(basis({ predicate_satisfactions: [{ predicate_id: "egfr_below_60", status: "satisfied", patient_evidence_ids: ["case-egfr", ""] }] }), evidence, TEST_NOW), "knowledge_inference_predicate_contract_violation");
    expectRejected(validateKnowledgeInferenceBasis(basis({ predicate_satisfactions: [{ predicate_id: "egfr_below_60", status: "not_satisfied", patient_evidence_ids: ["case-egfr"] }] }), evidence, TEST_NOW), "knowledge_inference_predicate_contract_violation");
    expectRejected(validateKnowledgeInferenceBasis(basis({ knowledge_claim_ref: "structured:outside/ref" }), evidence, TEST_NOW), "knowledge_claim_ref_unbound");
    expectRejected(validateKnowledgeInferenceBasis(basis({ inference_kind: "rule_derived_risk_flag" }), evidence, TEST_NOW), "knowledge_claim_mapping_mismatch");
    expectRejected(validateKnowledgeInferenceBasis(basis({ patient_evidence_ids: ["kw-renal-rule"], predicate_satisfactions: [{ predicate_id: "egfr_below_60", status: "satisfied", patient_evidence_ids: ["kw-renal-rule"] }] }), evidence, TEST_NOW), "knowledge_patient_evidence_not_allowlisted");
    expectRejected(validateKnowledgeInferenceBasis(basis(), [patientRef({ source_type: "unknown", source_authority: "unknown" }), knowledgeRef()], TEST_NOW), "knowledge_patient_evidence_not_allowlisted");
    expectRejected(validateKnowledgeInferenceBasis(basis(), [patientRef(), patientRef({ evidence_id: "case-creatinine", citation: "case:p/creatinine" }), knowledgeRef()], TEST_NOW), "knowledge_support_ref_unbound");
    expectRejected(validateKnowledgeInferenceBasis(basis(), [patientRef(), knowledgeRef(), knowledgeRef({ evidence_id: "kw-extra-rule", citation: "structured:renal_rules/source_renal/extra_rule" })], TEST_NOW), "knowledge_support_ref_unbound");
  });

  it("validates knowledge-supported atoms without allowing observed facts or treatment taxonomy", () => {
    expect(validateKnowledgeSupportedAtom(atom(), TEST_NOW).lock_ready).toBe(true);
    expectRejected(validateKnowledgeSupportedAtom(atom({ category: "observed_fact" }), TEST_NOW), "forbidden_knowledge_projection");
    expectRejected(validateKnowledgeSupportedAtom(atom({ source_authority: "ehr_authoritative" }), TEST_NOW), "knowledge_atom_authority_invalid");
    expectRejected(validateKnowledgeSupportedAtom(atom({ inference_basis: basis({ inference_kind: "treatment_eligibility" }) }), TEST_NOW), "forbidden_knowledge_inference_taxonomy");
  });
});
