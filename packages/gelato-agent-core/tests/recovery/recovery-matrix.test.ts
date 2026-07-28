import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import {
  SNAPSHOT_STAGE_CATALOG,
  SNAPSHOT_STAGES,
  type SnapshotCrashPoint,
  type SnapshotStage,
} from "../../src/index.js";
import { createIsolatedDatabase, describePostgres } from "../postgres/test-database.js";
import { REFERENCE_STAGE_OUTPUT_SLOTS } from "../../src/runtime/reference-scenario-harness.js";

const execFileAsync = promisify(execFile);
const cli = resolve(process.cwd(), "packages/gelato-agent-core/dist/src/cli/reference-scenario.js");

interface RecoveryCase {
  readonly family: "F1" | "F2" | "F3";
  readonly stage: SnapshotStage;
  readonly point: SnapshotCrashPoint;
  readonly operationIndex?: number;
  readonly outputSlot?: string;
}

const cases: readonly RecoveryCase[] = Object.freeze([
  ...SNAPSHOT_STAGE_CATALOG.map((definition) => ({ family: "F1" as const, stage: definition.stage, point: "after_started" as const })),
  ...SNAPSHOT_STAGE_CATALOG.flatMap((definition) => REFERENCE_STAGE_OUTPUT_SLOTS[definition.stage].map(({ operationIndex, outputSlot }) => ({
    family: "F2" as const,
    stage: definition.stage,
    point: "after_durable_output" as const,
    operationIndex,
    outputSlot,
  }))),
  ...SNAPSHOT_STAGE_CATALOG.map((definition) => ({ family: "F3" as const, stage: definition.stage, point: "after_stage_finalized" as const })),
]);
const expectedF1Count = SNAPSHOT_STAGE_CATALOG.length;
const expectedF2Count = Object.values(REFERENCE_STAGE_OUTPUT_SLOTS)
  .reduce((count, slots) => count + slots.length, 0);
const expectedF3Count = SNAPSHOT_STAGE_CATALOG.length;
const expectedRecoveryCount = expectedF1Count + expectedF2Count + expectedF3Count;

interface ChildResult {
  readonly pid: number;
  readonly crashed?: boolean;
  readonly kind?: string;
  readonly outcome?: { packageKind?: string };
  readonly executionEpoch?: number;
  readonly eventCount?: number;
  readonly startedCount?: number;
  readonly terminalCount?: number;
  readonly terminalCanonicalText?: string;
  readonly terminalDigest?: string;
  readonly packageKind?: string;
  readonly terminalRef?: string;
  readonly terminalArtifactKind?: string;
  readonly terminalBindingDigest?: string;
  readonly terminalExactStorageDigest?: string;
  readonly publishedRef?: string | null;
  readonly publishedDigest?: string | null;
  readonly publishedKind?: string | null;
  readonly lineageCanonicalText?: string;
  readonly lineageDigest?: string;
}

function scenarioInput(attemptId: string) {
  return {
    identity: {
      scenarioId: "scenario-recovery-matrix",
      caseId: "case-recovery-matrix",
      patientId: "patient-recovery-matrix",
      landmarkId: "landmark-recovery-matrix",
      objectiveId: "objective-recovery-matrix",
    },
    regionId: "us-east-reference",
    trustedTime: "2026-07-12T00:00:00.000Z",
    knowledgeAsOf: "2026-07-01T00:00:00.000Z",
    knowledgeFixtureProfile: "complete_structured" as const,
    safetyFixtureProfile: "clear" as const,
    patientStateOverlayRef: "patient_state_overlay/recovery-matrix/v1",
    technicalFaultProfile: "none" as const,
    policyVersions: { reference_policy: "v1" },
    attemptId,
  };
}

