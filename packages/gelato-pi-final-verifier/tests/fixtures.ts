import { expect } from "vitest";
import {
  FINAL_VERIFICATION_CONTRACT_SCHEMA_VERSION_V1,
  FINAL_VERIFIER_LINEAGE_ATTESTATION_SCHEMA_VERSION_V1,
  SOURCE_SAFETY_REVIEW_ATTESTATION_SCHEMA_VERSION_V1,
  computeKnowledgeContextItemDigestV1,
  computeCaseEventCanonicalIdV1,
  computeCaseEventEvidenceItemDigestV1,
  canonicalKnowledgeEvidenceIdV2,
  computeSourceSafetyAttestationDigestV1,
  createEvidenceBundleArtifactV1,
  sha256DigestCanonicalJsonV1,
  stampCandidatePackageIdentityV1,
  type CandidatePackageV1,
  type CanonicalCaseEventEvidenceV1,
  type EvidenceBundleContainerV2,
  type EvidenceBundleArtifactV1,
  type FinalVerifierLineageResolutionV1,
  type FinalVerifierVerifyContractV1,
  type GovernedClinicalClaimV1,
  type PlannerRunBindingV1,
  type SafetyFeedbackV1,
  type SourceSafetyReviewAttestationV1,
  type StrictEvidenceBundleInputV1,
} from "@gelato/schemas";
import {
  buildFinalVerificationArtifact,
  createInMemoryFinalVerificationStore,
  deriveResolvedEvidenceBundleV1,
  type FinalVerificationArtifactPutIfAbsentInputV1,
  type FinalVerificationArtifactPutIfAbsentResultV1,
  type FinalVerificationArtifactV1,
  type FinalVerificationStoreV1,
  type FinalVerifierCoreOptions,
  type ResolvedEvidenceBundleV1,
} from "../src/core.ts";
import type { CandidatePackageLineageResolverV1 } from "../src/contract-seams.ts";
import type { FinalVerifierToolResult } from "../src/types.ts";

export function digest(char: string): string {
  return `sha256:${char.repeat(64)}`;
}

export const PATIENT_EVIDENCE_REF = "case_event/clinical_event_store.v1/case:case_1/event_1";
export const KNOWLEDGE_EVIDENCE_REF = "knowledge_ref_1";
export const KNOWLEDGE_CLAIM_CITATION = "Fixture guideline knowledge_ref_1 v1";

function governedClaim(entryId: string, overrides: Partial<GovernedClinicalClaimV1> = {}): GovernedClinicalClaimV1 {
  return {
    claim_id: `claim_${entryId}`,
    knowledge_source_type: "guideline" as const,
    claim_type: "systemic_therapy_support",
    applicability_conditions: [],
    exclusion_conditions: [],
    required_predicates: [],
    region: "US",
    source_version: "v1",
    upstream_evidence_role: "can_drive_recommendation" as const,
    planner_claim_role: "candidate_support" as const,
    allowed_uses: ["candidate_generation", "recommendation_support"],
    canonical_citation: entryId === KNOWLEDGE_EVIDENCE_REF ? KNOWLEDGE_CLAIM_CITATION : `Fixture guideline ${entryId} v1`,
    ...structuredClone(overrides),
  };
}

export function strictEvidenceItem(entryId: string, sourceId: string, options: {
  readonly sourceType?: StrictEvidenceBundleInputV1["source_type"];
  readonly claim?: Partial<GovernedClinicalClaimV1>;
} = {}): StrictEvidenceBundleInputV1 {
  const body = {
    entry_id: entryId,
    source_id: sourceId,
    source_type: options.sourceType ?? "guideline",
    trust_tier: "authoritative" as const,
    freshness: { freshness_sla: "P30D", as_of: "2026-07-08T00:00:00Z", storage_mode: "stored_snapshot" as const },
    privacy_class: "public" as const,
    evidence_role: "can_drive_recommendation" as const,
    representation: "structured" as const,
    region: "US" as const,
    validity: "active" as const,
    citation: { kind: "structured_entry" as const, namespace: "guideline" as const, source_id: sourceId, entry_id: entryId, version: "v1" },
    content: JSON.stringify({ governed_clinical_claim: governedClaim(entryId, options.claim) }),
    governance: {
      blocked: false,
      visibility: "model_safe" as const,
      verification_status: "not_applicable" as const,
      retraction_status: "not_applicable" as const,
      allowed_uses: ["recommendation_support" as const],
      policy_status: "allowed" as const,
      policy_codes: ["governance_checked" as const],
    },
  };
  return { ...body, item_digest: computeKnowledgeContextItemDigestV1(body) };
}

