import {
  canonicalJson,
  deriveInputBindingDigest,
  deriveStageKey,
  digestCanonical,
  normalizeStageBindings,
  type JsonValue,
  type StageInputBinding,
} from "../runtime/canonical-identity.js";
import { PersistenceError } from "../runtime/errors.js";
import type {
  FinalizeStageInput,
  RunRecord,
  StageResult,
  TerminalPublication,
  TerminalTechnicalStatus,
} from "../runtime/run-ledger.js";
import { assertSnapshotStageDefinition, type SnapshotStageDefinition } from "./stage-catalog.js";
import { isClinicalTerminalKind } from "./outcomes.js";
import type { SnapshotStage } from "./stage-machine.js";

export interface SnapshotCheckpoint {
  readonly identities: Readonly<Record<string, string>>;
  readonly refs: Readonly<Record<string, string>>;
  readonly digests: Readonly<Record<string, string>>;
  readonly versions: Readonly<Record<string, string>>;
  readonly decisions: Readonly<Record<string, string | boolean | number>>;
}

export interface PreparedSnapshotStage {
  readonly inputBindings: readonly StageInputBinding[];
  readonly operationInput: JsonValue;
}

export interface SnapshotStageInvocation {
  readonly rawResult: unknown;
  readonly checkpoint: SnapshotCheckpoint;
  readonly publication?: TerminalPublication;
}

export interface SnapshotStageContext {
  readonly run: RunRecord;
  readonly stage: SnapshotStage;
  readonly checkpoints: ReadonlyMap<SnapshotStage, SnapshotCheckpoint>;
  readonly stageKey?: string;
  readonly callId?: string;
  readonly retryIndex?: number;
  readonly operation?: string;
  readonly operationIndex?: number;
  readonly operationCount?: number;
}

export interface SnapshotStageHandler {
  readonly recoverInPersistenceContext?: boolean;
  prepare(context: SnapshotStageContext): PreparedSnapshotStage | Promise<PreparedSnapshotStage>;
  recover?(
    context: SnapshotStageContext,
    prepared: PreparedSnapshotStage,
  ): SnapshotStageInvocation | undefined | Promise<SnapshotStageInvocation | undefined>;
  /** Re-resolves and revalidates every durable output immediately before the
   * ledger commits the stage. Production artifact-backed handlers implement
   * this so restored, partially-filled, and fresh paths share the same final
   * trust gate. */
  validateDurableOutputsBeforeFinalize?(
    context: SnapshotStageContext,
    prepared: PreparedSnapshotStage,
  ): void | Promise<void>;
  invoke(context: SnapshotStageContext, prepared: PreparedSnapshotStage): SnapshotStageInvocation | Promise<SnapshotStageInvocation>;
}

export type SnapshotCrashPoint = "after_started" | "after_durable_output" | "after_stage_finalized";

export interface SnapshotCrashInjection {
  readonly point: SnapshotCrashPoint;
  readonly runId: string;
  readonly stage: SnapshotStage;
  readonly stageKey: string;
  readonly executionEpoch: number;
  readonly operation?: string;
  readonly operationIndex?: number;
  readonly operationCount?: number;
  readonly outputSlot?: string;
  readonly terminalPackagePrepublication: boolean;
}

export class SnapshotCrashInjectionError extends Error {
  readonly injection: SnapshotCrashInjection;

  constructor(injection: SnapshotCrashInjection, cause?: unknown) {
    super(`snapshot_crash_injected:${injection.point}:${injection.stage}`, { cause });
    this.name = "SnapshotCrashInjectionError";
    this.injection = injection;
  }
}

export type SnapshotFaultInjector = (injection: SnapshotCrashInjection) => void | Promise<void>;

export interface SnapshotStageLedger {
  appendStartedEvent(input: {
    runId: string;
    attemptId: string;
    executionEpoch: number;
    stage: string;
    stageKey: string;
    inputBindingDigest: string;
    operationInputDigest: string;
    componentVersions?: JsonValue;
    inputRefs: JsonValue;
    inputDigests: JsonValue;
  }): Promise<unknown>;
  getStageResult(stageKey: string): Promise<StageResult | undefined>;
  finalizeStage(input: FinalizeStageInput): Promise<RunRecord>;
}

