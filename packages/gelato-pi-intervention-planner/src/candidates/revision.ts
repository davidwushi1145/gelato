import { INTERVENTION_CANDIDATE_PACKAGE_SCHEMA_VERSION, type CandidateIntervention, type CandidatePackage, type RevisionResult, type SafetyFeedbackItem } from "../types.ts";
import { defaultPlannerPolicySummary } from "../policy/rules.ts";
import { assertCandidatePackage, assertSafetyFeedbackItems, validateCandidatePackage } from "../policy/validators.ts";
import { makeTrace, stableJsonHash } from "../trace.ts";

export interface ReviseFromSafetyInput {
  candidate_package: CandidatePackage;
  safety_feedback: SafetyFeedbackItem[];
}

function clonePackage(pkg: CandidatePackage): CandidatePackage {
  return structuredClone(pkg);
}

function recalcCoverage(candidates: CandidateIntervention[]): CandidatePackage["coverage"] {
  return {
    clinical_candidate_count: candidates.filter((c) => c.candidate_type === "clinical_candidate").length,
    missing_information_count: candidates.filter((c) => c.candidate_type === "missing_information").length,
    reference_only_count: candidates.filter((c) => c.candidate_type === "reference_only").length,
    abstain_count: candidates.filter((c) => c.candidate_type === "abstain").length,
  };
}

function abstainFromFeedback(pkg: CandidatePackage, feedback: SafetyFeedbackItem, target?: CandidateIntervention): CandidateIntervention {
  const message = `Safety feedback ${feedback.feedback_id} blocks automated candidate use: ${feedback.message}`;
  return {
    candidate_id: `safety-abstain:${stableJsonHash({ package_id: pkg.package_id, feedback_id: feedback.feedback_id, target: target?.candidate_id }, 12)}`,
    candidate_type: "abstain",
    intervention: target?.intervention,
    rationale: message,
    support_level: "abstain",
    evidence_role: target?.evidence_role,
    patient_evidence_refs: [],
    knowledge_evidence_refs: [],
    matched_claim_ids: target?.matched_claim_ids ?? [],
    missing_information: [message],
    warnings: ["Critical safety feedback supplied by orchestrator; candidate downgraded to abstention."],
    requires_safety_review: true,
    human_review_required: true,
    reference_only: false,
    safety_questions: [message],
  };
}

