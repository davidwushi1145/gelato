import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { KnowledgeWarehouseRuntimeToolName } from "@gelato/schemas";

export const KNOWLEDGE_WAREHOUSE_POLICY_ID = "oncoloop-pi-knowledge-warehouse-v1";
export const KNOWLEDGE_WAREHOUSE_PACKAGE_NAME = "@gelato/pi-knowledge-warehouse";

export type KnowledgeWarehouseToolStatus = "passed" | "failed" | "blocked" | "planned" | "applied" | "unavailable";

export interface KnowledgeWarehouseToolDetails {
  policyId: typeof KNOWLEDGE_WAREHOUSE_POLICY_ID;
  packageName: typeof KNOWLEDGE_WAREHOUSE_PACKAGE_NAME;
  toolName: KnowledgeWarehouseRuntimeToolName | string;
  status: KnowledgeWarehouseToolStatus;
  auditId: string;
  policyTags: string[];
  warnings?: string[];
  [key: string]: unknown;
}

export type KnowledgeWarehouseToolResult = AgentToolResult<KnowledgeWarehouseToolDetails>;