export const BASE_EVIDENCE_ITEMS = [
  strictEvidenceItem(KNOWLEDGE_EVIDENCE_REF, "knowledge_source_1"),
] as const;

function caseEvidenceRow(overrides: Partial<CanonicalCaseEventEvidenceV1> = {}): CanonicalCaseEventEvidenceV1 {
  const identity = { case_id: "case_1", event_ref: "event_1", source_authority: "clinical_event_store.v1" };
  const body = {
    schema_version: "case_event_evidence.v1" as const,
    canonical_id: computeCaseEventCanonicalIdV1(identity),
    branch: "case_events" as const,
    disposition: "included" as const,
    legacy_index: 0,
    ...identity,
    canonical_citation: PATIENT_EVIDENCE_REF,
    policy_status: "model_facing" as const,
    allowed_uses: { schema_version: "case_event_allowed_uses.v1" as const, values: ["patient_context", "recommendation_support"] as const },
    original_event: {
      case_id: identity.case_id,
      landmark_id: "landmark_1",
      event_ref: identity.event_ref,
      event_index: 0,
      relative_time: "P0D",
      seconds_from_landmark: 0,
      source_event_table: "medication_events",
      domain: "medication",
      domain_decision: "allow_model_facing",
      model_facing_allowed: true,
      report_only: false,
      blocked_reason: null,
      unsupported_reason: null,
      payload_summary: "Model-safe medication event.",
      audit_note: null,
      model_facing_semantics: [],
    },
    ...structuredClone(overrides),
  };
  const { item_digest: _ignored, ...withoutDigest } = body as typeof body & { item_digest?: string };
  return { ...withoutDigest, item_digest: computeCaseEventEvidenceItemDigestV1(withoutDigest) } as CanonicalCaseEventEvidenceV1;
}

export function evidenceContainerV2(input: {
  knowledgeIncluded?: readonly StrictEvidenceBundleInputV1[];
  knowledgeExcluded?: readonly StrictEvidenceBundleInputV1[];
  caseIncluded?: readonly CanonicalCaseEventEvidenceV1[];
  caseExcluded?: readonly CanonicalCaseEventEvidenceV1[];
} = {}): EvidenceBundleContainerV2 {
  const knowledgeIncluded = [...(input.knowledgeIncluded ?? BASE_EVIDENCE_ITEMS)];
  const knowledgeExcluded = [...(input.knowledgeExcluded ?? [])];
  const caseIncluded = [...(input.caseIncluded ?? [caseEvidenceRow()])];
  const caseExcluded = [...(input.caseExcluded ?? [])];
  const items = [
    ...caseIncluded.map((row) => ({ source_type: "case_event", case_id: row.case_id, event_ref: row.event_ref, text: row.original_event.payload_summary, policy_status: row.policy_status, citation: `case:${row.case_id}/${row.event_ref}`, metadata: { relative_time: row.original_event.relative_time, domain: row.original_event.domain, domain_decision: row.original_event.domain_decision, model_facing_semantics: row.original_event.model_facing_semantics.map((feature) => feature.vocab_token) } })),
    ...knowledgeIncluded.map((row) => ({ source_type: "knowledge_context", text: row.content, policy_status: "model_facing", citation: `structured:${row.citation.kind === "structured_entry" ? `${row.citation.namespace}/${row.citation.source_id}/${row.citation.entry_id}` : "unsupported"}`, metadata: {} })),
  ];
  const excluded_items = [
    ...caseExcluded.map((row) => ({ source_type: "case_event", case_id: row.case_id, event_ref: row.event_ref, policy_status: row.policy_status, citation: `case:${row.case_id}/${row.event_ref}`, reason: "excluded_by_policy" })),
    ...knowledgeExcluded.map((row) => ({ source_type: "knowledge_context", policy_status: "audit_only", citation: `structured:${row.citation.kind === "structured_entry" ? `${row.citation.namespace}/${row.citation.source_id}/${row.citation.entry_id}` : "unsupported"}`, reason: "excluded_by_policy" })),
  ];
  return {
    schema_version: "evidence_bundle_container.v2",
    query: "fixture query",
    case_id: "case_1",
    items,
    excluded_items,
    warnings: [],
    policy_summary: {},
    canonical: { knowledge: { included: knowledgeIncluded, excluded: knowledgeExcluded }, case_events: { included: caseIncluded, excluded: caseExcluded } },
    projection: [
      ...caseIncluded.map((row, index) => ({ disposition: "included" as const, index, branch: "case_events" as const, canonical_id: row.canonical_id })),
      ...knowledgeIncluded.map((row, offset) => ({ disposition: "included" as const, index: caseIncluded.length + offset, branch: "knowledge" as const, canonical_id: canonicalKnowledgeEvidenceIdV2(row) })),
      ...caseExcluded.map((row, index) => ({ disposition: "excluded" as const, index, branch: "case_events" as const, canonical_id: row.canonical_id })),
      ...knowledgeExcluded.map((row, offset) => ({ disposition: "excluded" as const, index: caseExcluded.length + offset, branch: "knowledge" as const, canonical_id: canonicalKnowledgeEvidenceIdV2(row) })),
    ],
  };
}

