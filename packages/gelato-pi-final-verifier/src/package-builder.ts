import {
  FINAL_VERIFICATION_REQUIRED_SEAMS_V1,
  FINAL_VERIFIER_REQUIRED_BILINGUAL_DISCLAIMER_V1,
  FINAL_VERIFIER_PACKAGE_CONTRACT_SCHEMA_VERSION_V1,
  assertFinalVerifierClinicianFacingPackageV1,
  computeFinalVerifierPackageDigestV1,
  computeFinalVerifierPackageIdV1,
  computeFinalVerifierPackageIdempotencyFingerprintV1,
  computeFinalVerifierPackageRefV1,
  finalVerifierPackageSemanticDraftV1,
  isRfc3339UtcV1,
  sha256DigestCanonicalJsonV1,
  validateCandidatePackageCanonicalIdentityV1,
  type CandidatePackageV1,
  type FinalVerificationDecisionV1,
  type FinalVerifierBilingualDisclaimerV1,
  type FinalVerifierClinicianFacingPackageV1,
  type FinalVerifierPackageKindV1,
  type FinalVerifierPackageSemanticDraftV1,
  type PlannerCandidateV1,
  type PlannerRunBindingV1,
  type PrefixedSha256DigestV1,
} from "@gelato/schemas";
import { assertAtomicSafetyUnlockReadyV1, type CandidatePackageLineageResolverV1 } from "./contract-seams.ts";
import {
  assertFinalVerificationArtifactV1,
  finalVerificationArtifactSemanticDraftV1,
  requiredProofsExplicitlyPassV1,
  type FinalVerificationArtifactV1,
  type FinalVerificationStoreV1,
} from "./core.ts";
import { FINAL_VERIFIER_REF_REJECTION_REASON_CODE, assertSafeFinalVerifierRef, assertSafeFinalVerifierRefs } from "./ref-safety.ts";
import { emitFinalVerifierAuditEventV1, finalVerifierAuditCorrelationId } from "./result.ts";
import type { FinalVerifierAuditOptionsV1, FinalVerifierStableErrorCategory } from "./types.ts";

export type FinalVerifierPackagePutIfAbsentResultV1 =
  | { readonly status: "created" }
  | { readonly status: "replayed" }
  | { readonly status: "conflict" };

export interface FinalVerifierPackagePutIfAbsentInputV1 {
  readonly package_id: string;
  readonly expected_ref: string;
  readonly idempotency_fingerprint: PrefixedSha256DigestV1 | string;
  readonly draft: FinalVerifierPackageSemanticDraftV1;
}

export interface FinalVerifierPackageStoreV1 {
  readonly putIfAbsentFinalVerifierPackageV1: (
    input: FinalVerifierPackagePutIfAbsentInputV1,
  ) => Promise<FinalVerifierPackagePutIfAbsentResultV1> | FinalVerifierPackagePutIfAbsentResultV1;
  readonly resolveFinalVerifierPackageV1: (
    package_ref: string,
  ) => Promise<FinalVerifierClinicianFacingPackageV1> | FinalVerifierClinicianFacingPackageV1;
}

export interface FinalVerifierPackageBuilderOptionsV1 {
  readonly finalVerificationStore: FinalVerificationStoreV1;
  readonly candidatePackageLineageResolver: CandidatePackageLineageResolverV1;
  readonly packageStore: FinalVerifierPackageStoreV1;
  readonly disclaimer?: FinalVerifierBilingualDisclaimerV1;
  readonly audit?: FinalVerifierAuditOptionsV1;
}

export interface BuildFinalVerifierPackageArgsV1 {
  readonly binding: PlannerRunBindingV1;
  readonly final_verification_ref: string;
}

export interface BuildFinalVerifierPackageResultV1 {
  readonly execution_status: "passed" | "blocked" | "failed" | "unavailable";
  readonly package_ref?: string;
  readonly package_digest?: string;
  readonly package_kind?: FinalVerifierPackageKindV1;
  readonly source_final_verification_ref?: string;
  readonly source_final_verification_digest?: string;
  readonly decision?: FinalVerificationDecisionV1;
  readonly display_allowed?: boolean;
  readonly reason_codes: readonly string[];
  readonly audit_id?: string;
}

