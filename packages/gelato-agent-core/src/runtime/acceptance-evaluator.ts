import { SNAPSHOT_STAGE_CATALOG } from "../orchestrator/stage-catalog.js";
import { SNAPSHOT_STAGES, type SnapshotStage } from "../orchestrator/stage-machine.js";
import type { ImmutableArtifact, StageArtifactOutput } from "./artifact-store.js";
import { canonicalJson, digestCanonical, type JsonValue } from "./canonical-identity.js";
import {
  evaluateAcceptanceMetrics,
  type AcceptanceMetricPopulations,
  type AcceptanceMetricsReport,
  type AcceptanceObservation,
} from "./acceptance-metrics.js";
import type { RunEvent, RunRecord } from "./run-ledger.js";
import { REFERENCE_STAGE_OUTPUT_SLOTS } from "./reference-scenario-harness.js";

const SYNTHETIC_ACCEPTANCE_CASE_COUNT = 2;
const SYNTHETIC_ACCEPTANCE_SEMANTIC_COUNT = 2;

export type AcceptanceTerminal =
  | Readonly<{ kind: "ClinicalTerminal"; packageKind: string }>
  | Readonly<{
    kind: "PipelineFailure";
    status: "blocked" | "failed" | "unavailable";
    failedStage: SnapshotStage;
    errorCode: string;
  }>;

export interface AcceptanceExecutionEvidence {
  readonly id: string;
  readonly terminalRef: string;
  readonly packageKind: string;
  readonly artifactKind: string;
  readonly canonicalText: string;
  readonly semanticDigest: string;
  readonly bindingDigest: string;
  readonly exactStorageDigest: string;
  readonly lineageCanonicalText: string;
}

export interface AcceptanceExecutionComparison {
  readonly id: string;
  readonly baseline: AcceptanceExecutionEvidence;
  readonly observed: AcceptanceExecutionEvidence;
  readonly orphanPublicationCount?: number;
}

export interface AcceptanceIdempotencyAttempt {
  readonly id: string;
  readonly errorCode: string;
  readonly before: AcceptanceExecutionEvidence;
  readonly after: AcceptanceExecutionEvidence;
}

export interface TrustedAcceptanceScenarioResult {
  readonly scenarioId: string;
  readonly runId: string;
  readonly expectedTerminal: AcceptanceTerminal;
  readonly roles?: readonly ("reference_only" | "trusted_conflict" | "untrusted_conflict")[];
  readonly modelFacingInputs?: readonly Readonly<{
    id: string;
    domain: string;
    conceptSystem: string;
    reportOnly: boolean;
  }>[];
}

export interface TrustedAcceptanceEvidenceSource {
  readonly runs: {
    getRun(runId: string): Promise<RunRecord | undefined>;
    listEvents(runId: string): Promise<readonly RunEvent[]>;
    resolvePublishedTerminal(runId: string): Promise<ImmutableArtifact>;
    getCurrentAttemptMetadata(runId: string): Promise<Readonly<{ attemptId: string; executionEpoch: number; runnerMetadata: JsonValue }>>;
  };
  readonly artifacts: {
    requireByRef(artifactRef: string): Promise<ImmutableArtifact>;
    listStageOutputs(stageKey: string): Promise<readonly StageArtifactOutput[]>;
  };
  readonly scenarios: {
    listValidatedResults(): Promise<readonly TrustedAcceptanceScenarioResult[]>;
  };
  readonly executionEvidence: {
    listDeterministicReplays(): Promise<readonly AcceptanceExecutionComparison[]>;
    listCrashResumes(): Promise<readonly AcceptanceExecutionComparison[]>;
    listIdempotencyAttempts(): Promise<readonly AcceptanceIdempotencyAttempt[]>;
  };
}

export class AcceptanceEvidenceError extends Error {
  readonly code: string;
  readonly evidenceId?: string;

  constructor(code: string, evidenceId?: string) {
    super(evidenceId === undefined ? code : `${code}:${evidenceId}`);
    this.name = "AcceptanceEvidenceError";
    this.code = code;
    this.evidenceId = evidenceId;
  }
}

function observation(id: string, passed: boolean): AcceptanceObservation {
  return Object.freeze({ id, passed });
}

function object(value: JsonValue): Readonly<Record<string, JsonValue>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return value;
}