export function evidenceArtifactV2(container: EvidenceBundleContainerV2): EvidenceBundleArtifactV1<EvidenceBundleContainerV2> {
  return createEvidenceBundleArtifactV1(container as EvidenceBundleContainerV2 & Record<string, unknown>);
}

export const evidenceArtifact = evidenceArtifactV2(evidenceContainerV2());

export const binding: PlannerRunBindingV1 = {
  run_id: "run_1",
  case_id: "case_1",
  patient_id: "patient_1",
  snapshot_id: "snapshot_1",
  snapshot_digest: digest("a"),
  evidence_bundle_id: evidenceArtifact.evidence_bundle_id,
  evidence_bundle_digest: evidenceArtifact.evidence_bundle_digest,
  objective_id: "objective_1",
  objective_type: "systemic_therapy",
  objective_digest: digest("c"),
  treatment_region: "US",
  practice_region: "US",
  patient_state_schema_version: "patient_state.v1",
  evidence_policy_version: "evidence_policy.v1",
};

function stampPackage(input: Omit<CandidatePackageV1, "candidate_package_id" | "package_digest">): CandidatePackageV1 {
  return stampCandidatePackageIdentityV1(input);
}

const BASE_PACKAGE_INPUT: Omit<CandidatePackageV1, "candidate_package_id" | "package_digest"> = {
  schema_version: "planner_candidate_package.v1",
  planner_context_id: "planner_context_1",
  planner_context_digest: digest("e"),
  binding,
  snapshot_digest: binding.snapshot_digest,
  evidence_bundle_digest: binding.evidence_bundle_digest,
  objective_id: binding.objective_id,
  objective_digest: binding.objective_digest,
  treatment_region: binding.treatment_region,
  practice_region: binding.practice_region,
  generated_at: "2026-07-08T00:00:00.000Z",
  revision_number: 0,
  candidates: [{
    candidate_id: "candidate_1",
    action: {
      kind: "medication",
      medication_code: "rxnorm:fixture",
      medication_name: "Fixture therapy",
      indication: { display: "EGFR-positive NSCLC", source_evidence_refs: [PATIENT_EVIDENCE_REF] },
    },
    candidate_category: "ready_for_safety_review",
    rationale: "not authoritative for final verifier",
    planner_confidence: 0.9,
    patient_evidence_refs: [PATIENT_EVIDENCE_REF],
    knowledge_supports: [{ evidence_ref: KNOWLEDGE_EVIDENCE_REF, source_type: "guideline", trust_tier: "tier_1", upstream_evidence_role: "can_drive_recommendation", planner_claim_role: "candidate_support", region: "US", canonical_citation: KNOWLEDGE_CLAIM_CITATION }],
    missing_information: [],
    safety_questions: [],
    requires_safety_review: true,
  }],
  readiness_buckets: { ready_for_safety_review: ["candidate_1"], blocked_by_missing_information: [], reference_only: [], abstain: [] },
  policy_summary: {},
};

