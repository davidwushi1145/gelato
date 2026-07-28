import {
  FINAL_VERIFICATION_REQUIRED_SEAMS_V1,
  FINAL_VERIFICATION_EXECUTION_STATUSES_V1,
  FINAL_VERIFICATION_RESULT_SCHEMA_VERSION_V1,
  actionHasStructuredIndicationV1,
  aggregateSafetyFeedbackDecisionsV1,
  assertFinalVerifierLineageResolutionV1,
  assertSitePolicyAttestationV1,
  canonicalizeJsonV1,
  computeSafetyFeedbackDigestV1,
  isRfc3339UtcV1,
  sha256DigestCanonicalJsonV1,
  validateSafetyFeedbackV1,
  validatePlannerRunBindingV1,
  validateEvidenceBundleContainerV2,
  validateGovernedClinicalClaimV1,
  validateTrustedEvidenceBundleArtifactV1,
  type CandidatePackageV1,
  type CanonicalCaseEventEvidenceV1,
  type EvidenceBundleArtifactV1,
  type EvidenceBundleContainerV2,
  type FinalVerificationDecisionV1,
  type FinalVerificationRequiredSeamV1,
  type FinalVerificationResultContractV1,
  type FinalVerifierLineageResolverV1,
  type FinalVerifierVerifyContractV1,
  type GovernedClinicalClaimV1,
  type KnowledgeSupportV1,
  type PlannerCandidateV1,
  type PlannerRunBindingV1,
  type PrefixedSha256DigestV1,
  type SafetyCandidateDecisionV1,
  type SafetyFeedbackV1,
  type SitePolicyAttestationV1,
  type StrictEvidenceBundleInputV1,
  type TrustedSafetyFeedbackStore,
} from "@gelato/schemas";
import { FINAL_VERIFIER_LOCAL_PROOF_CHECK_IDS_V1 } from "./contract-seams.ts";
import { FINAL_VERIFIER_REF_REJECTION_REASON_CODE, assertSafeFinalVerifierRefs } from "./ref-safety.ts";
import { emitFinalVerifierAuditEventV1 } from "./result.ts";
import type { FinalVerifierAuditOptionsV1, FinalVerifierStableErrorCategory } from "./types.ts";

export interface TrustedLockedSnapshotResolverV1<TSnapshot = unknown> {
  readonly resolveLockedSnapshotV1: (input: {
    readonly locked_snapshot_ref: string;
    readonly binding: PlannerRunBindingV1;
  }) => Promise<{ readonly snapshot: TSnapshot; readonly snapshot_id: string; readonly snapshot_digest: string }> | { readonly snapshot: TSnapshot; readonly snapshot_id: string; readonly snapshot_digest: string };
}

function assertTrustedLockedSnapshotResolutionV1(value: unknown, binding: PlannerRunBindingV1): void {
  const resolution = recordValue(value, "locked_snapshot_resolution_expected_object");
  const snapshot = recordValue(resolution.snapshot, "locked_snapshot_expected_object");
  if (snapshot.locked !== true) throw new Error("locked_snapshot_not_locked");
  for (const key of ["patient_id", "snapshot_id", "snapshot_digest", "state_version", "validation_id"] as const) {
    if (typeof snapshot[key] !== "string" || snapshot[key].length === 0) throw new Error(`locked_snapshot_missing_${key}`);
  }
  if (snapshot.patient_id !== binding.patient_id) throw new Error("locked_snapshot_patient_id_mismatch");
  if (snapshot.snapshot_id !== binding.snapshot_id) throw new Error("locked_snapshot_snapshot_id_mismatch");
  if (snapshot.snapshot_digest !== binding.snapshot_digest) throw new Error("locked_snapshot_digest_mismatch");
  if (resolution.snapshot_id !== binding.snapshot_id || resolution.snapshot_id !== snapshot.snapshot_id) {
    throw new Error("locked_snapshot_wrapper_snapshot_id_mismatch");
  }
  if (resolution.snapshot_digest !== binding.snapshot_digest || resolution.snapshot_digest !== snapshot.snapshot_digest) {
    throw new Error("locked_snapshot_wrapper_snapshot_digest_mismatch");
  }
}

export type ResolvedEvidenceAliasKindV1 = "evidence_ref" | "entry_id" | "source_id" | "citation" | "canonical_citation" | "doc_id" | "chunk_id";
export type ResolvedEvidenceCategoryV1 = "knowledge" | "case_event";
export type ResolvedEvidenceExclusionMarkerV1 = "excluded" | "blocked" | "retracted" | "withdrawn" | "superseded" | "provisional" | "stale" | "freshness_unknown" | "verification_unverified" | "retraction_unknown" | "policy_downgraded";

export interface ResolvedEvidenceItemV1 {
  readonly category: ResolvedEvidenceCategoryV1;
  readonly evidence_ref: string;
  readonly entry_id?: string;
  readonly source_id?: string;
  readonly source_type: string;
  readonly source_digest: PrefixedSha256DigestV1 | string;
  readonly item_digest: PrefixedSha256DigestV1 | string;
  readonly canonical_citation: string;
  readonly governed_claim_citation?: string;
  readonly aliases: readonly { readonly kind: ResolvedEvidenceAliasKindV1; readonly value: string }[];
  readonly status: {
    readonly validity: "active" | "superseded" | "retracted" | "withdrawn" | "blocked" | "provisional";
    readonly freshness: "fresh" | "stale" | "unknown";
    readonly verification: "verified" | "unverified" | "not_applicable";
    readonly retraction: "none_found" | "unknown" | "retracted" | "withdrawn" | "not_applicable";
    readonly policy: "allowed" | "downgraded" | "blocked";
    readonly excluded: boolean;
  };
  readonly timestamps: {
    readonly as_of: string;
    readonly freshness_sla: string;
    readonly evaluated_at: string;
    readonly valid_from?: string;
    readonly valid_until?: string;
  };
  readonly allowed_uses: readonly string[];
  readonly exclusion_markers: readonly ResolvedEvidenceExclusionMarkerV1[];
}

export interface ResolvedEvidenceBundleV1 {
  readonly schema_version: "resolved_evidence_bundle.v1";
  readonly binding_digest: PrefixedSha256DigestV1 | string;
  readonly artifact: EvidenceBundleArtifactV1<EvidenceBundleContainerV2>;
  readonly normalized: {
    readonly items: readonly ResolvedEvidenceItemV1[];
    readonly excluded_items: readonly ResolvedEvidenceItemV1[];
    readonly alias_index: readonly {
      readonly alias: string;
      readonly kind: ResolvedEvidenceAliasKindV1;
      readonly evidence_ref: string;
      readonly item_digest: PrefixedSha256DigestV1 | string;
      readonly disposition: "allowed" | "excluded";
      readonly category: ResolvedEvidenceCategoryV1;
    }[];
  };
  readonly resolver_attestation: {
    readonly resolved_by: "trusted_host";
    readonly resolver_id: string;
    readonly requested_evidence_bundle_ref: string;
    readonly expected_evidence_bundle_id: string;
    readonly expected_evidence_bundle_digest: PrefixedSha256DigestV1 | string;
    readonly resolved_evidence_bundle_id: string;
    readonly resolved_evidence_bundle_digest: PrefixedSha256DigestV1 | string;
    readonly resolved_at: string;
  };
}

export interface TrustedEvidenceBundleResolverV1 {
  readonly resolveEvidenceBundleV1: (input: {
    readonly binding: PlannerRunBindingV1;
    readonly evidence_bundle_ref: string;
    readonly expected_evidence_bundle_id: string;
    readonly expected_evidence_bundle_digest: PrefixedSha256DigestV1 | string;
    readonly required_allowed_use: "recommendation_support";
  }) => Promise<ResolvedEvidenceBundleV1> | ResolvedEvidenceBundleV1;
}

export interface TrustedSitePolicyAttestationResolverV1 {
  readonly resolveSitePolicyAttestationV1: (input: {
    readonly binding: PlannerRunBindingV1;
    readonly evidence_bundle_ref: string;
    readonly evidence_bundle_digest: PrefixedSha256DigestV1 | string;
    readonly evidence_ref: string;
    readonly source_id: string;
    readonly source_digest: PrefixedSha256DigestV1 | string;
    readonly expected_site_id: string;
    readonly expected_policy_id: string;
    readonly required_allowed_use: "recommendation_support";
  }) => Promise<SitePolicyAttestationV1> | SitePolicyAttestationV1;
}

export interface FinalVerificationStoreV1 {
  readonly putIfAbsentFinalVerificationArtifactV1: (
    input: FinalVerificationArtifactPutIfAbsentInputV1,
  ) => Promise<FinalVerificationArtifactPutIfAbsentResultV1> | FinalVerificationArtifactPutIfAbsentResultV1;
  readonly resolveFinalVerificationArtifactV1: (
    final_verification_ref: string,
  ) => Promise<FinalVerificationArtifactV1> | FinalVerificationArtifactV1;
}

export type FinalVerificationArtifactPutIfAbsentResultV1 =
  | { readonly status: "created" }
  | { readonly status: "replayed" }
  | { readonly status: "conflict" };

export interface FinalVerificationCheckResultV1 {
  readonly check_id: string;
  readonly status: "pass" | "fail" | "warn";
  readonly reason_code: string;
}

export interface FinalVerificationArtifactV1 extends FinalVerificationResultContractV1 {
  readonly verification_id: string;
  readonly idempotency_fingerprint: PrefixedSha256DigestV1 | string;
  readonly binding: PlannerRunBindingV1;
  readonly generated_at: string;
  readonly checked_refs: {
    readonly candidate_package_ref: string;
    readonly candidate_package_digest?: string;
    readonly locked_snapshot_ref: string;
    readonly evidence_bundle_ref: string;
    readonly safety_review_ref: string;
    readonly safety_feedback_ref: string;
  };
  readonly safety_review_id?: string;
  readonly safety_feedback_digest?: string;
  readonly critical_safety_block: boolean;
  readonly display_candidate_ids: readonly string[];
}

