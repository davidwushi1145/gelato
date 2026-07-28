import type {
  AfterToolCallContext,
  AfterToolCallResult,
  AgentToolResult,
  BeforeToolCallContext,
  BeforeToolCallResult,
} from "@earendil-works/pi-agent-core";
import { Type, type TSchema } from "@earendil-works/pi-ai";
import {
  clinicalSafetyReviewAfterToolCall,
  clinicalSafetyReviewBeforeToolCall,
} from "@gelato/pi-clinical-safety-review";
import { evidenceAfterToolCall, evidenceBeforeToolCall } from "@gelato/pi-evidence";
import { finalVerifierAfterToolCall, finalVerifierBeforeToolCall } from "@gelato/pi-final-verifier";
import {
  interventionPlannerAfterToolCall,
  interventionPlannerBeforeToolCall,
} from "@gelato/pi-intervention-planner";
import {
  knowledgeWarehouseAfterToolCall,
  knowledgeWarehouseBeforeToolCall,
} from "@gelato/pi-knowledge-warehouse";
import { patientStateAfterToolCall, patientStateBeforeToolCall } from "@gelato/pi-patient-state";
import { semanticAfterToolCall, semanticBeforeToolCall } from "@gelato/pi-semantic";
import type { PlannerRunBindingV1 } from "@gelato/schemas";
import type { SnapshotOutcome } from "../../orchestrator/outcomes.js";
import type { AutonomousSafeStage } from "./autonomous-contract.js";
import {
  type AutonomousGatewayResult,
  type AutonomousExecutionEffect,
  type AutonomousLogicalToolName,
  type AutonomousSafeCode,
  type AutonomousToolDefinition,
} from "./autonomous-contract.js";
import {
  autonomousRuntimeToolParameters,
  type AutonomousPackageCatalog,
  type AutonomousPackageCatalogTool,
  type AutonomousPackageId,
} from "./autonomous-package-catalog.js";
import {
  AUTONOMOUS_PLANNER_MATCH_RUNTIME_NAME,
  classifyAutonomousPackageTool,
} from "./autonomous-package-tool-classification.js";
import type { RuntimeToolRegistry } from "../composition-root.js";
import type { AutonomousToolGatewayLike } from "./autonomous-tool-gateway.js";
import type {
  AutonomousKnowledgeWorkingMemorySnapshot,
  AutonomousPackageKnowledgeWorkingMemory,
} from "./autonomous-package-working-memory.js";

const HOST_BOUND_EMPTY_PARAMETERS = Object.freeze(Type.Object({}, { additionalProperties: false }));

type NativeBeforeToolCall = (
  context: BeforeToolCallContext,
) => Promise<BeforeToolCallResult | undefined>;

type NativeAfterToolCall = (
  context: AfterToolCallContext,
) => Promise<AfterToolCallResult | undefined>;

export interface AutonomousPackageNativeHooks {
  readonly beforeToolCall: NativeBeforeToolCall;
  readonly afterToolCall: NativeAfterToolCall;
}

function hookPair(
  beforeToolCall: NativeBeforeToolCall,
  afterToolCall: NativeAfterToolCall,
): AutonomousPackageNativeHooks {
  return Object.freeze({ beforeToolCall, afterToolCall });
}

export const AUTONOMOUS_PACKAGE_NATIVE_HOOKS = Object.freeze({
  semantic: hookPair(semanticBeforeToolCall, semanticAfterToolCall),
  evidence: hookPair(evidenceBeforeToolCall, evidenceAfterToolCall),
  knowledge: hookPair(knowledgeWarehouseBeforeToolCall, knowledgeWarehouseAfterToolCall),
  patient_state: hookPair(patientStateBeforeToolCall, patientStateAfterToolCall),
  planner: hookPair(interventionPlannerBeforeToolCall, interventionPlannerAfterToolCall),
  safety: hookPair(clinicalSafetyReviewBeforeToolCall, clinicalSafetyReviewAfterToolCall),
  final_verifier: hookPair(finalVerifierBeforeToolCall, finalVerifierAfterToolCall),
} satisfies Readonly<Record<AutonomousPackageId, AutonomousPackageNativeHooks>>);

const hookPrefixes = Object.freeze([
  ["semantic", "semantic_"],
  ["evidence", "pi_evidence."],
  ["knowledge", "pi_knowledge_warehouse."],
  ["patient_state", "pi_patient_state."],
  ["planner", "pi_intervention_planner."],
  ["safety", "pi_clinical_safety_review."],
  ["final_verifier", "pi_final_verifier."],
] as const satisfies readonly (readonly [AutonomousPackageId, string])[]);