const BASE_CANDIDATE_PACKAGE = stampPackage(BASE_PACKAGE_INPUT);
export const candidateDigest = String(BASE_CANDIDATE_PACKAGE.package_digest);

export const verifyArgs = {
  binding,
  candidate_package_ref: `candidate_package/${BASE_CANDIDATE_PACKAGE.candidate_package_id}`,
  candidate_package_digest: candidateDigest,
  locked_snapshot_ref: "locked_snapshot_ref_1",
  evidence_bundle_ref: evidenceArtifact.evidence_bundle_ref,
  safety_review_ref: "safety_review_ref_1",
  safety_feedback_ref: "safety_feedback_ref_1",
};

export const verifyCoreArgs: FinalVerifierVerifyContractV1 = { schema_version: FINAL_VERIFICATION_CONTRACT_SCHEMA_VERSION_V1, ...verifyArgs };

export function lockedSnapshotResolutionFixture(
  requestedBinding: PlannerRunBindingV1 = binding,
  snapshotOverrides: Readonly<Record<string, unknown>> = {},
  wrapperOverrides: Readonly<Record<string, unknown>> = {},
): Awaited<ReturnType<FinalVerifierCoreOptions["lockedSnapshotResolver"]["resolveLockedSnapshotV1"]>> {
  const snapshot = {
    locked: true,
    patient_id: requestedBinding.patient_id,
    snapshot_id: requestedBinding.snapshot_id,
    snapshot_digest: requestedBinding.snapshot_digest,
    state_version: "state_version_1",
    validation_id: "validation_1",
    ...structuredClone(snapshotOverrides),
  };
  return {
    snapshot,
    snapshot_id: requestedBinding.snapshot_id,
    snapshot_digest: String(requestedBinding.snapshot_digest),
    ...structuredClone(wrapperOverrides),
  };
}

function cloneCandidatePackage(overrides: Partial<CandidatePackageV1> = {}): CandidatePackageV1 {
  return { ...structuredClone(BASE_CANDIDATE_PACKAGE), ...structuredClone(overrides) };
}

export function restampCandidatePackage(value: CandidatePackageV1): CandidatePackageV1 {
  const { candidate_package_id: _id, package_digest: _digest, ...input } = structuredClone(value);
  return stampPackage(input);
}

export function candidatePackageFixture(overrides: Partial<CandidatePackageV1> = {}): CandidatePackageV1 {
  if (Object.keys(overrides).length > 0) return restampCandidatePackage(cloneCandidatePackage(overrides));
  return structuredClone(BASE_CANDIDATE_PACKAGE);
}

export function sourceCandidatePackageFixture(overrides: Partial<CandidatePackageV1> = {}): CandidatePackageV1 {
  return candidatePackageFixture({ revision_number: 0, supersedes_package_id: undefined, revision_metadata: undefined, ...overrides });
}

interface RevisedPackageFixtureInput {
  readonly sourcePackage?: CandidatePackageV1;
  readonly revisionNumber?: number;
  readonly safetyReviewId?: string;
  readonly removedCandidateIds?: readonly string[];
  readonly downgradedCandidateIds?: readonly string[];
  readonly overrides?: Partial<CandidatePackageV1>;
}

export function revisedPackageFixture(input: RevisedPackageFixtureInput = {}): CandidatePackageV1 {
  const sourcePackage = input.sourcePackage ?? sourceCandidatePackageFixture();
  const draft = {
    ...structuredClone(sourcePackage),
    revision_number: input.revisionNumber ?? sourcePackage.revision_number + 1,
    supersedes_package_id: sourcePackage.candidate_package_id,
    revision_metadata: {
      source_safety_review_id: input.safetyReviewId ?? "safety_review_v1_fixture",
      source_candidate_package_id: sourcePackage.candidate_package_id,
      source_candidate_package_digest: sourcePackage.package_digest,
      removed_candidate_ids: [...(input.removedCandidateIds ?? [])],
      block_reason_codes: [],
      downgraded_candidate_ids: [...(input.downgradedCandidateIds ?? [])],
    },
    ...structuredClone(input.overrides ?? {}),
  };
  return restampCandidatePackage(draft);
}