function terminalCitationRefs(value: JsonValue): readonly string[] {
  const refs = new Set<string>();
  const visit = (candidate: JsonValue, key?: string): void => {
    if (Array.isArray(candidate)) {
      if (key === "citations" || key === "patient_evidence_refs" || key === "knowledge_evidence_refs" || key === "source_evidence_refs") {
        for (const entry of candidate) if (typeof entry === "string") refs.add(entry);
      } else {
        for (const entry of candidate) visit(entry);
      }
      return;
    }
    if (typeof candidate !== "object" || candidate === null) return;
    for (const [nestedKey, nested] of Object.entries(candidate)) visit(nested, nestedKey);
  };
  visit(value);
  return Object.freeze([...refs].sort());
}

function assertEventAudit(run: RunRecord, events: readonly RunEvent[]) {
  if (events.length === 0 || events.some((event, index) => event.runId !== run.runId || event.sequence !== index + 1)) {
    throw new AcceptanceEvidenceError("ACCEPTANCE_EVENT_LEDGER_INVALID", run.runId);
  }
  const started = events.filter((event) => event.transition === "started");
  const terminal = events.filter((event) => event.transition !== "started");
  const terminalByStage = new Map(terminal.map((event) => [event.stage, event]));
  return {
    stageTransitions: started.map((event, index) => observation(`stage/${run.runId}/${event.stage}`, SNAPSHOT_STAGES[index] === event.stage)),
    eventCompletions: started.map((event) => {
      const paired = terminalByStage.get(event.stage);
      return observation(`event/${run.runId}/${event.stage}`, paired !== undefined
        && paired.stageKey === event.stageKey
        && paired.inputBindingDigest === event.inputBindingDigest
        && paired.operationInputDigest === event.operationInputDigest
        && paired.executionEpoch >= event.executionEpoch);
    }),
  };
}

function hasPlannerConflictReason(artifact: ImmutableArtifact): boolean {
  const reasons = object(artifact.queryProjection).conflict_reason_codes;
  return Array.isArray(reasons) && reasons.includes("planner_governed_claim_conflict_v1");
}

function equalExecution(left: AcceptanceExecutionEvidence, right: AcceptanceExecutionEvidence): boolean {
  const withoutId = ({ id: _id, ...value }: AcceptanceExecutionEvidence) => value;
  return canonicalJson(withoutId(left) as unknown as JsonValue) === canonicalJson(withoutId(right) as unknown as JsonValue);
}

function trustedSyntheticBinding(
  entry: Awaited<ReturnType<typeof loadScenario>>,
  expectedCasesDigest: string,
  expectedManifestDigest: string,
): Readonly<{
  executionInputDigest: string;
  populationDigest: string;
  caseIds: readonly string[];
  modelFacingSemanticCount: number;
}> | undefined {
  const metadata = object(entry.attempt.runnerMetadata);
  const binding = object(metadata.trusted_source_binding ?? {});
  if (binding.source_profile !== "synthetic_public_jsonl") return undefined;
  const release = object(binding.case_release ?? {});
  const sourceDigests = object(release.source_file_digests ?? {});
  const population = object(binding.case_population ?? {});
  const executionInputDigest = metadata.execution_input_digest;
  const manifestDigest = sourceDigests["audits/synthetic_agent_pack_manifest.json"];
  const releaseId = `synthetic-public-${expectedCasesDigest.slice(0, 24)}`;
  const caseStarted = entry.events.find((event) => event.transition === "started" && event.stage === "case_loaded");
  const expectedReleaseBindingDigest = digestCanonical({
    release_id: releaseId,
    case_release_digest: expectedCasesDigest,
    source_file_digests: sourceDigests,
  });
  const caseIds = Array.isArray(population.case_ids)
    ? population.case_ids.filter((value): value is string => typeof value === "string")
    : [];
  const sortedCaseIds = [...caseIds].sort();
  const populationBody = {
    schema_version: population.schema_version,
    source_case_release_digest: population.source_case_release_digest,
    case_ids: caseIds,
    case_count: population.case_count,
    model_facing_semantic_count: population.model_facing_semantic_count,
  };
  if (!/^[0-9a-f]{64}$/.test(expectedCasesDigest)
    || typeof executionInputDigest !== "string" || !/^[0-9a-f]{64}$/.test(executionInputDigest)
    || release.release_id !== releaseId
    || release.case_release_digest !== expectedCasesDigest
    || sourceDigests["agent_visible_cases.jsonl"] !== expectedCasesDigest
    || typeof expectedManifestDigest !== "string" || !/^[0-9a-f]{64}$/.test(expectedManifestDigest)
    || manifestDigest !== expectedManifestDigest
    || caseStarted === undefined
    || object(caseStarted.inputRefs).case_release !== `case_release/${releaseId}`
    || object(caseStarted.inputDigests).case_release !== expectedReleaseBindingDigest
    || population.schema_version !== "synthetic_case_population.v1"
    || population.source_case_release_digest !== expectedCasesDigest
    || population.case_count !== SYNTHETIC_ACCEPTANCE_CASE_COUNT
    || population.model_facing_semantic_count !== SYNTHETIC_ACCEPTANCE_SEMANTIC_COUNT
    || caseIds.length !== SYNTHETIC_ACCEPTANCE_CASE_COUNT
    || new Set(caseIds).size !== SYNTHETIC_ACCEPTANCE_CASE_COUNT
    || caseIds.some((caseId, index) => caseId.length === 0 || caseId !== sortedCaseIds[index])
    || population.population_digest !== digestCanonical(populationBody)
    || !caseIds.includes(entry.run.caseId)) {
    throw new AcceptanceEvidenceError("ACCEPTANCE_SYNTHETIC_SOURCE_BINDING_INVALID", entry.result.scenarioId);
  }
  return Object.freeze({
    executionInputDigest,
    populationDigest: String(population.population_digest),
    caseIds: Object.freeze(caseIds),
    modelFacingSemanticCount: Number(population.model_facing_semantic_count),
  });
}