export type FinalVerificationArtifactSemanticDraftV1 = Omit<
  FinalVerificationArtifactV1,
  "verification_id" | "final_verification_ref" | "idempotency_fingerprint" | "generated_at" | "final_verification_digest"
>;

export interface FinalVerificationArtifactPutIfAbsentInputV1 {
  readonly verification_id: string;
  readonly expected_ref: string;
  readonly idempotency_fingerprint: PrefixedSha256DigestV1 | string;
  readonly draft: FinalVerificationArtifactSemanticDraftV1;
}

export interface FinalVerifierCoreOptions {
  readonly finalVerifierLineageResolver: FinalVerifierLineageResolverV1;
  readonly lockedSnapshotResolver: TrustedLockedSnapshotResolverV1;
  readonly evidenceBundleResolver: TrustedEvidenceBundleResolverV1;
  readonly sitePolicyAttestationResolver?: TrustedSitePolicyAttestationResolverV1;
  readonly sitePolicy?: { readonly site_id: string; readonly policy_id: string; readonly policy_version: string };
  readonly safetyFeedbackResolver: NonNullable<TrustedSafetyFeedbackStore["resolve"]>;
  readonly finalVerificationStore: FinalVerificationStoreV1;
  readonly audit?: FinalVerifierAuditOptionsV1;
}

const REQUIRED_USE = "recommendation_support" as const;

function sameValue(left: unknown, right: unknown): boolean {
  return canonicalizeJsonV1(left) === canonicalizeJsonV1(right);
}

function pass(check_id: string): FinalVerificationCheckResultV1 {
  return { check_id, status: "pass", reason_code: `${check_id}_passed` };
}

function fail(check_id: string, reason_code: string): FinalVerificationCheckResultV1 {
  return { check_id, status: "fail", reason_code };
}

export function deriveUniqueFinalVerificationCheckResultsV1(observations: readonly FinalVerificationCheckResultV1[]): FinalVerificationCheckResultV1[] {
  const grouped = new Map<string, FinalVerificationCheckResultV1[]>();
  for (const observation of observations) {
    const existing = grouped.get(observation.check_id);
    if (existing) {
      existing.push(observation);
    } else {
      grouped.set(observation.check_id, [observation]);
    }
  }
  return [...grouped.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([checkId, results]) => {
    if (results.length === 1) return results[0]!;
    const signatures = new Set(results.map((result) => `${result.status}:${result.reason_code}`));
    return fail(checkId, signatures.size === 1 ? "check_result_duplicate" : "check_result_conflict");
  });
}

export function deriveRequiredSeamsCheckedV1(checkResults: readonly FinalVerificationCheckResultV1[]): FinalVerificationRequiredSeamV1[] {
  const unique = deriveUniqueFinalVerificationCheckResultsV1(checkResults);
  const byId = new Map(unique.map((result) => [result.check_id, result]));
  return FINAL_VERIFICATION_REQUIRED_SEAMS_V1.filter((seam) => byId.get(seam)?.status === "pass");
}

export function requiredProofsExplicitlyPassV1(checkResults: readonly FinalVerificationCheckResultV1[]): boolean {
  const unique = deriveUniqueFinalVerificationCheckResultsV1(checkResults);
  const byId = new Map(unique.map((result) => [result.check_id, result]));
  return [...FINAL_VERIFICATION_REQUIRED_SEAMS_V1, ...FINAL_VERIFIER_LOCAL_PROOF_CHECK_IDS_V1]
    .every((checkId) => byId.get(checkId)?.status === "pass");
}