async function child(
  schema: string,
  attemptId: string,
  fault?: RecoveryCase,
): Promise<ChildResult> {
  const input = {
    scenario: scenarioInput(attemptId),
    ...(fault === undefined ? {} : { fault: { stage: fault.stage, point: fault.point, operationIndex: fault.operationIndex, outputSlot: fault.outputSlot } }),
  };
  try {
    const result = await execFileAsync(process.execPath, [cli], {
      env: {
        PATH: process.env.PATH ?? "",
        DATABASE_URL: process.env.DATABASE_URL!,
        ONCOLOOP_TEST_SCHEMA: schema,
        ONCOLOOP_REFERENCE_INPUT: JSON.stringify(input),
      },
      maxBuffer: 1024 * 1024,
    });
    return JSON.parse(result.stdout) as ChildResult;
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    if (failure.code === 86 && failure.stdout !== undefined) return JSON.parse(failure.stdout) as ChildResult;
    throw new Error(`reference_child_failed:${failure.stderr ?? String(error)}`);
  }
}

describePostgres("full fresh-process PostgreSQL recovery matrix", () => {
  it("executes every catalog-derived recovery window with exact terminal equivalence and no orphan publication", async () => {
    expect(cases.filter((entry) => entry.family === "F1")).toHaveLength(expectedF1Count);
    expect(cases.filter((entry) => entry.family === "F2")).toHaveLength(expectedF2Count);
    expect(cases.filter((entry) => entry.family === "F3")).toHaveLength(expectedF3Count);
    expect(cases).toHaveLength(expectedRecoveryCount);
    expect(new Set(cases.map((entry) => `${entry.family}:${entry.stage}:${entry.outputSlot ?? "-"}`))).toHaveLength(expectedRecoveryCount);

    const baselineDatabase = await createIsolatedDatabase();
    let baseline: ChildResult;
    try {
      baseline = await child(baselineDatabase.schema, "attempt-clean-baseline");
      expect(baseline).toMatchObject({
        kind: "ClinicalTerminal",
        packageKind: "Recommendation",
        terminalArtifactKind: "terminal_package",
        publishedKind: "terminal_package",
        startedCount: 17,
        terminalCount: 17,
      });
      expect(baseline.terminalRef).toBe(baseline.publishedRef);
      expect(baseline.terminalDigest).toBe(baseline.publishedDigest);
      expect(baseline.terminalBindingDigest).toMatch(/^[0-9a-f]{64}$/);
      expect(baseline.terminalExactStorageDigest).toMatch(/^[0-9a-f]{64}$/);
      expect(baseline.lineageDigest).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await baselineDatabase.cleanup();
    }

    let equivalent = 0;
    for (const [index, recoveryCase] of cases.entries()) {
      const database = await createIsolatedDatabase({ max: 6 });
      try {
        const crashed = await child(database.schema, `attempt-crash-${index}`, recoveryCase);
        expect(crashed.crashed).toBe(true);
        const beforeResume = await database.pool.query<{
          execution_status: string;
          terminal_artifact_ref: string | null;
          terminal_artifact_digest: string | null;
          terminal_artifact_kind: string | null;
        }>("SELECT execution_status, terminal_artifact_ref, terminal_artifact_digest, terminal_artifact_kind FROM oncoloop_runs");
        const row = beforeResume.rows[0]!;
        if (recoveryCase.family === "F2" && recoveryCase.stage === "safety_reviewed"
          && (recoveryCase.outputSlot === "safety_feedback" || recoveryCase.outputSlot === "safety_review")) {
          const durableSafetyOutputs = await database.pool.query<{ output_slot: string }>(
            "SELECT output_slot FROM oncoloop_stage_artifact_outputs ORDER BY created_at, output_slot",
          );
          expect(durableSafetyOutputs.rows.map((entry) => entry.output_slot).filter((slot) => slot.startsWith("safety_")))
            .toEqual(recoveryCase.outputSlot === "safety_feedback"
              ? ["safety_feedback"]
              : ["safety_feedback", "safety_review"]);
        }
        if (recoveryCase.family === "F2" && recoveryCase.stage === "terminal_package_built"
          && recoveryCase.outputSlot === "terminal_package") {
          const durableTerminalOutputs = await database.pool.query<{ output_slot: string }>(
            "SELECT output_slot FROM oncoloop_stage_artifact_outputs WHERE output_slot = 'terminal_package'",
          );
          expect(durableTerminalOutputs.rows.map((entry) => entry.output_slot)).toEqual(["terminal_package"]);
          expect(row).toMatchObject({
            execution_status: "running",
            terminal_artifact_ref: null,
            terminal_artifact_digest: null,
            terminal_artifact_kind: null,
          });
        }
        const legitimateCompletedPublication = recoveryCase.family === "F3" && recoveryCase.stage === "persisted";
        expect(row.terminal_artifact_ref === null).toBe(!legitimateCompletedPublication);
        expect(row.execution_status === "completed").toBe(legitimateCompletedPublication);
        if (legitimateCompletedPublication) {
          expect(row).toMatchObject({
            terminal_artifact_ref: baseline.publishedRef,
            terminal_artifact_digest: baseline.publishedDigest,
            terminal_artifact_kind: baseline.publishedKind,
          });
        } else {
          expect(row.terminal_artifact_digest).toBeNull();
          expect(row.terminal_artifact_kind).toBeNull();
        }

        const resumedResults = await Promise.all([
          child(database.schema, `attempt-resume-${index}-a`),
          child(database.schema, `attempt-resume-${index}-b`),
        ]);
        for (const resumed of resumedResults) {
          expect(resumed.pid).not.toBe(crashed.pid);
          expect(resumed).toMatchObject({
            kind: "ClinicalTerminal",
            packageKind: baseline.packageKind,
            terminalRef: baseline.terminalRef,
            terminalArtifactKind: baseline.terminalArtifactKind,
            startedCount: 17,
            terminalCount: 17,
            eventCount: 34,
            terminalCanonicalText: baseline.terminalCanonicalText,
            terminalDigest: baseline.terminalDigest,
            terminalBindingDigest: baseline.terminalBindingDigest,
            terminalExactStorageDigest: baseline.terminalExactStorageDigest,
            publishedRef: baseline.publishedRef,
            publishedDigest: baseline.publishedDigest,
            publishedKind: baseline.publishedKind,
            lineageCanonicalText: baseline.lineageCanonicalText,
            lineageDigest: baseline.lineageDigest,
          });
        }
        expect(resumedResults[0]!.pid).not.toBe(resumedResults[1]!.pid);
        expect(new Set(resumedResults.map((entry) => entry.executionEpoch)))
          .toEqual(new Set([legitimateCompletedPublication ? 1 : 2]));
        const afterResume = await database.pool.query<{
          execution_status: string;
          terminal_artifact_ref: string | null;
          terminal_artifact_digest: string | null;
          terminal_artifact_kind: string | null;
          run_count: number;
        }>(`SELECT execution_status, terminal_artifact_ref, terminal_artifact_digest, terminal_artifact_kind,
          (SELECT count(*)::int FROM oncoloop_runs) AS run_count FROM oncoloop_runs`);
        expect(afterResume.rows).toHaveLength(1);
        expect(afterResume.rows[0]).toMatchObject({
          execution_status: "completed",
          terminal_artifact_ref: baseline.publishedRef,
          terminal_artifact_digest: baseline.publishedDigest,
          terminal_artifact_kind: baseline.publishedKind,
          run_count: 1,
        });
        equivalent += 1;
      } finally {
        await database.cleanup();
      }
    }
    expect(equivalent).toBe(expectedRecoveryCount);
    process.stdout.write(`\nRECOVERY_MATRIX_PASS F1=${expectedF1Count} F2=${expectedF2Count} F3=${expectedF3Count} EQUIVALENT=${equivalent}/${expectedRecoveryCount}\n`);
  }, 600_000);
});
