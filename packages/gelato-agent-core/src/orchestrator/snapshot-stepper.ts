import type { ImmutableArtifact } from "../runtime/artifact-store.js";
import {
  digestCanonical,
  deriveRunId,
  type JsonValue,
  type SemanticRunIdentity,
} from "../runtime/canonical-identity.js";
import { PersistenceError } from "../runtime/errors.js";
import type { RunRecord } from "../runtime/run-ledger.js";
import { snapshotStageDefinition } from "./stage-catalog.js";
import {
  executeSnapshotStage,
  finalizePreparedSnapshotStageFailure,
  prepareSnapshotStageExecution,
  type SnapshotCheckpoint,
  type SnapshotStageExecutionOptions,
  type SnapshotTechnicalFailure,
} from "./stage-executor.js";
import {
  isClinicalTerminalKind,
  type PipelineFailureOutcome,
  type SnapshotOutcome,
} from "./outcomes.js";
import {
  isSnapshotStage,
  SNAPSHOT_STAGES,
  type SnapshotStage,
} from "./stage-machine.js";
import type {
  RunSnapshotOptions,
  SnapshotRunSpec,
} from "./snapshot-orchestrator.js";

type SnapshotStepOptions = Omit<RunSnapshotOptions, "lock">;

export interface SnapshotStepState {
  readonly runId: string;
  readonly spec: SnapshotRunSpec;
  readonly inputFingerprint: string;
  readonly options: SnapshotStepOptions;
  readonly checkpoints: Map<SnapshotStage, SnapshotCheckpoint>;
  readonly assertRunOwnership?: () => Promise<void>;
  run: RunRecord;
  outcome?: SnapshotOutcome;
}

export interface SnapshotStageStepResult {
  readonly requestedStage: SnapshotStage;
  readonly executedStages: readonly SnapshotStage[];
  readonly run: RunRecord;
  readonly checkpoint?: SnapshotCheckpoint;
  readonly outcome?: SnapshotOutcome;
}

export interface ExecuteOneSnapshotStageOptions {
  readonly drainHostPersistence?: boolean;
  readonly stageMaxAttempts?: 1 | 2;
}

export class SnapshotStagePrerequisiteError extends Error {
  readonly code = "PREREQUISITE_NOT_READY";
  readonly requestedStage: SnapshotStage;
  readonly requiredStage: SnapshotStage | "terminated";

  constructor(requestedStage: SnapshotStage, requiredStage: SnapshotStage | "terminated") {
    super(`snapshot_stage_prerequisite_not_ready:${requestedStage}:${requiredStage}`);
    this.name = "SnapshotStagePrerequisiteError";
    this.requestedStage = requestedStage;
    this.requiredStage = requiredStage;
  }
}

function fingerprint(spec: SnapshotRunSpec): string {
  return digestCanonical({
    identity: {
      pipeline_version: spec.pipelineVersion,
      scenario_id: spec.scenarioId,
      case_id: spec.caseId,
      patient_id: spec.patientId,
      landmark_id: spec.landmarkId,
      objective_id: spec.objectiveId,
    },
    trusted_time: spec.trustedTime,
    fingerprint_material: spec.fingerprintMaterial,
    policy_versions: spec.policyVersions,
    prompt_versions: spec.promptVersions,
    tool_versions: spec.toolVersions,
  });
}

function failure(run: RunRecord): PipelineFailureOutcome {
  if (run.executionStatus === "running" || run.executionStatus === "completed"
    || run.failedStage === undefined || !isSnapshotStage(run.failedStage) || run.errorCode === undefined) {
    throw new Error("snapshot_technical_terminal_invalid");
  }
  return {
    kind: "PipelineFailure",
    runId: run.runId,
    status: run.executionStatus,
    failedStage: run.failedStage,
    errorCode: run.errorCode,
    retryable: run.errorRetryable === true,
  };
}

function assertExistingIdentity(run: RunRecord, spec: SnapshotRunSpec, inputFingerprint: string): void {
  if (run.inputFingerprint !== inputFingerprint || run.pipelineVersion !== spec.pipelineVersion
    || run.scenarioId !== spec.scenarioId || run.caseId !== spec.caseId || run.patientId !== spec.patientId
    || run.landmarkId !== spec.landmarkId || run.objectiveId !== spec.objectiveId) {
    throw new PersistenceError("IDEMPOTENCY_FINGERPRINT_CONFLICT");
  }
}

async function clinicalOutcome(
  run: RunRecord,
  checkpoints: ReadonlyMap<SnapshotStage, SnapshotCheckpoint>,
  options: SnapshotStepOptions,
): Promise<SnapshotOutcome> {
  if (run.executionStatus !== "completed") return failure(run);
  const terminal = checkpoints.get("terminal_package_built");
  const packageKind = terminal?.decisions.package_kind;
  const terminalPackageRef = terminal?.refs.terminal_package_ref;
  const terminalPackageDigest = terminal?.digests.terminal_package_digest;
  if (!isClinicalTerminalKind(packageKind) || terminalPackageRef === undefined || terminalPackageDigest === undefined
    || run.terminalArtifactRef !== terminalPackageRef || run.terminalArtifactDigest !== terminalPackageDigest) {
    throw new PersistenceError("PUBLICATION_INTEGRITY_ERROR");
  }
  const published = await options.ledger.resolvePublishedTerminal(run.runId);
  if (published.artifactRef !== terminalPackageRef || published.semanticDigest !== terminalPackageDigest) {
    throw new PersistenceError("PUBLICATION_INTEGRITY_ERROR");
  }
  return { kind: "ClinicalTerminal", runId: run.runId, packageKind, terminalPackageRef, terminalPackageDigest };
}