function durationMilliseconds(value: string): number | undefined {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(value);
  if (!match) return undefined;
  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const minutes = Number(match[3] ?? 0);
  const secondsText = match[4] ?? "0";
  const secondsFraction = secondsText.split(".")[1] ?? "";
  if (secondsFraction.slice(3).replace(/0/g, "").length > 0) return undefined;
  const seconds = Number(secondsText);
  const milliseconds = (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
  return Number.isSafeInteger(milliseconds) ? milliseconds : undefined;
}

function timestampMilliseconds(value: string): number | undefined {
  const fraction = /\.(\d+)Z$/.exec(value)?.[1] ?? "";
  if (fraction.slice(3).replace(/0/g, "").length > 0) return undefined;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds : undefined;
}

function citationAliases(item: StrictEvidenceBundleInputV1): { kind: ResolvedEvidenceAliasKindV1; value: string }[] {
  const citation = item.citation;
  const aliases: { kind: ResolvedEvidenceAliasKindV1; value: string }[] = [
    { kind: "evidence_ref", value: item.entry_id },
    { kind: "citation", value: canonicalizeJsonV1(citation) },
  ];
  if (item.source_id) aliases.push({ kind: "source_id", value: item.source_id });
  if (citation.kind === "document_chunk") {
    aliases.push({ kind: "doc_id", value: citation.doc_id }, { kind: "chunk_id", value: citation.chunk_id });
  } else if (citation.kind === "structured_entry" || citation.kind === "governed_fixture") {
    aliases.push({ kind: "entry_id", value: citation.entry_id });
  }
  const seen = new Set<string>();
  return aliases.filter((alias) => {
    if (seen.has(alias.value)) return false;
    seen.add(alias.value);
    return true;
  });
}

const INTERNAL_CONTEXT_ONLY_FIXTURES = [
  ["structured_rule", "kw_rule_fixture_001", "source_kw_rule_fixture_001"],
  ["guideline", "kw_guideline_fixture_001", "source_kw_guideline_fixture_001"],
  ["drug_label", "kw_drug_label_fixture_001", "source_kw_drug_label_fixture_001"],
  ["regulatory_gate", "kw_reg_gate_fixture_001", "source_kw_reg_gate_fixture_001"],
] as const;

function isInternalContextOnlyFixture(item: StrictEvidenceBundleInputV1): boolean {
  if (item.citation.kind !== "governed_fixture") return false;
  const citation = item.citation;
  return item.trust_tier === "local_fixture"
    && item.representation === "structured"
    && item.evidence_role === "can_drive_recommendation"
    && item.validity === "active"
    && citation.fixture_version === "v1"
    && INTERNAL_CONTEXT_ONLY_FIXTURES.some(([sourceType, entryId, sourceId]) => (
      item.source_type === sourceType
      && item.entry_id === entryId
      && item.source_id === sourceId
      && citation.entry_id === entryId
      && citation.fixture_id === sourceId
    ));
}

function governedClaim(item: StrictEvidenceBundleInputV1): GovernedClinicalClaimV1 | undefined {
  if (item.representation !== "structured" || item.evidence_role !== "can_drive_recommendation") return undefined;
  if (isInternalContextOnlyFixture(item)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(item.content);
  } catch {
    throw new Error("governed_claim_invalid");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("governed_claim_invalid");
  const record = parsed as Record<string, unknown>;
  const claim = record.governed_clinical_claim ?? record.governed_claim ?? record.structured_claim;
  const validation = validateGovernedClinicalClaimV1(claim);
  if (!validation.ok || !validation.value.allowed_uses.includes(REQUIRED_USE)) throw new Error("governed_claim_invalid");
  return validation.value;
}

function deriveResolvedKnowledgeItem(item: StrictEvidenceBundleInputV1, excluded: boolean, evaluatedAt: string): ResolvedEvidenceItemV1 {
  const asOf = timestampMilliseconds(item.freshness.as_of);
  const evaluated = timestampMilliseconds(evaluatedAt);
  const sla = durationMilliseconds(item.freshness.freshness_sla);
  let freshness: ResolvedEvidenceItemV1["status"]["freshness"];
  if (asOf === undefined || evaluated === undefined || sla === undefined) {
    freshness = "unknown";
  } else if (asOf > evaluated) {
    freshness = "unknown";
  } else if (evaluated <= asOf + sla) {
    freshness = "fresh";
  } else {
    freshness = "stale";
  }
  const internalContextOnly = isInternalContextOnlyFixture(item);
  const markers: ResolvedEvidenceExclusionMarkerV1[] = [];
  if (excluded) markers.push("excluded");
  if (item.validity !== "active") markers.push(item.validity);
  if (freshness === "stale") markers.push("stale");
  if (freshness === "unknown") markers.push("freshness_unknown");
  if (item.governance.blocked) markers.push("blocked");
  if (item.governance.verification_status === "unverified") markers.push("verification_unverified");
  if (item.governance.retraction_status === "unknown") markers.push("retraction_unknown");
  if (item.governance.retraction_status === "retracted" || item.governance.retraction_status === "withdrawn") markers.push(item.governance.retraction_status);
  if (item.governance.policy_status === "downgraded") markers.push("policy_downgraded");
  if (item.governance.policy_status === "blocked") markers.push("blocked");
  if (internalContextOnly) markers.push("policy_downgraded");
  const claim = governedClaim(item);
  const claimCitation = claim?.canonical_citation;
  const aliases = citationAliases(item);
  if (claimCitation) aliases.push({ kind: "canonical_citation", value: claimCitation });
  return {
    category: "knowledge",
    evidence_ref: item.entry_id,
    entry_id: item.entry_id,
    ...(item.source_id ? { source_id: item.source_id } : {}),
    source_type: claim?.knowledge_source_type ?? item.source_type,
    source_digest: sha256DigestCanonicalJsonV1({ source_id: item.source_id ?? item.entry_id, citation: item.citation }),
    item_digest: `sha256:${item.item_digest.value}`,
    canonical_citation: canonicalizeJsonV1(item.citation),
    ...(claimCitation ? { governed_claim_citation: claimCitation } : {}),
    aliases,
    status: {
      validity: item.validity,
      freshness,
      verification: item.governance.verification_status,
      retraction: item.governance.retraction_status,
      policy: internalContextOnly ? "downgraded" : item.governance.policy_status,
      excluded,
    },
    timestamps: { as_of: item.freshness.as_of, freshness_sla: item.freshness.freshness_sla, evaluated_at: evaluatedAt },
    allowed_uses: internalContextOnly
      ? item.governance.allowed_uses.filter((use) => use !== REQUIRED_USE)
      : [...item.governance.allowed_uses],
    exclusion_markers: [...new Set(markers)].sort(),
  };
}

function deriveResolvedCaseItem(item: CanonicalCaseEventEvidenceV1, excluded: boolean, evaluatedAt: string): ResolvedEvidenceItemV1 {
  const recommendationEligible = !excluded
    && item.disposition === "included"
    && item.policy_status === "model_facing"
    && item.original_event.model_facing_allowed
    && !item.original_event.report_only
    && typeof item.original_event.seconds_from_landmark === "number"
    && item.original_event.seconds_from_landmark <= 0
    && item.allowed_uses.values.includes(REQUIRED_USE);
  const markers: ResolvedEvidenceExclusionMarkerV1[] = [];
  if (!recommendationEligible) {
    markers.push(excluded ? "excluded" : "blocked");
  }
  return {
    category: "case_event",
    evidence_ref: item.canonical_citation,
    source_id: item.source_authority,
    source_type: "case_event",
    source_digest: sha256DigestCanonicalJsonV1(item.original_event),
    item_digest: item.item_digest,
    canonical_citation: item.canonical_citation,
    aliases: [{ kind: "citation", value: item.canonical_citation }],
    status: {
      validity: recommendationEligible ? "active" : "blocked",
      freshness: recommendationEligible ? "fresh" : "unknown",
      verification: "not_applicable",
      retraction: "not_applicable",
      policy: recommendationEligible ? "allowed" : "blocked",
      excluded,
    },
    timestamps: { as_of: evaluatedAt, freshness_sla: "PT0S", evaluated_at: evaluatedAt },
    allowed_uses: [...item.allowed_uses.values],
    exclusion_markers: markers,
  };
}

function assertValidatedEvidenceArtifactV2(artifactValue: unknown): EvidenceBundleArtifactV1<EvidenceBundleContainerV2> {
  const validatedArtifact = validateTrustedEvidenceBundleArtifactV1<EvidenceBundleContainerV2>(artifactValue, { inputBoundary: "trusted_host_closure" });
  if (!validatedArtifact.ok) throw new Error("evidence_bundle_artifact_invalid");
  const artifact = validatedArtifact.value;
  const bundle = artifact.bundle as unknown as Record<string, unknown>;
  if (!bundle || bundle.schema_version !== "evidence_bundle_container.v2"
    || !bundle.canonical || typeof bundle.canonical !== "object" || Array.isArray(bundle.canonical)
    || !Array.isArray(bundle.projection)) {
    throw new Error("evidence_bundle_producer_rerun_required");
  }
  const container = validateEvidenceBundleContainerV2(bundle);
  if (!container.ok) throw new Error(`evidence_bundle_container_v2_invalid:${container.errors.map((error) => error.code).join(",")}`);
  return { ...artifact, bundle: container.value };
}

function buildNormalizedEvidence(bundle: EvidenceBundleContainerV2, evaluatedAt: string): ResolvedEvidenceBundleV1["normalized"] {
  const items = [
    ...bundle.canonical.knowledge.included.map((item) => deriveResolvedKnowledgeItem(item, false, evaluatedAt)),
    ...bundle.canonical.case_events.included.map((item) => deriveResolvedCaseItem(item, false, evaluatedAt)),
  ].sort((a, b) => a.evidence_ref.localeCompare(b.evidence_ref));
  const excluded_items = [
    ...bundle.canonical.knowledge.excluded.map((item) => deriveResolvedKnowledgeItem(item, true, evaluatedAt)),
    ...bundle.canonical.case_events.excluded.map((item) => deriveResolvedCaseItem(item, true, evaluatedAt)),
  ].sort((a, b) => a.evidence_ref.localeCompare(b.evidence_ref));
  const alias_index = [...items.map((item) => ({ item, disposition: "allowed" as const })), ...excluded_items.map((item) => ({ item, disposition: "excluded" as const }))]
    .flatMap(({ item, disposition }) => item.aliases.map((alias) => ({ alias: alias.value, kind: alias.kind, evidence_ref: item.evidence_ref, item_digest: item.item_digest, disposition, category: item.category })))
    .sort((a, b) => a.alias.localeCompare(b.alias) || a.evidence_ref.localeCompare(b.evidence_ref));
  return { items, excluded_items, alias_index };
}

export function deriveResolvedEvidenceBundleV1(input: {
  readonly binding: PlannerRunBindingV1;
  readonly artifact: EvidenceBundleArtifactV1<EvidenceBundleContainerV2>;
  readonly requested_evidence_bundle_ref: string;
  readonly resolved_at: string;
  readonly resolver_id: string;
}): ResolvedEvidenceBundleV1 {
  const artifact = assertValidatedEvidenceArtifactV2(input.artifact);
  return {
    schema_version: "resolved_evidence_bundle.v1",
    binding_digest: sha256DigestCanonicalJsonV1(input.binding),
    artifact,
    normalized: buildNormalizedEvidence(artifact.bundle, input.resolved_at),
    resolver_attestation: {
      resolved_by: "trusted_host",
      resolver_id: input.resolver_id,
      requested_evidence_bundle_ref: input.requested_evidence_bundle_ref,
      expected_evidence_bundle_id: String(input.binding.evidence_bundle_id),
      expected_evidence_bundle_digest: input.binding.evidence_bundle_digest,
      resolved_evidence_bundle_id: artifact.evidence_bundle_id,
      resolved_evidence_bundle_digest: artifact.evidence_bundle_digest,
      resolved_at: input.resolved_at,
    },
  };
}

export function assertResolvedEvidenceBundleV1(input: {
  readonly resolution: unknown;
  readonly binding: PlannerRunBindingV1;
  readonly evidence_bundle_ref: string;
  readonly required_allowed_use: "recommendation_support";
}): ResolvedEvidenceBundleV1 {
  if (!input.resolution || typeof input.resolution !== "object" || Array.isArray(input.resolution)) throw new Error("evidence_bundle_validation_error");
  const resolution = input.resolution as ResolvedEvidenceBundleV1;
  if (resolution.schema_version !== "resolved_evidence_bundle.v1" || resolution.binding_digest !== sha256DigestCanonicalJsonV1(input.binding)) throw new Error("evidence_bundle_binding_mismatch");
  const artifact = assertValidatedEvidenceArtifactV2(resolution.artifact);
  const attestation = resolution.resolver_attestation;
  if (!attestation || attestation.resolved_by !== "trusted_host" || !attestation.resolver_id || !isRfc3339UtcV1(attestation.resolved_at)) throw new Error("evidence_bundle_resolver_attestation_invalid");
  if (attestation.requested_evidence_bundle_ref !== input.evidence_bundle_ref
    || attestation.expected_evidence_bundle_id !== input.binding.evidence_bundle_id
    || attestation.expected_evidence_bundle_digest !== input.binding.evidence_bundle_digest
    || attestation.resolved_evidence_bundle_id !== artifact.evidence_bundle_id
    || attestation.resolved_evidence_bundle_digest !== artifact.evidence_bundle_digest
    || artifact.evidence_bundle_ref !== input.evidence_bundle_ref
    || artifact.evidence_bundle_id !== input.binding.evidence_bundle_id
    || artifact.evidence_bundle_digest !== input.binding.evidence_bundle_digest) throw new Error("evidence_bundle_identity_mismatch");
  const derived = buildNormalizedEvidence(artifact.bundle, attestation.resolved_at);
  const aliases = new Map<string, string>();
  for (const row of derived.alias_index) {
    const identity = `${row.category}:${row.disposition}:${row.evidence_ref}:${row.item_digest}`;
    const prior = aliases.get(row.alias);
    if (prior && prior !== identity) throw new Error("evidence_alias_collision");
    aliases.set(row.alias, identity);
  }
  if (!sameValue(resolution.normalized, derived)) throw new Error("evidence_normalized_rows_not_derived");
  if (input.required_allowed_use !== REQUIRED_USE) throw new Error("evidence_required_use_invalid");
  return { ...resolution, artifact, normalized: derived };
}

function assertAllowedEvidenceRefByCategoryV1(bundle: ResolvedEvidenceBundleV1, ref: string, category?: ResolvedEvidenceCategoryV1): ResolvedEvidenceItemV1 {
  const matches = bundle.normalized.alias_index.filter((row) => row.alias === ref);
  if (matches.length !== 1) throw new Error(matches.length === 0 ? "evidence_ref_unresolved" : "evidence_alias_collision");
  const match = matches[0]!;
  if (category && match.category !== category) throw new Error("evidence_ref_category_mismatch");
  if (match.disposition !== "allowed") throw new Error("blocked_evidence_ref_rejected");
  const item = bundle.normalized.items.find((candidate) => candidate.evidence_ref === match.evidence_ref && candidate.item_digest === match.item_digest);
  if (!item) throw new Error("evidence_ref_unresolved");
  if (item.status.excluded || item.status.validity !== "active" || item.status.freshness !== "fresh"
    || !["verified", "not_applicable"].includes(item.status.verification)
    || !["none_found", "not_applicable"].includes(item.status.retraction) || item.status.policy !== "allowed"
    || item.exclusion_markers.length > 0 || !item.allowed_uses.includes(REQUIRED_USE)) throw new Error("blocked_evidence_ref_rejected");
  return item;
}

export function assertAllowedRecommendationEvidenceRefV1(bundle: ResolvedEvidenceBundleV1, ref: string): ResolvedEvidenceItemV1 {
  return assertAllowedEvidenceRefByCategoryV1(bundle, ref);
}

export function assertAllowedPatientEvidenceRefV1(bundle: ResolvedEvidenceBundleV1, ref: string): ResolvedEvidenceItemV1 {
  return assertAllowedEvidenceRefByCategoryV1(bundle, ref, "case_event");
}

export function assertAllowedKnowledgeEvidenceRefV1(bundle: ResolvedEvidenceBundleV1, ref: string): ResolvedEvidenceItemV1 {
  return assertAllowedEvidenceRefByCategoryV1(bundle, ref, "knowledge");
}

function indicationRefs(candidate: PlannerCandidateV1): readonly string[] {
  if (!candidate.action || !actionHasStructuredIndicationV1(candidate.action)) return [];
  return candidate.action.indication?.source_evidence_refs ?? [];
}

export function validateCandidateEvidenceCategoriesV1(candidate: PlannerCandidateV1, evidence: ResolvedEvidenceBundleV1): void {
  const evidenceIdentity = (item: ResolvedEvidenceItemV1): string => `${item.category}:${item.evidence_ref}:${item.item_digest}`;
  const proven = new Set<string>();
  for (const ref of candidate.patient_evidence_refs) {
    proven.add(evidenceIdentity(assertAllowedPatientEvidenceRefV1(evidence, ref)));
  }
  for (const support of candidate.knowledge_supports) {
    const item = assertAllowedKnowledgeEvidenceRefV1(evidence, support.evidence_ref);
    const sourceItem = evidence.artifact.bundle.canonical.knowledge.included.find((candidateItem) => candidateItem.entry_id === item.entry_id);
    if (!sourceItem) throw new Error("governed_claim_invalid");
    const claim = governedClaim(sourceItem);
    if (!claim) throw new Error("governed_claim_invalid");
    if (support.source_type !== item.source_type || support.source_type !== claim.knowledge_source_type) {
      throw new Error("governed_claim_source_type_mismatch");
    }
    if (support.canonical_citation !== claim.canonical_citation || support.canonical_citation !== item.governed_claim_citation) {
      throw new Error("governed_claim_citation_mismatch");
    }
    if (support.upstream_evidence_role !== claim.upstream_evidence_role
      || support.planner_claim_role !== claim.planner_claim_role
      || support.region !== claim.region) {
      throw new Error("governed_claim_projection_mismatch");
    }
    proven.add(evidenceIdentity(item));
  }
  for (const ref of indicationRefs(candidate)) {
    const item = assertAllowedRecommendationEvidenceRefV1(evidence, ref);
    if (!proven.has(evidenceIdentity(item))) throw new Error("indication_evidence_not_proven");
  }
}

function readyCandidates(candidatePackage: CandidatePackageV1): PlannerCandidateV1[] {
  const ready = new Set(candidatePackage.readiness_buckets.ready_for_safety_review);
  return candidatePackage.candidates.filter((candidate) => ready.has(candidate.candidate_id));
}

const PLANNER_CONFLICT_REASON_CODE_V1 = "planner_governed_claim_conflict_v1";
const PLANNER_CONFLICT_MARKERS_V1 = [
  "canonical_matcher_recomputed_from_planner_context",
  "claim_conflicts_with_binding_or_patient_predicates",
] as const;

function hasResolverProvenPlannerPolicyV1(candidatePackage: CandidatePackageV1): boolean {
  return candidatePackage.policy_summary.resolver_proven === true
    && candidatePackage.policy_summary.generated_from === "trusted_context_resolver";
}

function hasExactPlannerConflictMarkersV1(candidate: PlannerCandidateV1): boolean {
  const missingInformation = new Set(candidate.missing_information);
  return PLANNER_CONFLICT_MARKERS_V1.every((marker) => missingInformation.has(marker));
}

function isZeroActionablePackageV1(candidatePackage: CandidatePackageV1): boolean {
  return candidatePackage.readiness_buckets.ready_for_safety_review.length === 0
    && candidatePackage.candidates.every((candidate) => candidate.action === undefined && !candidate.requires_safety_review);
}

function deriveResolverProvenPlannerConflictReasonCodesV1(
  source: CandidatePackageV1,
  current: CandidatePackageV1,
): readonly string[] {
  if (source.candidate_package_id === current.candidate_package_id
    || !hasResolverProvenPlannerPolicyV1(source)
    || !hasResolverProvenPlannerPolicyV1(current)
    || !isZeroActionablePackageV1(source)
    || !isZeroActionablePackageV1(current)) return [];

  const sourceAbstainIds = new Set(source.readiness_buckets.abstain);
  const currentAbstainIds = new Set(current.readiness_buckets.abstain);
  const currentById = new Map(current.candidates.map((candidate) => [candidate.candidate_id, candidate]));
  const proven = source.candidates.some((sourceCandidate) => {
    const currentCandidate = currentById.get(sourceCandidate.candidate_id);
    return sourceAbstainIds.has(sourceCandidate.candidate_id)
      && currentAbstainIds.has(sourceCandidate.candidate_id)
      && sourceCandidate.candidate_category === "abstain"
      && currentCandidate?.candidate_category === "abstain"
      && hasExactPlannerConflictMarkersV1(sourceCandidate)
      && hasExactPlannerConflictMarkersV1(currentCandidate);
  });
  return proven ? [PLANNER_CONFLICT_REASON_CODE_V1] : [];
}

function stableUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function knowledgeProjection(values: readonly KnowledgeSupportV1[]): string {
  return canonicalizeJsonV1([...values].sort((left, right) => canonicalizeJsonV1(left).localeCompare(canonicalizeJsonV1(right))));
}

function safetyDecisionSignature(decision: SafetyCandidateDecisionV1): string {
  return sha256DigestCanonicalJsonV1({
    candidate_id: decision.candidate_id,
    decision: decision.decision,
    severity: decision.severity,
    reason_codes: stableUnique(decision.reason_codes),
    ...(decision.added_safety_questions === undefined ? {} : { added_safety_questions: stableUnique(decision.added_safety_questions) }),
    ...(decision.requested_information === undefined ? {} : { requested_information: stableUnique(decision.requested_information) }),
  });
}

function validateRevisionProjection(current: CandidatePackageV1, source: CandidatePackageV1, decisions: ReadonlyMap<string, SafetyCandidateDecisionV1>): string | undefined {
  const sourceById = new Map(source.candidates.map((candidate) => [candidate.candidate_id, candidate]));
  const currentById = new Map(current.candidates.map((candidate) => [candidate.candidate_id, candidate]));
  for (const currentId of currentById.keys()) if (!sourceById.has(currentId)) return "revised_candidate_injected";
  for (const [candidateId, currentCandidate] of currentById) {
    const sourceCandidate = sourceById.get(candidateId)!;
    if (!sameValue(currentCandidate.action ?? null, sourceCandidate.action ?? null)) return "revised_candidate_action_mutated";
    if (!sameValue(stableUnique(currentCandidate.patient_evidence_refs), stableUnique(sourceCandidate.patient_evidence_refs))) return "revised_candidate_patient_evidence_mutated";
    if (knowledgeProjection(currentCandidate.knowledge_supports) !== knowledgeProjection(sourceCandidate.knowledge_supports)) return "revised_candidate_knowledge_support_mutated";
  }
  const metadata = current.revision_metadata;
  if (!metadata) return "revision_metadata_missing";
  if (metadata.removed_candidate_ids.some((candidateId) => metadata.downgraded_candidate_ids.includes(candidateId))) return "revision_metadata_sets_overlap";
  if ([...metadata.removed_candidate_ids, ...metadata.downgraded_candidate_ids].some((candidateId) => !sourceById.has(candidateId))) return "revision_metadata_unknown_candidate";

  const expectedRemoved = stableUnique([...decisions]
    .filter(([, decision]) => decision.decision === "block" || decision.decision === "abstain")
    .map(([candidateId]) => candidateId));
  const expectedDowngraded = stableUnique([...decisions]
    .filter(([, decision]) => decision.decision === "warn" || decision.decision === "require_review")
    .map(([candidateId]) => candidateId));
  if (!sameValue(stableUnique(metadata.removed_candidate_ids), expectedRemoved)) return "revision_removed_candidate_ids_mismatch";
  if (!sameValue(stableUnique(metadata.downgraded_candidate_ids), expectedDowngraded)) return "revision_downgraded_candidate_ids_mismatch";

  const actuallyRemoved = stableUnique([...sourceById.keys()].filter((candidateId) => !currentById.has(candidateId)));
  if (!sameValue(actuallyRemoved, expectedRemoved)) return "revision_removed_candidate_ids_mismatch";
  const currentReady = new Set(current.readiness_buckets.ready_for_safety_review);
  const currentMissing = new Set(current.readiness_buckets.blocked_by_missing_information);
  for (const [candidateId, decision] of decisions) {
    const currentCandidate = currentById.get(candidateId);
    const sourceCandidate = sourceById.get(candidateId);
    if (decision.decision === "block" || decision.decision === "abstain") {
      if (currentCandidate) return "revision_removed_candidate_ids_mismatch";
      continue;
    }
    if (!currentCandidate || !sourceCandidate) return "revision_retained_candidate_missing";
    if (decision.decision === "require_review") {
      if (currentReady.has(candidateId)
        || !currentMissing.has(candidateId)
        || currentCandidate.candidate_category !== "blocked_by_missing_information"
        || currentCandidate.requires_safety_review) return "revision_downgraded_candidate_readiness_mismatch";
      continue;
    }
    if (!currentReady.has(candidateId) || currentCandidate.candidate_category !== sourceCandidate.candidate_category) {
      return decision.decision === "warn"
        ? "revision_downgraded_candidate_readiness_mismatch"
        : "revision_allow_candidate_readiness_mismatch";
    }
  }
  return undefined;
}

function safetyDecisionCoverage(source: CandidatePackageV1, feedback: SafetyFeedbackV1): { readonly decisions: Map<string, SafetyCandidateDecisionV1>; readonly reason?: string } {
  const actionable = new Set(source.readiness_buckets.ready_for_safety_review);
  const grouped = new Map<string, SafetyCandidateDecisionV1[]>();
  for (const decision of feedback.decisions) {
    const existing = grouped.get(decision.candidate_id);
    if (existing) {
      existing.push(decision);
    } else {
      grouped.set(decision.candidate_id, [decision]);
    }
  }
  for (const candidateId of grouped.keys()) if (!actionable.has(candidateId)) return { decisions: new Map(), reason: "safety_decision_unknown_candidate" };
  const decisions = new Map<string, SafetyCandidateDecisionV1>();
  for (const candidateId of actionable) {
    const rows = grouped.get(candidateId) ?? [];
    if (rows.length === 0) return { decisions, reason: "safety_decision_missing" };
    if (rows.length > 1) {
      const signatures = new Set(rows.map(safetyDecisionSignature));
      return { decisions, reason: signatures.size === 1 ? "safety_decision_duplicate" : "safety_decision_conflict" };
    }
    decisions.set(candidateId, rows[0]!);
  }
  return { decisions };
}

function aggregateDecision(decisions: Iterable<SafetyCandidateDecisionV1>): { decision: FinalVerificationDecisionV1; critical: boolean; allAllow: boolean } {
  const rows = [...decisions];
  const aggregate = aggregateSafetyFeedbackDecisionsV1(rows);
  const critical = aggregate.decision === "block" && aggregate.severity === "critical";
  if (aggregate.decision === "block") return { decision: "block", critical, allAllow: false };
  if (aggregate.decision === "warn" || aggregate.decision === "require_review") return { decision: "require_revision", critical: false, allAllow: false };
  if (aggregate.decision === "abstain") return { decision: "abstain", critical: false, allAllow: false };
  return { decision: "allow_display", critical: false, allAllow: rows.length > 0 };
}

const ARTIFACT_ID_PATTERN_V1 = /^finalverification_id_v1_[0-9a-f]{32}$/;
const ARTIFACT_REF_PATTERN_V1 = /^finalverification_v1_[0-9a-f]{32}$/;
const STRICT_RFC3339_UTC_PATTERN_V1 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const DIGEST_PATTERN_V1 = /^sha256:[0-9a-f]{64}$/;

function artifactSemanticDigestV1(domain: string, draft: FinalVerificationArtifactSemanticDraftV1): PrefixedSha256DigestV1 {
  return sha256DigestCanonicalJsonV1({ digest_domain: domain, artifact: draft });
}

export function deriveFinalVerificationArtifactIdentityV1(draft: FinalVerificationArtifactSemanticDraftV1): {
  readonly verification_id: string;
  readonly expected_ref: string;
  readonly idempotency_fingerprint: PrefixedSha256DigestV1;
} {
  const idDigest = artifactSemanticDigestV1("oncoloop.final_verification_artifact_id.v1", draft);
  const refDigest = artifactSemanticDigestV1("oncoloop.final_verification_artifact_ref.v1", draft);
  return {
    verification_id: `finalverification_id_v1_${idDigest.slice("sha256:".length, "sha256:".length + 32)}`,
    expected_ref: `finalverification_v1_${refDigest.slice("sha256:".length, "sha256:".length + 32)}`,
    idempotency_fingerprint: artifactSemanticDigestV1("oncoloop.final_verification_artifact_idempotency.v1", draft),
  };
}

export function finalVerificationArtifactSemanticDraftV1(artifact: FinalVerificationArtifactV1): FinalVerificationArtifactSemanticDraftV1 {
  const {
    verification_id: _id,
    final_verification_ref: _ref,
    idempotency_fingerprint: _fingerprint,
    generated_at: _generatedAt,
    final_verification_digest: _digest,
    ...draft
  } = artifact;
  return draft;
}

export function computeFinalVerificationArtifactDigestV1(
  artifact: Omit<FinalVerificationArtifactV1, "final_verification_digest">,
): PrefixedSha256DigestV1 {
  return sha256DigestCanonicalJsonV1({ digest_domain: "oncoloop.final_verification_artifact_body.v1", artifact });
}

export function buildFinalVerificationArtifact(
  draft: FinalVerificationArtifactSemanticDraftV1,
  generatedAt = "1970-01-01T00:00:00.000Z",
): FinalVerificationArtifactV1 {
  const identity = deriveFinalVerificationArtifactIdentityV1(draft);
  const body = {
    ...draft,
    verification_id: identity.verification_id,
    final_verification_ref: identity.expected_ref,
    idempotency_fingerprint: identity.idempotency_fingerprint,
    generated_at: generatedAt,
  };
  return { ...body, final_verification_digest: computeFinalVerificationArtifactDigestV1(body) };
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function exactKeys(record: Record<string, unknown>, required: readonly string[], optional: readonly string[], code: string): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(record)) if (!allowed.has(key)) throw new Error(`${code}:${key}`);
  for (const key of required) if (!Object.hasOwn(record, key)) throw new Error(`${code}_missing:${key}`);
}

function recordValue(value: unknown, code: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(code);
  return value as Record<string, unknown>;
}

function stringArray(value: unknown, code: string): asserts value is readonly string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw new Error(code);
}

