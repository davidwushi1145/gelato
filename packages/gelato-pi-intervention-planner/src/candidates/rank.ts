import type { CandidateIntervention, CandidateRankBucket, CandidatePackage, RankResult, RankedCandidate } from "../types.ts";
import { makeTrace, stableJsonHash } from "../trace.ts";
import { assertCandidatePackage, assertReferenceOnlyLanguage } from "../policy/validators.ts";

export interface RankInterventionContextInput {
  candidate_package: CandidatePackage;
}

function bucketFor(candidate: CandidateIntervention): CandidateRankBucket {
  if (candidate.candidate_type === "clinical_candidate" && (candidate.support_level === "guideline_supported" || candidate.support_level === "label_supported" || candidate.support_level === "regulatory_supported")) return "guideline_or_label_supported";
  if (candidate.candidate_type === "missing_information") return "needs_missing_information";
  if (candidate.reference_only || candidate.candidate_type === "reference_only") return "reference_only_physician_review";
  return "abstain";
}

function scoreFor(candidate: CandidateIntervention, bucket: CandidateRankBucket): number {
  if (bucket === "guideline_or_label_supported") {
    if (candidate.support_level === "guideline_supported") return 100;
    if (candidate.support_level === "label_supported") return 96;
    if (candidate.support_level === "regulatory_supported") return 92;
    return 90;
  }
  if (bucket === "needs_missing_information") return 60;
  if (bucket === "reference_only_physician_review") return 30;
  return 0;
}

function withRank(candidate: CandidateIntervention, bucket: CandidateRankBucket, score: number): RankedCandidate {
  return {
    candidate_id: candidate.candidate_id,
    candidate_type: candidate.candidate_type,
    intervention: candidate.intervention,
    rationale: candidate.rationale,
    support_level: candidate.support_level,
    evidence_role: candidate.evidence_role,
    patient_evidence_refs: candidate.patient_evidence_refs,
    knowledge_evidence_refs: candidate.knowledge_evidence_refs,
    matched_claim_ids: candidate.matched_claim_ids,
    missing_information: candidate.missing_information,
    warnings: candidate.warnings,
    requires_safety_review: candidate.requires_safety_review,
    human_review_required: candidate.human_review_required,
    reference_only: candidate.reference_only,
    non_recommendation_notice: candidate.non_recommendation_notice,
    safety_questions: candidate.safety_questions,
    rank_bucket: bucket,
    rank_score: score,
  };
}

export function rankInterventionContext(input: RankInterventionContextInput): RankResult {
  const candidatePackage = assertCandidatePackage(input.candidate_package);
  const ranked = candidatePackage.candidates.map((candidate): RankedCandidate => {
    assertReferenceOnlyLanguage(candidate);
    const bucket = bucketFor(candidate);
    const score = scoreFor(candidate, bucket);
    return withRank(candidate, bucket, score);
  }).sort((a, b) => b.rank_score - a.rank_score || a.candidate_id.localeCompare(b.candidate_id));
  const rank_trace = ranked.map((candidate) => ({
    candidate_id: candidate.candidate_id,
    bucket: candidate.rank_bucket,
    score: candidate.rank_score,
    reasons: [
      candidate.support_level,
      candidate.reference_only ? "reference-only physician review required" : "candidate-only downstream safety review required",
    ],
  }));
  return {
    rank_result_id: `rank:${stableJsonHash({ package_id: candidatePackage.package_id, rank_trace }, 12)}`,
    input_package_id: candidatePackage.package_id,
    patient_id: candidatePackage.patient_id,
    snapshot_id: candidatePackage.snapshot_id,
    ranked_candidates: ranked,
    rank_trace,
    warnings: candidatePackage.warnings,
    trace: makeTrace("intervention_context_rank", "passed", candidatePackage.candidates.length, ranked.length, candidatePackage.warnings, [], { package_id: candidatePackage.package_id, rank_trace }),
  };
}
