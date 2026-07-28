import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { FINAL_VERIFIER_RUNTIME_TOOL_NAMES, type FinalVerificationDecisionV1, type FinalVerificationExecutionStatusV1, type FinalVerifierRuntimeToolName } from "@gelato/schemas";

export const FINAL_VERIFIER_POLICY_ID = "oncoloop-pi-final-verifier-v1";
export const FINAL_VERIFIER_PACKAGE_NAME = "@gelato/pi-final-verifier";

/** Public runtime tool names for the final-verifier surface. */
export type FinalVerifierToolName = FinalVerifierRuntimeToolName;

/** Public runtime tools mirror the schemas registry exactly. */
export const PUBLIC_FINAL_VERIFIER_TOOL_NAMES = FINAL_VERIFIER_RUNTIME_TOOL_NAMES;

export type FinalVerifierToolStatus = "passed" | "blocked" | "failed" | "unavailable";

export type FinalVerifierStableErrorCategory =
  | "final_verifier_lineage_resolver_error"
  | "final_verifier_lineage_validation_error"
  | "locked_snapshot_resolver_error"
  | "evidence_bundle_resolver_error"
  | "evidence_bundle_validation_error"
  | "site_policy_attestation_error"
  | "safety_feedback_resolver_error"
  | "source_safety_review_attestation_error"
  | "final_verification_store_write_error"
  | "final_verification_store_read_error"
  | "final_verification_store_integrity_error"
  | "final_verification_construction_error"
  | "final_verifier_package_construction_error"
  | "final_verifier_package_store_write_error"
  | "final_verifier_package_store_read_error"
  | "final_verifier_package_store_integrity_error";

export type FinalVerifierAuditCauseClass =
  | "resolver_exception"
  | "invalid_trusted_response"
  | "store_exception"
  | "store_conflict"
  | "integrity_failure"
  | "construction_failure";

export interface FinalVerifierAuditEventV1 {
  readonly schema_version: "final_verifier_audit_event.v1";
  readonly tool: FinalVerifierToolName;
  readonly stage: string;
  readonly category: FinalVerifierStableErrorCategory;
  readonly correlation_id: string;
  readonly cause_class: FinalVerifierAuditCauseClass;
}

export type FinalVerifierAuditSinkV1 = (event: FinalVerifierAuditEventV1) => void | Promise<void>;

export interface FinalVerifierAuditOptionsV1 {
  readonly correlation_id?: string;
  readonly sink?: FinalVerifierAuditSinkV1;
}

export const FINAL_VERIFIER_TOOL_ENVELOPE_SCHEMA_VERSION_V2 = "final_verifier_tool_envelope.v2" as const;

export interface FinalVerifierToolEnvelopeV2 {
  schema_version: typeof FINAL_VERIFIER_TOOL_ENVELOPE_SCHEMA_VERSION_V2;
  status: FinalVerifierToolStatus;
  presentation_status: FinalVerifierToolStatus;
  execution_status: FinalVerificationExecutionStatusV1;
  decision: FinalVerificationDecisionV1;
  display_allowed: boolean;
  modelFacingText: string;
}

export interface FinalVerifierToolDetails extends FinalVerifierToolEnvelopeV2 {
  code?: string;
  policyId: typeof FINAL_VERIFIER_POLICY_ID;
  packageName: typeof FINAL_VERIFIER_PACKAGE_NAME;
  toolName: FinalVerifierToolName;
  policyTags: string[];
  auditId?: string;
  final_verification_ref?: string;
  final_verification_digest?: string;
  source_final_verification_ref?: string;
  source_final_verification_digest?: string;
  reason_codes?: readonly string[];
  package_ref?: string;
  package_digest?: string;
  package_kind?: string;
}

export type FinalVerifierToolResult = AgentToolResult<FinalVerifierToolDetails>;

export function isFinalVerifierToolName(name: string): name is FinalVerifierToolName {
  return (FINAL_VERIFIER_RUNTIME_TOOL_NAMES as readonly string[]).includes(name);
}
