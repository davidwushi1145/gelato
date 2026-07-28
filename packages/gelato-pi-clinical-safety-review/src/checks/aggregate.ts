import type { CandidatePackageV1, InterventionActionV1, PlannerCandidateV1 } from "@gelato/schemas";
import { makeSafetyCheckResult, type SafetyCheckFindingV1, type SafetyCheckResultV1 } from "../contracts/safety-check-result.ts";
import type { SafetySnapshotViewV1 } from "../context/safety-review-input.ts";
import type { SafetyRuleSetV1 } from "../rules/rule-provider.ts";
import { aggregateCandidateDecision, type CandidateAggregateV1 } from "../policy/decision-lattice.ts";
import { checkBiomarkerPrerequisite } from "./biomarker-prerequisite.ts";
import { checkDoseRange } from "./dose-range.ts";
import { checkDrugAllergy } from "./drug-allergy.ts";
import { checkDrugInteraction } from "./drug-interaction.ts";
import { normalizeMedicationOrder } from "./normalize-order.ts";
import { checkRenalHepaticDose } from "./renal-hepatic-dose.ts";
import { checkDuplicateTherapy } from "./duplicate-therapy.ts";
import { checkHighAlertMedication } from "./high-alert-medication.ts";
import { checkBaselineTestRequirement } from "./baseline-test-requirement.ts";
import { checkRegulatoryGate } from "./regulatory-gate.ts";
import { checkDuplicateTest } from "./duplicate-test.ts";
import { checkContrastSafety } from "./contrast-safety.ts";
import { checkSedationRisk } from "./sedation-risk.ts";
import { checkPeriProcedureAnticoag } from "./peri-procedure-anticoag.ts";

export interface CandidateEvaluationV1 {
  readonly aggregates: readonly CandidateAggregateV1[];
  readonly checkResults: readonly SafetyCheckResultV1[];
}

function isActionable(candidate: PlannerCandidateV1): candidate is PlannerCandidateV1 & { action: InterventionActionV1 } {
  return candidate.candidate_category === "ready_for_safety_review" && candidate.action !== undefined;
}

export function deriveActionableCandidateIds(candidatePackage: CandidatePackageV1): readonly string[] {
  return candidatePackage.candidates
    .filter(isActionable)
    .map((candidate) => candidate.candidate_id);
}

function runChecksForCandidate(
  candidate: PlannerCandidateV1 & { action: InterventionActionV1 },
  snapshotView: SafetySnapshotViewV1,
  ruleSet: SafetyRuleSetV1,
): SafetyCheckFindingV1[] {
  const action = candidate.action;
  const id = candidate.candidate_id;
  const findings: (SafetyCheckFindingV1 | undefined)[] = [];
  if (action.kind === "medication") {
    const med = normalizeMedicationOrder(action).medication_code;
    findings.push(
      checkDrugAllergy(id, med, snapshotView, ruleSet),
      checkDrugInteraction(id, med, snapshotView, ruleSet),
      checkDoseRange(id, med, snapshotView, ruleSet),
      checkRenalHepaticDose(id, med, snapshotView, ruleSet),
      checkDuplicateTherapy(id, med, snapshotView, ruleSet),
      checkHighAlertMedication(id, med, snapshotView, ruleSet),
      checkBaselineTestRequirement(id, med, snapshotView, ruleSet),
      checkBiomarkerPrerequisite(id, med, snapshotView, ruleSet),
      checkRegulatoryGate(id, med, snapshotView, ruleSet),
    );
  } else if (action.kind === "diagnostic_test") {
    findings.push(
      checkBiomarkerPrerequisite(id, action.test_code, snapshotView, ruleSet),
      checkDuplicateTest(id, action.test_code, snapshotView, ruleSet),
      checkContrastSafety(id, action.test_code, snapshotView, ruleSet),
      checkSedationRisk(id, action.test_code, snapshotView, ruleSet),
    );
  } else {
    // procedure
    findings.push(
      checkPeriProcedureAnticoag(id, action.procedure_code, snapshotView, ruleSet),
      checkSedationRisk(id, action.procedure_code, snapshotView, ruleSet),
      checkBaselineTestRequirement(id, action.procedure_code, snapshotView, ruleSet),
    );
  }
  return findings.filter((finding): finding is SafetyCheckFindingV1 => finding !== undefined);
}

/**
 * Evaluate every actionable (ready_for_safety_review) candidate. Non-actionable
 * candidates (blocked_by_missing_information / reference_only / abstain) receive
 * no decision so the planner preserves them unchanged.
 */
export function evaluateCandidates(
  candidatePackage: CandidatePackageV1,
  snapshotView: SafetySnapshotViewV1,
  ruleSet: SafetyRuleSetV1,
): CandidateEvaluationV1 {
  const aggregates: CandidateAggregateV1[] = [];
  const checkResults: SafetyCheckResultV1[] = [];
  for (const candidate of candidatePackage.candidates) {
    if (!isActionable(candidate)) continue;
    const findings = runChecksForCandidate(candidate, snapshotView, ruleSet);
    for (const finding of findings) checkResults.push(makeSafetyCheckResult(finding));
    aggregates.push(aggregateCandidateDecision(candidate.candidate_id, findings));
  }
  return { aggregates, checkResults };
}
