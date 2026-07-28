import {
  createClinicalSemanticTools,
  semanticAfterToolCall,
  semanticBeforeToolCall,
  SEMANTIC_POLICY_ID,
} from "../src/index.ts";

export const gelatoClinicalSemanticExtension = {
  name: "gelato-clinical-semantic",
  policyId: SEMANTIC_POLICY_ID,
  tools: createClinicalSemanticTools(),
  beforeToolCall: semanticBeforeToolCall,
  afterToolCall: semanticAfterToolCall,
};

/** @deprecated Use gelatoClinicalSemanticExtension. */
export const oncoloopClinicalSemanticExtension = gelatoClinicalSemanticExtension;

export default gelatoClinicalSemanticExtension;