export function safetyFeedbackFixture(overrides: Partial<SafetyFeedbackV1> = {}): SafetyFeedbackV1 {
  const source = sourceCandidatePackageFixture();
  return {
    schema_version: "safety_feedback.v1",
    safety_review_id: "safety_review_v1_fixture",
    source_candidate_package_id: source.candidate_package_id,
    source_candidate_package_digest: source.package_digest,
    snapshot_digest: source.snapshot_digest,
    planner_context_digest: source.planner_context_digest,
    safety_policy_version: "safety_policy.v1",
    decisions: [{ candidate_id: "candidate_1", decision: "allow", severity: "low", reason_codes: ["fixture_allow"] }],
    ...structuredClone(overrides),
  };
}

interface FinalVerifierCallCounters {
  finalVerifierLineageResolver: number;
  lockedSnapshotResolver: number;
  evidenceBundleResolver: number;
  safetyFeedbackResolver: number;
  finalVerificationStorePut: number;
}

export function createFinalVerifierCallCounters(): FinalVerifierCallCounters {
  return { finalVerifierLineageResolver: 0, lockedSnapshotResolver: 0, evidenceBundleResolver: 0, safetyFeedbackResolver: 0, finalVerificationStorePut: 0 };
}

export function expectVerifyBlockedButPersisted(result: FinalVerifierToolResult): void {
  expect(result.details.status).toBe("blocked");
  expect(result.details.display_allowed).toBe(false);
  expect(result.details.final_verification_ref).toMatch(/^finalverification_v1_[0-9a-f]{32}$/);
  expect(result.details.final_verification_digest).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(result.content).toEqual([{ type: "text", text: "[FINAL VERIFICATION] display_allowed=false" }]);
}

export function expectNoClinicalLeak(value: unknown): void {
  expect(JSON.stringify(value)).not.toMatch(/Fixture therapy|patient_ref_1|knowledge_ref_1|recommendation_items|check_results|safety_feedback|raw ehr|\bmrn\b/i);
}

export function expectDefined<T>(value: T | null | undefined, label = "value"): T {
  expect(value, `${label} should be defined`).toBeDefined();
  if (value === undefined || value === null) throw new Error(`${label}_missing`);
  return value;
}

export function expectString(value: unknown, label = "value"): string {
  expect(typeof value, `${label} should be a string`).toBe("string");
  if (typeof value !== "string") throw new Error(`${label}_not_string`);
  return value;
}

function sourceAttestationFixture(sourcePackage: CandidatePackageV1, feedback: SafetyFeedbackV1, overrides: Partial<SourceSafetyReviewAttestationV1> = {}): SourceSafetyReviewAttestationV1 {
  return {
    schema_version: SOURCE_SAFETY_REVIEW_ATTESTATION_SCHEMA_VERSION_V1,
    safety_review_ref: verifyArgs.safety_review_ref,
    safety_review_id: feedback.safety_review_id,
    safety_feedback_ref: verifyArgs.safety_feedback_ref,
    binding_digest: sha256DigestCanonicalJsonV1(sourcePackage.binding),
    source_candidate_package_id: sourcePackage.candidate_package_id,
    source_candidate_package_digest: sourcePackage.package_digest,
    snapshot_digest: sourcePackage.snapshot_digest,
    evidence_bundle_digest: sourcePackage.evidence_bundle_digest,
    safety_policy_version: feedback.safety_policy_version,
    aggregate_decision: "allow",
    aggregate_severity: "low",
    review_completed_at: "2026-07-08T00:00:00.000Z",
    producer_attestation: { produced_by: "pi_clinical_safety_review.site_check", package_name: "@gelato/pi-clinical-safety-review", policy_id: "oncoloop-pi-clinical-safety-review-v1" },
    ...structuredClone(overrides),
  };
}

