import {
  PACKAGE_NATIVE_STATUS_ADAPTERS,
  type StageResultAdapter,
} from "../adapters/tool-result-adapters.js";
import type { SnapshotStage } from "./stage-machine.js";

export interface SnapshotStageDefinition {
  readonly stage: SnapshotStage;
  readonly operationRole: string;
  readonly operations: readonly string[];
  readonly requiredInputRoles: readonly string[];
  readonly statusAdapter: StageResultAdapter;
  readonly retryableUnavailableCodes: readonly string[];
  readonly retryableUnavailableReasonCodes: readonly string[];
}

const native = PACKAGE_NATIVE_STATUS_ADAPTERS;

function freezeDefinition(definition: SnapshotStageDefinition): SnapshotStageDefinition {
  return Object.freeze({
    ...definition,
    operations: Object.freeze([...definition.operations]),
    requiredInputRoles: Object.freeze([...definition.requiredInputRoles]),
    retryableUnavailableCodes: Object.freeze([...definition.retryableUnavailableCodes]),
    retryableUnavailableReasonCodes: Object.freeze([...definition.retryableUnavailableReasonCodes]),
  });
}

export const SNAPSHOT_STAGE_CATALOG: readonly SnapshotStageDefinition[] = Object.freeze(([
  { stage: "preflight_validated", operationRole: "semantic_preflight", operations: ["semantic_validate_release"], requiredInputRoles: ["semantic_release"], statusAdapter: native.semantic, retryableUnavailableCodes: [], retryableUnavailableReasonCodes: [] },
  { stage: "case_loaded", operationRole: "case_load", operations: ["pi_evidence.load_case"], requiredInputRoles: ["preflight", "case_release"], statusAdapter: native.evidence, retryableUnavailableCodes: [], retryableUnavailableReasonCodes: [] },
  { stage: "case_timeline_loaded", operationRole: "case_timeline", operations: ["pi_evidence.get_case_timeline"], requiredInputRoles: ["case"], statusAdapter: native.evidence, retryableUnavailableCodes: [], retryableUnavailableReasonCodes: [] },
  { stage: "semantic_features_loaded", operationRole: "semantic_features", operations: ["pi_evidence.get_semantic_features"], requiredInputRoles: ["case", "timeline"], statusAdapter: native.evidence, retryableUnavailableCodes: [], retryableUnavailableReasonCodes: [] },
  { stage: "knowledge_context_issued", operationRole: "governed_knowledge", operations: ["pi_knowledge_warehouse.build_context", "host.prepare_knowledge_context"], requiredInputRoles: ["objective", "knowledge_registry"], statusAdapter: native.knowledge, retryableUnavailableCodes: [], retryableUnavailableReasonCodes: [] },
  { stage: "evidence_bundle_ready", operationRole: "evidence_bundle", operations: ["pi_evidence.build_evidence_bundle"], requiredInputRoles: ["case", "timeline", "semantic_features", "governed_knowledge"], statusAdapter: native.evidence, retryableUnavailableCodes: ["KNOWLEDGE_CONTEXT_UNAVAILABLE", "EVIDENCE_BUNDLE_STORE_WRITE_FAILED", "EVIDENCE_BUNDLE_STORE_READ_FAILED", "EVIDENCE_BUNDLE_STORE_READBACK_MISSING"], retryableUnavailableReasonCodes: [] },
  { stage: "patient_state_draft_ready", operationRole: "patient_state_draft", operations: ["pi_patient_state.build_snapshot"], requiredInputRoles: ["evidence_bundle", "semantic_features"], statusAdapter: native.patientState, retryableUnavailableCodes: [], retryableUnavailableReasonCodes: [] },
  { stage: "patient_state_validated", operationRole: "patient_state_validation", operations: ["pi_patient_state.validate_snapshot"], requiredInputRoles: ["patient_state_draft"], statusAdapter: native.patientState, retryableUnavailableCodes: [], retryableUnavailableReasonCodes: [] },
  { stage: "patient_state_locked", operationRole: "patient_state_lock", operations: ["pi_patient_state.lock_snapshot"], requiredInputRoles: ["patient_state_draft", "patient_state_validation"], statusAdapter: native.patientState, retryableUnavailableCodes: [], retryableUnavailableReasonCodes: [] },
  { stage: "planner_context_ready", operationRole: "planner_context", operations: ["pi_intervention_planner.build_context"], requiredInputRoles: ["locked_snapshot", "evidence_bundle", "objective"], statusAdapter: native.planner, retryableUnavailableCodes: [], retryableUnavailableReasonCodes: [] },
  { stage: "candidate_package_ready", operationRole: "candidate_generation", operations: ["pi_intervention_planner.generate_candidates"], requiredInputRoles: ["planner_context"], statusAdapter: native.planner, retryableUnavailableCodes: [], retryableUnavailableReasonCodes: [] },
  { stage: "candidate_ranked", operationRole: "candidate_ranking", operations: ["pi_intervention_planner.rank_candidates"], requiredInputRoles: ["source_candidate"], statusAdapter: native.planner, retryableUnavailableCodes: [], retryableUnavailableReasonCodes: [] },
  { stage: "safety_reviewed", operationRole: "clinical_safety_review", operations: ["pi_clinical_safety_review.site_check"], requiredInputRoles: ["source_candidate", "locked_snapshot", "evidence_bundle"], statusAdapter: native.safety, retryableUnavailableCodes: ["CLINICAL_SAFETY_REVIEW_PERSISTENCE_UNAVAILABLE"], retryableUnavailableReasonCodes: [] },
  { stage: "candidate_revised", operationRole: "safety_revision", operations: ["pi_intervention_planner.revise_from_safety"], requiredInputRoles: ["source_candidate", "safety_feedback"], statusAdapter: native.planner, retryableUnavailableCodes: [], retryableUnavailableReasonCodes: [] },
  { stage: "final_verified", operationRole: "final_verification", operations: ["pi_final_verifier.verify"], requiredInputRoles: ["current_candidate", "locked_snapshot", "evidence_bundle", "safety_feedback", "safety_review"], statusAdapter: native.finalVerifier, retryableUnavailableCodes: [], retryableUnavailableReasonCodes: ["final_verifier_lineage_resolver_error", "locked_snapshot_resolver_error", "evidence_bundle_resolver_error", "safety_feedback_resolver_error", "final_verification_store_read_error", "final_verification_store_write_error"] },
  { stage: "terminal_package_built", operationRole: "terminal_package", operations: ["pi_final_verifier.build_package"], requiredInputRoles: ["final_verification"], statusAdapter: native.finalVerifier, retryableUnavailableCodes: [], retryableUnavailableReasonCodes: ["final_verification_store_read_error", "final_verifier_lineage_resolver_error", "final_verifier_package_store_read_error", "final_verifier_package_store_write_error"] },
  { stage: "persisted", operationRole: "persist_and_evaluate", operations: ["host.persist_and_evaluate"], requiredInputRoles: ["terminal_package", "final_verification", "current_candidate", "safety_review"], statusAdapter: native.evidence, retryableUnavailableCodes: ["DATABASE_UNAVAILABLE"], retryableUnavailableReasonCodes: [] },
] satisfies SnapshotStageDefinition[]).map(freezeDefinition));

