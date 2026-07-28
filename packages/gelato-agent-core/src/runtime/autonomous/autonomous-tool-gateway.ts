import { SNAPSHOT_STAGE_CATALOG } from "../../orchestrator/stage-catalog.js";
import { isSnapshotStage } from "../../orchestrator/stage-machine.js";
import { deriveRunId } from "../canonical-identity.js";
import {
  assertRequestedSnapshotStageUnderLock,
  executeOneSnapshotStage,
  finalizeCurrentSnapshotStageFailureUnderLock,
  initializeSnapshotStepStateUnderLock,
  SnapshotStagePrerequisiteError,
  type SnapshotStepState,
  type SnapshotStageStepResult,
} from "../../orchestrator/snapshot-stepper.js";
import type {
  RunSnapshotOptions,
  SnapshotRunSpec,
} from "../../orchestrator/snapshot-orchestrator.js";
import {
  autonomousToolDefinition,
  type AutonomousGatewayResult,
  type AutonomousLogicalToolName,
  type AutonomousToolObservation,
} from "./autonomous-contract.js";

export interface AutonomousToolGatewayLike {
  execute(logicalName: AutonomousLogicalToolName): Promise<AutonomousGatewayResult>;
}

export type AutonomousStageExecutor = (
  spec: SnapshotRunSpec,
  requestedStage: ReturnType<typeof autonomousToolDefinition>["stage"],
  options: RunSnapshotOptions,
  executionOptions: { readonly drainHostPersistence: true; readonly stageMaxAttempts: 1 },
) => Promise<SnapshotStageStepResult>;

export type AutonomousOperationCountsReader = () => Readonly<{ pi: number; host: number }>;

export interface AutonomousPlannerRecoveryProfile {
  readonly unavailableAttempts: 1 | 2 | 3;
  readonly probe: (
    state: SnapshotStepState,
    attempt: number,
  ) => Promise<Readonly<{ reasonCode: "trusted_resolver_unavailable" }>>;
}

function operationCounts(executedStages: readonly string[]): { pi: number; host: number } {
  let pi = 0;
  let host = 0;
  for (const stage of executedStages) {
    const definition = SNAPSHOT_STAGE_CATALOG.find((candidate) => candidate.stage === stage);
    if (definition === undefined) continue;
    for (const operation of definition.operations) {
      if (operation.startsWith("host.")) host += 1;
      else pi += 1;
    }
  }
  return { pi, host };
}

export class AutonomousToolGateway implements AutonomousToolGatewayLike {
  private readonly spec: SnapshotRunSpec;
  private readonly options: RunSnapshotOptions;
  private readonly executeStage: AutonomousStageExecutor;
  private readonly readOperationCounts?: AutonomousOperationCountsReader;
  private readonly plannerRecovery?: AutonomousPlannerRecoveryProfile;
  private plannerUnavailableAttempts = 0;

  constructor(
    spec: SnapshotRunSpec,
    options: RunSnapshotOptions,
    executeStage: AutonomousStageExecutor = executeOneSnapshotStage,
    readOperationCounts?: AutonomousOperationCountsReader,
    plannerRecovery?: AutonomousPlannerRecoveryProfile,
  ) {
    this.spec = spec;
    this.options = options;
    this.executeStage = executeStage;
    this.readOperationCounts = readOperationCounts;
    this.plannerRecovery = plannerRecovery;
  }

