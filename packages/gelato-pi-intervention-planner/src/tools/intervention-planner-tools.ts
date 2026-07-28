import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  PLANNER_CANDIDATE_PACKAGE_SCHEMA_VERSION_V1,
  RANK_CANDIDATES_RESULT_SCHEMA_VERSION_V1,
  canonicalizeCandidatePackageReplayV1,
  canonicalizeJsonV1,
  computeSafetyFeedbackDigestV1,
  computeSafetyRevisionFingerprintV1,
  computePlannerCandidateIdV1,
  stampCandidatePackageIdentityV1,
  validateCandidatePackageCanonicalIdentityV1,
  validatePlannerRunBindingV1,
  validatePlannerContextV1,
  validateRankCandidatesResultV1,
  validateSafetyFeedbackV1,
  type CandidateReadinessBucketsV1,
  type CandidatePackageV1,
  type GovernedClaimMatchEntryV1,
  type GovernedClinicalClaimV1,
  type KnowledgeSupportV1,
  type PlannerCandidateV1,
  type PlannerContextV1,
  type PlannerRunBindingV1,
  type RankCandidatesResultV1,
  type ResolvedPlannerInputsV1,
  type SafetyCandidateDecisionV1,
  type SafetyFeedbackV1,
  type TrustedSafetyFeedbackResolverArgs,
  type TrustedSafetyFeedbackResolution,
  type TrustedSafetyFeedbackStore,
} from "@gelato/schemas";
import { makeInterventionPlannerResult } from "../result.ts";
import { ReviseFromSafetyCompatParams, TOOL_PARAM_SCHEMAS } from "../schemas.ts";
import { PUBLIC_INTERVENTION_PLANNER_TOOL_NAMES, type InterventionPlannerToolDetails, type InterventionPlannerToolName } from "../types.ts";
import { assertClosedArgs } from "../policy/validators.ts";
import { buildTrustedPlannerContextV1, computePlannerContextDigestV1 } from "../context/planner-context.ts";
import { matchGovernedClaimsCanonicalV1 } from "../context/governed-claim-match.ts";

export interface TrustedPlannerInputResolverArgs {
  locked_snapshot_ref: string;
  evidence_bundle_ref: string;
  binding: PlannerRunBindingV1;
}

export interface TrustedPlannerContextResolverArgs {
  planner_context_ref: string;
  binding: PlannerRunBindingV1;
}

export interface TrustedPlannerContextStore {
  put?: (context: PlannerContextV1) => Promise<string> | string;
  resolve?: (input: TrustedPlannerContextResolverArgs) => Promise<PlannerContextV1> | PlannerContextV1;
}

export interface TrustedCandidatePackageResolverArgs {
  candidate_package_ref: string;
  binding: PlannerRunBindingV1;
}

export interface TrustedCandidatePackageStore {
  put?: (candidatePackage: CandidatePackageV1) => Promise<string> | string;
  resolve?: (input: TrustedCandidatePackageResolverArgs) => Promise<CandidatePackageV1> | CandidatePackageV1;
}

// TrustedSafetyFeedback{ResolverArgs,Resolution,Store} were promoted to
// @gelato/schemas (safety-feedback-store.ts) so the safety-review producer
// and this consumer share one source-of-truth interface. Re-exported here to
// preserve the planner package's existing deep-import surface.
export type { TrustedSafetyFeedbackResolverArgs, TrustedSafetyFeedbackResolution, TrustedSafetyFeedbackStore };

export interface TrustedRevisionStorePutArgs {
  idempotency_key: string;
  fingerprint: string;
  candidate_package: CandidatePackageV1;
  binding: PlannerRunBindingV1;
  source_candidate_package_id: string;
  safety_review_id: string;
}

export type TrustedRevisionStorePutResult =
  | { status: "created"; candidate_package?: CandidatePackageV1; candidate_package_ref?: string; fingerprint?: string }
  | { status: "replayed"; candidate_package: CandidatePackageV1; candidate_package_ref?: string; fingerprint?: string }
  | { status: "conflict"; existing_fingerprint?: string; candidate_package?: CandidatePackageV1; candidate_package_ref?: string };

export interface TrustedRevisionStore {
  putIfAbsent?: (input: TrustedRevisionStorePutArgs) => Promise<TrustedRevisionStorePutResult | undefined> | TrustedRevisionStorePutResult | undefined;
  resolve?: (input: { candidate_package_ref: string; binding: PlannerRunBindingV1 }) => Promise<CandidatePackageV1> | CandidatePackageV1;
}

export interface InterventionPlannerToolOptions {
  /**
   * Trusted host/factory closure. Production tools must obtain resolved planner
   * inputs through this closure, never from public tool JSON arguments.
   */
  trustedPlannerInputResolver?: (input: TrustedPlannerInputResolverArgs) => Promise<ResolvedPlannerInputsV1> | ResolvedPlannerInputsV1;
  /**
   * Trusted host/factory closure for resolving opaque planner_context_ref values.
   * Public match_governed_claims must use this resolver/store in production.
   */
  trustedPlannerContextResolver?: (input: TrustedPlannerContextResolverArgs) => Promise<PlannerContextV1> | PlannerContextV1;
  trustedPlannerContextStore?: TrustedPlannerContextStore;
  /**
   * Trusted host/factory closure for resolving opaque candidate_package_ref
   * values. Production rank_candidates must use this resolver/store.
   */
  trustedCandidatePackageResolver?: (input: TrustedCandidatePackageResolverArgs) => Promise<CandidatePackageV1> | CandidatePackageV1;
  trustedCandidatePackageStore?: TrustedCandidatePackageStore;
  /**
   * Trusted host/factory closure for resolving opaque safety_feedback_ref
   * values. Production revise_from_safety must use this resolver/store.
   */
  trustedSafetyFeedbackResolver?: (input: TrustedSafetyFeedbackResolverArgs) => Promise<SafetyFeedbackV1 | TrustedSafetyFeedbackResolution> | SafetyFeedbackV1 | TrustedSafetyFeedbackResolution;
  trustedSafetyFeedbackStore?: TrustedSafetyFeedbackStore;
  /**
   * Atomic revision artifact store. putIfAbsent must be implemented by the
   * host with source_package_id+safety_review_id idempotency.
   */
  trustedRevisionStore?: TrustedRevisionStore;
  /**
   * Trusted runtime clock. Production defaults to the host runtime clock; tests
   * inject a fixed clock so generated_at is deterministic and auditable.
   */
  trustedRuntimeClock?: () => string | Date;
  /**
   * Non-production compatibility only. When false/omitted, direct public
   * planner_context JSON is blocked even if it validates structurally.
   */
  allowDirectPlannerContextCompat?: boolean;
  /**
   * Non-production compatibility only. When false/omitted, direct public
   * CandidatePackageV1 JSON is blocked for rank_candidates.
   */
  allowDirectCandidatePackageCompat?: boolean;
  /**
   * Non-production compatibility only. When false/omitted, direct public
   * CandidatePackageV1/SafetyFeedbackV1 JSON is blocked for revise_from_safety.
   */
  allowDirectRevisionCompat?: boolean;
  expectedSafetyPolicyVersion?: string;
  revisionPolicyVersion?: string;
}

type AnyArgs = Record<string, unknown>;

const TOOL_NAMES = {
  buildContext: "pi_intervention_planner.build_context",
  matchGovernedClaims: "pi_intervention_planner.match_governed_claims",
  generateCandidates: "pi_intervention_planner.generate_candidates",
  rankCandidates: "pi_intervention_planner.rank_candidates",
  reviseFromSafety: "pi_intervention_planner.revise_from_safety",
} as const satisfies Record<string, InterventionPlannerToolName>;

// The shared canonical contract permits the required zero-actionable `decisions: []`
// form. Keep the dev/test-only direct compatibility shape aligned without changing
// the production refs-only public tool schema.
const CanonicalReviseFromSafetyCompatParams = {
  ...ReviseFromSafetyCompatParams,
  properties: {
    ...ReviseFromSafetyCompatParams.properties,
    safety_feedback: {
      ...ReviseFromSafetyCompatParams.properties.safety_feedback,
      properties: {
        ...ReviseFromSafetyCompatParams.properties.safety_feedback.properties,
        decisions: {
          ...ReviseFromSafetyCompatParams.properties.safety_feedback.properties.decisions,
          minItems: 0,
        },
      },
    },
  },
} as const;

function tool(toolName: InterventionPlannerToolName, label: string, description: string, parameters: AgentTool<any, InterventionPlannerToolDetails>["parameters"], execute: AgentTool<any, InterventionPlannerToolDetails>["execute"], executionMode: "parallel" | "sequential" = "parallel"): AgentTool<any, InterventionPlannerToolDetails> {
  return { name: toolName, label, description, parameters, executionMode, execute };
}

