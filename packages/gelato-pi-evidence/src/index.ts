export { createEvidenceTools } from "./tools/evidence-tools.ts";
export { createEvidenceBeforeToolCall, createEvidenceAfterToolCall, evidenceBeforeToolCall, evidenceAfterToolCall } from "./guardrails.ts";
export { EVIDENCE_POLICY_ID } from "./types.ts";
export type {
  CaseRecord,
  CaseSummary,
  ClinicalEvent,
  ControlledBackendProfile,
  EvidenceBundle,
  EvidenceExclusionItem,
  EvidenceItem,
  EvidenceItemMetadata,
  EvidencePolicySummary,
  EvidenceReleaseContract,
  EvidenceToolDetails,
  EvidenceToolResult,
  KnowledgeChunk,
  KnowledgeChunkMetadata,
  KnowledgeContextEvidenceMetadata,
  KnowledgeDocumentMetadata,
  KnowledgeDocumentInput,
  KnowledgeIngestManifest,
  KnowledgeSearchFilters,
  KnowledgeUpsertAction,
  KnowledgeUpsertPlan,
  PolicyMode,
  PolicyStatus,
  PolicyAuditExclusion,
  SafeClinicalEventDetails,
  SemanticFeature,
} from "./types.ts";
export {
  convertKnowledgeContextArtifactToEvidence,
  mapResolverRejectCodeToEvidenceCode,
  renderKnowledgeCitationV1,
} from "./artifacts/knowledge-context-consumer.ts";
export {
  attachTrustedEvidenceBundleArtifactIdentity,
  createTrustedEvidenceBundleArtifactV1,
} from "./artifacts/evidence-bundle-artifact.ts";
export {
  InMemoryEvidenceBundleArtifactStoreV1,
  createInMemoryEvidenceBundleArtifactStoreV1,
} from "./stores/in-memory-evidence-bundle-artifact-store.ts";
export type {
  TrustedEvidenceBundleArtifactPutResultV1,
  TrustedEvidenceBundleArtifactStoreV1,
} from "./stores/in-memory-evidence-bundle-artifact-store.ts";
export type { EvidenceToolOptions } from "./tools/evidence-tools.ts";
export type { CasePackStore } from "./stores/case-pack-store.ts";
export {
  MODEL_FACING_ALLOWED_SEMANTICS,
  classifyEventPolicy,
  eventVisibleInMode,
  normalizePolicyMode,
} from "./policy/rules.ts";
export type {
  KnowledgeContextConsumerErrorCode,
  KnowledgeContextConsumerResult,
  KnowledgeContextRuntimeContextProviderForEvidenceV1,
  KnowledgeContextRuntimeContextV1,
  TrustedKnowledgeContextResolverV1,
  TrustedKnowledgeContextResolveResultV1,
} from "./artifacts/knowledge-context-consumer.ts";

export {
  KnowledgeContextRef,
} from "./schemas.ts";
export {
  KNOWLEDGE_CONTEXT_REF_PATTERN,
  KNOWLEDGE_CONTEXT_REF_PATTERN_SOURCE,
  KNOWLEDGE_CONTEXT_REF_SCHEMA,
  assertKnowledgeContextRef,
  isKnowledgeContextRef,
} from "./contracts/knowledge-context-ref.ts";
export type {
  KnowledgeContextRef as KnowledgeContextRefValue,
} from "./contracts/knowledge-context-ref.ts";
export type {
  EvidenceRuntimeContext,
  KnowledgeContextArtifact,
  KnowledgeContextArtifactHeader,
  KnowledgeContextCapabilityBinding,
  KnowledgeContextResolveResult,
  KnowledgeContextResolver,
} from "./artifacts/knowledge-context-resolver.ts";
export {
  EVIDENCE_ALLOWED_USE_VALUES,
  KNOWLEDGE_FRESHNESS_CADENCE_VALUES,
  NORMALIZED_EVIDENCE_ROLE_VALUES,
  NORMALIZED_KNOWLEDGE_SOURCE_TYPE_VALUES,
  NORMALIZED_REPRESENTATION_VALUES,
  NORMALIZED_VALIDITY_VALUES,
  VISIBILITY_VALUES,
  normalizeEvidenceRole,
  normalizeFreshness,
  normalizeKnowledgePolicy,
  normalizeRepresentation,
  normalizeSourceType,
  normalizeValidity,
} from "./contracts/normalized-knowledge.ts";
export type {
  EvidenceAllowedUse,
  KnowledgeFreshnessCadence,
  KnowledgeUseRestrictions,
  NormalizedEvidenceRole,
  NormalizedFreshness,
  NormalizedKnowledgePolicy,
  NormalizedKnowledgePolicyInput,
  NormalizedKnowledgeSourceType,
  NormalizedRepresentation,
  NormalizedValidity,
  Visibility,
} from "./contracts/normalized-knowledge.ts";
export {
  extractModelFacingEvidenceItems,
  makeBlockedEvidenceResultContract,
  policySummaryWithoutCapabilityRef,
} from "./contracts/evidence-result.ts";
export type {
  EvidenceResultContract,
  EvidenceResultContractDetails,
  ModelFacingTextContent,
} from "./contracts/evidence-result.ts";
export {
  ARTIFACT_INTEGRITY_ERROR_CODES,
  DEFAULT_EVIDENCE_STAGE_POLICY,
  POLICY_CONTRACT_ERROR_CODES,
  KNOWLEDGE_CONTEXT_TOOL_ERROR_CODES,
  artifactIntegrityErrorToResult,
  computeEffectiveEvidencePolicy,
  evaluateLegacyKnowledgePolicy,
  knowledgeContextErrorToResult,
} from "./policy/stage-policy.ts";
export type {
  ArtifactIntegrityErrorCode,
  EffectiveEvidencePolicy,
  EvidenceContractErrorCode,
  EvidenceRequestPolicyControls,
  EvidenceStagePolicy,
  LegacyKnowledgePolicyDecision,
  LegacyKnowledgePolicyRequest,
  KnowledgeContextToolErrorCode,
  PolicyContractErrorCode,
  RuntimeEvidenceProfile,
} from "./policy/stage-policy.ts";