export const DEFAULT_FINAL_VERIFIER_BILINGUAL_DISCLAIMER_V1 = FINAL_VERIFIER_REQUIRED_BILINGUAL_DISCLAIMER_V1;

const STRICT_RFC3339_UTC_PATTERN_V1 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

function sameValue(left: unknown, right: unknown): boolean {
  return sha256DigestCanonicalJsonV1(left) === sha256DigestCanonicalJsonV1(right);
}

function stableClone<T>(value: T): T {
  return structuredClone(value);
}

function recordValue(value: unknown, code: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(code);
  return value as Record<string, unknown>;
}

function exactKeys(record: Record<string, unknown>, keys: readonly string[], code: string): void {
  if (Object.keys(record).length !== keys.length || keys.some((key) => !Object.hasOwn(record, key)) || Object.keys(record).some((key) => !keys.includes(key))) throw new Error(code);
}

function assertPackagePutResultV1(value: unknown): FinalVerifierPackagePutIfAbsentResultV1 {
  const result = recordValue(value, "final_verifier_package_store_write_error");
  exactKeys(result, ["status"], "final_verifier_package_store_write_error");
  if (!["created", "replayed", "conflict"].includes(String(result.status))) throw new Error("final_verifier_package_store_write_error");
  return result as unknown as FinalVerifierPackagePutIfAbsentResultV1;
}

function assemblePackageV1(draft: FinalVerifierPackageSemanticDraftV1, generatedAt: string): FinalVerifierClinicianFacingPackageV1 {
  const body = {
    ...draft,
    package_id: computeFinalVerifierPackageIdV1(draft),
    package_ref: computeFinalVerifierPackageRefV1(draft),
    idempotency_fingerprint: computeFinalVerifierPackageIdempotencyFingerprintV1(draft),
    generated_at: generatedAt,
  } as Omit<FinalVerifierClinicianFacingPackageV1, "package_digest">;
  return { ...body, package_digest: computeFinalVerifierPackageDigestV1(body) } as FinalVerifierClinicianFacingPackageV1;
}

function assertPackagePutInputV1(value: unknown): FinalVerifierPackagePutIfAbsentInputV1 {
  const input = recordValue(value, "final_verifier_package_store_input_invalid");
  exactKeys(input, ["package_id", "expected_ref", "idempotency_fingerprint", "draft"], "final_verifier_package_store_input_invalid_fields");
  const draft = recordValue(input.draft, "final_verifier_package_store_draft_invalid") as unknown as FinalVerifierPackageSemanticDraftV1;
  if (typeof input.package_id !== "string" || !/^fvpackage_id_v1_[0-9a-f]{32}$/.test(input.package_id)
    || typeof input.expected_ref !== "string" || !/^fvpackage_v1_[0-9a-f]{32}$/.test(input.expected_ref)
    || typeof input.idempotency_fingerprint !== "string" || !/^sha256:[0-9a-f]{64}$/.test(input.idempotency_fingerprint)) throw new Error("final_verifier_package_store_identity_invalid");
  assertFinalVerifierClinicianFacingPackageV1(assemblePackageV1(draft, "1970-01-01T00:00:00.000Z"));
  return input as unknown as FinalVerifierPackagePutIfAbsentInputV1;
}

