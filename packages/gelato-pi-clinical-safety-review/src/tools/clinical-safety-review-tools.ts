import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES,
  SOURCE_SAFETY_REVIEW_ATTESTATION_SCHEMA_VERSION_V1,
  assertSourceSafetyReviewAttestationV1,
  canonicalizeJsonV1,
  computeSourceSafetyAttestationDigestV1,
  sha256DigestCanonicalJsonV1,
  type CandidatePackageV1,
  type PlannerRunBindingV1,
  type SafetyCandidateDecisionV1,
  type SafetyFeedbackV1,
  type SourceSafetyReviewAttestationV1,
  type TrustedSafetyContextResolverV1,
  type TrustedSafetyFeedbackStore,
} from "@gelato/schemas";
import { makeClinicalSafetyReviewResult } from "../result.ts";
import { isClinicalSafetyReviewToolName, type ClinicalSafetyReviewToolDetails, type ClinicalSafetyReviewToolName } from "../types.ts";
import { assertClosedArgs } from "../policy/validators.ts";
import {
  assertResolvedCandidatePackage,
  assertResolvedEvidenceBundle,
  assertResolvedSnapshot,
  type ResolvedSafetyReviewInputsV1,
  type SafetySnapshotViewV1,
} from "../context/safety-review-input.ts";
import { evaluateCandidates, type CandidateEvaluationV1 } from "../checks/aggregate.ts";
import { evaluateRegionalGuidelineFeasibilityV1 } from "../checks/regional-guideline-feasibility.ts";
import { aggregateReviewDecision, type ReviewAggregateV1 } from "../policy/decision-lattice.ts";
import { deriveStableSafetyReviewId } from "../feedback/safety-review-id.ts";
import {
  ABSENT_CONTEXT_DIGEST,
  ABSENT_REGIONAL_POLICY_VERSION,
  EMPTY_ASSESSMENTS_DIGEST,
  deriveAppliedFeedbackDecisionsDigestV1,
  deriveClinicalDecisionProjectionDigestV1,
} from "../feedback/regional-feasibility-digests.ts";
import { applyRegionalFeasibilityDecisioningV1 } from "../policy/apply-regional-feasibility-decisioning.ts";
import type { VerifiedRegionalFeasibilityAuditResultsV1 } from "../policy/regional-feasibility-policy.ts";
import { buildSafetyFeedback } from "../feedback/build-safety-feedback.ts";
import { createFixtureSafetyRuleProvider } from "../rules/fixture-safety-rules.ts";
import { normalizeSafetyRuleSet } from "../rules/normalize-rule-set.ts";
import type { SafetyRuleProviderV1, SafetyRuleSetV1 } from "../rules/rule-provider.ts";
import {
  canonicalizeSafetyReviewReplayV1,
  CLINICAL_SAFETY_REVIEW_PACKAGE_SCHEMA_VERSION_V1,
  buildFinalVerifierSafetyHandoffV1,
  deriveCanonicalSafetyReviewRefV1,
  deriveRegionalFeasibilitySummaryV1,
  type ClinicalDecisionProjectionV1,
  type RegionalFeasibilityAuditV1,
  type SafetyReviewPackageV1,
} from "../contracts/safety-review-package.ts";
import type { TrustedSafetyReviewStore } from "../stores/in-memory-safety-review-store.ts";
import {
  REGIONAL_FEASIBILITY_CONTEXT_REJECTED,
  REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE,
  consumeTrustedSafetyContextV1,
  type VerifiedCanonicalSafetyContextV1,
} from "../context/safety-context-consumer.ts";
import type { RegionalFeasibilityModeV1 } from "../regional-feasibility-contract.ts";

export { isClinicalSafetyReviewToolName };
export type { TrustedSafetyReviewStore };

export const DEFAULT_SAFETY_POLICY_VERSION = "safety_policy.v1";

const Closed = { additionalProperties: false } as const;
const Identifier = { type: "string", minLength: 1, maxLength: 240, pattern: "^[A-Za-z0-9_.:/-]+$" } as const;
const OpaqueRef = { type: "string", minLength: 1, maxLength: 240, pattern: "^(?!.*\\.\\.)[A-Za-z0-9_.:/-]+$" } as const;
const Digest = { type: "string", minLength: 71, maxLength: 71, pattern: "^sha256:[0-9a-f]{64}$" } as const;

