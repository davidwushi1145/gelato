import type { FinalVerificationDecisionV1, FinalVerificationExecutionStatusV1 } from "@gelato/schemas";
import { FINAL_VERIFIER_PACKAGE_NAME, FINAL_VERIFIER_POLICY_ID, FINAL_VERIFIER_TOOL_ENVELOPE_SCHEMA_VERSION_V2, type FinalVerifierToolDetails, type FinalVerifierToolName, type FinalVerifierToolResult, type FinalVerifierToolStatus } from "./types.ts";
import { finalizeDetails } from "./redaction.ts";
import type { FinalVerifierAuditCauseClass, FinalVerifierAuditEventV1, FinalVerifierAuditOptionsV1, FinalVerifierStableErrorCategory } from "./types.ts";

export const DEFAULT_FINAL_VERIFIER_POLICY_TAGS = [
  "final-verifier",
  "refs-only",
  "no-safety-pass",
  "no-order-entry",
  "no-clinical-output",
  "fail-closed",
] as const;

export function deriveFinalVerifierToolStatus(
  executionStatus: FinalVerificationExecutionStatusV1,
  displayAllowed: boolean,
): FinalVerifierToolStatus {
  return executionStatus === "passed" ? (displayAllowed ? "passed" : "blocked") : executionStatus;
}

export const FIXED_FINAL_VERIFIER_TEXT: Record<Exclude<FinalVerifierToolStatus, "passed">, string> = {
  blocked: "blocked: final verification is blocked",
  failed: "failed: final verification could not complete",
  unavailable: "unavailable: final verifier is unavailable for this tool call",
};

export function canonicalFinalVerifierText(
  toolName: FinalVerifierToolName,
  executionStatus: FinalVerificationExecutionStatusV1,
  fields: Pick<FinalVerifierToolDetails, "display_allowed" | "package_ref" | "package_kind">,
): string | undefined {
  if (executionStatus !== "passed") return FIXED_FINAL_VERIFIER_TEXT[executionStatus];
  if (toolName === "pi_final_verifier.verify") return `[FINAL VERIFICATION] display_allowed=${fields.display_allowed === true}`;
  if (typeof fields.package_ref !== "string" || typeof fields.package_kind !== "string") return undefined;
  return `package_ref:${fields.package_ref} package_kind:${fields.package_kind} status:passed`;
}

export function finalVerifierAuditCorrelationId(options: FinalVerifierAuditOptionsV1 | undefined, toolName: FinalVerifierToolName): string {
  return options?.correlation_id ?? `final-verifier:${toolName}`;
}

export async function emitFinalVerifierAuditEventV1(input: {
  readonly audit?: FinalVerifierAuditOptionsV1;
  readonly tool: FinalVerifierToolName;
  readonly stage: string;
  readonly category: FinalVerifierStableErrorCategory;
  readonly cause_class: FinalVerifierAuditCauseClass;
}): Promise<string> {
  const correlation_id = finalVerifierAuditCorrelationId(input.audit, input.tool);
  const event: FinalVerifierAuditEventV1 = {
    schema_version: "final_verifier_audit_event.v1",
    tool: input.tool,
    stage: input.stage,
    category: input.category,
    correlation_id,
    cause_class: input.cause_class,
  };
  try { await input.audit?.sink?.(event); } catch { /* audit failure is deliberately non-authoritative */ }
  return correlation_id;
}

export function makeFinalVerifierResult(
  toolName: FinalVerifierToolName,
  executionStatus: FinalVerificationExecutionStatusV1,
  text: string,
  details: Partial<FinalVerifierToolDetails> & {
    readonly decision?: FinalVerificationDecisionV1;
    readonly display_allowed?: boolean;
  } = {},
  policyTags: string[] = [...DEFAULT_FINAL_VERIFIER_POLICY_TAGS],
): FinalVerifierToolResult {
  const decision = details.decision ?? "block";
  const displayAllowed = details.display_allowed === true;
  const status = deriveFinalVerifierToolStatus(executionStatus, displayAllowed);
  const trustedCompletedText = executionStatus === "passed" ? text : FIXED_FINAL_VERIFIER_TEXT[executionStatus];
  const modelFacingText = trustedCompletedText;
  return {
    content: [{ type: "text", text: modelFacingText }],
    details: finalizeDetails({
      ...details,
      policyId: FINAL_VERIFIER_POLICY_ID,
      packageName: FINAL_VERIFIER_PACKAGE_NAME,
      toolName,
      schema_version: FINAL_VERIFIER_TOOL_ENVELOPE_SCHEMA_VERSION_V2,
      status,
      presentation_status: status,
      execution_status: executionStatus,
      decision,
      display_allowed: displayAllowed,
      modelFacingText,
      policyTags,
    }, modelFacingText),
  };
}
