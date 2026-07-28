import { Pool } from "pg";
import { executeReferenceScenario, type ReferenceScenarioInput } from "../runtime/reference-scenario-harness.js";
import { SnapshotCrashInjectionError, type SnapshotCrashPoint } from "../orchestrator/stage-executor.js";
import type { SnapshotStage } from "../orchestrator/stage-machine.js";
import {
  PATIENT_STATE_REPLAY_PROJECTION_VERSION,
  projectPatientStateReplay,
  type PatientStateReplayArtifactKind,
} from "../adapters/patient-state-host.js";
import { canonicalJson, digestCanonical, type JsonValue } from "../runtime/canonical-identity.js";
import { projectCandidateRevisionCallForReplay } from "../runtime/reference-replay-projection.js";

interface CliInput {
  readonly scenario: ReferenceScenarioInput;
  readonly fault?: Readonly<{
    stage: SnapshotStage;
    point: SnapshotCrashPoint;
    operationIndex?: number;
    outputSlot?: string;
  }>;
}

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) throw new Error(`reference_cli_env_missing:${name}`);
  return value;
}

function requiredGelato(currentName: string, legacyName: string): string {
  const current = process.env[currentName];
  if (current !== undefined && current.length > 0) return current;
  const legacy = process.env[legacyName];
  if (legacy !== undefined && legacy.length > 0) {
    process.emitWarning(`${legacyName} is deprecated; use ${currentName}.`, { code: "GELATO_LEGACY_ENV" });
    return legacy;
  }
  throw new Error(`reference_cli_env_missing:${currentName}`);
}

const PATIENT_STATE_STAGE_KINDS: Readonly<Partial<Record<SnapshotStage, PatientStateReplayArtifactKind>>> = Object.freeze({
  patient_state_draft_ready: "draft",
  patient_state_validated: "validation",
  patient_state_locked: "locked",
});

function object(value: unknown, code: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(code);
  return value as Record<string, unknown>;
}

function patientStatePackageCallProjection(
  stage: SnapshotStage,
  value: unknown,
): JsonValue {
  const kind = PATIENT_STATE_STAGE_KINDS[stage];
  if (kind === undefined) return value as JsonValue;
  const call = object(value, "reference_lineage_package_call_invalid");
  const field = kind === "validation" ? "validation" : "state";
  const toolDetails = object(call.tool_details, "reference_lineage_tool_details_invalid");
  return {
    schema_version: PATIENT_STATE_REPLAY_PROJECTION_VERSION,
    stage,
    operation: call.operation as JsonValue,
    status: toolDetails.status as JsonValue,
    value: projectPatientStateReplay(kind, toolDetails[field]).value as JsonValue,
  };
}

function replayLineageValue(stage: SnapshotStage, artifactKind: string, value: JsonValue): JsonValue {
  if (stage === "candidate_revised" && artifactKind === "package_tool_call") {
    return projectCandidateRevisionCallForReplay(value);
  }
  const kind = PATIENT_STATE_STAGE_KINDS[stage];
  if (kind !== undefined && artifactKind === "package_tool_call") return patientStatePackageCallProjection(stage, value);
  if (kind !== undefined) return projectPatientStateReplay(kind, value).value as JsonValue;
  return value;
}

function replayLineageArtifact(stage: SnapshotStage, artifact: {
  readonly artifactKind: string;
  readonly queryProjection: JsonValue;
}): Readonly<{ canonicalText: string; semanticDigest: string }> {
  const value = replayLineageValue(stage, artifact.artifactKind, artifact.queryProjection);
  return Object.freeze({ canonicalText: canonicalJson(value), semanticDigest: digestCanonical(value) });
}

