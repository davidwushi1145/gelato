import { INTERNAL_PATIENT_STATE_CAPABILITIES } from "../types.ts";
import { createPipelineTrace, makeTraceStep } from "./pipeline-trace.ts";
import { stateAtomExtract } from "./state-atom-extract.ts";
import { stateAtomEvidenceBind } from "./state-atom-evidence-bind.ts";
import { stateTemporalResolve } from "./state-temporal-resolve.ts";
import { stateConflictDetect } from "./state-conflict-detect.ts";
import { uncertaintyBuild } from "./uncertainty-build.ts";
import { inferredStateGenerate } from "./inferred-state-generate.ts";
import type { PatientStatePipelineContext, PatientStatePipelineInput, PipelineCapabilityResult } from "./pipeline-types.ts";

const CAPABILITY_RUNNERS = [
  stateAtomExtract,
  stateAtomEvidenceBind,
  stateTemporalResolve,
  stateConflictDetect,
  uncertaintyBuild,
  inferredStateGenerate,
] as const;

export function runPatientStatePipeline(input: PatientStatePipelineInput): PatientStatePipelineContext {
  let context: PatientStatePipelineContext | undefined;
  const pipelineInput = { ...input, compilation_time: input.compilation_time ?? new Date().toISOString() };
  const trace = createPipelineTrace(`${pipelineInput.patient_id}:${pipelineInput.landmark_time ?? "unknown"}`);
  for (const [index, runner] of CAPABILITY_RUNNERS.entries()) {
    const name = INTERNAL_PATIENT_STATE_CAPABILITIES[index];
    const before = context ?? pipelineInput;
    const inputCount = context?.atoms.length ?? (pipelineInput.evidence_bundle?.items?.length ?? 0) + (pipelineInput.semantic_features?.length ?? 0) + (pipelineInput.derived_memory?.length ?? 0) + (pipelineInput.notes ? 1 : 0);
    let result: PipelineCapabilityResult;
    try {
      result = index === 0 ? stateAtomExtract(pipelineInput) : (runner as (ctx: PatientStatePipelineContext) => PipelineCapabilityResult)(context!);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      trace.steps.push(makeTraceStep({ name, status: "failed", input_count: inputCount, output_count: context?.atoms.length ?? 0, errors: [message], input: before, output: context }));
      throw error;
    }
    context = result.context;
    trace.steps.push(makeTraceStep({ name, input_count: inputCount, output_count: context.atoms.length, warnings: result.warnings, errors: result.errors, input: before, output: context }));
  }
  return { ...context!, pipeline_trace: trace };
}

export { stateAtomExtract } from "./state-atom-extract.ts";
export { stateAtomEvidenceBind } from "./state-atom-evidence-bind.ts";
export { stateTemporalResolve } from "./state-temporal-resolve.ts";
export { stateConflictDetect } from "./state-conflict-detect.ts";
export { uncertaintyBuild } from "./uncertainty-build.ts";
export { inferredStateGenerate } from "./inferred-state-generate.ts";
export type { PatientStatePipelineContext, PatientStatePipelineInput, PipelineCapabilityResult } from "./pipeline-types.ts";
