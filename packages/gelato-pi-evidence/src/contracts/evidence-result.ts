import type { EvidenceItem, EvidenceToolStatus } from "../types.ts";
import type { EvidenceContractErrorCode } from "../policy/stage-policy.ts";

export interface ModelFacingTextContent {
  type: "text";
  text: string;
}

export interface EvidenceResultContractDetails<TItem = EvidenceItem> {
  status: EvidenceToolStatus;
  reason?: string;
  code?: EvidenceContractErrorCode;
  items?: TItem[];
  warnings?: string[];
  policy_summary?: Record<string, unknown>;
}

export interface EvidenceResultContract<TItem = EvidenceItem> {
  status: EvidenceToolStatus;
  terminate?: boolean;
  content: ModelFacingTextContent[];
  details: EvidenceResultContractDetails<TItem>;
}

export function makeBlockedEvidenceResultContract<TItem = EvidenceItem>(args: {
  status?: Extract<EvidenceToolStatus, "blocked" | "failed" | "unavailable">;
  reason: string;
  code?: EvidenceContractErrorCode;
  auditItems?: TItem[];
  terminate?: boolean;
}): EvidenceResultContract<TItem> {
  const status = args.status ?? "blocked";
  return {
    status,
    terminate: args.terminate,
    content: [{ type: "text", text: `${status}: model-facing evidence unavailable` }],
    details: {
      status,
      reason: args.reason,
      code: args.code,
      items: args.auditItems,
    },
  };
}

export function extractModelFacingEvidenceItems<TItem = EvidenceItem>(result: Pick<EvidenceResultContract<TItem>, "status" | "details">): TItem[] {
  if (result.status !== "passed") return [];
  return Array.isArray(result.details.items) ? result.details.items : [];
}

export function policySummaryWithoutCapabilityRef(summary: Record<string, unknown>): Record<string, unknown> {
  const { knowledge_context_ref: _ref, ...safeSummary } = summary;
  return safeSummary;
}
