import { Type, type TSchema } from "@earendil-works/pi-ai";
import type { SnapshotOutcome } from "../../orchestrator/outcomes.js";
import type { SnapshotStage } from "../../orchestrator/stage-machine.js";

const definitions = [
  ["semantic.validate_release", "preflight_validated", "semantic_validate_release", "semantic_validate_release", "validate the semantic release"],
  ["evidence.load_case", "case_loaded", "pi_evidence.load_case", "evidence_load_case", "load the governed case"],
  ["evidence.get_case_timeline", "case_timeline_loaded", "pi_evidence.get_case_timeline", "evidence_get_case_timeline", "load the case timeline"],
  ["evidence.get_semantic_features", "semantic_features_loaded", "pi_evidence.get_semantic_features", "evidence_get_semantic_features", "load semantic features"],
  ["knowledge.build_context", "knowledge_context_issued", "pi_knowledge_warehouse.build_context", "knowledge_build_context", "build the governed knowledge context"],
  ["evidence.build_bundle", "evidence_bundle_ready", "pi_evidence.build_evidence_bundle", "evidence_build_bundle", "build the evidence bundle"],
  ["patient_state.build", "patient_state_draft_ready", "pi_patient_state.build_snapshot", "patient_state_build", "build the patient-state draft"],
  ["patient_state.validate", "patient_state_validated", "pi_patient_state.validate_snapshot", "patient_state_validate", "validate the patient-state draft"],
  ["patient_state.lock", "patient_state_locked", "pi_patient_state.lock_snapshot", "patient_state_lock", "lock the validated patient state"],
  ["planner.build_context", "planner_context_ready", "pi_intervention_planner.build_context", "planner_build_context", "build the planner context"],
  ["planner.generate_candidates", "candidate_package_ready", "pi_intervention_planner.generate_candidates", "planner_generate_candidates", "generate intervention candidates"],
  ["planner.rank_candidates", "candidate_ranked", "pi_intervention_planner.rank_candidates", "planner_rank_candidates", "rank the candidate package"],
  ["safety.site_check", "safety_reviewed", "pi_clinical_safety_review.site_check", "safety_site_check", "run the clinical safety site check"],
  ["planner.revise_from_safety", "candidate_revised", "pi_intervention_planner.revise_from_safety", "planner_revise_from_safety", "revise candidates from safety feedback"],
  ["final_verifier.verify", "final_verified", "pi_final_verifier.verify", "final_verifier_verify", "verify the final candidate and lineage"],
  ["final_verifier.build_package", "terminal_package_built", "pi_final_verifier.build_package", "final_verifier_build_package", "build the terminal package"],
] as const satisfies readonly (readonly [string, SnapshotStage, string, string, string])[];

export type AutonomousLogicalToolName = typeof definitions[number][0];
export type AutonomousModelToolName = typeof definitions[number][3];
export type AutonomousSafeToolName = AutonomousLogicalToolName | "unknown";
export type AutonomousSafeStage = SnapshotStage | "terminated" | "unknown";
export type AutonomousTraceStatus = "accepted" | "rejected";
export type AutonomousExecutionEffect = "none" | "pi_attempt_only" | "stage_advanced" | "terminal_published";
export type AutonomousSafeCode =
  | "OK"
  | "TOOL_NOT_REGISTERED"
  | "INVALID_TOOL_ARGUMENTS"
  | "MULTIPLE_TOOL_CALLS"
  | "MIXED_TEXT_TOOL_RESPONSE"
  | "MAX_TOOL_STEPS_EXCEEDED"
  | "MODEL_PROTOCOL_NO_TOOL_CALL"
  | "MODEL_PROVIDER_FAILURE"
  | "PREREQUISITE_NOT_READY"
  | "TERMINAL_STATE_ALREADY_REACHED"
  | "RETRYABLE_UPSTREAM_UNAVAILABLE"
  | "PIPELINE_FAILURE"
  | "PROVIDER_UNAVAILABLE";

export function normalizeAutonomousTransportArguments(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 1 || !("input" in record)) return value;
  const inner = record.input;
  return typeof inner === "object" && inner !== null && !Array.isArray(inner) ? inner : value;
}

export interface AutonomousToolDefinition {
  readonly logicalName: AutonomousLogicalToolName;
  readonly modelName: AutonomousModelToolName;
  readonly stage: SnapshotStage;
  readonly operation: string;
  readonly description: string;
  readonly parameters: TSchema;
}

export const AUTONOMOUS_TOOL_REGISTRY: readonly AutonomousToolDefinition[] = Object.freeze(
  definitions.map(([logicalName, stage, operation, modelName, purpose]) => Object.freeze({
    logicalName,
    modelName,
    stage,
    operation,
    description: `Dotted logical identity: ${logicalName}. Purpose: ${purpose}. Single current-stage prerequisite: ${stage}.`,
    parameters: Object.freeze(Type.Object({}, { additionalProperties: false })),
  })),
);

const definitionByName = new Map(AUTONOMOUS_TOOL_REGISTRY.map((definition) => [definition.logicalName, definition]));
const definitionByModelName = new Map(AUTONOMOUS_TOOL_REGISTRY.map((definition) => [definition.modelName, definition]));

export function isAutonomousLogicalToolName(value: string): value is AutonomousLogicalToolName {
  return definitionByName.has(value as AutonomousLogicalToolName);
}

export function autonomousToolDefinition(name: AutonomousLogicalToolName): AutonomousToolDefinition {
  const definition = definitionByName.get(name);
  if (definition === undefined) throw new Error("autonomous_tool_registry_missing");
  return definition;
}

export function autonomousLogicalToolNameFromModelName(value: string): AutonomousLogicalToolName | undefined {
  return definitionByModelName.get(value as AutonomousModelToolName)?.logicalName;
}

export interface AutonomousToolObservation {
  readonly logical_tool: AutonomousSafeToolName;
  readonly status: AutonomousTraceStatus;
  readonly code: AutonomousSafeCode;
  readonly stage: AutonomousSafeStage;
  readonly retryable: boolean;
  readonly terminal: boolean;
}

export interface AutonomousTraceRow extends AutonomousToolObservation {
  readonly step: number;
  readonly execution_effect: AutonomousExecutionEffect;
}

export interface AutonomousCounters {
  readonly model_proposed_tool_calls: number;
  readonly gateway_accepted_tool_calls: number;
  readonly gateway_rejected_tool_calls: number;
  readonly internal_pi_operation_calls: number;
  readonly host_operation_calls: number;
  readonly model_api_responses: number;
}

export interface AutonomousGatewayResult {
  readonly observation: AutonomousToolObservation;
  readonly execution_effect: AutonomousExecutionEffect;
  readonly internal_pi_operation_calls: number;
  readonly host_operation_calls: number;
  readonly outcome?: SnapshotOutcome;
}

export interface AutonomousAgentReport {
  readonly ok: boolean;
  readonly model: string;
  readonly category: "completed" | "technical_failure" | "provider_unavailable";
  readonly error_code?: AutonomousSafeCode;
  readonly outcome?: Readonly<{
    readonly kind: "ClinicalTerminal" | "PipelineFailure";
    readonly packageKind?: string;
  }>;
  readonly counters: AutonomousCounters;
  readonly proposal_trace: readonly AutonomousTraceRow[];
  readonly execution_trace: readonly AutonomousTraceRow[];
}

export const AUTONOMOUS_MAX_TOOL_STEPS = 24;
