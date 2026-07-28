import { INTERVENTION_CANDIDATE_PACKAGE_SCHEMA_VERSION, type CandidateIntervention, type CandidatePackage, type EvidenceBundleLike, type GuidelineMatchResult, type InterventionContextBuildResult, type InterventionObjective, type KnowledgeClaimView, type LockedSnapshotLike } from "../types.ts";
import { assertEvidenceBundleLike, assertGuidelineMatchResult, assertInterventionContextBuildResult, assertInterventionObjective, canonicalizeObjectiveForContext, claimCanDriveCandidate, collectPatientEvidenceRefs, collectPatientEvidenceRefsForClaim, objectivesEquivalent, requireLockedSnapshot, validateCandidatePackage } from "../policy/validators.ts";
import { defaultPlannerPolicySummary, NON_RECOMMENDATION_NOTICE } from "../policy/rules.ts";
import { matchGuidelines } from "../context/guideline-match.ts";
import { makeTrace, stableJsonHash } from "../trace.ts";

export interface GenerateCandidatesInput {
  snapshot: unknown;
  evidence_bundle?: EvidenceBundleLike;
  context: InterventionContextBuildResult;
  guideline_match?: GuidelineMatchResult;
  objective: InterventionObjective;
  region?: string;
  max_candidates?: number;
}

function assertContextForSnapshot(snapshot: LockedSnapshotLike, context: InterventionContextBuildResult, objective: InterventionObjective, region?: string, guidelineMatch?: GuidelineMatchResult): void {
  if (context.patient_id !== snapshot.patient_id || context.snapshot_id !== snapshot.snapshot_id || context.state_version !== snapshot.state_version) throw new Error("context_snapshot_mismatch");
  if (!objectivesEquivalent(context.query, canonicalizeObjectiveForContext(objective, region))) throw new Error("context_objective_mismatch");
  if (guidelineMatch && (guidelineMatch.patient_id !== snapshot.patient_id || guidelineMatch.snapshot_id !== snapshot.snapshot_id || guidelineMatch.context_id !== context.context_id)) throw new Error("guideline_match_context_mismatch");
}

function matchComparable(result: GuidelineMatchResult): unknown {
  return {
    context_id: result.context_id,
    patient_id: result.patient_id,
    snapshot_id: result.snapshot_id,
    matches: result.matches,
    conflicts: result.conflicts,
    missing_prerequisites: result.missing_prerequisites,
  };
}

function guidelineMatchesEquivalent(left: GuidelineMatchResult, right: GuidelineMatchResult): boolean {
  return stableJsonHash(matchComparable(left), 24) === stableJsonHash(matchComparable(right), 24);
}

function coverage(candidates: CandidateIntervention[]): CandidatePackage["coverage"] {
  return {
    clinical_candidate_count: candidates.filter((c) => c.candidate_type === "clinical_candidate").length,
    missing_information_count: candidates.filter((c) => c.candidate_type === "missing_information").length,
    reference_only_count: candidates.filter((c) => c.candidate_type === "reference_only").length,
    abstain_count: candidates.filter((c) => c.candidate_type === "abstain").length,
  };
}

function firstPatientRefs(snapshot: LockedSnapshotLike): string[] {
  return collectPatientEvidenceRefs(snapshot).map((ref) => ref.evidence_id).filter(Boolean).slice(0, 8);
}

function patientRefsForClaim(snapshot: LockedSnapshotLike, claim: KnowledgeClaimView): string[] {
  return collectPatientEvidenceRefsForClaim(snapshot, claim).map((ref) => ref.evidence_id).filter(Boolean).slice(0, 8);
}

function biomarkerRequirements(claim: KnowledgeClaimView): string[] {
  return Object.entries(claim.biomarkers_required ?? {}).map(([key, value]) => `${key}=${value}`);
}

function claimById(context: InterventionContextBuildResult): Map<string, KnowledgeClaimView> {
  return new Map([...context.claims, ...context.label_claims, ...context.regulatory_gates, ...context.literature].map((claim) => [claim.claim_id, claim]));
}

function makeClinicalCandidate(context: InterventionContextBuildResult, match: GuidelineMatchResult["matches"][number], patientRefs: string[]): CandidateIntervention {
  return {
    candidate_id: `cand:${stableJsonHash({ package: context.context_id, match_id: match.match_id }, 12)}`,
    candidate_type: "clinical_candidate",
    intervention: match.intervention,
    rationale: `${match.source} structured ${match.evidence_role} support matches the locked patient-state objective; downstream safety review remains required.`,
    support_level: match.support_level,
    evidence_role: match.evidence_role,
    patient_evidence_refs: patientRefs,
    knowledge_evidence_refs: match.knowledge_evidence_refs,
    matched_claim_ids: [match.claim_id],
    missing_information: [],
    warnings: [],
    requires_safety_review: true,
    human_review_required: true,
    reference_only: false,
    safety_questions: ["Confirm contraindications, organ function, drug interactions, and local formulary before any care decision."],
  };
}