function validated(toolName: InterventionPlannerToolName, argsUnknown: unknown): AnyArgs {
  return assertClosedArgs(argsUnknown ?? {}, TOOL_PARAM_SCHEMAS[toolName], toolName) as AnyArgs;
}

function validationErrorText(prefix: string, errors: readonly { path: string; code: string; message: string }[]): string {
  return `${prefix}: ${errors.map((error) => `${error.path} ${error.code} ${error.message}`).join("; ")}`;
}

function requireBinding(value: unknown): PlannerRunBindingV1 {
  const validation = validatePlannerRunBindingV1(value);
  if (!validation.ok) throw new Error(validationErrorText("planner_binding_invalid", validation.errors));
  return validation.value;
}

function expectedPlannerContextIdFromDigest(digest: string): string {
  return `planner_context_v1_${digest.slice("sha256:".length, "sha256:".length + 32)}`;
}

function validatePlannerContextCanonicalIdentity(context: PlannerContextV1): string | undefined {
  const expectedDigest = computePlannerContextDigestV1(context);
  if (context.planner_context_digest !== expectedDigest) return "planner_context_digest_mismatch";
  const expectedContextId = expectedPlannerContextIdFromDigest(expectedDigest);
  if (context.planner_context_id !== expectedContextId) return "planner_context_id_mismatch";
  return undefined;
}

function bindingEquals(left: PlannerRunBindingV1, right: PlannerRunBindingV1): boolean {
  return canonicalizeJsonV1(left) === canonicalizeJsonV1(right);
}

function generatedAtFromTrustedClock(clock?: () => string | Date): string {
  const value = clock ? clock() : new Date();
  const generatedAt = value instanceof Date ? value.toISOString() : value;
  if (typeof generatedAt !== "string" || generatedAt.length === 0 || Number.isNaN(Date.parse(generatedAt))) throw new Error("trusted_runtime_clock_invalid_generated_at");
  return generatedAt;
}

const PATIENT_EVIDENCE_IDENTITY_PREFIXES = [
  "case_event/ehr_authoritative/",
  "case_event/human_reviewed/",
  "semantic_feature/semantic_safe_view/",
  "patient_report/patient_reported/",
  "patient_report/human_reviewed/",
  "human_review/human_reviewed/",
  "derived_memory/derived_memory/",
] as const;

function isAllowlistedPatientEvidenceIdentity(ref: string, context: PlannerContextV1): boolean {
  return context.patient_evidence_refs.includes(ref)
    && PATIENT_EVIDENCE_IDENTITY_PREFIXES.some((prefix) => ref.startsWith(prefix))
    && !ref.includes("cohort_memory")
    && !ref.includes("governed_knowledge_context")
    && !ref.includes("knowledge_context")
    && !ref.includes("knowledge_chunk");
}

function claimCanDriveCandidate(claim: GovernedClinicalClaimV1): boolean {
  return claim.planner_claim_role === "candidate_support"
    && claim.upstream_evidence_role === "can_drive_recommendation"
    && (claim.allowed_uses.includes("candidate_generation") || claim.allowed_uses.includes("treatment_planning") || claim.allowed_uses.includes("intervention_planning"))
    && Boolean(claim.action_payload);
}

function knowledgeSupportForClaim(claim: GovernedClinicalClaimV1, entry: GovernedClaimMatchEntryV1): KnowledgeSupportV1 | undefined {
  if (!claimCanDriveCandidate(claim)) return undefined;
  return {
    evidence_ref: entry.knowledge_evidence_refs[0] ?? claim.canonical_citation,
    source_type: claim.knowledge_source_type,
    trust_tier: "governed",
    upstream_evidence_role: claim.upstream_evidence_role,
    planner_claim_role: claim.planner_claim_role,
    region: claim.region,
    canonical_citation: claim.canonical_citation,
  };
}

type MutableReadinessBuckets = {
  [K in keyof CandidateReadinessBucketsV1]: string[];
};

function emptyBuckets(): MutableReadinessBuckets {
  return {
    ready_for_safety_review: [],
    blocked_by_missing_information: [],
    reference_only: [],
    abstain: [],
  };
}

function bucketCandidates(candidates: readonly PlannerCandidateV1[]): CandidateReadinessBucketsV1 {
  const buckets = emptyBuckets();
  for (const candidate of candidates) buckets[candidate.candidate_category].push(candidate.candidate_id);
  return buckets;
}

function candidateForMatchedClaim(input: {
  context: PlannerContextV1;
  binding: PlannerRunBindingV1;
  claim: GovernedClinicalClaimV1;
  entry: GovernedClaimMatchEntryV1;
}): PlannerCandidateV1 {
  const patientEvidenceRefs = input.entry.patient_evidence_refs.filter((ref) => isAllowlistedPatientEvidenceIdentity(ref, input.context));
  const knowledgeSupport = knowledgeSupportForClaim(input.claim, input.entry);
  if (!input.claim.action_payload || patientEvidenceRefs.length === 0 || !knowledgeSupport) {
    const missing = [
      ...(input.claim.action_payload ? [] : ["structured_action_payload"]),
      ...(patientEvidenceRefs.length > 0 ? [] : ["allowlisted_patient_evidence"]),
      ...(knowledgeSupport ? [] : ["governed_candidate_support"]),
    ];
    const candidateId = computePlannerCandidateIdV1({
      binding: input.binding,
      planner_context_id: input.context.planner_context_id,
      planner_context_digest: input.context.planner_context_digest,
      candidate_category: "blocked_by_missing_information",
      source_match_id: input.entry.match_id,
      source_claim_id: input.claim.claim_id,
      patient_evidence_refs: [],
      knowledge_supports: [],
      missing_information: missing,
    });
    return {
      candidate_id: candidateId,
      candidate_category: "blocked_by_missing_information",
      rationale: "Candidate-driving prerequisites are incomplete; no actionable candidate was fabricated.",
      planner_confidence: 0.25,
      patient_evidence_refs: [],
      knowledge_supports: [],
      missing_information: missing,
      safety_questions: [],
      requires_safety_review: false,
    };
  }
  const candidateId = computePlannerCandidateIdV1({
    binding: input.binding,
    planner_context_id: input.context.planner_context_id,
    planner_context_digest: input.context.planner_context_digest,
    candidate_category: "ready_for_safety_review",
    source_match_id: input.entry.match_id,
    source_claim_id: input.claim.claim_id,
    action: input.claim.action_payload,
    patient_evidence_refs: patientEvidenceRefs,
    knowledge_supports: [knowledgeSupport],
    missing_information: [],
  });
  return {
    candidate_id: candidateId,
    action: input.claim.action_payload,
    candidate_category: "ready_for_safety_review",
    rationale: "Canonical matcher found a candidate-driving governed claim with allowlisted patient evidence; safety review is still required.",
    planner_confidence: 0.7,
    patient_evidence_refs: patientEvidenceRefs,
    knowledge_supports: [knowledgeSupport],
    missing_information: [],
    safety_questions: ["Review contraindications, dose, interactions, eligibility, and local policy before any clinical use."],
    requires_safety_review: true,
  };
}

function nonActionableCandidate(input: {
  context: PlannerContextV1;
  binding: PlannerRunBindingV1;
  entry: GovernedClaimMatchEntryV1;
  category: Exclude<PlannerCandidateV1["candidate_category"], "ready_for_safety_review">;
  rationale: string;
  missingInformation?: readonly string[];
}): PlannerCandidateV1 {
  const missingInformation = [...(input.missingInformation ?? input.entry.missing_prerequisites)];
  const candidateId = computePlannerCandidateIdV1({
    binding: input.binding,
    planner_context_id: input.context.planner_context_id,
    planner_context_digest: input.context.planner_context_digest,
    candidate_category: input.category,
    source_match_id: input.entry.match_id,
    source_claim_id: input.entry.claim_id,
    patient_evidence_refs: [],
    knowledge_supports: [],
    missing_information: missingInformation,
  });
  return {
    candidate_id: candidateId,
    candidate_category: input.category,
    rationale: input.rationale,
    planner_confidence: input.category === "blocked_by_missing_information" ? 0.3 : 0.1,
    patient_evidence_refs: [],
    knowledge_supports: [],
    missing_information: missingInformation,
    safety_questions: [],
    requires_safety_review: false,
  };
}

