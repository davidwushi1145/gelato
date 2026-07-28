import type { EvidenceAllowedUse } from "../contracts/normalized-knowledge.ts";

export const ARTIFACT_INTEGRITY_ERROR_CODES = [
  "ARTIFACT_REF_MALFORMED",
  "ARTIFACT_REF_NOT_FOUND",
  "ARTIFACT_REF_EXPIRED",
  "ARTIFACT_REF_REPLAYED",
  "ARTIFACT_SCOPE_MISMATCH",
  "ARTIFACT_SCHEMA_MISMATCH",
  "ARTIFACT_HASH_MISMATCH",
  "ARTIFACT_POLICY_VERSION_MISMATCH",
  "ARTIFACT_UNAUTHORIZED",
  "ARTIFACT_UNSAFE_PAYLOAD",
] as const;
export type ArtifactIntegrityErrorCode = (typeof ARTIFACT_INTEGRITY_ERROR_CODES)[number];

export const POLICY_CONTRACT_ERROR_CODES = [
  "REQUEST_STRICTNESS_DOWNGRADE_IGNORED",
  "LEGACY_KNOWLEDGE_DISABLED",
  "LEGACY_LOCAL_KNOWLEDGE_DISABLED",
  "MIXED_GOVERNED_AND_LEGACY_DISABLED",
  "MODEL_CONTENT_BLOCKED_EMPTY",
] as const;
export type PolicyContractErrorCode = (typeof POLICY_CONTRACT_ERROR_CODES)[number];

export const KNOWLEDGE_CONTEXT_TOOL_ERROR_CODES = [
  "INVALID_KNOWLEDGE_CONTEXT_REF",
  "KNOWLEDGE_CONTEXT_REQUIRED",
  "KNOWLEDGE_CONTEXT_UNAVAILABLE",
  "KNOWLEDGE_CONTEXT_REJECTED",
  "KNOWLEDGE_CONTEXT_INCOMPATIBLE",
  "KNOWLEDGE_CONTEXT_INTERNAL_ERROR",
  "KNOWLEDGE_CONTEXT_EMPTY",
  "KNOWLEDGE_CONTEXT_ALL_ITEMS_EXCLUDED",
] as const;
export type KnowledgeContextToolErrorCode = (typeof KNOWLEDGE_CONTEXT_TOOL_ERROR_CODES)[number];

export type EvidenceContractErrorCode = ArtifactIntegrityErrorCode | PolicyContractErrorCode | KnowledgeContextToolErrorCode;

export interface EvidenceStagePolicy {
  requireKnowledgeContext?: boolean;
  requireUsableKnowledge?: boolean;
  requireStrictKnowledgeContext?: boolean;
  failOnArtifactIntegrityError?: boolean;
  failOnItemValidationError?: boolean;
  failOnWarehouseExcludedItems?: boolean;
  failOnDedupSuppression?: boolean;
  allowLegacyLocalKnowledge?: boolean;
  allowMixedGovernedAndLegacy?: boolean;
  exposeBlockedItemsToModel?: boolean;
  allowedUsesFloor?: EvidenceAllowedUse[];
}

export interface RuntimeEvidenceProfile {
  kind?: "production" | "dev" | "test";
  requireStrictKnowledgeContext?: boolean;
  allowLegacyLocalKnowledge?: boolean;
  allowMixedGovernedAndLegacy?: boolean;
}

export interface EvidenceRequestPolicyControls {
  request_strict_knowledge_context?: boolean;
}

export interface EffectiveEvidencePolicy {
  requireKnowledgeContext: boolean;
  requireUsableKnowledge: boolean;
  requireStrictKnowledgeContext: boolean;
  failOnArtifactIntegrityError: true;
  failOnItemValidationError: boolean;
  failOnWarehouseExcludedItems: boolean;
  failOnDedupSuppression: boolean;
  allowLegacyLocalKnowledge: boolean;
  allowMixedGovernedAndLegacy: boolean;
  exposeBlockedItemsToModel: false;
  warnings: PolicyContractErrorCode[];
}

export const DEFAULT_EVIDENCE_STAGE_POLICY: Required<Pick<
  EvidenceStagePolicy,
  "requireKnowledgeContext" |
  "requireUsableKnowledge" |
  "requireStrictKnowledgeContext" |
  "failOnArtifactIntegrityError" |
  "failOnItemValidationError" |
  "failOnWarehouseExcludedItems" |
  "failOnDedupSuppression" |
  "allowLegacyLocalKnowledge" |
  "allowMixedGovernedAndLegacy" |
  "exposeBlockedItemsToModel"
>> = {
  requireKnowledgeContext: false,
  requireUsableKnowledge: false,
  requireStrictKnowledgeContext: false,
  failOnArtifactIntegrityError: true,
  failOnItemValidationError: false,
  failOnWarehouseExcludedItems: false,
  failOnDedupSuppression: false,
  allowLegacyLocalKnowledge: false,
  allowMixedGovernedAndLegacy: false,
  exposeBlockedItemsToModel: false,
};

