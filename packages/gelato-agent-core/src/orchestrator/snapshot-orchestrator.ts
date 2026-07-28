import type { ImmutableArtifact } from "../runtime/artifact-store.js";
import {
  deriveRunId,
  type JsonValue,
  type SemanticRunIdentity,
} from "../runtime/canonical-identity.js";
import type { RunRecord, StartOrResumeRunInput } from "../runtime/run-ledger.js";
import {
  type SnapshotFaultInjector,
  type SnapshotStageHandler,
  type SnapshotStageLedger,
} from "./stage-executor.js";
import type { SnapshotOutcome } from "./outcomes.js";
import {
  isSnapshotStage,
  type SnapshotStage,
} from "./stage-machine.js";
import {
  executeCurrentSnapshotStageUnderLock,
  initializeSnapshotStepStateUnderLock,
} from "./snapshot-stepper.js";

export interface SnapshotRunSpec extends SemanticRunIdentity {
  readonly attemptId: string;
  readonly trustedTime: string;
  readonly fingerprintMaterial: JsonValue;
  readonly policyVersions: Readonly<Record<string, string>>;
  readonly promptVersions: Readonly<Record<string, string>>;
  readonly toolVersions: Readonly<Record<string, string>>;
}

export interface SnapshotRunLedger extends SnapshotStageLedger {
  getRun(runId: string): Promise<RunRecord | undefined>;
  startOrResume(input: StartOrResumeRunInput): Promise<RunRecord>;
  resolvePublishedTerminal(runId: string): Promise<ImmutableArtifact>;
}

export interface SnapshotRunGuard {
  assertAlive(): Promise<void>;
}

export interface SnapshotRunLock {
  withRunLock<T>(runId: string, operation: (guard?: SnapshotRunGuard) => Promise<T>): Promise<T>;
}

export interface RunSnapshotOptions {
  readonly ledger: SnapshotRunLedger;
  readonly lock: SnapshotRunLock;
  readonly handlers: Readonly<Record<SnapshotStage, SnapshotStageHandler>>;
  readonly faultInjector?: SnapshotFaultInjector;
  readonly runInPersistenceContext?: <T>(input: {
    readonly runId: string;
    readonly attemptId: string;
    readonly executionEpoch: number;
    readonly originStageKey: string;
    readonly inputBindingDigest: string;
  }, operation: () => Promise<T>) => Promise<T>;
}

export async function runSnapshot(spec: SnapshotRunSpec, options: RunSnapshotOptions): Promise<SnapshotOutcome> {
  if (options.runInPersistenceContext === undefined) throw new Error("snapshot_persistence_context_required");
  const identity: SemanticRunIdentity = spec;
  const runId = deriveRunId(identity);
  return options.lock.withRunLock(runId, async (guard) => {
    const assertRunOwnership = guard === undefined ? undefined : () => guard.assertAlive();
    const state = await initializeSnapshotStepStateUnderLock(spec, options, assertRunOwnership);
    while (state.outcome === undefined) {
      if (!isSnapshotStage(state.run.currentStage)) {
        throw new Error(`snapshot_current_stage_invalid:${state.run.currentStage}`);
      }
      await executeCurrentSnapshotStageUnderLock(state);
    }
    return state.outcome;
  });
}
