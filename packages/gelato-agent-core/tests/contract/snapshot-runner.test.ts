import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  AutonomousToolGateway,
  deriveStageCallId,
  digestCanonical,
  executeOneSnapshotStage,
  runSnapshot,
  SNAPSHOT_STAGES,
  SNAPSHOT_STAGE_CATALOG,
  SNAPSHOT_SUCCESSFUL_OPERATION_ORDER,
  SnapshotPersistenceContextController,
  SnapshotCrashInjectionError,
  SnapshotStagePrerequisiteError,
  type FinalizeStageInput,
  type ImmutableArtifact,
  type RunRecord,
  type SnapshotCheckpoint,
  type SnapshotOutcome,
  type SnapshotRunSpec,
  type SnapshotStage,
  type SnapshotStageContext,
  type SnapshotStageHandler,
  type StageResult,
  type StartOrResumeRunInput,
} from "../../src/index.js";

type Injected = {
  readonly stage: SnapshotStage;
  readonly status: "passed" | "blocked" | "failed" | "unavailable";
  readonly code?: string;
  readonly reasonCodes?: readonly string[];
  readonly malformedSafety?: boolean;
  readonly rawSafetyFeedbackRef?: string;
  readonly rawSafetyReviewRef?: string;
  readonly finalCurrentRef?: string;
  readonly finalCurrentDigest?: string;
};

interface InvocationLog {
  readonly calls: string[];
  readonly callIds: string[];
  readonly bindings: Map<SnapshotStage, Map<string, string>>;
  readonly persistence: Array<{
    readonly runId: string;
    readonly attemptId: string;
    readonly executionEpoch: number;
    readonly originStageKey: string;
    readonly inputBindingDigest: string;
  }>;
}

class MemoryLedger {
  run?: RunRecord;
  readonly results = new Map<string, StageResult>();
  readonly events: string[] = [];
  publication?: ImmutableArtifact;

  async getRun() { return this.run; }
  async startOrResume(input: StartOrResumeRunInput) {
    if (this.run) {
      if (this.run.currentAttemptId === input.attemptId) return this.run;
      return this.run = {
        ...this.run,
        currentAttemptId: input.attemptId,
        executionEpoch: this.run.executionEpoch + 1,
      };
    }
    const now = new Date(input.trustedTime!);
    return this.run = {
      runId: input.runId, inputFingerprint: input.inputFingerprint, pipelineVersion: input.pipelineVersion,
      scenarioId: input.scenarioId, caseId: input.caseId, patientId: input.patientId, landmarkId: input.landmarkId,
      objectiveId: input.objectiveId, trustedTime: now, currentStage: input.initialStage, executionStatus: "running",
      revisionRound: 0, version: 0, executionEpoch: 1, currentAttemptId: input.attemptId, createdAt: now, updatedAt: now,
    };
  }
  async appendStartedEvent(input: { stage: string }) { if (!this.events.includes(`started:${input.stage}`)) this.events.push(`started:${input.stage}`); }
  async getStageResult(key: string) { return this.results.get(key); }
  async finalizeStage(input: FinalizeStageInput) {
    if (!this.run) throw new Error("run_absent");
    this.results.set(input.stageKey, {
      stageKey: input.stageKey, runId: input.runId, stage: input.stage, inputFingerprint: input.inputFingerprint,
      inputBindingDigest: input.inputBindingDigest, operationInputDigest: input.operationInputDigest,
      technicalStatus: input.technicalStatus, safeOutputs: input.safeOutputs ?? {}, outputRefs: input.outputRefs ?? {},
      outputDigests: input.outputDigests ?? {}, retryCount: input.retryCount ?? 0, retryable: input.retryable ?? false,
      errorCode: input.errorCode, executionEpoch: input.executionEpoch, createdAt: new Date(),
    });
    this.events.push(`${input.technicalStatus}:${input.stage}`);
    if (input.publication) {
      this.run = { ...this.run, currentStage: "terminated", executionStatus: "completed", terminalArtifactRef: input.publication.artifactRef, terminalArtifactDigest: input.publication.artifactDigest, terminalArtifactKind: input.publication.artifactKind, version: this.run.version + 1 };
      this.publication = {
        artifactRef: input.publication.artifactRef, refLookupKey: input.publication.artifactRef, refKind: "content_addressed", artifactKind: input.publication.artifactKind,
        schemaVersion: "terminal.v1", semanticDigest: input.publication.artifactDigest, bindingDigest: digestCanonical("binding"),
        exactStorageDigest: digestCanonical("storage"), canonicalText: canonicalJson({ package_kind: input.decisionCode ?? "Recommendation" }),
        queryProjection: { package_kind: input.decisionCode ?? "Recommendation" }, firstCreatedAt: new Date(),
      };
    } else if (input.technicalStatus === "completed") {
      this.run = { ...this.run, currentStage: input.nextStage!, revisionRound: input.stage === "candidate_revised" ? 1 : this.run.revisionRound, version: this.run.version + 1 };
    } else {
      this.run = { ...this.run, currentStage: "terminated", executionStatus: input.technicalStatus, failedStage: input.stage, errorCode: input.errorCode, errorRetryable: input.retryable, version: this.run.version + 1 };
    }
    return this.run;
  }
  async resolvePublishedTerminal() { if (!this.publication || this.run?.executionStatus !== "completed") throw new Error("not_published"); return this.publication; }
}

const spec: SnapshotRunSpec = {
  pipelineVersion: "pipeline.v1", scenarioId: "scenario", caseId: "case", patientId: "patient", landmarkId: "landmark", objectiveId: "objective",
  attemptId: "attempt-1", trustedTime: "2026-07-12T00:00:00.000Z", fingerprintMaterial: { manifest_digest: digestCanonical("manifest") },
  policyVersions: { policy: "v1" }, promptVersions: { prompt: "v1" }, toolVersions: { tools: "v1" },
};

function ref(role: string) { return `${role}_ref`; }
function digest(role: string) { return digestCanonical(role); }