export function createInMemoryFinalVerifierPackageStore(options: { readonly clock?: () => string } = {}): FinalVerifierPackageStoreV1 {
  const records = new Map<string, FinalVerifierClinicianFacingPackageV1>();
  const clock = options.clock ?? (() => new Date().toISOString());
  return Object.freeze({
    putIfAbsentFinalVerifierPackageV1(rawInput: FinalVerifierPackagePutIfAbsentInputV1): FinalVerifierPackagePutIfAbsentResultV1 {
      const input = assertPackagePutInputV1(rawInput);
      const existing = records.get(input.expected_ref);
      if (existing) {
        const replayed = existing.package_id === input.package_id
          && existing.idempotency_fingerprint === input.idempotency_fingerprint
          && sameValue(finalVerifierPackageSemanticDraftV1(existing), input.draft);
        return { status: replayed ? "replayed" : "conflict" };
      }
      if (input.package_id !== computeFinalVerifierPackageIdV1(input.draft)
        || input.expected_ref !== computeFinalVerifierPackageRefV1(input.draft)
        || input.idempotency_fingerprint !== computeFinalVerifierPackageIdempotencyFingerprintV1(input.draft)) throw new Error("final_verifier_package_store_identity_invalid");
      const generatedAt = clock();
      if (!STRICT_RFC3339_UTC_PATTERN_V1.test(generatedAt) || !isRfc3339UtcV1(generatedAt)) throw new Error("final_verifier_package_store_clock_invalid");
      records.set(input.expected_ref, stableClone(assemblePackageV1(input.draft, generatedAt)));
      return { status: "created" };
    },
    resolveFinalVerifierPackageV1(package_ref: string): FinalVerifierClinicianFacingPackageV1 {
      const resolved = records.get(package_ref);
      if (!resolved) throw new Error("final_verifier_package_store_record_missing");
      return stableClone(resolved);
    },
  });
}

function assertBilingualDisclaimer(disclaimer: FinalVerifierBilingualDisclaimerV1): void {
  if (disclaimer.en !== FINAL_VERIFIER_REQUIRED_BILINGUAL_DISCLAIMER_V1.en
    || disclaimer.zh !== FINAL_VERIFIER_REQUIRED_BILINGUAL_DISCLAIMER_V1.zh) {
    throw new Error("final_verifier_package_disclaimer_invalid");
  }
}

function requiredLineagePresent(artifact: FinalVerificationArtifactV1): boolean {
  const checked = new Set(artifact.required_seams_checked);
  return FINAL_VERIFICATION_REQUIRED_SEAMS_V1.every((seam) => checked.has(seam))
    && Boolean(artifact.checked_refs.candidate_package_ref)
    && Boolean(artifact.safety_review_id)
    && Boolean(artifact.safety_feedback_digest)
    && !(artifact.check_results ?? []).some((check) => check.status === "fail");
}

function reasonCodes(artifact: FinalVerificationArtifactV1, extra: readonly string[] = []): string[] {
  return [...new Set([...(artifact.reason_codes ?? []), ...extra])];
}

const SAFETY_OR_REVISION_REASON_CODE_V1 = /(?:^|_)(?:safety|unsafe|allergy|interaction|toxicity|dose|revision|review_required)(?:_|$)/i;

function packageKindFor(artifact: FinalVerificationArtifactV1, candidatePackage: CandidatePackageV1): FinalVerifierPackageKindV1 {
  const reasons = artifact.reason_codes ?? [];
  if (artifact.decision === "allow_display" && artifact.display_allowed && requiredLineagePresent(artifact)) return "Recommendation";
  // Fail-closed precedence: critical/revision review dominates; explicit conflicts
  // and missing information refine generic safety/block outcomes; residuals abstain.
  if (artifact.critical_safety_block || artifact.decision === "require_revision") return "HumanReview";
  if (reasons.some((code) => /conflict/i.test(code))) return "ConflictEvidence";
  if (candidatePackage.readiness_buckets.blocked_by_missing_information.length > 0 || reasons.some((code) => /missing.*information|critical_missing/i.test(code))) return "NeedMoreInformation";
  if (reasons.some((code) => SAFETY_OR_REVISION_REASON_CODE_V1.test(code)) || artifact.decision === "block") return "HumanReview";
  return "Abstention";
}