export function assertFinalVerificationArtifactV1(value: unknown): FinalVerificationArtifactV1 {
  const artifact = recordValue(value, "final_verification_artifact_expected_object");
  exactKeys(artifact, [
    "schema_version", "verification_id", "final_verification_ref", "idempotency_fingerprint", "generated_at",
    "final_verification_digest", "binding", "source_candidate_package_id", "source_candidate_package_digest",
    "execution_status", "display_allowed", "required_seams_checked", "critical_safety_block", "display_candidate_ids", "checked_refs",
  ], ["decision", "reason_codes", "check_results", "idempotency_key", "safety_review_id", "safety_feedback_digest"], "final_verification_artifact_invalid_fields");
  if (artifact.schema_version !== FINAL_VERIFICATION_RESULT_SCHEMA_VERSION_V1) throw new Error("final_verification_artifact_schema_version_invalid");
  if (typeof artifact.verification_id !== "string" || !ARTIFACT_ID_PATTERN_V1.test(artifact.verification_id)) throw new Error("final_verification_artifact_id_invalid");
  if (typeof artifact.final_verification_ref !== "string" || !ARTIFACT_REF_PATTERN_V1.test(artifact.final_verification_ref)) throw new Error("final_verification_artifact_ref_invalid");
  if (typeof artifact.idempotency_fingerprint !== "string" || !DIGEST_PATTERN_V1.test(artifact.idempotency_fingerprint)) throw new Error("final_verification_artifact_fingerprint_invalid");
  if (typeof artifact.generated_at !== "string" || !STRICT_RFC3339_UTC_PATTERN_V1.test(artifact.generated_at) || !isRfc3339UtcV1(artifact.generated_at)) throw new Error("final_verification_artifact_generated_at_invalid");
  if (typeof artifact.final_verification_digest !== "string" || !DIGEST_PATTERN_V1.test(artifact.final_verification_digest)) throw new Error("final_verification_artifact_digest_invalid");
  if (!validatePlannerRunBindingV1(artifact.binding).ok) throw new Error("final_verification_artifact_binding_invalid");
  if (typeof artifact.source_candidate_package_id !== "string" || typeof artifact.source_candidate_package_digest !== "string" || !DIGEST_PATTERN_V1.test(artifact.source_candidate_package_digest)) throw new Error("final_verification_artifact_source_identity_invalid");
  if (!FINAL_VERIFICATION_EXECUTION_STATUSES_V1.includes(artifact.execution_status as never)) throw new Error("final_verification_artifact_execution_status_invalid");
  if (artifact.decision !== undefined && !["allow_display", "require_revision", "block", "abstain"].includes(String(artifact.decision))) throw new Error("final_verification_artifact_decision_invalid");
  if (typeof artifact.display_allowed !== "boolean" || typeof artifact.critical_safety_block !== "boolean") throw new Error("final_verification_artifact_flags_invalid");
  stringArray(artifact.required_seams_checked, "final_verification_artifact_required_seams_invalid");
  stringArray(artifact.display_candidate_ids, "final_verification_artifact_display_candidate_ids_invalid");
  if (new Set(artifact.display_candidate_ids).size !== artifact.display_candidate_ids.length) throw new Error("final_verification_artifact_display_candidate_ids_duplicate");
  if (artifact.reason_codes !== undefined) stringArray(artifact.reason_codes, "final_verification_artifact_reason_codes_invalid");
  if (artifact.check_results !== undefined) {
    if (!Array.isArray(artifact.check_results)) throw new Error("final_verification_artifact_check_results_invalid");
    for (const value of artifact.check_results) {
      const check = recordValue(value, "final_verification_artifact_check_result_invalid");
      exactKeys(check, ["check_id", "status", "reason_code"], [], "final_verification_artifact_check_result_invalid_fields");
      if (typeof check.check_id !== "string" || !["pass", "fail", "warn"].includes(String(check.status)) || typeof check.reason_code !== "string") throw new Error("final_verification_artifact_check_result_invalid");
    }
  }
  const refs = recordValue(artifact.checked_refs, "final_verification_artifact_checked_refs_invalid");
  exactKeys(refs, ["candidate_package_ref", "locked_snapshot_ref", "evidence_bundle_ref", "safety_review_ref", "safety_feedback_ref"], ["candidate_package_digest"], "final_verification_artifact_checked_refs_invalid_fields");
  for (const [key, ref] of Object.entries(refs)) if (typeof ref !== "string" || ref.length === 0) throw new Error(`final_verification_artifact_checked_ref_invalid:${key}`);
  const typed = artifact as unknown as FinalVerificationArtifactV1;
  const draft = finalVerificationArtifactSemanticDraftV1(typed);
  const identity = deriveFinalVerificationArtifactIdentityV1(draft);
  if (typed.verification_id !== identity.verification_id || typed.final_verification_ref !== identity.expected_ref || typed.idempotency_fingerprint !== identity.idempotency_fingerprint) throw new Error("final_verification_artifact_identity_mismatch");
  const { final_verification_digest: _digest, ...body } = typed;
  if (typed.final_verification_digest !== computeFinalVerificationArtifactDigestV1(body)) throw new Error("final_verification_artifact_digest_mismatch");
  return typed;
}

