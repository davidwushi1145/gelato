import type { EvidenceRef, PipelineTrace, StateAtom, StateAtomDraft } from "../types.ts";

export interface PatientStatePipelineInput {
  patient_id: string;
  landmark_time?: string;
  compilation_time?: string;
  evidence_bundle?: {
    items?: Array<Record<string, unknown>>;
    warnings?: string[];
  } | null;
  semantic_features?: Array<Record<string, unknown>>;
  derived_memory?: Array<Record<string, unknown>>;
  notes?: string;
}

export interface PatientStatePipelineContext {
  patient_id: string;
  landmark_time?: string;
  compilation_time?: string;
  atoms: StateAtomDraft[];
  review_flags: string[];
  missing_information: string[];
  unresolved_conflicts: string[];
  warnings: string[];
  evidence_refs: EvidenceRef[];
  pipeline_trace?: PipelineTrace;
}

export interface PipelineCapabilityResult {
  context: PatientStatePipelineContext;
  warnings: string[];
  errors: string[];
}

export function createInitialPipelineContext(input: PatientStatePipelineInput): PatientStatePipelineContext {
  return {
    patient_id: input.patient_id,
    landmark_time: input.landmark_time,
    compilation_time: input.compilation_time,
    atoms: [],
    review_flags: [],
    missing_information: [],
    unresolved_conflicts: [],
    warnings: input.evidence_bundle?.warnings?.filter((item): item is string => typeof item === "string") ?? [],
    evidence_refs: [],
  };
}
