import { afterEach, expect, it } from "vitest";
import {
  canonicalJson,
  createPatientStateRecoveryEquivalenceValidator,
  digestCanonical,
  PersistenceError,
  PostgresArtifactRepository,
  PostgresRunLedger,
  PostgresRunLockManager,
} from "../../src/index.js";
import { createIsolatedDatabase, describePostgres, fingerprint, type IsolatedDatabase } from "./test-database.js";

describePostgres("session advisory locks and execution epochs", () => {
  let database: IsolatedDatabase | undefined;

  afterEach(async () => {
    await database?.cleanup();
    database = undefined;
  });

  it("serializes one run while independent run IDs progress concurrently", async () => {
    database = await createIsolatedDatabase({ max: 4 });
    const locks = new PostgresRunLockManager(database.pool);
    const first = await locks.acquire("run-same");
    let secondAcquired = false;
    const secondPromise = locks.acquire("run-same").then((handle) => {
      secondAcquired = true;
      return handle;
    });
    await new Promise((resolve) => setTimeout(resolve, 75));
    expect(secondAcquired).toBe(false);

    const independent = await locks.acquire("run-other");
    await independent.assertAlive();
    await independent.release();
    await first.release();
    const second = await secondPromise;
    expect(secondAcquired).toBe(true);
    await second.release();
  });

  it("rejects stale writers after lock handoff while preserving adoptable orphan output", async () => {
    database = await createIsolatedDatabase({ max: 4 });
    const locks = new PostgresRunLockManager(database.pool);
    const artifacts = new PostgresArtifactRepository(database.pool);
    const ledger = new PostgresRunLedger(database.pool, artifacts);
    const base = {
      runId: "run-fenced",
      inputFingerprint: fingerprint("run-fenced"),
      pipelineVersion: "v1",
      scenarioId: "s1",
      caseId: "c1",
      patientId: "p1",
      landmarkId: "l1",
      objectiveId: "o1",
      initialStage: "patient_state",
    };

    const firstLock = await locks.acquire(base.runId);
    const firstRun = await ledger.startOrResume({ ...base, attemptId: "attempt-fenced-1" });
    const body = { snapshot_ref: "snapshot-1", exact: true };
    const artifactInput = {
      runId: base.runId,
      attemptId: firstRun.currentAttemptId!,
      executionEpoch: firstRun.executionEpoch,
      artifactRef: `artifact_v1_${digestCanonical(body)}`,
      refKind: "content_addressed",
      artifactKind: "patient_state_draft",
      schemaVersion: "patient-state.v1",
      semanticDigest: digestCanonical(body),
      bindingDigest: fingerprint("patient-binding"),
      canonicalText: canonicalJson(body),
      originStageKey: "stage-patient-state",
      outputSlot: "draft",
      inputBindingDigest: fingerprint("patient-input"),
    };
    await artifacts.put(artifactInput);
    await firstLock.release();

    const secondLock = await locks.acquire(base.runId);
    const secondRun = await ledger.startOrResume({ ...base, attemptId: "attempt-fenced-2" });
    await expect(artifacts.put({ ...artifactInput, outputSlot: "validation" }))
      .rejects.toMatchObject({ code: "STALE_EXECUTION_EPOCH" } satisfies Partial<PersistenceError>);
    const adopted = await artifacts.validateAdoptedOutputs(
      "stage-patient-state",
      [{ outputSlot: "draft", expectedKind: "patient_state_draft" }],
      (outputs) => expect(outputs[0]?.artifact.canonicalText).toBe(artifactInput.canonicalText),
    );
    expect(adopted[0]?.executionEpoch).toBe(firstRun.executionEpoch);
    expect(secondRun.executionEpoch).toBe(firstRun.executionEpoch + 1);
    await secondLock.release();
  });

  it("detects forced lock-connection loss and lets a recovery owner acquire", async () => {
    database = await createIsolatedDatabase({ max: 4 });
    const locks = new PostgresRunLockManager(database.pool);
    const lost = await locks.acquire("run-killed-lock");
    const backend = await lost.client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    const pid = backend.rows[0]?.pid;
    expect(pid).toBeTypeOf("number");
    await database.pool.query("SELECT pg_terminate_backend($1)", [pid]);
    await expect(lost.assertAlive()).rejects.toMatchObject({ code: "RUN_LOCK_LOST" } satisfies Partial<PersistenceError>);
    await lost.release();

    const recovery = await locks.acquire("run-killed-lock");
    await expect(recovery.assertAlive()).resolves.toBeUndefined();
    await recovery.release();
  });

  it("adopts PatientState orphan outputs only when the reviewed replay projection is equivalent", async () => {
    database = await createIsolatedDatabase({ max: 4 });
    const artifacts = new PostgresArtifactRepository(database.pool);
    const ledger = new PostgresRunLedger(database.pool, artifacts);
    const run = await ledger.startOrResume({
      runId: "run-patient-recovery",
      inputFingerprint: fingerprint("run-patient-recovery"),
      pipelineVersion: "v1",
      scenarioId: "s1",
      caseId: "c1",
      patientId: "p1",
      landmarkId: "l1",
      objectiveId: "o1",
      initialStage: "patient_state",
      attemptId: "attempt-patient-recovery-1",
    });
    const atomArrays = {
      observed_facts: [{ assertion: "a", provenance: { created_at: "2026-07-12T00:00:00.000Z" } }],
      inferred_state: [],
      patient_reported_beliefs_preferences: [],
      uncertainty: [],
      current_clinical_state: [],
      treatment_history: [],
      current_medications: [],
      risks_and_red_flags: [],
      care_context: [],
    };
    const persisted = {
      snapshot_id: "snapshot-recovery-1",
      snapshot_time: "2026-07-12T00:00:00.000Z",
      pipeline_trace: { trace_id: "trace-original" },
      ...atomArrays,
    };
    const bindingDigest = fingerprint("patient-recovery-binding");
    await artifacts.put({
      runId: run.runId,
      attemptId: run.currentAttemptId!,
      executionEpoch: run.executionEpoch,
      artifactRef: "patient-recovery-draft-ref",
      refKind: "opaque",
      artifactKind: "patient_state_draft",
      schemaVersion: "patient_state_snapshot_draft.v1",
      semanticDigest: digestCanonical(persisted),
      bindingDigest,
      canonicalText: canonicalJson(persisted),
      originStageKey: "stage-patient-recovery",
      outputSlot: "draft",
      inputBindingDigest: bindingDigest,
    });
    const replayed = structuredClone(persisted);
    replayed.snapshot_time = "2026-07-12T00:00:02.000Z";
    replayed.pipeline_trace.trace_id = "trace-replayed";
    replayed.observed_facts[0]!.provenance.created_at = "2026-07-12T00:00:02.000Z";
    await expect(artifacts.validateAdoptedOutputs(
      "stage-patient-recovery",
      [{ outputSlot: "draft", expectedKind: "patient_state_draft" }],
      createPatientStateRecoveryEquivalenceValidator({ draft: replayed }),
    )).resolves.toHaveLength(1);

    await expect(artifacts.validateAdoptedOutputs(
      "stage-patient-recovery",
      [{ outputSlot: "draft", expectedKind: "patient_state_draft" }],
      createPatientStateRecoveryEquivalenceValidator({ draft: { ...replayed, snapshot_id: "snapshot-forged" } }),
    )).rejects.toMatchObject({ code: "ORPHAN_OUTPUT_INVALID" } satisfies Partial<PersistenceError>);
  });
});
