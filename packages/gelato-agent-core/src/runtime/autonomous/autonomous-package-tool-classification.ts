import type { SnapshotStage } from "../../orchestrator/stage-machine.js";
import {
  AUTONOMOUS_TOOL_REGISTRY,
  type AutonomousToolDefinition,
} from "./autonomous-contract.js";

export const AUTONOMOUS_PLANNER_MATCH_RUNTIME_NAME = "pi_intervention_planner.match_governed_claims" as const;

const READ_ONLY_RETRIEVAL_RUNTIME_NAMES = new Set([
  "pi_knowledge_warehouse.search_document_rag",
  "pi_knowledge_warehouse.web_context_search",
  "pi_knowledge_warehouse.literature_search",
  "pi_knowledge_warehouse.query_structured_rule",
  "pi_knowledge_warehouse.get_guideline_claims",
  "pi_knowledge_warehouse.get_drug_label",
  "pi_knowledge_warehouse.get_regulatory_gate",
  "pi_knowledge_warehouse.retraction_check",
]);

const HOST_ONLY_WRITE_RUNTIME_NAMES = new Set([
  "pi_knowledge_warehouse.register_source",
  "pi_knowledge_warehouse.ingest_document",
]);

const requiredStageByRuntimeName = new Map<string, AutonomousToolDefinition>(
  AUTONOMOUS_TOOL_REGISTRY.map((definition) => [definition.operation, definition]),
);

type AutonomousPackageToolArguments = "{}" | "native_schema_authoritative";
type AutonomousPackageToolPrerequisite = SnapshotStage | "none" | "native_tool_contract";

interface AutonomousPackageToolClassificationBase {
  readonly prerequisiteStage: AutonomousPackageToolPrerequisite;
  readonly arguments: AutonomousPackageToolArguments;
  readonly advancesFsm: boolean;
  readonly retrieval: boolean;
  readonly retrievalCredit: boolean;
}

export interface AutonomousRequiredStageToolClassification extends AutonomousPackageToolClassificationBase {
  readonly kind: "required_stage";
  readonly prerequisiteStage: SnapshotStage;
  readonly arguments: "{}";
  readonly advancesFsm: true;
  readonly retrieval: false;
  readonly retrievalCredit: false;
  readonly definition: AutonomousToolDefinition;
}

export interface AutonomousReadOnlyRetrievalToolClassification extends AutonomousPackageToolClassificationBase {
  readonly kind: "read_only_retrieval";
  readonly prerequisiteStage: "none";
  readonly arguments: "native_schema_authoritative";
  readonly advancesFsm: false;
  readonly retrieval: true;
  readonly retrievalCredit: true;
}

export interface AutonomousHostOnlyWriteToolClassification extends AutonomousPackageToolClassificationBase {
  readonly kind: "host_only_write";
  readonly prerequisiteStage: "none";
  readonly arguments: "native_schema_authoritative";
  readonly advancesFsm: false;
  readonly retrieval: false;
  readonly retrievalCredit: false;
  readonly rejectionCode: "MODEL_WRITE_TOOL_FORBIDDEN";
}

export interface AutonomousOptionalAuxiliaryToolClassification extends AutonomousPackageToolClassificationBase {
  readonly kind: "optional_auxiliary";
  readonly advancesFsm: false;
  readonly retrieval: false;
  readonly retrievalCredit: false;
}

export type AutonomousPackageToolClassification =
  | AutonomousRequiredStageToolClassification
  | AutonomousReadOnlyRetrievalToolClassification
  | AutonomousHostOnlyWriteToolClassification
  | AutonomousOptionalAuxiliaryToolClassification;

const READ_ONLY_RETRIEVAL_CLASSIFICATION = Object.freeze({
  kind: "read_only_retrieval" as const,
  prerequisiteStage: "none" as const,
  arguments: "native_schema_authoritative" as const,
  advancesFsm: false as const,
  retrieval: true as const,
  retrievalCredit: true as const,
});

const HOST_ONLY_WRITE_CLASSIFICATION = Object.freeze({
  kind: "host_only_write" as const,
  prerequisiteStage: "none" as const,
  arguments: "native_schema_authoritative" as const,
  advancesFsm: false as const,
  retrieval: false as const,
  retrievalCredit: false as const,
  rejectionCode: "MODEL_WRITE_TOOL_FORBIDDEN" as const,
});

const OPTIONAL_AUXILIARY_CLASSIFICATION = Object.freeze({
  kind: "optional_auxiliary" as const,
  prerequisiteStage: "native_tool_contract" as const,
  arguments: "native_schema_authoritative" as const,
  advancesFsm: false as const,
  retrieval: false as const,
  retrievalCredit: false as const,
});

const PLANNER_MATCH_CLASSIFICATION = Object.freeze({
  kind: "optional_auxiliary" as const,
  prerequisiteStage: "planner_context_ready" as const,
  arguments: "{}" as const,
  advancesFsm: false as const,
  retrieval: false as const,
  retrievalCredit: false as const,
});

export function classifyAutonomousPackageTool(
  runtimeName: string,
): AutonomousPackageToolClassification {
  const definition = requiredStageByRuntimeName.get(runtimeName);
  if (definition !== undefined) {
    return Object.freeze({
      kind: "required_stage" as const,
      prerequisiteStage: definition.stage,
      arguments: "{}" as const,
      advancesFsm: true as const,
      retrieval: false as const,
      retrievalCredit: false as const,
      definition,
    });
  }
  if (READ_ONLY_RETRIEVAL_RUNTIME_NAMES.has(runtimeName)) return READ_ONLY_RETRIEVAL_CLASSIFICATION;
  if (HOST_ONLY_WRITE_RUNTIME_NAMES.has(runtimeName)) return HOST_ONLY_WRITE_CLASSIFICATION;
  if (runtimeName === AUTONOMOUS_PLANNER_MATCH_RUNTIME_NAME) return PLANNER_MATCH_CLASSIFICATION;
  return OPTIONAL_AUXILIARY_CLASSIFICATION;
}

export function composeAutonomousPackageToolDescription(
  runtimeName: string,
  nativeDescription: string,
): string {
  const classification = classifyAutonomousPackageTool(runtimeName);
  const facts = [
    `kind=${classification.kind}`,
    `prerequisite_stage=${classification.prerequisiteStage}`,
    `arguments=${classification.arguments}`,
    `advances_fsm=${String(classification.advancesFsm)}`,
    `retrieval=${String(classification.retrieval)}`,
    `retrieval_credit=${classification.retrievalCredit ? "native_status=passed" : "false"}`,
  ];
  if (classification.kind === "host_only_write") {
    facts.push(`model_call=${classification.rejectionCode}`);
  } else if (classification.kind === "optional_auxiliary") {
    facts.push("role=diagnostic_or_optional");
  }
  return `${nativeDescription}\nA2 local facts: ${facts.join("; ")}.`;
}
