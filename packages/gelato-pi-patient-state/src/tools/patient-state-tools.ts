import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  BuildPatientStateSnapshotParams,
  ComputeBeliefDeviationParams,
  DiffPatientStateSnapshotsParams,
  GetLockedPatientStateSnapshotParams,
  LockPatientStateSnapshotParams,
  ValidatePatientStateSnapshotParams,
} from "../schemas.ts";
import { PUBLIC_PATIENT_STATE_TOOL_NAMES, type LockedPatientStateSnapshot, type PatientStateSnapshotDraft, type PatientStateToolDetails, type PatientStateToolName } from "../types.ts";
import { makePatientStateResult } from "../result.ts";
import { buildSnapshotDraft, computeBeliefDeviation, diffSnapshots, evidenceCoverage, getLockedSnapshot, lockSnapshotDraft, snapshotCounts, validateSnapshotDraft } from "../snapshot.ts";
import { defaultSnapshotStore, type SnapshotStore } from "../stores/snapshot-store.ts";
import type { PatientStatePipelineInput } from "../pipeline/index.ts";

export interface PatientStateToolOptions {
  snapshotStore?: SnapshotStore;
}

type AnyArgs = Record<string, any>;

function asArgs(args: unknown): AnyArgs {
  return (args ?? {}) as AnyArgs;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function isLockedSnapshot(value: unknown): value is LockedPatientStateSnapshot {
  const snapshot = value as Partial<LockedPatientStateSnapshot> | undefined;
  return snapshot?.locked === true
    && typeof snapshot.snapshot_digest === "string"
    && typeof snapshot.state_version === "string"
    && typeof snapshot.validation_id === "string";
}

interface EvidenceBundleNormalization {
  bundle?: PatientStatePipelineInput["evidence_bundle"];
  error?: {
    reason: string;
    message: string;
    warnings: string[];
  };
}

function normalizeWarnings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function normalizeEvidenceBundleInput(value: unknown): EvidenceBundleNormalization {
  const record = asRecord(value);
  const details = asRecord(record?.details);
  const detailsStatus = typeof details?.status === "string" ? details.status : undefined;
  const topLevelStatus = typeof record?.status === "string" ? record.status : undefined;
  const status = detailsStatus ?? topLevelStatus;
  if (status === "blocked" || status === "failed" || status === "unavailable") {
    return {
      error: {
        reason: "evidence_tool_result_not_successful",
        message: `Cannot build PatientStateSnapshot from upstream evidence tool result with status ${status}.`,
        warnings: [`upstream_evidence_status:${status}`],
      },
    };
  }
  if (details && detailsStatus === "passed") {
    if (Array.isArray(details.items)) {
      return {
        bundle: {
          items: details.items as Array<Record<string, unknown>>,
          warnings: normalizeWarnings(details.warnings),
        },
      };
    }
    return {
      error: {
        reason: "evidence_tool_result_missing_items",
        message: "Cannot build PatientStateSnapshot from passed upstream evidence tool result without details.items.",
        warnings: ["upstream_evidence_status:passed", "upstream_evidence_missing_items"],
      },
    };
  }
  if (topLevelStatus === "passed") {
    return {
      error: {
        reason: "evidence_tool_result_missing_items",
        message: "Cannot build PatientStateSnapshot from passed upstream evidence tool result without strict details.status and details.items.",
        warnings: ["upstream_evidence_status:passed", "upstream_evidence_missing_items"],
      },
    };
  }
  if (status) {
    return {
      error: {
        reason: "evidence_tool_result_not_successful",
        message: `Cannot build PatientStateSnapshot from upstream evidence tool result with unsupported status ${status}.`,
        warnings: [`upstream_evidence_status:${status}`],
      },
    };
  }
  return { bundle: value as PatientStatePipelineInput["evidence_bundle"] };
}

function tool(toolName: PatientStateToolName, label: string, description: string, parameters: AgentTool<any, PatientStateToolDetails>["parameters"], execute: AgentTool<any, PatientStateToolDetails>["execute"]): AgentTool<any, PatientStateToolDetails> {
  return { name: toolName, label, description, parameters, executionMode: "parallel", execute };
}

export function createPatientStateTools(options: PatientStateToolOptions = {}): AgentTool<any, PatientStateToolDetails>[] {
  const snapshotStore = options.snapshotStore ?? defaultSnapshotStore;

  const buildSnapshot = tool(PUBLIC_PATIENT_STATE_TOOL_NAMES[0], "Build patient state snapshot", "Build an evidence-bound unlocked PatientStateSnapshot draft with versioned pipeline trace.", BuildPatientStateSnapshotParams, async (_id, argsUnknown) => {
    const args = asArgs(argsUnknown);
    const normalizedEvidenceBundle = normalizeEvidenceBundleInput(args.evidence_bundle);
    if (normalizedEvidenceBundle.error) {
      return makePatientStateResult("pi_patient_state.build_snapshot", "failed", normalizedEvidenceBundle.error.message, {
        reason: normalizedEvidenceBundle.error.reason,
        warnings: normalizedEvidenceBundle.error.warnings,
      });
    }
    const state = buildSnapshotDraft({
      patient_id: String(args.patient_id),
      landmark_time: typeof args.landmark_time === "string" ? args.landmark_time : undefined,
      evidence_bundle: normalizedEvidenceBundle.bundle,
      semantic_features: Array.isArray(args.semantic_features) ? args.semantic_features : [],
      derived_memory: Array.isArray(args.derived_memory) ? args.derived_memory : [],
      notes: typeof args.notes === "string" ? args.notes : undefined,
    });
    const coverage = evidenceCoverage(state);
    return makePatientStateResult("pi_patient_state.build_snapshot", "passed", `Built PatientStateSnapshot draft ${state.snapshot_id} with ${coverage.total_atoms} atom(s).`, {
      patient_id: state.patient_id,
      snapshot_id: state.snapshot_id,
      trace_id: state.pipeline_trace?.trace_id,
      pipeline_trace: state.pipeline_trace,
      state,
      atom_counts: snapshotCounts(state),
      evidence_coverage: coverage,
      unresolved_conflicts: state.pipeline_trace ? undefined : [],
      missing_information: state.uncertainty.map((atom) => atom.uncertainty?.explanation ?? atom.assertion),
      review_flags: state.review_flags,
      warnings: [],
    });
  });

  const validateSnapshot = tool(PUBLIC_PATIENT_STATE_TOOL_NAMES[1], "Validate patient state snapshot", "Read-only fail-closed validation for a PatientStateSnapshot draft.", ValidatePatientStateSnapshotParams, async (_id, argsUnknown) => {
    const args = asArgs(argsUnknown);
    const validation = validateSnapshotDraft(args.snapshot);
    return makePatientStateResult("pi_patient_state.validate_snapshot", validation.valid ? "passed" : "failed", validation.valid ? "PatientStateSnapshot draft is lock-ready." : `PatientStateSnapshot draft has ${validation.violations.length} validation issue(s).`, {
      patient_id: typeof args.snapshot?.patient_id === "string" ? args.snapshot.patient_id : undefined,
      snapshot_id: typeof args.snapshot?.snapshot_id === "string" ? args.snapshot.snapshot_id : undefined,
      validation_id: validation.validation_id,
      validation,
      violations: validation.violations,
      missing_information: validation.missing_information,
      unresolved_conflicts: validation.unresolved_conflicts,
      review_flags: validation.review_flags,
    });
  });

  const lockSnapshot = tool(PUBLIC_PATIENT_STATE_TOOL_NAMES[2], "Lock patient state snapshot", "Lock a validated PatientStateSnapshot into an immutable versioned PBS.", LockPatientStateSnapshotParams, async (_id, argsUnknown) => {
    const args = asArgs(argsUnknown);
    const locked = await lockSnapshotDraft(args.snapshot as PatientStateSnapshotDraft, args.validation, snapshotStore);
    return makePatientStateResult("pi_patient_state.lock_snapshot", "passed", `Locked PatientStateSnapshot ${locked.snapshot_id} as ${locked.state_version}.`, {
      patient_id: locked.patient_id,
      snapshot_id: locked.snapshot_id,
      state_version: locked.state_version,
      validation_id: locked.validation_id,
      snapshot_digest: locked.snapshot_digest,
      state: locked,
      atom_counts: snapshotCounts(locked),
      evidence_coverage: evidenceCoverage(locked),
      review_flags: locked.review_flags,
    });
  });

  const getLocked = tool(PUBLIC_PATIENT_STATE_TOOL_NAMES[3], "Get locked patient state snapshot", "Read a model-safe locked PatientStateSnapshot by id or latest patient/landmark selector.", GetLockedPatientStateSnapshotParams, async (_id, argsUnknown) => {
    const args = asArgs(argsUnknown);
    const locked = await getLockedSnapshot({ snapshot_id: args.snapshot_id, patient_id: args.patient_id, landmark_time: args.landmark_time }, snapshotStore);
    if (!locked) return makePatientStateResult("pi_patient_state.get_locked_snapshot", "failed", "No locked PatientStateSnapshot matched the selector.", { reason: "not_found" });
    return makePatientStateResult("pi_patient_state.get_locked_snapshot", "passed", `Loaded locked PatientStateSnapshot ${locked.snapshot_id}.`, {
      patient_id: locked.patient_id,
      snapshot_id: locked.snapshot_id,
      state_version: locked.state_version,
      snapshot_digest: locked.snapshot_digest,
      state: locked,
      atom_counts: snapshotCounts(locked),
      evidence_coverage: evidenceCoverage(locked),
      review_flags: locked.review_flags,
    });
  });

  const diff = tool(PUBLIC_PATIENT_STATE_TOOL_NAMES[4], "Diff patient state snapshots", "Compare two locked PatientStateSnapshots for atom, evidence, uncertainty, and review-flag changes.", DiffPatientStateSnapshotsParams, async (_id, argsUnknown) => {
    const args = asArgs(argsUnknown);
    if (!isLockedSnapshot(args.before) || !isLockedSnapshot(args.after)) {
      return makePatientStateResult("pi_patient_state.diff_snapshots", "failed", "diff_snapshots requires locked PatientStateSnapshot inputs.", {
        reason: "snapshot_not_locked",
      });
    }
    const result = diffSnapshots(args.before, args.after);
    return makePatientStateResult("pi_patient_state.diff_snapshots", "passed", `Compared ${result.before_snapshot_id} to ${result.after_snapshot_id}.`, {
      diff: result,
      snapshot_id: result.after_snapshot_id,
      review_flags: result.review_flag_changes.added,
    });
  });

  const computeBds = tool(PUBLIC_PATIENT_STATE_TOOL_NAMES[5], "Compute belief deviation", "Compute a rule-based Belief Deviation Score without treatment guidance.", ComputeBeliefDeviationParams, async (_id, argsUnknown) => {
    const args = asArgs(argsUnknown);
    if (!isLockedSnapshot(args.snapshot)) {
      return makePatientStateResult("pi_patient_state.compute_belief_deviation", "failed", "compute_belief_deviation requires a locked PatientStateSnapshot.", {
        patient_id: typeof args.snapshot?.patient_id === "string" ? args.snapshot.patient_id : undefined,
        snapshot_id: typeof args.snapshot?.snapshot_id === "string" ? args.snapshot.snapshot_id : undefined,
        reason: "snapshot_not_locked",
      });
    }
    if (args.baseline_snapshot !== undefined && !isLockedSnapshot(args.baseline_snapshot)) {
      return makePatientStateResult("pi_patient_state.compute_belief_deviation", "failed", "compute_belief_deviation baseline_snapshot must be locked when provided.", {
        patient_id: args.snapshot.patient_id,
        snapshot_id: args.snapshot.snapshot_id,
        reason: "baseline_snapshot_not_locked",
      });
    }
    const result = computeBeliefDeviation(args.snapshot, args.baseline_snapshot);
    return makePatientStateResult("pi_patient_state.compute_belief_deviation", "passed", `Computed Belief Deviation Score ${result.score} (${result.severity}).`, {
      patient_id: args.snapshot.patient_id,
      snapshot_id: args.snapshot.snapshot_id,
      belief_deviation: result,
    });
  });

  return [buildSnapshot, validateSnapshot, lockSnapshot, getLocked, diff, computeBds];
}
