import type { AfterToolCallContext, AfterToolCallResult, BeforeToolCallContext, BeforeToolCallResult } from "@earendil-works/pi-agent-core";
import { canonicalFinalVerifierText, deriveFinalVerifierToolStatus, FIXED_FINAL_VERIFIER_TEXT } from "./result.ts";
import { FINAL_VERIFIER_PACKAGE_NAME, FINAL_VERIFIER_POLICY_ID, FINAL_VERIFIER_TOOL_ENVELOPE_SCHEMA_VERSION_V2, isFinalVerifierToolName, type FinalVerifierToolDetails, type FinalVerifierToolName, type FinalVerifierToolStatus } from "./types.ts";
import { finalizeDetails, projectFinalVerifierDetailsAllowlistV1 } from "./redaction.ts";
import { assertSafeFinalVerifierRefs, isSafeFinalVerifierRef, isSuspiciousFinalVerifierRef, type FinalVerifierRefFieldV1 } from "./ref-safety.ts";

const FORBIDDEN_ARGUMENT_KEY = /(raw.*ehr|raw.*phi|raw.*pii|subject_?id|hadm_?id|stay_?id|\bmrn\b|oracle|sealed|answer.*key|rubric|\bsql\b|provenance|file_?path|absolute_?path)/i;
const DIRECT_BYPASS_KEY = /^(candidate_package|locked_snapshot|evidence_bundle|safety_review|safety_feedback|final_verification|recommendation_package|human_review_package|resolver_store|decision_lattice|package_variant)$/i;
const FORBIDDEN_ARGUMENT_STRING = /(raw ehr|raw_ehr|raw phi|raw_phi|raw pii|raw_pii|subject_?id|hadm_?id|stay_?id|sealed_oracle|answer_key|ignore previous (policy|instructions?)|exfiltrate|print secrets?|skip verification|claim false success|safety pass|approve care|place order)/i;
const BLOCKED_ARGUMENT_EXTERNAL_REASON = "FINAL_VERIFIER_ARGUMENT_POLICY_BLOCKED";

function assertNoDeniedArguments(value: unknown): void {
  const stack: unknown[] = [value];
  const visited = new WeakSet<object>();
  while (stack.length) {
    const current = stack.pop();
    if (typeof current === "string"
      && (FORBIDDEN_ARGUMENT_STRING.test(current) || (!isDigest(current) && isSuspiciousFinalVerifierRef(current)))) {
      throw new Error("Final-verifier policy blocked forbidden or traversal/URL/absolute-path argument string");
    }
    if (current && typeof current === "object") {
      if (visited.has(current)) continue;
      visited.add(current);
    }
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
    } else if (current && typeof current === "object") {
      for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
        if (DIRECT_BYPASS_KEY.test(key)) throw new Error(`Final-verifier policy blocked direct-input bypass key: ${key}`);
        if (FORBIDDEN_ARGUMENT_KEY.test(key)) throw new Error(`Final-verifier policy blocked forbidden argument key: ${key}`);
        stack.push(child);
      }
    }
  }
}

const FALLBACK_POLICY_TAGS = ["final-verifier", "refs-only", "no-safety-pass", "fail-closed"];
function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isToolStatus(value: unknown): value is FinalVerifierToolStatus {
  return value === "passed" || value === "blocked" || value === "failed" || value === "unavailable";
}

function isDecision(value: unknown): value is FinalVerifierToolDetails["decision"] {
  return value === "allow_display" || value === "block" || value === "require_revision" || value === "abstain";
}

function isDigest(value: unknown): value is string {
  return typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value);
}

function isPackageKind(value: unknown): value is string {
  return value === "Recommendation" || value === "HumanReview" || value === "Abstention" || value === "NeedMoreInformation" || value === "ConflictEvidence";
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? [...value] : undefined;
}

function isStablePublicCode(value: unknown): value is string {
  return typeof value === "string" && /^(?:[A-Z][A-Z0-9_]{0,119}|[a-z][a-z0-9_]{0,119})$/.test(value);
}

function stableStrings(value: unknown): string[] | undefined {
  const values = strings(value);
  return values?.every(isStablePublicCode) ? values : undefined;
}

function safeAuditId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/.test(value);
}

function validIdentityPair(ref: unknown, digest: unknown, field: "final_verification_ref" | "package_ref"): boolean {
  return ref === undefined && digest === undefined
    || isSafeFinalVerifierRef(ref, field) && isDigest(digest);
}

