import { KNOWLEDGE_WAREHOUSE_PACKAGE_NAME, KNOWLEDGE_WAREHOUSE_POLICY_ID, type KnowledgeWarehouseToolDetails, type KnowledgeWarehouseToolResult, type KnowledgeWarehouseToolStatus } from "./types.ts";
import { finalizeDetails, makeSafeText, sha256Text } from "./redaction.ts";

export function makeAuditId(toolName: string, seed = ""): string {
  return `kw_${sha256Text(`${toolName}:${seed}`).slice(0, 16)}`;
}

export function makeKnowledgeWarehouseResult(
  toolName: string,
  status: KnowledgeWarehouseToolStatus,
  text: string,
  details: Record<string, unknown> = {},
  policyTags: string[] = ["knowledge-warehouse", "fail-closed"],
): KnowledgeWarehouseToolResult {
  const safeText = makeSafeText(text);
  return {
    content: [{ type: "text", text: safeText }],
    details: finalizeDetails({
      ...details,
      policyId: KNOWLEDGE_WAREHOUSE_POLICY_ID,
      packageName: KNOWLEDGE_WAREHOUSE_PACKAGE_NAME,
      toolName,
      status,
      auditId: typeof details.auditId === "string" ? details.auditId : makeAuditId(toolName, safeText),
      policyTags,
    } as KnowledgeWarehouseToolDetails),
  };
}