const PlannerRunBindingObject = {
  type: "object",
  properties: {
    run_id: Identifier,
    case_id: Identifier,
    patient_id: Identifier,
    snapshot_id: Identifier,
    snapshot_digest: Digest,
    evidence_bundle_id: Identifier,
    evidence_bundle_digest: Digest,
    objective_id: Identifier,
    objective_type: Identifier,
    objective_digest: Digest,
    treatment_region: Identifier,
    practice_region: Identifier,
    patient_state_schema_version: Identifier,
    evidence_policy_version: Identifier,
  },
  required: [
    "run_id",
    "case_id",
    "patient_id",
    "snapshot_id",
    "snapshot_digest",
    "evidence_bundle_id",
    "evidence_bundle_digest",
    "objective_id",
    "objective_type",
    "objective_digest",
    "treatment_region",
    "practice_region",
    "patient_state_schema_version",
    "evidence_policy_version",
  ],
  ...Closed,
} as const;

export const SiteCheckParams = {
  type: "object",
  properties: {
    binding: PlannerRunBindingObject,
    candidate_package_ref: OpaqueRef,
    locked_snapshot_ref: OpaqueRef,
    evidence_bundle_ref: OpaqueRef,
    safety_context_ref: OpaqueRef,
    request_strict_safety_context: { type: "boolean" },
  },
  required: ["binding", "candidate_package_ref", "locked_snapshot_ref", "evidence_bundle_ref"],
  ...Closed,
} as const;

export interface CanonicalClinicalSafetyReviewSiteCheckArgsV1 {
  readonly binding: PlannerRunBindingV1;
  readonly candidate_package_ref: string;
  readonly locked_snapshot_ref: string;
  readonly evidence_bundle_ref: string;
  readonly safety_context_ref?: string;
  readonly request_strict_safety_context?: boolean;
}

/** Host audit prerequisite: validate the exact public site_check schema and
 * return a fresh canonical projection containing no unknown caller fields. */
export function assertCanonicalClinicalSafetyReviewSiteCheckArgsV1(value: unknown): CanonicalClinicalSafetyReviewSiteCheckArgsV1 {
  const args = assertClosedArgs(value ?? {}, SiteCheckParams, CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES[0]);
  const binding = args.binding as PlannerRunBindingV1;
  return Object.freeze({
    binding: Object.freeze({
      run_id: binding.run_id,
      case_id: binding.case_id,
      patient_id: binding.patient_id,
      snapshot_id: binding.snapshot_id,
      snapshot_digest: binding.snapshot_digest,
      evidence_bundle_id: binding.evidence_bundle_id,
      evidence_bundle_digest: binding.evidence_bundle_digest,
      objective_id: binding.objective_id,
      objective_type: binding.objective_type,
      objective_digest: binding.objective_digest,
      treatment_region: binding.treatment_region,
      practice_region: binding.practice_region,
      patient_state_schema_version: binding.patient_state_schema_version,
      evidence_policy_version: binding.evidence_policy_version,
    }),
    candidate_package_ref: args.candidate_package_ref as string,
    locked_snapshot_ref: args.locked_snapshot_ref as string,
    evidence_bundle_ref: args.evidence_bundle_ref as string,
    ...(args.safety_context_ref === undefined ? {} : { safety_context_ref: args.safety_context_ref as string }),
    ...(args.request_strict_safety_context === undefined ? {} : { request_strict_safety_context: args.request_strict_safety_context as boolean }),
  });
}

export interface TrustedSafetyReviewInputResolverArgs {
  candidate_package_ref: string;
  locked_snapshot_ref: string;
  evidence_bundle_ref: string;
  safety_context_ref?: string;
  binding: PlannerRunBindingV1;
}

export interface TrustedCandidatePackageResolverArgs {
  candidate_package_ref: string;
  binding: PlannerRunBindingV1;
}

export interface ClinicalSafetyReviewToolOptions {
  /** Merged resolver: returns the resolver-proven locked snapshot (+ optional evidence bundle). */
  trustedSafetyReviewInputResolver?: (input: TrustedSafetyReviewInputResolverArgs) => Promise<ResolvedSafetyReviewInputsV1 | unknown> | ResolvedSafetyReviewInputsV1 | unknown;
  /** Reuses the planner candidate-package resolver shape for binding/digest-checked candidate package resolution. */
  trustedCandidatePackageResolver?: (input: TrustedCandidatePackageResolverArgs) => Promise<CandidatePackageV1 | unknown> | CandidatePackageV1 | unknown;
  /** Same-source store as the planner's revise_from_safety; site_check calls put() to obtain safety_feedback_ref. */
  trustedSafetyFeedbackStore?: TrustedSafetyFeedbackStore;
  /** Self-test / contract-test resolver handle for the shared safety-feedback store. */
  trustedSafetyFeedbackResolver?: TrustedSafetyFeedbackStore["resolve"];
  /** Mandatory trusted store for canonical package + source-attestation persistence and read-back. */
  trustedSafetyReviewStore?: TrustedSafetyReviewStore;
  /** Structured safety rule provider; defaults to the deterministic P0 fixture rule set. */
  ruleProvider?: SafetyRuleProviderV1;
  /** Trusted runtime clock (R5: () => string | Date, aligned with the planner signature). */
  trustedRuntimeClock?: () => string | Date;
  /** Closed regional feasibility profile. G004 permits only disabled and audit-only. */
  regionalFeasibilityMode?: RegionalFeasibilityModeV1;
  /** Sole authority for safety context; merged input resolver properties are ignored. */
  trustedSafetyContextResolver?: TrustedSafetyContextResolverV1;
  /** Defaults to "safety_policy.v1" to match the planner expectedSafetyPolicyVersion. */
  safetyPolicyVersion?: string;
}