  async execute(logicalName: AutonomousLogicalToolName): Promise<AutonomousGatewayResult> {
    const definition = autonomousToolDefinition(logicalName);
    if (logicalName === "planner.build_context" && this.plannerRecovery !== undefined
      && this.plannerUnavailableAttempts < this.plannerRecovery.unavailableAttempts) {
      return this.executePlannerRecovery(logicalName);
    }
    try {
      const before = this.readOperationCounts?.();
      const result = await this.executeStage(this.spec, definition.stage, this.options, {
        drainHostPersistence: true,
        stageMaxAttempts: 1,
      });
      const after = this.readOperationCounts?.();
      const counts = before === undefined || after === undefined
        ? operationCounts(result.executedStages)
        : { pi: after.pi - before.pi, host: after.host - before.host };
      const terminal = result.outcome !== undefined;
      const failed = result.outcome?.kind === "PipelineFailure";
      const safeStage = result.run.currentStage === "terminated"
        ? "terminated"
        : isSnapshotStage(result.run.currentStage) ? result.run.currentStage : "unknown";
      const observation: AutonomousToolObservation = Object.freeze({
        logical_tool: logicalName,
        status: "accepted",
        code: failed ? "PIPELINE_FAILURE" : "OK",
        stage: safeStage,
        retryable: result.outcome?.kind === "PipelineFailure" && result.outcome.retryable,
        terminal,
      });
      return Object.freeze({
        observation,
        execution_effect: failed ? "none" : terminal ? "terminal_published" : "stage_advanced",
        internal_pi_operation_calls: counts.pi,
        host_operation_calls: counts.host,
        outcome: result.outcome,
      });
    } catch (error) {
      if (!(error instanceof SnapshotStagePrerequisiteError)) throw error;
      const terminal = error.requiredStage === "terminated";
      return Object.freeze({
        observation: Object.freeze({
          logical_tool: logicalName,
          status: "rejected",
          code: terminal ? "TERMINAL_STATE_ALREADY_REACHED" : "PREREQUISITE_NOT_READY",
          stage: error.requiredStage,
          retryable: false,
          terminal,
        }),
        execution_effect: "none",
        internal_pi_operation_calls: 0,
        host_operation_calls: 0,
      });
    }
  }

  private async executePlannerRecovery(
    logicalName: "planner.build_context",
  ): Promise<AutonomousGatewayResult> {
    const definition = autonomousToolDefinition(logicalName);
    const runId = deriveRunId(this.spec);
    try {
      return await this.options.lock.withRunLock(runId, async (guard) => {
        const assertRunOwnership = guard === undefined ? undefined : () => guard.assertAlive();
        await assertRequestedSnapshotStageUnderLock(this.spec, definition.stage, this.options, assertRunOwnership);
        const state = await initializeSnapshotStepStateUnderLock(this.spec, this.options, assertRunOwnership);
        const attempt = this.plannerUnavailableAttempts + 1;
        const before = this.readOperationCounts?.();
        await this.plannerRecovery!.probe(state, attempt);
        const after = this.readOperationCounts?.();
        this.plannerUnavailableAttempts = attempt;
        const counts = before === undefined || after === undefined
          ? { pi: 1, host: 0 }
          : { pi: after.pi - before.pi, host: after.host - before.host };
        if (counts.pi !== 1 || counts.host !== 0) throw new Error("planner_recovery_operation_count_invalid");
        if (attempt === 3) {
          const finalized = await finalizeCurrentSnapshotStageFailureUnderLock(state, {
            status: "unavailable",
            code: "PLANNER_RETRY_EXHAUSTED",
            retryable: false,
            retryCount: 2,
          });
          return Object.freeze({
            observation: Object.freeze({
              logical_tool: logicalName,
              status: "accepted",
              code: "PIPELINE_FAILURE",
              stage: "terminated",
              retryable: false,
              terminal: true,
            }),
            execution_effect: "pi_attempt_only",
            internal_pi_operation_calls: 1,
            host_operation_calls: 0,
            outcome: finalized.outcome,
          });
        }
        return Object.freeze({
          observation: Object.freeze({
            logical_tool: logicalName,
            status: "accepted",
            code: "RETRYABLE_UPSTREAM_UNAVAILABLE",
            stage: "planner_context_ready",
            retryable: true,
            terminal: false,
          }),
          execution_effect: "pi_attempt_only",
          internal_pi_operation_calls: 1,
          host_operation_calls: 0,
        });
      });
    } catch (error) {
      if (!(error instanceof SnapshotStagePrerequisiteError)) throw error;
      const terminal = error.requiredStage === "terminated";
      return Object.freeze({
        observation: Object.freeze({
          logical_tool: logicalName,
          status: "rejected",
          code: terminal ? "TERMINAL_STATE_ALREADY_REACHED" : "PREREQUISITE_NOT_READY",
          stage: error.requiredStage,
          retryable: false,
          terminal,
        }),
        execution_effect: "none",
        internal_pi_operation_calls: 0,
        host_operation_calls: 0,
      });
    }
  }
}
