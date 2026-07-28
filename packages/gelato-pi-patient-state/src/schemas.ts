const Closed = { additionalProperties: false } as const;
const Identifier = { type: "string", minLength: 1, maxLength: 160, pattern: "^[A-Za-z0-9_.:-]+$" } as const;
const Text = { type: "string", maxLength: 100000 } as const;
const LockedSnapshotObject = {
  type: "object",
  properties: {
    locked: { const: true },
    snapshot_digest: { type: "string", minLength: 1, maxLength: 200 },
    state_version: { type: "string", minLength: 1, maxLength: 200 },
    validation_id: { type: "string", minLength: 1, maxLength: 240 },
  },
  required: ["locked", "snapshot_digest", "state_version", "validation_id"],
  additionalProperties: true,
} as const;

export const BuildPatientStateSnapshotParams = {
  type: "object",
  properties: {
    patient_id: Identifier,
    landmark_time: { type: "string", maxLength: 80 },
    evidence_bundle: { type: "object", additionalProperties: true },
    semantic_features: { type: "array", items: { type: "object", additionalProperties: true }, maxItems: 200 },
    derived_memory: { type: "array", items: { type: "object", additionalProperties: true }, maxItems: 200 },
    notes: Text,
  },
  required: ["patient_id"],
  ...Closed,
} as const;

export const ValidatePatientStateSnapshotParams = {
  type: "object",
  properties: {
    snapshot: { type: "object", additionalProperties: true },
  },
  required: ["snapshot"],
  ...Closed,
} as const;

export const LockPatientStateSnapshotParams = {
  type: "object",
  properties: {
    snapshot: { type: "object", additionalProperties: true },
    validation: { type: "object", additionalProperties: true },
  },
  required: ["snapshot", "validation"],
  ...Closed,
} as const;

export const GetLockedPatientStateSnapshotParams = {
  type: "object",
  properties: {
    snapshot_id: Identifier,
    patient_id: Identifier,
    landmark_time: { type: "string", maxLength: 80 },
  },
  anyOf: [
    { required: ["snapshot_id"] },
    { required: ["patient_id"] },
  ],
  ...Closed,
} as const;

export const DiffPatientStateSnapshotsParams = {
  type: "object",
  properties: {
    before: LockedSnapshotObject,
    after: LockedSnapshotObject,
  },
  required: ["before", "after"],
  ...Closed,
} as const;

export const ComputeBeliefDeviationParams = {
  type: "object",
  properties: {
    snapshot: LockedSnapshotObject,
    baseline_snapshot: LockedSnapshotObject,
  },
  required: ["snapshot"],
  ...Closed,
} as const;