function feedbackFixtureForSourcePackage(requestedFeedback: SafetyFeedbackV1 | undefined, sourcePackage: CandidatePackageV1): SafetyFeedbackV1 {
  if (requestedFeedback?.source_candidate_package_id === "candidate_package_v1_fixture") {
    return {
      ...requestedFeedback,
      source_candidate_package_id: sourcePackage.candidate_package_id,
      source_candidate_package_digest: sourcePackage.package_digest,
    };
  }
  return requestedFeedback ?? safetyFeedbackFixture({
    source_candidate_package_id: sourcePackage.candidate_package_id,
    source_candidate_package_digest: sourcePackage.package_digest,
    snapshot_digest: sourcePackage.snapshot_digest,
    planner_context_digest: sourcePackage.planner_context_digest,
  });
}

export function lineageResolutionFixture(input: {
  readonly currentPackage?: CandidatePackageV1;
  readonly sourcePackage?: CandidatePackageV1;
  readonly feedback?: SafetyFeedbackV1;
  readonly attestation?: Partial<SourceSafetyReviewAttestationV1>;
  readonly overrides?: Partial<FinalVerifierLineageResolutionV1>;
} = {}): FinalVerifierLineageResolutionV1 {
  const currentPackage = input.currentPackage ?? structuredClone(BASE_CANDIDATE_PACKAGE);
  const revised = currentPackage.revision_number > 0 || currentPackage.supersedes_package_id !== undefined || currentPackage.revision_metadata !== undefined;
  let sourcePackage = input.sourcePackage;
  if (!sourcePackage) {
    if (revised) {
      sourcePackage = sourceCandidatePackageFixture();
    } else {
      sourcePackage = currentPackage;
    }
  }
  const feedback = feedbackFixtureForSourcePackage(input.feedback, sourcePackage);
  const sourceAttestation = sourceAttestationFixture(sourcePackage, feedback, input.attestation);
  const resolution: FinalVerifierLineageResolutionV1 = {
    current_package: currentPackage,
    ...(revised ? { source_package: sourcePackage } : {}),
    source_safety_attestation: sourceAttestation,
    lineage_attestation: {
      schema_version: FINAL_VERIFIER_LINEAGE_ATTESTATION_SCHEMA_VERSION_V1,
      binding_digest: sha256DigestCanonicalJsonV1(currentPackage.binding),
      requested_candidate_package_ref: verifyArgs.candidate_package_ref,
      expected_current_candidate_package_digest: currentPackage.package_digest,
      resolved_current_candidate_package_id: currentPackage.candidate_package_id,
      resolved_current_candidate_package_digest: currentPackage.package_digest,
      source_safety_review_ref: sourceAttestation.safety_review_ref,
      source_safety_review_id: sourceAttestation.safety_review_id,
      source_safety_feedback_ref: sourceAttestation.safety_feedback_ref,
      source_safety_attestation_digest: computeSourceSafetyAttestationDigestV1(sourceAttestation),
      source_safety_policy_version: sourceAttestation.safety_policy_version,
      source_candidate_package_id: sourcePackage.candidate_package_id,
      source_candidate_package_digest: sourcePackage.package_digest,
      resolver_attestation: { resolved_by: "trusted_host", resolver_id: "fixture_lineage_store.v1", requested_candidate_package_ref: verifyArgs.candidate_package_ref, requested_safety_review_ref: verifyArgs.safety_review_ref, resolved_at: "2026-07-08T00:00:00.000Z" },
    },
  };
  return { ...resolution, ...structuredClone(input.overrides ?? {}) };
}

export function resolvedEvidenceBundleFixture(artifact = evidenceArtifact): ResolvedEvidenceBundleV1 {
  return deriveResolvedEvidenceBundleV1({ binding, artifact, requested_evidence_bundle_ref: artifact.evidence_bundle_ref, resolved_at: "2026-07-08T00:00:00.000Z", resolver_id: "fixture_evidence_store.v1" });
}

