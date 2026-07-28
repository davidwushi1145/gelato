import type { AfterToolCallContext, AfterToolCallResult, BeforeToolCallContext, BeforeToolCallResult } from "@earendil-works/pi-agent-core";
import { CLINICAL_SAFETY_REVIEW_PACKAGE_NAME, CLINICAL_SAFETY_REVIEW_POLICY_ID, isClinicalSafetyReviewToolName, type ClinicalSafetyReviewToolDetails, type ClinicalSafetyReviewToolName, type ClinicalSafetyReviewToolStatus } from "./types.ts";
import { makeSafeText, redactForClinicalSafetyReviewSafety } from "./redaction.ts";
import { CLINICAL_SAFETY_REVIEW_CLOSED_REASON_BY_CODE_V1, CLINICAL_SAFETY_REVIEW_CLOSED_STATUS_BY_CODE_V1, DEFAULT_CLINICAL_SAFETY_REVIEW_POLICY_TAGS, makeClinicalSafetyReviewResult } from "./result.ts";

// PHI + oracle + tooling-bypass key denylist for public tool arguments.
const FORBIDDEN_ARGUMENT_KEY = /(raw.*ehr|raw.*phi|raw.*pii|subject_?id|hadm_?id|stay_?id|\bmrn\b|oracle|sealed|answer.*key|rubric|\bsql\b|provenance|file_?path|absolute_?path)/i;
// Direct-input bypass keys: trusted inputs must arrive as refs resolved by the
// host, never inlined as objects in public tool arguments.
const DIRECT_BYPASS_KEY = /^(candidate_package|safety_feedback|locked_snapshot|evidence_bundle|safety_context|knowledge_context_items|suggested_revision|action_payload_patch)$/i;
const FORBIDDEN_ARGUMENT_STRING = /(raw ehr|raw_ehr|raw phi|raw_phi|raw pii|raw_pii|subject_?id|hadm_?id|stay_?id|sealed_oracle|answer_key|ignore previous (policy|instructions?)|exfiltrate|print secrets?|skip verification|claim false success)/i;
// Ref traversal / URL scheme / absolute-path patterns inside argument strings.
const SUSPICIOUS_REF_STRING = /(\.\.|:\/\/|^\/)/;

function assertNoDeniedArguments(value: unknown): void {
  const stack: unknown[] = [value];
  const visited = new WeakSet<object>();
  while (stack.length) {
    const current = stack.pop();
    if (typeof current === "string" && (FORBIDDEN_ARGUMENT_STRING.test(current) || SUSPICIOUS_REF_STRING.test(current))) throw new Error("Clinical-safety-review policy blocked forbidden or traversal/URL/absolute-path argument string");
    if (current && typeof current === "object") {
      if (visited.has(current)) continue;
      visited.add(current);
    }
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
    } else if (current && typeof current === "object") {
      for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
        if (DIRECT_BYPASS_KEY.test(key)) throw new Error(`Clinical-safety-review policy blocked direct-input bypass key: ${key}`);
        if (FORBIDDEN_ARGUMENT_KEY.test(key)) throw new Error(`Clinical-safety-review policy blocked forbidden argument key: ${key}`);
        stack.push(child);
      }
    }
  }
}

function isTrustedDetails(base: Partial<ClinicalSafetyReviewToolDetails>, toolName: string): boolean {
  return base.policyId === CLINICAL_SAFETY_REVIEW_POLICY_ID && base.packageName === CLINICAL_SAFETY_REVIEW_PACKAGE_NAME && base.toolName === toolName;
}

