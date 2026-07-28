import {
  KNOWLEDGE_WAREHOUSE_POLICY_ID,
  createKnowledgeWarehouseTools,
  knowledgeWarehouseAfterToolCall,
  knowledgeWarehouseBeforeToolCall,
} from "../src/index.ts";

export const gelatoKnowledgeWarehouseExtension = {
  name: "gelato-pi-knowledge-warehouse",
  policyId: KNOWLEDGE_WAREHOUSE_POLICY_ID,
  tools: createKnowledgeWarehouseTools(),
  beforeToolCall: knowledgeWarehouseBeforeToolCall,
  afterToolCall: knowledgeWarehouseAfterToolCall,
};

/** @deprecated Use gelatoKnowledgeWarehouseExtension. */
export const oncoloopKnowledgeWarehouseExtension = gelatoKnowledgeWarehouseExtension;

export default gelatoKnowledgeWarehouseExtension;
