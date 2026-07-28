import type { JsonValue } from "./canonical-identity.js";

function record(value: unknown, code: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(code);
  return value as Record<string, unknown>;
}

function normalizedRevisionReasons(value: unknown): JsonValue[] {
  if (!Array.isArray(value)) throw new Error("reference_revision_replay_reasons_invalid");
  return value.map((entry) => entry === "revision_idempotency_created" || entry === "revision_idempotency_replayed"
    ? "revision_idempotency_accepted"
    : entry as JsonValue);
}

/** Evaluation-only projection: normalize only the explicit revision-store created/replayed audit status. */
export function projectCandidateRevisionCallForReplay(value: JsonValue): JsonValue {
  const call = record(value, "reference_revision_replay_call_invalid");
  const details = record(call.tool_details, "reference_revision_replay_details_invalid");
  return {
    schema_version: "candidate_revision_replay_projection.v1",
    operation: call.operation as JsonValue,
    stage: call.stage as JsonValue,
    status: details.status as JsonValue,
    execution_status: details.execution_status as JsonValue,
    candidate_package_ref: details.candidate_package_ref as JsonValue,
    candidate_package: details.candidate_package as JsonValue,
    reason_codes: normalizedRevisionReasons(details.reason_codes),
  };
}