export function computeEffectiveEvidencePolicy(
  request: EvidenceRequestPolicyControls = {},
  stagePolicy: EvidenceStagePolicy = {},
  runtimeProfile: RuntimeEvidenceProfile = {},
): EffectiveEvidencePolicy {
  const requestTightensStrict = request.request_strict_knowledge_context === true;
  const attemptedStrictDowngrade = request.request_strict_knowledge_context === false
    && (stagePolicy.requireStrictKnowledgeContext === true || runtimeProfile.requireStrictKnowledgeContext === true);
  const warnings: PolicyContractErrorCode[] = attemptedStrictDowngrade ? ["REQUEST_STRICTNESS_DOWNGRADE_IGNORED"] : [];
  const runtimeAllowsLegacy = runtimeProfile.allowLegacyLocalKnowledge === true && (runtimeProfile.kind === "dev" || runtimeProfile.kind === "test");
  const runtimeAllowsMixed = runtimeProfile.allowMixedGovernedAndLegacy === true && (runtimeProfile.kind === "dev" || runtimeProfile.kind === "test");

  return {
    requireKnowledgeContext: stagePolicy.requireKnowledgeContext ?? DEFAULT_EVIDENCE_STAGE_POLICY.requireKnowledgeContext,
    requireUsableKnowledge: stagePolicy.requireUsableKnowledge ?? DEFAULT_EVIDENCE_STAGE_POLICY.requireUsableKnowledge,
    requireStrictKnowledgeContext: stagePolicy.requireStrictKnowledgeContext === true || runtimeProfile.requireStrictKnowledgeContext === true || requestTightensStrict,
    failOnArtifactIntegrityError: true,
    failOnItemValidationError: stagePolicy.failOnItemValidationError ?? DEFAULT_EVIDENCE_STAGE_POLICY.failOnItemValidationError,
    failOnWarehouseExcludedItems: stagePolicy.failOnWarehouseExcludedItems ?? DEFAULT_EVIDENCE_STAGE_POLICY.failOnWarehouseExcludedItems,
    failOnDedupSuppression: stagePolicy.failOnDedupSuppression ?? DEFAULT_EVIDENCE_STAGE_POLICY.failOnDedupSuppression,
    allowLegacyLocalKnowledge: stagePolicy.allowLegacyLocalKnowledge === true && runtimeAllowsLegacy,
    allowMixedGovernedAndLegacy: stagePolicy.allowMixedGovernedAndLegacy === true && runtimeAllowsMixed,
    exposeBlockedItemsToModel: false,
    warnings,
  };
}

export interface LegacyKnowledgePolicyRequest {
  knowledge_context_ref?: string;
  knowledge_collection_ids?: string[];
}

export interface LegacyKnowledgePolicyDecision {
  allowed: boolean;
  errors: PolicyContractErrorCode[];
  warnings: string[];
}

export function evaluateLegacyKnowledgePolicy(request: LegacyKnowledgePolicyRequest, policy: Pick<EffectiveEvidencePolicy, "allowLegacyLocalKnowledge" | "allowMixedGovernedAndLegacy">): LegacyKnowledgePolicyDecision {
  const hasLegacy = Array.isArray(request.knowledge_collection_ids) && request.knowledge_collection_ids.length > 0;
  const hasGoverned = typeof request.knowledge_context_ref === "string" && request.knowledge_context_ref.length > 0;
  const errors: PolicyContractErrorCode[] = [];
  const warnings: string[] = [];
  if (hasLegacy && !policy.allowLegacyLocalKnowledge) errors.push("LEGACY_KNOWLEDGE_DISABLED");
  if (hasLegacy && hasGoverned && !policy.allowMixedGovernedAndLegacy) errors.push("MIXED_GOVERNED_AND_LEGACY_DISABLED");
  if (hasLegacy && errors.length === 0) warnings.push("legacy_local_offline_fixture_enabled_by_runtime_policy");
  return { allowed: errors.length === 0, errors, warnings };
}

export function artifactIntegrityErrorToResult(code: ArtifactIntegrityErrorCode): { status: "blocked" | "failed"; terminate: true; code: ArtifactIntegrityErrorCode } {
  return { status: code === "ARTIFACT_UNSAFE_PAYLOAD" ? "blocked" : "failed", terminate: true, code };
}

export function knowledgeContextErrorToResult(code: KnowledgeContextToolErrorCode): { status: "blocked" | "failed" | "unavailable"; terminate: true; code: KnowledgeContextToolErrorCode } {
  if (code === "KNOWLEDGE_CONTEXT_UNAVAILABLE") return { status: "unavailable", terminate: true, code };
  if (code === "KNOWLEDGE_CONTEXT_INTERNAL_ERROR") return { status: "failed", terminate: true, code };
  return { status: "blocked", terminate: true, code };
}
