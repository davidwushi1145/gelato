import { evidenceRefFromItem, makeAtom, sourceAuthorityFromItem, textOf } from "./atom-utils.ts";
import { createInitialPipelineContext, type PatientStatePipelineInput, type PipelineCapabilityResult } from "./pipeline-types.ts";

export function stateAtomExtract(input: PatientStatePipelineInput): PipelineCapabilityResult {
  const context = createInitialPipelineContext(input);
  let index = 0;
  for (const item of input.evidence_bundle?.items ?? []) {
    const sourceAuthority = sourceAuthorityFromItem(item, "ehr_authoritative");
    const ref = evidenceRefFromItem(item, index, sourceAuthority);
    context.evidence_refs.push(ref);
    if (ref.source_type === "knowledge_context") {
      index++;
      continue;
    }
    if (ref.source_type === "knowledge_chunk") {
      const message = `knowledge_chunk_not_allowed:${ref.evidence_id}`;
      context.warnings.push(message);
      context.review_flags.push(message);
      index++;
      continue;
    }
    if (ref.source_type === "unknown" || ref.source_authority === "unknown") {
      const message = `unknown_source_type:${ref.evidence_id}`;
      context.warnings.push(message);
      context.review_flags.push(message);
      index++;
      continue;
    }
    const assertion = textOf(item);
    if (assertion) context.atoms.push(makeAtom({ patient_id: input.patient_id, index: index++, assertion, evidenceRefs: [ref], sourceAuthority, landmark_time: input.landmark_time, createdBy: "state_atom_extract", createdAt: input.compilation_time }));
  }
  for (const feature of input.semantic_features ?? []) {
    const ref = evidenceRefFromItem({ ...feature, source_type: "semantic_feature", citation: typeof feature.citation === "string" ? feature.citation : `semantic:${index}` }, index, "semantic_safe_view");
    context.evidence_refs.push(ref);
    const assertion = textOf(feature);
    if (assertion) context.atoms.push(makeAtom({ patient_id: input.patient_id, index: index++, assertion, evidenceRefs: [ref], sourceAuthority: "semantic_safe_view", landmark_time: input.landmark_time, createdBy: "state_atom_extract", createdAt: input.compilation_time }));
  }
  for (const memory of input.derived_memory ?? []) {
    const ref = evidenceRefFromItem({ ...memory, source_type: "derived_memory", citation: typeof memory.citation === "string" ? memory.citation : `derived-memory:${index}` }, index, "derived_memory");
    context.evidence_refs.push(ref);
    const assertion = textOf(memory);
    if (assertion) context.atoms.push(makeAtom({ patient_id: input.patient_id, index: index++, assertion, evidenceRefs: [ref], sourceAuthority: "derived_memory", landmark_time: input.landmark_time, createdBy: "state_atom_extract", confidence: 0.65, createdAt: input.compilation_time }));
  }
  if (input.notes) {
    context.atoms.push(makeAtom({ patient_id: input.patient_id, index: index++, assertion: input.notes, evidenceRefs: [], sourceAuthority: "patient_reported", landmark_time: input.landmark_time, createdBy: "state_atom_extract", confidence: 0.5, createdAt: input.compilation_time }));
  }
  return { context, warnings: context.warnings, errors: [] };
}
