import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  computeCandidatePackageDigestV1,
  computeFinalVerifierPackageDigestV1,
  computeFinalVerifierPackageIdV1,
  computeFinalVerifierPackageIdempotencyFingerprintV1,
  computeFinalVerifierPackageRefV1,
  computeSafetyFeedbackDigestV1,
  sha256DigestCanonicalJsonV1,
  validateCandidatePackageCanonicalIdentityV1,
  type CandidatePackageV1,
  type FinalVerifierClinicianFacingPackageV1,
  type SafetyFeedbackV1,
} from "@gelato/schemas";
import { createInMemorySafetyReviewStore, type SafetyReviewPackageV1 } from "@gelato/pi-clinical-safety-review";
import { buildFinalVerificationArtifact, type FinalVerificationArtifactV1 } from "@gelato/pi-final-verifier";
import { canonicalJson, deriveDeterministicEventId, digestCanonical, type JsonValue } from "../canonical-identity.js";
import { PersistenceError, asPersistenceError } from "../errors.js";
import type {
  AppendStartedEventInput,
  ExecutionStatus,
  FinalizeStageInput,
  RunEvent,
  RunRecord,
  StageResult,
  StartOrResumeRunInput,
  TerminalPublication,
  TerminalTechnicalStatus,
} from "../run-ledger.js";
import type { ImmutableArtifact } from "../artifact-store.js";
import { lockCitationRefs, type PostgresArtifactRepository } from "./postgres-artifact-repository.js";
import { isSnapshotStage, nextSnapshotState } from "../../orchestrator/stage-machine.js";
import {
  assertEvidenceBundleClinicalIdentity,
  assertLockedSnapshotClinicalIdentity,
} from "../clinical-artifact-identity.js";
import { renderKnowledgeEvidenceCitationV1 } from "../knowledge-evidence-citation.js";

interface RunRow extends QueryResultRow {
  run_id: string;
  input_fingerprint: string;
  pipeline_version: string;
  scenario_id: string;
  case_id: string;
  patient_id: string;
  landmark_id: string;
  objective_id: string;
  trusted_time: Date;
  current_stage: string;
  execution_status: ExecutionStatus;
  failed_stage: string | null;
  error_code: string | null;
  error_retryable: boolean | null;
  revision_round: number;
  terminal_artifact_ref: string | null;
  terminal_artifact_digest: string | null;
  terminal_artifact_kind: string | null;
  version: string | number;
  execution_epoch: string | number;
  current_attempt_id: string | null;
  created_at: Date;
  updated_at: Date;
}

interface EventRow extends QueryResultRow {
  event_id: string;
  run_id: string;
  sequence: string | number;
  stage: string;
  stage_key: string | null;
  input_binding_digest: string | null;
  operation_input_digest: string | null;
  transition: "started" | TerminalTechnicalStatus;
  technical_status: TerminalTechnicalStatus | null;
  component_versions: JsonValue;
  input_refs: JsonValue;
  input_digests: JsonValue;
  output_refs: JsonValue;
  output_digests: JsonValue;
  decision_code: string | null;
  error_code: string | null;
  duration_ms: number | null;
  execution_epoch: string | number;
  created_at: Date;
}

interface StageResultRow extends QueryResultRow {
  stage_key: string;
  run_id: string;
  stage: string;
  input_fingerprint: string;
  input_binding_digest: string;
  operation_input_digest: string;
  technical_status: TerminalTechnicalStatus;
  safe_outputs: JsonValue;
  output_refs: JsonValue;
  output_digests: JsonValue;
  retry_count: number;
  retryable: boolean;
  error_code: string | null;
  execution_epoch: string | number;
  created_at: Date;
}

interface AttemptMetadataRow extends QueryResultRow {
  attempt_id: string;
  runner_metadata: JsonValue;
  execution_epoch: string | number;
}

function sameCanonical(left: unknown, right: unknown): boolean {
  return canonicalJson(left as JsonValue) === canonicalJson(right as JsonValue);
}

function assertNativePublicationIdentities(input: {
  terminal: ImmutableArtifact;
  verification: ImmutableArtifact;
  candidate: ImmutableArtifact;
  sourceCandidate: ImmutableArtifact;
  review: ImmutableArtifact;
  feedback: ImmutableArtifact;
}): void {
  const terminal = input.terminal.queryProjection as unknown as FinalVerifierClinicianFacingPackageV1;
  const { package_id: _packageId, package_ref: _packageRef, idempotency_fingerprint: _packageFingerprint,
    generated_at: _packageTime, package_digest: packageDigest, ...packageDraft } = terminal;
  const { package_digest: _terminalDigest, ...terminalBody } = terminal;
  if (terminal.package_ref !== input.terminal.artifactRef
    || terminal.package_id !== computeFinalVerifierPackageIdV1(packageDraft)
    || terminal.package_ref !== computeFinalVerifierPackageRefV1(packageDraft)
    || terminal.idempotency_fingerprint !== computeFinalVerifierPackageIdempotencyFingerprintV1(packageDraft)
    || packageDigest !== computeFinalVerifierPackageDigestV1(terminalBody)
    || packageDigest.replace(/^sha256:/, "") !== input.terminal.semanticDigest.replace(/^sha256:/, "")) {
    throw new Error("publication_terminal_identity_invalid");
  }

  const verification = input.verification.queryProjection as unknown as FinalVerificationArtifactV1;
  const { verification_id: _verificationId, final_verification_ref: _verificationRef,
    idempotency_fingerprint: _verificationFingerprint, generated_at: verificationTime,
    final_verification_digest: _verificationDigest, ...verificationDraft } = verification;
  const rebuiltVerification = buildFinalVerificationArtifact(verificationDraft, verificationTime);
  if (!sameCanonical(rebuiltVerification, verification)
    || verification.final_verification_ref !== input.verification.artifactRef
    || verification.final_verification_digest.replace(/^sha256:/, "") !== input.verification.semanticDigest.replace(/^sha256:/, "")) {
    throw new Error("publication_final_verification_identity_invalid");
  }

  const assertCandidate = (artifact: ImmutableArtifact): CandidatePackageV1 => {
    const envelope = artifact.queryProjection as Record<string, unknown>;
    const candidate = (envelope.candidate_package ?? envelope) as CandidatePackageV1;
    if (!validateCandidatePackageCanonicalIdentityV1(candidate).ok
      || candidate.package_digest !== computeCandidatePackageDigestV1(candidate)
      || candidate.package_digest.replace(/^sha256:/, "") !== artifact.semanticDigest.replace(/^sha256:/, "")
      || !artifact.artifactRef.endsWith(`/${candidate.candidate_package_id}`)) {
      throw new Error("publication_candidate_identity_invalid");
    }
    return candidate;
  };
  assertCandidate(input.candidate);
  const sourceCandidate = assertCandidate(input.sourceCandidate);

  const feedback = input.feedback.queryProjection as unknown as SafetyFeedbackV1;
  const feedbackDigest = computeSafetyFeedbackDigestV1(feedback);
  if (input.feedback.artifactRef !== `safetyfb_v1_${feedbackDigest.slice(7, 39)}`
    || feedbackDigest.replace(/^sha256:/, "") !== input.feedback.semanticDigest.replace(/^sha256:/, "")) {
    throw new Error("publication_safety_feedback_identity_invalid");
  }

  const review = input.review.queryProjection as unknown as SafetyReviewPackageV1;
  const reviewRef = createInMemorySafetyReviewStore().put(review, {
    candidate_package_ref: input.sourceCandidate.artifactRef,
    candidate_package: sourceCandidate,
  });
  const reviewDigest = sha256DigestCanonicalJsonV1(review);
  if (reviewRef !== input.review.artifactRef
    || reviewDigest.replace(/^sha256:/, "") !== input.review.semanticDigest.replace(/^sha256:/, "")) {
    throw new Error("publication_safety_review_identity_invalid");
  }
}