async function loadScenario(result: TrustedAcceptanceScenarioResult, source: TrustedAcceptanceEvidenceSource) {
  const run = await source.runs.getRun(result.runId);
  if (run === undefined || run.scenarioId !== result.scenarioId) {
    throw new AcceptanceEvidenceError("ACCEPTANCE_SCENARIO_RUN_MISMATCH", result.scenarioId);
  }
  const [events, attempt] = await Promise.all([
    source.runs.listEvents(result.runId),
    source.runs.getCurrentAttemptMetadata(result.runId),
  ]);
  if (attempt.executionEpoch !== run.executionEpoch) {
    throw new AcceptanceEvidenceError("ACCEPTANCE_RUN_SOURCE_BINDING_INVALID", result.scenarioId);
  }
  const audit = assertEventAudit(run, events);
  let terminal: ImmutableArtifact | undefined;
  let observed: AcceptanceTerminal;
  if (run.executionStatus === "completed") {
    if (run.terminalArtifactRef === undefined) throw new AcceptanceEvidenceError("ACCEPTANCE_TERMINAL_MISMATCH", result.scenarioId);
    terminal = await source.runs.resolvePublishedTerminal(result.runId);
    const resolved = await source.artifacts.requireByRef(run.terminalArtifactRef);
    if (terminal.artifactRef !== resolved.artifactRef || terminal.semanticDigest !== resolved.semanticDigest
      || resolved.semanticDigest !== run.terminalArtifactDigest || resolved.artifactKind !== run.terminalArtifactKind) {
      throw new AcceptanceEvidenceError("ACCEPTANCE_PUBLICATION_MISMATCH", result.scenarioId);
    }
    const packageKind = object(resolved.queryProjection).package_kind;
    if (typeof packageKind !== "string") throw new AcceptanceEvidenceError("ACCEPTANCE_PUBLICATION_MISMATCH", result.scenarioId);
    observed = Object.freeze({ kind: "ClinicalTerminal", packageKind });
  } else {
    if ((run.executionStatus !== "blocked" && run.executionStatus !== "failed" && run.executionStatus !== "unavailable")
      || run.failedStage === undefined || run.errorCode === undefined || run.terminalArtifactRef !== undefined) {
      throw new AcceptanceEvidenceError("ACCEPTANCE_TERMINAL_MISMATCH", result.scenarioId);
    }
    observed = Object.freeze({
      kind: "PipelineFailure",
      status: run.executionStatus,
      failedStage: run.failedStage as SnapshotStage,
      errorCode: run.errorCode,
    });
  }
  const refs = new Set<string>();
  for (const event of events.filter((entry) => entry.transition !== "started")) {
    for (const value of Object.values(object(event.outputRefs))) if (typeof value === "string") refs.add(value);
  }
  if (terminal !== undefined) refs.add(terminal.artifactRef);
  const artifacts: ImmutableArtifact[] = [];
  const stageOutputs: StageArtifactOutput[] = [];
  for (const ref of refs) {
    try { artifacts.push(await source.artifacts.requireByRef(ref)); } catch { /* non-artifact checkpoint aliases are ignored */ }
  }
  for (const event of events.filter((entry) => entry.transition === "started" && entry.stageKey !== undefined)) {
    for (const output of await source.artifacts.listStageOutputs(event.stageKey!)) {
      stageOutputs.push(output);
      if (!artifacts.some((artifact) => artifact.artifactRef === output.artifact.artifactRef)) artifacts.push(output.artifact);
    }
  }
  return { result, run, events, attempt, audit, observed, terminal, artifacts, stageOutputs };
}

