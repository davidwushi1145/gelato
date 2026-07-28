export const SNAPSHOT_STAGES = Object.freeze([
  "preflight_validated",
  "case_loaded",
  "case_timeline_loaded",
  "semantic_features_loaded",
  "knowledge_context_issued",
  "evidence_bundle_ready",
  "patient_state_draft_ready",
  "patient_state_validated",
  "patient_state_locked",
  "planner_context_ready",
  "candidate_package_ready",
  "candidate_ranked",
  "safety_reviewed",
  "candidate_revised",
  "final_verified",
  "terminal_package_built",
  "persisted",
] as const);

export type SnapshotStage = (typeof SNAPSHOT_STAGES)[number];
export type SnapshotState = "created" | SnapshotStage | "terminated";

const successor = new Map<SnapshotState, SnapshotState>([
  ["created", SNAPSHOT_STAGES[0]],
  ...SNAPSHOT_STAGES.slice(0, -1).map((stage, index) => [stage, SNAPSHOT_STAGES[index + 1]!] as const),
  ["persisted", "terminated"],
]);

export function isSnapshotStage(value: string): value is SnapshotStage {
  return (SNAPSHOT_STAGES as readonly string[]).includes(value);
}

export function nextSnapshotState(state: SnapshotState): SnapshotState | undefined {
  return successor.get(state);
}

export function assertSnapshotSuccessTransition(from: SnapshotState, to: SnapshotState): void {
  if (nextSnapshotState(from) !== to) throw new Error(`illegal_snapshot_transition:${from}->${to}`);
}

export function assertCompletedStagePrefix(stages: readonly string[], currentStage: SnapshotStage): void {
  const expected = SNAPSHOT_STAGES.slice(0, SNAPSHOT_STAGES.indexOf(currentStage));
  if (stages.length !== expected.length || stages.some((stage, index) => stage !== expected[index])) {
    throw new Error(`snapshot_stage_prefix_invalid:${currentStage}`);
  }
}