function missingInfoFromFeedback(pkg: CandidatePackage, feedback: SafetyFeedbackItem, target?: CandidateIntervention): CandidateIntervention {
  const message = `Safety feedback ${feedback.feedback_id} requires more information: ${feedback.message}`;
  return {
    candidate_id: `safety-missing:${stableJsonHash({ package_id: pkg.package_id, feedback_id: feedback.feedback_id, target: target?.candidate_id }, 12)}`,
    candidate_type: "missing_information",
    intervention: target?.intervention,
    rationale: message,
    support_level: "missing_prerequisite",
    evidence_role: target?.evidence_role,
    patient_evidence_refs: [],
    knowledge_evidence_refs: [],
    matched_claim_ids: target?.matched_claim_ids ?? [],
    missing_information: [message],
    warnings: ["Safety feedback requires missing-information resolution before downstream review."],
    requires_safety_review: true,
    human_review_required: true,
    reference_only: false,
    safety_questions: [message],
  };
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function cloneCandidateForRevision(candidate: CandidateIntervention): CandidateIntervention {
  const cloned: CandidateIntervention = {
    candidate_id: candidate.candidate_id,
    candidate_type: candidate.candidate_type,
    intervention: candidate.intervention,
    rationale: candidate.rationale,
    support_level: candidate.support_level,
    evidence_role: candidate.evidence_role,
    patient_evidence_refs: [...candidate.patient_evidence_refs],
    knowledge_evidence_refs: [...candidate.knowledge_evidence_refs],
    matched_claim_ids: [...candidate.matched_claim_ids],
    missing_information: [...candidate.missing_information],
    warnings: [...candidate.warnings],
    requires_safety_review: candidate.requires_safety_review,
    human_review_required: candidate.human_review_required,
    reference_only: candidate.reference_only,
    non_recommendation_notice: candidate.non_recommendation_notice,
    safety_questions: [...(candidate.safety_questions ?? [])],
  };
  if (candidate.rank_bucket) cloned.rank_bucket = candidate.rank_bucket;
  if (candidate.rank_score !== undefined) cloned.rank_score = candidate.rank_score;
  return cloned;
}

export function reviseInterventionCandidatesFromSafety(input: ReviseFromSafetyInput): RevisionResult {
  const source = assertCandidatePackage(input.candidate_package);
  const safetyFeedback = assertSafetyFeedbackItems(input.safety_feedback);
  const revised = clonePackage(source);
  let candidates: CandidateIntervention[] = revised.candidates.map(cloneCandidateForRevision);
  const actions: RevisionResult["revision_actions"] = [];
  const warnings = [...revised.warnings];

  for (const feedback of safetyFeedback) {
    const targetIndexes = feedback.candidate_id
      ? candidates.flatMap((candidate, index) => candidate.candidate_id === feedback.candidate_id ? [index] : [])
      : candidates.map((_candidate, index) => index);
    if (feedback.severity === "critical_block") {
      if (targetIndexes.length === 0) {
        candidates.push(abstainFromFeedback(source, feedback));
        actions.push({ feedback_id: feedback.feedback_id, candidate_id: feedback.candidate_id, action: "abstain", reason: feedback.message });
        continue;
      }
      const replacements = new Map<number, CandidateIntervention>();
      for (const index of targetIndexes) {
        replacements.set(index, abstainFromFeedback(source, feedback, candidates[index]));
        actions.push({ feedback_id: feedback.feedback_id, candidate_id: candidates[index].candidate_id, action: feedback.action ?? "abstain", reason: feedback.message });
      }
      candidates = candidates.map((candidate, index) => replacements.get(index) ?? candidate);
    } else if (feedback.severity === "warning") {
      if (targetIndexes.length === 0 || feedback.action === "request_information") {
        candidates.push(missingInfoFromFeedback(source, feedback, targetIndexes.length > 0 ? candidates[targetIndexes[0]] : undefined));
        actions.push({ feedback_id: feedback.feedback_id, candidate_id: feedback.candidate_id, action: "request_information", reason: feedback.message });
      } else {
        for (const index of targetIndexes) {
          candidates[index].safety_questions = unique([...(candidates[index].safety_questions ?? []), feedback.message]);
          candidates[index].warnings = unique([...candidates[index].warnings, `Safety warning ${feedback.feedback_id}: ${feedback.message}`]);
          actions.push({ feedback_id: feedback.feedback_id, candidate_id: candidates[index].candidate_id, action: "add_safety_question", reason: feedback.message });
        }
      }
    } else {
      warnings.push(`Safety feedback ${feedback.feedback_id} recorded as informational.`);
      actions.push({ feedback_id: feedback.feedback_id, candidate_id: feedback.candidate_id, action: "record_info", reason: feedback.message });
    }
  }

  if (candidates.length === 0) candidates = [abstainFromFeedback(source, { feedback_id: "empty-after-safety", severity: "critical_block", message: "All candidates were removed by safety feedback." })];
  revised.schema_version = INTERVENTION_CANDIDATE_PACKAGE_SCHEMA_VERSION;
  revised.package_id = `cpkg-rev:${stableJsonHash({ source: source.package_id, feedback: safetyFeedback, candidates }, 12)}`;
  revised.candidates = candidates;
  revised.coverage = recalcCoverage(candidates);
  revised.policy_summary = defaultPlannerPolicySummary();
  revised.trace = makeTrace("intervention_revision_from_safety", "passed", safetyFeedback.length, candidates.length, warnings, [], { source: source.package_id, feedback: safetyFeedback });
  revised.warnings = warnings;
  const violations = validateCandidatePackage(revised);
  if (violations.length > 0) throw new Error(`revised_candidate_package_validation_failed: ${violations.join("; ")}`);

  return {
    revision_id: `rev:${stableJsonHash({ source: source.package_id, revised: revised.package_id, actions }, 12)}`,
    source_package_id: source.package_id,
    package_id: revised.package_id,
    patient_id: revised.patient_id,
    snapshot_id: revised.snapshot_id,
    revised_package: revised,
    safety_feedback_refs: unique(safetyFeedback.flatMap((feedback) => [feedback.feedback_id, ...(feedback.refs ?? [])])),
    revision_actions: actions,
    warnings,
    trace: revised.trace,
  };
}