function buildCandidatePackageFromContext(input: {
  context: PlannerContextV1;
  binding: PlannerRunBindingV1;
  generatedFrom: "trusted_context_resolver" | "non_production_direct_context_compat";
  generatedAt: string;
  maxCandidates?: number;
}): CandidatePackageV1 {
  const governedClaimMatch = matchGovernedClaimsCanonicalV1({
    context: input.context,
    binding: input.binding,
    generated_from: input.generatedFrom,
    additional_reason_codes: input.generatedFrom === "non_production_direct_context_compat" ? ["direct_planner_context_untrusted_compat"] : undefined,
  });
  const claimsById = new Map(input.context.governed_claims.map((claim) => [claim.claim_id, claim]));
  const readyCandidates = governedClaimMatch.matches.map((entry) => {
    const claim = claimsById.get(entry.claim_id);
    return claim
      ? candidateForMatchedClaim({ context: input.context, binding: input.binding, claim, entry })
      : nonActionableCandidate({
        context: input.context,
        binding: input.binding,
        entry,
        category: "blocked_by_missing_information",
        rationale: "Canonical match entry did not have a corresponding governed claim in the trusted context.",
        missingInformation: ["governed_claim_missing_from_context"],
      });
  });
  const missingCandidates = governedClaimMatch.missing_prerequisites.map((entry) => nonActionableCandidate({
    context: input.context,
    binding: input.binding,
    entry,
    category: "blocked_by_missing_information",
    rationale: "Required patient or structured-governance information is missing; no candidate action was generated.",
  }));
  const referenceCandidates = governedClaimMatch.reference_only.map((entry) => nonActionableCandidate({
    context: input.context,
    binding: input.binding,
    entry,
    category: "reference_only",
    rationale: "Source material is reference-only and cannot drive an actionable candidate.",
  }));
  const abstainCandidates = [...governedClaimMatch.conflicts, ...governedClaimMatch.abstain].map((entry) => nonActionableCandidate({
    context: input.context,
    binding: input.binding,
    entry,
    category: "abstain",
    rationale: "Planner abstained because the source is conflicting, excluded, unsupported, or non-governed.",
    missingInformation: [...entry.conflicts, ...entry.missing_prerequisites, ...(entry.reason_codes.length > 0 ? entry.reason_codes : ["planner_abstain"])],
  }));
  const allCandidates = [...readyCandidates, ...missingCandidates, ...referenceCandidates, ...abstainCandidates].slice(0, input.maxCandidates);
  const packageInput = {
    schema_version: PLANNER_CANDIDATE_PACKAGE_SCHEMA_VERSION_V1,
    planner_context_id: input.context.planner_context_id,
    planner_context_digest: input.context.planner_context_digest,
    binding: input.binding,
    snapshot_digest: input.binding.snapshot_digest,
    evidence_bundle_digest: input.binding.evidence_bundle_digest,
    objective_id: input.binding.objective_id,
    objective_digest: input.binding.objective_digest,
    treatment_region: input.binding.treatment_region,
    practice_region: input.binding.practice_region,
    generated_at: input.generatedAt,
    revision_number: 0,
    candidates: allCandidates,
    readiness_buckets: bucketCandidates(allCandidates),
    policy_summary: {
      ...input.context.policy_summary,
      candidate_only: true,
      candidate_generation_enabled: true,
      resolver_proven: input.generatedFrom === "trusted_context_resolver",
      generated_from: input.generatedFrom,
      safety_revision_analysis_enabled: false,
      public_match_result_authoritative: false,
    },
  };
  const candidatePackage = stampCandidatePackageIdentityV1(packageInput);
  const validation = validateCandidatePackageCanonicalIdentityV1(candidatePackage);
  if (!validation.ok) throw new Error(validationErrorText("candidate_package_invalid", validation.errors));
  return validation.value;
}

function planningOutcomeFor(pkg: CandidatePackageV1): "actionable_candidates" | "missing_information" | "reference_only" | "abstain" {
  if (pkg.readiness_buckets.ready_for_safety_review.length > 0) return "actionable_candidates";
  if (pkg.readiness_buckets.blocked_by_missing_information.length > 0) return "missing_information";
  if (pkg.readiness_buckets.reference_only.length > 0) return "reference_only";
  return "abstain";
}

function rankedCandidateIds(pkg: CandidatePackageV1): string[] {
  return [
    ...pkg.readiness_buckets.ready_for_safety_review,
    ...pkg.readiness_buckets.blocked_by_missing_information,
    ...pkg.readiness_buckets.reference_only,
    ...pkg.readiness_buckets.abstain,
  ];
}

function planningOutcomeForContext(context: PlannerContextV1): "missing_information" | "reference_only" | "abstain" | undefined {
  if (context.missing_prerequisites.length > 0) return "missing_information";
  if (context.governed_claims.length === 0 && context.source_partitions.some((partition) => partition.partition === "reference_only")) return "reference_only";
  if (context.governed_claims.length === 0) return "abstain";
  return undefined;
}

function planningOutcomeForMatch(result: { matches: readonly unknown[]; missing_prerequisites: readonly unknown[]; reference_only: readonly unknown[]; abstain: readonly unknown[] }): "missing_information" | "reference_only" | "abstain" | undefined {
  if (result.missing_prerequisites.length > 0) return "missing_information";
  if (result.matches.length === 0 && result.reference_only.length > 0) return "reference_only";
  if (result.matches.length === 0 && result.abstain.length > 0) return "abstain";
  return undefined;
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => typeof value === "string" && value.length > 0))];
}

function sortedUniqueStrings(values: readonly string[]): string[] {
  return uniqueStrings(values).sort();
}

function canonicalJsonEqual(left: unknown, right: unknown): boolean {
  return canonicalizeJsonV1(left) === canonicalizeJsonV1(right);
}

function arraysEqual(left: readonly unknown[], right: readonly unknown[]): boolean {
  return canonicalJsonEqual(left, right);
}

function retainedCandidateInvariantError(source: PlannerCandidateV1, revised: PlannerCandidateV1): string | undefined {
  if (revised.candidate_id !== source.candidate_id) return "retained_candidate_id_changed";
  if (!canonicalJsonEqual(revised.action ?? null, source.action ?? null)) return "retained_candidate_action_changed";
  if (!arraysEqual(revised.patient_evidence_refs, source.patient_evidence_refs)) return "retained_candidate_patient_evidence_changed";
  if (!arraysEqual(revised.knowledge_supports, source.knowledge_supports)) return "retained_candidate_knowledge_support_changed";
  return undefined;
}

function decisionSafetyQuestions(decision: SafetyCandidateDecisionV1): string[] {
  return uniqueStrings([
    ...(decision.added_safety_questions ?? []),
    ...(decision.requested_information ?? []).map((item) => `safety_requested_information:${item}`),
    ...decision.reason_codes.map((code) => `safety_reason:${code}`),
  ]);
}

function requireCanonicalCandidatePackage(value: unknown): CandidatePackageV1 {
  const validation = validateCandidatePackageCanonicalIdentityV1(value);
  if (!validation.ok) throw new Error(validationErrorText("candidate_package_invalid", validation.errors));
  return validation.value;
}

function normalizeSafetyFeedbackResolution(value: SafetyFeedbackV1 | TrustedSafetyFeedbackResolution): TrustedSafetyFeedbackResolution {
  if (value && typeof value === "object" && "safety_feedback" in value) return value as TrustedSafetyFeedbackResolution;
  return { safety_feedback: value as SafetyFeedbackV1 };
}

function validateSafetyFeedbackWithDigest(value: SafetyFeedbackV1 | TrustedSafetyFeedbackResolution, source: CandidatePackageV1): TrustedSafetyFeedbackResolution & { safety_feedback: SafetyFeedbackV1; safety_feedback_digest: string } {
  const normalized = normalizeSafetyFeedbackResolution(value);
  const safetyValidation = validateSafetyFeedbackV1(normalized.safety_feedback, source);
  if (!safetyValidation.ok) throw new Error(validationErrorText("safety_feedback_invalid", safetyValidation.errors));
  const computedDigest = computeSafetyFeedbackDigestV1(safetyValidation.value);
  if (normalized.safety_feedback_digest !== undefined && normalized.safety_feedback_digest !== computedDigest) throw new Error("safety_feedback_digest_mismatch");
  return { safety_feedback: safetyValidation.value, safety_feedback_digest: computedDigest };
}

function assertLineageMatches(candidatePackage: CandidatePackageV1, safetyFeedback: SafetyFeedbackV1): void {
  if (safetyFeedback.source_candidate_package_id !== candidatePackage.candidate_package_id) throw new Error("safety_feedback_source_package_mismatch");
  if (safetyFeedback.source_candidate_package_digest !== candidatePackage.package_digest) throw new Error("safety_feedback_source_digest_mismatch");
  if (safetyFeedback.snapshot_digest !== candidatePackage.snapshot_digest) throw new Error("safety_feedback_snapshot_digest_mismatch");
  if (safetyFeedback.planner_context_digest !== candidatePackage.planner_context_digest) throw new Error("safety_feedback_planner_context_digest_mismatch");
  const candidateIds = new Set(candidatePackage.candidates.map((candidate) => candidate.candidate_id));
  const decisionIds = new Set<string>();
  for (const decision of safetyFeedback.decisions) {
    if (decisionIds.has(decision.candidate_id)) throw new Error(`safety_feedback_duplicate_candidate_decision:${decision.candidate_id}`);
    decisionIds.add(decision.candidate_id);
    if (!candidateIds.has(decision.candidate_id)) throw new Error(`safety_feedback_unknown_candidate_id:${decision.candidate_id}`);
  }
}

