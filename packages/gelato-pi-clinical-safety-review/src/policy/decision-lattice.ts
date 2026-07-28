import { aggregateSafetyFeedbackDecisionsV1, type SafetyCandidateDecisionV1, type SafetyDecisionV1, type SafetySeverityV1 } from "@gelato/schemas";
import type { SafetyCheckFindingV1 } from "../contracts/safety-check-result.ts";

const SEVERITY_ORDER: Record<SafetySeverityV1, number> = { low: 0, medium: 1, high: 2, critical: 3 };

export function maxSeverity(left: SafetySeverityV1, right: SafetySeverityV1): SafetySeverityV1 {
  return SEVERITY_ORDER[left] >= SEVERITY_ORDER[right] ? left : right;
}

function severityOf(findings: readonly SafetyCheckFindingV1[]): SafetySeverityV1 {
  return findings.reduce<SafetySeverityV1>((acc, finding) => maxSeverity(acc, finding.severity), "low");
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}

export interface CandidateAggregateV1 {
  readonly candidate_id: string;
  readonly decision: SafetyDecisionV1;
  readonly severity: SafetySeverityV1;
  readonly findings: readonly SafetyCheckFindingV1[];
  readonly dto: SafetyCandidateDecisionV1;
}

/**
 * Per-candidate decision from its check findings (plan §7 / requirement F):
 * block > require_review > warn > allow; severity = max of the contributing findings.
 * Maps to the EXACT SafetyCandidateDecisionV1 — warn/require_review carry
 * added_safety_questions / requested_information; block/allow carry reason_codes
 * only; never suggested_revision / action (R6: empty optionals are OMITTED).
 */
export function aggregateCandidateDecision(candidateId: string, findings: readonly SafetyCheckFindingV1[]): CandidateAggregateV1 {
  const blocks = findings.filter((finding) => finding.decision === "block");
  const reviews = findings.filter((finding) => finding.decision === "require_review");
  const warns = findings.filter((finding) => finding.decision === "warn");

  let decision: SafetyDecisionV1;
  let contributing: readonly SafetyCheckFindingV1[];
  if (blocks.length > 0) { decision = "block"; contributing = blocks; }
  else if (reviews.length > 0) { decision = "require_review"; contributing = reviews; }
  else if (warns.length > 0) { decision = "warn"; contributing = warns; }
  else { decision = "allow"; contributing = []; }

  const severity = decision === "allow" ? "low" : severityOf(contributing);
  const reasonCodes = decision === "allow"
    ? ["no_safety_findings"]
    : uniqueStrings(contributing.flatMap((finding) => finding.reason_codes));
  const addedQuestions = uniqueStrings(contributing.flatMap((finding) => finding.added_safety_questions ?? []));
  const requestedInformation = uniqueStrings(contributing.flatMap((finding) => finding.requested_information ?? []));
  const addedSafetyQuestions = (decision === "warn" || decision === "require_review") && addedQuestions.length > 0
    ? { added_safety_questions: addedQuestions }
    : {};
  const requestedInformationField = decision === "require_review" && requestedInformation.length > 0
    ? { requested_information: requestedInformation }
    : {};

  const dto: SafetyCandidateDecisionV1 = {
    candidate_id: candidateId,
    decision,
    severity,
    reason_codes: reasonCodes,
    ...addedSafetyQuestions,
    ...requestedInformationField,
  };

  return { candidate_id: candidateId, decision, severity, findings, dto };
}

export interface ReviewAggregateV1 {
  readonly decision: SafetyDecisionV1;
  readonly severity: SafetySeverityV1;
  readonly terminate: boolean;
}

/**
 * Review-level rollup (requirement F): critical block → block + terminate;
 * any block → block; any require_review → require_review; any warn → warn;
 * all allow → allow; no actionable candidate → abstain.
 */
export function aggregateReviewDecision(candidates: readonly CandidateAggregateV1[]): ReviewAggregateV1 {
  const aggregate = aggregateSafetyFeedbackDecisionsV1(candidates.map((candidate) => candidate.dto));
  return {
    ...aggregate,
    terminate: aggregate.decision === "block" && aggregate.severity === "critical",
  };
}
