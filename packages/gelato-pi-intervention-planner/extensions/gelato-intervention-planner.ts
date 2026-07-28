import { interventionPlannerAfterToolCall, interventionPlannerBeforeToolCall } from "../src/guardrails.ts";
import { createInterventionPlannerTools, type InterventionPlannerToolOptions } from "../src/tools/intervention-planner-tools.ts";
import { INTERVENTION_PLANNER_POLICY_ID } from "../src/types.ts";

export function createGelatoInterventionPlannerExtension(options: InterventionPlannerToolOptions = {}) {
  return {
    name: "gelato-pi-intervention-planner",
    policyId: INTERVENTION_PLANNER_POLICY_ID,
    tools: createInterventionPlannerTools(options),
    beforeToolCall: interventionPlannerBeforeToolCall,
    afterToolCall: interventionPlannerAfterToolCall,
  };
}

export const gelatoInterventionPlannerExtension = createGelatoInterventionPlannerExtension();
/** @deprecated Use createGelatoInterventionPlannerExtension. */
export const createOncoloopInterventionPlannerExtension = createGelatoInterventionPlannerExtension;
/** @deprecated Use gelatoInterventionPlannerExtension. */
export const oncoloopInterventionPlannerExtension = gelatoInterventionPlannerExtension;

export default gelatoInterventionPlannerExtension;