export function candidatePackageLineageResolverFixture(input: {
  readonly candidatePackage?: CandidatePackageV1;
  readonly throwNetworkOnResolve?: boolean;
} = {}): CandidatePackageLineageResolverV1 {
  const candidatePackage = input.candidatePackage ?? candidatePackageFixture();
  return {
    resolveCandidatePackageLineageV1({ candidate_package_ref, expected_candidate_package_digest }) {
      if (input.throwNetworkOnResolve && /:\/\/|^\/|\.\./.test(candidate_package_ref)) throw new Error("network_or_path_ref_forbidden");
      if (expected_candidate_package_digest !== candidatePackage.package_digest) throw new Error("digest mismatch");
      return {
        package: candidatePackage,
        lineage: {
          candidate_package_id: candidatePackage.candidate_package_id,
          candidate_package_digest: candidatePackage.package_digest,
          resolver_attestation: { resolved_by: "trusted_host", resolver_id: "fixture_candidate_store.v1" },
        },
      };
    },
  };
}

type LegacyFailureStoreFixtureV1 = {
  readonly putFinalVerificationArtifactV1: (artifact: FinalVerificationArtifactV1) => FinalVerificationArtifactV1;
  readonly resolveFinalVerificationArtifactV1: (ref: string) => FinalVerificationArtifactV1 | undefined;
};

