import type { AfterToolCallContext, AfterToolCallResult, BeforeToolCallContext, BeforeToolCallResult } from "@earendil-works/pi-agent-core";
import { EVIDENCE_PACKAGE_NAME, EVIDENCE_POLICY_ID, type EvidenceToolDetails, type EvidenceToolStatus } from "./types.ts";
import { assertNoDeniedArguments, assertUpsertAllowed } from "./policy/validators.ts";
import { finalizeDetails, makeSafeText, redactForEvidenceSafety } from "./redaction.ts";

export function isEvidenceToolName(name: string): boolean {
  return name.startsWith("pi_evidence.");
}

function isTrustedDetails(base: Partial<EvidenceToolDetails>, toolName: string): boolean {
  return base.policyId === EVIDENCE_POLICY_ID && base.packageName === EVIDENCE_PACKAGE_NAME && base.toolName === toolName;
}

function statusFor(base: Partial<EvidenceToolDetails>, toolName: string, isError: boolean): EvidenceToolStatus {
  if (isError) return "failed";
  const baseStatus = isTrustedDetails(base, toolName) ? base.status : undefined;
  return baseStatus === "passed" || baseStatus === "failed" || baseStatus === "blocked" || baseStatus === "unavailable" || baseStatus === "planned" || baseStatus === "applied"
    ? baseStatus
    : "passed";
}

function policyTagsFor(base: Partial<EvidenceToolDetails>, toolName: string): string[] {
  return isTrustedDetails(base, toolName) && Array.isArray(base.policyTags) ? base.policyTags : ["evidence-policy"];
}

export function createEvidenceBeforeToolCall() {
  return async ({ toolCall, args }: BeforeToolCallContext): Promise<BeforeToolCallResult | undefined> => {
    if (!isEvidenceToolName(toolCall.name)) return undefined;
    try {
      assertNoDeniedArguments(args);
      if (toolCall.name === "pi_evidence.upsert_knowledge_collection") assertUpsertAllowed(args as { mode?: string; backend_profile?: string; idempotency_key?: string });
    } catch (error) {
      return { block: true, reason: error instanceof Error ? error.message : "Evidence policy blocked tool call" };
    }
    return undefined;
  };
}

export function createEvidenceAfterToolCall() {
  return async ({ toolCall, result, isError }: AfterToolCallContext): Promise<AfterToolCallResult | undefined> => {
    if (!isEvidenceToolName(toolCall.name)) return undefined;
    const text = result.content.map((part) => part.type === "text" ? part.text : "[image omitted]").join("\n");
    const safeText = makeSafeText(text);
    const base = redactForEvidenceSafety(result.details ?? {}) as Partial<EvidenceToolDetails>;
    return {
      content: [{ type: "text", text: safeText }],
      details: finalizeDetails({
        ...base,
        policyId: EVIDENCE_POLICY_ID,
        packageName: EVIDENCE_PACKAGE_NAME,
        toolName: toolCall.name,
        status: statusFor(base, toolCall.name, isError),
        policyTags: policyTagsFor(base, toolCall.name),
      } as EvidenceToolDetails, safeText),
    };
  };
}

export const evidenceBeforeToolCall = createEvidenceBeforeToolCall();
export const evidenceAfterToolCall = createEvidenceAfterToolCall();