function assertArtifactPutInputV1(value: unknown): FinalVerificationArtifactPutIfAbsentInputV1 {
  const input = recordValue(value, "final_verification_store_input_invalid");
  exactKeys(input, ["verification_id", "expected_ref", "idempotency_fingerprint", "draft"], [], "final_verification_store_input_invalid_fields");
  const draft = recordValue(input.draft, "final_verification_store_draft_invalid") as unknown as FinalVerificationArtifactSemanticDraftV1;
  if (typeof input.verification_id !== "string" || !ARTIFACT_ID_PATTERN_V1.test(input.verification_id)
    || typeof input.expected_ref !== "string" || !ARTIFACT_REF_PATTERN_V1.test(input.expected_ref)
    || typeof input.idempotency_fingerprint !== "string" || !DIGEST_PATTERN_V1.test(input.idempotency_fingerprint)) throw new Error("final_verification_store_identity_invalid");
  assertFinalVerificationArtifactV1(buildFinalVerificationArtifact(draft));
  return input as unknown as FinalVerificationArtifactPutIfAbsentInputV1;
}

function assertArtifactPutResultV1(value: unknown): FinalVerificationArtifactPutIfAbsentResultV1 {
  const result = recordValue(value, "final_verification_store_write_error");
  exactKeys(result, ["status"], [], "final_verification_store_write_error");
  if (!["created", "replayed", "conflict"].includes(String(result.status))) throw new Error("final_verification_store_write_error");
  return result as unknown as FinalVerificationArtifactPutIfAbsentResultV1;
}

