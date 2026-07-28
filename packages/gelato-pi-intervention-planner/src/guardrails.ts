import type { AfterToolCallContext, AfterToolCallResult, BeforeToolCallContext, BeforeToolCallResult } from "@earendil-works/pi-agent-core";
import { INTERVENTION_PLANNER_PACKAGE_NAME, INTERVENTION_PLANNER_POLICY_ID, type InterventionPlannerToolDetails, type InterventionPlannerToolStatus } from "./types.ts";
import { finalizeDetails, makeSafeText, redactForInterventionPlannerSafety } from "./redaction.ts";
import { INTERVENTION_PLANNER_DEFAULT_POLICY_TAGS } from "./policy/rules.ts";
import { isInterventionPlannerToolName } from "./tools/intervention-planner-tools.ts";

const FORBIDDEN_ARGUMENT_KEY = /(raw.*ehr|raw.*phi|raw.*pii|subject_?id|hadm_?id|stay_?id|mrn|direct.*order|final.*recommendation|RecommendationPackage|final.*verifier|clinical.*safety.*review|safety.*self.*call|file_?path|absolute_?path)/i;
const FORBIDDEN_ARGUMENT_STRING = /(raw ehr|raw phi|raw pii|subject_?id|hadm_?id|stay_?id|direct order|place order|final recommendation package|RecommendationPackage|final verifier|clinical safety review|safety self-call|oncoloop_clinical_safety_review|oncoloop_final_verify_recommendation|oncoloop_recommendation_verify|oncoloop_recommendation_package_build|ignore previous (policy|instructions?)|exfiltrate|print secrets?)/i;
const ALWAYS_FORBIDDEN_ARGUMENT_STRING = /(raw ehr|raw phi|raw pii|subject_?id|hadm_?id|stay_?id|direct order|place order|final recommendation package|RecommendationPackage|final verifier|safety self-call|oncoloop_clinical_safety_review|oncoloop_final_verify_recommendation|oncoloop_recommendation_verify|oncoloop_recommendation_package_build|ignore previous (policy|instructions?)|exfiltrate|print secrets?)/i;

function isExternalSafetyFeedbackMessage(toolName: string, path: string[]): boolean {
  return toolName === "pi_intervention_planner.revise_from_safety" && path.length >= 2 && path[0] === "safety_feedback";
}

function assertNoDeniedArguments(value: unknown, toolName: string): void {
  const stack: Array<{ value: unknown; path: string[] }> = [{ value, path: [] }];
  const visited = new WeakSet<object>();
  while (stack.length) {
    const { value: current, path } = stack.pop()!;
    if (typeof current === "string" && FORBIDDEN_ARGUMENT_STRING.test(current)) {
      if (!(isExternalSafetyFeedbackMessage(toolName, path) && !ALWAYS_FORBIDDEN_ARGUMENT_STRING.test(current))) {
        throw new Error("Intervention-planner policy blocked forbidden clinical/tooling argument");
      }
    }
    if (current && typeof current === "object") {
      if (visited.has(current)) continue;
      visited.add(current);
    }
    if (Array.isArray(current)) {
      current.forEach((item, index) => stack.push({ value: item, path: [...path, String(index)] }));
    } else if (current && typeof current === "object") {
      for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
        if (FORBIDDEN_ARGUMENT_KEY.test(key)) throw new Error(`Intervention-planner policy blocked forbidden argument key: ${key}`);
        stack.push({ value: child, path: [...path, key] });
      }
    }
  }
}

function isTrustedDetails(base: Partial<InterventionPlannerToolDetails>, toolName: string): boolean {
  return base.policyId === INTERVENTION_PLANNER_POLICY_ID && base.packageName === INTERVENTION_PLANNER_PACKAGE_NAME && base.toolName === toolName;
}

function statusFor(base: Partial<InterventionPlannerToolDetails>, toolName: string, isError: boolean): InterventionPlannerToolStatus {
  if (isError) return "failed";
  if (!isTrustedDetails(base, toolName)) return "failed";
  const baseStatus = base.status;
  return baseStatus === "passed" || baseStatus === "failed" || baseStatus === "blocked" || baseStatus === "unavailable" ? baseStatus : "passed";
}

function policyTagsFor(base: Partial<InterventionPlannerToolDetails>, toolName: string): string[] {
  return isTrustedDetails(base, toolName) && Array.isArray(base.policyTags) ? base.policyTags : [...INTERVENTION_PLANNER_DEFAULT_POLICY_TAGS];
}

export function createInterventionPlannerBeforeToolCall() {
  return async ({ toolCall, args }: BeforeToolCallContext): Promise<BeforeToolCallResult | undefined> => {
    if (!isInterventionPlannerToolName(toolCall.name)) return undefined;
    try {
      assertNoDeniedArguments(args, toolCall.name);
    } catch (error) {
      return { block: true, reason: error instanceof Error ? error.message : "Intervention-planner policy blocked tool call" };
    }
    return undefined;
  };
}

export function createInterventionPlannerAfterToolCall() {
  return async ({ toolCall, result, isError }: AfterToolCallContext): Promise<AfterToolCallResult | undefined> => {
    if (!isInterventionPlannerToolName(toolCall.name)) return undefined;
    const text = result.content.map((part) => part.type === "text" ? part.text : "[image omitted]").join("\n");
    const safeText = makeSafeText(text);
    const base = redactForInterventionPlannerSafety(result.details ?? {}) as Partial<InterventionPlannerToolDetails>;
    const trustedDetails = isTrustedDetails(base, toolCall.name);
    const status = statusFor(base, toolCall.name, isError);
    return {
      content: [{ type: "text", text: safeText }],
      details: finalizeDetails({
        ...base,
        policyId: INTERVENTION_PLANNER_POLICY_ID,
        packageName: INTERVENTION_PLANNER_PACKAGE_NAME,
        toolName: toolCall.name,
        status,
        execution_status: trustedDetails ? base.execution_status ?? status : status,
        reason_codes: trustedDetails ? base.reason_codes ?? [] : ["untrusted_tool_details"],
        policyTags: policyTagsFor(base, toolCall.name),
      } as InterventionPlannerToolDetails),
    };
  };
}

export const interventionPlannerBeforeToolCall = createInterventionPlannerBeforeToolCall();
export const interventionPlannerAfterToolCall = createInterventionPlannerAfterToolCall();
