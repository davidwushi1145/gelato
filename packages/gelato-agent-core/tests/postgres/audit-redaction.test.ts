import { afterEach, expect, it } from "vitest";
import {
  canonicalJson,
  digestCanonical,
  PersistenceError,
  PostgresArtifactRepository,
  PostgresRunLedger,
} from "../../src/index.js";
import { createIsolatedDatabase, describePostgres, fingerprint, type IsolatedDatabase } from "./test-database.js";

describePostgres("closed redacted run-event audit", () => {
  let database: IsolatedDatabase | undefined;

  afterEach(async () => {
    await database?.cleanup();
    database = undefined;
  });

  it.each(["blocked", "failed", "unavailable"] as const)("records started plus %s without raw PHI or payload fields", async (status) => {
    database = await createIsolatedDatabase();
    const ledger = new PostgresRunLedger(database.pool);
    const runId = `run-audit-${status}`;
    const inputFingerprint = fingerprint(runId);
    const run = await ledger.startOrResume({
      runId,
      inputFingerprint,
      pipelineVersion: "pipeline.v1",
      scenarioId: "scenario-audit",
      caseId: "case-audit",
      patientId: "patient-audit",
      landmarkId: "landmark-audit",
      objectiveId: "objective-audit",
      initialStage: "preflight_validated",
      attemptId: `attempt-audit-${status}`,
    });
    const audit = {
      runId,
      attemptId: run.currentAttemptId!,
      executionEpoch: run.executionEpoch,
      stage: "preflight_validated",
      stageKey: `stage-audit-${status}`,
      inputBindingDigest: fingerprint(`binding-${status}`),
      operationInputDigest: fingerprint(`operation-${status}`),
      componentVersions: { pipeline: "pipeline.v1", "policy.audit": "policy.v1", "prompt.audit": "prompt.v1", "tool.audit": "tool.v1" },
      inputRefs: { case: "case_ref/audit" },
      inputDigests: { case: fingerprint(`case-${status}`) },
    };

    await expect(ledger.appendStartedEvent({ ...audit, inputRefs: { patient_name: "Alice" } }))
      .rejects.toMatchObject({ code: "INVALID_ARGUMENT" } satisfies Partial<PersistenceError>);
    await ledger.appendStartedEvent(audit);
    await expect(ledger.appendStartedEvent({
      ...audit,
      inputDigests: { case: fingerprint(`changed-${status}`) },
    })).rejects.toMatchObject({ code: "STAGE_IDEMPOTENCY_CONFLICT" } satisfies Partial<PersistenceError>);

    await ledger.finalizeStage({
      ...audit,
      inputFingerprint,
      technicalStatus: status,
      safeOutputs: { error_code: `AUDIT_${status.toUpperCase()}` },
      errorCode: `AUDIT_${status.toUpperCase()}`,
      retryable: status === "unavailable",
      durationMs: 3,
    });
    const events = await ledger.listEvents(runId);
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.transition)).toEqual(["started", status]);
    expect(events.every((event) => event.stageKey === audit.stageKey
      && event.inputBindingDigest === audit.inputBindingDigest
      && event.operationInputDigest === audit.operationInputDigest)).toBe(true);
    expect(events[0]).toMatchObject({
      componentVersions: audit.componentVersions,
      inputRefs: audit.inputRefs,
      inputDigests: audit.inputDigests,
    });
    expect(JSON.stringify(events)).not.toMatch(/Alice|patient_name|canonical|payload|raw_text/i);
  });

  it("rejects a structurally incomplete publication without adding an unsafe completed event", async () => {
    database = await createIsolatedDatabase();
    const artifacts = new PostgresArtifactRepository(database.pool);
    const ledger = new PostgresRunLedger(database.pool, artifacts);
    const runId = "run-audit-completed";
    const inputFingerprint = fingerprint(runId);
    const run = await ledger.startOrResume({
      runId,
      inputFingerprint,
      pipelineVersion: "pipeline.v1",
      scenarioId: "scenario-audit",
      caseId: "case-audit",
      patientId: "patient-audit",
      landmarkId: "landmark-audit",
      objectiveId: "objective-audit",
      initialStage: "persisted",
      attemptId: "attempt-audit-completed",
    });
    const stageKey = "stage-audit-completed";
    const inputBindingDigest = fingerprint("binding-completed");
    const operationInputDigest = fingerprint("operation-completed");
    const terminalValue = { package_kind: "Recommendation", terminal_package_id: "terminal-audit" };
    const artifact = await artifacts.put({
      runId,
      attemptId: run.currentAttemptId!,
      executionEpoch: run.executionEpoch,
      artifactRef: "terminal_package/terminal-audit",
      refKind: "opaque",
      artifactKind: "terminal_package",
      schemaVersion: "terminal_package.v1",
      semanticDigest: digestCanonical(terminalValue),
      bindingDigest: fingerprint("terminal-binding"),
      canonicalText: canonicalJson(terminalValue),
      originStageKey: stageKey,
      outputSlot: "terminal_package",
      inputBindingDigest,
    });
    const audit = {
      runId,
      attemptId: run.currentAttemptId!,
      executionEpoch: run.executionEpoch,
      stage: "persisted",
      stageKey,
      inputBindingDigest,
      operationInputDigest,
      componentVersions: { pipeline: "pipeline.v1" },
      inputRefs: { terminal_package: artifact.artifactRef },
      inputDigests: { terminal_package: artifact.semanticDigest },
    };
    await ledger.appendStartedEvent(audit);
    await expect(ledger.finalizeStage({
      ...audit,
      inputFingerprint,
      technicalStatus: "completed",
      outputRefs: { terminal_package_ref: artifact.artifactRef },
      outputDigests: { terminal_package_digest: artifact.semanticDigest },
      publication: {
        artifactRef: artifact.artifactRef,
        artifactDigest: artifact.semanticDigest,
        artifactKind: artifact.artifactKind,
      },
    })).rejects.toMatchObject({ code: "PUBLICATION_INTEGRITY_ERROR" });
    const events = await ledger.listEvents(runId);
    expect(events.map((event) => event.transition)).toEqual(["started"]);
    expect(events.every((event) => event.stageKey === stageKey
      && event.inputBindingDigest === inputBindingDigest
      && event.operationInputDigest === operationInputDigest)).toBe(true);
    expect(JSON.stringify(events)).not.toMatch(/patient-audit|canonical|payload|raw_text/i);
  });
});
