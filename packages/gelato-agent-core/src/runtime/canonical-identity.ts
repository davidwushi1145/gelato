import {
  canonicalizePersistenceJsonV1,
  sha256HexCanonicalPersistenceJsonV1,
  sha256HexV1,
} from "@gelato/schemas";
import { PersistenceError } from "./errors.js";

export type JsonPrimitive = null | boolean | number | string;
export type JsonValue = JsonPrimitive | JsonValue[] | { readonly [key: string]: JsonValue };

export function canonicalJson(value: unknown): string {
  try {
    return canonicalizePersistenceJsonV1(value);
  } catch (error) {
    throw new PersistenceError("INVALID_ARGUMENT", { cause: error });
  }
}

export function parseAndVerifyCanonicalJson(text: string): JsonValue {
  try {
    const parsed: unknown = JSON.parse(text);
    if (canonicalJson(parsed) !== text) throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
    return parsed as JsonValue;
  } catch (error) {
    if (error instanceof PersistenceError && error.code === "ARTIFACT_INTEGRITY_ERROR") throw error;
    throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR", { cause: error });
  }
}

export function sha256Hex(value: string | Uint8Array): string {
  return sha256HexV1(value);
}

export function digestCanonical(value: unknown): string {
  try {
    return sha256HexCanonicalPersistenceJsonV1(value);
  } catch (error) {
    throw new PersistenceError("INVALID_ARGUMENT", { cause: error });
  }
}

function domainDigest(domain: string, value: unknown): string {
  return sha256Hex(`${domain}\0${canonicalJson(value)}`);
}

export interface SemanticRunIdentity {
  pipelineVersion: string;
  scenarioId: string;
  caseId: string;
  patientId: string;
  landmarkId: string;
  objectiveId: string;
}

export function deriveRunId(identity: SemanticRunIdentity): string {
  return `run_v1_${domainDigest("oncoloop.run-id.v1", {
    pipelineVersion: identity.pipelineVersion,
    scenarioId: identity.scenarioId,
    caseId: identity.caseId,
    patientId: identity.patientId,
    landmarkId: identity.landmarkId,
    objectiveId: identity.objectiveId,
  })}`;
}

export interface StageInputBinding {
  role: string;
  ref: string;
  digest: string;
}

export function normalizeStageBindings(bindings: readonly StageInputBinding[]): readonly StageInputBinding[] {
  const ordered = [...bindings].sort((left, right) => left.role.localeCompare(right.role));
  for (let index = 0; index < ordered.length; index += 1) {
    const current = ordered[index];
    if (current === undefined || current.role.length === 0 || current.ref.length === 0 || !/^[0-9a-f]{64}$/.test(current.digest)) {
      throw new PersistenceError("INVALID_ARGUMENT");
    }
    if (index > 0 && ordered[index - 1]?.role === current.role) throw new PersistenceError("INVALID_ARGUMENT");
  }
  return ordered;
}

export function deriveInputBindingDigest(bindings: readonly StageInputBinding[]): string {
  return domainDigest("oncoloop.input-bindings.v1", normalizeStageBindings(bindings));
}

export interface StageIdentityInput {
  runId: string;
  stage: string;
  inputBindings: readonly StageInputBinding[];
  operationInputDigest: string;
  inputFingerprint: string;
  pipelineVersion: string;
  policyVersions: Readonly<Record<string, string>>;
  promptVersions: Readonly<Record<string, string>>;
  toolVersions: Readonly<Record<string, string>>;
}

export function deriveStageKey(input: StageIdentityInput): string {
  const inputBindings = normalizeStageBindings(input.inputBindings);
  return `stage_v1_${domainDigest("oncoloop.stage-key.v1", {
    run_id: input.runId,
    stage: input.stage,
    input_bindings: inputBindings,
    input_binding_digest: deriveInputBindingDigest(inputBindings),
    operation_input_digest: input.operationInputDigest,
    input_fingerprint: input.inputFingerprint,
    pipeline_version: input.pipelineVersion,
    policy_versions: input.policyVersions,
    prompt_versions: input.promptVersions,
    tool_versions: input.toolVersions,
  })}`;
}

export function deriveAdvisoryLockKey(runId: string): bigint {
  const digest = Buffer.from(sha256Hex(`oncoloop.run-lock.v1\0${runId}`).slice(0, 16), "hex");
  return digest.readBigInt64BE(0);
}

export function deriveDeterministicEventId(runId: string, stage: string, transition: string): string {
  return `event_v1_${domainDigest("oncoloop.run-event.v1", { run_id: runId, stage, transition })}`;
}
