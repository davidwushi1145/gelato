import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { SNAPSHOT_STAGE_CATALOG, type SnapshotCrashPoint, type SnapshotStage } from "../../src/index.js";
import type { AcceptanceExecutionComparison, AcceptanceExecutionEvidence } from "../../src/runtime/acceptance-evaluator.js";
import { REFERENCE_STAGE_OUTPUT_SLOTS } from "../../src/runtime/reference-scenario-harness.js";
import { createIsolatedDatabase } from "../postgres/test-database.js";

const execFileAsync = promisify(execFile);
const cli = resolve(process.cwd(), "packages/gelato-agent-core/dist/src/cli/reference-scenario.js");

export interface RecoveryCase {
  readonly family: "F1" | "F2" | "F3";
  readonly stage: SnapshotStage;
  readonly point: SnapshotCrashPoint;
  readonly operationIndex?: number;
  readonly outputSlot?: string;
}

export const RECOVERY_CASES: readonly RecoveryCase[] = Object.freeze([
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
export const EXPECTED_RECOVERY_CASE_COUNT = SNAPSHOT_STAGE_CATALOG.length * 2
  + Object.values(REFERENCE_STAGE_OUTPUT_SLOTS).reduce((count, slots) => count + slots.length, 0);

export interface RecoveryChildResult {
  readonly pid: number;
  readonly crashed?: boolean;
  readonly kind?: string;
  readonly packageKind?: string;
  readonly executionEpoch?: number;
  readonly eventCount?: number;
  readonly startedCount?: number;
  readonly terminalCount?: number;
  readonly terminalCanonicalText?: string;
  readonly terminalDigest?: string;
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

export interface RecoveryMatrixCaseEvidence {
  readonly id: string;
  readonly recoveryCase: RecoveryCase;
  readonly baseline: RecoveryChildResult;
  readonly crashed: RecoveryChildResult;
  readonly resumed: readonly [RecoveryChildResult, RecoveryChildResult];
  readonly orphanPublicationCount: number;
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

export async function runRecoveryChild(schema: string, attemptId: string, fault?: RecoveryCase): Promise<RecoveryChildResult> {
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
      maxBuffer: 4 * 1024 * 1024,
    });
    return JSON.parse(result.stdout) as RecoveryChildResult;
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    if (failure.code === 86 && failure.stdout !== undefined) return JSON.parse(failure.stdout) as RecoveryChildResult;
    throw new Error(`reference_child_failed:${failure.stderr ?? String(error)}`);
  }
}

function exactExecution(input: RecoveryChildResult, id: string): AcceptanceExecutionEvidence {
  const required = [
    input.terminalRef, input.packageKind, input.terminalArtifactKind, input.terminalCanonicalText, input.terminalDigest,
    input.terminalBindingDigest, input.terminalExactStorageDigest, input.lineageCanonicalText,
  ];
  if (required.some((value) => typeof value !== "string" || value.length === 0)) throw new Error(`recovery_exact_evidence_missing:${id}`);
  return Object.freeze({
    id,
    terminalRef: input.terminalRef!,
    packageKind: input.packageKind!,
    artifactKind: input.terminalArtifactKind!,
    canonicalText: input.terminalCanonicalText!,
    semanticDigest: input.terminalDigest!,
    bindingDigest: input.terminalBindingDigest!,
    exactStorageDigest: input.terminalExactStorageDigest!,
    lineageCanonicalText: input.lineageCanonicalText!,
  });
}

function sameExact(left: RecoveryChildResult, right: RecoveryChildResult): boolean {
  const keys: Array<keyof RecoveryChildResult> = [
    "kind", "packageKind", "eventCount", "startedCount", "terminalCount", "terminalCanonicalText", "terminalDigest",
    "terminalRef", "terminalArtifactKind", "terminalBindingDigest", "terminalExactStorageDigest", "publishedRef",
    "publishedDigest", "publishedKind", "lineageCanonicalText", "lineageDigest",
  ];
  return keys.every((key) => left[key] === right[key]);
}

export async function runFullRecoveryMatrix(): Promise<readonly RecoveryMatrixCaseEvidence[]> {
  if (RECOVERY_CASES.length !== EXPECTED_RECOVERY_CASE_COUNT) throw new Error("recovery_case_count_invalid");
  const baselineDatabase = await createIsolatedDatabase();
  let baseline: RecoveryChildResult;
  try {
    baseline = await runRecoveryChild(baselineDatabase.schema, "attempt-clean-baseline");
    exactExecution(baseline, "baseline");
  } finally {
    await baselineDatabase.cleanup();
  }
  const results: RecoveryMatrixCaseEvidence[] = [];
  for (const [index, recoveryCase] of RECOVERY_CASES.entries()) {
    const database = await createIsolatedDatabase({ max: 6 });
    try {
      const crashed = await runRecoveryChild(database.schema, `attempt-crash-${index}`, recoveryCase);
      if (crashed.crashed !== true) throw new Error(`recovery_crash_missing:${index}`);
      const legitimateCompletedPublication = recoveryCase.family === "F3" && recoveryCase.stage === "persisted";
      const before = await database.pool.query<{
        execution_status: string;
        terminal_artifact_ref: string | null;
        terminal_artifact_digest: string | null;
        terminal_artifact_kind: string | null;
      }>("SELECT execution_status, terminal_artifact_ref, terminal_artifact_digest, terminal_artifact_kind FROM oncoloop_runs");
      const row = before.rows[0]!;
      const hasPublication = row.terminal_artifact_ref !== null || row.terminal_artifact_digest !== null || row.terminal_artifact_kind !== null;
      if (hasPublication !== legitimateCompletedPublication) throw new Error(`recovery_orphan_publication:${index}`);
      const resumed = await Promise.all([
        runRecoveryChild(database.schema, `attempt-resume-${index}-a`),
        runRecoveryChild(database.schema, `attempt-resume-${index}-b`),
      ]) as [RecoveryChildResult, RecoveryChildResult];
      if (resumed[0].pid === crashed.pid || resumed[1].pid === crashed.pid || resumed[0].pid === resumed[1].pid) {
        throw new Error(`recovery_fresh_process_invalid:${index}`);
      }
      if (!sameExact(baseline, resumed[0]) || !sameExact(baseline, resumed[1])) throw new Error(`recovery_exact_mismatch:${index}`);
      const expectedEpoch = legitimateCompletedPublication ? 1 : 2;
      if (resumed.some((entry) => entry.executionEpoch !== expectedEpoch)) throw new Error(`recovery_epoch_invalid:${index}`);
      const after = await database.pool.query<{ run_count: number; publication_count: number }>(`
        SELECT (SELECT count(*)::int FROM oncoloop_runs) AS run_count,
          (SELECT count(*)::int FROM oncoloop_runs WHERE terminal_artifact_ref IS NOT NULL
            AND terminal_artifact_digest IS NOT NULL AND terminal_artifact_kind IS NOT NULL) AS publication_count`);
      const orphanPublicationCount = after.rows[0]!.run_count === 1 && after.rows[0]!.publication_count === 1 ? 0 : 1;
      if (orphanPublicationCount !== 0) throw new Error(`recovery_post_resume_publication_invalid:${index}`);
      results.push(Object.freeze({
        id: `${recoveryCase.family}/${recoveryCase.stage}/${recoveryCase.outputSlot ?? "-"}`,
        recoveryCase,
        baseline,
        crashed,
        resumed: Object.freeze(resumed) as unknown as readonly [RecoveryChildResult, RecoveryChildResult],
        orphanPublicationCount,
      }));
    } finally {
      await database.cleanup();
    }
  }
  return Object.freeze(results);
}

export function recoveryAcceptanceComparisons(
  evidence: readonly RecoveryMatrixCaseEvidence[],
): readonly AcceptanceExecutionComparison[] {
  return Object.freeze(evidence.map((entry) => Object.freeze({
    id: entry.id,
    baseline: exactExecution(entry.baseline, `${entry.id}/baseline`),
    observed: exactExecution(entry.resumed[0], `${entry.id}/resumed`),
    orphanPublicationCount: entry.orphanPublicationCount,
  })));
}
