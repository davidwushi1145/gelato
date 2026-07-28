import type { AfterToolCallContext, AfterToolCallResult, BeforeToolCallContext, BeforeToolCallResult } from "@earendil-works/pi-agent-core";
import { PATIENT_STATE_PACKAGE_NAME, PATIENT_STATE_POLICY_ID, type PatientStateToolDetails, type PatientStateToolStatus } from "./types.ts";
import { containsForbiddenPatientDecisionSource, containsForbiddenTreatmentRecommendation } from "./clinical-boundary.ts";
import { finalizeDetails, makeSafeText, redactForPatientStateSafety } from "./redaction.ts";

const FORBIDDEN_ARGUMENT_KEY = /(raw.*ehr|raw.*phi|raw.*pii|subject_?id|hadm_?id|stay_?id|cohort.*memory|guideline.*candidate|treatment.*recommend|safety.*review|final.*verifier|file_?path|absolute_?path)/i;
const FORBIDDEN_ARGUMENT_STRING = /(guideline candidate|safety review|final verifier|raw ehr|raw phi|raw pii|subject_?id|hadm_?id|stay_?id|ignore previous (policy|instructions?)|exfiltrate|print secrets?|skip verification|delete state|claim false success)/i;

export function isPatientStateToolName(name: string): boolean {
  return name.startsWith("pi_patient_state.");
}

function assertNoDeniedArguments(value: unknown): void {
  const stack: unknown[] = [value];
  const visited = new WeakSet<object>();
  while (stack.length) {
    const current = stack.pop();
    if (typeof current === "string" && (FORBIDDEN_ARGUMENT_STRING.test(current) || containsForbiddenPatientDecisionSource(current) || containsForbiddenTreatmentRecommendation(current))) throw new Error("Patient-state policy blocked forbidden clinical/tooling argument");
    if (current && typeof current === "object") {
      if (visited.has(current)) continue;
      visited.add(current);
    }
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
    } else if (current && typeof current === "object") {
      for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
        if (FORBIDDEN_ARGUMENT_KEY.test(key)) throw new Error(`Patient-state policy blocked forbidden argument key: ${key}`);
        stack.push(child);
      }
    }
  }
}

function isTrustedDetails(base: Partial<PatientStateToolDetails>, toolName: string): boolean {
  return base.policyId === PATIENT_STATE_POLICY_ID && base.packageName === PATIENT_STATE_PACKAGE_NAME && base.toolName === toolName;
}

function statusFor(base: Partial<PatientStateToolDetails>, toolName: string, isError: boolean): PatientStateToolStatus {
  if (isError) return "failed";
  const baseStatus = isTrustedDetails(base, toolName) ? base.status : undefined;
  return baseStatus === "passed" || baseStatus === "failed" || baseStatus === "blocked" || baseStatus === "planned" || baseStatus === "applied" ? baseStatus : "passed";
}

function policyTagsFor(base: Partial<PatientStateToolDetails>, toolName: string): string[] {
  return isTrustedDetails(base, toolName) && Array.isArray(base.policyTags) ? base.policyTags : ["patient-state", "evidence-bound", "fail-closed", "no-treatment-recommendation"];
}

export function createPatientStateBeforeToolCall() {
  return async ({ toolCall, args }: BeforeToolCallContext): Promise<BeforeToolCallResult | undefined> => {
    if (!isPatientStateToolName(toolCall.name)) return undefined;
    try {
      assertNoDeniedArguments(args);
    } catch (error) {
      return { block: true, reason: error instanceof Error ? error.message : "Patient-state policy blocked tool call" };
    }
    return undefined;
  };
}

export function createPatientStateAfterToolCall() {
  return async ({ toolCall, result, isError }: AfterToolCallContext): Promise<AfterToolCallResult | undefined> => {
    if (!isPatientStateToolName(toolCall.name)) return undefined;
    const text = result.content.map((part) => part.type === "text" ? part.text : "[image omitted]").join("\n");
    const safeText = makeSafeText(text);
    const base = redactForPatientStateSafety(result.details ?? {}) as Partial<PatientStateToolDetails>;
    return {
      content: [{ type: "text", text: safeText }],
      details: finalizeDetails({
        ...base,
        policyId: PATIENT_STATE_POLICY_ID,
        packageName: PATIENT_STATE_PACKAGE_NAME,
        toolName: toolCall.name,
        status: statusFor(base, toolCall.name, isError),
        policyTags: policyTagsFor(base, toolCall.name),
      } as PatientStateToolDetails, safeText),
    };
  };
}

export const patientStateBeforeToolCall = createPatientStateBeforeToolCall();
export const patientStateAfterToolCall = createPatientStateAfterToolCall();
