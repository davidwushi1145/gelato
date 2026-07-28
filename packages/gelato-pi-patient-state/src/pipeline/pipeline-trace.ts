import { canonicalStringify, digestPatientState } from "../canonical-json.ts";
import { INTERNAL_PATIENT_STATE_CAPABILITIES, PATIENT_STATE_TRACE_SCHEMA_VERSION, type InternalPatientStateCapability, type PipelineTrace, type PipelineTraceStep, type PatientStateToolStatus } from "../types.ts";
import { redactForPatientStateSafety } from "../redaction.ts";

export function newTraceId(seed: string): string {
  return `trace-${digestPatientState(seed).slice("sha256:".length, "sha256:".length + 16)}`;
}

export function createPipelineTrace(seed: string): PipelineTrace {
  return {
    trace_id: newTraceId(seed),
    trace_schema_version: PATIENT_STATE_TRACE_SCHEMA_VERSION,
    steps: [],
  };
}

export function makeTraceStep(params: {
  name: InternalPatientStateCapability;
  status?: PatientStateToolStatus;
  input_count: number;
  output_count: number;
  warnings?: string[];
  errors?: string[];
  input?: unknown;
  output?: unknown;
}): PipelineTraceStep {
  const sequence = INTERNAL_PATIENT_STATE_CAPABILITIES.indexOf(params.name) + 1;
  return {
    step_id: `${String(sequence).padStart(2, "0")}-${params.name}`,
    name: params.name,
    status: params.status ?? (params.errors?.length ? "failed" : "passed"),
    input_count: params.input_count,
    output_count: params.output_count,
    warnings: params.warnings ?? [],
    errors: params.errors ?? [],
    input_hash: params.input === undefined ? undefined : digestPatientState(canonicalStringify(redactForPatientStateSafety(params.input))),
    result_hash: params.output === undefined ? undefined : digestPatientState(canonicalStringify(redactForPatientStateSafety(params.output))),
  };
}