function handlers(
  log: InvocationLog,
  injected?: Injected,
  durableInvocations: Map<SnapshotStage, Awaited<ReturnType<SnapshotStageHandler["invoke"]>>> = new Map(),
): Record<SnapshotStage, SnapshotStageHandler> {
  return Object.fromEntries(SNAPSHOT_STAGE_CATALOG.map((definition) => [definition.stage, {
    prepare(context: { checkpoints: ReadonlyMap<SnapshotStage, SnapshotCheckpoint> }) {
      const known = new Map<string, { ref: string; digest: string }>();
      const take = (stage: SnapshotStage, role: string, refKey: string, digestKey: string) => {
        const checkpoint = context.checkpoints.get(stage);
        if (checkpoint) known.set(role, { ref: checkpoint.refs[refKey]!, digest: checkpoint.digests[digestKey]! });
      };
      take("candidate_package_ready", "source_candidate", "source_candidate_ref", "source_candidate_digest");
      take("safety_reviewed", "safety_feedback", "safety_feedback_ref", "safety_feedback_digest");
      take("safety_reviewed", "safety_review", "safety_review_ref", "safety_review_digest");
      take("candidate_revised", "current_candidate", "current_candidate_ref", "current_candidate_digest");
      take("patient_state_locked", "locked_snapshot", "locked_snapshot_ref", "locked_snapshot_digest");
      take("evidence_bundle_ready", "evidence_bundle", "evidence_bundle_ref", "evidence_bundle_digest");
      take("final_verified", "final_verification", "final_verification_ref", "final_verification_digest");
      take("terminal_package_built", "terminal_package", "terminal_package_ref", "terminal_package_digest");
      const inputBindings = definition.requiredInputRoles.map((role) => {
        const binding = known.get(role) ?? { ref: ref(`${definition.stage}_${role}`), digest: digest(`${definition.stage}_${role}`) };
        if (definition.stage === "final_verified" && role === "current_candidate" && injected?.stage === definition.stage) {
          return { role, ref: injected.finalCurrentRef ?? binding.ref, digest: injected.finalCurrentDigest ?? binding.digest };
        }
        return { role, ...binding };
      });
      log.bindings.set(definition.stage, new Map(inputBindings.map((binding) => [binding.role, binding.ref])));
      return { inputBindings, operationInput: { stage: definition.stage } };
    },
    recover() {
      return durableInvocations.get(definition.stage);
    },
    validateDurableOutputsBeforeFinalize() {
      // Contract handlers have no database. Production handlers re-read and
      // cross-validate exact durable output sets here.
    },
    invoke(context: SnapshotStageContext, prepared: { inputBindings: readonly { role: string; ref: string; digest: string }[] }) {
      if (context.operation === undefined) throw new Error("test_operation_context_absent");
      log.calls.push(context.operation);
      log.callIds.push(context.callId!);
      const input = new Map(prepared.inputBindings.map((binding) => [binding.role, binding]));
      const refs: Record<string, string> = { checkpoint_ref: ref(definition.stage) };
      const digests: Record<string, string> = { checkpoint_digest: digest(definition.stage) };
      const decisions: Record<string, string | number | boolean> = {};
      if (definition.stage === "patient_state_locked") { refs.locked_snapshot_ref = ref("locked"); digests.locked_snapshot_digest = digest("locked"); }
      if (definition.stage === "evidence_bundle_ready") { refs.evidence_bundle_ref = ref("evidence"); digests.evidence_bundle_digest = digest("evidence"); }
      if (definition.stage === "candidate_package_ready") { refs.source_candidate_ref = ref("source"); digests.source_candidate_digest = digest("source"); }
      if (["candidate_ranked", "safety_reviewed", "candidate_revised"].includes(definition.stage)) {
        refs.source_candidate_ref = input.get("source_candidate")!.ref; digests.source_candidate_digest = input.get("source_candidate")!.digest;
      }
      if (definition.stage === "safety_reviewed") { refs.safety_feedback_ref = ref("feedback"); refs.safety_review_ref = ref("review"); digests.safety_feedback_digest = digest("feedback"); digests.safety_review_digest = digest("review"); }
      if (definition.stage === "candidate_revised") { refs.current_candidate_ref = ref("current"); digests.current_candidate_digest = digest("current"); decisions.revision_round = 1; }
      if (definition.stage === "final_verified") {
        refs.current_candidate_ref = input.get("current_candidate")!.ref;
        digests.current_candidate_digest = input.get("current_candidate")!.digest;
        const source = context.checkpoints.get("candidate_package_ready")!;
        refs.source_candidate_ref = source.refs.source_candidate_ref!;
        digests.source_candidate_digest = source.digests.source_candidate_digest!;
        refs.final_verification_ref = ref("final"); digests.final_verification_digest = digest("final"); decisions.decision = "abstain";
      }
      if (definition.stage === "terminal_package_built") { refs.terminal_package_ref = ref("terminal"); digests.terminal_package_digest = digest("terminal"); decisions.package_kind = "Recommendation"; }
      const status = injected?.stage === definition.stage ? injected.status : "passed";
      const rawResult = definition.stage.startsWith("final_") || definition.stage === "terminal_package_built"
        ? { details: { execution_status: status, decision: decisions.decision ?? "allow", display_allowed: true, code: injected?.code, reason_codes: injected?.reasonCodes } }
        : definition.stage === "safety_reviewed"
          ? { details: {
            status,
            code: injected?.code,
            reason_codes: injected?.reasonCodes,
            safety_feedback_ref: injected?.rawSafetyFeedbackRef ?? refs.safety_feedback_ref,
            safety_review_ref: injected?.malformedSafety ? undefined : injected?.rawSafetyReviewRef ?? refs.safety_review_ref,
            final_verifier_handoff: { terminate_before_final_verifier: false },
          } }
          : { details: { status, code: injected?.code, reason_codes: injected?.reasonCodes } };
      const checkpoint = { identities: {}, refs, digests, versions: { schema: "v1" }, decisions };
      const publication = definition.stage === "persisted" ? { artifactRef: ref("terminal"), artifactDigest: digest("terminal"), artifactKind: "terminal_package" } : undefined;
      const invocation = { rawResult, checkpoint, publication };
      if (context.operationIndex === context.operationCount! - 1) durableInvocations.set(definition.stage, invocation);
      return invocation;
    },
  }])) as unknown as Record<SnapshotStage, SnapshotStageHandler>;
}

async function execute(injected?: Injected) {
  const ledger = new MemoryLedger();
  const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
  const durable = new Map<SnapshotStage, Awaited<ReturnType<SnapshotStageHandler["invoke"]>>>();
  const configuredHandlers = handlers(log, injected, durable);
  const outcome = await runSnapshot(spec, {
    ledger,
    lock: { withRunLock: async (_id, operation) => operation() },
    handlers: configuredHandlers,
    runInPersistenceContext: async (input, operation) => { log.persistence.push(input); return operation(); },
  });
  return { outcome, ledger, log, handlers: configuredHandlers };
}

