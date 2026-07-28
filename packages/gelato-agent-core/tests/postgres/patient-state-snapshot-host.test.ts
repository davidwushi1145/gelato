import { afterEach, expect, it } from "vitest";
import type {
  LockedPatientStateSnapshot,
  PatientStateSnapshotDraft,
  PatientStateToolResult,
  PatientStateValidationResult,
} from "@gelato/pi-patient-state";
import type { PlannerRunBindingV1 } from "@gelato/schemas";
import {
  createOncoLoopRuntime,
  patientStateDraftArtifactRef,
  patientStateLockedArtifactRef,
  patientStateValidationArtifactRef,
  PostgresExactArtifactFacade,
  PostgresPatientStateSnapshotHost,
  PostgresRunLedger,
  sha256Hex,
} from "../../src/index.js";
import { createIsolatedDatabase, describePostgres, fingerprint, type IsolatedDatabase } from "./test-database.js";

const evidenceBundle = {
  items: [
    { source_type: "case_event", citation: "case:p001/e001", text: "Allergy: no known drug allergies", policy_status: "model_safe" },
    { source_type: "case_event", citation: "case:p001/e002", text: "ECOG performance status 1", policy_status: "model_safe" },
    { source_type: "case_event", citation: "case:p001/e003", text: "Creatinine 0.9 renal lab available", policy_status: "model_safe" },
    { source_type: "case_event", citation: "case:p001/e004", text: "Medication list includes supportive antiemetic", policy_status: "model_safe" },
  ],
};

function exactJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describePostgres("PostgreSQL PatientState snapshot host", () => {
  let database: IsolatedDatabase | undefined;

  afterEach(async () => {
    await database?.cleanup();
    database = undefined;
  });

  it("persists exact draft, validation, and locked objects and restores public selectors after recreation", async () => {
    database = await createIsolatedDatabase();
    const ledger = new PostgresRunLedger(database.pool);
    const run = await ledger.startOrResume({
      runId: "run-patient-state-host",
      inputFingerprint: fingerprint("run-patient-state-host"),
      pipelineVersion: "v1",
      scenarioId: "s1",
      caseId: "c1",
      patientId: "p001",
      landmarkId: "T0",
      objectiveId: "o1",
      initialStage: "patient_state",
      attemptId: "attempt-patient-state-host-1",
    });
    const ownership = { runId: run.runId, attemptId: run.currentAttemptId!, executionEpoch: run.executionEpoch };
    const clock = { now: () => "2026-07-12T00:00:00.000Z" };
    const options = {
      pool: database.pool,
      clock,
      caseRelease: {
        releaseId: "release1",
        caseReleaseDigest: sha256Hex("release"),
        sourceFileDigests: { "cases.jsonl": sha256Hex("cases") },
      },
      caseStore: {
        async listCases() { return []; },
        async loadCase(caseId: string) { return { case_id: caseId, landmark_id: "T0", summary: "", timeline: [], semantic_features: [] }; },
        async getTimeline() { return []; },
        async getSemanticFeatures() { return []; },
      },
      persistenceContext: () => ownership,
      knowledgeKeys: { activeKeyId: "key-v1", keyVersion: "v1", lookupKey: "lookup-key-v1", getKey: () => "key" },
      knowledgeRuntimeContext: () => ({ deployment_id: "deployment1", run_id: run.runId, case_id: "c1", stage: "snapshot" as const, now: clock.now() }),
    };
    const runtime = createOncoLoopRuntime(options);

    const build = await runtime.tools.require("pi_patient_state.build_snapshot")
      .execute("call-build", { patient_id: "p001", landmark_time: "T0", evidence_bundle: evidenceBundle }) as PatientStateToolResult;
    const draft = build.details.state as PatientStateSnapshotDraft;
    const draftArtifact = await runtime.artifactRepository.requireByRef(patientStateDraftArtifactRef(draft));
    expect(draftArtifact.artifactKind).toBe("patient_state_draft");
    expect(JSON.parse(draftArtifact.canonicalText)).toEqual(exactJson(draft));

    const validate = await runtime.tools.require("pi_patient_state.validate_snapshot")
      .execute("call-validate", { snapshot: draft }) as PatientStateToolResult;
    const validation = validate.details.validation as PatientStateValidationResult;
    const validationArtifact = await runtime.artifactRepository.requireByRef(patientStateValidationArtifactRef(draft.snapshot_id, validation));
    expect(validationArtifact.artifactKind).toBe("patient_state_validation");
    expect(JSON.parse(validationArtifact.canonicalText)).toEqual(exactJson(validation));

    const lock = await runtime.tools.require("pi_patient_state.lock_snapshot")
      .execute("call-lock", { snapshot: draft, validation }) as PatientStateToolResult;
    const locked = lock.details.state as LockedPatientStateSnapshot;
    const lockedArtifact = await runtime.artifactRepository.requireByRef(patientStateLockedArtifactRef(draft.snapshot_id));
    expect(lockedArtifact.artifactKind).toBe("locked_snapshot");
    expect(JSON.parse(lockedArtifact.canonicalText)).toEqual(exactJson(locked));

    const host = new PostgresPatientStateSnapshotHost(
      database.pool,
      new PostgresExactArtifactFacade(runtime.artifactRepository, () => ownership),
    );
    expect(host.profile).toBe("durable_external");
    expect(await host.getLocked({})).toBeNull();
    expect(Object.isFrozen(await host.getLocked({ snapshot_id: draft.snapshot_id }))).toBe(true);
    expect(await host.listLocked("p001")).toEqual([locked]);
    await expect(host.putLocked({
      ...locked,
      snapshot_digest: `sha256:${fingerprint("mutated-locked")}`,
      state_version: "psv-mutated",
    })).rejects.toThrow("locked_snapshot_clinical_identity_invalid");

    const replayedLock = await runtime.tools.require("pi_patient_state.lock_snapshot")
      .execute("call-lock-replay", { snapshot: draft, validation }) as PatientStateToolResult;
    expect(replayedLock.details.state).toEqual(locked);

    const replayRun = await ledger.startOrResume({
      runId: "run-patient-state-host-replay",
      inputFingerprint: fingerprint("run-patient-state-host-replay"),
      pipelineVersion: "v1",
      scenarioId: "s1",
      caseId: "c1",
      patientId: "p001",
      landmarkId: "T0",
      objectiveId: "o1",
      initialStage: "patient_state",
      attemptId: "attempt-patient-state-host-replay-1",
    });
    const replayStageKey = "patient-state-locked-replay-stage";
    const replayHost = new PostgresPatientStateSnapshotHost(
      database.pool,
      new PostgresExactArtifactFacade(runtime.artifactRepository, () => ({
        runId: replayRun.runId,
        attemptId: replayRun.currentAttemptId!,
        executionEpoch: replayRun.executionEpoch,
        originStageKey: replayStageKey,
        inputBindingDigest: fingerprint("patient-state-locked-replay-input"),
      })),
    );
    await expect(replayHost.putLocked({
      ...locked,
      locked_at: "2026-07-13T00:00:00.000Z",
    })).resolves.toEqual(locked);
    expect(await runtime.artifactRepository.listStageOutputs(replayStageKey)).toMatchObject([{
      originStageKey: replayStageKey,
      outputSlot: "locked_snapshot",
      runId: replayRun.runId,
      artifactRef: patientStateLockedArtifactRef(locked.snapshot_id),
    }]);

    const recreated = createOncoLoopRuntime(options);
    const byId = await recreated.tools.require("pi_patient_state.get_locked_snapshot")
      .execute("call-get-id", { snapshot_id: draft.snapshot_id }) as PatientStateToolResult;
    const byPatient = await recreated.tools.require("pi_patient_state.get_locked_snapshot")
      .execute("call-get-patient", { patient_id: "p001", landmark_time: "T0" }) as PatientStateToolResult;
    expect(byId.details.state).toEqual(locked);
    expect(byPatient.details.state).toEqual(locked);
    (byId.details.state as LockedPatientStateSnapshot).review_flags.push("caller-mutation");
    const afterCallerMutation = await recreated.tools.require("pi_patient_state.get_locked_snapshot")
      .execute("call-get-after-mutation", { snapshot_id: draft.snapshot_id }) as PatientStateToolResult;
    expect(afterCallerMutation.details.state).toEqual(locked);
  });

  it("fails composed planner resolution closed when refs, semantic digests, or snapshot identity do not bind", async () => {
    database = await createIsolatedDatabase();
    const ledger = new PostgresRunLedger(database.pool);
    const run = await ledger.startOrResume({
      runId: "run-composed-negative",
      inputFingerprint: fingerprint("run-composed-negative"),
      pipelineVersion: "v1",
      scenarioId: "s1",
      caseId: "case-1",
      patientId: "patient-1",
      landmarkId: "landmark-1",
      objectiveId: "objective-1",
      initialStage: "patient_state",
      attemptId: "attempt-composed-negative-1",
    });
    const ownership = { runId: run.runId, attemptId: run.currentAttemptId!, executionEpoch: run.executionEpoch };
    const runtime = createOncoLoopRuntime({
      pool: database.pool,
      clock: { now: () => "2026-07-12T00:00:00.000Z" },
      caseRelease: {
        releaseId: "release1",
        caseReleaseDigest: sha256Hex("release-negative"),
        sourceFileDigests: { "cases.jsonl": sha256Hex("cases-negative") },
      },
      caseStore: {
        async listCases() { return []; },
        async loadCase(caseId: string) { return { case_id: caseId, landmark_id: "landmark-1", summary: "", timeline: [], semantic_features: [] }; },
        async getTimeline() { return []; },
        async getSemanticFeatures() { return []; },
      },
      persistenceContext: () => ownership,
      knowledgeKeys: { activeKeyId: "key-v1", keyVersion: "v1", lookupKey: "lookup-key-v1", getKey: () => "key" },
      knowledgeRuntimeContext: () => ({ deployment_id: "deployment1", run_id: run.runId, case_id: "case-1", stage: "snapshot" as const, now: "2026-07-12T00:00:00.000Z" }),
    });
    const build = await runtime.tools.require("pi_patient_state.build_snapshot")
      .execute("negative-build", { patient_id: "patient-1", landmark_time: "landmark-1", evidence_bundle: evidenceBundle }) as PatientStateToolResult;
    const draft = build.details.state as PatientStateSnapshotDraft;
    const validate = await runtime.tools.require("pi_patient_state.validate_snapshot")
      .execute("negative-validate", { snapshot: draft }) as PatientStateToolResult;
    const lock = await runtime.tools.require("pi_patient_state.lock_snapshot")
      .execute("negative-lock", { snapshot: draft, validation: validate.details.validation }) as PatientStateToolResult;
    const locked = lock.details.state as LockedPatientStateSnapshot;
    const binding: PlannerRunBindingV1 = {
      run_id: run.runId,
      case_id: "case-1",
      patient_id: "patient-1",
      snapshot_id: locked.snapshot_id,
      snapshot_digest: locked.snapshot_digest,
      evidence_bundle_id: `evidence_bundle_v1_${fingerprint("evidence-1").slice(0, 32)}`,
      evidence_bundle_digest: `sha256:${fingerprint("evidence-1")}`,
      objective_id: "objective-1",
      objective_type: "systemic_therapy",
      objective_digest: `sha256:${fingerprint("objective-1")}`,
      treatment_region: "US",
      practice_region: "US",
      patient_state_schema_version: "patient_state.v1",
      evidence_policy_version: "evidence_policy.v1",
    };
    const lockedSnapshotRef = patientStateLockedArtifactRef(locked.snapshot_id);
    const buildContext = runtime.tools.require("pi_intervention_planner.build_context");
    const cases = [
      {
        name: "missing ref",
        input: { locked_snapshot_ref: "locked_snapshot_ref_missing", evidence_bundle_ref: "evidence_bundle_ref_missing", binding },
        reason: "locked_snapshot_ref_unresolved",
      },
      {
        name: "semantic digest mismatch",
        input: {
          locked_snapshot_ref: lockedSnapshotRef,
          evidence_bundle_ref: "evidence_bundle_ref_missing",
          binding: { ...binding, snapshot_digest: `sha256:${fingerprint("snapshot-forged")}` },
        },
        reason: "artifact_facade_resolution_mismatch",
      },
      {
        name: "non-snapshot binding change reaches downstream resolver",
        input: {
          locked_snapshot_ref: lockedSnapshotRef,
          evidence_bundle_ref: "evidence_bundle_ref_missing",
          binding: { ...binding, objective_digest: `sha256:${fingerprint("objective-forged")}` },
        },
        reason: "evidence_bundle_ref_unresolved",
      },
      {
        name: "downstream resolver failure",
        input: { locked_snapshot_ref: lockedSnapshotRef, evidence_bundle_ref: "evidence_bundle_ref_missing", binding },
        reason: "evidence_bundle_ref_unresolved",
      },
    ];
    for (const scenario of cases) {
      const result = await buildContext.execute(`negative-${scenario.name}`, scenario.input) as { details: Record<string, unknown> };
      expect(result.details.status, scenario.name).toBe("failed");
      expect(result.details.reason, scenario.name).toBe(scenario.reason);
      expect(result.details).not.toHaveProperty("context");
      expect(result.details).not.toHaveProperty("planner_context_ref");
    }
  });
});
