import type { JsonValue } from "./canonical-identity.js";

export interface ExecutionOwnership {
  runId: string;
  attemptId: string;
  executionEpoch: number;
}

export interface ImmutableArtifact {
  artifactRef: string;
  refLookupKey: string;
  refKind: string;
  artifactKind: string;
  schemaVersion: string;
  semanticDigest: string;
  bindingDigest: string;
  exactStorageDigest: string;
  canonicalText: string;
  queryProjection: JsonValue;
  firstCreatedAt: Date;
}

export interface StageArtifactOutput {
  originStageKey: string;
  outputSlot: string;
  runId: string;
  attemptId: string;
  artifactRef: string;
  expectedKind: string;
  expectedDigest: string;
  expectedBindingDigest: string;
  inputBindingDigest: string;
  executionEpoch: number;
  createdAt: Date;
  artifact: ImmutableArtifact;
}

export interface PutArtifactInput extends ExecutionOwnership {
  artifactRef: string;
  refLookupKey?: string;
  refKind: string;
  artifactKind: string;
  schemaVersion: string;
  semanticDigest: string;
  bindingDigest: string;
  canonicalText: string;
  queryProjection?: JsonValue;
  originStageKey?: string;
  outputSlot?: string;
  inputBindingDigest?: string;
  afterDurableOutput?: (outputSlot: string) => void | Promise<void>;
  beforeDurableOutput?: (outputSlot: string) => void | Promise<void>;
}

export interface AdoptOutputDeclaration {
  outputSlot: string;
  expectedKind: string;
  expectedDigest?: string;
  expectedBindingDigest?: string;
}

export type AdoptedOutputValidator = (outputs: readonly StageArtifactOutput[]) => void | Promise<void>;
