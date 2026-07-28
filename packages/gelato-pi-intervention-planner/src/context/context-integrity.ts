import type { InterventionContextBuildResult } from "../types.ts";
import { stableJsonHash } from "../trace.ts";

export type StampableInterventionContext = Omit<InterventionContextBuildResult, "context_id" | "context_digest"> & {
  context_id?: string;
  context_digest?: string;
};

function contextDigestPayload(context: StampableInterventionContext): Record<string, unknown> {
  return {
    patient_id: context.patient_id,
    snapshot_id: context.snapshot_id,
    state_version: context.state_version,
    mode: context.mode,
    query: context.query,
    claims: context.claims,
    label_claims: context.label_claims,
    regulatory_gates: context.regulatory_gates,
    literature: context.literature,
    missing_context: context.missing_context,
    warnings: context.warnings,
    evidence_role_summary: context.evidence_role_summary,
  };
}

export function computeInterventionContextDigest(context: StampableInterventionContext): string {
  return `ctxd:sha256:${stableJsonHash(contextDigestPayload(context), 32)}`;
}

export function computeInterventionContextId(context: StampableInterventionContext): string {
  return `ctx:${context.mode}:${stableJsonHash({ context_digest: computeInterventionContextDigest(context) }, 12)}`;
}

export function stampInterventionContext(context: StampableInterventionContext): InterventionContextBuildResult {
  const context_digest = computeInterventionContextDigest(context);
  return {
    ...context,
    context_digest,
    context_id: `ctx:${context.mode}:${stableJsonHash({ context_digest }, 12)}`,
  };
}