export function autonomousPackageNativeHooksForRuntimeName(
  runtimeName: string,
): AutonomousPackageNativeHooks {
  const matches = hookPrefixes.filter(([, prefix]) => runtimeName.startsWith(prefix));
  if (matches.length !== 1) throw new Error(`autonomous_package_native_hooks_unknown:${runtimeName}`);
  return AUTONOMOUS_PACKAGE_NATIVE_HOOKS[matches[0]![0]];
}

export function autonomousStageDefinitionForRuntimeName(
  runtimeName: string,
): AutonomousToolDefinition | undefined {
  const classification = classifyAutonomousPackageTool(runtimeName);
  return classification.kind === "required_stage" ? classification.definition : undefined;
}

export function autonomousPackageToolParameters(tool: AutonomousPackageCatalogTool): TSchema {
  const stage = autonomousStageDefinitionForRuntimeName(tool.runtimeName);
  if (stage !== undefined) return stage.parameters;
  if (tool.runtimeName === AUTONOMOUS_PLANNER_MATCH_RUNTIME_NAME) return HOST_BOUND_EMPTY_PARAMETERS;
  return autonomousRuntimeToolParameters(tool.runtimeTool);
}

export type AutonomousPackageExecutionEffect =
  | AutonomousExecutionEffect
  | "package_disclosed"
  | "auxiliary_tool_call";

export type AutonomousPackageSafeCode =
  | AutonomousSafeCode
  | "MODEL_WRITE_TOOL_FORBIDDEN"
  | "NATIVE_HOOK_REJECTED"
  | "STALE_PACKAGE_TOOL";

export interface AutonomousPackageToolObservation {
  readonly runtime_tool: string;
  readonly package_id?: AutonomousPackageId;
  readonly status: "accepted" | "rejected";
  readonly code: AutonomousPackageSafeCode;
  readonly stage: AutonomousSafeStage;
  readonly retryable: boolean;
  readonly terminal: boolean;
  readonly native_status?: string;
}

export interface AutonomousPackageTraceRow extends AutonomousPackageToolObservation {
  readonly step: number;
  readonly execution_effect: AutonomousPackageExecutionEffect;
}

export interface AutonomousPackageGatewayResult {
  readonly observation: AutonomousPackageToolObservation;
  readonly execution_effect: AutonomousPackageExecutionEffect;
  readonly internal_pi_operation_calls: number;
  readonly host_operation_calls: number;
  readonly model_result: AgentToolResult<unknown>;
  readonly outcome?: SnapshotOutcome;
}

export interface AutonomousTrustedPlannerMatchContext {
  readonly binding: PlannerRunBindingV1;
  readonly planner_context_ref: string;
}

export interface AutonomousPackageToolGatewayOptions {
  readonly catalog: AutonomousPackageCatalog;
  readonly runtime: RuntimeToolRegistry;
  readonly stageGateway: AutonomousToolGatewayLike;
  readonly readTrustedPlannerMatchContext?: () =>
    | AutonomousTrustedPlannerMatchContext
    | undefined
    | Promise<AutonomousTrustedPlannerMatchContext | undefined>;
  readonly withTrustedKnowledgeBuildContext?: (
    snapshot: AutonomousKnowledgeWorkingMemorySnapshot,
    execute: () => Promise<AutonomousGatewayResult>,
  ) => Promise<AutonomousGatewayResult>;
}

export interface AutonomousPackageToolGatewayLike {
  execute(
    tool: AutonomousPackageCatalogTool,
    toolCallId: string,
    params: unknown,
    activePackage: AutonomousPackageId | undefined,
    signal?: AbortSignal,
    knowledgeWorkingMemory?: AutonomousPackageKnowledgeWorkingMemory,
  ): Promise<AutonomousPackageGatewayResult>;
}

function textResult(
  text: string,
  details: unknown = {},
  terminate = false,
): AgentToolResult<unknown> {
  return {
    content: [{ type: "text", text }],
    details,
    ...(terminate ? { terminate: true } : {}),
  };
}

function observationResult(observation: AutonomousPackageToolObservation): AgentToolResult<unknown> {
  return textResult(JSON.stringify(observation), observation, observation.terminal);
}

function rejectedObservation(
  runtimeTool: string,
  packageId: AutonomousPackageId | undefined,
  code: AutonomousPackageSafeCode,
  stage: AutonomousSafeStage = "unknown",
  terminal = false,
): AutonomousPackageToolObservation {
  return Object.freeze({
    runtime_tool: runtimeTool,
    ...(packageId === undefined ? {} : { package_id: packageId }),
    status: "rejected" as const,
    code,
    stage,
    retryable: false,
    terminal,
  });
}

export function autonomousPackageRejectedGatewayResult(
  runtimeTool: string,
  packageId: AutonomousPackageId | undefined,
  code: AutonomousPackageSafeCode,
  stage: AutonomousSafeStage = "unknown",
  terminal = false,
): AutonomousPackageGatewayResult {
  const observation = rejectedObservation(runtimeTool, packageId, code, stage, terminal);
  return Object.freeze({
    observation,
    execution_effect: "none" as const,
    internal_pi_operation_calls: 0,
    host_operation_calls: 0,
    model_result: observationResult(observation),
  });
}