export function createInMemoryFinalVerificationStore(options: { readonly clock?: () => string } = {}): FinalVerificationStoreV1 {
  const records = new Map<string, FinalVerificationArtifactV1>();
  const clock = options.clock ?? (() => new Date().toISOString());
  return Object.freeze({
    putIfAbsentFinalVerificationArtifactV1(rawInput: FinalVerificationArtifactPutIfAbsentInputV1): FinalVerificationArtifactPutIfAbsentResultV1 {
      const input = assertArtifactPutInputV1(rawInput);
      const existing = records.get(input.expected_ref);
      if (existing) {
        const existingDraft = finalVerificationArtifactSemanticDraftV1(existing);
        const replayed = existing.verification_id === input.verification_id
          && existing.idempotency_fingerprint === input.idempotency_fingerprint
          && sameValue(existingDraft, input.draft);
        return { status: replayed ? "replayed" : "conflict" };
      }
      const identity = deriveFinalVerificationArtifactIdentityV1(input.draft);
      if (input.verification_id !== identity.verification_id || input.expected_ref !== identity.expected_ref || input.idempotency_fingerprint !== identity.idempotency_fingerprint) throw new Error("final_verification_store_identity_invalid");
      const generatedAt = clock();
      if (!STRICT_RFC3339_UTC_PATTERN_V1.test(generatedAt) || !isRfc3339UtcV1(generatedAt)) throw new Error("final_verification_store_clock_invalid");
      const artifact = buildFinalVerificationArtifact(input.draft, generatedAt);
      records.set(input.expected_ref, clone(artifact));
      return { status: "created" };
    },
    resolveFinalVerificationArtifactV1(final_verification_ref: string): FinalVerificationArtifactV1 {
      const resolved = records.get(final_verification_ref);
      if (!resolved) throw new Error("final_verification_store_record_missing");
      return clone(resolved);
    },
  });
}

async function persistFinalVerificationArtifactV1(
  draft: FinalVerificationArtifactSemanticDraftV1,
  store: FinalVerificationStoreV1,
): Promise<FinalVerificationArtifactV1> {
  const identity = deriveFinalVerificationArtifactIdentityV1(draft);
  const result = assertArtifactPutResultV1(await store.putIfAbsentFinalVerificationArtifactV1({
    verification_id: identity.verification_id,
    expected_ref: identity.expected_ref,
    idempotency_fingerprint: identity.idempotency_fingerprint,
    draft,
  }));
  if (result.status === "conflict") throw new Error("final_verification_store_write_error");
  let resolved: FinalVerificationArtifactV1;
  try {
    resolved = await store.resolveFinalVerificationArtifactV1(identity.expected_ref);
  } catch {
    throw new Error("final_verification_store_read_error");
  }
  if (resolved === undefined || resolved === null) throw new Error("final_verification_store_read_error");
  let validated: FinalVerificationArtifactV1;
  try {
    validated = assertFinalVerificationArtifactV1(resolved);
  } catch {
    throw new Error("final_verification_store_integrity_error");
  }
  if (validated.verification_id !== identity.verification_id
    || validated.final_verification_ref !== identity.expected_ref
    || validated.idempotency_fingerprint !== identity.idempotency_fingerprint
    || !sameValue(finalVerificationArtifactSemanticDraftV1(validated), draft)) throw new Error("final_verification_store_integrity_error");
  return clone(validated);
}

function asFeedbackResolution(value: SafetyFeedbackV1 | { readonly safety_feedback: SafetyFeedbackV1; readonly safety_feedback_digest?: string }): { readonly safety_feedback: SafetyFeedbackV1; readonly safety_feedback_digest: string } {
  const safetyFeedback = "safety_feedback" in value ? value.safety_feedback : value;
  const computedDigest = computeSafetyFeedbackDigestV1(safetyFeedback);
  if ("safety_feedback" in value && value.safety_feedback_digest !== undefined && value.safety_feedback_digest !== computedDigest) {
    throw new Error("safety_feedback_digest_mismatch");
  }
  return { safety_feedback: safetyFeedback, safety_feedback_digest: computedDigest };
}

function blockedArtifact(
  args: FinalVerifierVerifyContractV1,
  observations: readonly FinalVerificationCheckResultV1[],
  reasonCodes: readonly string[],
  source?: CandidatePackageV1,
  executionStatus: "blocked" | "failed" | "unavailable" = "blocked",
): FinalVerificationArtifactV1 {
  const checkResults = deriveUniqueFinalVerificationCheckResultsV1(observations);
  return buildFinalVerificationArtifact({
    schema_version: FINAL_VERIFICATION_RESULT_SCHEMA_VERSION_V1,
    binding: args.binding,
    source_candidate_package_id: source?.candidate_package_id ?? "",
    source_candidate_package_digest: String(source?.package_digest ?? args.candidate_package_digest),
    execution_status: executionStatus,
    decision: "block",
    display_allowed: false,
    required_seams_checked: deriveRequiredSeamsCheckedV1(checkResults),
    reason_codes: stableUnique(reasonCodes),
    check_results: checkResults,
    idempotency_key: sha256DigestCanonicalJsonV1({ args, reason_codes: stableUnique(reasonCodes) }),
    checked_refs: {
      candidate_package_ref: args.candidate_package_ref,
      candidate_package_digest: String(args.candidate_package_digest),
      locked_snapshot_ref: args.locked_snapshot_ref,
      evidence_bundle_ref: args.evidence_bundle_ref,
      safety_review_ref: args.safety_review_ref,
      safety_feedback_ref: args.safety_feedback_ref,
    },
    critical_safety_block: false,
    display_candidate_ids: [],
  });
}

function rejectedRefArtifact(args: FinalVerifierVerifyContractV1): FinalVerificationArtifactV1 {
  return buildFinalVerificationArtifact({
    schema_version: FINAL_VERIFICATION_RESULT_SCHEMA_VERSION_V1,
    binding: args.binding,
    source_candidate_package_id: "",
    source_candidate_package_digest: String(args.candidate_package_digest),
    execution_status: "blocked",
    decision: "block",
    display_allowed: false,
    required_seams_checked: [],
    reason_codes: [FINAL_VERIFIER_REF_REJECTION_REASON_CODE],
    check_results: [fail("refs_only_candidate_package_ref", FINAL_VERIFIER_REF_REJECTION_REASON_CODE)],
    idempotency_key: sha256DigestCanonicalJsonV1({ reason_code: FINAL_VERIFIER_REF_REJECTION_REASON_CODE }),
    checked_refs: {
      candidate_package_ref: "candidate_package_ref_rejected",
      candidate_package_digest: String(args.candidate_package_digest),
      locked_snapshot_ref: "locked_snapshot_ref_rejected",
      evidence_bundle_ref: "evidence_bundle_ref_rejected",
      safety_review_ref: "safety_review_ref_rejected",
      safety_feedback_ref: "safety_feedback_ref_rejected",
    },
    critical_safety_block: false,
    display_candidate_ids: [],
  });
}

