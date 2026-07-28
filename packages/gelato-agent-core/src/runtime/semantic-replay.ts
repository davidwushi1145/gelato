import { canonicalJson, digestCanonical } from "./canonical-identity.js";
import type { SnapshotCheckpoint } from "../orchestrator/stage-executor.js";
import { SNAPSHOT_STAGES, type SnapshotStage } from "../orchestrator/stage-machine.js";

export interface SemanticReplayCheckpoint {
  readonly stage: SnapshotStage;
  readonly checkpoint: SnapshotCheckpoint;
}

export interface SemanticReplayTerminal {
  readonly artifactRef: string;
  readonly artifactDigest: string;
  readonly artifactKind: string;
  readonly canonicalText: string;
}

export interface SemanticReplaySnapshot {
  readonly comparatorVersion: "snapshot_semantic_replay.v1";
  readonly inputFingerprint: string;
  readonly checkpoints: readonly SemanticReplayCheckpoint[];
  readonly terminal: SemanticReplayTerminal;
  readonly canonicalText: string;
  readonly semanticDigest: string;
}

export interface SemanticReplayComparison {
  readonly equivalent: boolean;
  readonly cleanDigest: string;
  readonly replayDigest: string;
}

const ATTEMPT_LOCAL_IDENTITY_FIELDS = new Set(["validation_id"]);

function normalizeCheckpoint(checkpoint: SnapshotCheckpoint): SnapshotCheckpoint {
  return Object.freeze({
    identities: Object.freeze(Object.fromEntries(
      Object.entries(checkpoint.identities).filter(([key]) => !ATTEMPT_LOCAL_IDENTITY_FIELDS.has(key)),
    )),
    refs: Object.freeze({ ...checkpoint.refs }),
    digests: Object.freeze({ ...checkpoint.digests }),
    versions: Object.freeze({ ...checkpoint.versions }),
    decisions: Object.freeze({ ...checkpoint.decisions }),
  });
}

export function createSemanticReplaySnapshot(input: {
  readonly inputFingerprint: string;
  readonly checkpoints: readonly SemanticReplayCheckpoint[];
  readonly terminal: SemanticReplayTerminal;
}): SemanticReplaySnapshot {
  if (!/^[0-9a-f]{64}$/.test(input.inputFingerprint) || !/^(?:sha256:)?[0-9a-f]{64}$/.test(input.terminal.artifactDigest)) {
    throw new Error("semantic_replay_identity_invalid");
  }
  const checkpointByStage = new Map(input.checkpoints.map((entry) => [entry.stage, entry.checkpoint]));
  if (checkpointByStage.size !== SNAPSHOT_STAGES.length || input.checkpoints.length !== SNAPSHOT_STAGES.length) {
    throw new Error("semantic_replay_checkpoint_set_incomplete");
  }
  const checkpoints = Object.freeze(SNAPSHOT_STAGES.map((stage) => {
    const checkpoint = checkpointByStage.get(stage);
    if (checkpoint === undefined) throw new Error(`semantic_replay_checkpoint_missing:${stage}`);
    return Object.freeze({ stage, checkpoint: normalizeCheckpoint(checkpoint) });
  }));
  const semantic = {
    comparator_version: "snapshot_semantic_replay.v1",
    input_fingerprint: input.inputFingerprint,
    checkpoints,
    terminal: input.terminal,
  };
  const canonicalText = canonicalJson(semantic);
  return Object.freeze({
    comparatorVersion: "snapshot_semantic_replay.v1",
    inputFingerprint: input.inputFingerprint,
    checkpoints,
    terminal: Object.freeze({ ...input.terminal }),
    canonicalText,
    semanticDigest: digestCanonical(semantic),
  });
}

export function compareSemanticReplay(
  clean: SemanticReplaySnapshot,
  replay: SemanticReplaySnapshot,
): SemanticReplayComparison {
  return Object.freeze({
    equivalent: clean.canonicalText === replay.canonicalText && clean.semanticDigest === replay.semanticDigest,
    cleanDigest: clean.semanticDigest,
    replayDigest: replay.semanticDigest,
  });
}