function isClosedEmptyArguments(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.keys(value).length === 0;
}

function toolCallContext(
  runtimeName: string,
  toolCallId: string,
  args: unknown,
): BeforeToolCallContext {
  return {
    toolCall: { id: toolCallId, name: runtimeName, arguments: args },
    args,
  } as unknown as BeforeToolCallContext;
}

function afterToolCallContext(
  runtimeName: string,
  toolCallId: string,
  args: unknown,
  result: AgentToolResult<unknown>,
  isError: boolean,
): AfterToolCallContext {
  return {
    toolCall: { id: toolCallId, name: runtimeName, arguments: args },
    args,
    result,
    isError,
  } as unknown as AfterToolCallContext;
}

function isAgentToolResult(value: unknown): value is AgentToolResult<unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return Array.isArray((value as { content?: unknown }).content);
}

function failedRuntimeResult(): AgentToolResult<unknown> {
  return textResult("Auxiliary tool execution failed safely.", { status: "failed" });
}

function mergeAfterResult(
  result: AgentToolResult<unknown>,
  after: AfterToolCallResult,
): AgentToolResult<unknown> {
  return {
    content: after.content ?? result.content,
    details: after.details ?? result.details,
  };
}

function nativeStatus(result: AgentToolResult<unknown>): string | undefined {
  const details = result.details;
  if (details === null || typeof details !== "object" || Array.isArray(details)) return undefined;
  const record = details as Record<string, unknown>;
  const value = typeof record.status === "string" ? record.status : record.execution_status;
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value : undefined;
}

function validPlannerMatchContext(
  value: AutonomousTrustedPlannerMatchContext | undefined,
): value is AutonomousTrustedPlannerMatchContext {
  return value !== undefined
    && value.binding !== null
    && typeof value.binding === "object"
    && typeof value.planner_context_ref === "string"
    && value.planner_context_ref.length > 0;
}

export class AutonomousPackageToolGateway implements AutonomousPackageToolGatewayLike {
  private readonly catalog: AutonomousPackageCatalog;
  private readonly runtime: RuntimeToolRegistry;
  private readonly stageGateway: AutonomousToolGatewayLike;
  private readonly readTrustedPlannerMatchContext?: AutonomousPackageToolGatewayOptions["readTrustedPlannerMatchContext"];
  private readonly withTrustedKnowledgeBuildContext?: AutonomousPackageToolGatewayOptions["withTrustedKnowledgeBuildContext"];

  constructor(options: AutonomousPackageToolGatewayOptions) {
    this.catalog = options.catalog;
    this.runtime = options.runtime;
    this.stageGateway = options.stageGateway;
    this.readTrustedPlannerMatchContext = options.readTrustedPlannerMatchContext;
    this.withTrustedKnowledgeBuildContext = options.withTrustedKnowledgeBuildContext;
  }

  async execute(
    tool: AutonomousPackageCatalogTool,
    toolCallId: string,
    params: unknown,
    activePackage: AutonomousPackageId | undefined,
    signal?: AbortSignal,
    knowledgeWorkingMemory?: AutonomousPackageKnowledgeWorkingMemory,
  ): Promise<AutonomousPackageGatewayResult> {
    const canonical = this.catalog.getByRuntimeName(tool.runtimeName);
    if (canonical !== tool || activePackage !== tool.packageId) {
      return autonomousPackageRejectedGatewayResult(
        tool.runtimeName,
        tool.packageId,
        "STALE_PACKAGE_TOOL",
      );
    }

    if (classifyAutonomousPackageTool(tool.runtimeName).kind === "host_only_write") {
      return autonomousPackageRejectedGatewayResult(
        tool.runtimeName,
        tool.packageId,
        "MODEL_WRITE_TOOL_FORBIDDEN",
      );
    }

    const stage = autonomousStageDefinitionForRuntimeName(tool.runtimeName);
    if (stage !== undefined) return this.executeStage(tool, stage, params, knowledgeWorkingMemory);
    return this.executeAuxiliary(tool, toolCallId, params, signal, knowledgeWorkingMemory);
  }

