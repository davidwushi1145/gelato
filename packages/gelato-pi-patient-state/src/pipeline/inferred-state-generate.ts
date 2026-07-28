import { makeAtom } from "./atom-utils.ts";
import { evaluateKnowledgeRefForPatientState, isPatientEvidenceRef, validateKnowledgeInferenceBasis } from "../knowledge-admission.ts";
import type { PipelineCapabilityResult, PatientStatePipelineContext } from "./pipeline-types.ts";
import type { EvidenceRef, PatientStateInferenceBasis, PatientStateInferenceKind } from "../types.ts";

function uniqueEvidenceRefs(refs: EvidenceRef[]): EvidenceRef[] {
  const seen = new Set<string>();
  const unique: EvidenceRef[] = [];
  for (const ref of refs) {
    const key = `${ref.evidence_id}\u0000${ref.citation}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(ref);
  }
  return unique;
}

function predicateBasisFor(kind: PatientStateInferenceKind, patientRef: EvidenceRef, knowledgeRef: EvidenceRef): PatientStateInferenceBasis {
  const predicateId = kind === "rule_derived_risk_flag" ? "patient_risk_evidence_bound" : "patient_classification_evidence_bound";
  const boundPatientEvidenceIds = [patientRef.evidence_id];
  return {
    inference_kind: kind,
    patient_evidence_ids: boundPatientEvidenceIds,
    knowledge_evidence_ids: [knowledgeRef.evidence_id],
    knowledge_claim_ref: knowledgeRef.citation || knowledgeRef.evidence_id,
    required_predicates: [{ predicate_id: predicateId, description: "Patient evidence is present and bound to governed knowledge support." }],
    predicate_satisfactions: [{ predicate_id: predicateId, status: "satisfied", patient_evidence_ids: boundPatientEvidenceIds }],
  };
}

export function inferredStateGenerate(context: PatientStatePipelineContext): PipelineCapabilityResult {
  const next = { ...context, atoms: [...context.atoms] };
  const patientRefs = next.evidence_refs.filter(isPatientEvidenceRef);
  const admittedKnowledge = next.evidence_refs
    .map((ref) => ({ ref, decision: evaluateKnowledgeRefForPatientState(ref, context.compilation_time) }))
    .filter((item) => item.decision.lock_ready && item.decision.inference_kind);

  for (const { ref: knowledgeRef, decision } of admittedKnowledge.slice(0, 1)) {
    const predicatePatientRef = patientRefs[0];
    if (!predicatePatientRef) continue;
    const inferenceKind = decision.inference_kind!;
    const supportingRefs = [predicatePatientRef, knowledgeRef];
    const basis = predicateBasisFor(inferenceKind, predicatePatientRef, knowledgeRef);
    if (!validateKnowledgeInferenceBasis(basis, supportingRefs, context.compilation_time).lock_ready) continue;
    const atom = makeAtom({
      patient_id: context.patient_id,
      index: next.atoms.length,
      assertion: inferenceKind === "rule_derived_risk_flag"
        ? "Governed knowledge and patient evidence support a rule-derived risk flag for review."
        : "Governed knowledge and patient evidence support a clinical classification for review.",
      evidenceRefs: supportingRefs,
      sourceAuthority: "agent_inferred",
      category: "inferred_state",
      domain: inferenceKind === "rule_derived_risk_flag" ? "risk_red_flag" : "lab",
      landmark_time: context.landmark_time,
      confidence: 0.78,
      createdBy: "inferred_state_generate",
      createdAt: context.compilation_time,
    });
    atom.inference_basis = basis;
    atom.basis_evidence_refs = supportingRefs;
    atom.assumptions = ["Knowledge-supported inference is not an observed fact", "Downstream tools must preserve the evidence-bound inference basis"];
    next.atoms.push(atom);
  }

  const basis = uniqueEvidenceRefs(next.atoms
    .filter((atom) => atom.category !== "uncertainty" && atom.evidence_refs.length > 0)
    .slice(0, 3)
    .flatMap((atom) => atom.evidence_refs)
    .filter(isPatientEvidenceRef));
  if (basis.length > 0 && (next.review_flags.length > 0 || next.missing_information.length > 0)) {
    const atom = makeAtom({
      patient_id: context.patient_id,
      index: next.atoms.length,
      assertion: "Patient state requires review before downstream planning because uncertainty or review flags are present.",
      evidenceRefs: basis,
      sourceAuthority: "agent_inferred",
      category: "inferred_state",
      domain: "risk_red_flag",
      landmark_time: context.landmark_time,
      confidence: 0.6,
      createdBy: "inferred_state_generate",
      createdAt: context.compilation_time,
    });
    atom.assumptions = ["Inference is a review flag, not a confirmed observed fact", "Downstream tools must inspect uncertainty before planning"];
    atom.basis_evidence_refs = basis;
    next.atoms.push(atom);
  }
  return { context: next, warnings: [], errors: [] };
}
