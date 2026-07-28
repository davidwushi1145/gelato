import type { AfterToolCallContext, AfterToolCallResult, BeforeToolCallContext, BeforeToolCallResult } from "@earendil-works/pi-agent-core";
import { resolveSemanticConfig, type SemanticAdapterEnv } from "./config.ts";
import { hasDeniedPathSegment } from "./path-policy.ts";
import { getValidationToken } from "./validation-state.ts";
import { finalizeDetails, makeSafeText, redactForClinicalSafety } from "./redaction.ts";
import { SEMANTIC_POLICY_ID, type SemanticToolDetails } from "./types.ts";

export function isSemanticToolName(name: string): boolean {
  return name.startsWith("semantic_");
}

function argsContainDeniedPath(args: unknown): boolean {
  const stack = [args];
  while (stack.length) {
    const item = stack.pop();
    if (typeof item === "string" && hasDeniedPathSegment(item)) return true;
    if (Array.isArray(item)) stack.push(...item);
    else if (item && typeof item === "object") stack.push(...Object.values(item as Record<string, unknown>));
  }
  return false;
}

export function createSemanticBeforeToolCall(env?: SemanticAdapterEnv) {
  return async ({ toolCall, args }: BeforeToolCallContext): Promise<BeforeToolCallResult | undefined> => {
    if (!isSemanticToolName(toolCall.name)) return undefined;
    if (argsContainDeniedPath(args)) return { block: true, reason: "Clinical semantic policy denied unsafe path/domain arguments" };
    if (toolCall.name === "semantic_validate_release") return undefined;
    try {
      resolveSemanticConfig(env);
    } catch {
      return { block: true, reason: "Clinical semantic configuration is invalid; call semantic_validate_release first" };
    }
    // This hook only checks the cheap precondition. Currentness is enforced in
    // each tool execution after re-probing CLI identity and artifact hashes.
    if (!getValidationToken()) {
      return { block: true, reason: "Clinical semantic validation token is absent; call semantic_validate_release first" };
    }
    return undefined;
  };
}

export function createSemanticAfterToolCall() {
  return async ({ toolCall, result, isError }: AfterToolCallContext): Promise<AfterToolCallResult | undefined> => {
    if (!isSemanticToolName(toolCall.name)) return undefined;
    const text = result.content.map((part) => part.type === "text" ? part.text : "[image omitted]").join("\n");
    const safeText = makeSafeText(text);
    const base = redactForClinicalSafety(result.details ?? {}) as Partial<SemanticToolDetails>;
    return {
      content: [{ type: "text", text: safeText }],
      details: finalizeDetails({
        policyId: SEMANTIC_POLICY_ID,
        toolName: toolCall.name,
        domain: base.domain ?? "manifest",
        status: base.status ?? (isError ? "failed" : "passed"),
        ...base,
      } as Omit<SemanticToolDetails, "contentHash">, safeText),
    };
  };
}

export const semanticBeforeToolCall = createSemanticBeforeToolCall();
export const semanticAfterToolCall = createSemanticAfterToolCall();