describe("refs-first deterministic Snapshot runner", () => {
  it("runs the exact order, preserves source/current lineage, increments one revision, and publishes only after persist", async () => {
    const { outcome, ledger, log } = await execute();
    expect(log.calls).toEqual(SNAPSHOT_SUCCESSFUL_OPERATION_ORDER);
    expect(outcome).toMatchObject({ kind: "ClinicalTerminal", packageKind: "Recommendation", terminalPackageRef: ref("terminal") });
    expect(ledger.run?.revisionRound).toBe(1);
    expect(log.bindings.get("safety_reviewed")?.get("source_candidate")).toBe(ref("source"));
    expect(log.bindings.get("final_verified")?.get("current_candidate")).toBe(ref("current"));
    const finalCheckpoint = [...ledger.results.values()].find((result) => result.stage === "final_verified")!.safeOutputs as unknown as SnapshotCheckpoint;
    expect(finalCheckpoint.refs).toMatchObject({ source_candidate_ref: ref("source"), current_candidate_ref: ref("current") });
    expect(finalCheckpoint.digests).toMatchObject({ source_candidate_digest: digest("source"), current_candidate_digest: digest("current") });
    expect(new Set(log.callIds).size).toBe(SNAPSHOT_STAGES.length);
    let callIndex = 0;
    for (const definition of SNAPSHOT_STAGE_CATALOG) {
      const stageCallIds = log.callIds.slice(callIndex, callIndex + definition.operations.length);
      expect(new Set(stageCallIds)).toEqual(new Set([deriveStageCallId(stageCallIds[0]!.split(":")[0]!, definition.operationRole)]));
      callIndex += definition.operations.length;
    }
    expect([...ledger.results.values()].every((result) => Object.keys(result.safeOutputs as object).every((key) => ["identities", "refs", "digests", "versions", "decisions", "error_code"].includes(key)))).toBe(true);
    expect(log.persistence).toHaveLength(SNAPSHOT_SUCCESSFUL_OPERATION_ORDER.length);
    expect(log.persistence.every((context) => context.runId === outcome.runId && context.attemptId === spec.attemptId && context.executionEpoch === 1)).toBe(true);
    expect(new Set(log.persistence.map((context) => context.originStageKey)).size).toBe(SNAPSHOT_STAGES.length);
    expect(log.persistence.every((context) => /^[0-9a-f]{64}$/.test(context.inputBindingDigest))).toBe(true);
  });

  it.each(["blocked", "failed", "unavailable"] as const)("maps %s to a technical terminal with zero downstream calls and no publication", async (status) => {
    const { outcome, ledger, log } = await execute({ stage: "patient_state_validated", status, code: `VALIDATION_${status.toUpperCase()}` });
    expect(outcome).toMatchObject({ kind: "PipelineFailure", status, failedStage: "patient_state_validated" });
    expect(log.calls).toEqual(SNAPSHOT_SUCCESSFUL_OPERATION_ORDER.slice(0, 9));
    expect(ledger.publication).toBeUndefined();
  });

  it("continues only a persisted critical Safety block and performs exactly one revision", async () => {
    const continued = await execute({ stage: "safety_reviewed", status: "blocked", code: "CLINICAL_SAFETY_REVIEW_BLOCKED" });
    expect(continued.outcome.kind).toBe("ClinicalTerminal");
    expect(continued.ledger.run?.revisionRound).toBe(1);
    expect(continued.log.calls.filter((call) => call === "pi_intervention_planner.revise_from_safety")).toHaveLength(1);

    const stopped = await execute({ stage: "safety_reviewed", status: "blocked", code: "CLINICAL_SAFETY_REVIEW_BLOCKED", malformedSafety: true });
    expect(stopped.outcome).toMatchObject({ kind: "PipelineFailure", failedStage: "safety_reviewed" });
    expect(stopped.log.calls).not.toContain("pi_intervention_planner.revise_from_safety");
  });

  it.each([
    ["safety_feedback_ref", { rawSafetyFeedbackRef: ref("other-feedback") }],
    ["safety_review_ref", { rawSafetyReviewRef: ref("other-review") }],
  ] as const)("rejects raw %s that does not exactly match the persisted checkpoint", async (_field, mismatch) => {
    const result = await execute({ stage: "safety_reviewed", status: "passed", ...mismatch });
    expect(result.outcome).toMatchObject({ kind: "PipelineFailure", failedStage: "safety_reviewed" });
    expect(result.log.calls).not.toContain("pi_intervention_planner.revise_from_safety");
    expect(result.ledger.results.size).toBe(SNAPSHOT_STAGES.indexOf("safety_reviewed") + 1);
  });

  it.each([
    ["source ref", { finalCurrentRef: ref("source") }],
    ["stale digest", { finalCurrentDigest: digest("stale-current") }],
  ] as const)("rejects final verification with a %s instead of the exact revised current candidate", async (_label, mismatch) => {
    const result = await execute({ stage: "final_verified", status: "passed", ...mismatch });
    expect(result.outcome).toMatchObject({ kind: "PipelineFailure", failedStage: "final_verified" });
    expect(result.log.calls).not.toContain("pi_final_verifier.build_package");
    expect(result.ledger.publication).toBeUndefined();
  });

  it("defaults A0 stages to exactly two attempts with the identical role-tagged call id", async () => {
    const ledger = new MemoryLedger();
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    const base = handlers(log);
    const retryIndexes: number[] = [];
    const evidence = base.evidence_bundle_ready;
    base.evidence_bundle_ready = {
      prepare: evidence.prepare,
      async invoke(context, prepared) {
        retryIndexes.push(context.retryIndex!);
        if (context.retryIndex === 0) {
          log.calls.push(context.operation!);
          log.callIds.push(context.callId!);
          return { rawResult: { details: { status: "unavailable", code: "KNOWLEDGE_CONTEXT_UNAVAILABLE" } }, checkpoint: { identities: {}, refs: { checkpoint_ref: "unused" }, digests: { checkpoint_digest: digest("unused") }, versions: {}, decisions: {} } };
        }
        return evidence.invoke(context, prepared);
      },
    };
    const outcome = await runSnapshot(spec, {
      ledger,
      lock: { withRunLock: async (_id, operation) => operation() },
      handlers: base,
      runInPersistenceContext: async (input, operation) => { log.persistence.push(input); return operation(); },
    });
    expect(outcome.kind).toBe("ClinicalTerminal");
    expect(retryIndexes).toEqual([0, 1]);
    expect(log.calls.filter((call) => call === "pi_evidence.build_evidence_bundle")).toHaveLength(2);
    const evidenceIds = log.callIds.filter((id) => id.endsWith(":evidence_bundle"));
    expect(new Set(evidenceIds).size).toBe(1);
  });

  it("honors the A1 one-attempt stage override without recording a hidden retry", async () => {
    const ledger = new MemoryLedger();
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    const configured = handlers(log);
    const evidence = configured.evidence_bundle_ready;
    configured.evidence_bundle_ready = {
      prepare: evidence.prepare,
      async invoke(context) {
        log.calls.push(context.operation!);
        log.callIds.push(context.callId!);
        return {
          rawResult: { details: { status: "unavailable", code: "KNOWLEDGE_CONTEXT_UNAVAILABLE" } },
          checkpoint: {
            identities: {},
            refs: { checkpoint_ref: "unused" },
            digests: { checkpoint_digest: digest("unused") },
            versions: {},
            decisions: {},
          },
        };
      },
    };
    const options = {
      ledger,
      lock: { withRunLock: async <T>(_runId: string, operation: () => Promise<T>) => operation() },
      handlers: configured,
      runInPersistenceContext: async <T>(input: InvocationLog["persistence"][number], operation: () => Promise<T>) => {
        log.persistence.push(input);
        return operation();
      },
    };
    for (const stage of SNAPSHOT_STAGES.slice(0, 5)) {
      await executeOneSnapshotStage(spec, stage, options);
    }
    const result = await executeOneSnapshotStage(spec, "evidence_bundle_ready", options, {
      stageMaxAttempts: 1,
    });
    expect(result.outcome).toMatchObject({
      kind: "PipelineFailure",
      failedStage: "evidence_bundle_ready",
      errorCode: "KNOWLEDGE_CONTEXT_UNAVAILABLE",
    });
    expect(log.calls.filter((call) => call === "pi_evidence.build_evidence_bundle")).toHaveLength(1);
    expect([...ledger.results.values()].find((entry) => entry.stage === "evidence_bundle_ready")).toMatchObject({
      retryCount: 0,
      retryable: true,
    });
  });

  it.each([
    ["governed knowledge resolver", "evidence_bundle_ready", "pi_evidence.build_evidence_bundle", "KNOWLEDGE_CONTEXT_UNAVAILABLE", undefined],
    ["evidence read", "evidence_bundle_ready", "pi_evidence.build_evidence_bundle", "EVIDENCE_BUNDLE_STORE_READ_FAILED", undefined],
    ["safety persistence", "safety_reviewed", "pi_clinical_safety_review.site_check", "CLINICAL_SAFETY_REVIEW_PERSISTENCE_UNAVAILABLE", undefined],
    ["final verification store", "final_verified", "pi_final_verifier.verify", "FINAL_VERIFICATION_COMPLETED", ["final_verification_store_read_error"]],
    ["final verification store write", "final_verified", "pi_final_verifier.verify", "FINAL_VERIFICATION_COMPLETED", ["final_verification_store_write_error"]],
    ["terminal package store", "terminal_package_built", "pi_final_verifier.build_package", "FINAL_VERIFIER_PACKAGE_NOT_BUILT", ["final_verifier_package_store_read_error"]],
    ["terminal package store write", "terminal_package_built", "pi_final_verifier.build_package", "FINAL_VERIFIER_PACKAGE_NOT_BUILT", ["final_verifier_package_store_write_error"]],
  ] as const)("retries the exact real %s unavailable envelope once", async (_label, stage, operation, code, reasonCodes) => {
    const { ledger, log, outcome } = await execute({ stage, status: "unavailable", code, reasonCodes });
    const expectedErrorCode = reasonCodes?.[0] ?? code;
    expect(log.calls.filter((call) => call === operation)).toHaveLength(2);
    expect(outcome).toMatchObject({ kind: "PipelineFailure", failedStage: stage, status: "unavailable", errorCode: expectedErrorCode });
    expect(ledger.run?.errorCode).toBe(expectedErrorCode);
    const result = [...ledger.results.values()].find((candidate) => candidate.stage === stage)!;
    expect(result.errorCode).toBe(expectedErrorCode);
    expect(result.safeOutputs).toEqual({ error_code: expectedErrorCode });
    expect(result.retryable).toBe(true);
    expect(result.retryCount).toBe(1);
  });

  it.each([
    ["misplaced knowledge unavailable", "knowledge_context_issued", "pi_knowledge_warehouse.build_context", "KNOWLEDGE_CONTEXT_UNAVAILABLE", undefined],
    ["planner missing composition", "planner_context_ready", "pi_intervention_planner.build_context", undefined, ["trusted_resolver_unavailable"]],
    ["broad final core unavailable", "final_verified", "pi_final_verifier.verify", "FINAL_VERIFIER_CORE_UNAVAILABLE", ["final_verification_construction_error"]],
    ["broad package builder unavailable", "terminal_package_built", "pi_final_verifier.build_package", "FINAL_VERIFIER_PACKAGE_BUILDER_UNAVAILABLE", ["trusted_package_builder_required"]],
  ] as const)("does not retry %s", async (_label, stage, operation, code, reasonCodes) => {
    const { ledger, log, outcome } = await execute({ stage, status: "unavailable", code, reasonCodes });
    const expectedErrorCode = code ?? `${stage.toUpperCase()}_UNAVAILABLE`;
    expect(log.calls.filter((call) => call === operation)).toHaveLength(1);
    expect(outcome).toMatchObject({ kind: "PipelineFailure", failedStage: stage, status: "unavailable", errorCode: expectedErrorCode });
    expect(ledger.run?.errorCode).toBe(expectedErrorCode);
    const result = [...ledger.results.values()].find((candidate) => candidate.stage === stage)!;
    expect(result.errorCode).toBe(expectedErrorCode);
    expect(result.safeOutputs).toEqual({ error_code: expectedErrorCode });
    expect(result.retryable).toBe(false);
    expect(result.retryCount).toBe(0);
  });

  it("returns cached completed publication without invoking any stage again", async () => {
    const first = await execute();
    const replayPersistence: InvocationLog["persistence"] = [];
    const callCount = first.log.calls.length;
    const replay = await runSnapshot({ ...spec, attemptId: "attempt-2" }, {
      ledger: first.ledger,
      lock: { withRunLock: async (_id, operation) => operation() },
      handlers: first.handlers,
      runInPersistenceContext: async (input, operation) => { replayPersistence.push(input); return operation(); },
    });
    expect(replay).toEqual(first.outcome);
    expect(first.log.calls).toHaveLength(callCount);
    expect(replayPersistence).toHaveLength(SNAPSHOT_STAGES.length);
    expect(first.ledger.events.filter((event) => event.startsWith("started:"))).toHaveLength(SNAPSHOT_STAGES.length);
  });

  it("serializes concurrent same-run callers into one execution and one publication", async () => {
    const ledger = new MemoryLedger();
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    const durable = new Map<SnapshotStage, Awaited<ReturnType<SnapshotStageHandler["invoke"]>>>();
    let tail = Promise.resolve();
    const lock = {
      async withRunLock<T>(_runId: string, operation: () => Promise<T>): Promise<T> {
        const previous = tail;
        let release!: () => void;
        tail = new Promise<void>((resolve) => { release = resolve; });
        await previous;
        try {
          return await operation();
        } finally {
          release();
        }
      },
    };
    const configured = handlers(log, undefined, durable);
    const options = {
      ledger,
      lock,
      handlers: configured,
      runInPersistenceContext: async <T>(input: InvocationLog["persistence"][number], operation: () => Promise<T>) => {
        log.persistence.push(input);
        return operation();
      },
    };
    const [first, second] = await Promise.all([
      runSnapshot({ ...spec, attemptId: "attempt-concurrent-a" }, options),
      runSnapshot({ ...spec, attemptId: "attempt-concurrent-b" }, options),
    ]);
    expect(second).toEqual(first);
    expect(log.calls).toEqual(SNAPSHOT_SUCCESSFUL_OPERATION_ORDER);
    expect(ledger.events.filter((event) => event.startsWith("started:"))).toHaveLength(SNAPSHOT_STAGES.length);
    expect(ledger.events.filter((event) => event.startsWith("completed:"))).toHaveLength(SNAPSHOT_STAGES.length);
    expect(ledger.publication?.artifactRef).toBe(ref("terminal"));
  });

  it("holds one outer run lock across lifecycle initialization, every stage, and publication", async () => {
    let lockAcquisitions = 0;
    let lockAlive = false;
    let lifecycleInitializations = 0;
    const baseLedger = new MemoryLedger();
    const ledger = new Proxy(baseLedger, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver);
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          expect(lockAlive).toBe(true);
          if (property === "startOrResume") lifecycleInitializations += 1;
          return Reflect.apply(value, target, args);
        };
      },
    }) as MemoryLedger;
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    const configured = handlers(log);
    for (const stage of SNAPSHOT_STAGES) {
      const base = configured[stage];
      configured[stage] = {
        ...base,
        prepare(context) {
          expect(lockAlive).toBe(true);
          return base.prepare(context);
        },
        invoke(context, prepared) {
          expect(lockAlive).toBe(true);
          return base.invoke(context, prepared);
        },
      };
    }
    const outcome = await runSnapshot(spec, {
      ledger,
      lock: {
        async withRunLock<T>(_runId: string, operation: () => Promise<T>): Promise<T> {
          lockAcquisitions += 1;
          expect(lockAlive).toBe(false);
          lockAlive = true;
          try {
            return await operation();
          } finally {
            lockAlive = false;
          }
        },
      },
      handlers: configured,
      runInPersistenceContext: async (input, operation) => { log.persistence.push(input); return operation(); },
    });
    expect(outcome.kind).toBe("ClinicalTerminal");
    expect(lockAcquisitions).toBe(1);
    expect(lifecycleInitializations).toBe(1);
    expect(log.calls).toEqual(SNAPSHOT_SUCCESSFUL_OPERATION_ORDER);
  });

  it("executes exactly one authoritative stage under one public step lock", async () => {
    const ledger = new MemoryLedger();
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    const durable = new Map<SnapshotStage, Awaited<ReturnType<SnapshotStageHandler["invoke"]>>>();
    let lockAcquisitions = 0;
    const result = await executeOneSnapshotStage(spec, "preflight_validated", {
      ledger,
      lock: {
        async withRunLock<T>(_runId: string, operation: () => Promise<T>): Promise<T> {
          lockAcquisitions += 1;
          return operation();
        },
      },
      handlers: handlers(log, undefined, durable),
      runInPersistenceContext: async (input, operation) => { log.persistence.push(input); return operation(); },
    });
    expect(lockAcquisitions).toBe(1);
    expect(result).toMatchObject({ requestedStage: "preflight_validated", run: { currentStage: "case_loaded" } });
    expect(log.calls).toEqual(["semantic_validate_release"]);
    expect(ledger.results.size).toBe(1);
  });

  it("rejects a requested-stage mismatch before lifecycle or stage mutation", async () => {
    const ledger = new MemoryLedger();
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    const durable = new Map<SnapshotStage, Awaited<ReturnType<SnapshotStageHandler["invoke"]>>>();
    const configured = handlers(log, undefined, durable);
    const options = {
      ledger,
      lock: { withRunLock: async <T>(_runId: string, operation: () => Promise<T>) => operation() },
      handlers: configured,
      runInPersistenceContext: async <T>(input: InvocationLog["persistence"][number], operation: () => Promise<T>) => {
        log.persistence.push(input);
        return operation();
      },
    };
    await executeOneSnapshotStage(spec, "preflight_validated", options);
    const before = {
      version: ledger.run?.version,
      executionEpoch: ledger.run?.executionEpoch,
      events: [...ledger.events],
      results: ledger.results.size,
      calls: [...log.calls],
    };
    const rejection = await executeOneSnapshotStage(
      { ...spec, attemptId: "attempt-prerequisite-rejection" },
      "final_verified",
      options,
    ).catch((error: unknown) => error);
    expect(rejection).toBeInstanceOf(SnapshotStagePrerequisiteError);
    expect(rejection).toMatchObject({
      code: "PREREQUISITE_NOT_READY",
      requestedStage: "final_verified",
      requiredStage: "case_loaded",
    });
    expect({
      version: ledger.run?.version,
      executionEpoch: ledger.run?.executionEpoch,
      events: ledger.events,
      results: ledger.results.size,
      calls: log.calls,
    }).toEqual(before);
  });

  it("rehydrates a completed prefix without reinvoking or duplicating it", async () => {
    const ledger = new MemoryLedger();
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    const durable = new Map<SnapshotStage, Awaited<ReturnType<SnapshotStageHandler["invoke"]>>>();
    const configured = handlers(log, undefined, durable);
    const options = {
      ledger,
      lock: { withRunLock: async <T>(_runId: string, operation: () => Promise<T>) => operation() },
      handlers: configured,
      runInPersistenceContext: async <T>(input: InvocationLog["persistence"][number], operation: () => Promise<T>) => {
        log.persistence.push(input);
        return operation();
      },
    };
    await executeOneSnapshotStage(spec, "preflight_validated", options);
    await executeOneSnapshotStage({ ...spec, attemptId: "attempt-step-2" }, "case_loaded", options);
    expect(log.calls).toEqual(SNAPSHOT_SUCCESSFUL_OPERATION_ORDER.slice(0, 2));
    expect(ledger.results.size).toBe(2);
    expect(ledger.events.filter((event) => event === "started:preflight_validated")).toHaveLength(1);
    expect(ledger.events.filter((event) => event === "completed:preflight_validated")).toHaveLength(1);
    expect(ledger.run).toMatchObject({ currentStage: "case_timeline_loaded", executionEpoch: 2 });
  });

  it("matches the A0 outcome, operation order, checkpoints, and publication when stepped stage by stage", async () => {
    const baseline = await execute();
    const ledger = new MemoryLedger();
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    const durable = new Map<SnapshotStage, Awaited<ReturnType<SnapshotStageHandler["invoke"]>>>();
    const options = {
      ledger,
      lock: { withRunLock: async <T>(_runId: string, operation: () => Promise<T>) => operation() },
      handlers: handlers(log, undefined, durable),
      runInPersistenceContext: async <T>(input: InvocationLog["persistence"][number], operation: () => Promise<T>) => {
        log.persistence.push(input);
        return operation();
      },
    };
    let steppedOutcome: SnapshotOutcome | undefined;
    for (const [index, stage] of SNAPSHOT_STAGES.entries()) {
      const result = await executeOneSnapshotStage(
        { ...spec, attemptId: `attempt-step-parity-${index}` },
        stage,
        options,
      );
      steppedOutcome = result.outcome ?? steppedOutcome;
    }
    const projection = (result: StageResult) => ({
      stageKey: result.stageKey,
      stage: result.stage,
      technicalStatus: result.technicalStatus,
      safeOutputs: result.safeOutputs,
      outputRefs: result.outputRefs,
      outputDigests: result.outputDigests,
      retryCount: result.retryCount,
      retryable: result.retryable,
      errorCode: result.errorCode,
    });
    expect(steppedOutcome).toEqual(baseline.outcome);
    expect(log.calls).toEqual(baseline.log.calls);
    expect([...ledger.results.values()].map(projection)).toEqual(
      [...baseline.ledger.results.values()].map(projection),
    );
    expect(ledger.publication).toMatchObject({
      artifactRef: baseline.ledger.publication?.artifactRef,
      semanticDigest: baseline.ledger.publication?.semanticDigest,
      artifactKind: baseline.ledger.publication?.artifactKind,
    });
  });

  it("drains hidden persistence after the final visible package stage under the same proposal lock", async () => {
    const ledger = new MemoryLedger();
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    const durable = new Map<SnapshotStage, Awaited<ReturnType<SnapshotStageHandler["invoke"]>>>();
    let lockAcquisitions = 0;
    const options = {
      ledger,
      lock: {
        async withRunLock<T>(_runId: string, operation: () => Promise<T>): Promise<T> {
          lockAcquisitions += 1;
          return operation();
        },
      },
      handlers: handlers(log, undefined, durable),
      runInPersistenceContext: async <T>(input: InvocationLog["persistence"][number], operation: () => Promise<T>) => {
        log.persistence.push(input);
        return operation();
      },
    };
    for (const [index, stage] of SNAPSHOT_STAGES.slice(0, -2).entries()) {
      await executeOneSnapshotStage({ ...spec, attemptId: `attempt-visible-${index}` }, stage, options);
    }
    const final = await executeOneSnapshotStage(
      { ...spec, attemptId: "attempt-visible-final" },
      "terminal_package_built",
      options,
      { drainHostPersistence: true },
    );
    expect(lockAcquisitions).toBe(16);
    expect(final.executedStages).toEqual(["terminal_package_built", "persisted"]);
    expect(final.outcome).toMatchObject({ kind: "ClinicalTerminal", packageKind: "Recommendation" });
    expect(log.calls).toEqual(SNAPSHOT_SUCCESSFUL_OPERATION_ORDER);
    expect(log.calls.filter((operation) => operation.startsWith("host."))).toEqual([
      "host.prepare_knowledge_context",
      "host.persist_and_evaluate",
    ]);
  });

  it("resumes only the hidden persisted drain when the visible package stage was already finalized", async () => {
    const ledger = new MemoryLedger();
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    const durable = new Map<SnapshotStage, Awaited<ReturnType<SnapshotStageHandler["invoke"]>>>();
    let lockAcquisitions = 0;
    const options = {
      ledger,
      lock: {
        async withRunLock<T>(_runId: string, operation: () => Promise<T>): Promise<T> {
          lockAcquisitions += 1;
          return operation();
        },
      },
      handlers: handlers(log, undefined, durable),
      runInPersistenceContext: async <T>(input: InvocationLog["persistence"][number], operation: () => Promise<T>) => {
        log.persistence.push(input);
        return operation();
      },
    };
    for (const [index, stage] of SNAPSHOT_STAGES.slice(0, -2).entries()) {
      await executeOneSnapshotStage({ ...spec, attemptId: `attempt-replay-${index}` }, stage, options);
    }
    const built = await executeOneSnapshotStage(
      { ...spec, attemptId: "attempt-replay-package" },
      "terminal_package_built",
      options,
    );
    expect(built.executedStages).toEqual(["terminal_package_built"]);
    expect(built.run.currentStage).toBe("persisted");
    expect(built.outcome).toBeUndefined();

    const resumed = await executeOneSnapshotStage(
      { ...spec, attemptId: "attempt-replay-persisted" },
      "terminal_package_built",
      options,
      { drainHostPersistence: true },
    );
    expect(lockAcquisitions).toBe(17);
    expect(resumed.executedStages).toEqual(["persisted"]);
    expect(resumed.checkpoint).toEqual(built.checkpoint);
    expect(resumed.outcome).toMatchObject({ kind: "ClinicalTerminal", packageKind: "Recommendation" });
    expect(log.calls.filter((operation) => operation === "pi_final_verifier.build_package")).toHaveLength(1);
    expect(log.calls.filter((operation) => operation === "host.persist_and_evaluate")).toHaveLength(1);
  });

  it("keeps the planner stage mutation-free for one unavailable probe, then executes the canonical retry", async () => {
    const ledger = new MemoryLedger();
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    const durable = new Map<SnapshotStage, Awaited<ReturnType<SnapshotStageHandler["invoke"]>>>();
    const configured = handlers(log, undefined, durable);
    const options = {
      ledger,
      lock: { withRunLock: async <T>(_runId: string, operation: () => Promise<T>) => operation() },
      handlers: configured,
      runInPersistenceContext: async <T>(input: InvocationLog["persistence"][number], operation: () => Promise<T>) => {
        log.persistence.push(input);
        return operation();
      },
    };
    const recoverySpec = { ...spec, attemptId: "attempt-planner-recovery" };
    for (const stage of SNAPSHOT_STAGES.slice(0, 9)) {
      await executeOneSnapshotStage(recoverySpec, stage, options);
    }
    const before = {
      run: { ...ledger.run },
      events: [...ledger.events],
      results: ledger.results.size,
      calls: [...log.calls],
    };
    let probes = 0;
    const gateway = new AutonomousToolGateway(
      recoverySpec,
      options,
      undefined,
      undefined,
      {
        unavailableAttempts: 1,
        async probe(state, attempt) {
          probes += 1;
          expect(attempt).toBe(1);
          expect(state.run.currentStage).toBe("planner_context_ready");
          return { reasonCode: "trusted_resolver_unavailable" };
        },
      },
    );
    const unavailable = await gateway.execute("planner.build_context");
    expect(unavailable).toMatchObject({
      observation: { status: "accepted", code: "RETRYABLE_UPSTREAM_UNAVAILABLE", retryable: true, terminal: false },
      execution_effect: "pi_attempt_only",
      internal_pi_operation_calls: 1,
      host_operation_calls: 0,
    });
    expect({
      run: ledger.run,
      events: ledger.events,
      results: ledger.results.size,
      calls: log.calls,
    }).toEqual(before);
    const recovered = await gateway.execute("planner.build_context");
    expect(recovered).toMatchObject({
      observation: { status: "accepted", code: "OK", stage: "candidate_package_ready" },
      execution_effect: "stage_advanced",
    });
    expect(probes).toBe(1);
    expect(log.calls.filter((operation) => operation === "pi_intervention_planner.build_context")).toHaveLength(1);
    expect(ledger.results.size).toBe(before.results + 1);
  });

  it("finalizes one planner technical failure after three unavailable attempts without a fourth PI call", async () => {
    const ledger = new MemoryLedger();
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    const durable = new Map<SnapshotStage, Awaited<ReturnType<SnapshotStageHandler["invoke"]>>>();
    const options = {
      ledger,
      lock: { withRunLock: async <T>(_runId: string, operation: () => Promise<T>) => operation() },
      handlers: handlers(log, undefined, durable),
      runInPersistenceContext: async <T>(input: InvocationLog["persistence"][number], operation: () => Promise<T>) => {
        log.persistence.push(input);
        return operation();
      },
    };
    const exhaustionSpec = { ...spec, attemptId: "attempt-planner-exhaustion" };
    for (const stage of SNAPSHOT_STAGES.slice(0, 9)) {
      await executeOneSnapshotStage(exhaustionSpec, stage, options);
    }
    let probes = 0;
    const gateway = new AutonomousToolGateway(
      exhaustionSpec,
      options,
      undefined,
      undefined,
      {
        unavailableAttempts: 3,
        async probe() {
          probes += 1;
          return { reasonCode: "trusted_resolver_unavailable" };
        },
      },
    );
    await expect(gateway.execute("planner.build_context")).resolves.toMatchObject({
      observation: { code: "RETRYABLE_UPSTREAM_UNAVAILABLE", terminal: false },
    });
    await expect(gateway.execute("planner.build_context")).resolves.toMatchObject({
      observation: { code: "RETRYABLE_UPSTREAM_UNAVAILABLE", terminal: false },
    });
    const exhausted = await gateway.execute("planner.build_context");
    expect(exhausted).toMatchObject({
      observation: { status: "accepted", code: "PIPELINE_FAILURE", retryable: false, terminal: true },
      execution_effect: "pi_attempt_only",
      outcome: { kind: "PipelineFailure", failedStage: "planner_context_ready", retryable: false },
    });
    expect(probes).toBe(3);
    expect(log.calls).not.toContain("pi_intervention_planner.build_context");
    const plannerResult = [...ledger.results.values()].find((result) => result.stage === "planner_context_ready");
    expect(plannerResult).toMatchObject({
      technicalStatus: "unavailable",
      errorCode: "PLANNER_RETRY_EXHAUSTED",
      retryCount: 2,
      retryable: false,
    });
    await expect(gateway.execute("planner.build_context")).resolves.toMatchObject({
      observation: { status: "rejected", code: "TERMINAL_STATE_ALREADY_REACHED" },
    });
    expect(probes).toBe(3);
  });

  it("requires persistence context before lock acquisition or stage invocation", async () => {
    const ledger = new MemoryLedger();
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    let locked = false;
    await expect(runSnapshot(spec, {
      ledger,
      lock: { withRunLock: async (_id, operation) => { locked = true; return operation(); } },
      handlers: handlers(log),
    })).rejects.toThrow("snapshot_persistence_context_required");
    expect(locked).toBe(false);
    expect(log.calls).toEqual([]);
    expect(ledger.run).toBeUndefined();
  });

  it("binds every operation to the live run, owned attempt, epoch, stage key, and input digest", async () => {
    class DynamicLedger extends MemoryLedger {
      override async startOrResume(input: StartOrResumeRunInput) {
        const started = await super.startOrResume(input);
        this.run = { ...started, currentAttemptId: "attempt-owned-dynamically", executionEpoch: 7 };
        return this.run;
      }
    }
    const ledger = new DynamicLedger();
    const controller = new SnapshotPersistenceContextController();
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    const configured = handlers(log);
    const observed: Array<{ stageKey?: string; operation?: string; ambient: ReturnType<typeof controller.current> }> = [];
    for (const stage of SNAPSHOT_STAGES) {
      const base = configured[stage];
      configured[stage] = {
        prepare: base.prepare,
        invoke(context, prepared) {
          observed.push({ stageKey: context.stageKey, operation: context.operation, ambient: controller.current() });
          return base.invoke(context, prepared);
        },
      };
    }
    const outcome = await runSnapshot(spec, {
      ledger,
      lock: { withRunLock: async (_id, operation) => operation() },
      handlers: configured,
      runInPersistenceContext: (input, operation) => controller.run(input, operation),
    });
    expect(outcome.kind).toBe("ClinicalTerminal");
    expect(observed.map((entry) => entry.operation)).toEqual(SNAPSHOT_SUCCESSFUL_OPERATION_ORDER);
    expect(observed.every(({ stageKey, ambient }) => ambient.runId === outcome.runId
      && ambient.attemptId === "attempt-owned-dynamically"
      && ambient.executionEpoch === 7
      && ambient.originStageKey === stageKey
      && /^[0-9a-f]{64}$/.test(ambient.inputBindingDigest ?? ""))).toBe(true);
  });

  it("cannot complete when an executor-requested catalog operation is omitted", async () => {
    const ledger = new MemoryLedger();
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    const configured = handlers(log);
    const knowledge = configured.knowledge_context_issued;
    configured.knowledge_context_issued = {
      prepare: knowledge.prepare,
      invoke(context, prepared) {
        if (context.operation === "host.prepare_knowledge_context") {
          log.calls.push(context.operation);
          throw new Error("operation_omitted");
        }
        return knowledge.invoke(context, prepared);
      },
    };
    const outcome = await runSnapshot(spec, {
      ledger,
      lock: { withRunLock: async (_id, operation) => operation() },
      handlers: configured,
      runInPersistenceContext: async (input, operation) => { log.persistence.push(input); return operation(); },
    });
    expect(outcome).toMatchObject({ kind: "PipelineFailure", failedStage: "knowledge_context_issued" });
    expect(log.calls).toEqual(SNAPSHOT_SUCCESSFUL_OPERATION_ORDER.slice(0, 6));
    expect(log.calls).not.toContain("pi_evidence.build_evidence_bundle");
    expect(ledger.publication).toBeUndefined();
  });

  it.each(SNAPSHOT_STAGE_CATALOG.flatMap((definition) => [
    { stage: definition.stage, point: "after_started" as const },
    { stage: definition.stage, point: "after_stage_finalized" as const },
  ]))("resumes $stage after $point with one logical started/terminal event", async ({ stage, point }) => {
    const ledger = new MemoryLedger();
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    const durable = new Map<SnapshotStage, Awaited<ReturnType<SnapshotStageHandler["invoke"]>>>();
    let injected = false;
    await expect(runSnapshot({ ...spec, attemptId: `attempt-crash-${stage}-${point}` }, {
      ledger,
      lock: { withRunLock: async (_id, operation) => operation() },
      handlers: handlers(log, undefined, durable),
      runInPersistenceContext: async (input, operation) => { log.persistence.push(input); return operation(); },
      faultInjector(crash) {
        if (!injected && crash.stage === stage && crash.point === point) {
          injected = true;
          throw new Error("simulated_process_loss");
        }
      },
    })).rejects.toBeInstanceOf(SnapshotCrashInjectionError);
    if (stage === "terminal_package_built" && point === "after_started") expect(ledger.publication).toBeUndefined();

    const resumed = await runSnapshot({ ...spec, attemptId: `attempt-resume-${stage}-${point}` }, {
      ledger,
      lock: { withRunLock: async (_id, operation) => operation() },
      handlers: handlers(log, undefined, durable),
      runInPersistenceContext: async (input, operation) => { log.persistence.push(input); return operation(); },
    });
    expect(resumed).toMatchObject({ kind: "ClinicalTerminal", packageKind: "Recommendation" });
    expect(ledger.events.filter((event) => event.startsWith("started:"))).toHaveLength(SNAPSHOT_STAGES.length);
    expect(ledger.events.filter((event) => event.startsWith("completed:"))).toHaveLength(SNAPSHOT_STAGES.length);
    expect(ledger.run?.executionEpoch).toBe(stage === "persisted" && point === "after_stage_finalized" ? 1 : 2);
  });

  it.each(SNAPSHOT_STAGE_CATALOG.flatMap((definition) => definition.operations.map((operation, operationIndex) => ({
    stage: definition.stage,
    operation,
    operationIndex,
  }))))("recovers durable output window $stage/$operation without orphan publication", async ({ stage, operationIndex }) => {
    const ledger = new MemoryLedger();
    const log: InvocationLog = { calls: [], callIds: [], bindings: new Map(), persistence: [] };
    const durable = new Map<SnapshotStage, Awaited<ReturnType<SnapshotStageHandler["invoke"]>>>();
    let injected = false;
    await expect(runSnapshot({ ...spec, attemptId: `attempt-output-crash-${stage}-${operationIndex}` }, {
      ledger,
      lock: { withRunLock: async (_id, operation) => operation() },
      handlers: handlers(log, undefined, durable),
      runInPersistenceContext: async (input, operation) => { log.persistence.push(input); return operation(); },
      faultInjector(crash) {
        if (!injected && crash.stage === stage && crash.point === "after_durable_output" && crash.operationIndex === operationIndex) {
          injected = true;
          throw new Error("simulated_process_loss");
        }
      },
    })).rejects.toBeInstanceOf(SnapshotCrashInjectionError);
    expect(ledger.publication).toBeUndefined();

    const resumed = await runSnapshot({ ...spec, attemptId: `attempt-output-resume-${stage}-${operationIndex}` }, {
      ledger,
      lock: { withRunLock: async (_id, operation) => operation() },
      handlers: handlers(log, undefined, durable),
      runInPersistenceContext: async (input, operation) => { log.persistence.push(input); return operation(); },
    });
    expect(resumed.kind).toBe("ClinicalTerminal");
    expect(ledger.events.filter((event) => event.startsWith("started:"))).toHaveLength(SNAPSHOT_STAGES.length);
    expect(ledger.events.filter((event) => event.startsWith("completed:"))).toHaveLength(SNAPSHOT_STAGES.length);
    expect(new Set(log.callIds.filter((callId) => callId.includes(`:${SNAPSHOT_STAGE_CATALOG.find((entry) => entry.stage === stage)!.operationRole}`))).size).toBe(1);
  });
});
