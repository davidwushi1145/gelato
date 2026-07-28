import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  canonicalJson,
  digestCanonical,
  PostgresArtifactRepository,
  PostgresRunLedger,
} from "../../src/index.js";
import { executeReferenceScenario, type ReferenceScenarioInput } from "../../src/runtime/reference-scenario-harness.js";
import {
  createIsolatedDatabase,
  describePostgres,
  fingerprint,
  type IsolatedDatabase,
} from "../postgres/test-database.js";

const execFileAsync = promisify(execFile);

describePostgres("fresh Node and fresh pg Pool cold replay", () => {
  let database: IsolatedDatabase | undefined;

  afterEach(async () => {
    await database?.cleanup();
    database = undefined;
  });

  it("reopens persisted ledger/publication state, rejects corruption, and never publishes an orphan", async () => {
    database = await createIsolatedDatabase({ max: 4 });
    const artifacts = new PostgresArtifactRepository(database.pool);
    const ledger = new PostgresRunLedger(database.pool, artifacts);
    const input: ReferenceScenarioInput = {
      identity: { scenarioId: "scenario-fresh-process", caseId: "case-1", patientId: "patient-1", landmarkId: "landmark-1", objectiveId: "objective-1" },
      regionId: "us-east-reference",
      trustedTime: "2026-07-12T00:00:00.000Z",
      knowledgeAsOf: "2026-07-01T00:00:00.000Z",
      knowledgeFixtureProfile: "complete_structured",
      safetyFixtureProfile: "clear",
      patientStateOverlayRef: "patient_state_overlay/cold-replay/v1",
      technicalFaultProfile: "none",
      policyVersions: { reference_policy: "v1" },
      attemptId: "attempt-fresh-process-1",
    };
    const evidence = await executeReferenceScenario(database.pool, input);
    expect(evidence.outcome.kind).toBe("ClinicalTerminal");
    const runId = evidence.runId;
    const terminal = await ledger.resolvePublishedTerminal(runId);

    const moduleUrl = pathToFileURL(resolve(process.cwd(), "packages/gelato-agent-core/dist/src/index.js")).href;
    const script = `
      import { createAgentCorePool, PostgresArtifactRepository, PostgresRunLedger } from ${JSON.stringify(moduleUrl)};
      const pool = createAgentCorePool({
        connectionString: process.env.DATABASE_URL,
        options: '-c search_path=' + process.env.ONCOLOOP_TEST_SCHEMA,
        maxActiveRuns: 1,
        writeCapacity: 1,
        max: 2,
      });
      const artifacts = new PostgresArtifactRepository(pool);
      const ledger = new PostgresRunLedger(pool, artifacts);
      try {
        const run = await ledger.getRun(process.env.ONCOLOOP_TEST_RUN_ID);
        const events = await ledger.listEvents(process.env.ONCOLOOP_TEST_RUN_ID);
        if (process.env.ONCOLOOP_EXPECT_UNPUBLISHED === '1') {
          let code = 'none';
          try { await ledger.resolvePublishedTerminal(process.env.ONCOLOOP_TEST_RUN_ID); }
          catch (error) { code = error?.code ?? error?.message ?? 'unknown'; }
          process.stdout.write(JSON.stringify({ pid: process.pid, status: run?.executionStatus, terminalRef: run?.terminalArtifactRef ?? null, code, eventCount: events.length }));
        } else {
          const terminal = await ledger.resolvePublishedTerminal(process.env.ONCOLOOP_TEST_RUN_ID);
          process.stdout.write(JSON.stringify({ pid: process.pid, status: run?.executionStatus, terminalRef: terminal.artifactRef, digest: terminal.semanticDigest, eventCount: events.length }));
        }
      } finally { await pool.end(); }
    `;
    const execute = (targetRunId = runId, unpublished = false) => execFileAsync(
      process.execPath,
      ["--input-type=module", "--eval", script],
      {
        env: {
          PATH: process.env.PATH ?? "",
          DATABASE_URL: process.env.DATABASE_URL!,
          ONCOLOOP_TEST_SCHEMA: database!.schema,
          ONCOLOOP_TEST_RUN_ID: targetRunId,
          ONCOLOOP_EXPECT_UNPUBLISHED: unpublished ? "1" : "0",
        },
      },
    );

    const [first, second] = await Promise.all([execute(), execute()]);
    const clean = JSON.parse(first.stdout) as { pid: number; status: string; terminalRef: string; digest: string; eventCount: number };
    const replay = JSON.parse(second.stdout) as typeof clean;
    expect(replay.pid).not.toBe(clean.pid);
    expect(replay).toMatchObject({ status: "completed", terminalRef: terminal.artifactRef, digest: terminal.semanticDigest, eventCount: 34 });

    await database.pool.query(
      "UPDATE oncoloop_artifacts SET query_projection = jsonb_set(query_projection, '{package_kind}', to_jsonb('Abstention'::text)) WHERE artifact_ref = $1",
      [terminal.artifactRef],
    );
    await expect(execute()).rejects.toMatchObject({ stderr: expect.stringMatching(/ARTIFACT_INTEGRITY_ERROR/) });
    await database.pool.query("UPDATE oncoloop_artifacts SET query_projection = $2::jsonb WHERE artifact_ref = $1", [terminal.artifactRef, terminal.canonicalText]);

    await database.pool.query("UPDATE oncoloop_runs SET terminal_artifact_digest = $2 WHERE run_id = $1", [runId, fingerprint("forged-terminal-digest")]);
    await expect(execute()).rejects.toMatchObject({ stderr: expect.stringMatching(/PUBLICATION_INTEGRITY_ERROR/) });
    await database.pool.query("UPDATE oncoloop_runs SET terminal_artifact_digest = $2 WHERE run_id = $1", [runId, terminal.semanticDigest]);

    const orphanRunId = "run-orphan-no-publication";
    const orphan = await ledger.startOrResume({
      runId: orphanRunId,
      inputFingerprint: fingerprint(orphanRunId),
      pipelineVersion: "pipeline.v1",
      scenarioId: "scenario-orphan",
      caseId: "case-1",
      patientId: "patient-1",
      landmarkId: "landmark-1",
      objectiveId: "objective-1",
      initialStage: "terminal_package_built",
      attemptId: "attempt-orphan-1",
    });
    await artifacts.put({
      runId: orphanRunId,
      attemptId: orphan.currentAttemptId!,
      executionEpoch: orphan.executionEpoch,
      artifactRef: "terminal_package/orphan",
      refKind: "opaque",
      artifactKind: "terminal_package",
      schemaVersion: "terminal_package.v1",
      semanticDigest: digestCanonical({ package_kind: "Recommendation", orphan: true }),
      bindingDigest: fingerprint("orphan-binding"),
      canonicalText: canonicalJson({ package_kind: "Recommendation", orphan: true }),
      originStageKey: "stage-orphan",
      outputSlot: "terminal_package",
      inputBindingDigest: fingerprint("orphan-input"),
    });
    const orphanReplay = JSON.parse((await execute(orphanRunId, true)).stdout) as {
      status: string; terminalRef: null; code: string; eventCount: number;
    };
    expect(orphanReplay).toEqual(expect.objectContaining({ status: "running", terminalRef: null, code: "RUN_NOT_COMPLETED", eventCount: 0 }));
  }, 120_000);
});
