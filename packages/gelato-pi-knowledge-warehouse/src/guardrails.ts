import type { AfterToolCallContext, AfterToolCallResult, BeforeToolCallContext, BeforeToolCallResult } from "@earendil-works/pi-agent-core";
import { KNOWLEDGE_WAREHOUSE_RUNTIME_PREFIX } from "@gelato/schemas";
import { assertKnowledgeEntryAllowed } from "./hard-rules.ts";
import { assertApplyAllowed, assertNoLiveConfig } from "./policy/validators.ts";
import { finalizeDetails, makeSafeText, redactForKnowledgeWarehouseSafety } from "./redaction.ts";
import { KNOWLEDGE_WAREHOUSE_PACKAGE_NAME, KNOWLEDGE_WAREHOUSE_POLICY_ID, type KnowledgeWarehouseToolDetails, type KnowledgeWarehouseToolStatus } from "./types.ts";

export function isKnowledgeWarehouseToolName(name: string): boolean {
  return name.startsWith(`${KNOWLEDGE_WAREHOUSE_RUNTIME_PREFIX}.`);
}

function trusted(base: Partial<KnowledgeWarehouseToolDetails>, toolName: string): boolean {
  return base.policyId === KNOWLEDGE_WAREHOUSE_POLICY_ID && base.packageName === KNOWLEDGE_WAREHOUSE_PACKAGE_NAME && base.toolName === toolName;
}

function isStatus(value: unknown): value is KnowledgeWarehouseToolStatus {
  return value === "passed" || value === "failed" || value === "blocked" || value === "planned" || value === "applied" || value === "unavailable";
}

function statusFor(base: Partial<KnowledgeWarehouseToolDetails>, toolName: string, isError: boolean): KnowledgeWarehouseToolStatus {
  if (isError) return "failed";
  if (trusted(base, toolName) && isStatus(base.status)) return base.status;
  if (isStatus(base.status) && (base.status === "blocked" || base.status === "failed" || base.status === "unavailable")) return base.status;
  return "passed";
}

function isConfigBearingTool(toolName: string): boolean {
  return toolName === "pi_knowledge_warehouse.register_source" || toolName === "pi_knowledge_warehouse.ingest_document";
}

export function createKnowledgeWarehouseBeforeToolCall() {
  return async ({ toolCall, args }: BeforeToolCallContext): Promise<BeforeToolCallResult | undefined> => {
    if (!isKnowledgeWarehouseToolName(toolCall.name)) return undefined;
    try {
      if (isConfigBearingTool(toolCall.name)) assertNoLiveConfig(args);
      if (toolCall.name === "pi_knowledge_warehouse.register_source" || toolCall.name === "pi_knowledge_warehouse.ingest_document") {
        assertApplyAllowed((args ?? {}) as { mode?: string; backend_profile?: string; idempotency_key?: string });
      }
      if (toolCall.name === "pi_knowledge_warehouse.validate_entry") {
        const entry = (args as { entry?: unknown } | undefined)?.entry;
        assertKnowledgeEntryAllowed(entry);
      }
    } catch (error) {
      return { block: true, reason: error instanceof Error ? error.message : "Knowledge warehouse policy blocked tool call" };
    }
    return undefined;
  };
}

export function createKnowledgeWarehouseAfterToolCall() {
  return async ({ toolCall, result, isError }: AfterToolCallContext): Promise<AfterToolCallResult | undefined> => {
    if (!isKnowledgeWarehouseToolName(toolCall.name)) return undefined;
    const text = result.content.map((part: { type: string; text?: string }) => part.type === "text" ? part.text ?? "" : "[image omitted]").join("\n");
    const safeText = makeSafeText(text);
    const base = redactForKnowledgeWarehouseSafety(result.details ?? {}) as Partial<KnowledgeWarehouseToolDetails>;
    return {
      content: [{ type: "text", text: safeText }],
      details: finalizeDetails({
        ...base,
        policyId: KNOWLEDGE_WAREHOUSE_POLICY_ID,
        packageName: KNOWLEDGE_WAREHOUSE_PACKAGE_NAME,
        toolName: toolCall.name,
        status: statusFor(base, toolCall.name, isError),
        auditId: typeof base.auditId === "string" ? base.auditId : `kw_${toolCall.name.replace(/[^a-z0-9]+/gi, "_")}`,
        policyTags: Array.isArray(base.policyTags) ? base.policyTags : ["knowledge-warehouse"],
      } as KnowledgeWarehouseToolDetails),
    };
  };
}

export const knowledgeWarehouseBeforeToolCall = createKnowledgeWarehouseBeforeToolCall();
export const knowledgeWarehouseAfterToolCall = createKnowledgeWarehouseAfterToolCall();
