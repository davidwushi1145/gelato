import { finalVerifierAfterToolCall, finalVerifierBeforeToolCall } from "../src/guardrails.ts";
import { createFinalVerifierTools, type FinalVerifierToolOptions } from "../src/tools/final-verifier-tools.ts";
import { FINAL_VERIFIER_POLICY_ID } from "../src/types.ts";

export function createGelatoFinalVerifierExtension(options: FinalVerifierToolOptions = {}) {
  return {
    name: "gelato-pi-final-verifier",
    policyId: FINAL_VERIFIER_POLICY_ID,
    tools: createFinalVerifierTools(options),
    beforeToolCall: finalVerifierBeforeToolCall,
    afterToolCall: finalVerifierAfterToolCall,
  };
}

export const gelatoFinalVerifierExtension = createGelatoFinalVerifierExtension();
/** @deprecated Use createGelatoFinalVerifierExtension. */
export const createOncoloopFinalVerifierExtension = createGelatoFinalVerifierExtension;
/** @deprecated Use gelatoFinalVerifierExtension. */
export const oncoloopFinalVerifierExtension = gelatoFinalVerifierExtension;

export default gelatoFinalVerifierExtension;