async function rehydratePrefix(
  run: RunRecord,
  currentStage: SnapshotStage | "terminated",
  spec: SnapshotRunSpec,
  inputFingerprint: string,
  options: SnapshotStepOptions,
  assertRunOwnership?: () => Promise<void>,
): Promise<Map<SnapshotStage, SnapshotCheckpoint>> {
  const checkpoints = new Map<SnapshotStage, SnapshotCheckpoint>();
  const stop = currentStage === "terminated" ? SNAPSHOT_STAGES.length : SNAPSHOT_STAGES.indexOf(currentStage);
  for (let index = 0; index < stop; index += 1) {
    const stage = SNAPSHOT_STAGES[index]!;
    const executed = await executeSnapshotStage({
      definition: snapshotStageDefinition(stage),
      handler: options.handlers[stage],
      context: { run, stage, checkpoints },
      inputFingerprint,
      pipelineVersion: spec.pipelineVersion,
      policyVersions: spec.policyVersions,
      promptVersions: spec.promptVersions,
      toolVersions: spec.toolVersions,
      ledger: options.ledger,
      nextStage: SNAPSHOT_STAGES[index + 1],
      faultInjector: options.faultInjector,
      assertRunOwnership,
      runInPersistenceContext: options.runInPersistenceContext,
    });
    if (executed.technicalStatus !== "completed" || executed.checkpoint === undefined) {
      throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
    }
    checkpoints.set(stage, executed.checkpoint);
  }
  return checkpoints;
}

export async function initializeSnapshotStepStateUnderLock(
  spec: SnapshotRunSpec,
  options: SnapshotStepOptions,
  assertRunOwnership?: () => Promise<void>,
): Promise<SnapshotStepState> {
  if (options.runInPersistenceContext === undefined) throw new Error("snapshot_persistence_context_required");
  const identity: SemanticRunIdentity = spec;
  const runId = deriveRunId(identity);
  const inputFingerprint = fingerprint(spec);
  await assertRunOwnership?.();
  const existing = await options.ledger.getRun(runId);
  if (existing !== undefined) {
    assertExistingIdentity(existing, spec, inputFingerprint);
    if (existing.executionStatus !== "running") {
      const checkpoints = existing.executionStatus === "completed"
        ? await rehydratePrefix(existing, "terminated", spec, inputFingerprint, options, assertRunOwnership)
        : new Map<SnapshotStage, SnapshotCheckpoint>();
      return {
        runId,
        spec,
        inputFingerprint,
        options,
        checkpoints,
        assertRunOwnership,
        run: existing,
        outcome: await clinicalOutcome(existing, checkpoints, options),
      };
    }
  }
  await assertRunOwnership?.();
  const run = await options.ledger.startOrResume({
    runId,
    inputFingerprint,
    pipelineVersion: spec.pipelineVersion,
    scenarioId: spec.scenarioId,
    caseId: spec.caseId,
    patientId: spec.patientId,
    landmarkId: spec.landmarkId,
    objectiveId: spec.objectiveId,
    initialStage: SNAPSHOT_STAGES[0],
    attemptId: spec.attemptId,
    trustedTime: spec.trustedTime,
    runnerMetadata: { runner: "agent_core_snapshot_fsm.v1" },
  });
  if (!isSnapshotStage(run.currentStage)) throw new Error(`snapshot_current_stage_invalid:${run.currentStage}`);
  const checkpoints = await rehydratePrefix(
    run,
    run.currentStage,
    spec,
    inputFingerprint,
    options,
    assertRunOwnership,
  );
  return { runId, spec, inputFingerprint, options, checkpoints, assertRunOwnership, run };
}

export async function executeCurrentSnapshotStageUnderLock(
  state: SnapshotStepState,
  maxAttempts?: 1 | 2,
): Promise<SnapshotStageStepResult> {
  if (state.outcome !== undefined || !isSnapshotStage(state.run.currentStage)) {
    throw new Error("snapshot_step_state_terminal");
  }
  const requestedStage = state.run.currentStage;
  const executed = await executeSnapshotStage(currentSnapshotStageExecutionOptionsUnderLock(state, maxAttempts));
  state.run = executed.run;
  if (executed.technicalStatus === "completed" && executed.checkpoint !== undefined) {
    state.checkpoints.set(requestedStage, executed.checkpoint);
    if (state.run.executionStatus === "completed") {
      state.outcome = await clinicalOutcome(state.run, state.checkpoints, state.options);
    }
  } else {
    state.outcome = failure(state.run);
  }
  return {
    requestedStage,
    executedStages: Object.freeze([requestedStage]),
    run: state.run,
    checkpoint: executed.checkpoint,
    outcome: state.outcome,
  };
}

