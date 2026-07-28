import { inferStatus } from "./atom-utils.ts";
import type { PipelineCapabilityResult, PatientStatePipelineContext } from "./pipeline-types.ts";

export function stateTemporalResolve(context: PatientStatePipelineContext): PipelineCapabilityResult {
  const next = { ...context, atoms: context.atoms.map((atom) => ({ ...atom, temporal: { ...atom.temporal } })) };
  for (const atom of next.atoms) {
    atom.temporal.status = inferStatus(atom.assertion);
    if (!atom.temporal.landmark_time && context.landmark_time) atom.temporal.landmark_time = context.landmark_time;
    const firstEvidenceTime = atom.evidence_refs.find((ref) => ref.observed_at)?.observed_at;
    if (firstEvidenceTime && !atom.temporal.observed_at) atom.temporal.observed_at = firstEvidenceTime;
  }
  return { context: next, warnings: [], errors: [] };
}