async function validateCandidateEvidenceAndSitePolicy(
  candidatePackage: CandidatePackageV1,
  evidence: ResolvedEvidenceBundleV1,
  args: FinalVerifierVerifyContractV1,
  options: FinalVerifierCoreOptions,
): Promise<{ readonly reason?: string; readonly category?: FinalVerifierStableErrorCategory }> {
  for (const candidate of readyCandidates(candidatePackage)) {
    if (!candidate.action || !actionHasStructuredIndicationV1(candidate.action)) return { reason: "missing_structured_indication" };
    try {
      validateCandidateEvidenceCategoriesV1(candidate, evidence);
    } catch (error) {
      return { reason: error instanceof Error ? error.message : "evidence_ref_unresolved" };
    }
    for (const support of candidate.knowledge_supports) {
      const item = assertAllowedKnowledgeEvidenceRefV1(evidence, support.evidence_ref);
      if (item.source_type !== "local_protocol") continue;
      if (!options.sitePolicy || !options.sitePolicyAttestationResolver) {
        await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.verify", stage: "site_policy_attestation", category: "site_policy_attestation_error", cause_class: "invalid_trusted_response" });
        return { reason: "site_policy_attestation_missing", category: "site_policy_attestation_error" };
      }
      try {
        const attestation = await options.sitePolicyAttestationResolver.resolveSitePolicyAttestationV1({
          binding: args.binding,
          evidence_bundle_ref: args.evidence_bundle_ref,
          evidence_bundle_digest: args.binding.evidence_bundle_digest,
          evidence_ref: item.evidence_ref,
          source_id: item.source_id ?? item.evidence_ref,
          source_digest: item.source_digest,
          expected_site_id: options.sitePolicy.site_id,
          expected_policy_id: options.sitePolicy.policy_id,
          required_allowed_use: REQUIRED_USE,
        });
        const validated = assertSitePolicyAttestationV1({
          attestation,
          evidence_bundle_ref: args.evidence_bundle_ref,
          evidence_bundle_digest: args.binding.evidence_bundle_digest,
          evidence_ref: item.evidence_ref,
          source_id: item.source_id ?? item.evidence_ref,
          source_digest: item.source_digest,
          expected_site_id: options.sitePolicy.site_id,
          expected_policy_id: options.sitePolicy.policy_id,
          required_allowed_use: REQUIRED_USE,
        });
        if (validated.policy_version !== options.sitePolicy.policy_version) {
          await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.verify", stage: "site_policy_attestation", category: "site_policy_attestation_error", cause_class: "invalid_trusted_response" });
          return { reason: "site_policy_attestation_policy_version_mismatch", category: "site_policy_attestation_error" };
        }
      } catch {
        await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.verify", stage: "site_policy_attestation", category: "site_policy_attestation_error", cause_class: "invalid_trusted_response" });
        return { reason: "site_policy_attestation_invalid", category: "site_policy_attestation_error" };
      }
    }
  }
  return {};
}