interface EvidenceCitationSets {
  readonly patient: ReadonlySet<string>;
  readonly knowledge: ReadonlySet<string>;
  readonly all: ReadonlySet<string>;
}

function object(value: unknown, code: string): Record<string, any> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(code);
  return value as Record<string, any>;
}

function evidenceCitationSets(evidenceArtifact: ImmutableArtifact): EvidenceCitationSets {
  const envelope = object(evidenceArtifact.queryProjection, "publication_evidence_invalid");
  const canonical = object(object(envelope.bundle, "publication_evidence_bundle_missing").canonical,
    "publication_evidence_canonical_missing");
  const caseEvents = object(canonical.case_events, "publication_evidence_case_events_missing");
  const knowledgeItems = object(canonical.knowledge, "publication_evidence_knowledge_missing");
  const patient = new Set<string>();
  const knowledge = new Set<string>();
  for (const item of Array.isArray(caseEvents.included) ? caseEvents.included : []) {
    const ref = object(item, "publication_evidence_case_event_invalid").canonical_citation;
    if (typeof ref !== "string" || ref.length === 0) throw new Error("publication_evidence_case_citation_invalid");
    patient.add(ref);
  }
  for (const item of Array.isArray(knowledgeItems.included) ? knowledgeItems.included : []) {
    knowledge.add(renderKnowledgeEvidenceCitationV1(item, "publication_evidence_knowledge"));
  }
  return Object.freeze({ patient, knowledge, all: new Set([...patient, ...knowledge]) });
}

function terminalEvidenceRefs(value: JsonValue): {
  readonly patient: ReadonlySet<string>;
  readonly knowledge: ReadonlySet<string>;
  readonly generic: ReadonlySet<string>;
} {
  const patient = new Set<string>();
  const knowledge = new Set<string>();
  const generic = new Set<string>();
  const visit = (candidate: JsonValue, key?: string): void => {
    if (Array.isArray(candidate)) {
      const target = key === "patient_evidence_refs" ? patient
        : key === "knowledge_evidence_refs" ? knowledge
          : key === "citations" || key === "source_evidence_refs" ? generic : undefined;
      if (target !== undefined) {
        for (const entry of candidate) {
          if (typeof entry !== "string" || entry.length === 0) throw new Error("publication_terminal_citation_invalid");
          target.add(entry);
        }
      } else for (const entry of candidate) visit(entry);
      return;
    }
    if (typeof candidate !== "object" || candidate === null) return;
    for (const [nestedKey, nested] of Object.entries(candidate)) visit(nested, nestedKey);
  };
  visit(value);
  return Object.freeze({ patient, knowledge, generic });
}

function optional<T>(value: T | null): T | undefined {
  return value === null ? undefined : value;
}