function makeReferenceCandidate(context: InterventionContextBuildResult, claim: KnowledgeClaimView, patientRefs: string[]): CandidateIntervention {
  return {
    candidate_id: `ref:${stableJsonHash({ context: context.context_id, claim_id: claim.claim_id }, 12)}`,
    candidate_type: "reference_only",
    intervention: claim.intervention,
    rationale: `${claim.source} literature signal is reference material only and cannot drive guideline-supported care planning in MVP0.`,
    support_level: "reference_only",
    evidence_role: claim.evidence_role,
    patient_evidence_refs: patientRefs,
    knowledge_evidence_refs: claim.evidence_refs.map((ref) => ref.knowledge_ref_id),
    matched_claim_ids: [claim.claim_id],
    missing_information: [],
    warnings: ["Reference-only evidence requires physician review and downstream safety review."],
    requires_safety_review: true,
    human_review_required: true,
    reference_only: true,
    non_recommendation_notice: NON_RECOMMENDATION_NOTICE,
    safety_questions: ["Determine whether this investigational/reference-only material is appropriate for discussion outside automated planning."],
  };
}

function makeMissingInformation(context: InterventionContextBuildResult, code: string, message: string, needed: string[]): CandidateIntervention {
  return {
    candidate_id: `missing:${stableJsonHash({ context: context.context_id, code, message, needed }, 12)}`,
    candidate_type: "missing_information",
    rationale: message,
    support_level: "missing_prerequisite",
    patient_evidence_refs: [],
    knowledge_evidence_refs: [],
    matched_claim_ids: [],
    missing_information: needed.length > 0 ? needed : [message],
    warnings: ["Candidate generation paused until missing structured information is supplied."],
    requires_safety_review: true,
    human_review_required: true,
    reference_only: false,
    safety_questions: [],
  };
}

function makeAbstention(context: InterventionContextBuildResult, reason: string): CandidateIntervention {
  return {
    candidate_id: `abstain:${stableJsonHash({ context: context.context_id, reason }, 12)}`,
    candidate_type: "abstain",
    rationale: reason,
    support_level: "abstain",
    patient_evidence_refs: [],
    knowledge_evidence_refs: [],
    matched_claim_ids: [],
    missing_information: [reason],
    warnings: ["No usable structured knowledge was available; manual clinical review required."],
    requires_safety_review: true,
    human_review_required: true,
    reference_only: false,
    safety_questions: [],
  };
}