function tool(toolName: ClinicalSafetyReviewToolName, label: string, description: string, parameters: AgentTool<any, ClinicalSafetyReviewToolDetails>["parameters"], execute: AgentTool<any, ClinicalSafetyReviewToolDetails>["execute"]): AgentTool<any, ClinicalSafetyReviewToolDetails> {
  return { name: toolName, label, description, parameters, executionMode: "sequential", execute };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function generatedAtFromTrustedClock(clock?: () => string | Date): string {
  const value = clock ? clock() : new Date();
  const generatedAt = value instanceof Date ? value.toISOString() : value;
  if (typeof generatedAt !== "string" || generatedAt.length === 0 || Number.isNaN(Date.parse(generatedAt))) throw new Error("trusted_runtime_clock_invalid_generated_at");
  return generatedAt;
}

function buildSourceSafetyReviewAttestation(input: {
  readonly safetyReviewRef: string;
  readonly safetyReviewId: string;
  readonly safetyFeedbackRef: string;
  readonly binding: PlannerRunBindingV1;
  readonly candidatePackage: CandidatePackageV1;
  readonly safetyPolicyVersion: string;
  readonly review: ReviewAggregateV1;
  readonly reviewCompletedAt: string;
}): SourceSafetyReviewAttestationV1 {
  const bindingDigest = sha256DigestCanonicalJsonV1(input.binding);
  return assertSourceSafetyReviewAttestationV1({
    attestation: {
      schema_version: SOURCE_SAFETY_REVIEW_ATTESTATION_SCHEMA_VERSION_V1,
      safety_review_ref: input.safetyReviewRef,
      safety_review_id: input.safetyReviewId,
      safety_feedback_ref: input.safetyFeedbackRef,
      binding_digest: bindingDigest,
      source_candidate_package_id: input.candidatePackage.candidate_package_id,
      source_candidate_package_digest: input.candidatePackage.package_digest,
      snapshot_digest: input.candidatePackage.snapshot_digest,
      evidence_bundle_digest: input.candidatePackage.evidence_bundle_digest,
      safety_policy_version: input.safetyPolicyVersion,
      aggregate_decision: input.review.decision,
      aggregate_severity: input.review.severity,
      review_completed_at: input.reviewCompletedAt,
      producer_attestation: {
        produced_by: "pi_clinical_safety_review.site_check",
        package_name: "@gelato/pi-clinical-safety-review",
        policy_id: "oncoloop-pi-clinical-safety-review-v1",
      },
    },
    binding_digest: bindingDigest,
    safety_review_ref: input.safetyReviewRef,
    safety_review_id: input.safetyReviewId,
    safety_feedback_ref: input.safetyFeedbackRef,
    source_candidate_package_id: input.candidatePackage.candidate_package_id,
    source_candidate_package_digest: input.candidatePackage.package_digest,
    snapshot_digest: input.candidatePackage.snapshot_digest,
    evidence_bundle_digest: input.candidatePackage.evidence_bundle_digest,
    safety_policy_version: input.safetyPolicyVersion,
    aggregate_decision: input.review.decision,
    aggregate_severity: input.review.severity,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function snapshotSourceFrom(resolved: unknown): unknown {
  if (isRecord(resolved) && "locked_snapshot" in resolved) return resolved.locked_snapshot;
  return resolved;
}

function actionableCandidateActions(candidatePackage: CandidatePackageV1): Array<{ candidate_id: string; action: unknown }> {
  return candidatePackage.candidates
    .filter((candidate) => candidate.candidate_category === "ready_for_safety_review" && candidate.action !== undefined)
    .map((candidate) => ({ candidate_id: candidate.candidate_id, action: candidate.action }))
    .sort((left, right) => {
      if (left.candidate_id < right.candidate_id) return -1;
      if (left.candidate_id > right.candidate_id) return 1;
      return 0;
    });
}

function supportedRegionalMode(value: unknown, safetyPolicyVersion: unknown): RegionalFeasibilityModeV1 {
  if (value === undefined || value === "disabled") return "disabled";
  if (value === "audit_only_v1") return value;
  if (value === "decisioning_v1") {
    if (safetyPolicyVersion !== "safety_policy.v2") {
      throw new Error("regional_feasibility_decisioning_policy_invalid");
    }
    return value;
  }
  throw new Error("regional_feasibility_mode_invalid");
}

function buildClinicalDecisionProjection(evaluation: CandidateEvaluationV1): ClinicalDecisionProjectionV1 {
  const projection: Omit<ClinicalDecisionProjectionV1, "projection_digest"> = {
    schema_version: "clinical_decision_projection.v1" as const,
    candidate_ids: evaluation.aggregates.map((aggregate) => aggregate.candidate_id),
    findings: evaluation.aggregates.flatMap((aggregate) => aggregate.findings.map((finding) => {
      if (finding.check_type === "regional_guideline_feasibility") throw new Error("regional_feasibility_clinical_projection_invalid");
      return {
        check_id: finding.check_id,
        check_type: finding.check_type,
        candidate_id: finding.candidate_id,
        decision: finding.decision,
        severity: finding.severity,
        reason_codes: finding.reason_codes,
        ...(finding.added_safety_questions !== undefined && finding.added_safety_questions.length > 0
          ? { added_safety_questions: [...finding.added_safety_questions] }
          : {}),
        ...(finding.requested_information !== undefined && finding.requested_information.length > 0
          ? { requested_information: [...finding.requested_information] }
          : {}),
      };
    })),
    decisions: evaluation.aggregates.map((aggregate) => aggregate.dto),
  };
  return Object.freeze({ ...projection, projection_digest: deriveClinicalDecisionProjectionDigestV1(projection) });
}

function buildRegionalAudit(input: {
  readonly context_ref?: string;
  readonly verified_context?: VerifiedCanonicalSafetyContextV1;
  readonly candidate_package: CandidatePackageV1;
  readonly evaluation: CandidateEvaluationV1;
  readonly mode: Exclude<RegionalFeasibilityModeV1, "disabled">;
}): { readonly audit: RegionalFeasibilityAuditV1; readonly verified_results?: VerifiedRegionalFeasibilityAuditResultsV1 } {
  const projection = buildClinicalDecisionProjection(input.evaluation);
  if (input.verified_context === undefined) {
    const results: RegionalFeasibilityAuditV1["results"] = [];
    const assessments: RegionalFeasibilityAuditV1["normalized_assessments"] = [];
    if (input.mode === "decisioning_v1") throw new Error("regional_feasibility_context_required");
    return { audit: Object.freeze({
      schema_version: "regional_feasibility_audit.v1",
      mode: input.mode,
      context_status: "absent",
      context_digest: ABSENT_CONTEXT_DIGEST,
      regional_policy_version: ABSENT_REGIONAL_POLICY_VERSION,
      access_scope: "regional_guideline_proxy",
      site_verification_status: "not_performed",
      normalized_assessments: assessments,
      assessment_digest: EMPTY_ASSESSMENTS_DIGEST,
      clinical_decision_projection: projection,
      results,
      summary: deriveRegionalFeasibilitySummaryV1({ mode: input.mode, assessments, results }),
    }) };
  }
  const verifiedRegional = input.verified_context.regional_feasibility;
  if (verifiedRegional === undefined || input.context_ref === undefined) {
    throw new Error("regional_feasibility_context_rejected");
  }
  const assessments = verifiedRegional.assessments.map((entry) => entry.assessment);
  const results = evaluateRegionalGuidelineFeasibilityV1({
    candidate_package: input.candidate_package,
    context: verifiedRegional,
    mode: input.mode,
  });
  return { audit: Object.freeze({
    schema_version: "regional_feasibility_audit.v1",
    mode: input.mode,
    context_status: "resolved",
    context_ref: input.context_ref,
    context_id: input.verified_context.artifact.context_id,
    context_digest: input.verified_context.context_digest,
    regional_policy_version: verifiedRegional.context.policy_version,
    access_scope: "regional_guideline_proxy",
    site_verification_status: "not_performed",
    normalized_context: input.verified_context.artifact,
    normalized_assessments: assessments,
    assessment_digest: verifiedRegional.assessment_digest,
    clinical_decision_projection: projection,
    results,
    summary: deriveRegionalFeasibilitySummaryV1({ mode: input.mode, assessments, results }),
  }), verified_results: results };
}

export function createClinicalSafetyReviewTools(options: ClinicalSafetyReviewToolOptions = {}): AgentTool<any, ClinicalSafetyReviewToolDetails>[] {
  const regionalMode = supportedRegionalMode(options.regionalFeasibilityMode, options.safetyPolicyVersion);
  const siteCheckName = CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES[0];

  const siteCheck = tool(
    siteCheckName,
    "Clinical safety review and regional guideline feasibility proxy",
    "Review candidate clinical safety and optional governed regional guideline-based feasibility. This stage does not verify hospital inventory, formulary, equipment/capacity, scheduling, payer approval, or other site-level operational availability.",
    SiteCheckParams,
    async (_id, argsUnknown) => {
    let args: Record<string, unknown>;
    try {
      args = assertClosedArgs(argsUnknown ?? {}, SiteCheckParams, siteCheckName);
    } catch (error) {
      return makeClinicalSafetyReviewResult(siteCheckName, "failed", "site_check arguments invalid", {
        code: "CLINICAL_SAFETY_REVIEW_ARGS_INVALID",
        reason: errorText(error),
      });
    }

    const binding = args.binding as PlannerRunBindingV1;
    const candidateResolver = options.trustedCandidatePackageResolver;
    const inputResolver = options.trustedSafetyReviewInputResolver;
    const feedbackStore = options.trustedSafetyFeedbackStore;
    const reviewStore = options.trustedSafetyReviewStore;

    if (!candidateResolver || !inputResolver || !feedbackStore?.put || !reviewStore?.put || !reviewStore.resolve || !reviewStore.resolveSourceSafetyReviewAttestationV1) {
      return makeClinicalSafetyReviewResult(siteCheckName, "unavailable", "Clinical safety review inputs are unavailable.", {
        code: "CLINICAL_SAFETY_REVIEW_INPUT_UNAVAILABLE",
        reason: "Resolver-proven safety review inputs are not configured; production site_check accepts refs only and cannot trust direct JSON objects.",
      });
    }

    const strictSafetyContext = args.request_strict_safety_context === true;
    const safetyContextRef = args.safety_context_ref as string | undefined;

    let candidatePackage: CandidatePackageV1;
    try {
      const resolved = await candidateResolver({ candidate_package_ref: args.candidate_package_ref as string, binding });
      candidatePackage = assertResolvedCandidatePackage(resolved, binding);
    } catch (error) {
      return makeClinicalSafetyReviewResult(siteCheckName, "blocked", "Candidate package could not be trusted.", {
        code: "CLINICAL_SAFETY_REVIEW_CANDIDATE_PACKAGE_BLOCKED",
        reason: errorText(error),
      });
    }

    if (strictSafetyContext && !safetyContextRef) {
      return makeClinicalSafetyReviewResult(siteCheckName, "unavailable", "Strict safety context is required but unavailable.", {
        code: "CLINICAL_SAFETY_REVIEW_STRICT_SAFETY_CONTEXT_REQUIRED",
        reason: "request_strict_safety_context=true requires a safety_context_ref; refusing to proceed without strict safety context.",
      });
    }
    if (regionalMode === "decisioning_v1" && !safetyContextRef) {
      return makeClinicalSafetyReviewResult(siteCheckName, "blocked", "Regional feasibility context is required.", {
        code: "REGIONAL_FEASIBILITY_CONTEXT_REQUIRED",
        reason: "Explicit decisioning requires a resolver-proven safety_context_ref.",
      });
    }

    let verifiedSafetyContext: VerifiedCanonicalSafetyContextV1 | undefined;
    let contextValidatedAt: string | undefined;
    if (safetyContextRef !== undefined && (regionalMode !== "disabled" || strictSafetyContext)) {
      const contextResolution = await consumeTrustedSafetyContextV1({
        safety_context_ref: safetyContextRef,
        candidate_package: candidatePackage,
        resolver: options.trustedSafetyContextResolver,
        trusted_runtime_clock: options.trustedRuntimeClock ?? (() => { throw new Error("trusted_runtime_clock_unavailable"); }),
        require_regional_feasibility: regionalMode !== "disabled",
      });
      if (contextResolution.status === "unavailable") {
        if (regionalMode === "disabled") {
          return makeClinicalSafetyReviewResult(siteCheckName, "unavailable", "Strict safety context is required but unavailable.", {
            code: "CLINICAL_SAFETY_REVIEW_STRICT_SAFETY_CONTEXT_UNRESOLVED",
            reason: "The dedicated strict safety context could not be resolved.",
          });
        }
        return makeClinicalSafetyReviewResult(siteCheckName, "unavailable", "Regional feasibility context is unavailable.", {
          code: REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE,
          reason: "Trusted regional feasibility context is unavailable.",
        });
      }
      if (contextResolution.status === "rejected") {
        return makeClinicalSafetyReviewResult(siteCheckName, "blocked", "Regional feasibility context was rejected.", {
          code: REGIONAL_FEASIBILITY_CONTEXT_REJECTED,
          reason: "Trusted regional feasibility context failed integrity validation.",
        });
      }
      verifiedSafetyContext = contextResolution.value;
      contextValidatedAt = contextResolution.value.trusted_now;
    }

    let snapshotView: SafetySnapshotViewV1;
    try {
      const resolvedInputs = await inputResolver({
        candidate_package_ref: args.candidate_package_ref as string,
        locked_snapshot_ref: args.locked_snapshot_ref as string,
        evidence_bundle_ref: args.evidence_bundle_ref as string,
        safety_context_ref: safetyContextRef,
        binding,
      });
      snapshotView = assertResolvedSnapshot(snapshotSourceFrom(resolvedInputs), binding);
      // When the resolver returns the merged {locked_snapshot, evidence_bundle}
      // shape, a present bundle's identity must match the binding (fail closed).
      if (isRecord(resolvedInputs) && "locked_snapshot" in resolvedInputs) {
        assertResolvedEvidenceBundle(resolvedInputs.evidence_bundle, binding);
      }
    } catch (error) {
      return makeClinicalSafetyReviewResult(siteCheckName, "blocked", "Safety review inputs could not be trusted.", {
        code: "CLINICAL_SAFETY_REVIEW_INPUT_BLOCKED",
        reason: errorText(error),
      });
    }

    // Rule loading/evaluation stay on the same structured fail-closed result path
    // as the resolver and store failures: a rejecting production ruleProvider or a
    // malformed rule set must never escape execute() as a raw rejection.
    let ruleSet: SafetyRuleSetV1;
    try {
      // Rule-side codes are normalized at ingestion so injected providers match
      // the normalized snapshot view; the fixture set is already normalized.
      ruleSet = normalizeSafetyRuleSet(await (options.ruleProvider ?? createFixtureSafetyRuleProvider()).getRuleSet());
    } catch (error) {
      return makeClinicalSafetyReviewResult(siteCheckName, "unavailable", "Clinical safety rules are unavailable.", {
        code: "CLINICAL_SAFETY_REVIEW_RULES_UNAVAILABLE",
        reason: errorText(error),
      });
    }

    let evaluation: CandidateEvaluationV1;
    let review: ReviewAggregateV1;
    let regionalAudit: RegionalFeasibilityAuditV1 | undefined;
    let verifiedRegionalResults: VerifiedRegionalFeasibilityAuditResultsV1 | undefined;
    try {
      evaluation = evaluateCandidates(candidatePackage, snapshotView, ruleSet);
      review = aggregateReviewDecision(evaluation.aggregates);
    } catch (error) {
      return makeClinicalSafetyReviewResult(siteCheckName, "failed", "Clinical safety evaluation could not complete.", {
        code: "CLINICAL_SAFETY_REVIEW_EVALUATION_FAILED",
        reason: errorText(error),
      });
    }

    if (regionalMode !== "disabled") {
      try {
        const built = buildRegionalAudit({
          ...(safetyContextRef === undefined ? {} : { context_ref: safetyContextRef }),
          ...(verifiedSafetyContext === undefined ? {} : { verified_context: verifiedSafetyContext }),
          candidate_package: candidatePackage,
          evaluation,
          mode: regionalMode,
        });
        regionalAudit = built.audit;
        verifiedRegionalResults = built.verified_results;
        if (regionalMode === "decisioning_v1") {
          if (verifiedRegionalResults === undefined) throw new Error();
          const adaptedAggregates = applyRegionalFeasibilityDecisioningV1(evaluation.aggregates, verifiedRegionalResults);
          evaluation = { ...evaluation, aggregates: adaptedAggregates };
          review = aggregateReviewDecision(adaptedAggregates);
          regionalAudit = Object.freeze({
            ...regionalAudit,
            applied_feedback_decisions_digest: deriveAppliedFeedbackDecisionsDigestV1(adaptedAggregates.map((aggregate) => aggregate.dto)),
          });
        }
      } catch {
        return makeClinicalSafetyReviewResult(siteCheckName, "blocked", "Regional feasibility context was rejected.", {
          code: REGIONAL_FEASIBILITY_CONTEXT_REJECTED,
          reason: "Trusted regional feasibility context failed integrity validation.",
        });
      }
    }

    const safetyPolicyVersion = options.safetyPolicyVersion ?? DEFAULT_SAFETY_POLICY_VERSION;
    const decisions: SafetyCandidateDecisionV1[] = evaluation.aggregates.map((aggregate) => aggregate.dto);
    let safetyReviewId: string;
    try {
      safetyReviewId = deriveStableSafetyReviewId({
        source_candidate_package_id: candidatePackage.candidate_package_id,
        source_candidate_package_digest: candidatePackage.package_digest,
        snapshot_digest: candidatePackage.snapshot_digest,
        planner_context_digest: candidatePackage.planner_context_digest,
        safety_policy_version: safetyPolicyVersion,
        normalized_rule_set_digest: sha256DigestCanonicalJsonV1(ruleSet),
        normalized_check_inputs_digest: sha256DigestCanonicalJsonV1({ snapshot_view: snapshotView, candidate_actions: actionableCandidateActions(candidatePackage) }),
        ...(regionalAudit === undefined ? {} : {
          regional_feasibility: {
            mode: regionalAudit.mode,
            context_digest: regionalAudit.context_digest,
            regional_policy_version: regionalAudit.regional_policy_version,
            assessment_digest: regionalAudit.assessment_digest,
          },
        }),
      });
    } catch (error) {
      return makeClinicalSafetyReviewResult(siteCheckName, "failed", "Clinical safety evaluation could not complete.", {
        code: "CLINICAL_SAFETY_REVIEW_EVALUATION_FAILED",
        reason: errorText(error),
      });
    }

    let feedback: SafetyFeedbackV1;
    let safetyFeedbackRef: string;
    try {
      feedback = buildSafetyFeedback({ candidatePackage, safetyReviewId, safetyPolicyVersion, decisions });
      safetyFeedbackRef = await feedbackStore.put(feedback);
    } catch (error) {
      return makeClinicalSafetyReviewResult(siteCheckName, "failed", "Clinical safety feedback could not be produced.", {
        code: "CLINICAL_SAFETY_REVIEW_FEEDBACK_BUILD_FAILED",
        safety_review_id: safetyReviewId,
        reason: errorText(error),
      });
    }

    let reviewCompletedAt: string;
    let safetyReviewRef: string;
    let sourceSafetyAttestation: SourceSafetyReviewAttestationV1;
    let reviewPackage: SafetyReviewPackageV1;
    try {
      reviewCompletedAt = contextValidatedAt ?? generatedAtFromTrustedClock(options.trustedRuntimeClock);
      safetyReviewRef = deriveCanonicalSafetyReviewRefV1({
        safety_review_id: safetyReviewId,
        source_candidate_package_digest: candidatePackage.package_digest,
      });
      sourceSafetyAttestation = buildSourceSafetyReviewAttestation({
        safetyReviewRef,
        safetyReviewId,
        safetyFeedbackRef,
        binding,
        candidatePackage,
        safetyPolicyVersion,
        review,
        reviewCompletedAt,
      });
      reviewPackage = {
        schema_version: CLINICAL_SAFETY_REVIEW_PACKAGE_SCHEMA_VERSION_V1,
        safety_review_id: safetyReviewId,
        binding,
        source_candidate_package_id: candidatePackage.candidate_package_id,
        source_candidate_package_digest: candidatePackage.package_digest,
        ...(regionalAudit === undefined ? {} : { source_candidate_package_ref: args.candidate_package_ref as string }),
        planner_context_id: candidatePackage.planner_context_id,
        planner_context_digest: candidatePackage.planner_context_digest,
        snapshot_digest: candidatePackage.snapshot_digest,
        evidence_bundle_digest: candidatePackage.evidence_bundle_digest,
        safety_policy_version: safetyPolicyVersion,
        generated_at: reviewCompletedAt,
        aggregate_decision: review.decision,
        aggregate_severity: review.severity,
        check_results: evaluation.checkResults,
        ...(regionalAudit === undefined ? {} : { regional_feasibility_audit: regionalAudit }),
        planner_feedback: feedback,
        source_safety_attestation: sourceSafetyAttestation,
        policy_summary: {
          clinical_safety_review_only: true,
          no_order_entry: true,
          no_final_recommendation: true,
          downstream_final_verifier_required: true,
          critical_block_terminates: review.terminate,
          ...(regionalAudit === undefined ? {} : {
            regional_feasibility_proxy: {
              mode: regionalAudit.mode,
              decisioning_applied: regionalAudit.mode === "decisioning_v1",
              site_operational_verification_performed: false,
            },
          }),
        },
      };
    } catch {
      return makeClinicalSafetyReviewResult(siteCheckName, "failed", "Clinical safety review persistence package could not be constructed.", {
        code: "CLINICAL_SAFETY_REVIEW_PERSISTENCE_PACKAGE_FAILED",
        safety_review_id: safetyReviewId,
      });
    }

    let storedRef: string;
    let storedPackage: SafetyReviewPackageV1 | undefined;
    let storedAttestation: SourceSafetyReviewAttestationV1;
    try {
      storedRef = await reviewStore.put(reviewPackage, {
        candidate_package_ref: args.candidate_package_ref as string,
        candidate_package: candidatePackage,
      });
      storedPackage = await reviewStore.resolve({ safety_review_ref: safetyReviewRef, binding });
      storedAttestation = await reviewStore.resolveSourceSafetyReviewAttestationV1({ safety_review_ref: safetyReviewRef, safety_feedback_ref: safetyFeedbackRef, binding });
    } catch {
      return makeClinicalSafetyReviewResult(siteCheckName, "unavailable", "Clinical safety review persistence is unavailable.", {
        code: "CLINICAL_SAFETY_REVIEW_PERSISTENCE_UNAVAILABLE",
        safety_review_id: safetyReviewId,
      });
    }

    try {
      if (storedRef !== safetyReviewRef) throw new Error("safety_review_store_ref_mismatch");
      if (!storedPackage || canonicalizeSafetyReviewReplayV1(storedPackage) !== canonicalizeSafetyReviewReplayV1(reviewPackage)) throw new Error("safety_review_store_package_readback_mismatch");
      const validatedAttestation = assertSourceSafetyReviewAttestationV1({
        attestation: storedAttestation,
        binding_digest: sha256DigestCanonicalJsonV1(binding),
        safety_review_ref: safetyReviewRef,
        safety_review_id: safetyReviewId,
        safety_feedback_ref: safetyFeedbackRef,
        source_candidate_package_id: candidatePackage.candidate_package_id,
        source_candidate_package_digest: candidatePackage.package_digest,
        snapshot_digest: candidatePackage.snapshot_digest,
        evidence_bundle_digest: candidatePackage.evidence_bundle_digest,
        safety_policy_version: safetyPolicyVersion,
        aggregate_decision: review.decision,
        aggregate_severity: review.severity,
      });
      if (storedPackage.generated_at !== validatedAttestation.review_completed_at) throw new Error("safety_review_completion_time_mismatch");
      if (canonicalizeJsonV1(validatedAttestation) !== canonicalizeJsonV1(storedPackage.source_safety_attestation)) throw new Error("safety_review_store_attestation_readback_mismatch");
      if (computeSourceSafetyAttestationDigestV1(validatedAttestation) !== computeSourceSafetyAttestationDigestV1(storedPackage.source_safety_attestation)) throw new Error("safety_review_store_attestation_digest_mismatch");
    } catch {
      return makeClinicalSafetyReviewResult(siteCheckName, "blocked", "Clinical safety review persistence failed integrity validation.", {
        code: "CLINICAL_SAFETY_REVIEW_PERSISTENCE_INTEGRITY_BLOCKED",
        safety_review_id: safetyReviewId,
      });
    }

    const finalVerifierHandoff = buildFinalVerifierSafetyHandoffV1({
      candidate_package_ref: args.candidate_package_ref as string,
      candidate_package_digest: candidatePackage.package_digest,
      safety_review_ref: safetyReviewRef,
      safety_feedback_ref: safetyFeedbackRef,
      aggregate_decision: review.decision,
      aggregate_severity: review.severity,
    });

    const status = review.decision === "block" ? "blocked" : "passed";
    return makeClinicalSafetyReviewResult(
      siteCheckName,
      status,
      `Clinical safety review ${safetyReviewId} completed with aggregate decision ${review.decision}.`,
      {
        code: status === "blocked" ? "CLINICAL_SAFETY_REVIEW_BLOCKED" : "CLINICAL_SAFETY_REVIEW_PASSED",
        safety_review_id: safetyReviewId,
        safety_feedback_ref: safetyFeedbackRef,
        aggregate_decision: review.decision,
        aggregate_severity: review.severity,
        safety_review_audit_ref: safetyReviewRef,
        safety_review_ref: safetyReviewRef,
        source_safety_attestation_schema_version: SOURCE_SAFETY_REVIEW_ATTESTATION_SCHEMA_VERSION_V1,
        final_verifier_handoff: finalVerifierHandoff,
        ...(regionalAudit === undefined ? {} : { regional_feasibility_summary: regionalAudit.summary }),
      },
      undefined,
      false,
    );
    },
  );

  return [siteCheck];
}