function assertSourcePackageMatchesBinding(candidatePackage: CandidatePackageV1, binding: PlannerRunBindingV1): void {
  if (!bindingEquals(candidatePackage.binding, binding)) throw new Error("candidate_package_binding_mismatch");
  if (candidatePackage.snapshot_digest !== binding.snapshot_digest) throw new Error("candidate_package_snapshot_digest_binding_mismatch");
  if (candidatePackage.evidence_bundle_digest !== binding.evidence_bundle_digest) throw new Error("candidate_package_evidence_bundle_digest_binding_mismatch");
  if (candidatePackage.objective_id !== binding.objective_id) throw new Error("candidate_package_objective_id_binding_mismatch");
  if (candidatePackage.objective_digest !== binding.objective_digest) throw new Error("candidate_package_objective_digest_binding_mismatch");
  if (candidatePackage.treatment_region !== binding.treatment_region) throw new Error("candidate_package_treatment_region_binding_mismatch");
  if (candidatePackage.practice_region !== binding.practice_region) throw new Error("candidate_package_practice_region_binding_mismatch");
}

export interface SafetyRevisionBuildInput {
  source: CandidatePackageV1;
  safetyFeedback: SafetyFeedbackV1;
  binding: PlannerRunBindingV1;
  generatedAt: string;
  revisionPolicyVersion: string;
}

export interface SafetyRevisionBuildResult {
  revisedPackage: CandidatePackageV1;
  removedCandidateIds: string[];
  downgradedCandidateIds: string[];
  blockReasonCodes: string[];
  reasonCodes: string[];
}

export function buildRevisedCandidatePackageFromSafety(input: SafetyRevisionBuildInput): SafetyRevisionBuildResult {
  const source = requireCanonicalCandidatePackage(input.source);
  assertSourcePackageMatchesBinding(source, input.binding);
  const safetyValidation = validateSafetyFeedbackV1(input.safetyFeedback, source);
  if (!safetyValidation.ok) throw new Error(validationErrorText("safety_feedback_invalid", safetyValidation.errors));
  const safetyFeedback = safetyValidation.value;
  assertLineageMatches(source, safetyFeedback);

  const decisionsByCandidateId = new Map(safetyFeedback.decisions.map((decision) => [decision.candidate_id, decision]));
  const removedCandidateIds: string[] = [];
  const downgradedCandidateIds: string[] = [];
  const blockReasonCodes: string[] = [];
  const reasonCodes: string[] = ["safety_revision_applied_v1"];
  const revisedCandidates: PlannerCandidateV1[] = [];

  for (const candidate of source.candidates) {
    const decision = decisionsByCandidateId.get(candidate.candidate_id);
    if (!decision) {
      revisedCandidates.push({ ...candidate });
      continue;
    }
    if (decision.decision === "allow") {
      revisedCandidates.push({ ...candidate });
      reasonCodes.push("safety_decision_allow");
      continue;
    }
    if (decision.decision === "warn") {
      const revised = {
        ...candidate,
        safety_questions: uniqueStrings([...candidate.safety_questions, ...decisionSafetyQuestions(decision)]),
      };
      const invariantError = retainedCandidateInvariantError(candidate, revised);
      if (invariantError) throw new Error(invariantError);
      revisedCandidates.push(revised);
      downgradedCandidateIds.push(candidate.candidate_id);
      reasonCodes.push("safety_decision_warn");
      continue;
    }
    if (decision.decision === "require_review") {
      const missingInformation = uniqueStrings([
        ...candidate.missing_information,
        ...(decision.requested_information ?? []),
        ...decision.reason_codes.map((code) => `safety_review_required:${code}`),
      ]);
      const revised = {
        ...candidate,
        candidate_category: candidate.candidate_category === "ready_for_safety_review" ? "blocked_by_missing_information" as const : candidate.candidate_category,
        missing_information: missingInformation,
        safety_questions: uniqueStrings([...candidate.safety_questions, ...decisionSafetyQuestions(decision)]),
        requires_safety_review: false,
      };
      const invariantError = retainedCandidateInvariantError(candidate, revised);
      if (invariantError) throw new Error(invariantError);
      revisedCandidates.push(revised);
      downgradedCandidateIds.push(candidate.candidate_id);
      reasonCodes.push("safety_decision_require_review");
      continue;
    }
    if (decision.decision === "block" || decision.decision === "abstain") {
      removedCandidateIds.push(candidate.candidate_id);
      blockReasonCodes.push(...decision.reason_codes);
      reasonCodes.push(decision.decision === "block" ? "safety_decision_block" : "safety_decision_abstain");
      continue;
    }
  }

  const revisedBuckets = bucketCandidates(revisedCandidates);
  const revisedPackageInput = {
    schema_version: PLANNER_CANDIDATE_PACKAGE_SCHEMA_VERSION_V1,
    planner_context_id: source.planner_context_id,
    planner_context_digest: source.planner_context_digest,
    binding: source.binding,
    snapshot_digest: source.snapshot_digest,
    evidence_bundle_digest: source.evidence_bundle_digest,
    objective_id: source.objective_id,
    objective_digest: source.objective_digest,
    treatment_region: source.treatment_region,
    practice_region: source.practice_region,
    generated_at: input.generatedAt,
    revision_number: source.revision_number + 1,
    supersedes_package_id: source.candidate_package_id,
    candidates: revisedCandidates,
    readiness_buckets: revisedBuckets,
    policy_summary: {
      ...source.policy_summary,
      candidate_only: true,
      final_recommendation_package_allowed: false,
      safety_self_call_allowed: false,
      safety_revision_analysis_enabled: true,
      downstream_safety_review_required: revisedCandidates.some((candidate) => candidate.requires_safety_review) || downgradedCandidateIds.length > 0,
      source_candidate_package_id: source.candidate_package_id,
      source_safety_review_id: safetyFeedback.safety_review_id,
      safety_policy_version: safetyFeedback.safety_policy_version,
      revision_policy_version: input.revisionPolicyVersion,
    },
    revision_metadata: {
      source_safety_review_id: safetyFeedback.safety_review_id,
      source_candidate_package_id: source.candidate_package_id,
      source_candidate_package_digest: source.package_digest,
      removed_candidate_ids: sortedUniqueStrings(removedCandidateIds),
      block_reason_codes: sortedUniqueStrings(blockReasonCodes),
      downgraded_candidate_ids: sortedUniqueStrings(downgradedCandidateIds),
    },
  };
  const revisedPackage = stampCandidatePackageIdentityV1(revisedPackageInput);
  const validation = validateCandidatePackageCanonicalIdentityV1(revisedPackage);
  if (!validation.ok) throw new Error(validationErrorText("revised_candidate_package_invalid", validation.errors));
  return {
    revisedPackage: validation.value,
    removedCandidateIds: sortedUniqueStrings(removedCandidateIds),
    downgradedCandidateIds: sortedUniqueStrings(downgradedCandidateIds),
    blockReasonCodes: sortedUniqueStrings(blockReasonCodes),
    reasonCodes: uniqueStrings(reasonCodes),
  };
}

