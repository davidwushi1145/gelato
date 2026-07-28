import type { AdoptOutputDeclaration, StageArtifactOutput } from "../runtime/artifact-store.js";
import { deriveInputBindingDigest } from "../runtime/canonical-identity.js";
import { PersistenceError } from "../runtime/errors.js";
import type { PostgresArtifactRepository } from "../runtime/postgres/postgres-artifact-repository.js";
import type {
  PreparedSnapshotStage,
  SnapshotStageContext,
  SnapshotStageHandler,
  SnapshotStageInvocation,
} from "./stage-executor.js";

export interface TrustedStageRecoveryInput {
  readonly context: SnapshotStageContext;
  readonly prepared: PreparedSnapshotStage;
  readonly outputs: readonly StageArtifactOutput[];
  readonly complete: boolean;
}

export interface TrustedStageRecoveryPlan {
  readonly outputs: readonly AdoptOutputDeclaration[];
  validateLineage(input: TrustedStageRecoveryInput): void | Promise<void>;
  restore(input: TrustedStageRecoveryInput): SnapshotStageInvocation | undefined | Promise<SnapshotStageInvocation | undefined>;
}

type RecoveryRepository = Pick<PostgresArtifactRepository, "listStageOutputs" | "validateAdoptedOutputs">;

/**
 * Production recovery wrapper. Persisted outputs are never passed to a handler
 * until the repository has revalidated run/stage/input bindings, slots, kinds,
 * digests, epochs, exact bytes, and the stage-specific lineage callback.
 */
export function createArtifactBackedSnapshotStageHandler(input: {
  readonly handler: Pick<SnapshotStageHandler, "prepare" | "invoke">;
  readonly repository: RecoveryRepository;
  readonly recovery: TrustedStageRecoveryPlan;
}): SnapshotStageHandler {
  if (input.recovery.outputs.length === 0) throw new Error("snapshot_recovery_outputs_required");
  const validateOutputs = async (
    context: SnapshotStageContext,
    prepared: PreparedSnapshotStage,
    allowPartial: boolean,
  ): Promise<TrustedStageRecoveryInput> => {
    if (context.stageKey === undefined) throw new Error("snapshot_recovery_stage_key_required");
    const inputBindingDigest = deriveInputBindingDigest(prepared.inputBindings);
    let validatedInput: TrustedStageRecoveryInput | undefined;
    const outputs = await input.repository.validateAdoptedOutputs(
      context.stageKey,
      input.recovery.outputs,
      async (validated) => {
        const complete = validated.length === input.recovery.outputs.length;
        validatedInput = Object.freeze({ context, prepared, outputs: validated, complete });
        await input.recovery.validateLineage(validatedInput);
      },
      {
        allowPartial,
        expectedRunId: context.run.runId,
        expectedInputBindingDigest: inputBindingDigest,
        maximumExecutionEpoch: context.run.executionEpoch,
      },
    );
    return validatedInput ?? Object.freeze({
      context,
      prepared,
      outputs,
      complete: outputs.length === input.recovery.outputs.length,
    });
  };
  return Object.freeze({
    recoverInPersistenceContext: true,
    prepare: input.handler.prepare.bind(input.handler),
    invoke: input.handler.invoke.bind(input.handler),
    async validateDurableOutputsBeforeFinalize(context: SnapshotStageContext, prepared: PreparedSnapshotStage) {
      const validated = await validateOutputs(context, prepared, false);
      if (!validated.complete) throw new PersistenceError("ORPHAN_OUTPUT_INVALID");
    },
    async recover(context: SnapshotStageContext, prepared: PreparedSnapshotStage) {
      if (context.stageKey === undefined) throw new Error("snapshot_recovery_stage_key_required");
      const persisted = await input.repository.listStageOutputs(context.stageKey);
      if (persisted.length === 0) return undefined;
      const recoveryInput = await validateOutputs(context, prepared, true);
      const invocation = await input.recovery.restore(recoveryInput);
      if (!recoveryInput.complete && invocation !== undefined) throw new PersistenceError("ORPHAN_OUTPUT_INVALID");
      if (recoveryInput.complete && invocation === undefined) throw new PersistenceError("ORPHAN_OUTPUT_INVALID");
      return invocation;
    },
  });
}
