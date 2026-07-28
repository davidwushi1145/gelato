import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  createArtifactBackedSnapshotStageHandler,
  deriveInputBindingDigest,
  digestCanonical,
  sha256Hex,
  type RunRecord,
  type StageArtifactOutput,
} from "../../src/index.js";

function run(): RunRecord {
  return {
    runId: "run-recovery",
    inputFingerprint: digestCanonical("run-recovery"),
    pipelineVersion: "pipeline.v1",
    scenarioId: "scenario-1",
    caseId: "case-1",
    patientId: "patient-1",
    landmarkId: "landmark-1",
    objectiveId: "objective-1",
    trustedTime: new Date("2026-07-12T00:00:00.000Z"),
    currentStage: "safety_reviewed",
    executionStatus: "running",
    revisionRound: 0,
    version: 1,
    executionEpoch: 2,
    currentAttemptId: "attempt-2",
    createdAt: new Date("2026-07-12T00:00:00.000Z"),
    updatedAt: new Date("2026-07-12T00:00:00.000Z"),
  };
}

function output(slot: string, kind: string): StageArtifactOutput {
  const queryProjection = { slot };
  const canonicalText = canonicalJson(queryProjection);
  const semanticDigest = digestCanonical(queryProjection);
  return {
    originStageKey: "stage-safety",
    outputSlot: slot,
    runId: "run-recovery",
    attemptId: "attempt-1",
    artifactRef: `${kind}/${slot}`,
    expectedKind: kind,
    expectedDigest: semanticDigest,
    expectedBindingDigest: digestCanonical({ binding: slot }),
    inputBindingDigest: "",
    executionEpoch: 1,
    createdAt: new Date("2026-07-12T00:00:00.000Z"),
    artifact: {
      artifactRef: `${kind}/${slot}`,
      refLookupKey: sha256Hex(`${kind}/${slot}`),
      refKind: "opaque",
      artifactKind: kind,
      schemaVersion: "test.v1",
      semanticDigest,
      bindingDigest: digestCanonical({ binding: slot }),
      exactStorageDigest: sha256Hex(canonicalText),
      canonicalText,
      queryProjection,
      firstCreatedAt: new Date("2026-07-12T00:00:00.000Z"),
    },
  };
}

describe("artifact-backed production stage recovery", () => {
  it("validates partial and complete orphan sets before restoration", async () => {
    const prepared = {
      inputBindings: [{ role: "source_candidate", ref: "candidate/ref", digest: digestCanonical("candidate") }],
      operationInput: { operation: "safety" },
    };
    const inputBindingDigest = deriveInputBindingDigest(prepared.inputBindings);
    let persisted = [output("feedback", "safety_feedback")];
    persisted = persisted.map((entry) => ({ ...entry, inputBindingDigest }));
    const optionCalls: unknown[] = [];
    const lineageCalls: boolean[] = [];
    const repository = {
      async listStageOutputs() { return persisted; },
      async validateAdoptedOutputs(_stageKey: string, declarations: readonly unknown[], validator: (outputs: readonly StageArtifactOutput[]) => void | Promise<void>, options: unknown) {
        optionCalls.push(options);
        expect(declarations).toHaveLength(2);
        await validator(persisted);
        return persisted;
      },
    };
    const handler = createArtifactBackedSnapshotStageHandler({
      handler: {
        async prepare() { return prepared; },
        async invoke() { throw new Error("invoke_not_expected"); },
      },
      repository,
      recovery: {
        outputs: [
          { outputSlot: "feedback", expectedKind: "safety_feedback" },
          { outputSlot: "review", expectedKind: "safety_review" },
        ],
        validateLineage(input) {
          lineageCalls.push(input.complete);
          expect(input.outputs.every((entry) => entry.runId === input.context.run.runId)).toBe(true);
        },
        restore(input) {
          if (!input.complete) return undefined;
          return {
            rawResult: { status: "passed", details: {} },
            checkpoint: {
              identities: {},
              refs: { checkpoint_ref: "checkpoint/safety" },
              digests: { checkpoint_digest: digestCanonical("checkpoint") },
              versions: {},
              decisions: {},
            },
          };
        },
      },
    });
    const context = { run: run(), stage: "safety_reviewed" as const, stageKey: "stage-safety", checkpoints: new Map() };
    await expect(handler.recover!(context, prepared)).resolves.toBeUndefined();

    persisted = [
      { ...output("feedback", "safety_feedback"), inputBindingDigest },
      { ...output("review", "safety_review"), inputBindingDigest },
    ];
    await expect(handler.recover!(context, prepared)).resolves.toMatchObject({
      checkpoint: { refs: { checkpoint_ref: "checkpoint/safety" } },
    });
    await expect(handler.validateDurableOutputsBeforeFinalize!(context, prepared)).resolves.toBeUndefined();
    expect(lineageCalls).toEqual([false, true, true]);
    expect(optionCalls).toEqual([
      { allowPartial: true, expectedRunId: "run-recovery", expectedInputBindingDigest: inputBindingDigest, maximumExecutionEpoch: 2 },
      { allowPartial: true, expectedRunId: "run-recovery", expectedInputBindingDigest: inputBindingDigest, maximumExecutionEpoch: 2 },
      { allowPartial: false, expectedRunId: "run-recovery", expectedInputBindingDigest: inputBindingDigest, maximumExecutionEpoch: 2 },
    ]);

    persisted = persisted.slice(0, 1);
    await expect(handler.validateDurableOutputsBeforeFinalize!(context, prepared)).rejects.toThrow();
  });
});
