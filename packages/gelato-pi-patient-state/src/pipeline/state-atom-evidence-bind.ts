import type { PipelineCapabilityResult, PatientStatePipelineContext } from "./pipeline-types.ts";

export function stateAtomEvidenceBind(context: PatientStatePipelineContext): PipelineCapabilityResult {
  const warnings: string[] = [];
  const next = { ...context, atoms: context.atoms.map((atom) => ({ ...atom })) };
  for (const atom of next.atoms) {
    if (atom.category === "observed_fact" && atom.evidence_refs.length === 0) {
      warnings.push(`Observed atom ${atom.atom_id} has no evidence_refs`);
      next.review_flags.push(`unbound_observed_fact:${atom.atom_id}`);
    }
    if (atom.source_authority === "cohort_memory") {
      next.review_flags.push(`forbidden_cohort_memory:${atom.atom_id}`);
    }
  }
  return { context: next, warnings, errors: [] };
}
