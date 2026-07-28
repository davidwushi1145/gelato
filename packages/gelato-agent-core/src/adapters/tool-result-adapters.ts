export type RuntimeTechnicalStatus = "passed" | "blocked" | "failed" | "unavailable";

export interface AdaptedStageResult {
  readonly technicalStatus: RuntimeTechnicalStatus;
  readonly clinicalDecision?: string;
  readonly displayAllowed?: boolean;
  readonly continuableSafetyBlock: boolean;
}

function details(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("tool_result_expected_object");
  const candidate = (value as Record<string, unknown>).details;
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) throw new Error("tool_result_details_expected_object");
  return candidate as Record<string, unknown>;
}

function status(value: unknown, field: "status" | "execution_status"): RuntimeTechnicalStatus {
  const raw = details(value)[field];
  if (raw !== "passed" && raw !== "blocked" && raw !== "failed" && raw !== "unavailable") {
    throw new Error(`tool_result_invalid_${field}`);
  }
  return raw;
}

export function adaptNativePackageResult(value: unknown): AdaptedStageResult {
  return Object.freeze({ technicalStatus: status(value, "status"), continuableSafetyBlock: false });
}

export function adaptFinalVerifierResult(value: unknown): AdaptedStageResult {
  const body = details(value);
  return Object.freeze({
    technicalStatus: status(value, "execution_status"),
    clinicalDecision: typeof body.decision === "string" ? body.decision : undefined,
    displayAllowed: body.display_allowed === true,
    continuableSafetyBlock: false,
  });
}

export function adaptSafetyResult(value: unknown): AdaptedStageResult {
  const body = details(value);
  const nativeStatus = status(value, "status");
  const hasDurableHandoff = typeof body.safety_feedback_ref === "string"
    && body.safety_feedback_ref.length > 0
    && typeof body.safety_review_ref === "string"
    && body.safety_review_ref.length > 0;
  const handoff = typeof body.final_verifier_handoff === "object" && body.final_verifier_handoff !== null
    ? body.final_verifier_handoff as Record<string, unknown>
    : body;
  const continuableSafetyBlock = nativeStatus === "blocked"
    && hasDurableHandoff
    && handoff.terminate_before_final_verifier === false;
  const technicalStatus = nativeStatus === "passed" && !hasDurableHandoff ? "blocked" : nativeStatus;
  return Object.freeze({ technicalStatus, continuableSafetyBlock });
}

export type StageResultAdapter = (value: unknown) => AdaptedStageResult;

export const PACKAGE_NATIVE_STATUS_ADAPTERS = Object.freeze({
  semantic: adaptNativePackageResult,
  evidence: adaptNativePackageResult,
  knowledge: adaptNativePackageResult,
  patientState: adaptNativePackageResult,
  planner: adaptNativePackageResult,
  safety: adaptSafetyResult,
  finalVerifier: adaptFinalVerifierResult,
});
