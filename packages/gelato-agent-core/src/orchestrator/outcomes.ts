import type { SnapshotStage } from "./stage-machine.js";

export const CLINICAL_TERMINAL_KINDS = [
  "Recommendation",
  "HumanReview",
  "NeedMoreInformation",
  "ConflictEvidence",
  "Abstention",
] as const;

export type ClinicalTerminalKind = (typeof CLINICAL_TERMINAL_KINDS)[number];

export interface ClinicalSnapshotOutcome {
  readonly kind: "ClinicalTerminal";
  readonly runId: string;
  readonly packageKind: ClinicalTerminalKind;
  readonly terminalPackageRef: string;
  readonly terminalPackageDigest: string;
}

export interface PipelineFailureOutcome {
  readonly kind: "PipelineFailure";
  readonly runId: string;
  readonly status: "blocked" | "failed" | "unavailable";
  readonly failedStage: SnapshotStage;
  readonly errorCode: string;
  readonly retryable: boolean;
}

export type SnapshotOutcome = ClinicalSnapshotOutcome | PipelineFailureOutcome;

export function isClinicalTerminalKind(value: unknown): value is ClinicalTerminalKind {
  return typeof value === "string" && (CLINICAL_TERMINAL_KINDS as readonly string[]).includes(value);
}