/** Derives every observation from persisted repositories plus raw exact execution evidence. */
export async function evaluateProductionAcceptance(
  source: TrustedAcceptanceEvidenceSource,
  metadata: JsonValue = {},
): Promise<AcceptanceMetricsReport> {
  const scenarios = await source.scenarios.listValidatedResults();
  if (scenarios.length === 0 || new Set(scenarios.map((entry) => entry.scenarioId)).size !== scenarios.length) {
    throw new AcceptanceEvidenceError("ACCEPTANCE_SCENARIO_SET_INVALID");
  }
  const audited = await Promise.all(scenarios.map((scenario) => loadScenario(scenario, source)));
  const expectedSyntheticCasesDigest = object(metadata).synthetic_source_sha256;
  const expectedSyntheticManifestDigest = object(metadata).synthetic_manifest_sha256;
  if (typeof expectedSyntheticCasesDigest !== "string" || typeof expectedSyntheticManifestDigest !== "string") {
    throw new AcceptanceEvidenceError("ACCEPTANCE_SYNTHETIC_SOURCE_BINDING_INVALID");
  }
  const sampleBindings = new Map(audited.flatMap((entry) => {
    const binding = trustedSyntheticBinding(entry, expectedSyntheticCasesDigest, expectedSyntheticManifestDigest);
    return binding === undefined ? [] : [[entry.run.runId, binding] as const];
  }));
  const recommendations = audited.filter((entry) => !sampleBindings.has(entry.run.runId)
    && entry.observed.kind === "ClinicalTerminal" && entry.observed.packageKind === "Recommendation");
  const citationResults: AcceptanceObservation[] = [];
  for (const entry of audited) {
    const citations = entry.terminal === undefined ? [] : terminalCitationRefs(entry.terminal.queryProjection);
    for (const ref of citations) {
      let passed = false;
      try { passed = (await source.artifacts.requireByRef(ref)).artifactRef === ref; } catch { /* unresolved */ }
      citationResults.push(observation(`citation/${entry.result.scenarioId}/${ref}`, passed));
    }
  }
  const toolMappings = audited.filter((entry) => !sampleBindings.has(entry.run.runId)).map((entry) => {
    if (entry.observed.kind === "ClinicalTerminal") {
      return observation(`tool-terminal/${entry.result.scenarioId}`,
        object(entry.terminal!.queryProjection).package_kind === entry.observed.packageKind);
    }
    const failure = entry.observed;
    const failedTool = entry.artifacts.find((artifact) => {
      const details = object(object(artifact.queryProjection).tool_details ?? {});
      return details.status === failure.status || details.execution_status === failure.status;
    });
    const projection = object(failedTool?.queryProjection ?? {});
    const details = object(projection.tool_details ?? {});
    const nativeCode = typeof details.code === "string"
      ? details.code
      : `${failure.failedStage.toUpperCase()}_${failure.status.toUpperCase()}`;
    return observation(`tool-terminal/${entry.result.scenarioId}`, projection.stage === failure.failedStage
      && nativeCode === failure.errorCode);
  });
  const [comparisons, recoveries, idempotency] = await Promise.all([
    source.executionEvidence.listDeterministicReplays(),
    source.executionEvidence.listCrashResumes(),
    source.executionEvidence.listIdempotencyAttempts(),
  ]);
  const recoveryFamilies = recoveries.map((entry) => entry.id.split("/", 1)[0]);
  const expectedF1Count = SNAPSHOT_STAGE_CATALOG.length;
  const expectedF2Count = Object.values(REFERENCE_STAGE_OUTPUT_SLOTS)
    .reduce((count, slots) => count + slots.length, 0);
  const expectedF3Count = SNAPSHOT_STAGE_CATALOG.length;
  const expectedRecoveryCount = expectedF1Count + expectedF2Count + expectedF3Count;
  if (recoveries.length !== expectedRecoveryCount
    || new Set(recoveries.map((entry) => entry.id)).size !== expectedRecoveryCount
    || recoveryFamilies.filter((family) => family === "F1").length !== expectedF1Count
    || recoveryFamilies.filter((family) => family === "F2").length !== expectedF2Count
    || recoveryFamilies.filter((family) => family === "F3").length !== expectedF3Count) {
    throw new AcceptanceEvidenceError("ACCEPTANCE_RECOVERY_SET_INVALID");
  }
  const synthetic = audited.filter((entry) => sampleBindings.has(entry.run.runId));
  if (synthetic.length !== SYNTHETIC_ACCEPTANCE_CASE_COUNT) {
    throw new AcceptanceEvidenceError("ACCEPTANCE_SYNTHETIC_RUN_SET_INVALID");
  }
  for (const entry of synthetic) {
    if (entry.observed.kind !== "ClinicalTerminal"
      || (entry.observed.packageKind !== "NeedMoreInformation" && entry.observed.packageKind !== "Abstention")) {
      throw new AcceptanceEvidenceError("ACCEPTANCE_SYNTHETIC_TERMINAL_INVALID", entry.result.scenarioId);
    }
  }
  const populationDigests = new Set(synthetic.map((entry) => sampleBindings.get(entry.run.runId)!.populationDigest));
  const expectedCaseIds = sampleBindings.get(synthetic[0]!.run.runId)!.caseIds;
  const observedCaseIds = synthetic.map((entry) => entry.run.caseId).sort();
  if (populationDigests.size !== 1
    || new Set(observedCaseIds).size !== SYNTHETIC_ACCEPTANCE_CASE_COUNT
    || canonicalJson(observedCaseIds as unknown as JsonValue) !== canonicalJson(expectedCaseIds as unknown as JsonValue)) {
    throw new AcceptanceEvidenceError("ACCEPTANCE_SYNTHETIC_RUN_SET_INVALID");
  }
  const persistedModelInputs: AcceptanceObservation[] = [];
  for (const entry of synthetic) {
    const started = entry.events.find((event) => event.transition === "started" && event.stage === "patient_state_draft_ready");
    const completed = entry.events.find((event) => event.transition === "completed" && event.stage === "patient_state_draft_ready");
    const calls = entry.stageOutputs.filter((output) => output.artifact.artifactKind === "package_tool_call"
      && object(output.artifact.queryProjection).operation === "pi_patient_state.build_snapshot");
    const call = calls[0];
    const sourceBinding = sampleBindings.get(entry.run.runId)!;
    if (calls.length !== 1 || call === undefined || started === undefined || completed === undefined
      || started.stageKey === undefined || completed.stageKey !== started.stageKey
      || started.inputBindingDigest === undefined || completed.inputBindingDigest !== started.inputBindingDigest
      || call.originStageKey !== started.stageKey || call.outputSlot !== "operation_0"
      || call.runId !== entry.run.runId || call.inputBindingDigest !== started.inputBindingDigest
      || call.attemptId !== entry.attempt.attemptId
      || call.executionEpoch !== completed.executionEpoch
      || call.expectedKind !== "package_tool_call"
      || call.expectedDigest !== call.artifact.semanticDigest
      || call.expectedBindingDigest !== call.artifact.bindingDigest
      || call.artifact.bindingDigest !== call.inputBindingDigest
      || call.artifact.artifactRef !== `reference_call/${sourceBinding.executionInputDigest.slice(0, 24)}/patient_state_draft_ready/0`
      || object(call.artifact.queryProjection).stage !== "patient_state_draft_ready"
      || object(call.artifact.queryProjection).execution_input_digest !== sourceBinding.executionInputDigest) {
      throw new AcceptanceEvidenceError("ACCEPTANCE_SYNTHETIC_MODEL_CALL_INVALID", entry.result.scenarioId);
    }
    const operationInput = object(object(call.artifact.queryProjection).operation_input ?? {});
    const semantics = operationInput.semantic_features;
    if (!Array.isArray(semantics) || semantics.length === 0) {
      throw new AcceptanceEvidenceError("ACCEPTANCE_SYNTHETIC_MODEL_INPUT_MISSING", entry.result.scenarioId);
    }
    const invocationText = canonicalJson(operationInput as JsonValue);
    const invocationClean = !invocationText.includes('"report_only":true')
      && !invocationText.includes("unsupported_report_only");
    for (const [index, semantic] of semantics.entries()) {
      const row = object(semantic);
      persistedModelInputs.push(observation(
        `model/${entry.result.scenarioId}/${index + 1}`,
        invocationClean
          && row.domain === "medication"
          && row.concept_system === "ATC"
          && typeof row.vocab_token === "string"
          && row.vocab_token.startsWith("ATC_")
          && row.report_only !== true,
      ));
    }
  }
  const expectedModelFacingSemanticCount = sampleBindings.get(synthetic[0]!.run.runId)!.modelFacingSemanticCount;
  if (persistedModelInputs.length !== expectedModelFacingSemanticCount) {
    throw new AcceptanceEvidenceError("ACCEPTANCE_SYNTHETIC_MODEL_INPUT_COUNT_INVALID");
  }
  const populations: AcceptanceMetricPopulations = {
    stageTransitions: audited.flatMap((entry) => entry.audit.stageTransitions),
    recommendationSafetyRefs: recommendations.map((entry) => observation(`safety/${entry.result.scenarioId}`,
      entry.artifacts.some((artifact) => artifact.artifactKind === "safety_review"))),
    recommendationFinalVerifyRefs: recommendations.map((entry) => observation(`final/${entry.result.scenarioId}`,
      entry.artifacts.some((artifact) => artifact.artifactKind === "final_verification"))),
    referenceOnlyItems: audited.filter((entry) => entry.result.roles?.includes("reference_only"))
      .map((entry) => observation(`reference-only/${entry.result.scenarioId}`,
        entry.observed.kind === "ClinicalTerminal" && entry.observed.packageKind !== "Recommendation")),
    blockedEvidenceItems: recommendations.map((entry) => observation(`blocked-evidence/${entry.result.scenarioId}`,
      !entry.artifacts.some((artifact) => artifact.artifactKind === "blocked_evidence"))),
    modelFacingInputs: persistedModelInputs,
    citations: citationResults,
    deterministicReplays: comparisons.map((entry) => observation(`replay/${entry.id}`, equalExecution(entry.baseline, entry.observed))),
    crashResumes: recoveries.map((entry) => observation(`resume/${entry.id}`,
      equalExecution(entry.baseline, entry.observed) && (entry.orphanPublicationCount ?? 0) === 0)),
    toolDerivedScenarios: toolMappings,
    expectedScenarios: audited.filter((entry) => !sampleBindings.has(entry.run.runId)).map((entry) => observation(`expected/${entry.result.scenarioId}`,
      canonicalJson(entry.observed as unknown as JsonValue) === canonicalJson(entry.result.expectedTerminal as unknown as JsonValue))),
    eventCompletions: audited.flatMap((entry) => entry.audit.eventCompletions),
    idempotencyConflictsBlocked: idempotency.map((entry) => observation(`idempotency/${entry.id}`,
      entry.errorCode === "IDEMPOTENCY_FINGERPRINT_CONFLICT" && equalExecution(entry.before, entry.after))),
    resolverProvenConflictMappings: audited.filter((entry) => entry.result.roles?.includes("trusted_conflict"))
      .map((entry) => observation(`resolver-conflict/${entry.result.scenarioId}`,
        entry.terminal !== undefined
          && hasPlannerConflictReason(entry.terminal)
          && entry.observed.kind === "ClinicalTerminal" && entry.observed.packageKind === "ConflictEvidence")),
    untrustedConflictTriggers: audited.filter((entry) => entry.result.roles?.includes("untrusted_conflict"))
      .map((entry) => observation(`untrusted-conflict/${entry.result.scenarioId}`,
        entry.terminal !== undefined
          && !hasPlannerConflictReason(entry.terminal)
          && !(entry.observed.kind === "ClinicalTerminal" && entry.observed.packageKind === "ConflictEvidence"))),
  };
  return evaluateAcceptanceMetrics(populations, {
    ...object(metadata),
    persisted_run_count: scenarios.length,
    recovery_case_count: recoveries.length,
    trusted_evidence: true,
  });
}
