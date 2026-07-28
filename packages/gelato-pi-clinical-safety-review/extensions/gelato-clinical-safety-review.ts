import { clinicalSafetyReviewAfterToolCall, clinicalSafetyReviewBeforeToolCall } from "../src/guardrails.ts";
import { createClinicalSafetyReviewTools, type ClinicalSafetyReviewToolOptions } from "../src/tools/clinical-safety-review-tools.ts";
import { CLINICAL_SAFETY_REVIEW_POLICY_ID } from "../src/types.ts";

export function createGelatoClinicalSafetyReviewExtension(options: ClinicalSafetyReviewToolOptions = {}) {
  return {
    name: "gelato-pi-clinical-safety-review",
    policyId: CLINICAL_SAFETY_REVIEW_POLICY_ID,
    tools: createClinicalSafetyReviewTools(options),
    beforeToolCall: clinicalSafetyReviewBeforeToolCall,
    afterToolCall: clinicalSafetyReviewAfterToolCall,
  };
}

export const gelatoClinicalSafetyReviewExtension = createGelatoClinicalSafetyReviewExtension();
/** @deprecated Use createGelatoClinicalSafetyReviewExtension. */
export const createOncoloopClinicalSafetyReviewExtension = createGelatoClinicalSafetyReviewExtension;
/** @deprecated Use gelatoClinicalSafetyReviewExtension. */
export const oncoloopClinicalSafetyReviewExtension = gelatoClinicalSafetyReviewExtension;

export default gelatoClinicalSafetyReviewExtension;