  private async executeStage(
    tool: AutonomousPackageCatalogTool,
    stage: AutonomousToolDefinition,
    params: unknown,
    knowledgeWorkingMemory?: AutonomousPackageKnowledgeWorkingMemory,
  ): Promise<AutonomousPackageGatewayResult> {
    if (!isClosedEmptyArguments(params)) {
      return autonomousPackageRejectedGatewayResult(
        tool.runtimeName,
        tool.packageId,
        "INVALID_TOOL_ARGUMENTS",
        stage.stage,
      );
    }
    try {
      const execute = () => this.stageGateway.execute(stage.logicalName as AutonomousLogicalToolName);
      const trustedKnowledge = knowledgeWorkingMemory !== undefined && knowledgeWorkingMemory.size > 0
        ? knowledgeWorkingMemory.snapshot()
        : undefined;
      const result = trustedKnowledge === undefined || this.withTrustedKnowledgeBuildContext === undefined
        ? await execute()
        : await this.withTrustedKnowledgeBuildContext(trustedKnowledge, execute);
      if (result === undefined) throw new Error("trusted_knowledge_build_context_injector_required");
      const observation = Object.freeze({
        runtime_tool: tool.runtimeName,
        package_id: tool.packageId,
        status: result.observation.status,
        code: result.observation.code,
        stage: result.observation.stage,
        retryable: result.observation.retryable,
        terminal: result.observation.terminal,
      } satisfies AutonomousPackageToolObservation);
      return Object.freeze({
        observation,
        execution_effect: result.execution_effect,
        internal_pi_operation_calls: result.internal_pi_operation_calls,
        host_operation_calls: result.host_operation_calls,
        model_result: observationResult(observation),
        outcome: result.outcome,
      });
    } catch {
      return autonomousPackageRejectedGatewayResult(
        tool.runtimeName,
        tool.packageId,
        "PIPELINE_FAILURE",
        stage.stage,
        true,
      );
    }
  }

  private async executeAuxiliary(
    tool: AutonomousPackageCatalogTool,
    toolCallId: string,
    params: unknown,
    signal?: AbortSignal,
    knowledgeWorkingMemory?: AutonomousPackageKnowledgeWorkingMemory,
  ): Promise<AutonomousPackageGatewayResult> {
    let args = params;
    if (tool.runtimeName === AUTONOMOUS_PLANNER_MATCH_RUNTIME_NAME) {
      if (!isClosedEmptyArguments(params)) {
        return autonomousPackageRejectedGatewayResult(
          tool.runtimeName,
          tool.packageId,
          "INVALID_TOOL_ARGUMENTS",
          "planner_context_ready",
        );
      }
      const trusted = await this.readTrustedPlannerMatchContext?.();
      if (!validPlannerMatchContext(trusted)) {
        return autonomousPackageRejectedGatewayResult(
          tool.runtimeName,
          tool.packageId,
          "PREREQUISITE_NOT_READY",
          "planner_context_ready",
        );
      }
      args = Object.freeze({
        binding: trusted.binding,
        planner_context_ref: trusted.planner_context_ref,
      });
    }

    if (signal?.aborted) {
      return autonomousPackageRejectedGatewayResult(
        tool.runtimeName,
        tool.packageId,
        "MODEL_PROVIDER_FAILURE",
      );
    }

    const hooks = autonomousPackageNativeHooksForRuntimeName(tool.runtimeName);
    let before: BeforeToolCallResult | undefined;
    try {
      before = await hooks.beforeToolCall(toolCallContext(tool.runtimeName, toolCallId, args));
    } catch {
      before = { block: true };
    }
    if (before?.block === true) {
      return autonomousPackageRejectedGatewayResult(
        tool.runtimeName,
        tool.packageId,
        "NATIVE_HOOK_REJECTED",
      );
    }

    let rawResult: AgentToolResult<unknown>;
    let isError = false;
    try {
      const executed = await this.runtime.require(tool.runtimeName).execute(toolCallId, args, signal);
      rawResult = isAgentToolResult(executed) ? executed : failedRuntimeResult();
      isError = !isAgentToolResult(executed);
    } catch {
      rawResult = failedRuntimeResult();
      isError = true;
    }

    let safeResult: AgentToolResult<unknown>;
    try {
      const after = await hooks.afterToolCall(
        afterToolCallContext(tool.runtimeName, toolCallId, args, rawResult, isError),
      );
      safeResult = after === undefined ? failedRuntimeResult() : mergeAfterResult(rawResult, after);
    } catch {
      safeResult = failedRuntimeResult();
    }
    knowledgeWorkingMemory?.observePostHookResult(tool.runtimeName, safeResult);

    const status = nativeStatus(safeResult);
    const observation = Object.freeze({
      runtime_tool: tool.runtimeName,
      package_id: tool.packageId,
      status: "accepted" as const,
      code: "OK" as const,
      stage: "unknown" as const,
      retryable: false,
      terminal: false,
      ...(status === undefined ? {} : { native_status: status }),
    } satisfies AutonomousPackageToolObservation);
    return Object.freeze({
      observation,
      execution_effect: "auxiliary_tool_call" as const,
      internal_pi_operation_calls: 1,
      host_operation_calls: 0,
      model_result: safeResult,
    });
  }
}