async function verifyFinalVerifierCoreInnerV1(args: FinalVerifierVerifyContractV1, options: FinalVerifierCoreOptions): Promise<FinalVerificationArtifactV1> {
  const observations: FinalVerificationCheckResultV1[] = [];
  const stableCategories: FinalVerifierStableErrorCategory[] = [];
  if (!validatePlannerRunBindingV1(args.binding).ok) {
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.verify", stage: "final_verification_construction", category: "final_verification_construction_error", cause_class: "construction_failure" });
    return blockedArtifact(args, [fail("final_verification_construction", "final_verification_construction_error")], ["final_verification_construction_error"], undefined, "failed");
  }
  try {
    assertSafeFinalVerifierRefs(args as unknown as Record<string, unknown>, ["candidate_package_ref", "locked_snapshot_ref", "evidence_bundle_ref", "safety_review_ref", "safety_feedback_ref"]);
    observations.push(pass("refs_only_candidate_package_ref"));
  } catch {
    return rejectedRefArtifact(args);
  }

  let rawLineage: unknown;
  try {
    rawLineage = await options.finalVerifierLineageResolver.resolveFinalVerifierLineageV1({
      binding: args.binding,
      candidate_package_ref: args.candidate_package_ref,
      expected_current_candidate_package_digest: args.candidate_package_digest,
      safety_review_ref: args.safety_review_ref,
      safety_feedback_ref: args.safety_feedback_ref,
    });
  } catch {
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.verify", stage: "lineage_resolver", category: "final_verifier_lineage_resolver_error", cause_class: "resolver_exception" });
    return blockedArtifact(args, [...observations, fail("candidate_package_lineage_resolver", "final_verifier_lineage_resolver_error")], ["final_verifier_lineage_resolver_error"], undefined, "unavailable");
  }
  let lineage;
  try {
    lineage = assertFinalVerifierLineageResolutionV1({
      resolution: rawLineage,
      binding_digest: sha256DigestCanonicalJsonV1(args.binding),
      candidate_package_ref: args.candidate_package_ref,
      expected_current_candidate_package_digest: args.candidate_package_digest,
      safety_review_ref: args.safety_review_ref,
      safety_feedback_ref: args.safety_feedback_ref,
    });
    observations.push(pass("candidate_package_lineage_resolver"), pass("candidate_package_digest_binding"), pass("resolver_proven_safety_review_ref"));
    observations.push(pass("candidate_package_canonical_identity"), pass("source_candidate_package_canonical_identity"));
  } catch (error) {
    const category: FinalVerifierStableErrorCategory = error instanceof Error && error.message.startsWith("source_safety_")
      ? "source_safety_review_attestation_error"
      : "final_verifier_lineage_validation_error";
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.verify", stage: category === "source_safety_review_attestation_error" ? "source_safety_attestation" : "lineage_validation", category, cause_class: "invalid_trusted_response" });
    return blockedArtifact(args, [...observations, fail("candidate_package_lineage_resolver", "candidate_package_lineage_provenance_unverifiable")], [category, "candidate_package_lineage_provenance_unverifiable"]);
  }

  const current = lineage.current_package;
  const source = lineage.source_package ?? current;
  if (!sameValue(current.binding, args.binding)
    || current.snapshot_digest !== args.binding.snapshot_digest
    || current.evidence_bundle_digest !== args.binding.evidence_bundle_digest
    || current.objective_id !== args.binding.objective_id
    || current.objective_digest !== args.binding.objective_digest) {
    return blockedArtifact(args, [...observations, fail("candidate_package_digest_binding", "candidate_package_binding_mismatch")], ["candidate_package_binding_mismatch"], source);
  }

  let snapshotResolution: unknown;
  try {
    snapshotResolution = await options.lockedSnapshotResolver.resolveLockedSnapshotV1({ locked_snapshot_ref: args.locked_snapshot_ref, binding: args.binding });
  } catch {
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.verify", stage: "locked_snapshot_resolver", category: "locked_snapshot_resolver_error", cause_class: "resolver_exception" });
    return blockedArtifact(args, [...observations, fail("locked_snapshot_ref", "locked_snapshot_resolver_error")], ["locked_snapshot_resolver_error"], source, "unavailable");
  }
  try {
    assertTrustedLockedSnapshotResolutionV1(snapshotResolution, args.binding);
    observations.push(pass("locked_snapshot_ref"));
  } catch (error) {
    const reason = error instanceof Error && error.message.startsWith("locked_snapshot_")
      ? error.message
      : "locked_snapshot_invalid_trusted_response";
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.verify", stage: "locked_snapshot_resolver", category: "locked_snapshot_resolver_error", cause_class: "invalid_trusted_response" });
    return blockedArtifact(args, [...observations, fail("locked_snapshot_ref", reason)], [reason, "locked_snapshot_resolver_error"], source);
  }

  let evidence: ResolvedEvidenceBundleV1 | undefined;
  let evidenceValidationReason = "evidence_bundle_validation_error";
  let rawEvidence: unknown;
  try {
    rawEvidence = await options.evidenceBundleResolver.resolveEvidenceBundleV1({
      binding: args.binding,
      evidence_bundle_ref: args.evidence_bundle_ref,
      expected_evidence_bundle_id: String(args.binding.evidence_bundle_id),
      expected_evidence_bundle_digest: args.binding.evidence_bundle_digest,
      required_allowed_use: REQUIRED_USE,
    });
  } catch {
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.verify", stage: "evidence_bundle_resolver", category: "evidence_bundle_resolver_error", cause_class: "resolver_exception" });
    return blockedArtifact(args, [...observations, fail("evidence_bundle_ref", "evidence_bundle_resolver_error")], ["evidence_bundle_resolver_error"], source, "unavailable");
  }
  try {
    evidence = assertResolvedEvidenceBundleV1({ resolution: rawEvidence, binding: args.binding, evidence_bundle_ref: args.evidence_bundle_ref, required_allowed_use: REQUIRED_USE });
    observations.push(pass("evidence_bundle_ref"));
  } catch (error) {
    if (error instanceof Error && error.message === "evidence_bundle_producer_rerun_required") evidenceValidationReason = error.message;
    stableCategories.push("evidence_bundle_validation_error");
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.verify", stage: "evidence_bundle_validation", category: "evidence_bundle_validation_error", cause_class: "invalid_trusted_response" });
    observations.push(fail("evidence_bundle_ref", evidenceValidationReason));
  }

  const evidenceResult = evidence ? await validateCandidateEvidenceAndSitePolicy(current, evidence, args, options) : { reason: evidenceValidationReason };
  if (evidenceResult.category) stableCategories.push(evidenceResult.category);
  observations.push(evidenceResult.reason ? fail("structured_action_indication_for_display", evidenceResult.reason) : pass("structured_action_indication_for_display"));

  let feedbackResolution: ReturnType<typeof asFeedbackResolution> | undefined;
  let rawFeedback: Awaited<ReturnType<NonNullable<TrustedSafetyFeedbackStore["resolve"]>>>;
  try {
    rawFeedback = await options.safetyFeedbackResolver({ safety_feedback_ref: args.safety_feedback_ref, binding: args.binding, source_candidate_package_id: source.candidate_package_id });
  } catch {
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.verify", stage: "safety_feedback_resolver", category: "safety_feedback_resolver_error", cause_class: "resolver_exception" });
    return blockedArtifact(args, [...observations, fail("safety_feedback_ref", "safety_feedback_resolver_error")], ["safety_feedback_resolver_error"], source, "unavailable");
  }
  try {
    feedbackResolution = asFeedbackResolution(rawFeedback);
    const validation = validateSafetyFeedbackV1(feedbackResolution.safety_feedback);
    const onlyCoverageMissing = !validation.ok && validation.errors.every((issue) => issue.code === "missing_decisions");
    if ((!validation.ok && !onlyCoverageMissing)
      || feedbackResolution.safety_feedback.source_candidate_package_id !== source.candidate_package_id
      || feedbackResolution.safety_feedback.source_candidate_package_digest !== source.package_digest
      || feedbackResolution.safety_feedback.snapshot_digest !== source.snapshot_digest
      || feedbackResolution.safety_feedback.planner_context_digest !== source.planner_context_digest
      || feedbackResolution.safety_feedback.safety_review_id !== lineage.source_safety_attestation.safety_review_id
      || feedbackResolution.safety_feedback.safety_policy_version !== lineage.source_safety_attestation.safety_policy_version) throw new Error("safety_feedback_lineage_mismatch");
    observations.push(pass("safety_feedback_ref"));
  } catch {
    feedbackResolution = undefined;
    observations.push(fail("safety_feedback_ref", "safety_feedback_invalid"));
  }

  let safetyReason: string | undefined = feedbackResolution ? undefined : "safety_feedback_unresolved";
  let decisions = new Map<string, SafetyCandidateDecisionV1>();
  if (feedbackResolution) {
    const coverage = safetyDecisionCoverage(source, feedbackResolution.safety_feedback);
    decisions = coverage.decisions;
    safetyReason = coverage.reason;
  }
  observations.push(safetyReason ? fail("per_candidate_safety_decision_coverage", safetyReason) : pass("per_candidate_safety_decision_coverage"));

  const feedbackAggregate = feedbackResolution
    ? aggregateSafetyFeedbackDecisionsV1(feedbackResolution.safety_feedback.decisions)
    : undefined;
  const sourceAggregateMatches = feedbackAggregate !== undefined
    && feedbackAggregate.decision === lineage.source_safety_attestation.aggregate_decision
    && feedbackAggregate.severity === lineage.source_safety_attestation.aggregate_severity;
  observations.push(sourceAggregateMatches
    ? pass("source_safety_attestation_aggregate")
    : fail("source_safety_attestation_aggregate", "source_safety_attestation_aggregate_mismatch"));

  let revisionReason: string | undefined;
  const sourceIsCanonicalEqualCurrent = current.candidate_package_id === source.candidate_package_id
    && current.package_digest === source.package_digest
    && sameValue(current, source);
  if (!sourceIsCanonicalEqualCurrent) {
    revisionReason = validateRevisionProjection(current, source, decisions);
  }
  observations.push(revisionReason ? fail("candidate_revision_immutable_projection", revisionReason) : pass("candidate_revision_immutable_projection"));

  const aggregate = aggregateDecision(decisions.values());
  const preDisplayChecks = deriveUniqueFinalVerificationCheckResultsV1(observations);
  const currentEligibleIds = stableUnique(readyCandidates(current).map((candidate) => candidate.candidate_id));
  const internalEligibleDisplayIds = aggregate.allAllow && currentEligibleIds.length > 0 && !preDisplayChecks.some((result) => result.status !== "pass")
    ? currentEligibleIds
    : [];
  const displayCandidateIdsUnique = new Set(internalEligibleDisplayIds).size === internalEligibleDisplayIds.length;
  let displayCandidateSetValid: boolean;
  if (aggregate.allAllow) {
    displayCandidateSetValid = displayCandidateIdsUnique
      && internalEligibleDisplayIds.length > 0
      && sameValue(internalEligibleDisplayIds, currentEligibleIds);
  } else {
    displayCandidateSetValid = displayCandidateIdsUnique && internalEligibleDisplayIds.length === 0;
  }
  observations.push(displayCandidateSetValid
    ? pass("display_candidate_set_binding")
    : fail("display_candidate_set_binding", "display_candidate_set_mismatch"));

  const checkResults = deriveUniqueFinalVerificationCheckResultsV1(observations);
  const failedReasons = checkResults.filter((result) => result.status !== "pass").map((result) => result.reason_code);
  let computedDecision = aggregate.decision;
  if (failedReasons.length > 0) {
    if (failedReasons.some((reason) => reason.includes("evidence") || reason.includes("site_policy"))) {
      computedDecision = "abstain";
    } else if (failedReasons.includes("missing_structured_indication")) {
      computedDecision = "require_revision";
    } else {
      computedDecision = "block";
    }
  }

  const plannerConflictReasonCodes = failedReasons.length === 0
    && stableCategories.length === 0
    && feedbackResolution?.safety_feedback.decisions.length === 0
    && decisions.size === 0
    && aggregate.decision === "abstain"
    && !aggregate.critical
    ? deriveResolverProvenPlannerConflictReasonCodesV1(source, current)
    : [];
  const reasonCodes = stableUnique([...failedReasons, ...stableCategories, ...plannerConflictReasonCodes]);
  const displayAllowed = computedDecision === "allow_display"
    && internalEligibleDisplayIds.length > 0
    && reasonCodes.length === 0
    && requiredProofsExplicitlyPassV1(checkResults)
    && !aggregate.critical;
  let artifactDecision = computedDecision;
  if (!displayAllowed && artifactDecision === "allow_display") artifactDecision = "block";
  const artifactDraft: FinalVerificationArtifactSemanticDraftV1 = {
    schema_version: FINAL_VERIFICATION_RESULT_SCHEMA_VERSION_V1,
    binding: args.binding,
    source_candidate_package_id: source.candidate_package_id,
    source_candidate_package_digest: source.package_digest,
    execution_status: "passed",
    decision: artifactDecision,
    display_allowed: displayAllowed,
    required_seams_checked: deriveRequiredSeamsCheckedV1(checkResults),
    reason_codes: reasonCodes,
    check_results: checkResults,
    idempotency_key: sha256DigestCanonicalJsonV1({ args, source_candidate_package_id: source.candidate_package_id, internal_eligible_display_ids: internalEligibleDisplayIds }),
    checked_refs: {
      candidate_package_ref: args.candidate_package_ref,
      candidate_package_digest: String(args.candidate_package_digest),
      locked_snapshot_ref: args.locked_snapshot_ref,
      evidence_bundle_ref: args.evidence_bundle_ref,
      safety_review_ref: args.safety_review_ref,
      safety_feedback_ref: args.safety_feedback_ref,
    },
    safety_review_id: lineage.source_safety_attestation.safety_review_id,
    safety_feedback_digest: feedbackResolution?.safety_feedback_digest,
    critical_safety_block: aggregate.critical,
    display_candidate_ids: displayAllowed ? internalEligibleDisplayIds : [],
  };
  try {
    return await persistFinalVerificationArtifactV1(artifactDraft, options.finalVerificationStore);
  } catch (error) {
    const reason: FinalVerifierStableErrorCategory = error instanceof Error && ["final_verification_store_read_error", "final_verification_store_integrity_error"].includes(error.message)
      ? error.message as FinalVerifierStableErrorCategory
      : "final_verification_store_write_error";
    const integrityFailure = reason === "final_verification_store_integrity_error";
    let stage: "final_verification_store_read" | "final_verification_store_integrity" | "final_verification_store_write";
    let causeClass: "store_exception" | "integrity_failure" | "store_conflict";
    if (reason === "final_verification_store_read_error") {
      stage = "final_verification_store_read";
      causeClass = "store_exception";
    } else if (integrityFailure) {
      stage = "final_verification_store_integrity";
      causeClass = "integrity_failure";
    } else {
      stage = "final_verification_store_write";
      causeClass = "store_conflict";
    }
    await emitFinalVerifierAuditEventV1({
      audit: options.audit,
      tool: "pi_final_verifier.verify",
      stage,
      category: reason,
      cause_class: causeClass,
    });
    return buildFinalVerificationArtifact({
      ...artifactDraft,
      execution_status: integrityFailure ? "blocked" : "unavailable",
      decision: "block",
      display_allowed: false,
      display_candidate_ids: [],
      reason_codes: stableUnique([...reasonCodes, reason]),
      check_results: deriveUniqueFinalVerificationCheckResultsV1([...checkResults, fail("final_verification_store", reason)]),
    });
  }
}

export async function verifyFinalVerifierCoreV1(args: FinalVerifierVerifyContractV1, options: FinalVerifierCoreOptions): Promise<FinalVerificationArtifactV1> {
  try {
    return await verifyFinalVerifierCoreInnerV1(args, options);
  } catch {
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.verify", stage: "final_verification_construction", category: "final_verification_construction_error", cause_class: "construction_failure" });
    return blockedArtifact(args, [fail("final_verification_construction", "final_verification_construction_error")], ["final_verification_construction_error"], undefined, "failed");
  }
}