export function generateInterventionCandidates(input: GenerateCandidatesInput): CandidatePackage {
  const snapshot = requireLockedSnapshot(input.snapshot);
  const context = assertInterventionContextBuildResult(input.context);
  const objective = assertInterventionObjective(input.objective);
  const canonicalObjective = canonicalizeObjectiveForContext(objective, input.region);
  assertContextForSnapshot(snapshot, context, objective, input.region);
  const suppliedGuidelineMatch = input.guideline_match ? assertGuidelineMatchResult(input.guideline_match) : undefined;
  const guidelineMatch = matchGuidelines({ snapshot, context, objective, region: input.region });
  const evidenceBundle = assertEvidenceBundleLike(input.evidence_bundle);
  if (suppliedGuidelineMatch) assertContextForSnapshot(snapshot, context, objective, input.region, suppliedGuidelineMatch);
  const patientRefs = firstPatientRefs(snapshot);
  const clinicalCandidates: CandidateIntervention[] = [];
  const deferralCandidates: CandidateIntervention[] = [];
  const referenceCandidates: CandidateIntervention[] = [];
  const warnings = [...context.warnings, ...(evidenceBundle?.warnings ?? [])];
  if (suppliedGuidelineMatch && !guidelineMatchesEquivalent(suppliedGuidelineMatch, guidelineMatch)) {
    warnings.push("Supplied guideline_match did not match canonical objective/context matching and was ignored; non-canonical matches cannot drive clinical candidates.");
  }
  const max = input.max_candidates ?? 20;

  for (const missing of guidelineMatch?.missing_prerequisites ?? []) {
    deferralCandidates.push(makeMissingInformation(context, missing.code, missing.message, missing.needed_to_resolve ?? []));
  }
  for (const missing of context.missing_context ?? []) {
    if (missing.code === "no_usable_structured_context" || missing.code === "stale_or_withdrawn_context") {
      deferralCandidates.push(makeAbstention(context, missing.message));
    } else {
      deferralCandidates.push(makeMissingInformation(context, missing.code, missing.message, missing.needed_to_resolve ?? []));
    }
  }

  const lookup = claimById(context);
  for (const match of guidelineMatch?.matches ?? []) {
    const sourceClaim = lookup.get(match.claim_id);
    if (!sourceClaim) {
      warnings.push(`Guideline match ${match.match_id} was ignored because claim ${match.claim_id} is absent from context.`);
      continue;
    }
    if (typeof sourceClaim.intervention !== "string" || sourceClaim.intervention.trim().length === 0) {
      const message = `Guideline match ${match.match_id} was ignored because claim ${match.claim_id} is missing intervention text.`;
      warnings.push(message);
      deferralCandidates.push(makeMissingInformation(context, "missing_intervention", message, ["structured intervention text"]));
      continue;
    }
    if (!claimCanDriveCandidate(sourceClaim)) {
      warnings.push(`Guideline match ${match.match_id} was ignored because claim ${match.claim_id} cannot drive clinical candidates.`);
      continue;
    }
    if (match.evidence_role !== sourceClaim.evidence_role || match.support_level !== sourceClaim.support_level) {
      warnings.push(`Guideline match ${match.match_id} was ignored because evidence role/support did not match source claim ${match.claim_id}.`);
      continue;
    }
    const trustedKnowledgeRefs = match.knowledge_evidence_refs.filter((ref) => sourceClaim.evidence_refs.some((sourceRef) => sourceRef.knowledge_ref_id === ref));
    if (trustedKnowledgeRefs.length === 0 || trustedKnowledgeRefs.length !== match.knowledge_evidence_refs.length) {
      warnings.push(`Guideline match ${match.match_id} was ignored because knowledge refs did not match source claim ${match.claim_id}.`);
      continue;
    }
    const patientRefsForSource = patientRefsForClaim(snapshot, sourceClaim);
    if (patientRefsForSource.length === 0) {
      const requirements = biomarkerRequirements(sourceClaim);
      const message = requirements.length > 0
        ? `No supporting patient evidence found for ${requirements.join(", ")} required by ${sourceClaim.claim_id}.`
        : `No supporting patient evidence found for ${sourceClaim.claim_id}.`;
      warnings.push(message);
      deferralCandidates.push(makeMissingInformation(context, "missing_patient_evidence", message, requirements.length > 0 ? requirements : ["supporting patient evidence"]));
      continue;
    }
    clinicalCandidates.push(makeClinicalCandidate(context, {
      ...match,
      intervention: sourceClaim.intervention,
      evidence_role: sourceClaim.evidence_role,
      support_level: sourceClaim.support_level,
      source: sourceClaim.source,
      version: sourceClaim.version,
      knowledge_evidence_refs: trustedKnowledgeRefs,
    }, patientRefsForSource));
  }

  if ((guidelineMatch?.matches.length ?? 0) === 0) {
    for (const claim of context.literature ?? []) {
      if (claim.validity === "current") referenceCandidates.push(makeReferenceCandidate(context, claim, patientRefs));
    }
  }

  const candidates = [...clinicalCandidates, ...deferralCandidates, ...referenceCandidates];
  if (candidates.length === 0) {
    candidates.push(makeAbstention(context, "No usable structured guideline, label, regulatory, or reference-only context was available for candidate generation."));
  }

  const limited = candidates.slice(0, max);
  const pkg: CandidatePackage = {
    schema_version: INTERVENTION_CANDIDATE_PACKAGE_SCHEMA_VERSION,
    package_id: `cpkg:${stableJsonHash({ snapshot_id: snapshot.snapshot_id, context_id: context.context_id, objective: canonicalObjective, candidates: limited }, 12)}`,
    patient_id: snapshot.patient_id,
    snapshot_id: snapshot.snapshot_id,
    state_version: snapshot.state_version,
    context_id: context.context_id,
    match_result_id: guidelineMatch?.match_result_id,
    objective: canonicalObjective,
    candidates: limited,
    coverage: coverage(limited),
    policy_summary: defaultPlannerPolicySummary(),
    trace: makeTrace("intervention_candidates_generate", "passed", (guidelineMatch?.matches.length ?? 0) + context.literature.length + context.missing_context.length, limited.length, warnings, [], { context_id: context.context_id, objective: canonicalObjective }),
    warnings,
  };
  const violations = validateCandidatePackage(pkg);
  if (violations.length > 0) throw new Error(`candidate_package_validation_failed: ${violations.join("; ")}`);
  return pkg;
}