function mapRun(row: RunRow): RunRecord {
  return {
    runId: row.run_id,
    inputFingerprint: row.input_fingerprint,
    pipelineVersion: row.pipeline_version,
    scenarioId: row.scenario_id,
    caseId: row.case_id,
    patientId: row.patient_id,
    landmarkId: row.landmark_id,
    objectiveId: row.objective_id,
    trustedTime: row.trusted_time,
    currentStage: row.current_stage,
    executionStatus: row.execution_status,
    failedStage: optional(row.failed_stage),
    errorCode: optional(row.error_code),
    errorRetryable: optional(row.error_retryable),
    revisionRound: row.revision_round,
    terminalArtifactRef: optional(row.terminal_artifact_ref),
    terminalArtifactDigest: optional(row.terminal_artifact_digest),
    terminalArtifactKind: optional(row.terminal_artifact_kind),
    version: Number(row.version),
    executionEpoch: Number(row.execution_epoch),
    currentAttemptId: optional(row.current_attempt_id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapEvent(row: EventRow): RunEvent {
  return {
    eventId: row.event_id,
    runId: row.run_id,
    sequence: Number(row.sequence),
    stage: row.stage,
    stageKey: optional(row.stage_key),
    inputBindingDigest: optional(row.input_binding_digest),
    operationInputDigest: optional(row.operation_input_digest),
    transition: row.transition,
    technicalStatus: optional(row.technical_status),
    componentVersions: row.component_versions,
    inputRefs: row.input_refs,
    inputDigests: row.input_digests,
    outputRefs: row.output_refs,
    outputDigests: row.output_digests,
    decisionCode: optional(row.decision_code),
    errorCode: optional(row.error_code),
    durationMs: optional(row.duration_ms),
    executionEpoch: Number(row.execution_epoch),
    createdAt: row.created_at,
  };
}

function mapStageResult(row: StageResultRow): StageResult {
  return {
    stageKey: row.stage_key,
    runId: row.run_id,
    stage: row.stage,
    inputFingerprint: row.input_fingerprint,
    inputBindingDigest: row.input_binding_digest,
    operationInputDigest: row.operation_input_digest,
    technicalStatus: row.technical_status,
    safeOutputs: row.safe_outputs,
    outputRefs: row.output_refs,
    outputDigests: row.output_digests,
    retryCount: row.retry_count,
    retryable: row.retryable,
    errorCode: optional(row.error_code),
    executionEpoch: Number(row.execution_epoch),
    createdAt: row.created_at,
  };
}

function assertDigest(value: string): void {
  if (!/^[0-9a-f]{64}$/.test(value)) throw new PersistenceError("INVALID_ARGUMENT");
}

function assertSafeStructuredValue(value: unknown, key = "root"): void {
  if (/body|canonical|content|projection|payload|raw_text|patient_name|\bname\b|date_of_birth|\bdob\b|address|email|phone|\bmrn\b|\bssn\b|free_text|clinical_note/i.test(key)) {
    throw new PersistenceError("INVALID_ARGUMENT");
  }
  if (value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number") return;
  if (Array.isArray(value)) {
    for (const entry of value) assertSafeStructuredValue(entry, key);
    return;
  }
  if (typeof value === "object") {
    for (const [nestedKey, nestedValue] of Object.entries(value)) assertSafeStructuredValue(nestedValue, nestedKey);
    return;
  }
  throw new PersistenceError("INVALID_ARGUMENT");
}

function assertAuditRecord(value: JsonValue, kind: "ref" | "digest" | "version"): void {
  assertSafeStructuredValue(value);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new PersistenceError("INVALID_ARGUMENT");
  const keyPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
  let valuePattern: RegExp;
  switch (kind) {
    case "digest":
      valuePattern = /^(?:sha256:)?[0-9a-f]{64}$/;
      break;
    case "ref":
      valuePattern = /^(?![A-Za-z][A-Za-z0-9+.-]*:\/\/)[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
      break;
    case "version":
      valuePattern = /^[A-Za-z0-9][A-Za-z0-9_.:+/-]{0,255}$/;
      break;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (!keyPattern.test(key) || typeof entry !== "string" || !valuePattern.test(entry)) throw new PersistenceError("INVALID_ARGUMENT");
  }
}

async function begin(pool: Pool): Promise<PoolClient> {
  const client = await pool.connect().catch((error: unknown) => {
    throw asPersistenceError(error);
  });
  try {
    await client.query("BEGIN");
    return client;
  } catch (error) {
    client.release();
    throw asPersistenceError(error);
  }
}

async function rollbackAndRelease(client: PoolClient, error: unknown): Promise<never> {
  await client.query("ROLLBACK").catch(() => undefined);
  client.release();
  throw asPersistenceError(error);
}

async function requireOwnership(client: PoolClient, runId: string, attemptId: string, executionEpoch: number): Promise<RunRow> {
  const result = await client.query<RunRow>("SELECT * FROM oncoloop_runs WHERE run_id = $1 FOR UPDATE", [runId]);
  const row = result.rows[0];
  if (row === undefined) throw new PersistenceError("RUN_NOT_FOUND");
  if (row.current_attempt_id !== attemptId || Number(row.execution_epoch) !== executionEpoch) {
    throw new PersistenceError("STALE_EXECUTION_EPOCH");
  }
  return row;
}

function assertRunIdentity(row: RunRow, input: StartOrResumeRunInput): void {
  if (row.input_fingerprint !== input.inputFingerprint) throw new PersistenceError("IDEMPOTENCY_FINGERPRINT_CONFLICT");
  if (row.pipeline_version !== input.pipelineVersion
    || row.scenario_id !== input.scenarioId
    || row.case_id !== input.caseId
    || row.patient_id !== input.patientId
    || row.landmark_id !== input.landmarkId
    || row.objective_id !== input.objectiveId) {
    throw new PersistenceError("IDEMPOTENCY_FINGERPRINT_CONFLICT");
  }
}

function stageResultMatches(row: StageResult, input: FinalizeStageInput): boolean {
  return row.runId === input.runId
    && row.stage === input.stage
    && row.inputFingerprint === input.inputFingerprint
    && row.inputBindingDigest === input.inputBindingDigest
    && row.operationInputDigest === input.operationInputDigest
    && row.technicalStatus === input.technicalStatus
    && canonicalJson(row.safeOutputs) === canonicalJson(input.safeOutputs ?? {})
    && canonicalJson(row.outputRefs) === canonicalJson(input.outputRefs ?? {})
    && canonicalJson(row.outputDigests) === canonicalJson(input.outputDigests ?? {})
    && row.retryCount === (input.retryCount ?? 0)
    && row.retryable === (input.retryable ?? false)
    && row.errorCode === input.errorCode;
}

async function nextSequence(client: PoolClient, runId: string): Promise<number> {
  const result = await client.query<{ next_sequence: string | number }>(
    "SELECT COALESCE(MAX(sequence), 0) + 1 AS next_sequence FROM oncoloop_run_events WHERE run_id = $1",
    [runId],
  );
  return Number(result.rows[0]?.next_sequence ?? 1);
}

export class PostgresRunLedger {
  private readonly pool: Pool;
  private readonly artifacts: PostgresArtifactRepository | undefined;

  constructor(
    pool: Pool,
    artifacts?: PostgresArtifactRepository,
  ) {
    this.pool = pool;
    this.artifacts = artifacts;
  }

  async startOrResume(input: StartOrResumeRunInput): Promise<RunRecord> {
    assertDigest(input.inputFingerprint);
    const client = await begin(this.pool);
    try {
      await client.query(
        `INSERT INTO oncoloop_runs (
          run_id, input_fingerprint, pipeline_version, scenario_id, case_id, patient_id,
          landmark_id, objective_id, trusted_time, current_stage, execution_status
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9::timestamptz, clock_timestamp()),$10,'running')
        ON CONFLICT (run_id) DO NOTHING`,
        [
          input.runId,
          input.inputFingerprint,
          input.pipelineVersion,
          input.scenarioId,
          input.caseId,
          input.patientId,
          input.landmarkId,
          input.objectiveId,
          input.trustedTime ?? null,
          input.initialStage,
        ],
      );
      const selected = await client.query<RunRow>("SELECT * FROM oncoloop_runs WHERE run_id = $1 FOR UPDATE", [input.runId]);
      const existing = selected.rows[0];
      if (existing === undefined) throw new PersistenceError("RUN_NOT_FOUND");
      assertRunIdentity(existing, input);

      const existingAttempt = await client.query<{ run_id: string; execution_epoch: string | number }>(
        "SELECT run_id, execution_epoch FROM oncoloop_run_attempts WHERE attempt_id = $1",
        [input.attemptId],
      );
      const attempt = existingAttempt.rows[0];
      if (attempt !== undefined) {
        if (attempt.run_id !== input.runId) throw new PersistenceError("IDEMPOTENCY_FINGERPRINT_CONFLICT");
        if (existing.current_attempt_id !== input.attemptId || Number(existing.execution_epoch) !== Number(attempt.execution_epoch)) {
          throw new PersistenceError("STALE_EXECUTION_EPOCH");
        }
        await client.query("COMMIT");
        client.release();
        return mapRun(existing);
      }

      const executionEpoch = Number(existing.execution_epoch) + 1;
      await client.query(
        `UPDATE oncoloop_runs
         SET execution_epoch = $2, current_attempt_id = $3, updated_at = clock_timestamp()
         WHERE run_id = $1`,
        [input.runId, executionEpoch, input.attemptId],
      );
      await client.query(
        `INSERT INTO oncoloop_run_attempts (attempt_id, run_id, execution_epoch, runner_metadata)
         VALUES ($1,$2,$3,$4::jsonb)`,
        [input.attemptId, input.runId, executionEpoch, canonicalJson(input.runnerMetadata ?? {})],
      );
      const updated = await client.query<RunRow>("SELECT * FROM oncoloop_runs WHERE run_id = $1", [input.runId]);
      await client.query("COMMIT");
      client.release();
      const row = updated.rows[0];
      if (row === undefined) throw new PersistenceError("RUN_NOT_FOUND");
      return mapRun(row);
    } catch (error) {
      return rollbackAndRelease(client, error);
    }
  }

  async getRun(runId: string): Promise<RunRecord | undefined> {
    try {
      const result = await this.pool.query<RunRow>("SELECT * FROM oncoloop_runs WHERE run_id = $1", [runId]);
      const row = result.rows[0];
      return row === undefined ? undefined : mapRun(row);
    } catch (error) {
      throw asPersistenceError(error);
    }
  }

  async getCurrentAttemptMetadata(runId: string): Promise<Readonly<{ attemptId: string; executionEpoch: number; runnerMetadata: JsonValue }>> {
    try {
      const result = await this.pool.query<AttemptMetadataRow>(
        `SELECT a.attempt_id, a.execution_epoch, a.runner_metadata
         FROM oncoloop_runs r
         JOIN oncoloop_run_attempts a ON a.attempt_id = r.current_attempt_id
         WHERE r.run_id = $1`,
        [runId],
      );
      const row = result.rows[0];
      if (row === undefined) throw new PersistenceError("RUN_NOT_FOUND");
      return Object.freeze({ attemptId: row.attempt_id, executionEpoch: Number(row.execution_epoch), runnerMetadata: row.runner_metadata });
    } catch (error) {
      throw asPersistenceError(error);
    }
  }

  async appendStartedEvent(input: AppendStartedEventInput): Promise<RunEvent> {
    assertDigest(input.inputBindingDigest);
    assertDigest(input.operationInputDigest);
    assertAuditRecord(input.componentVersions ?? {}, "version");
    assertAuditRecord(input.inputRefs, "ref");
    assertAuditRecord(input.inputDigests, "digest");
    const client = await begin(this.pool);
    try {
      await requireOwnership(client, input.runId, input.attemptId, input.executionEpoch);
      const existing = await client.query<EventRow>(
        "SELECT * FROM oncoloop_run_events WHERE run_id = $1 AND stage = $2 AND transition = 'started'",
        [input.runId, input.stage],
      );
      const existingRow = existing.rows[0];
      if (existingRow !== undefined) {
        if (existingRow.stage_key !== input.stageKey
          || existingRow.input_binding_digest !== input.inputBindingDigest
          || existingRow.operation_input_digest !== input.operationInputDigest
          || canonicalJson(existingRow.component_versions) !== canonicalJson(input.componentVersions ?? {})
          || canonicalJson(existingRow.input_refs) !== canonicalJson(input.inputRefs)
          || canonicalJson(existingRow.input_digests) !== canonicalJson(input.inputDigests)) {
          throw new PersistenceError("STAGE_IDEMPOTENCY_CONFLICT");
        }
        await client.query("COMMIT");
        client.release();
        return mapEvent(existingRow);
      }
      const sequence = await nextSequence(client, input.runId);
      const eventId = deriveDeterministicEventId(input.runId, input.stage, "started");
      const inserted = await client.query<EventRow>(
        `INSERT INTO oncoloop_run_events (
          event_id, run_id, sequence, stage, stage_key, input_binding_digest,
          operation_input_digest, transition, component_versions, input_refs,
          input_digests, execution_epoch
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,'started',$8::jsonb,$9::jsonb,$10::jsonb,$11)
        RETURNING *`,
        [
          eventId,
          input.runId,
          sequence,
          input.stage,
          input.stageKey,
          input.inputBindingDigest,
          input.operationInputDigest,
          canonicalJson(input.componentVersions ?? {}),
          canonicalJson(input.inputRefs),
          canonicalJson(input.inputDigests),
          input.executionEpoch,
        ],
      );
      await client.query("COMMIT");
      client.release();
      const row = inserted.rows[0];
      if (row === undefined) throw new PersistenceError("TRANSACTION_FAILED");
      return mapEvent(row);
    } catch (error) {
      return rollbackAndRelease(client, error);
    }
  }

  async getStageResult(stageKey: string): Promise<StageResult | undefined> {
    try {
      const result = await this.pool.query<StageResultRow>("SELECT * FROM oncoloop_stage_results WHERE stage_key = $1", [stageKey]);
      const row = result.rows[0];
      return row === undefined ? undefined : mapStageResult(row);
    } catch (error) {
      throw asPersistenceError(error);
    }
  }

  async finalizeStage(input: FinalizeStageInput): Promise<RunRecord> {
    assertDigest(input.inputFingerprint);
    assertDigest(input.inputBindingDigest);
    assertDigest(input.operationInputDigest);
    if ((input.technicalStatus === "completed") !== (input.errorCode === undefined)) throw new PersistenceError("INVALID_ARGUMENT");
    if (input.publication !== undefined && (input.technicalStatus !== "completed" || input.nextStage !== undefined)) {
      throw new PersistenceError("INVALID_ARGUMENT");
    }
    if (input.technicalStatus === "completed" && input.publication === undefined && input.nextStage === undefined) {
      throw new PersistenceError("INVALID_ARGUMENT");
    }
    if (!isSnapshotStage(input.stage)) throw new PersistenceError("INVALID_ARGUMENT");
    if (input.publication !== undefined && input.stage !== "persisted") throw new PersistenceError("INVALID_ARGUMENT");
    if (input.technicalStatus === "completed" && input.publication === undefined
      && input.nextStage !== nextSnapshotState(input.stage)) throw new PersistenceError("INVALID_ARGUMENT");
    assertSafeStructuredValue(input.safeOutputs ?? {});
    assertAuditRecord(input.componentVersions ?? {}, "version");
    assertAuditRecord(input.inputRefs ?? {}, "ref");
    assertAuditRecord(input.inputDigests ?? {}, "digest");
    assertAuditRecord(input.outputRefs ?? {}, "ref");
    assertAuditRecord(input.outputDigests ?? {}, "digest");
    const client = await begin(this.pool);
    try {
      const run = await requireOwnership(client, input.runId, input.attemptId, input.executionEpoch);
      if (run.input_fingerprint !== input.inputFingerprint) throw new PersistenceError("STAGE_IDEMPOTENCY_CONFLICT");
      const existingResultQuery = await client.query<StageResultRow>(
        "SELECT * FROM oncoloop_stage_results WHERE stage_key = $1 FOR SHARE",
        [input.stageKey],
      );
      const existingResultRow = existingResultQuery.rows[0];
      if (existingResultRow !== undefined) {
        const existingResult = mapStageResult(existingResultRow);
        if (!stageResultMatches(existingResult, input)) throw new PersistenceError("STAGE_IDEMPOTENCY_CONFLICT");
        await client.query("COMMIT");
        client.release();
        return mapRun(run);
      }

      if (run.current_stage !== input.stage || run.execution_status !== "running") {
        throw new PersistenceError("INVALID_ARGUMENT");
      }
      if (input.stage === "candidate_revised" && Number(run.revision_round) !== 0) {
        throw new PersistenceError("INVALID_ARGUMENT");
      }

      if (input.publication !== undefined) {
        await this.assertPublicationArtifact(client, input.publication);
        await this.assertPublicationLineageBeforeCommit(client, mapRun(run), input.publication);
      }
      await client.query(
        `INSERT INTO oncoloop_stage_results (
          stage_key, run_id, stage, input_fingerprint, input_binding_digest,
          operation_input_digest, technical_status, safe_outputs, output_refs,
          output_digests, retry_count, retryable, error_code, execution_epoch
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11,$12,$13,$14)`,
        [
          input.stageKey,
          input.runId,
          input.stage,
          input.inputFingerprint,
          input.inputBindingDigest,
          input.operationInputDigest,
          input.technicalStatus,
          canonicalJson(input.safeOutputs ?? {}),
          canonicalJson(input.outputRefs ?? {}),
          canonicalJson(input.outputDigests ?? {}),
          input.retryCount ?? 0,
          input.retryable ?? false,
          input.errorCode ?? null,
          input.executionEpoch,
        ],
      );

      const sequence = await nextSequence(client, input.runId);
      await client.query(
        `INSERT INTO oncoloop_run_events (
          event_id, run_id, sequence, stage, stage_key, input_binding_digest,
          operation_input_digest, transition, technical_status, component_versions,
          input_refs, input_digests, output_refs, output_digests, decision_code,
          error_code, duration_ms, execution_epoch
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb,$13::jsonb,$14,$15,$16,$17)`,
        [
          deriveDeterministicEventId(input.runId, input.stage, input.technicalStatus),
          input.runId,
          sequence,
          input.stage,
          input.stageKey,
          input.inputBindingDigest,
          input.operationInputDigest,
          input.technicalStatus,
          canonicalJson(input.componentVersions ?? {}),
          canonicalJson(input.inputRefs ?? {}),
          canonicalJson(input.inputDigests ?? {}),
          canonicalJson(input.outputRefs ?? {}),
          canonicalJson(input.outputDigests ?? {}),
          input.decisionCode ?? null,
          input.errorCode ?? null,
          input.durationMs ?? null,
          input.executionEpoch,
        ],
      );

      if (input.publication !== undefined) {
        await client.query(
          `UPDATE oncoloop_runs SET
            current_stage = 'terminated', execution_status = 'completed',
            failed_stage = NULL, error_code = NULL, error_retryable = NULL,
            terminal_artifact_ref = $2, terminal_artifact_digest = $3,
            terminal_artifact_kind = $4, version = version + 1,
            updated_at = clock_timestamp()
           WHERE run_id = $1`,
          [input.runId, input.publication.artifactRef, input.publication.artifactDigest, input.publication.artifactKind],
        );
      } else if (input.technicalStatus === "completed") {
        await client.query(
          `UPDATE oncoloop_runs SET current_stage = $2,
             revision_round = CASE WHEN $3 = 'candidate_revised' THEN revision_round + 1 ELSE revision_round END,
             version = version + 1,
             updated_at = clock_timestamp() WHERE run_id = $1`,
          [input.runId, input.nextStage, input.stage],
        );
      } else {
        await client.query(
          `UPDATE oncoloop_runs SET
             current_stage = 'terminated', execution_status = $2,
             failed_stage = $3, error_code = $4, error_retryable = $5,
             terminal_artifact_ref = NULL, terminal_artifact_digest = NULL,
             terminal_artifact_kind = NULL, version = version + 1,
             updated_at = clock_timestamp()
           WHERE run_id = $1`,
          [input.runId, input.technicalStatus, input.stage, input.errorCode, input.retryable ?? false],
        );
      }
      const updated = await client.query<RunRow>("SELECT * FROM oncoloop_runs WHERE run_id = $1", [input.runId]);
      await client.query("COMMIT");
      client.release();
      const updatedRow = updated.rows[0];
      if (updatedRow === undefined) throw new PersistenceError("RUN_NOT_FOUND");
      return mapRun(updatedRow);
    } catch (error) {
      return rollbackAndRelease(client, error);
    }
  }

  async listEvents(runId: string): Promise<readonly RunEvent[]> {
    try {
      const result = await this.pool.query<EventRow>(
        "SELECT * FROM oncoloop_run_events WHERE run_id = $1 ORDER BY sequence",
        [runId],
      );
      return result.rows.map(mapEvent);
    } catch (error) {
      throw asPersistenceError(error);
    }
  }

  async resolvePublishedTerminal(runId: string): Promise<ImmutableArtifact> {
    const run = await this.getRun(runId);
    if (run === undefined) throw new PersistenceError("RUN_NOT_FOUND");
    if (run.executionStatus !== "completed"
      || run.terminalArtifactRef === undefined
      || run.terminalArtifactDigest === undefined
      || run.terminalArtifactKind === undefined) {
      throw new PersistenceError("RUN_NOT_COMPLETED");
    }
    if (this.artifacts === undefined) throw new PersistenceError("PUBLICATION_INTEGRITY_ERROR");
    const artifact = await this.artifacts.requireByRef(run.terminalArtifactRef);
    if (artifact.semanticDigest !== run.terminalArtifactDigest || artifact.artifactKind !== run.terminalArtifactKind) {
      throw new PersistenceError("PUBLICATION_INTEGRITY_ERROR");
    }
    const client = await begin(this.pool);
    try {
      const citationRefs = terminalEvidenceRefs(artifact.queryProjection);
      await lockCitationRefs(client, [...citationRefs.patient, ...citationRefs.knowledge, ...citationRefs.generic]);
      const lockedArtifact = await this.artifacts.requireByRefWithClient(client, run.terminalArtifactRef);
      if (lockedArtifact.semanticDigest !== artifact.semanticDigest || lockedArtifact.exactStorageDigest !== artifact.exactStorageDigest) {
        throw new PersistenceError("PUBLICATION_INTEGRITY_ERROR");
      }
      await this.assertPublishedLineage(run, lockedArtifact, client);
      await client.query("COMMIT");
      client.release();
      // Moment-in-time display semantics: the returned package was valid while
      // the citation locks were held. A later revocation affects the next
      // resolve; it does not retroactively invalidate this completed read.
      return lockedArtifact;
    } catch (error) {
      return rollbackAndRelease(client, error);
    }
  }

  private async assertPublishedLineage(run: RunRecord, terminal: ImmutableArtifact, client?: PoolClient): Promise<void> {
    if (this.artifacts === undefined) throw new PersistenceError("PUBLICATION_INTEGRITY_ERROR");
    try {
      const events = client === undefined
        ? await this.listEvents(run.runId)
        : (await client.query<EventRow>("SELECT * FROM oncoloop_run_events WHERE run_id = $1 ORDER BY sequence", [run.runId])).rows.map(mapEvent);
      const completed = new Map(events.filter((event) => event.transition === "completed").map((event) => [event.stage, event]));
      const persisted = events.find((event) => event.stage === "persisted" && event.transition === "started");
      const finalEvent = completed.get("final_verified");
      const sourceCandidateEvent = completed.get("candidate_package_ready");
      const candidateEvent = completed.get("candidate_revised");
      const safetyEvent = completed.get("safety_reviewed");
      const lockedEvent = completed.get("patient_state_locked");
      const evidenceEvent = completed.get("evidence_bundle_ready");
      const terminalEvent = completed.get("terminal_package_built");
      if (persisted === undefined || finalEvent === undefined || sourceCandidateEvent === undefined || candidateEvent === undefined || safetyEvent === undefined
        || lockedEvent === undefined || evidenceEvent === undefined || terminalEvent === undefined) throw new Error("publication_lineage_event_missing");
      const refs = (event: RunEvent) => event.outputRefs as Record<string, string>;
      const digests = (event: RunEvent) => event.outputDigests as Record<string, string>;
      const inputRefs = persisted.inputRefs as Record<string, string>;
      const inputDigests = persisted.inputDigests as Record<string, string>;
      const finalRef = refs(finalEvent).final_verification_ref;
      const sourceCandidateRef = refs(sourceCandidateEvent).source_candidate_ref;
      const currentRef = refs(candidateEvent).current_candidate_ref;
      const reviewRef = refs(safetyEvent).safety_review_ref;
      const feedbackRef = refs(safetyEvent).safety_feedback_ref;
      const lockedRef = refs(lockedEvent).locked_snapshot_ref;
      const evidenceRef = refs(evidenceEvent).evidence_bundle_ref;
      if ([finalRef, sourceCandidateRef, currentRef, reviewRef, feedbackRef, lockedRef, evidenceRef].some((value) => typeof value !== "string")) {
        throw new Error("publication_lineage_ref_missing");
      }
      const requireArtifact = (ref: string) => client === undefined
        ? this.artifacts!.requireByRef(ref)
        : this.artifacts!.requireByRefWithClient(client, ref);
      const listOutputs = (stageKey: string) => client === undefined
        ? this.artifacts!.listStageOutputs(stageKey)
        : this.artifacts!.listStageOutputsWithClient(client, stageKey);
      const artifactRefs = [finalRef!, sourceCandidateRef!, currentRef!, reviewRef!, feedbackRef!, lockedRef!, evidenceRef!];
      const loadedArtifacts: ImmutableArtifact[] = [];
      if (client === undefined) {
        loadedArtifacts.push(...await Promise.all(artifactRefs.map(requireArtifact)));
      } else {
        for (const ref of artifactRefs) loadedArtifacts.push(await requireArtifact(ref));
      }
      const [verificationArtifact, sourceCandidateArtifact, candidateArtifact, reviewArtifact, feedbackArtifact, lockedArtifact, evidenceArtifact] = loadedArtifacts as [
        ImmutableArtifact, ImmutableArtifact, ImmutableArtifact, ImmutableArtifact, ImmutableArtifact, ImmutableArtifact, ImmutableArtifact,
      ];
      const evidenceCitations = evidenceCitationSets(evidenceArtifact);
      assertEvidenceBundleClinicalIdentity(evidenceArtifact.queryProjection, {
        artifactRef: evidenceArtifact.artifactRef,
        semanticDigest: evidenceArtifact.semanticDigest,
      });
      assertLockedSnapshotClinicalIdentity(lockedArtifact.queryProjection, {
        artifactRef: lockedArtifact.artifactRef,
        semanticDigest: lockedArtifact.semanticDigest,
        schemaVersion: lockedArtifact.schemaVersion,
      });
      assertNativePublicationIdentities({
        terminal,
        verification: verificationArtifact,
        candidate: candidateArtifact,
        sourceCandidate: sourceCandidateArtifact,
        review: reviewArtifact,
        feedback: feedbackArtifact,
      });
      const assertOutput = async (event: RunEvent, artifact: ImmutableArtifact, refKey: string, digestKey: string, kinds: readonly string[]): Promise<void> => {
        if (event.stageKey === undefined || !kinds.includes(artifact.artifactKind)
          || artifact.artifactRef !== refs(event)[refKey]
          || artifact.semanticDigest !== digests(event)[digestKey]) throw new Error("publication_lineage_output_mismatch");
        const outputs = await listOutputs(event.stageKey);
        const output = outputs.find((candidate) => candidate.artifactRef === artifact.artifactRef);
        if (output === undefined || output.runId !== run.runId || output.artifact.artifactKind !== artifact.artifactKind
          || output.artifact.semanticDigest !== artifact.semanticDigest || output.artifact.bindingDigest !== artifact.bindingDigest) {
          throw new Error("publication_lineage_output_mismatch");
        }
      };
      const outputAssertions = [
        () => assertOutput(finalEvent, verificationArtifact, "final_verification_ref", "final_verification_digest", ["final_verification"]),
        () => assertOutput(sourceCandidateEvent, sourceCandidateArtifact, "source_candidate_ref", "source_candidate_digest", ["candidate_package"]),
        () => assertOutput(candidateEvent, candidateArtifact, "current_candidate_ref", "current_candidate_digest", ["candidate_package", "candidate_revision"]),
        () => assertOutput(safetyEvent, reviewArtifact, "safety_review_ref", "safety_review_digest", ["safety_review"]),
        () => assertOutput(safetyEvent, feedbackArtifact, "safety_feedback_ref", "safety_feedback_digest", ["safety_feedback"]),
        () => assertOutput(lockedEvent, lockedArtifact, "locked_snapshot_ref", "locked_snapshot_digest", ["locked_snapshot"]),
        () => assertOutput(evidenceEvent, evidenceArtifact, "evidence_bundle_ref", "evidence_bundle_digest", ["evidence_bundle"]),
        () => assertOutput(terminalEvent, terminal, "terminal_package_ref", "terminal_package_digest", ["terminal_package"]),
      ];
      if (client === undefined) await Promise.all(outputAssertions.map((assertion) => assertion()));
      else for (const assertion of outputAssertions) await assertion();
      const object = (value: JsonValue): Record<string, any> => {
        if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("publication_lineage_object_invalid");
        return value as Record<string, any>;
      };
      const terminalBody = object(terminal.queryProjection);
      const verification = object(verificationArtifact.queryProjection);
      const checked = object(verification.checked_refs);
      const candidateEnvelope = object(candidateArtifact.queryProjection);
      const candidate = object(candidateEnvelope.candidate_package ?? candidateEnvelope);
      const sourceCandidateEnvelope = object(sourceCandidateArtifact.queryProjection);
      const sourceCandidate = object(sourceCandidateEnvelope.candidate_package ?? sourceCandidateEnvelope);
      const revision = object(candidate.revision_metadata);
      const review = object(reviewArtifact.queryProjection);
      const attestation = object(review.source_safety_attestation);
      const feedback = object(feedbackArtifact.queryProjection);
      const locked = object(lockedArtifact.queryProjection);
      const evidence = object(evidenceArtifact.queryProjection);
      const binding = object(verification.binding);
      const terminalCitations = terminalEvidenceRefs(terminal.queryProjection);
      if ([...terminalCitations.patient].some((ref) => !evidenceCitations.patient.has(ref))
        || [...terminalCitations.knowledge].some((ref) => !evidenceCitations.knowledge.has(ref))
        || [...terminalCitations.generic].some((ref) => !evidenceCitations.all.has(ref))) {
        throw new Error("publication_terminal_evidence_ref_unbound");
      }
      for (const ref of new Set([...terminalCitations.patient, ...terminalCitations.knowledge, ...terminalCitations.generic])) {
        const citation = await requireArtifact(ref);
        if (citation.artifactKind !== "citation"
          || citation.artifactRef !== ref
          || citation.semanticDigest !== digestCanonical({ citation: ref })
          || canonicalJson(citation.queryProjection) !== canonicalJson({ citation: ref })
          || (client === undefined
            ? await this.artifacts.isRevoked(ref)
            : (await client.query<{ artifact_ref: string }>(
              "SELECT artifact_ref FROM oncoloop_artifact_revocations WHERE artifact_ref = $1",
              [ref],
            )).rowCount !== 0)) {
          throw new Error("publication_citation_integrity_invalid");
        }
      }
      const sameDigest = (left: unknown, right: unknown): boolean => typeof left === "string" && typeof right === "string"
        && left.replace(/^sha256:/, "") === right.replace(/^sha256:/, "");
      const exact = (artifact: ImmutableArtifact, expected: string | undefined): boolean => sameDigest(artifact.semanticDigest, expected);
      if (terminalBody.source_final_verification_ref !== verificationArtifact.artifactRef
        || !sameDigest(terminalBody.source_final_verification_digest, verification.final_verification_digest)
        || !sameDigest(verification.final_verification_digest, verificationArtifact.semanticDigest)
        || checked.candidate_package_ref !== candidateArtifact.artifactRef
        || !sameDigest(checked.candidate_package_digest, candidateArtifact.semanticDigest)
        || checked.safety_review_ref !== reviewArtifact.artifactRef
        || checked.safety_feedback_ref !== feedbackArtifact.artifactRef
        || checked.locked_snapshot_ref !== lockedArtifact.artifactRef
        || checked.evidence_bundle_ref !== evidenceArtifact.artifactRef
        || locked.locked !== true
        || locked.patient_id !== binding.patient_id
        || locked.snapshot_id !== binding.snapshot_id
        || !sameDigest(locked.snapshot_digest, binding.snapshot_digest)
        || evidence.evidence_bundle_id !== binding.evidence_bundle_id
        || !sameDigest(evidence.evidence_bundle_digest, binding.evidence_bundle_digest)
        || !sameDigest(lockedArtifact.semanticDigest, binding.snapshot_digest)
        || !sameDigest(evidenceArtifact.semanticDigest, binding.evidence_bundle_digest)
        || revision.source_candidate_package_digest !== verification.source_candidate_package_digest
        || sourceCandidate.candidate_package_id !== verification.source_candidate_package_id
        || sourceCandidate.package_digest !== verification.source_candidate_package_digest
        || !exact(sourceCandidateArtifact, digests(sourceCandidateEvent).source_candidate_digest)
        || attestation.safety_review_ref !== reviewArtifact.artifactRef
        || attestation.safety_feedback_ref !== feedbackArtifact.artifactRef
        || attestation.source_candidate_package_id !== feedback.source_candidate_package_id
        || attestation.source_candidate_package_digest !== feedback.source_candidate_package_digest
        || attestation.source_candidate_package_digest !== verification.source_candidate_package_digest
        || !exact(verificationArtifact, digests(finalEvent).final_verification_digest)
        || !exact(candidateArtifact, digests(candidateEvent).current_candidate_digest)
        || !exact(reviewArtifact, digests(safetyEvent).safety_review_digest)
        || !exact(feedbackArtifact, digests(safetyEvent).safety_feedback_digest)
        || inputRefs.terminal_package !== terminal.artifactRef
        || inputDigests.terminal_package !== terminal.semanticDigest
        || inputRefs.final_verification !== verificationArtifact.artifactRef
        || inputDigests.final_verification !== verificationArtifact.semanticDigest
        || inputRefs.current_candidate !== candidateArtifact.artifactRef
        || inputDigests.current_candidate !== candidateArtifact.semanticDigest
        || inputRefs.safety_review !== reviewArtifact.artifactRef
        || inputDigests.safety_review !== reviewArtifact.semanticDigest) {
        throw new Error("publication_lineage_mismatch");
      }
    } catch (error) {
      if (error instanceof PersistenceError && error.code === "DATABASE_UNAVAILABLE") throw error;
      throw new PersistenceError("PUBLICATION_INTEGRITY_ERROR", { cause: error });
    }
  }

  private async assertPublicationArtifact(client: PoolClient, publication: TerminalPublication): Promise<void> {
    assertDigest(publication.artifactDigest);
    const result = await client.query<{ artifact_kind: string; semantic_digest: string }>(
      "SELECT artifact_kind, semantic_digest FROM oncoloop_artifacts WHERE artifact_ref = $1 FOR SHARE",
      [publication.artifactRef],
    );
    const artifact = result.rows[0];
    if (artifact === undefined
      || artifact.artifact_kind !== publication.artifactKind
      || artifact.semantic_digest !== publication.artifactDigest) {
      throw new PersistenceError("PUBLICATION_INTEGRITY_ERROR");
    }
  }

  private async assertPublicationLineageBeforeCommit(
    client: PoolClient,
    run: RunRecord,
    publication: TerminalPublication,
  ): Promise<void> {
    if (this.artifacts === undefined) throw new PersistenceError("PUBLICATION_INTEGRITY_ERROR");
    await client.query("SELECT event_id FROM oncoloop_run_events WHERE run_id = $1 FOR SHARE", [run.runId]);
    await client.query("SELECT origin_stage_key, output_slot FROM oncoloop_stage_artifact_outputs WHERE run_id = $1 FOR SHARE", [run.runId]);
    await client.query(
      `SELECT artifact_ref FROM oncoloop_artifacts
       WHERE artifact_ref = $2 OR artifact_ref IN (
         SELECT artifact_ref FROM oncoloop_stage_artifact_outputs WHERE run_id = $1
       ) FOR SHARE`,
      [run.runId, publication.artifactRef],
    );
    const terminal = await this.artifacts.requireByRefWithClient(client, publication.artifactRef);
    const events = (await client.query<EventRow>("SELECT * FROM oncoloop_run_events WHERE run_id = $1 ORDER BY sequence", [run.runId])).rows.map(mapEvent);
    const evidenceEvent = events.find((event) => event.stage === "evidence_bundle_ready" && event.transition === "completed");
    const evidenceRef = (evidenceEvent?.outputRefs as Record<string, JsonValue> | undefined)?.evidence_bundle_ref;
    if (typeof evidenceRef !== "string") throw new PersistenceError("PUBLICATION_INTEGRITY_ERROR");
    const evidence = await this.artifacts.requireByRefWithClient(client, evidenceRef);
    let available: EvidenceCitationSets;
    try {
      available = evidenceCitationSets(evidence);
    } catch (error) {
      throw new PersistenceError("PUBLICATION_INTEGRITY_ERROR", { cause: error });
    }
    const terminalRefs = terminalEvidenceRefs(terminal.queryProjection);
    const refs = [...new Set([...terminalRefs.patient, ...terminalRefs.knowledge, ...terminalRefs.generic])];
    if (refs.some((ref) => !available.all.has(ref))) throw new PersistenceError("PUBLICATION_INTEGRITY_ERROR");
    if (refs.length > 0) {
      await lockCitationRefs(client, refs);
      const locked = await client.query<{ artifact_ref: string }>(
        "SELECT artifact_ref FROM oncoloop_artifacts WHERE artifact_ref = ANY($1::text[]) FOR SHARE",
        [refs],
      );
      if (locked.rowCount !== refs.length) throw new PersistenceError("PUBLICATION_INTEGRITY_ERROR");
      const revoked = await client.query(
        "SELECT artifact_ref FROM oncoloop_artifact_revocations WHERE artifact_ref = ANY($1::text[]) FOR SHARE",
        [refs],
      );
      if (revoked.rowCount !== 0) throw new PersistenceError("PUBLICATION_INTEGRITY_ERROR");
    }
    await this.assertPublishedLineage(run, terminal, client);
  }
}

export class PostgresIdempotencyRepository {
  private readonly ledger: PostgresRunLedger;

  constructor(ledger: PostgresRunLedger) {
    this.ledger = ledger;
  }

  async assertRunFingerprint(runId: string, inputFingerprint: string): Promise<RunRecord | undefined> {
    const run = await this.ledger.getRun(runId);
    if (run !== undefined && run.inputFingerprint !== inputFingerprint) {
      throw new PersistenceError("IDEMPOTENCY_FINGERPRINT_CONFLICT");
    }
    return run;
  }

  async resolveStageReplay(
    stageKey: string,
    expected: Pick<FinalizeStageInput, "runId" | "stage" | "inputFingerprint" | "inputBindingDigest" | "operationInputDigest">,
  ): Promise<StageResult | undefined> {
    const result = await this.ledger.getStageResult(stageKey);
    if (result !== undefined && (
      result.runId !== expected.runId
      || result.stage !== expected.stage
      || result.inputFingerprint !== expected.inputFingerprint
      || result.inputBindingDigest !== expected.inputBindingDigest
      || result.operationInputDigest !== expected.operationInputDigest
    )) {
      throw new PersistenceError("STAGE_IDEMPOTENCY_CONFLICT");
    }
    return result;
  }
}