export interface SnapshotStageExecutionOptions {
  readonly definition: SnapshotStageDefinition;
  readonly handler: SnapshotStageHandler;
  readonly context: SnapshotStageContext;
  readonly inputFingerprint: string;
  readonly pipelineVersion: string;
  readonly policyVersions: Readonly<Record<string, string>>;
  readonly promptVersions: Readonly<Record<string, string>>;
  readonly toolVersions: Readonly<Record<string, string>>;
  readonly ledger: SnapshotStageLedger;
  readonly maxAttempts?: 1 | 2;
  readonly nextStage?: SnapshotStage;
  readonly faultInjector?: SnapshotFaultInjector;
  readonly assertRunOwnership?: () => Promise<void>;
  readonly runInPersistenceContext?: <T>(input: {
    readonly runId: string;
    readonly attemptId: string;
    readonly executionEpoch: number;
    readonly originStageKey: string;
    readonly inputBindingDigest: string;
    readonly afterDurableOutput?: (outputSlot: string) => void | Promise<void>;
    readonly beforeDurableOutput?: (outputSlot: string) => void | Promise<void>;
  }, operation: () => Promise<T>) => Promise<T>;
}

async function injectFault(
  injector: SnapshotFaultInjector | undefined,
  injection: SnapshotCrashInjection,
): Promise<void> {
  if (injector === undefined) return;
  try {
    await injector(injection);
  } catch (error) {
    if (error instanceof SnapshotCrashInjectionError) throw error;
    throw new SnapshotCrashInjectionError(injection, error);
  }
}

export interface ExecutedSnapshotStage {
  readonly run: RunRecord;
  readonly checkpoint?: SnapshotCheckpoint;
  readonly stageKey: string;
  readonly technicalStatus: TerminalTechnicalStatus;
  readonly errorCode?: string;
}

export interface PreparedSnapshotStageExecution {
  readonly prepared: PreparedSnapshotStage;
  readonly bindings: readonly StageInputBinding[];
  readonly inputBindingDigest: string;
  readonly operationInputDigest: string;
  readonly auditVersions: Readonly<Record<string, string>>;
  readonly stageKey: string;
  readonly replay?: StageResult;
  readonly attemptId?: string;
  readonly callId: string;
}

export interface SnapshotTechnicalFailure {
  readonly status: Exclude<TerminalTechnicalStatus, "completed">;
  readonly code: string;
  readonly retryable: boolean;
  readonly retryCount: number;
}

