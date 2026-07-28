import { conceptKeyForAtom } from "./atom-utils.ts";
import type { PipelineCapabilityResult, PatientStatePipelineContext } from "./pipeline-types.ts";

export function stateConflictDetect(context: PatientStatePipelineContext): PipelineCapabilityResult {
  const next = { ...context, atoms: context.atoms.map((atom) => ({ ...atom, temporal: { ...atom.temporal } })), unresolved_conflicts: [...context.unresolved_conflicts], review_flags: [...context.review_flags] };
  const byConcept = new Map<string, typeof next.atoms>();
  for (const atom of next.atoms) {
    const key = `${atom.patient_id}:${conceptKeyForAtom(atom)}`;
    byConcept.set(key, [...(byConcept.get(key) ?? []), atom]);
  }
  let group = 1;
  for (const [key, atoms] of byConcept) {
    const hasEhr = atoms.some((atom) => atom.source_authority === "ehr_authoritative");
    const hasDerived = atoms.some((atom) => atom.source_authority === "derived_memory");
    const hasConflictText = atoms.some((atom) => /conflict|contradict|inconsistent/i.test(atom.assertion));
    if ((hasEhr && hasDerived && atoms.length > 1) || hasConflictText) {
      const groupId = `conflict-${group++}`;
      for (const atom of atoms) {
        if (atom.source_authority === "derived_memory" || hasConflictText) {
          atom.conflict_group_id = groupId;
          atom.temporal.status = "contradicted";
        }
      }
      next.unresolved_conflicts.push(`${groupId}:${key}`);
      next.review_flags.push(`unresolved_conflict:${groupId}:${key}`);
    }
  }
  return { context: next, warnings: next.unresolved_conflicts, errors: [] };
}