export function createInterventionPlannerTools(options: InterventionPlannerToolOptions = {}): AgentTool<any, InterventionPlannerToolDetails>[] {
  const buildContext = tool(TOOL_NAMES.buildContext, "Build planner context", "Resolve locked snapshot/evidence refs through a trusted host closure and build a deterministic planner context without generating candidates.", TOOL_PARAM_SCHEMAS[TOOL_NAMES.buildContext], async (_id, argsUnknown) => {
    try {
      const args = validated(TOOL_NAMES.buildContext, argsUnknown);
      const binding = requireBinding(args.binding);
      if (!options.trustedPlannerInputResolver) {
        return makeInterventionPlannerResult(TOOL_NAMES.buildContext, "unavailable", "Trusted planner input resolver is unavailable; production build_context accepts refs only and cannot trust direct JSON objects.", {
          execution_status: "unavailable",
          reason_codes: ["trusted_resolver_unavailable", "direct_json_inputs_disabled"],
          warnings: ["ResolvedPlannerInputsV1 is host/factory closure-injected only and is not a public tool parameter."],
        });
      }
      const resolved = await options.trustedPlannerInputResolver({ locked_snapshot_ref: String(args.locked_snapshot_ref), evidence_bundle_ref: String(args.evidence_bundle_ref), binding });
      const context = buildTrustedPlannerContextV1({
        locked_snapshot_ref: String(args.locked_snapshot_ref),
        evidence_bundle_ref: String(args.evidence_bundle_ref),
        binding,
        resolved,
      });
      const plannerContextRef = await options.trustedPlannerContextStore?.put?.(context);
      const reasonCodes = [
        "planner_context_built",
        "candidate_generation_not_enabled",
        ...(context.governed_claims.length === 0 ? ["no_candidate_driving_structured_governed_claims"] : []),
      ];
      return makeInterventionPlannerResult(TOOL_NAMES.buildContext, "passed", `Built planner context ${context.planner_context_id}; candidate generation remains disabled for this slice.`, {
        execution_status: "passed",
        planning_outcome: planningOutcomeForContext(context),
        context,
        planner_context_ref: plannerContextRef,
        patient_id: context.binding.patient_id,
        snapshot_id: context.binding.snapshot_id,
        warnings: [...context.warnings],
        reason_codes: reasonCodes,
      });
    } catch (error) {
      return makeInterventionPlannerResult(TOOL_NAMES.buildContext, "failed", error instanceof Error ? error.message : "build_context failed", { reason: error instanceof Error ? error.message : String(error), reason_codes: ["build_context_validation_failed"] });
    }
  }, "sequential");

  const matchGovernedClaims = tool(TOOL_NAMES.matchGovernedClaims, "Match governed claims", "Match governed structured claims through a trusted planner_context_ref; public output is explanatory and not candidate-generation authority.", TOOL_PARAM_SCHEMAS[TOOL_NAMES.matchGovernedClaims], async (_id, argsUnknown) => {
    try {
      const args = validated(TOOL_NAMES.matchGovernedClaims, argsUnknown);
      const binding = requireBinding(args.binding);
      const hasPlannerContextRef = typeof args.planner_context_ref === "string";
      const hasDirectPlannerContext = args.planner_context !== undefined;
      if (hasPlannerContextRef && hasDirectPlannerContext) {
        return makeInterventionPlannerResult(TOOL_NAMES.matchGovernedClaims, "blocked", "planner_context_ref and direct planner_context are mutually exclusive; production must not choose between competing caller/ref authorities.", {
          execution_status: "blocked",
          reason_codes: ["planner_context_ref_direct_context_mutually_exclusive", "trusted_planner_context_ref_required"],
          warnings: ["Pass exactly one context input mode. Production mode requires planner_context_ref."],
        });
      }
      if (args.planner_context !== undefined && !options.allowDirectPlannerContextCompat) {
        return makeInterventionPlannerResult(TOOL_NAMES.matchGovernedClaims, "blocked", "Direct planner_context JSON is not trusted in production/default mode; pass a resolver-proven planner_context_ref.", {
          execution_status: "blocked",
          reason_codes: ["direct_planner_context_untrusted", "caller_match_not_authoritative"],
          warnings: ["Public match_governed_claims output is explanatory only; downstream candidate generation must recompute matches internally."],
        });
      }
      let context: PlannerContextV1 | undefined;
      let generatedFrom: "trusted_context_resolver" | "non_production_direct_context_compat" = "trusted_context_resolver";
      const additionalReasonCodes: string[] = [];
      if (hasPlannerContextRef) {
        const resolver = options.trustedPlannerContextResolver ?? options.trustedPlannerContextStore?.resolve?.bind(options.trustedPlannerContextStore);
        if (!resolver) {
          return makeInterventionPlannerResult(TOOL_NAMES.matchGovernedClaims, "unavailable", "Trusted planner context resolver is unavailable; production match_governed_claims cannot trust direct JSON context.", {
            execution_status: "unavailable",
            reason_codes: ["trusted_planner_context_resolver_unavailable", "direct_planner_context_untrusted"],
            warnings: ["Configure a host/factory trustedPlannerContextResolver or trustedPlannerContextStore.resolve."],
          });
        }
        context = await resolver({ planner_context_ref: args.planner_context_ref as string, binding });
      } else if (hasDirectPlannerContext && options.allowDirectPlannerContextCompat) {
        const validation = validatePlannerContextV1(args.planner_context);
        if (!validation.ok) {
          return makeInterventionPlannerResult(TOOL_NAMES.matchGovernedClaims, "blocked", validationErrorText("planner_context_invalid", validation.errors), {
            execution_status: "blocked",
            reason_codes: ["direct_planner_context_compat_invalid", "planner_context_integrity_or_lineage_blocked", "caller_match_not_authoritative"],
            warnings: ["Direct planner_context compatibility mode is non-production and still validates schema and canonical context integrity."],
          });
        }
        context = validation.value;
        generatedFrom = "non_production_direct_context_compat";
        additionalReasonCodes.push("direct_planner_context_untrusted_compat");
      } else {
        return makeInterventionPlannerResult(TOOL_NAMES.matchGovernedClaims, "blocked", "match_governed_claims requires a resolver-proven planner_context_ref in production/default mode.", {
          execution_status: "blocked",
          reason_codes: ["trusted_planner_context_ref_required", "caller_match_not_authoritative"],
          warnings: ["Public match_governed_claims output is explanatory only; future generate_candidates must call the internal canonical matcher directly on trusted context."],
        });
      }
      const contextValidation = validatePlannerContextV1(context);
      if (!contextValidation.ok) {
        return makeInterventionPlannerResult(TOOL_NAMES.matchGovernedClaims, "blocked", validationErrorText("planner_context_invalid", contextValidation.errors), {
          execution_status: "blocked",
          reason_codes: ["planner_context_integrity_or_lineage_blocked", "caller_match_not_authoritative"],
          warnings: ["No governed-claim match result was generated from an invalid planner context."],
        });
      }
      context = contextValidation.value;
      if (!bindingEquals(context.binding, binding)) {
        return makeInterventionPlannerResult(TOOL_NAMES.matchGovernedClaims, "blocked", "Resolved planner context binding does not match the requested binding.", {
          execution_status: "blocked",
          reason_codes: ["planner_context_binding_mismatch", "planner_context_integrity_or_lineage_blocked", "caller_match_not_authoritative"],
          warnings: ["No governed-claim match result was generated from a binding-mismatched context."],
        });
      }
      const contextIdentityError = validatePlannerContextCanonicalIdentity(context);
      if (contextIdentityError) {
        return makeInterventionPlannerResult(TOOL_NAMES.matchGovernedClaims, "blocked", contextIdentityError, {
          execution_status: "blocked",
          reason_codes: [contextIdentityError, "planner_context_integrity_or_lineage_blocked", "caller_match_not_authoritative"],
          warnings: ["No governed-claim match result was generated from a planner context whose canonical digest/id did not validate."],
        });
      }
      const governedClaimMatch = matchGovernedClaimsCanonicalV1({ context, binding, generated_from: generatedFrom, additional_reason_codes: additionalReasonCodes });
      return makeInterventionPlannerResult(TOOL_NAMES.matchGovernedClaims, "passed", `Matched governed claims for planner context ${governedClaimMatch.planner_context_id}; output is public explanatory and non-authoritative.`, {
        execution_status: "passed",
        planning_outcome: planningOutcomeForMatch(governedClaimMatch),
        governed_claim_match: governedClaimMatch,
        warnings: [...governedClaimMatch.warnings],
        reason_codes: [...governedClaimMatch.reason_codes],
      });
    } catch (error) {
      return makeInterventionPlannerResult(TOOL_NAMES.matchGovernedClaims, "failed", error instanceof Error ? error.message : "match_governed_claims failed", { reason: error instanceof Error ? error.message : String(error), reason_codes: ["match_governed_claims_validation_failed"] });
    }
  });

  const generateCandidates = tool(TOOL_NAMES.generateCandidates, "Generate planner candidates", "Generate CandidatePackageV1 from resolver-proven planner context by recomputing canonical governed-claim matches internally.", TOOL_PARAM_SCHEMAS[TOOL_NAMES.generateCandidates], async (_id, argsUnknown) => {
    try {
      const args = validated(TOOL_NAMES.generateCandidates, argsUnknown);
      const binding = requireBinding(args.binding);
      const hasPlannerContextRef = typeof args.planner_context_ref === "string";
      const hasDirectPlannerContext = args.planner_context !== undefined;
      if (hasPlannerContextRef && hasDirectPlannerContext) {
        return makeInterventionPlannerResult(TOOL_NAMES.generateCandidates, "blocked", "planner_context_ref and direct planner_context are mutually exclusive; production must not choose between competing caller/ref authorities.", {
          execution_status: "blocked",
          reason_codes: ["planner_context_ref_direct_context_mutually_exclusive", "trusted_planner_context_ref_required"],
          warnings: ["Pass exactly one context input mode. Production mode requires planner_context_ref."],
        });
      }
      let context: PlannerContextV1;
      let generatedFrom: "trusted_context_resolver" | "non_production_direct_context_compat" = "trusted_context_resolver";
      if (hasPlannerContextRef) {
        const resolver = options.trustedPlannerContextResolver ?? options.trustedPlannerContextStore?.resolve?.bind(options.trustedPlannerContextStore);
        if (!resolver) {
          return makeInterventionPlannerResult(TOOL_NAMES.generateCandidates, "unavailable", "Trusted planner context resolver is unavailable; production generate_candidates cannot trust direct JSON context or public match output.", {
            execution_status: "unavailable",
            reason_codes: ["trusted_planner_context_resolver_unavailable", "direct_planner_context_untrusted", "caller_match_not_authoritative"],
            warnings: ["Configure a host/factory trustedPlannerContextResolver or trustedPlannerContextStore.resolve."],
          });
        }
        try {
          context = await resolver({ planner_context_ref: args.planner_context_ref as string, binding });
        } catch (error) {
          return makeInterventionPlannerResult(TOOL_NAMES.generateCandidates, "blocked", error instanceof Error ? error.message : "trusted planner context resolver failed closed", {
            execution_status: "blocked",
            reason_codes: ["trusted_planner_context_resolution_blocked", "planner_context_integrity_or_lineage_blocked"],
            warnings: ["No CandidatePackageV1 was generated from an unresolved or inconsistent planner_context_ref."],
          });
        }
      } else if (hasDirectPlannerContext) {
        if (!options.allowDirectPlannerContextCompat) {
          return makeInterventionPlannerResult(TOOL_NAMES.generateCandidates, "blocked", "Direct planner_context JSON is not trusted in production/default mode; pass a resolver-proven planner_context_ref.", {
            execution_status: "blocked",
            reason_codes: ["direct_planner_context_untrusted", "trusted_planner_context_ref_required", "caller_match_not_authoritative"],
            warnings: ["Public match_governed_claims output is explanatory only; generate_candidates recomputes the internal canonical matcher from trusted context."],
          });
        }
        const validation = validatePlannerContextV1(args.planner_context);
        if (!validation.ok) {
          return makeInterventionPlannerResult(TOOL_NAMES.generateCandidates, "blocked", validationErrorText("planner_context_invalid", validation.errors), {
            execution_status: "blocked",
            reason_codes: ["direct_planner_context_compat_invalid", "planner_context_integrity_or_lineage_blocked"],
            warnings: ["Direct planner_context compatibility mode is non-production and still validates schema and canonical context integrity."],
          });
        }
        context = validation.value;
        generatedFrom = "non_production_direct_context_compat";
      } else {
        return makeInterventionPlannerResult(TOOL_NAMES.generateCandidates, "blocked", "generate_candidates requires a resolver-proven planner_context_ref in production/default mode.", {
          execution_status: "blocked",
          reason_codes: ["trusted_planner_context_ref_required", "caller_match_not_authoritative"],
          warnings: ["Missing prerequisites produce missing-information/abstain outputs only when trusted context is available; no candidates are fabricated."],
        });
      }
      const contextValidation = validatePlannerContextV1(context);
      if (!contextValidation.ok) {
        return makeInterventionPlannerResult(TOOL_NAMES.generateCandidates, "blocked", validationErrorText("planner_context_invalid", contextValidation.errors), {
          execution_status: "blocked",
          reason_codes: ["planner_context_integrity_or_lineage_blocked", "candidate_package_generation_blocked"],
          warnings: ["No CandidatePackageV1 was generated from an invalid planner context."],
        });
      }
      context = contextValidation.value;
      if (!bindingEquals(context.binding, binding)) {
        return makeInterventionPlannerResult(TOOL_NAMES.generateCandidates, "blocked", "Resolved planner context binding does not match the requested binding.", {
          execution_status: "blocked",
          reason_codes: ["planner_context_binding_mismatch", "planner_context_integrity_or_lineage_blocked"],
          warnings: ["No CandidatePackageV1 was generated from a binding-mismatched context."],
        });
      }
      const contextIdentityError = validatePlannerContextCanonicalIdentity(context);
      if (contextIdentityError) {
        return makeInterventionPlannerResult(TOOL_NAMES.generateCandidates, "blocked", contextIdentityError, {
          execution_status: "blocked",
          reason_codes: [contextIdentityError, "planner_context_integrity_or_lineage_blocked", "candidate_package_generation_blocked"],
          warnings: ["No CandidatePackageV1 was generated from a planner context whose canonical digest/id did not validate."],
        });
      }
      let candidatePackage: CandidatePackageV1;
      try {
        candidatePackage = buildCandidatePackageFromContext({
          context,
          binding,
          generatedFrom,
          generatedAt: generatedAtFromTrustedClock(options.trustedRuntimeClock),
          maxCandidates: typeof args.max_candidates === "number" ? args.max_candidates : undefined,
        });
      } catch (error) {
        return makeInterventionPlannerResult(TOOL_NAMES.generateCandidates, "blocked", error instanceof Error ? error.message : "candidate package generation failed closed", {
          execution_status: "blocked",
          reason_codes: ["planner_context_integrity_or_lineage_blocked", "candidate_package_generation_blocked"],
          warnings: ["No CandidatePackageV1 was emitted because canonical validation failed closed."],
        });
      }
      const candidatePackageRef = await options.trustedCandidatePackageStore?.put?.(candidatePackage);
      if (candidatePackageRef !== undefined && options.trustedCandidatePackageStore?.resolve !== undefined) {
        const stored = await options.trustedCandidatePackageStore.resolve({ candidate_package_ref: candidatePackageRef, binding });
        if (!validateCandidatePackageCanonicalIdentityV1(stored).ok
          || canonicalizeCandidatePackageReplayV1(stored) !== canonicalizeCandidatePackageReplayV1(candidatePackage)) {
          throw new Error("candidate_package_store_readback_mismatch");
        }
        candidatePackage = stored;
      }
      const warnings = [
        ...(generatedFrom === "non_production_direct_context_compat" ? ["non_production_direct_planner_context_compat_used"] : []),
        "candidate_package_requires_downstream_safety_review_before_any_clinical_use",
      ];
      const reasonCodes = [
        "candidate_package_generated_v1",
        "canonical_matcher_recomputed_from_trusted_context",
        "public_match_result_not_used_as_authority",
        ...(generatedFrom === "trusted_context_resolver" ? ["resolver_proven_planner_context"] : ["direct_planner_context_untrusted_compat"]),
        ...(candidatePackage.readiness_buckets.ready_for_safety_review.length > 0 ? ["actionable_requires_patient_evidence_and_governed_support"] : []),
      ];
      return makeInterventionPlannerResult(TOOL_NAMES.generateCandidates, "passed", `Generated CandidatePackageV1 ${candidatePackage.candidate_package_id} with ${candidatePackage.candidates.length} readiness-bucketed candidate(s); safety_status remains outside Goal 2 generation.`, {
        execution_status: "passed",
        planning_outcome: planningOutcomeFor(candidatePackage),
        candidate_package: candidatePackage,
        candidate_package_ref: candidatePackageRef,
        patient_id: candidatePackage.binding.patient_id,
        snapshot_id: candidatePackage.binding.snapshot_id,
        warnings,
        reason_codes: reasonCodes,
      });
    } catch (error) {
      return makeInterventionPlannerResult(TOOL_NAMES.generateCandidates, "failed", error instanceof Error ? error.message : "generate_candidates failed", { reason: error instanceof Error ? error.message : String(error), reason_codes: ["generate_candidates_validation_failed"] });
    }
  });

  const rankCandidates = tool(TOOL_NAMES.rankCandidates, "Rank planner candidates", "Rank resolver-proven CandidatePackageV1 readiness buckets without making safety claims.", TOOL_PARAM_SCHEMAS[TOOL_NAMES.rankCandidates], async (_id, argsUnknown) => {
    try {
      const args = validated(TOOL_NAMES.rankCandidates, argsUnknown);
      const binding = requireBinding(args.binding);
      const hasCandidatePackageRef = typeof args.candidate_package_ref === "string";
      const hasDirectCandidatePackage = args.candidate_package !== undefined;
      if (hasCandidatePackageRef && hasDirectCandidatePackage) {
        return makeInterventionPlannerResult(TOOL_NAMES.rankCandidates, "blocked", "candidate_package_ref and direct candidate_package are mutually exclusive; production must not choose between competing caller/ref authorities.", {
          execution_status: "blocked",
          reason_codes: ["candidate_package_ref_direct_package_mutually_exclusive", "trusted_candidate_package_ref_required"],
          warnings: ["Pass exactly one package input mode. Production mode requires candidate_package_ref."],
        });
      }
      let candidatePackage: CandidatePackageV1;
      let resolverProven = true;
      if (hasCandidatePackageRef) {
        const resolver = options.trustedCandidatePackageResolver ?? options.trustedCandidatePackageStore?.resolve?.bind(options.trustedCandidatePackageStore);
        if (!resolver) {
          return makeInterventionPlannerResult(TOOL_NAMES.rankCandidates, "unavailable", "Trusted candidate package resolver is unavailable; production rank_candidates cannot trust direct CandidatePackageV1 JSON.", {
            execution_status: "unavailable",
            reason_codes: ["trusted_candidate_package_resolver_unavailable", "direct_candidate_package_untrusted"],
            warnings: ["Configure a host/factory trustedCandidatePackageResolver or trustedCandidatePackageStore.resolve."],
          });
        }
        try {
          candidatePackage = await resolver({ candidate_package_ref: args.candidate_package_ref as string, binding });
        } catch (error) {
          return makeInterventionPlannerResult(TOOL_NAMES.rankCandidates, "blocked", error instanceof Error ? error.message : "trusted candidate package resolver failed closed", {
            execution_status: "blocked",
            reason_codes: ["trusted_candidate_package_resolution_blocked", "candidate_package_integrity_or_lineage_blocked"],
            warnings: ["No rank result was generated from an unresolved or inconsistent candidate_package_ref."],
          });
        }
      } else if (hasDirectCandidatePackage) {
        if (!options.allowDirectCandidatePackageCompat) {
          return makeInterventionPlannerResult(TOOL_NAMES.rankCandidates, "blocked", "Direct candidate_package JSON is not trusted in production/default mode; pass a resolver-proven candidate_package_ref.", {
            execution_status: "blocked",
            reason_codes: ["direct_candidate_package_untrusted", "trusted_candidate_package_ref_required"],
            warnings: ["Direct CandidatePackageV1 JSON is explicit dev/test compatibility only and is not resolver-proven."],
          });
        }
        candidatePackage = args.candidate_package as CandidatePackageV1;
        resolverProven = false;
      } else {
        return makeInterventionPlannerResult(TOOL_NAMES.rankCandidates, "blocked", "rank_candidates requires a resolver-proven candidate_package_ref in production/default mode.", {
          execution_status: "blocked",
          reason_codes: ["trusted_candidate_package_ref_required"],
          warnings: ["Direct CandidatePackageV1 JSON is disabled unless allowDirectCandidatePackageCompat is explicitly enabled."],
        });
      }
      const packageValidation = validateCandidatePackageCanonicalIdentityV1(candidatePackage);
      if (!packageValidation.ok) {
        const reason = validationErrorText("candidate_package_invalid", packageValidation.errors);
        return makeInterventionPlannerResult(TOOL_NAMES.rankCandidates, "blocked", reason, {
          execution_status: "blocked",
          reason,
          reason_codes: ["candidate_package_integrity_or_lineage_blocked"],
          warnings: ["Candidate package id, digest, binding, and readiness bucket invariants must validate before ranking."],
        });
      }
      candidatePackage = packageValidation.value;
      if (!bindingEquals(candidatePackage.binding, binding)) {
        const reason = "Candidate package binding does not match requested binding.";
        return makeInterventionPlannerResult(TOOL_NAMES.rankCandidates, "blocked", reason, {
          execution_status: "blocked",
          reason,
          reason_codes: ["candidate_package_binding_mismatch", "candidate_package_integrity_or_lineage_blocked"],
          warnings: ["No rank result was generated from a binding-mismatched package."],
        });
      }
      const rankResult: RankCandidatesResultV1 = {
        schema_version: RANK_CANDIDATES_RESULT_SCHEMA_VERSION_V1,
        binding: candidatePackage.binding,
        source_candidate_package_id: candidatePackage.candidate_package_id,
        source_candidate_package_digest: candidatePackage.package_digest,
        safety_status: "unreviewed",
        readiness_buckets: candidatePackage.readiness_buckets,
        ranked_candidate_ids: rankedCandidateIds(candidatePackage),
        reason_codes: [
          "ranked_by_readiness_bucket",
          "safety_status_unreviewed",
          ...(resolverProven ? ["resolver_proven_candidate_package"] : ["direct_candidate_package_untrusted_compat"]),
        ],
      };
      const validation = validateRankCandidatesResultV1(rankResult);
      if (!validation.ok) throw new Error(validationErrorText("rank_result_invalid", validation.errors));
      return makeInterventionPlannerResult(TOOL_NAMES.rankCandidates, "passed", `Ranked ${rankResult.ranked_candidate_ids.length} candidate id(s) by readiness bucket; safety_status remains unreviewed.`, {
        execution_status: "passed",
        planning_outcome: planningOutcomeFor(candidatePackage),
        rank_result: rankResult,
        warnings: resolverProven ? [] : ["non_production_direct_candidate_package_compat_used"],
        reason_codes: [...rankResult.reason_codes],
      });
    } catch (error) {
      return makeInterventionPlannerResult(TOOL_NAMES.rankCandidates, "failed", error instanceof Error ? error.message : "rank_candidates failed", { reason: error instanceof Error ? error.message : String(error), reason_codes: ["rank_candidates_validation_failed"] });
    }
  });

  const reviseFromSafety = tool(TOOL_NAMES.reviseFromSafety, "Revise from safety", "Create an immutable CandidatePackageV1 revision from resolver-proven safety feedback.", TOOL_PARAM_SCHEMAS[TOOL_NAMES.reviseFromSafety], async (_id, argsUnknown) => {
    try {
      const rawArgs = (argsUnknown && typeof argsUnknown === "object" && !Array.isArray(argsUnknown)) ? argsUnknown as AnyArgs : {};
      const rawHasDirectCandidatePackage = rawArgs.candidate_package !== undefined;
      const rawHasDirectSafetyFeedback = rawArgs.safety_feedback !== undefined;
      if ((rawHasDirectCandidatePackage || rawHasDirectSafetyFeedback) && !options.allowDirectRevisionCompat) {
        return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "blocked", "Direct candidate_package/safety_feedback JSON is not trusted in production/default mode; pass resolver-proven refs.", {
          execution_status: "blocked",
          reason_codes: ["direct_revision_json_untrusted", "trusted_revision_refs_required"],
          warnings: ["Direct JSON cannot authenticate package or safety feedback digests and is available only with allowDirectRevisionCompat in dev/test."],
        });
      }
      let args: AnyArgs;
      let binding: PlannerRunBindingV1;
      try {
        args = options.allowDirectRevisionCompat
          ? assertClosedArgs(argsUnknown ?? {}, CanonicalReviseFromSafetyCompatParams, TOOL_NAMES.reviseFromSafety) as AnyArgs
          : validated(TOOL_NAMES.reviseFromSafety, argsUnknown);
        binding = requireBinding(args.binding);
      } catch {
        return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "failed", "Revision arguments contain an unknown top-level key or invalid value.", {
          reason: "revision arguments contain unknown top-level key or invalid value",
          reason_codes: ["revise_from_safety_argument_validation_failed"],
        });
      }
      const hasCandidatePackageRef = typeof args.candidate_package_ref === "string";
      const hasSafetyFeedbackRef = typeof args.safety_feedback_ref === "string";
      const hasDirectCandidatePackage = args.candidate_package !== undefined || rawHasDirectCandidatePackage;
      const hasDirectSafetyFeedback = args.safety_feedback !== undefined || rawHasDirectSafetyFeedback;

      if ((hasCandidatePackageRef && hasDirectCandidatePackage) || (hasSafetyFeedbackRef && hasDirectSafetyFeedback)) {
        return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "blocked", "candidate_package_ref/safety_feedback_ref and direct JSON inputs are mutually exclusive; production must not choose between competing authorities.", {
          execution_status: "blocked",
          reason_codes: ["revision_ref_direct_json_mutually_exclusive", "trusted_revision_refs_required"],
          warnings: ["Pass candidate_package_ref and safety_feedback_ref for production revision, or direct JSON only in explicit non-production compatibility mode."],
        });
      }
      const usingDirectCompat = hasDirectCandidatePackage || hasDirectSafetyFeedback;
      if (usingDirectCompat && !(hasDirectCandidatePackage && hasDirectSafetyFeedback)) {
        return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "blocked", "Direct revision compatibility requires both candidate_package and safety_feedback JSON.", {
          execution_status: "blocked",
          reason_codes: ["direct_revision_json_incomplete", "trusted_revision_refs_required"],
          warnings: ["Production mode requires candidate_package_ref and safety_feedback_ref instead."],
        });
      }

      let candidatePackage: CandidatePackageV1;
      let safetyFeedback: SafetyFeedbackV1;
      let safetyFeedbackDigest: string;
      let resolverProven = true;

      if (usingDirectCompat) {
        try {
          candidatePackage = requireCanonicalCandidatePackage(args.candidate_package);
          const resolvedSafety = validateSafetyFeedbackWithDigest(args.safety_feedback as SafetyFeedbackV1, candidatePackage);
          safetyFeedback = resolvedSafety.safety_feedback;
          safetyFeedbackDigest = resolvedSafety.safety_feedback_digest;
          resolverProven = false;
        } catch {
          return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "blocked", "Direct revision inputs failed canonical validation.", {
            execution_status: "blocked",
            reason: "revision_direct_input_validation_failed",
            reason_codes: ["direct_revision_input_validation_blocked", "safety_feedback_integrity_or_lineage_blocked"],
            warnings: ["No revision was generated or persisted from invalid direct compatibility inputs."],
          });
        }
      } else {
        if (!hasCandidatePackageRef || !hasSafetyFeedbackRef) {
          return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "blocked", "revise_from_safety requires binding, candidate_package_ref, and safety_feedback_ref in production/default mode.", {
            execution_status: "blocked",
            reason_codes: ["trusted_revision_refs_required"],
            warnings: ["Direct candidate_package/safety_feedback JSON is explicit dev/test compatibility only."],
          });
        }
        const candidateResolver = options.trustedCandidatePackageResolver ?? options.trustedCandidatePackageStore?.resolve?.bind(options.trustedCandidatePackageStore);
        if (!candidateResolver) {
          return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "unavailable", "Trusted candidate package resolver is unavailable; production revise_from_safety cannot trust direct CandidatePackageV1 JSON.", {
            execution_status: "unavailable",
            reason_codes: ["trusted_candidate_package_resolver_unavailable", "direct_candidate_package_untrusted", "trusted_revision_refs_required"],
            warnings: ["Configure trustedCandidatePackageResolver or trustedCandidatePackageStore.resolve for production revision."],
          });
        }
        try {
          candidatePackage = await candidateResolver({ candidate_package_ref: args.candidate_package_ref as string, binding });
        } catch {
          return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "blocked", "Trusted candidate package resolution failed closed.", {
            execution_status: "blocked",
            reason: "revision_candidate_resolution_failed",
            reason_codes: ["trusted_candidate_package_resolution_blocked", "candidate_package_integrity_or_lineage_blocked"],
            warnings: ["No revision was generated from an unresolved or inconsistent candidate_package_ref."],
          });
        }
        const feedbackResolver = options.trustedSafetyFeedbackResolver ?? options.trustedSafetyFeedbackStore?.resolve?.bind(options.trustedSafetyFeedbackStore);
        if (!feedbackResolver) {
          return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "unavailable", "Trusted safety feedback resolver is unavailable; production revise_from_safety cannot trust direct SafetyFeedbackV1 JSON.", {
            execution_status: "unavailable",
            reason_codes: ["trusted_safety_feedback_resolver_unavailable", "direct_safety_feedback_untrusted", "trusted_revision_refs_required"],
            warnings: ["Configure trustedSafetyFeedbackResolver or trustedSafetyFeedbackStore.resolve for production revision."],
          });
        }
        try {
          const resolvedSafety = validateSafetyFeedbackWithDigest(await feedbackResolver({
            safety_feedback_ref: args.safety_feedback_ref as string,
            binding,
            source_candidate_package_id: candidatePackage.candidate_package_id,
          }), candidatePackage);
          safetyFeedback = resolvedSafety.safety_feedback;
          safetyFeedbackDigest = resolvedSafety.safety_feedback_digest;
        } catch {
          return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "blocked", "Trusted safety feedback resolution or canonical validation failed closed.", {
            execution_status: "blocked",
            reason: "revision_safety_feedback_resolution_failed",
            reason_codes: ["trusted_safety_feedback_resolution_blocked", "safety_feedback_integrity_or_lineage_blocked"],
            warnings: ["No revision was generated from an unresolved or invalid safety_feedback_ref."],
          });
        }
      }

      const expectedSafetyPolicyVersion = options.expectedSafetyPolicyVersion ?? "safety_policy.v1";
      const revisionPolicyVersion = options.revisionPolicyVersion ?? "planner_safety_revision_policy.v1";
      if (safetyFeedback.safety_policy_version !== expectedSafetyPolicyVersion) {
        return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "blocked", "Safety feedback policy version does not match the configured revision policy.", {
          execution_status: "blocked",
          reason: "revision_safety_policy_version_mismatch",
          reason_codes: ["safety_policy_version_mismatch", "safety_feedback_integrity_or_lineage_blocked"],
          warnings: ["No revision was generated from a policy-version-mismatched safety feedback artifact."],
        });
      }

      try {
        candidatePackage = requireCanonicalCandidatePackage(candidatePackage);
        assertSourcePackageMatchesBinding(candidatePackage, binding);
        assertLineageMatches(candidatePackage, safetyFeedback);
      } catch {
        return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "blocked", "Revision lineage validation failed closed.", {
          execution_status: "blocked",
          reason: "revision_lineage_validation_failed",
          reason_codes: ["candidate_package_or_safety_feedback_lineage_blocked"],
          warnings: ["No revision was generated because source package, binding, and safety feedback lineage must match exactly."],
        });
      }

      if (!options.trustedRevisionStore?.putIfAbsent) {
        return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "unavailable", "Trusted atomic revision store is unavailable; production revise_from_safety cannot guarantee idempotency.", {
          execution_status: "unavailable",
          reason_codes: ["trusted_revision_store_unavailable", "revision_idempotency_required"],
          warnings: ["Configure trustedRevisionStore.putIfAbsent with atomic source_package+safety_review idempotency."],
        });
      }

      let buildResult: SafetyRevisionBuildResult;
      try {
        buildResult = buildRevisedCandidatePackageFromSafety({
          source: candidatePackage,
          safetyFeedback,
          binding,
          generatedAt: generatedAtFromTrustedClock(options.trustedRuntimeClock),
          revisionPolicyVersion,
        });
      } catch {
        return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "blocked", "Revision package construction failed closed.", {
          execution_status: "blocked",
          reason: "revision_construction_failed",
          reason_codes: ["revision_construction_blocked"],
          warnings: ["No revision artifact was persisted because canonical construction did not complete."],
        });
      }
      const idempotencyKey = `${candidatePackage.candidate_package_id}\u001f${safetyFeedback.safety_review_id}`;
      const fingerprint = computeSafetyRevisionFingerprintV1({
        source_candidate_package_id: candidatePackage.candidate_package_id,
        source_candidate_package_digest: candidatePackage.package_digest,
        safety_review_id: safetyFeedback.safety_review_id,
        safety_feedback_digest: safetyFeedbackDigest,
        safety_policy_version: safetyFeedback.safety_policy_version,
        revision_policy_version: revisionPolicyVersion,
      });
      const storeResult = await options.trustedRevisionStore.putIfAbsent({
        idempotency_key: idempotencyKey,
        fingerprint,
        candidate_package: buildResult.revisedPackage,
        binding,
        source_candidate_package_id: candidatePackage.candidate_package_id,
        safety_review_id: safetyFeedback.safety_review_id,
      }) ?? { status: "created" as const };

      if (storeResult.status === "conflict") {
        return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "blocked", "Revision idempotency conflict: existing artifact fingerprint differs for the same source package and safety review.", {
          execution_status: "blocked",
          reason_codes: ["revision_idempotency_conflict"],
          warnings: ["No second differing revision package was emitted for the same idempotency key."],
        });
      }
      const revisedPackage = requireCanonicalCandidatePackage(storeResult.candidate_package ?? buildResult.revisedPackage);
      if (storeResult.fingerprint !== undefined && storeResult.fingerprint !== fingerprint) {
        return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "blocked", "Revision store replayed an artifact with a mismatched fingerprint.", {
          execution_status: "blocked",
          reason_codes: ["revision_idempotency_conflict"],
          warnings: ["No second differing revision package was emitted for the same idempotency key."],
        });
      }
      if (revisedPackage.supersedes_package_id !== candidatePackage.candidate_package_id) throw new Error("revision_supersedes_package_id_mismatch");
      return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "passed", `Revised CandidatePackageV1 ${candidatePackage.candidate_package_id} using safety review ${safetyFeedback.safety_review_id}; idempotency status ${storeResult.status}.`, {
        execution_status: "passed",
        planning_outcome: planningOutcomeFor(revisedPackage),
        candidate_package: revisedPackage,
        candidate_package_ref: storeResult.candidate_package_ref,
        safety_feedback: resolverProven ? undefined : safetyFeedback,
        reason_codes: [
          ...buildResult.reasonCodes,
          ...(resolverProven ? ["resolver_proven_candidate_package", "resolver_proven_safety_feedback"] : ["direct_revision_json_untrusted_compat"]),
          storeResult.status === "replayed" ? "revision_idempotency_replayed" : "revision_idempotency_created",
        ],
        warnings: [
          ...(resolverProven ? [] : ["non_production_direct_revision_compat_used"]),
          "Safety feedback revised candidates without introducing clinical actions; retained candidate action/evidence/support were preserved.",
        ],
      });
    } catch {
      return makeInterventionPlannerResult(TOOL_NAMES.reviseFromSafety, "failed", "Revision processing failed closed.", {
        reason: "revision_processing_failed",
        reason_codes: ["revise_from_safety_failed"],
      });
    }
  }, "sequential");

  return [buildContext, matchGovernedClaims, generateCandidates, rankCandidates, reviseFromSafety];
}

export function isInterventionPlannerToolName(name: string): name is InterventionPlannerToolName {
  return (PUBLIC_INTERVENTION_PLANNER_TOOL_NAMES as readonly string[]).includes(name);
}