function humanReviewReasonFor(artifact: FinalVerificationArtifactV1): "safety_block" | "critical_safety_block" | "revision_required" | "verification_blocked" {
  if (artifact.critical_safety_block) return "critical_safety_block";
  const reasons = artifact.reason_codes ?? [];
  if (artifact.decision === "require_revision" || reasons.some((code) => /(?:^|_)(?:revision|review_required)(?:_|$)/i.test(code))) return "revision_required";
  if (reasons.some((code) => /(?:^|_)(?:safety|unsafe|allergy|interaction|toxicity|dose)(?:_|$)/i.test(code))) return "safety_block";
  return "verification_blocked";
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isLineageResolutionUsable(value: unknown): value is Awaited<ReturnType<CandidatePackageLineageResolverV1["resolveCandidatePackageLineageV1"]>> {
  if (!value || typeof value !== "object") return false;
  const record = value as { readonly package?: unknown; readonly lineage?: unknown };
  const pkg = record.package as Partial<CandidatePackageV1> | undefined;
  const readiness = pkg?.readiness_buckets as Partial<CandidatePackageV1["readiness_buckets"]> | undefined;
  const lineage = record.lineage as { readonly candidate_package_id?: unknown; readonly candidate_package_digest?: unknown; readonly resolver_attestation?: unknown } | undefined;
  const resolver = lineage?.resolver_attestation as { readonly resolved_by?: unknown; readonly resolver_id?: unknown } | undefined;
  return Boolean(pkg) && typeof pkg === "object" && validateCandidatePackageCanonicalIdentityV1(pkg).ok
    && Boolean(pkg.binding) && typeof pkg.binding === "object" && Boolean(readiness) && typeof readiness === "object"
    && isStringArray(readiness.ready_for_safety_review) && isStringArray(readiness.blocked_by_missing_information)
    && isStringArray(readiness.reference_only) && isStringArray(readiness.abstain) && Array.isArray(pkg.candidates)
    && pkg.candidates.every((candidate) => Boolean(candidate) && typeof candidate === "object" && typeof candidate.candidate_id === "string")
    && Boolean(lineage) && typeof lineage === "object" && typeof lineage.candidate_package_id === "string" && typeof lineage.candidate_package_digest === "string"
    && resolver?.resolved_by === "trusted_host" && typeof resolver.resolver_id === "string" && resolver.resolver_id.length > 0;
}

function sourceIdentityFor(candidatePackage: CandidatePackageV1): { readonly sourceId: string; readonly sourceDigest: string } {
  if (candidatePackage.revision_metadata) return {
    sourceId: candidatePackage.revision_metadata.source_candidate_package_id ?? "",
    sourceDigest: String(candidatePackage.revision_metadata.source_candidate_package_digest ?? ""),
  };
  return { sourceId: candidatePackage.candidate_package_id, sourceDigest: String(candidatePackage.package_digest) };
}

function exactDisplayCandidates(artifact: FinalVerificationArtifactV1, candidatePackage: CandidatePackageV1): PlannerCandidateV1[] {
  const readyIds = [...candidatePackage.readiness_buckets.ready_for_safety_review].sort();
  if (!sameValue(artifact.display_candidate_ids, readyIds)) throw new Error("display_candidate_set_mismatch");
  const ready = new Set(readyIds);
  const byId = new Map(candidatePackage.candidates.map((candidate) => [candidate.candidate_id, candidate]));
  const projected: PlannerCandidateV1[] = [];
  for (const candidateId of artifact.display_candidate_ids) {
    const candidate = byId.get(candidateId);
    if (!candidate || !ready.has(candidateId)) throw new Error("display_candidate_set_mismatch");
    projected.push(candidate);
  }
  if (projected.length !== ready.size || projected.some((candidate) => !ready.has(candidate.candidate_id))) throw new Error("display_candidate_set_mismatch");
  return projected;
}

function exactlyOnePassingCheck(artifact: FinalVerificationArtifactV1, checkId: string): boolean {
  const matches = (artifact.check_results ?? []).filter((check) => check.check_id === checkId);
  return matches.length === 1 && matches[0]?.status === "pass";
}

function atomicSafetyFailureCode(error: unknown): string {
  const code = error instanceof Error ? error.message : "atomic_safety_artifact_invalid";
  return [
    "atomic_safety_artifact_invalid", "atomic_safety_proof_invalid", "atomic_safety_store_invalid",
    "atomic_safety_ref_invalid", "atomic_safety_evidence_invalid", "atomic_safety_site_policy_invalid",
  ].includes(code) ? code : "atomic_safety_artifact_invalid";
}

async function persistPackageV1(draft: FinalVerifierPackageSemanticDraftV1, store: FinalVerifierPackageStoreV1): Promise<FinalVerifierClinicianFacingPackageV1> {
  const package_id = computeFinalVerifierPackageIdV1(draft);
  const expected_ref = computeFinalVerifierPackageRefV1(draft);
  const idempotency_fingerprint = computeFinalVerifierPackageIdempotencyFingerprintV1(draft);
  const result = assertPackagePutResultV1(await store.putIfAbsentFinalVerifierPackageV1({ package_id, expected_ref, idempotency_fingerprint, draft }));
  if (result.status === "conflict") throw new Error("final_verifier_package_store_write_error");
  let raw: FinalVerifierClinicianFacingPackageV1;
  try {
    raw = await store.resolveFinalVerifierPackageV1(expected_ref);
  } catch {
    throw new Error("final_verifier_package_store_read_error");
  }
  if (raw === undefined || raw === null) throw new Error("final_verifier_package_store_read_error");
  let resolved: FinalVerifierClinicianFacingPackageV1;
  try {
    resolved = assertFinalVerifierClinicianFacingPackageV1(raw);
  } catch {
    throw new Error("final_verifier_package_store_integrity_error");
  }
  if (resolved.package_id !== package_id || resolved.package_ref !== expected_ref || resolved.idempotency_fingerprint !== idempotency_fingerprint
    || !sameValue(finalVerifierPackageSemanticDraftV1(resolved), draft)) throw new Error("final_verifier_package_store_integrity_error");
  return stableClone(resolved);
}

export async function buildFinalVerifierPackageV1(args: BuildFinalVerifierPackageArgsV1, options: FinalVerifierPackageBuilderOptionsV1): Promise<BuildFinalVerifierPackageResultV1> {
  const audit_id = options.audit ? finalVerifierAuditCorrelationId(options.audit, "pi_final_verifier.build_package") : undefined;
  const auditResult = audit_id ? { audit_id } : {};
  try { assertSafeFinalVerifierRef(args.final_verification_ref, "final_verification_ref"); }
  catch { return { execution_status: "blocked", reason_codes: [FINAL_VERIFIER_REF_REJECTION_REASON_CODE], ...auditResult }; }

  let rawArtifact: FinalVerificationArtifactV1;
  try { rawArtifact = await options.finalVerificationStore.resolveFinalVerificationArtifactV1(args.final_verification_ref); }
  catch {
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.build_package", stage: "final_verification_store_read", category: "final_verification_store_read_error", cause_class: "store_exception" });
    return { execution_status: "unavailable", reason_codes: ["final_verification_store_read_error"], ...auditResult };
  }
  if (rawArtifact === undefined || rawArtifact === null) {
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.build_package", stage: "final_verification_store_read", category: "final_verification_store_read_error", cause_class: "store_exception" });
    return { execution_status: "unavailable", reason_codes: ["final_verification_store_read_error"], ...auditResult };
  }

  let artifact: FinalVerificationArtifactV1;
  try {
    artifact = assertFinalVerificationArtifactV1(rawArtifact);
    if (artifact.final_verification_ref !== args.final_verification_ref || !sameValue(artifact.binding, args.binding)) throw new Error("artifact_binding");
    assertSafeFinalVerifierRefs(artifact.checked_refs as unknown as Record<string, unknown>, ["candidate_package_ref", "locked_snapshot_ref", "evidence_bundle_ref", "safety_review_ref", "safety_feedback_ref"]);
    finalVerificationArtifactSemanticDraftV1(artifact);
  } catch {
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.build_package", stage: "final_verification_store_integrity", category: "final_verification_store_integrity_error", cause_class: "integrity_failure" });
    return { execution_status: "blocked", reason_codes: ["final_verification_store_integrity_error"], ...auditResult };
  }

  if (artifact.execution_status !== "passed") {
    return {
      execution_status: artifact.execution_status,
      source_final_verification_ref: artifact.final_verification_ref,
      source_final_verification_digest: artifact.final_verification_digest,
      decision: artifact.decision,
      display_allowed: false,
      reason_codes: reasonCodes(artifact),
      ...auditResult,
    };
  }

  let disclaimer: FinalVerifierBilingualDisclaimerV1;
  try { disclaimer = options.disclaimer ?? DEFAULT_FINAL_VERIFIER_BILINGUAL_DISCLAIMER_V1; assertBilingualDisclaimer(disclaimer); }
  catch {
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.build_package", stage: "package_construction", category: "final_verifier_package_construction_error", cause_class: "construction_failure" });
    return { execution_status: "failed", reason_codes: ["final_verifier_package_construction_error"], ...auditResult };
  }

  const displayRequested = artifact.decision === "allow_display" || artifact.display_allowed === true || artifact.display_candidate_ids.length > 0;
  if (displayRequested) {
    try {
      assertAtomicSafetyUnlockReadyV1({
        artifact: { valid: artifact.execution_status === "passed" && artifact.decision === "allow_display"
          && artifact.display_allowed === true && artifact.display_candidate_ids.length > 0
          && sameValue(artifact.display_candidate_ids, [...artifact.display_candidate_ids].sort())
          && artifact.critical_safety_block === false && (artifact.reason_codes ?? []).length === 0 },
        proof: { valid: requiredProofsExplicitlyPassV1(artifact.check_results ?? []) },
        store: { artifact_store_ready: true, package_store_ready: typeof options.packageStore.putIfAbsentFinalVerifierPackageV1 === "function" && typeof options.packageStore.resolveFinalVerifierPackageV1 === "function" },
        ref: { valid: true },
        evidence: { valid: exactlyOnePassingCheck(artifact, "evidence_bundle_ref") && exactlyOnePassingCheck(artifact, "structured_action_indication_for_display") },
        site_policy: { valid: exactlyOnePassingCheck(artifact, "structured_action_indication_for_display") && !(artifact.reason_codes ?? []).some((code) => code.includes("site_policy")) },
      });
    } catch (error) {
      return {
        execution_status: "blocked",
        source_final_verification_ref: artifact.final_verification_ref,
        source_final_verification_digest: artifact.final_verification_digest,
        decision: artifact.decision,
        display_allowed: false,
        reason_codes: [atomicSafetyFailureCode(error)],
        ...auditResult,
      };
    }
  }

  const expectedCandidatePackageDigest = artifact.checked_refs.candidate_package_digest ?? artifact.source_candidate_package_digest;
  let lineageResolution: Awaited<ReturnType<CandidatePackageLineageResolverV1["resolveCandidatePackageLineageV1"]>>;
  try {
    lineageResolution = await options.candidatePackageLineageResolver.resolveCandidatePackageLineageV1({
      candidate_package_ref: artifact.checked_refs.candidate_package_ref,
      expected_candidate_package_digest: expectedCandidatePackageDigest,
    });
  } catch {
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.build_package", stage: "lineage_resolver", category: "final_verifier_lineage_resolver_error", cause_class: "resolver_exception" });
    return { execution_status: "unavailable", reason_codes: ["final_verifier_lineage_resolver_error"], ...auditResult };
  }
  if (!isLineageResolutionUsable(lineageResolution)) {
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.build_package", stage: "lineage_validation", category: "final_verifier_lineage_validation_error", cause_class: "invalid_trusted_response" });
    return { execution_status: "blocked", reason_codes: ["final_verifier_lineage_validation_error"], ...auditResult };
  }
  const candidatePackage = lineageResolution.package;
  if (lineageResolution.lineage.candidate_package_id !== candidatePackage.candidate_package_id
    || lineageResolution.lineage.candidate_package_digest !== candidatePackage.package_digest
    || candidatePackage.package_digest !== expectedCandidatePackageDigest
    || !sameValue(args.binding, candidatePackage.binding)) {
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.build_package", stage: "lineage_validation", category: "final_verifier_lineage_validation_error", cause_class: "invalid_trusted_response" });
    return { execution_status: "blocked", reason_codes: ["final_verifier_lineage_validation_error", "candidate_package_lineage_mismatch"], ...auditResult };
  }
  const sourceIdentity = sourceIdentityFor(candidatePackage);
  if (sourceIdentity.sourceId !== artifact.source_candidate_package_id || sourceIdentity.sourceDigest !== artifact.source_candidate_package_digest) {
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.build_package", stage: "lineage_validation", category: "final_verifier_lineage_validation_error", cause_class: "invalid_trusted_response" });
    return { execution_status: "blocked", reason_codes: ["final_verifier_lineage_validation_error", "candidate_package_lineage_mismatch"], ...auditResult };
  }

  const package_kind = packageKindFor(artifact, candidatePackage);
  const base = {
    schema_version: FINAL_VERIFIER_PACKAGE_CONTRACT_SCHEMA_VERSION_V1,
    package_kind,
    source_final_verification_ref: artifact.final_verification_ref,
    source_final_verification_digest: artifact.final_verification_digest,
    source_candidate_package_id: artifact.source_candidate_package_id,
    source_candidate_package_digest: artifact.source_candidate_package_digest,
    disclaimer,
    reason_codes: reasonCodes(artifact),
  } as const;

  let draft: FinalVerifierPackageSemanticDraftV1;
  try {
    switch (package_kind) {
      case "Recommendation":
        draft = { ...base, package_kind, recommendation_items: exactDisplayCandidates(artifact, candidatePackage).map((candidate) => ({
          candidate_id: candidate.candidate_id,
          action: stableClone(candidate.action),
          patient_evidence_refs: [...candidate.patient_evidence_refs],
          knowledge_evidence_refs: candidate.knowledge_supports.map((support) => support.evidence_ref),
        })) };
        break;
      case "HumanReview":
        draft = { ...base, package_kind, review_reason: humanReviewReasonFor(artifact) };
        break;
      case "NeedMoreInformation":
        draft = { ...base, package_kind, missing_information: candidatePackage.candidates.flatMap((candidate) => candidate.missing_information ?? []) };
        break;
      case "ConflictEvidence":
        draft = { ...base, package_kind, conflict_reason_codes: reasonCodes(artifact).filter((code) => /conflict/i.test(code)) };
        break;
      case "Abstention":
        draft = { ...base, package_kind, abstention_reason: candidatePackage.readiness_buckets.reference_only.length > 0 ? "reference_only" : "no_displayable_candidate" };
        break;
    }
  } catch (error) {
    await emitFinalVerifierAuditEventV1({ audit: options.audit, tool: "pi_final_verifier.build_package", stage: "package_construction", category: "final_verifier_package_construction_error", cause_class: "construction_failure" });
    const displayCandidateMismatch = error instanceof Error && error.message === "display_candidate_set_mismatch";
    return {
      execution_status: displayCandidateMismatch ? "blocked" : "failed",
      reason_codes: [displayCandidateMismatch ? error.message : "final_verifier_package_construction_error"],
      ...auditResult,
    };
  }

  let resolved: FinalVerifierClinicianFacingPackageV1;
  try {
    resolved = await persistPackageV1(draft, options.packageStore);
  } catch (error) {
    const code = error instanceof Error ? error.message : "final_verifier_package_store_write_error";
    let category: FinalVerifierStableErrorCategory;
    let stage: "package_store_read" | "package_store_integrity" | "package_store_write";
    let causeClass: "store_exception" | "integrity_failure";
    if (code === "final_verifier_package_store_integrity_error") {
      category = code;
      stage = "package_store_integrity";
      causeClass = "integrity_failure";
    } else if (code === "final_verifier_package_store_read_error") {
      category = code;
      stage = "package_store_read";
      causeClass = "store_exception";
    } else {
      category = "final_verifier_package_store_write_error";
      stage = "package_store_write";
      causeClass = "store_exception";
    }
    await emitFinalVerifierAuditEventV1({
      audit: options.audit,
      tool: "pi_final_verifier.build_package",
      stage,
      category,
      cause_class: causeClass,
    });
    return { execution_status: category === "final_verifier_package_store_integrity_error" ? "blocked" : "unavailable", reason_codes: [category], ...auditResult };
  }

  return {
    execution_status: "passed",
    package_ref: resolved.package_ref,
    package_digest: String(resolved.package_digest),
    package_kind: resolved.package_kind,
    source_final_verification_ref: resolved.source_final_verification_ref,
    source_final_verification_digest: String(resolved.source_final_verification_digest),
    decision: artifact.decision,
    display_allowed: resolved.package_kind === "Recommendation" && artifact.display_allowed,
    reason_codes: resolved.reason_codes,
    ...auditResult,
  };
}