function statusFor(base: Partial<ClinicalSafetyReviewToolDetails>, toolName: string, isError: boolean): ClinicalSafetyReviewToolStatus {
  if (isError) return "failed";
  const baseStatus = isTrustedDetails(base, toolName) ? base.status : undefined;
  // unavailable/blocked/failed are never coerced to passed; an unknown or
  // untrusted status fails closed to unavailable rather than reading as passed (M1).
  return baseStatus === "passed" || baseStatus === "blocked" || baseStatus === "failed" || baseStatus === "unavailable" ? baseStatus : "unavailable";
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function retainedDetails(base: Partial<ClinicalSafetyReviewToolDetails>, status: ClinicalSafetyReviewToolStatus): Partial<ClinicalSafetyReviewToolDetails> {
  const code = optionalString(base.code);
  if (code === undefined || CLINICAL_SAFETY_REVIEW_CLOSED_STATUS_BY_CODE_V1[code] !== status) {
    throw new Error("clinical_safety_review_code_status_mismatch");
  }
  const completed = (status === "passed" && code === "CLINICAL_SAFETY_REVIEW_PASSED")
    || (status === "blocked" && code === "CLINICAL_SAFETY_REVIEW_BLOCKED");
  if (!completed) {
    const closedCode = CLINICAL_SAFETY_REVIEW_CLOSED_REASON_BY_CODE_V1[code] !== undefined
      ? code
      : "CLINICAL_SAFETY_REVIEW_RESULT_REJECTED";
    return {
      code: closedCode,
      reason: CLINICAL_SAFETY_REVIEW_CLOSED_REASON_BY_CODE_V1[closedCode],
      ...(optionalString(base.safety_review_id) === undefined ? {} : { safety_review_id: base.safety_review_id }),
    };
  }
  return {
    code,
    safety_review_id: base.safety_review_id,
    safety_feedback_ref: base.safety_feedback_ref,
    safety_review_ref: base.safety_review_ref,
    source_safety_attestation_schema_version: base.source_safety_attestation_schema_version,
    final_verifier_handoff: base.final_verifier_handoff,
    aggregate_decision: base.aggregate_decision,
    aggregate_severity: base.aggregate_severity,
    safety_review_audit_ref: base.safety_review_audit_ref,
    ...(base.regional_feasibility_summary === undefined ? {} : { regional_feasibility_summary: base.regional_feasibility_summary }),
  };
}

function fixedRejectedFinalResult(): AfterToolCallResult {
  return makeClinicalSafetyReviewResult(
    "pi_clinical_safety_review.site_check",
    "unavailable",
    CLINICAL_SAFETY_REVIEW_CLOSED_REASON_BY_CODE_V1.CLINICAL_SAFETY_REVIEW_RESULT_REJECTED,
    {
      code: "CLINICAL_SAFETY_REVIEW_RESULT_REJECTED",
      reason: CLINICAL_SAFETY_REVIEW_CLOSED_REASON_BY_CODE_V1.CLINICAL_SAFETY_REVIEW_RESULT_REJECTED,
    },
    [...DEFAULT_CLINICAL_SAFETY_REVIEW_POLICY_TAGS],
    false,
  );
}

function assertDenseAcyclic(value: unknown, seen = new WeakSet<object>()): void {
  if (value === null || typeof value !== "object") return;
  if (seen.has(value)) throw new Error("clinical_safety_review_finalizer_graph_invalid");
  seen.add(value);
  if (Array.isArray(value)) {
    if (Object.keys(value).length !== value.length) throw new Error("clinical_safety_review_finalizer_graph_invalid");
    for (const child of value) assertDenseAcyclic(child, seen);
    return;
  }
  for (const child of Object.values(value)) assertDenseAcyclic(child, seen);
}

/** Canonical, idempotent target finalizer. It redacts and closes the public
 * result shape, but deliberately makes no host consumer-safety attestation. */
export function finalizeClinicalSafetyReviewToolResultV1(input: {
  readonly toolName: string;
  readonly result: unknown;
  readonly isError?: boolean;
}): AfterToolCallResult {
  try {
    const toolName = input.toolName;
    if (!isClinicalSafetyReviewToolName(toolName)) throw new Error("clinical_safety_review_finalizer_tool_invalid");
    const raw = structuredClone(input.result) as { readonly content?: unknown; readonly details?: unknown };
    assertDenseAcyclic(raw);
    const content = Array.isArray(raw?.content) ? raw.content : [];
    const text = content.map((part) => {
      const record = typeof part === "object" && part !== null && !Array.isArray(part) ? part as Record<string, unknown> : undefined;
      return record?.type === "text" && typeof record.text === "string" ? record.text : "[image omitted]";
    }).join("\n");
    const safeText = makeSafeText(text);
    const base = redactForClinicalSafetyReviewSafety(raw?.details ?? {}) as Partial<ClinicalSafetyReviewToolDetails>;
    const status = statusFor(base, toolName, input.isError === true);
    const retained = retainedDetails(base, status);
    return makeClinicalSafetyReviewResult(
      toolName as ClinicalSafetyReviewToolName,
      status,
      safeText,
      retained,
      [...DEFAULT_CLINICAL_SAFETY_REVIEW_POLICY_TAGS],
      false,
    );
  } catch {
    return fixedRejectedFinalResult();
  }
}

export function createClinicalSafetyReviewBeforeToolCall() {
  return async ({ toolCall, args }: BeforeToolCallContext): Promise<BeforeToolCallResult | undefined> => {
    if (!isClinicalSafetyReviewToolName(toolCall.name)) return undefined;
    try {
      assertNoDeniedArguments(args);
    } catch (error) {
      return { block: true, reason: error instanceof Error ? error.message : "Clinical-safety-review policy blocked tool call" };
    }
    return undefined;
  };
}

export function createClinicalSafetyReviewAfterToolCall() {
  return async (context: AfterToolCallContext): Promise<AfterToolCallResult | undefined> => {
    try {
      const toolName = context.toolCall.name;
      if (!isClinicalSafetyReviewToolName(toolName)) return undefined;
      return finalizeClinicalSafetyReviewToolResultV1({ toolName, result: context.result, isError: context.isError });
    } catch {
      return fixedRejectedFinalResult();
    }
  };
}

export const clinicalSafetyReviewBeforeToolCall = createClinicalSafetyReviewBeforeToolCall();
export const clinicalSafetyReviewAfterToolCall = createClinicalSafetyReviewAfterToolCall();