const input = JSON.parse(requiredGelato("GELATO_REFERENCE_INPUT", "ONCOLOOP_REFERENCE_INPUT")) as CliInput;
const pool = new Pool({
  connectionString: required("DATABASE_URL"),
  options: `-c search_path=${requiredGelato("GELATO_TEST_SCHEMA", "ONCOLOOP_TEST_SCHEMA")}`,
  max: 4,
});
let injected = false;
try {
  const evidence = await executeReferenceScenario(pool, input.scenario, input.fault === undefined ? undefined : (fault) => {
    if (!injected && fault.stage === input.fault!.stage && fault.point === input.fault!.point
      && (input.fault!.operationIndex === undefined || fault.operationIndex === input.fault!.operationIndex)) {
      if (input.fault!.outputSlot !== undefined && fault.outputSlot !== input.fault!.outputSlot) return;
      injected = true;
      throw new Error("reference_cli_crash");
    }
  });
  const outcome = evidence.outcome;
  const terminal = outcome.kind === "ClinicalTerminal"
    ? evidence.artifacts.find((artifact) => artifact.artifactRef === outcome.terminalPackageRef)
    : undefined;
  const stageOutputs = (await Promise.all(evidence.events
    .filter((event) => event.transition === "started" && event.stageKey !== undefined)
    .map((event) => evidence.runtime.artifactRepository.listStageOutputs(event.stageKey!)))).flat();
  const stageByKey = new Map<string, SnapshotStage>(evidence.events
    .filter((event): event is typeof event & { stageKey: string } => event.stageKey !== undefined)
    .map((event) => [event.stageKey, event.stage as SnapshotStage]));
  const patientReplayByRef = new Map<string, { ref: string; digest: string }>();
  for (const output of stageOutputs) {
    const stage = stageByKey.get(output.originStageKey);
    if (stage === undefined || PATIENT_STATE_STAGE_KINDS[stage] === undefined) continue;
    const replay = replayLineageArtifact(stage, output.artifact);
    const retainLockedIdentity = output.artifact.artifactKind === "locked_snapshot";
    patientReplayByRef.set(output.artifactRef, {
      ref: retainLockedIdentity ? output.artifactRef
        : `${PATIENT_STATE_REPLAY_PROJECTION_VERSION}/${stage}/${output.outputSlot}/${replay.semanticDigest.replace("sha256:", "")}`,
      digest: retainLockedIdentity ? output.artifact.semanticDigest : replay.semanticDigest,
    });
  }
  const normalizeRefs = (value: unknown): Record<string, unknown> => Object.fromEntries(
    Object.entries(object(value, "reference_lineage_refs_invalid")).map(([key, ref]) => [
      key,
      typeof ref === "string" ? patientReplayByRef.get(ref)?.ref ?? ref : ref,
    ]),
  );
  const normalizeDigests = (refsValue: unknown, digestsValue: unknown): Record<string, unknown> => {
    const refs = object(refsValue, "reference_lineage_digest_refs_invalid");
    return Object.fromEntries(Object.entries(object(digestsValue, "reference_lineage_digests_invalid")).map(([key, digest]) => {
      const ref = refs[key.endsWith("_digest") ? `${key.slice(0, -"_digest".length)}_ref` : key];
      return [key, typeof ref === "string" ? patientReplayByRef.get(ref)?.digest ?? digest : digest];
    }));
  };
  const lineage = {
    events: evidence.events.map((event) => {
      const patientStateReplay = PATIENT_STATE_STAGE_KINDS[event.stage as SnapshotStage] !== undefined;
      const outputDigests = event.stage === "knowledge_context_issued"
        || event.stage === "candidate_revised"
        ? Object.fromEntries(Object.entries(object(event.outputDigests, "reference_lineage_output_digests_invalid"))
          .filter(([key]) => key !== "checkpoint_digest"))
        : event.outputDigests;
      return {
        sequence: event.sequence,
        stage: event.stage,
        stageKey: patientStateReplay ? digestCanonical({
          projection: PATIENT_STATE_REPLAY_PROJECTION_VERSION,
          stage: event.stage,
          input_refs: normalizeRefs(event.inputRefs),
          input_digests: normalizeDigests(event.inputRefs, event.inputDigests),
        }) : event.stageKey ?? null,
        transition: event.transition,
        technicalStatus: event.technicalStatus ?? null,
        inputBindingDigest: patientStateReplay ? digestCanonical({
          input_refs: normalizeRefs(event.inputRefs),
          input_digests: normalizeDigests(event.inputRefs, event.inputDigests),
        }) : event.inputBindingDigest ?? null,
        operationInputDigest: event.operationInputDigest ?? null,
        componentVersions: event.componentVersions,
        inputRefs: patientStateReplay ? normalizeRefs(event.inputRefs) : event.inputRefs,
        inputDigests: patientStateReplay ? normalizeDigests(event.inputRefs, event.inputDigests) : event.inputDigests,
        outputRefs: patientStateReplay ? normalizeRefs(event.outputRefs) : event.outputRefs,
        outputDigests: patientStateReplay ? normalizeDigests(event.outputRefs, event.outputDigests) : outputDigests,
        decisionCode: event.decisionCode ?? null,
        errorCode: event.errorCode ?? null,
      };
    }),
    outputs: stageOutputs.map((output) => {
      const stage = stageByKey.get(output.originStageKey);
      if (stage === undefined) throw new Error("reference_lineage_stage_missing");
      const patientStateReplay = PATIENT_STATE_STAGE_KINDS[stage] !== undefined;
      const replay = replayLineageArtifact(stage, output.artifact);
      const replayRef = patientStateReplay ? patientReplayByRef.get(output.artifactRef)!.ref : output.artifactRef;
      const replayBindingDigest = patientStateReplay ? digestCanonical({
        projection: PATIENT_STATE_REPLAY_PROJECTION_VERSION,
        stage,
        output_slot: output.outputSlot,
        projected_value_digest: replay.semanticDigest,
      }) : output.artifact.bindingDigest;
      const replayInputBindingDigest = patientStateReplay ? digestCanonical({
        projection: PATIENT_STATE_REPLAY_PROJECTION_VERSION,
        stage,
        binding: "reviewed_input_binding",
      }) : output.inputBindingDigest;
      return {
        originStageKey: patientStateReplay ? digestCanonical({
          projection: PATIENT_STATE_REPLAY_PROJECTION_VERSION,
          stage,
        }) : output.originStageKey,
        outputSlot: output.outputSlot,
        artifactRef: replayRef,
        expectedKind: output.expectedKind,
        expectedDigest: replay.semanticDigest,
        expectedBindingDigest: replayBindingDigest,
        inputBindingDigest: replayInputBindingDigest,
        artifact: {
          ref: replayRef,
          kind: output.artifact.artifactKind,
          schemaVersion: output.artifact.schemaVersion,
          semanticDigest: replay.semanticDigest,
          bindingDigest: replayBindingDigest,
          exactStorageDigest: replay.semanticDigest,
          canonicalText: replay.canonicalText,
        },
      };
    }),
  } as unknown as JsonValue;
  const lineageCanonicalText = canonicalJson(lineage);
  process.stdout.write(JSON.stringify({
    pid: process.pid,
    kind: evidence.outcome.kind,
    outcome: evidence.outcome,
    runId: evidence.runId,
    executionEpoch: evidence.run.executionEpoch,
    calls: evidence.calls,
    eventCount: evidence.events.length,
    startedCount: evidence.events.filter((event) => event.transition === "started").length,
    terminalCount: evidence.events.filter((event) => event.transition !== "started").length,
    terminalCanonicalText: terminal?.canonicalText ?? null,
    terminalDigest: terminal?.semanticDigest ?? null,
    packageKind: outcome.kind === "ClinicalTerminal" ? outcome.packageKind : null,
    terminalRef: terminal?.artifactRef ?? null,
    terminalArtifactKind: terminal?.artifactKind ?? null,
    terminalBindingDigest: terminal?.bindingDigest ?? null,
    terminalExactStorageDigest: terminal?.exactStorageDigest ?? null,
    publishedRef: evidence.run.terminalArtifactRef ?? null,
    publishedDigest: evidence.run.terminalArtifactDigest ?? null,
    publishedKind: evidence.run.terminalArtifactKind ?? null,
    lineageCanonicalText,
    lineageDigest: digestCanonical(lineage),
  }));
} catch (error) {
  if (error instanceof SnapshotCrashInjectionError) {
    process.stdout.write(JSON.stringify({
      pid: process.pid,
      crashed: true,
      point: error.injection.point,
      stage: error.injection.stage,
      operationIndex: error.injection.operationIndex ?? null,
    }));
    process.exitCode = 86;
  } else {
    throw error;
  }
} finally {
  await pool.end();
}
