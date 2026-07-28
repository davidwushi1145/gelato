import { INTERVENTION_PLANNER_PACKAGE_NAME, INTERVENTION_PLANNER_POLICY_ID, type InterventionPlannerToolDetails, type InterventionPlannerToolName, type InterventionPlannerToolResult, type InterventionPlannerToolStatus } from "./types.ts";
import { finalizeDetails, makeSafeText } from "./redaction.ts";
import { INTERVENTION_PLANNER_DEFAULT_POLICY_TAGS } from "./policy/rules.ts";

export function makeInterventionPlannerResult(
  toolName: InterventionPlannerToolName,
  status: InterventionPlannerToolStatus,
  text: string,
  details: Partial<InterventionPlannerToolDetails> = {},
  policyTags: string[] = [...INTERVENTION_PLANNER_DEFAULT_POLICY_TAGS],
): InterventionPlannerToolResult {
  const safeText = makeSafeText(text);
  return {
    content: [{ type: "text", text: safeText }],
    details: finalizeDetails({
      ...details,
      policyId: INTERVENTION_PLANNER_POLICY_ID,
      packageName: INTERVENTION_PLANNER_PACKAGE_NAME,
      toolName,
      status,
      execution_status: details.execution_status ?? status,
      reason_codes: details.reason_codes ?? [],
      policyTags,
    }),
  };
}