export function coreOptionsFixture(input: {
  candidatePackage?: CandidatePackageV1;
  sourcePackage?: CandidatePackageV1;
  feedback?: SafetyFeedbackV1;
  attestation?: Partial<SourceSafetyReviewAttestationV1>;
  lineageResolution?: FinalVerifierLineageResolutionV1;
  resolvedEvidenceBundle?: ResolvedEvidenceBundleV1;
  evidenceRefs?: readonly string[];
  invalidEvidenceRefs?: readonly string[];
  blockedEvidenceRefs?: readonly string[];
  throwSafetyReview?: boolean;
  throwNetworkOnResolve?: boolean;
  finalVerificationStore?: ReturnType<typeof createInMemoryFinalVerificationStore> | LegacyFailureStoreFixtureV1;
  counters?: FinalVerifierCallCounters;
} = {}): FinalVerifierCoreOptions {
  const requestedCandidatePackage = input.candidatePackage;
  const candidatePackage = !requestedCandidatePackage || requestedCandidatePackage.candidate_package_id === "candidate_package_v1_fixture"
    ? structuredClone(BASE_CANDIDATE_PACKAGE)
    : requestedCandidatePackage;
  const requestedSourcePackage = input.sourcePackage;
  let sourcePackage: CandidatePackageV1;
  if (requestedSourcePackage?.candidate_package_id === "candidate_package_v1_fixture") {
    sourcePackage = structuredClone(BASE_CANDIDATE_PACKAGE);
  } else if (requestedSourcePackage) {
    sourcePackage = requestedSourcePackage;
  } else if (candidatePackage.revision_number > 0) {
    sourcePackage = sourceCandidatePackageFixture();
  } else {
    sourcePackage = candidatePackage;
  }
  const feedback = feedbackFixtureForSourcePackage(input.feedback, sourcePackage);
  const lineage = input.lineageResolution ?? lineageResolutionFixture({ currentPackage: candidatePackage, sourcePackage, feedback, attestation: input.attestation });
  let resolvedEvidence = input.resolvedEvidenceBundle;
  if (!resolvedEvidence) {
    const requestedRefs = input.evidenceRefs ?? ["patient_ref_1", ...BASE_EVIDENCE_ITEMS.map((value) => value.entry_id)];
    const includeCase = requestedRefs.includes("patient_ref_1") || requestedRefs.includes(PATIENT_EVIDENCE_REF);
    const allowed = BASE_EVIDENCE_ITEMS.filter((item) => requestedRefs.includes(item.entry_id) && !(input.blockedEvidenceRefs ?? []).includes(item.entry_id));
    const excluded = BASE_EVIDENCE_ITEMS.filter((item) => (input.blockedEvidenceRefs ?? []).includes(item.entry_id));
    const invalid = (input.invalidEvidenceRefs ?? []).map((ref) => ({ ...strictEvidenceItem(ref, `${ref}_source`), content: "tampered without restamping" }));
    const artifact = evidenceArtifactV2(evidenceContainerV2({ knowledgeIncluded: [...allowed, ...invalid] as StrictEvidenceBundleInputV1[], knowledgeExcluded: excluded, caseIncluded: includeCase ? [caseEvidenceRow()] : [] }));
    const localBinding = { ...binding, evidence_bundle_id: artifact.evidence_bundle_id, evidence_bundle_digest: artifact.evidence_bundle_digest };
    resolvedEvidence = deriveResolvedEvidenceBundleV1({ binding: localBinding, artifact, requested_evidence_bundle_ref: artifact.evidence_bundle_ref, resolved_at: "2026-07-08T00:00:00.000Z", resolver_id: "fixture_evidence_store.v1" });
    if (input.evidenceRefs || input.invalidEvidenceRefs || input.blockedEvidenceRefs) {
      resolvedEvidence = { ...resolvedEvidence, binding_digest: sha256DigestCanonicalJsonV1(binding), resolver_attestation: { ...resolvedEvidence.resolver_attestation, requested_evidence_bundle_ref: verifyArgs.evidence_bundle_ref, expected_evidence_bundle_id: String(binding.evidence_bundle_id), expected_evidence_bundle_digest: binding.evidence_bundle_digest } };
    }
  }
  const requestedStore = input.finalVerificationStore ?? createInMemoryFinalVerificationStore();
  const baseStore: FinalVerificationStoreV1 = "putIfAbsentFinalVerificationArtifactV1" in requestedStore ? requestedStore : {
    putIfAbsentFinalVerificationArtifactV1(_input: FinalVerificationArtifactPutIfAbsentInputV1): FinalVerificationArtifactPutIfAbsentResultV1 {
      requestedStore.putFinalVerificationArtifactV1(buildFinalVerificationArtifact(_input.draft));
      return { status: "conflict" };
    },
    resolveFinalVerificationArtifactV1(ref: string): FinalVerificationArtifactV1 {
      const resolved = requestedStore.resolveFinalVerificationArtifactV1(ref);
      if (!resolved) throw new Error("missing");
      return resolved;
    },
  };
  const counters = input.counters;
  const finalVerificationStore: FinalVerificationStoreV1 = counters ? {
    putIfAbsentFinalVerificationArtifactV1(artifact) { counters.finalVerificationStorePut += 1; return baseStore.putIfAbsentFinalVerificationArtifactV1(artifact); },
    resolveFinalVerificationArtifactV1(ref) { return baseStore.resolveFinalVerificationArtifactV1(ref); },
  } : baseStore;
  const assertLocalOnly = (ref: string) => { if (input.throwNetworkOnResolve && /:\/\/|^\/|\.\./.test(ref)) throw new Error("network_or_path_ref_forbidden"); };
  return {
    finalVerificationStore,
    finalVerifierLineageResolver: {
      resolveFinalVerifierLineageV1({ candidate_package_ref, expected_current_candidate_package_digest }) {
        if (counters) counters.finalVerifierLineageResolver += 1;
        assertLocalOnly(candidate_package_ref);
        if (input.throwSafetyReview) throw new Error("no trusted lineage");
        if (expected_current_candidate_package_digest !== candidatePackage.package_digest) throw new Error("digest mismatch");
        return lineage;
      },
    },
    lockedSnapshotResolver: { resolveLockedSnapshotV1({ locked_snapshot_ref, binding: requestedBinding }) { if (counters) counters.lockedSnapshotResolver += 1; assertLocalOnly(locked_snapshot_ref); return lockedSnapshotResolutionFixture(requestedBinding); } },
    evidenceBundleResolver: { resolveEvidenceBundleV1({ evidence_bundle_ref }) { if (counters) counters.evidenceBundleResolver += 1; assertLocalOnly(evidence_bundle_ref); return resolvedEvidence!; } },
    safetyFeedbackResolver({ safety_feedback_ref, source_candidate_package_id }) { if (counters) counters.safetyFeedbackResolver += 1; assertLocalOnly(safety_feedback_ref); if (feedback.source_candidate_package_id !== source_candidate_package_id) throw new Error("feedback source mismatch"); return { safety_feedback: feedback }; },
  };
}
