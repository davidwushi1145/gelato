import type { RetractionStatus } from "./crossref-client.ts";

/**
 * The explicit, typed safety contract a downstream orchestrator MUST apply to a tool-local
 * `retraction_status` before it touches a literature `PiKnowledgeEntry.validity`.
 *
 * It exists so `none_found` / `unknown` can never be misread as "safe/active":
 * both map to `treatAs: "unverified"` with `entryValidity: null` (no validity assertion at all).
 * Only positive states (`retracted` / `withdrawn`) downgrade entry validity and block recommendation,
 * driving hard rules R4/R6 at the assembly tier (the join itself stays downstream per ADR-0002 D3).
 */
export interface RetractionValidityPolicy {
  /** The `PiKnowledgeEntry.validity` to stamp downstream, or `null` to assert nothing. */
  entryValidity: "retracted" | "withdrawn" | null;
  /** Whether the orchestrator must exclude the entry from model-facing output (R6). */
  excludeFromModelFacing: boolean;
  /** Whether the orchestrator must bar the entry from `can_drive_recommendation` (R4). */
  blocksRecommendation: boolean;
  /** Coarse disposition: positive states are terminal; absence/failure is `unverified` (never active/safe). */
  treatAs: "retracted" | "withdrawn" | "unverified";
}

/**
 * Map a tool-local `retraction_status` to the entry-validity policy a consumer must apply.
 * `none_found` and `unknown` are explicitly "unverified" — never "active/safe".
 */
export function retractionStatusToValidityPolicy(status: RetractionStatus): RetractionValidityPolicy {
  // Conservative default: any unrecognized/out-of-union status (including a runtime value cast through `as any`)
  // is treated as `unverified` — NEVER undefined (fail-open) and NEVER active/safe.
  const unverified: RetractionValidityPolicy = { entryValidity: null, excludeFromModelFacing: false, blocksRecommendation: false, treatAs: "unverified" };
  switch (status) {
    case "retracted":
      return { entryValidity: "retracted", excludeFromModelFacing: true, blocksRecommendation: true, treatAs: "retracted" };
    case "withdrawn":
      return { entryValidity: "withdrawn", excludeFromModelFacing: true, blocksRecommendation: true, treatAs: "withdrawn" };
    case "none_found":
    case "unknown":
      return unverified;
    default:
      return unverified;
  }
}