const byStage = new Map(SNAPSHOT_STAGE_CATALOG.map((definition) => [definition.stage, definition]));

export function snapshotStageDefinition(stage: SnapshotStage): SnapshotStageDefinition {
  const definition = byStage.get(stage);
  if (definition === undefined) throw new Error(`snapshot_stage_catalog_missing:${stage}`);
  return definition;
}

export const SNAPSHOT_SUCCESSFUL_OPERATION_ORDER = Object.freeze(SNAPSHOT_STAGE_CATALOG.flatMap((entry) => entry.operations));

function equalStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function assertSnapshotStageDefinition(definition: SnapshotStageDefinition): void {
  const approved = snapshotStageDefinition(definition.stage);
  if (definition.operationRole !== approved.operationRole
    || definition.statusAdapter !== approved.statusAdapter
    || !equalStrings(definition.operations, approved.operations)
    || !equalStrings(definition.requiredInputRoles, approved.requiredInputRoles)
    || !equalStrings(definition.retryableUnavailableCodes, approved.retryableUnavailableCodes)
    || !equalStrings(definition.retryableUnavailableReasonCodes, approved.retryableUnavailableReasonCodes)) {
    throw new Error(`snapshot_stage_catalog_definition_invalid:${definition.stage}`);
  }
}