const SAFE_DIGEST = /^(?:sha256:)?[0-9a-f]{64}$/;
const SAFE_CODE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const SAFE_REF = /^(?![A-Za-z][A-Za-z0-9+.-]*:\/\/)[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;

const CHECKPOINT_IDENTITIES = new Set([
  "run_id", "scenario_id", "case_id", "patient_id", "landmark_id", "objective_id", "snapshot_id", "validation_id",
  "evidence_bundle_id", "candidate_package_id", "source_candidate_package_id", "current_candidate_package_id",
  "safety_review_id", "final_verification_id", "terminal_package_id",
]);
const CHECKPOINT_REFS = new Set([
  "checkpoint_ref", "semantic_release_ref", "preflight_ref", "case_release_ref", "case_ref", "timeline_ref",
  "semantic_features_ref", "objective_ref", "knowledge_registry_ref", "governed_knowledge_ref", "evidence_bundle_ref",
  "patient_state_draft_ref", "patient_state_validation_ref", "locked_snapshot_ref", "planner_context_ref",
  "source_candidate_ref", "safety_feedback_ref", "safety_review_ref", "current_candidate_ref",
  "final_verification_ref", "terminal_package_ref",
]);
const CHECKPOINT_DIGESTS = new Set([
  "checkpoint_digest", "semantic_release_digest", "preflight_digest", "case_release_digest", "case_digest", "timeline_digest",
  "semantic_features_digest", "objective_digest", "knowledge_registry_digest", "knowledge_context_digest", "evidence_bundle_digest",
  "patient_state_draft_digest", "patient_state_validation_digest", "locked_snapshot_digest", "planner_context_digest",
  "source_candidate_digest", "safety_feedback_digest", "safety_review_digest", "current_candidate_digest",
  "final_verification_digest", "terminal_package_digest",
]);
const CHECKPOINT_VERSIONS = new Set([
  "schema", "schema_version", "pipeline_version", "policy_version", "prompt_version", "tool_version",
  "safety_policy_version", "state_version",
]);
const TECHNICAL_DECISIONS = new Set(["passed", "blocked", "failed", "unavailable"]);
const CLINICAL_DECISIONS = new Set(["allow", "allow_display", "warn", "require_review", "require_revision", "block", "abstain"]);
const CHECKPOINT_DECISIONS = new Set([
  "status", "decision", "package_kind", "revision_round", "display_allowed", "terminate_before_final_verifier", "critical", "retryable",
]);

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${label}_expected_object`);
  return value as Record<string, unknown>;
}

function stringRecord(
  value: unknown,
  label: string,
  allowed: ReadonlySet<string>,
  pattern: RegExp,
): Readonly<Record<string, string>> {
  const source = record(value, label);
  for (const [key, entry] of Object.entries(source)) {
    if (!allowed.has(key) || typeof entry !== "string" || !pattern.test(entry)) throw new Error(`${label}_invalid`);
  }
  return Object.freeze({ ...source } as Record<string, string>);
}

function decisionRecord(value: unknown): Readonly<Record<string, string | boolean | number>> {
  const source = record(value, "checkpoint_decisions");
  for (const [key, entry] of Object.entries(source)) {
    if (!CHECKPOINT_DECISIONS.has(key)) throw new Error("checkpoint_decisions_invalid");
    if (key === "revision_round" && entry !== 0 && entry !== 1) throw new Error("checkpoint_decisions_invalid");
    if (["display_allowed", "terminate_before_final_verifier", "critical", "retryable"].includes(key) && typeof entry !== "boolean") throw new Error("checkpoint_decisions_invalid");
    if (key === "package_kind" && !isClinicalTerminalKind(entry)) throw new Error("checkpoint_decisions_invalid");
    if (key === "status" && (typeof entry !== "string" || !TECHNICAL_DECISIONS.has(entry))) throw new Error("checkpoint_decisions_invalid");
    if (key === "decision" && (typeof entry !== "string" || !CLINICAL_DECISIONS.has(entry))) throw new Error("checkpoint_decisions_invalid");
  }
  return Object.freeze({ ...source } as Record<string, string | boolean | number>);
}

export function validateSnapshotCheckpoint(value: unknown): SnapshotCheckpoint {
  const source = record(value, "checkpoint");
  const allowed = new Set(["identities", "refs", "digests", "versions", "decisions"]);
  if (Object.keys(source).some((key) => !allowed.has(key))) throw new Error("checkpoint_contains_unapproved_field");
  const checkpoint = Object.freeze({
    identities: stringRecord(source.identities ?? {}, "checkpoint_identities", CHECKPOINT_IDENTITIES, SAFE_CODE),
    refs: stringRecord(source.refs ?? {}, "checkpoint_refs", CHECKPOINT_REFS, SAFE_REF),
    digests: stringRecord(source.digests ?? {}, "checkpoint_digests", CHECKPOINT_DIGESTS, SAFE_DIGEST),
    versions: stringRecord(source.versions ?? {}, "checkpoint_versions", CHECKPOINT_VERSIONS, SAFE_CODE),
    decisions: decisionRecord(source.decisions ?? {}),
  });
  if (Object.keys(checkpoint.refs).length === 0 || Object.keys(checkpoint.digests).length === 0) {
    throw new Error("checkpoint_ref_digest_required");
  }
  return checkpoint;
}

function assertRoles(definition: SnapshotStageDefinition, bindings: readonly StageInputBinding[]): readonly StageInputBinding[] {
  const normalized = normalizeStageBindings(bindings);
  const actual = normalized.map((binding) => binding.role).sort();
  const expected = [...definition.requiredInputRoles].sort();
  if (actual.length !== expected.length || actual.some((role, index) => role !== expected[index])) {
    throw new Error(`snapshot_stage_input_roles_invalid:${definition.stage}`);
  }
  return normalized;
}

function detailsCode(result: unknown, stage: SnapshotStage, status: string): string {
  try {
    const code = record(record(result, "tool_result").details, "tool_result_details").code;
    if (typeof code === "string" && SAFE_CODE.test(code)) return code;
  } catch {
    // The status adapter owns malformed-envelope handling; never retain raw text here.
  }
  return `${stage.toUpperCase()}_${status.toUpperCase()}`;
}

function retryableReasonCode(result: unknown, allowlist: readonly string[]): string | undefined {
  if (allowlist.length === 0) return undefined;
  try {
    const reasonCodes = record(record(result, "tool_result").details, "tool_result_details").reason_codes;
    return Array.isArray(reasonCodes)
      ? reasonCodes.find((code): code is string => typeof code === "string"
        && SAFE_CODE.test(code)
        && allowlist.includes(code))
      : undefined;
  } catch {
    return undefined;
  }
}

function thrownTerminal(error: unknown): { status: Exclude<TerminalTechnicalStatus, "completed">; code: string; retryable: boolean } {
  if (error instanceof PersistenceError) {
    let status: Exclude<TerminalTechnicalStatus, "completed">;
    if (error.code === "DATABASE_UNAVAILABLE") {
      status = "unavailable";
    } else if (error.code.includes("INTEGRITY") || error.code.includes("IDEMPOTENCY") || error.code === "INVALID_ARGUMENT") {
      status = "blocked";
    } else {
      status = "failed";
    }
    return { status, code: error.code, retryable: error.retryable };
  }
  return { status: "failed", code: "STAGE_EXECUTION_ERROR", retryable: false };
}

function assertLineage(
  stage: SnapshotStage,
  prepared: PreparedSnapshotStage,
  checkpoint: SnapshotCheckpoint,
  prior: ReadonlyMap<SnapshotStage, SnapshotCheckpoint>,
  rawResult: unknown,
): void {
  const input = new Map(prepared.inputBindings.map((binding) => [binding.role, binding]));
  const equal = (role: string, refKey: string, digestKey: string): void => {
    const binding = input.get(role);
    if (binding === undefined || checkpoint.refs[refKey] !== binding.ref || checkpoint.digests[digestKey] !== binding.digest) {
      throw new Error(`snapshot_lineage_mismatch:${stage}:${role}`);
    }
  };
  const priorEqual = (priorStage: SnapshotStage, role: string, refKey: string, digestKey: string): void => {
    const binding = input.get(role);
    const priorCheckpoint = prior.get(priorStage);
    if (binding === undefined || priorCheckpoint === undefined
      || binding.ref !== priorCheckpoint.refs[refKey] || binding.digest !== priorCheckpoint.digests[digestKey]) {
      throw new Error(`snapshot_prior_lineage_mismatch:${stage}:${role}`);
    }
  };
  if (stage === "candidate_ranked") equal("source_candidate", "source_candidate_ref", "source_candidate_digest");
  if (stage === "safety_reviewed") {
    equal("source_candidate", "source_candidate_ref", "source_candidate_digest");
    if (!checkpoint.refs.safety_feedback_ref || !checkpoint.refs.safety_review_ref
      || !checkpoint.digests.safety_feedback_digest || !checkpoint.digests.safety_review_digest) {
      throw new Error("snapshot_safety_handoff_incomplete");
    }
    const body = record(record(rawResult, "tool_result").details, "tool_result_details");
    if (body.safety_feedback_ref !== checkpoint.refs.safety_feedback_ref
      || body.safety_review_ref !== checkpoint.refs.safety_review_ref) throw new Error("snapshot_safety_handoff_ref_mismatch");
  }
  if (stage === "candidate_revised") {
    equal("source_candidate", "source_candidate_ref", "source_candidate_digest");
    if (!checkpoint.refs.current_candidate_ref || !checkpoint.digests.current_candidate_digest
      || checkpoint.decisions.revision_round !== 1) throw new Error("snapshot_revision_lineage_invalid");
  }
  if (stage === "candidate_ranked" || stage === "safety_reviewed" || stage === "candidate_revised") {
    priorEqual("candidate_package_ready", "source_candidate", "source_candidate_ref", "source_candidate_digest");
  }
  if (stage === "candidate_revised") priorEqual("safety_reviewed", "safety_feedback", "safety_feedback_ref", "safety_feedback_digest");
  if (stage === "final_verified") {
    if (!checkpoint.refs.final_verification_ref || !checkpoint.digests.final_verification_digest) throw new Error("snapshot_final_verification_ref_required");
    equal("current_candidate", "current_candidate_ref", "current_candidate_digest");
    priorEqual("candidate_revised", "current_candidate", "current_candidate_ref", "current_candidate_digest");
    const source = prior.get("candidate_package_ready");
    if (source === undefined || checkpoint.refs.source_candidate_ref !== source.refs.source_candidate_ref
      || checkpoint.digests.source_candidate_digest !== source.digests.source_candidate_digest) {
      throw new Error("snapshot_final_source_lineage_invalid");
    }
    priorEqual("patient_state_locked", "locked_snapshot", "locked_snapshot_ref", "locked_snapshot_digest");
    priorEqual("evidence_bundle_ready", "evidence_bundle", "evidence_bundle_ref", "evidence_bundle_digest");
    priorEqual("safety_reviewed", "safety_feedback", "safety_feedback_ref", "safety_feedback_digest");
    priorEqual("safety_reviewed", "safety_review", "safety_review_ref", "safety_review_digest");
  }
  if (stage === "terminal_package_built") {
    if (!checkpoint.refs.terminal_package_ref || !checkpoint.digests.terminal_package_digest
      || !isClinicalTerminalKind(checkpoint.decisions.package_kind)) throw new Error("snapshot_terminal_package_invalid");
  }
}

export function deriveStageCallId(stageKey: string, operationRole: string): string {
  return `${stageKey}:${operationRole}`;
}

export async function prepareSnapshotStageExecution(
  options: SnapshotStageExecutionOptions,
): Promise<PreparedSnapshotStageExecution> {
  assertSnapshotStageDefinition(options.definition);
  if ((options.handler.recover === undefined) !== (options.handler.validateDurableOutputsBeforeFinalize === undefined)) {
    throw new Error("snapshot_recovery_final_validation_required");
  }
  const prepared = await options.handler.prepare(options.context);
  const bindings = assertRoles(options.definition, prepared.inputBindings);
  const inputBindingDigest = deriveInputBindingDigest(bindings);
  const operationInputDigest = digestCanonical(prepared.operationInput);
  const auditVersions = {
    pipeline: options.pipelineVersion,
    ...Object.fromEntries(Object.entries(options.policyVersions).map(([key, value]) => [`policy.${key}`, value])),
    ...Object.fromEntries(Object.entries(options.promptVersions).map(([key, value]) => [`prompt.${key}`, value])),
    ...Object.fromEntries(Object.entries(options.toolVersions).map(([key, value]) => [`tool.${key}`, value])),
  };
  const stageKey = deriveStageKey({
    runId: options.context.run.runId,
    stage: options.definition.stage,
    inputBindings: bindings,
    operationInputDigest,
    inputFingerprint: options.inputFingerprint,
    pipelineVersion: options.pipelineVersion,
    policyVersions: options.policyVersions,
    promptVersions: options.promptVersions,
    toolVersions: options.toolVersions,
  });
  const replay = await options.ledger.getStageResult(stageKey);
  return {
    prepared,
    bindings,
    inputBindingDigest,
    operationInputDigest,
    auditVersions,
    stageKey,
    replay,
    attemptId: options.context.run.currentAttemptId,
    callId: deriveStageCallId(stageKey, options.definition.operationRole),
  };
}

export async function finalizePreparedSnapshotStageFailure(
  options: SnapshotStageExecutionOptions,
  metadata: PreparedSnapshotStageExecution,
  failure: SnapshotTechnicalFailure,
): Promise<ExecutedSnapshotStage> {
  if (metadata.replay !== undefined) throw new PersistenceError("STAGE_IDEMPOTENCY_CONFLICT");
  if (metadata.attemptId === undefined) throw new PersistenceError("STALE_EXECUTION_EPOCH");
  await options.assertRunOwnership?.();
  await options.ledger.appendStartedEvent({
    runId: options.context.run.runId,
    attemptId: metadata.attemptId,
    executionEpoch: options.context.run.executionEpoch,
    stage: options.definition.stage,
    stageKey: metadata.stageKey,
    inputBindingDigest: metadata.inputBindingDigest,
    operationInputDigest: metadata.operationInputDigest,
    componentVersions: metadata.auditVersions,
    inputRefs: Object.fromEntries(metadata.bindings.map((binding) => [binding.role, binding.ref])),
    inputDigests: Object.fromEntries(metadata.bindings.map((binding) => [binding.role, binding.digest])),
  });
  await injectFault(options.faultInjector, {
    point: "after_started",
    runId: options.context.run.runId,
    stage: options.definition.stage,
    stageKey: metadata.stageKey,
    executionEpoch: options.context.run.executionEpoch,
    terminalPackagePrepublication: false,
  });
  await options.assertRunOwnership?.();
  const run = await options.ledger.finalizeStage({
    runId: options.context.run.runId,
    attemptId: metadata.attemptId,
    executionEpoch: options.context.run.executionEpoch,
    stageKey: metadata.stageKey,
    stage: options.definition.stage,
    inputFingerprint: options.inputFingerprint,
    inputBindingDigest: metadata.inputBindingDigest,
    operationInputDigest: metadata.operationInputDigest,
    technicalStatus: failure.status,
    safeOutputs: { error_code: failure.code },
    inputRefs: Object.fromEntries(metadata.bindings.map((binding) => [binding.role, binding.ref])),
    inputDigests: Object.fromEntries(metadata.bindings.map((binding) => [binding.role, binding.digest])),
    componentVersions: metadata.auditVersions,
    errorCode: failure.code,
    retryCount: failure.retryCount,
    retryable: failure.retryable,
    durationMs: 0,
  });
  await injectFault(options.faultInjector, {
    point: "after_stage_finalized",
    runId: options.context.run.runId,
    stage: options.definition.stage,
    stageKey: metadata.stageKey,
    executionEpoch: options.context.run.executionEpoch,
    terminalPackagePrepublication: false,
  });
  return { run, stageKey: metadata.stageKey, technicalStatus: failure.status, errorCode: failure.code };
}

export async function executeSnapshotStage(options: SnapshotStageExecutionOptions): Promise<ExecutedSnapshotStage> {
  const maxAttempts = options.maxAttempts ?? 2;
  const metadata = await prepareSnapshotStageExecution(options);
  const {
    prepared,
    bindings,
    inputBindingDigest,
    operationInputDigest,
    auditVersions,
    stageKey,
    replay,
  } = metadata;
  if (replay !== undefined) {
    if (replay.runId !== options.context.run.runId || replay.stage !== options.definition.stage
      || replay.inputFingerprint !== options.inputFingerprint || replay.inputBindingDigest !== inputBindingDigest
      || replay.operationInputDigest !== operationInputDigest || replay.executionEpoch <= 0
      || replay.executionEpoch > options.context.run.executionEpoch) throw new PersistenceError("STAGE_IDEMPOTENCY_CONFLICT");
    if (replay.technicalStatus === "completed") {
      if (options.handler.recover === undefined || options.handler.validateDurableOutputsBeforeFinalize === undefined
        || options.runInPersistenceContext === undefined || options.context.run.currentAttemptId === undefined) {
        throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
      }
      const replayContext: SnapshotStageContext = {
        ...options.context,
        run: { ...options.context.run, executionEpoch: replay.executionEpoch },
        stageKey,
        callId: deriveStageCallId(stageKey, options.definition.operationRole),
        retryIndex: replay.retryCount,
      };
      try {
        const invocation = await options.runInPersistenceContext({
          runId: options.context.run.runId,
          attemptId: options.context.run.currentAttemptId,
          executionEpoch: options.context.run.executionEpoch,
          originStageKey: stageKey,
          inputBindingDigest,
        }, () => Promise.resolve(options.handler.recover!(replayContext, prepared)));
        if (invocation === undefined) throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
        const adapted = options.definition.statusAdapter(invocation.rawResult);
        if (adapted.technicalStatus !== "passed"
          && !(options.definition.stage === "safety_reviewed" && adapted.continuableSafetyBlock)) {
          throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
        }
        const checkpoint = validateSnapshotCheckpoint(invocation.checkpoint);
        assertLineage(options.definition.stage, prepared, checkpoint, options.context.checkpoints, invocation.rawResult);
        if ((options.definition.stage === "persisted") !== (invocation.publication !== undefined)) {
          throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
        }
        await options.handler.validateDurableOutputsBeforeFinalize(replayContext, prepared);
        if (canonicalJson(checkpoint as unknown as JsonValue) !== canonicalJson(replay.safeOutputs)
          || canonicalJson(checkpoint.refs as unknown as JsonValue) !== canonicalJson(replay.outputRefs)
          || canonicalJson(checkpoint.digests as unknown as JsonValue) !== canonicalJson(replay.outputDigests)) {
          throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
        }
        return {
          run: options.context.run,
          checkpoint,
          stageKey,
          technicalStatus: replay.technicalStatus,
        };
      } catch (error) {
        if (error instanceof PersistenceError) throw error;
        throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR", { cause: error });
      }
    }
    return {
      run: options.context.run,
      stageKey,
      technicalStatus: replay.technicalStatus,
      errorCode: replay.errorCode,
    };
  }

  const attemptId = metadata.attemptId;
  if (attemptId === undefined) throw new PersistenceError("STALE_EXECUTION_EPOCH");
  const callId = metadata.callId;
  await options.assertRunOwnership?.();
  await options.ledger.appendStartedEvent({
    runId: options.context.run.runId,
    attemptId,
    executionEpoch: options.context.run.executionEpoch,
    stage: options.definition.stage,
    stageKey,
    inputBindingDigest,
    operationInputDigest,
    componentVersions: auditVersions,
    inputRefs: Object.fromEntries(bindings.map((binding) => [binding.role, binding.ref])),
    inputDigests: Object.fromEntries(bindings.map((binding) => [binding.role, binding.digest])),
  });
  const stageStartedAt = performance.now();
  await injectFault(options.faultInjector, {
    point: "after_started",
    runId: options.context.run.runId,
    stage: options.definition.stage,
    stageKey,
    executionEpoch: options.context.run.executionEpoch,
    terminalPackagePrepublication: false,
  });

  const finalizeSuccessfulInvocation = async (
    invocation: SnapshotStageInvocation,
    retryIndex: number,
  ): Promise<ExecutedSnapshotStage> => {
    const checkpoint = validateSnapshotCheckpoint(invocation.checkpoint);
    assertLineage(options.definition.stage, prepared, checkpoint, options.context.checkpoints, invocation.rawResult);
    if (options.definition.stage === "persisted" && invocation.publication === undefined) throw new Error("snapshot_publication_required");
    if (options.definition.stage !== "persisted" && invocation.publication !== undefined) throw new Error("snapshot_publication_stage_invalid");
    await options.assertRunOwnership?.();
    await options.handler.validateDurableOutputsBeforeFinalize?.({
      ...options.context,
      stageKey,
      callId,
      retryIndex,
    }, prepared);
    await options.assertRunOwnership?.();
    const run = await options.ledger.finalizeStage({
      runId: options.context.run.runId,
      attemptId,
      executionEpoch: options.context.run.executionEpoch,
      stageKey,
      stage: options.definition.stage,
      inputFingerprint: options.inputFingerprint,
      inputBindingDigest,
      operationInputDigest,
      technicalStatus: "completed",
      safeOutputs: checkpoint as unknown as JsonValue,
      inputRefs: Object.fromEntries(bindings.map((binding) => [binding.role, binding.ref])),
      inputDigests: Object.fromEntries(bindings.map((binding) => [binding.role, binding.digest])),
      outputRefs: checkpoint.refs,
      outputDigests: checkpoint.digests,
      componentVersions: auditVersions,
      decisionCode: typeof checkpoint.decisions.decision === "string" ? checkpoint.decisions.decision : undefined,
      retryCount: retryIndex,
      retryable: false,
      durationMs: Math.max(0, Math.round(performance.now() - stageStartedAt)),
      nextStage: options.nextStage,
      publication: invocation.publication,
    });
    await injectFault(options.faultInjector, {
      point: "after_stage_finalized",
      runId: options.context.run.runId,
      stage: options.definition.stage,
      stageKey,
      executionEpoch: options.context.run.executionEpoch,
      terminalPackagePrepublication: false,
    });
    return { run, checkpoint, stageKey, technicalStatus: "completed" };
  };

  await options.assertRunOwnership?.();
  const recover = () => Promise.resolve(options.handler.recover?.({
      ...options.context,
      stageKey,
      callId,
    }, prepared));
  const adopted = options.handler.recover === undefined
    ? undefined
    : options.handler.recoverInPersistenceContext !== true || options.runInPersistenceContext === undefined
      ? await recover()
      : await options.runInPersistenceContext({
        runId: options.context.run.runId,
        attemptId,
        executionEpoch: options.context.run.executionEpoch,
        originStageKey: stageKey,
        inputBindingDigest,
      }, recover);
  if (adopted !== undefined) {
    const adapted = options.definition.statusAdapter(adopted.rawResult);
    if (adapted.technicalStatus !== "passed"
      && !(options.definition.stage === "safety_reviewed" && adapted.continuableSafetyBlock)) {
      throw new PersistenceError("ORPHAN_OUTPUT_INVALID");
    }
    return finalizeSuccessfulInvocation(adopted, 0);
  }

  let terminal: { status: Exclude<TerminalTechnicalStatus, "completed">; code: string; retryable: boolean } | undefined;
  let retryCount = 0;
  for (let retryIndex = 0; retryIndex < maxAttempts; retryIndex += 1) {
    retryCount = retryIndex;
    try {
      if (options.runInPersistenceContext === undefined) throw new Error("snapshot_persistence_context_required");
      let invocation: SnapshotStageInvocation | undefined;
      for (let operationIndex = 0; operationIndex < options.definition.operations.length; operationIndex += 1) {
        const operation = options.definition.operations[operationIndex]!;
        await options.assertRunOwnership?.();
        const invoke = () => Promise.resolve(options.handler.invoke({
          ...options.context,
          stageKey,
          callId,
          retryIndex,
          operation,
          operationIndex,
          operationCount: options.definition.operations.length,
        }, prepared));
        let observedDurableOutput = false;
        let pendingDurableFault: SnapshotCrashInjectionError | undefined;
        try {
          invocation = await options.runInPersistenceContext({
          runId: options.context.run.runId,
          attemptId,
          executionEpoch: options.context.run.executionEpoch,
          originStageKey: stageKey,
          inputBindingDigest,
          beforeDurableOutput: () => {
            if (pendingDurableFault !== undefined) throw new Error("snapshot_durable_output_fault_signal");
          },
          afterDurableOutput: async (outputSlot) => {
            observedDurableOutput = true;
            try {
              await injectFault(options.faultInjector, {
                point: "after_durable_output",
                runId: options.context.run.runId,
                stage: options.definition.stage,
                stageKey,
                executionEpoch: options.context.run.executionEpoch,
                operation,
                operationIndex,
                operationCount: options.definition.operations.length,
                outputSlot,
                terminalPackagePrepublication: options.definition.stage === "terminal_package_built",
              });
            } catch (error) {
              if (error instanceof SnapshotCrashInjectionError) pendingDurableFault = error;
              throw new Error("snapshot_durable_output_fault_signal");
            }
          },
          }, invoke);
        } catch (error) {
          if (pendingDurableFault !== undefined) throw pendingDurableFault;
          throw error;
        }
        if (pendingDurableFault !== undefined) throw pendingDurableFault;
        await options.assertRunOwnership?.();
        if (!observedDurableOutput) await injectFault(options.faultInjector, {
          point: "after_durable_output",
          runId: options.context.run.runId,
          stage: options.definition.stage,
          stageKey,
          executionEpoch: options.context.run.executionEpoch,
          operation,
          operationIndex,
          operationCount: options.definition.operations.length,
          outputSlot: `operation_${operationIndex}`,
          terminalPackagePrepublication: options.definition.stage === "terminal_package_built",
        });
        const intermediate = options.definition.statusAdapter(invocation.rawResult);
        const operationPassed = intermediate.technicalStatus === "passed"
          || (options.definition.stage === "safety_reviewed" && intermediate.continuableSafetyBlock);
        if (!operationPassed) break;
        if (operationIndex < options.definition.operations.length - 1 && invocation.publication !== undefined) {
          throw new Error("snapshot_publication_operation_invalid");
        }
      }
      if (invocation === undefined) throw new Error("snapshot_stage_operation_missing");
      const adapted = options.definition.statusAdapter(invocation.rawResult);
      if (adapted.technicalStatus === "passed" || (options.definition.stage === "safety_reviewed" && adapted.continuableSafetyBlock)) {
        return await finalizeSuccessfulInvocation(invocation, retryIndex);
      }
      const status = adapted.technicalStatus;
      const code = detailsCode(invocation.rawResult, options.definition.stage, status);
      const retryableByCode = options.definition.retryableUnavailableCodes.includes(code);
      const matchedReasonCode = retryableReasonCode(invocation.rawResult, options.definition.retryableUnavailableReasonCodes);
      terminal = {
        status,
        code: status === "unavailable" && !retryableByCode && matchedReasonCode !== undefined ? matchedReasonCode : code,
        retryable: status === "unavailable" && (retryableByCode || matchedReasonCode !== undefined),
      };
    } catch (error) {
      if (error instanceof SnapshotCrashInjectionError) throw error;
      terminal = thrownTerminal(error);
    }
    if (!terminal.retryable || retryIndex === maxAttempts - 1) break;
  }
  if (terminal === undefined) throw new Error("snapshot_stage_terminal_missing");
  await options.assertRunOwnership?.();
  const run = await options.ledger.finalizeStage({
    runId: options.context.run.runId,
    attemptId,
    executionEpoch: options.context.run.executionEpoch,
    stageKey,
    stage: options.definition.stage,
    inputFingerprint: options.inputFingerprint,
    inputBindingDigest,
    operationInputDigest,
    technicalStatus: terminal.status,
    safeOutputs: { error_code: terminal.code },
    inputRefs: Object.fromEntries(bindings.map((binding) => [binding.role, binding.ref])),
    inputDigests: Object.fromEntries(bindings.map((binding) => [binding.role, binding.digest])),
    componentVersions: auditVersions,
    errorCode: terminal.code,
    retryCount,
    retryable: terminal.retryable,
    durationMs: Math.max(0, Math.round(performance.now() - stageStartedAt)),
  });
  await injectFault(options.faultInjector, {
    point: "after_stage_finalized",
    runId: options.context.run.runId,
    stage: options.definition.stage,
    stageKey,
    executionEpoch: options.context.run.executionEpoch,
    terminalPackagePrepublication: false,
  });
  return { run, stageKey, technicalStatus: terminal.status, errorCode: terminal.code };
}
