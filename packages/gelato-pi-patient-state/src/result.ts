import { PATIENT_STATE_PACKAGE_NAME, PATIENT_STATE_POLICY_ID, type PatientStateToolDetails, type PatientStateToolName, type PatientStateToolResult, type PatientStateToolStatus } from "./types.ts";
import { finalizeDetails, makeSafeText } from "./redaction.ts";

export const DEFAULT_PATIENT_STATE_POLICY_TAGS = [
  "patient-state",
  "pcsb-only",
  "evidence-bound",
  "no-treatment-recommendation",
  "no-cohort-memory-for-patient-decision",
] as const;

export function makePatientStateResult(
  toolName: PatientStateToolName,
  status: PatientStateToolStatus,
  text: string,
  details: Partial<PatientStateToolDetails> = {},
  policyTags: string[] = [...DEFAULT_PATIENT_STATE_POLICY_TAGS],
): PatientStateToolResult {
  const safeText = makeSafeText(text);
  return {
    content: [{ type: "text", text: safeText }],
    details: finalizeDetails({
      ...details,
      policyId: PATIENT_STATE_POLICY_ID,
      packageName: PATIENT_STATE_PACKAGE_NAME,
      toolName,
      status,
      policyTags,
    }, safeText),
  };
}
