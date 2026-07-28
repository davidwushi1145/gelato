import { afterEach, expect, it } from "vitest";
import {
  canonicalJson,
  databaseNow,
  digestCanonical,
  PersistenceError,
  PostgresArtifactRepository,
  PostgresIdempotencyRepository,
  PostgresRunLedger,
  PostgresTrustedClock,
  SNAPSHOT_STAGES,
} from "../../src/index.js";
import { createIsolatedDatabase, describePostgres, fingerprint, type IsolatedDatabase } from "./test-database.js";

function startedAudit(stage: string) {
  return {
    stage,
    stageKey: `stage-${stage}`,
    inputBindingDigest: fingerprint(`binding-${stage}`),
    operationInputDigest: fingerprint(`operation-${stage}`),
    componentVersions: { pipeline: "v1", "tool.test": "v1" },
    inputRefs: { fixture: `fixture/${stage}` },
    inputDigests: { fixture: fingerprint(`fixture-${stage}`) },
  };
}

describePostgres("run, event, idempotency, and atomic publication repositories", () => {
  let database: IsolatedDatabase | undefined;

  afterEach(async () => {
    await database?.cleanup();
    database = undefined;
  });

  it("serializes concurrent startOrResume identity checks and fences the superseded epoch", async () => {
    database = await createIsolatedDatabase();
    const ledger = new PostgresRunLedger(database.pool);
    const trustedClock = new PostgresTrustedClock(database.pool);
    const before = await databaseNow(database.pool);
    const base = {
      runId: "run-concurrent",
      inputFingerprint: fingerprint("run-concurrent"),
      pipelineVersion: "v1",
      scenarioId: "s1",
      caseId: "c1",
      patientId: "p1",
      landmarkId: "l1",
      objectiveId: "o1",
      initialStage: "preflight_validated",
    };
    const [first, second] = await Promise.all([
      ledger.startOrResume({ ...base, attemptId: "attempt-concurrent-1" }),
      ledger.startOrResume({ ...base, attemptId: "attempt-concurrent-2" }),
    ]);
    const current = await ledger.getRun(base.runId);
    const after = await trustedClock.now();
    expect(new Set([first.executionEpoch, second.executionEpoch])).toEqual(new Set([1, 2]));
    expect(current?.executionEpoch).toBe(2);
    expect(current!.trustedTime.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(current!.trustedTime.getTime()).toBeLessThanOrEqual(after.getTime());

    await expect(ledger.startOrResume({
      ...base,
      inputFingerprint: fingerprint("changed-fingerprint"),
      attemptId: "attempt-conflict",
    })).rejects.toMatchObject({ code: "IDEMPOTENCY_FINGERPRINT_CONFLICT" } satisfies Partial<PersistenceError>);
  });

  it("writes gap-free events and immutable stage results, then rejects publication without complete trusted lineage", async () => {
    database = await createIsolatedDatabase();
    const artifacts = new PostgresArtifactRepository(database.pool);
    const ledger = new PostgresRunLedger(database.pool, artifacts);
    const idempotency = new PostgresIdempotencyRepository(ledger);
    const inputFingerprint = fingerprint("run-publication");
    const run = await ledger.startOrResume({
      runId: "run-publication",
      inputFingerprint,
      pipelineVersion: "v1",
      scenarioId: "s1",
      caseId: "c1",
      patientId: "p1",
      landmarkId: "l1",
      objectiveId: "o1",
      initialStage: "preflight_validated",
      attemptId: "attempt-publication-1",
    });
    const ownership = {
      runId: run.runId,
      attemptId: run.currentAttemptId!,
      executionEpoch: run.executionEpoch,
    };
    const started = await ledger.appendStartedEvent({ ...ownership, ...startedAudit("preflight_validated") });
    const replayStarted = await ledger.appendStartedEvent({ ...ownership, ...startedAudit("preflight_validated") });
    expect(replayStarted.eventId).toBe(started.eventId);
    const stageInput = {
      ...ownership,
      stageKey: "stage-preflight",
      stage: "preflight_validated",
      inputFingerprint,
      inputBindingDigest: fingerprint("binding-semantic"),
      operationInputDigest: fingerprint("operation-semantic"),
      technicalStatus: "completed" as const,
      safeOutputs: { checkpoint_ref: "checkpoint-1", schema_version: "v1" },
      outputRefs: { checkpoint_ref: "checkpoint-1" },
      outputDigests: { checkpoint_digest: fingerprint("checkpoint") },
      nextStage: "case_loaded",
    };
    const afterSemantic = await ledger.finalizeStage(stageInput);
    expect(afterSemantic.currentStage).toBe("case_loaded");
    const replayResult = await idempotency.resolveStageReplay("stage-preflight", stageInput);
    expect(replayResult?.technicalStatus).toBe("completed");
    await expect(idempotency.resolveStageReplay("stage-preflight", {
      ...stageInput,
      operationInputDigest: fingerprint("changed-operation"),
    })).rejects.toMatchObject({ code: "STAGE_IDEMPOTENCY_CONFLICT" } satisfies Partial<PersistenceError>);

    for (const [index, stage] of SNAPSHOT_STAGES.slice(1, -1).entries()) {
      const nextStage = SNAPSHOT_STAGES[index + 2]!;
      await ledger.appendStartedEvent({ ...ownership, ...startedAudit(stage) });
      await ledger.finalizeStage({
        ...ownership,
        stageKey: `stage-${stage}`,
        stage,
        inputFingerprint,
        inputBindingDigest: fingerprint(`binding-${stage}`),
        operationInputDigest: fingerprint(`operation-${stage}`),
        technicalStatus: "completed",
        safeOutputs: { checkpoint_ref: `checkpoint-${stage}` },
        nextStage,
      });
    }

    const terminalBody = { decision: "Recommendation", lineage_refs: ["checkpoint-1"] };
    const terminalDigest = digestCanonical(terminalBody);
    await ledger.appendStartedEvent({ ...ownership, ...startedAudit("persisted") });

    const failedPublicationInput = {
      ...ownership,
      stageKey: "stage-persisted",
      stage: "persisted",
      inputFingerprint,
      inputBindingDigest: fingerprint("binding-persisted"),
      operationInputDigest: fingerprint("operation-persisted"),
      technicalStatus: "completed" as const,
      safeOutputs: { terminal_package_ref: `terminal_v1_${terminalDigest}` },
      outputRefs: { terminal_package_ref: `terminal_v1_${terminalDigest}` },
      outputDigests: { terminal_package_digest: terminalDigest },
      publication: {
        artifactRef: `terminal_v1_${terminalDigest}`,
        artifactDigest: terminalDigest,
        artifactKind: "terminal_package",
      },
    };
    await expect(ledger.finalizeStage(failedPublicationInput))
      .rejects.toMatchObject({ code: "PUBLICATION_INTEGRITY_ERROR" } satisfies Partial<PersistenceError>);
    expect(await ledger.getStageResult("stage-persisted")).toBeUndefined();
    expect((await ledger.listEvents(run.runId)).map((event) => event.sequence)).toEqual(Array.from({ length: 33 }, (_, index) => index + 1));
    expect((await ledger.getRun(run.runId))?.executionStatus).toBe("running");

    await artifacts.put({
      ...ownership,
      artifactRef: `terminal_v1_${terminalDigest}`,
      refKind: "content_addressed",
      artifactKind: "terminal_package",
      schemaVersion: "terminal.v1",
      semanticDigest: terminalDigest,
      bindingDigest: fingerprint("terminal-binding"),
      canonicalText: canonicalJson(terminalBody),
      originStageKey: "stage-terminal-built",
      outputSlot: "terminal_package",
      inputBindingDigest: fingerprint("terminal-input-binding"),
    });
    await expect(ledger.finalizeStage(failedPublicationInput))
      .rejects.toMatchObject({ code: "PUBLICATION_INTEGRITY_ERROR" } satisfies Partial<PersistenceError>);
    expect((await ledger.listEvents(run.runId)).map((event) => event.sequence)).toEqual(Array.from({ length: 33 }, (_, index) => index + 1));
    expect((await ledger.getRun(run.runId))?.executionStatus).toBe("running");

    await expect(ledger.resolvePublishedTerminal(run.runId))
      .rejects.toMatchObject({ code: "RUN_NOT_COMPLETED" } satisfies Partial<PersistenceError>);
  });

  it("records technical terminals without a publishable clinical ref", async () => {
    database = await createIsolatedDatabase();
    const artifacts = new PostgresArtifactRepository(database.pool);
    const ledger = new PostgresRunLedger(database.pool, artifacts);
    const inputFingerprint = fingerprint("run-failed");
    const run = await ledger.startOrResume({
      runId: "run-failed",
      inputFingerprint,
      pipelineVersion: "v1",
      scenarioId: "s1",
      caseId: "c1",
      patientId: "p1",
      landmarkId: "l1",
      objectiveId: "o1",
      initialStage: "preflight_validated",
      attemptId: "attempt-failed-1",
    });
    const ownership = { runId: run.runId, attemptId: run.currentAttemptId!, executionEpoch: run.executionEpoch };
    await ledger.appendStartedEvent({ ...ownership, ...startedAudit("preflight_validated") });
    const failed = await ledger.finalizeStage({
      ...ownership,
      stageKey: "stage-failed",
      stage: "preflight_validated",
      inputFingerprint,
      inputBindingDigest: fingerprint("binding-failed"),
      operationInputDigest: fingerprint("operation-failed"),
      technicalStatus: "blocked",
      errorCode: "DIGEST_TAMPER",
      retryable: false,
      safeOutputs: { error_code: "DIGEST_TAMPER" },
    });
    expect(failed).toMatchObject({
      executionStatus: "blocked",
      failedStage: "preflight_validated",
      errorCode: "DIGEST_TAMPER",
      terminalArtifactRef: undefined,
    });
    await expect(ledger.resolvePublishedTerminal(run.runId))
      .rejects.toMatchObject({ code: "RUN_NOT_COMPLETED" } satisfies Partial<PersistenceError>);
  });

  it("rejects a skipped durable transition before writing a stage result", async () => {
    database = await createIsolatedDatabase();
    const ledger = new PostgresRunLedger(database.pool);
    const inputFingerprint = fingerprint("run-zero-skip");
    const run = await ledger.startOrResume({
      runId: "run-zero-skip", inputFingerprint, pipelineVersion: "v1", scenarioId: "s1", caseId: "c1",
      patientId: "p1", landmarkId: "l1", objectiveId: "o1", initialStage: "preflight_validated", attemptId: "attempt-zero-skip",
    });
    const ownership = { runId: run.runId, attemptId: run.currentAttemptId!, executionEpoch: run.executionEpoch };
    await ledger.appendStartedEvent({ ...ownership, ...startedAudit("preflight_validated") });
    await expect(ledger.finalizeStage({
      ...ownership, stageKey: "stage-zero-skip", stage: "preflight_validated", inputFingerprint,
      inputBindingDigest: fingerprint("binding-zero-skip"), operationInputDigest: fingerprint("operation-zero-skip"),
      technicalStatus: "completed", safeOutputs: { checkpoint_ref: "checkpoint" }, nextStage: "semantic_features_loaded",
    })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" } satisfies Partial<PersistenceError>);
    expect(await ledger.getStageResult("stage-zero-skip")).toBeUndefined();
    expect((await ledger.getRun(run.runId))?.currentStage).toBe("preflight_validated");
  });
});