export function currentSnapshotStageExecutionOptionsUnderLock(
  state: SnapshotStepState,
  maxAttempts?: 1 | 2,
): SnapshotStageExecutionOptions {
  if (!isSnapshotStage(state.run.currentStage)) throw new Error("snapshot_step_state_terminal");
  const requestedStage = state.run.currentStage;
  const stageIndex = SNAPSHOT_STAGES.indexOf(requestedStage);
  return {
    definition: snapshotStageDefinition(requestedStage),
    handler: state.options.handlers[requestedStage],
    context: { run: state.run, stage: requestedStage, checkpoints: state.checkpoints },
    inputFingerprint: state.inputFingerprint,
    pipelineVersion: state.spec.pipelineVersion,
    policyVersions: state.spec.policyVersions,
    promptVersions: state.spec.promptVersions,
    toolVersions: state.spec.toolVersions,
    ledger: state.options.ledger,
    maxAttempts,
    nextStage: SNAPSHOT_STAGES[stageIndex + 1],
    faultInjector: state.options.faultInjector,
    assertRunOwnership: state.assertRunOwnership,
    runInPersistenceContext: state.options.runInPersistenceContext,
  };
}

export async function finalizeCurrentSnapshotStageFailureUnderLock(
  state: SnapshotStepState,
  technicalFailure: SnapshotTechnicalFailure,
): Promise<SnapshotStageStepResult> {
  if (!isSnapshotStage(state.run.currentStage)) throw new Error("snapshot_step_state_terminal");
  const requestedStage = state.run.currentStage;
  const options = currentSnapshotStageExecutionOptionsUnderLock(state);
  const prepared = await prepareSnapshotStageExecution(options);
  const executed = await finalizePreparedSnapshotStageFailure(options, prepared, technicalFailure);
  state.run = executed.run;
  state.outcome = failure(state.run);
  return {
    requestedStage,
    executedStages: Object.freeze([requestedStage]),
    run: state.run,
    outcome: state.outcome,
  };
}

export async function assertRequestedSnapshotStageUnderLock(
  spec: SnapshotRunSpec,
  requestedStage: SnapshotStage,
  options: SnapshotStepOptions,
  assertRunOwnership?: () => Promise<void>,
): Promise<void> {
  const runId = deriveRunId(spec);
  await assertRunOwnership?.();
  const existing = await options.ledger.getRun(runId);
  if (existing !== undefined) assertExistingIdentity(existing, spec, fingerprint(spec));
  const requiredStage = existing === undefined
    ? SNAPSHOT_STAGES[0]
    : existing.executionStatus === "running" && isSnapshotStage(existing.currentStage)
      ? existing.currentStage
      : "terminated";
  if (requiredStage !== requestedStage) throw new SnapshotStagePrerequisiteError(requestedStage, requiredStage);
}

export async function executeOneSnapshotStage(
  spec: SnapshotRunSpec,
  requestedStage: SnapshotStage,
  options: RunSnapshotOptions,
  executionOptions: ExecuteOneSnapshotStageOptions = {},
): Promise<SnapshotStageStepResult> {
  if (options.runInPersistenceContext === undefined) throw new Error("snapshot_persistence_context_required");
  const runId = deriveRunId(spec);
  return options.lock.withRunLock(runId, async (guard) => {
    const assertRunOwnership = guard === undefined ? undefined : () => guard.assertAlive();
    let resumePersistedDrain = false;
    try {
      await assertRequestedSnapshotStageUnderLock(spec, requestedStage, options, assertRunOwnership);
    } catch (error) {
      if (!(executionOptions.drainHostPersistence === true
        && requestedStage === "terminal_package_built"
        && error instanceof SnapshotStagePrerequisiteError
        && error.requiredStage === "persisted")) throw error;
      resumePersistedDrain = true;
    }
    const state = await initializeSnapshotStepStateUnderLock(spec, options, assertRunOwnership);
    if (resumePersistedDrain) {
      if (state.outcome !== undefined || state.run.currentStage !== "persisted") {
        throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
      }
      const persisted = await executeCurrentSnapshotStageUnderLock(state, executionOptions.stageMaxAttempts);
      return {
        requestedStage,
        executedStages: Object.freeze(["persisted"]),
        run: persisted.run,
        checkpoint: state.checkpoints.get("terminal_package_built"),
        outcome: persisted.outcome,
      };
    }
    const result = await executeCurrentSnapshotStageUnderLock(state, executionOptions.stageMaxAttempts);
    if (executionOptions.drainHostPersistence === true && requestedStage === "terminal_package_built"
      && state.outcome === undefined && state.run.currentStage === "persisted") {
      const persisted = await executeCurrentSnapshotStageUnderLock(state, executionOptions.stageMaxAttempts);
      return {
        requestedStage,
        executedStages: Object.freeze([requestedStage, "persisted"]),
        run: persisted.run,
        checkpoint: result.checkpoint,
        outcome: persisted.outcome,
      };
    }
    return result;
  });
}
