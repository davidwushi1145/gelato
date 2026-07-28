import type { JsonValue } from "./canonical-identity.js";

export const executionStatuses = ["running", "completed", "blocked", "failed", "unavailable"] as const;
export type ExecutionStatus = (typeof executionStatuses)[number];
export type TerminalTechnicalStatus = Exclude<ExecutionStatus, "running">;

export interface RunRecord {
  runId: string;
  inputFingerprint: string;
  pipelineVersion: string;
  scenarioId: string;
  caseId: string;
  patientId: string;
  landmarkId: string;
  objectiveId: string;
  trustedTime: Date;
  currentStage: string;
  executionStatus: ExecutionStatus;
  failedStage?: string;
  errorCode?: string;
  errorRetryable?: boolean;
  revisionRound: number;
  terminalArtifactRef?: string;
  terminalArtifactDigest?: string;
  terminalArtifactKind?: string;
  version: number;
  executionEpoch: number;
  currentAttemptId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface StartOrResumeRunInput {
  runId: string;
  inputFingerprint: string;
  pipelineVersion: string;
  scenarioId: string;
  caseId: string;
  patientId: string;
  landmarkId: string;
  objectiveId: string;
  initialStage: string;
  attemptId: string;
  trustedTime?: Date | string;
  runnerMetadata?: JsonValue;
}

export interface RunEvent {
  eventId: string;
  runId: string;
  sequence: number;
  stage: string;
  stageKey?: string;
  inputBindingDigest?: string;
  operationInputDigest?: string;
  transition: "started" | TerminalTechnicalStatus;
  technicalStatus?: TerminalTechnicalStatus;
  componentVersions: JsonValue;
  inputRefs: JsonValue;
  inputDigests: JsonValue;
  outputRefs: JsonValue;
  outputDigests: JsonValue;
  decisionCode?: string;
  errorCode?: string;
  durationMs?: number;
  executionEpoch: number;
  createdAt: Date;
}

export interface AppendStartedEventInput {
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
}

export interface TerminalPublication {
  artifactRef: string;
  artifactDigest: string;
  artifactKind: string;
}

export interface FinalizeStageInput {
  runId: string;
  attemptId: string;
  executionEpoch: number;
  stageKey: string;
  stage: string;
  inputFingerprint: string;
  inputBindingDigest: string;
  operationInputDigest: string;
  technicalStatus: TerminalTechnicalStatus;
  safeOutputs?: JsonValue;
  inputRefs?: JsonValue;
  inputDigests?: JsonValue;
  outputRefs?: JsonValue;
  outputDigests?: JsonValue;
  componentVersions?: JsonValue;
  decisionCode?: string;
  errorCode?: string;
  retryCount?: number;
  retryable?: boolean;
  durationMs?: number;
  nextStage?: string;
  publication?: TerminalPublication;
}

export interface StageResult {
  stageKey: string;
  runId: string;
  stage: string;
  inputFingerprint: string;
  inputBindingDigest: string;
  operationInputDigest: string;
  technicalStatus: TerminalTechnicalStatus;
  safeOutputs: JsonValue;
  outputRefs: JsonValue;
  outputDigests: JsonValue;
  retryCount: number;
  retryable: boolean;
  errorCode?: string;
  executionEpoch: number;
  createdAt: Date;
}
