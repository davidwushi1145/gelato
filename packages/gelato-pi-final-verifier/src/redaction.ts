import { isFinalVerifierToolName, type FinalVerifierToolDetails, type FinalVerifierToolName } from "./types.ts";

const COMMON_ALLOWED_KEYS = new Set([
  "schema_version", "policyId", "packageName", "toolName", "status", "presentation_status",
  "execution_status", "decision", "display_allowed", "code", "reason_codes", "auditId", "policyTags", "modelFacingText",
]);
const VERIFY_ALLOWED_KEYS = new Set([...COMMON_ALLOWED_KEYS, "final_verification_ref", "final_verification_digest"]);
const BUILD_ALLOWED_KEYS = new Set([
  ...COMMON_ALLOWED_KEYS,
  "source_final_verification_ref", "source_final_verification_digest",
  "final_verification_ref", "final_verification_digest",
  "package_ref", "package_digest", "package_kind",
]);

export function projectFinalVerifierDetailsAllowlistV1(toolName: FinalVerifierToolName, details: Record<string, unknown>): Record<string, unknown> {
  const allowed = toolName === "pi_final_verifier.verify" ? VERIFY_ALLOWED_KEYS : BUILD_ALLOWED_KEYS;
  return Object.fromEntries(Object.entries(details).filter(([key]) => allowed.has(key)));
}

/** Legacy public helper now deliberately drops unknown details instead of recursively redacting them. */
export function redactForFinalVerifierSafety(details: unknown): unknown {
  if (!details || typeof details !== "object" || Array.isArray(details)) return {};
  const record = details as Record<string, unknown>;
  return typeof record.toolName === "string" && isFinalVerifierToolName(record.toolName)
    ? projectFinalVerifierDetailsAllowlistV1(record.toolName, record)
    : {};
}

export function finalizeDetails(details: FinalVerifierToolDetails, modelFacingText: string): FinalVerifierToolDetails {
  return {
    ...details,
    auditId: details.auditId ?? `final-verifier:${details.toolName}:${details.status}`,
    modelFacingText,
  };
}