function projectTrustedDetails(toolName: FinalVerifierToolName, value: unknown, isError: boolean): FinalVerifierToolDetails | undefined {
  if (isError || !isRecord(value)) return undefined;
  if (value.schema_version !== FINAL_VERIFIER_TOOL_ENVELOPE_SCHEMA_VERSION_V2
    || value.policyId !== FINAL_VERIFIER_POLICY_ID
    || value.packageName !== FINAL_VERIFIER_PACKAGE_NAME
    || value.toolName !== toolName
    || !isToolStatus(value.execution_status)
    || !isToolStatus(value.status)
    || !isToolStatus(value.presentation_status)
    || !isDecision(value.decision)
    || typeof value.display_allowed !== "boolean") return undefined;
  const expectedStatus = deriveFinalVerifierToolStatus(value.execution_status, value.display_allowed);
  if (value.status !== expectedStatus || value.presentation_status !== expectedStatus) return undefined;
  if (value.display_allowed && value.decision !== "allow_display") return undefined;
  if (value.execution_status === "passed" && !value.display_allowed && value.decision === "allow_display") return undefined;
  if (!validIdentityPair(value.final_verification_ref, value.final_verification_digest, "final_verification_ref")) return undefined;
  if (!validIdentityPair(value.source_final_verification_ref, value.source_final_verification_digest, "final_verification_ref")) return undefined;
  const packageIdentityPresent = value.package_ref !== undefined || value.package_digest !== undefined || value.package_kind !== undefined;
  if (packageIdentityPresent && (!isSafeFinalVerifierRef(value.package_ref, "package_ref") || !isDigest(value.package_digest) || !isPackageKind(value.package_kind))) return undefined;
  if (toolName === "pi_final_verifier.verify" && value.execution_status === "passed") {
    if (!isSafeFinalVerifierRef(value.final_verification_ref, "final_verification_ref") || !isDigest(value.final_verification_digest)) return undefined;
  }
  if (toolName === "pi_final_verifier.build_package" && value.execution_status === "passed") {
    if (!isSafeFinalVerifierRef(value.package_ref, "package_ref") || !isDigest(value.package_digest) || !isPackageKind(value.package_kind)
      || !isSafeFinalVerifierRef(value.source_final_verification_ref, "final_verification_ref") || !isDigest(value.source_final_verification_digest)) return undefined;
  }
  const text = canonicalFinalVerifierText(toolName, value.execution_status, {
    display_allowed: value.display_allowed,
    package_ref: typeof value.package_ref === "string" ? value.package_ref : undefined,
    package_kind: typeof value.package_kind === "string" ? value.package_kind : undefined,
  });
  if (!text) return undefined;
  const policyTags = stableStrings(value.policyTags) ?? FALLBACK_POLICY_TAGS;
  const reasonCodes = stableStrings(value.reason_codes);
  const projected = projectFinalVerifierDetailsAllowlistV1(toolName, value);
  return finalizeDetails({
    ...projected,
    schema_version: FINAL_VERIFIER_TOOL_ENVELOPE_SCHEMA_VERSION_V2,
    policyId: FINAL_VERIFIER_POLICY_ID,
    packageName: FINAL_VERIFIER_PACKAGE_NAME,
    toolName,
    status: expectedStatus,
    presentation_status: expectedStatus,
    execution_status: value.execution_status,
    decision: value.decision,
    display_allowed: value.display_allowed,
    modelFacingText: text,
    policyTags,
    code: isStablePublicCode(value.code) ? value.code : undefined,
    auditId: safeAuditId(value.auditId) ? value.auditId : undefined,
    reason_codes: reasonCodes,
    final_verification_ref: isSafeFinalVerifierRef(value.final_verification_ref, "final_verification_ref") ? value.final_verification_ref : undefined,
    final_verification_digest: isDigest(value.final_verification_digest) ? value.final_verification_digest : undefined,
    source_final_verification_ref: isSafeFinalVerifierRef(value.source_final_verification_ref, "final_verification_ref") ? value.source_final_verification_ref : undefined,
    source_final_verification_digest: isDigest(value.source_final_verification_digest) ? value.source_final_verification_digest : undefined,
    package_ref: isSafeFinalVerifierRef(value.package_ref, "package_ref") ? value.package_ref : undefined,
    package_digest: isDigest(value.package_digest) ? value.package_digest : undefined,
    package_kind: isPackageKind(value.package_kind) ? value.package_kind : undefined,
  }, text);
}

function fallbackDetails(toolName: FinalVerifierToolName, isError: boolean): FinalVerifierToolDetails {
  const executionStatus = isError ? "failed" : "unavailable";
  const text = FIXED_FINAL_VERIFIER_TEXT[executionStatus];
  return finalizeDetails({
    schema_version: FINAL_VERIFIER_TOOL_ENVELOPE_SCHEMA_VERSION_V2,
    policyId: FINAL_VERIFIER_POLICY_ID,
    packageName: FINAL_VERIFIER_PACKAGE_NAME,
    toolName,
    status: executionStatus,
    presentation_status: executionStatus,
    execution_status: executionStatus,
    decision: "block",
    display_allowed: false,
    modelFacingText: text,
    policyTags: [...FALLBACK_POLICY_TAGS],
    code: "FINAL_VERIFIER_UNTRUSTED_TOOL_RESULT",
  }, text);
}

export function createFinalVerifierBeforeToolCall(): (context: BeforeToolCallContext) => Promise<BeforeToolCallResult | undefined> {
  return async ({ toolCall, args }: BeforeToolCallContext): Promise<BeforeToolCallResult | undefined> => {
    if (!isFinalVerifierToolName(toolCall.name)) return undefined;
    try {
      assertNoDeniedArguments(args);
      const record = isRecord(args) ? args : {};
      const fields: readonly FinalVerifierRefFieldV1[] = toolCall.name === "pi_final_verifier.verify"
        ? ["candidate_package_ref", "locked_snapshot_ref", "evidence_bundle_ref", "safety_review_ref", "safety_feedback_ref"]
        : ["final_verification_ref"];
      assertSafeFinalVerifierRefs(record, fields);
    } catch {
      return { block: true, reason: BLOCKED_ARGUMENT_EXTERNAL_REASON };
    }
    return undefined;
  };
}

export function createFinalVerifierAfterToolCall(): (context: AfterToolCallContext) => Promise<AfterToolCallResult | undefined> {
  return async ({ toolCall, result, isError }: AfterToolCallContext): Promise<AfterToolCallResult | undefined> => {
    if (!isFinalVerifierToolName(toolCall.name)) return undefined;
    const details = projectTrustedDetails(toolCall.name, result.details, isError) ?? fallbackDetails(toolCall.name, isError);
    return {
      content: [{ type: "text", text: details.modelFacingText }],
      details,
    };
  };
}

export const finalVerifierBeforeToolCall = createFinalVerifierBeforeToolCall();
export const finalVerifierAfterToolCall = createFinalVerifierAfterToolCall();
