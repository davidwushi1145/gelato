import type { SafetyDecisionV1 } from "@gelato/schemas";

/**
 * Structured safety rule set consumed by the internal checks. Narrow, governed
 * registry only — there is no generic/unsafe code conversion here (plan §18 P1).
 */

export interface AllergyRuleV1 {
  /** Normalized medication code this rule governs. */
  readonly medication_code: string;
  /** Normalized allergen substance codes that contraindicate the medication. */
  readonly allergen_codes: readonly string[];
  readonly rule_ref: string;
}

export interface InteractionRuleV1 {
  readonly medication_code: string;
  /** Normalized codes of concomitant medications that interact. */
  readonly interacts_with: readonly string[];
  /** warn or block only — interactions never allow/require_review/abstain here. */
  readonly decision: Extract<SafetyDecisionV1, "warn" | "block">;
  readonly rule_ref: string;
}

export interface DoseRuleV1 {
  readonly medication_code: string;
  readonly min_dose?: number;
  readonly max_dose?: number;
  readonly unit: string;
  readonly rule_ref: string;
}

export interface BiomarkerPrerequisiteRuleV1 {
  /** Normalized action code (medication_code or test_code) the prerequisite gates. */
  readonly action_code: string;
  readonly required_biomarker_code: string;
  readonly required_status: string;
  readonly rule_ref: string;
}

/**
 * Organ-function-conditioned dosing rule. Organ function is read from the
 * snapshot observation channel (biomarkers) as a categorical status keyed by
 * `organ_function_code`; a matching impaired status drives the rule decision.
 */
export interface RenalHepaticDoseRuleV1 {
  readonly medication_code: string;
  readonly organ_function_code: string;
  readonly impaired_status: string;
  readonly decision: Extract<SafetyDecisionV1, "require_review" | "block">;
  readonly rule_ref: string;
}

/** Therapeutic-duplication rule: same drug already active or same governed class. */
export interface DuplicateTherapyRuleV1 {
  readonly medication_code: string;
  readonly class_code: string;
  readonly decision: Extract<SafetyDecisionV1, "warn" | "block">;
  readonly rule_ref: string;
}

/** High-alert medication flag (e.g., independent double-check required). */
export interface HighAlertMedicationRuleV1 {
  readonly medication_code: string;
  readonly decision: Extract<SafetyDecisionV1, "warn" | "require_review">;
  readonly rule_ref: string;
}

/**
 * Required baseline test before an action. The completed-test channel is the
 * snapshot observation list (biomarkers); a missing required test → require_review.
 */
export interface BaselineTestRequirementRuleV1 {
  /** Normalized action code (medication_code or procedure_code) the requirement gates. */
  readonly action_code: string;
  readonly required_test_code: string;
  readonly rule_ref: string;
}

/**
 * Regulatory / biomarker gate. Distinct from the prerequisite check: this blocks
 * on a KNOWN mismatch (observed biomarker present and contradicting the required
 * status), not merely on an unknown/unmet prerequisite.
 */
export interface RegulatoryGateRuleV1 {
  readonly action_code: string;
  readonly required_biomarker_code: string;
  readonly required_status: string;
  readonly rule_ref: string;
}

/** Redundant diagnostic test: the test already exists on file (observation channel). */
export interface DuplicateTestRuleV1 {
  readonly test_code: string;
  readonly rule_ref: string;
}

/** Contrast renal-risk rule for a contrast-bearing diagnostic test. */
export interface ContrastSafetyRuleV1 {
  readonly test_code: string;
  readonly renal_function_code: string;
  readonly impaired_status: string;
  readonly decision: Extract<SafetyDecisionV1, "require_review" | "block">;
  readonly rule_ref: string;
}

/** Sedation/anesthesia assessment requirement for a test or procedure. */
export interface SedationRiskRuleV1 {
  /** Normalized action code (test_code or procedure_code) that involves sedation. */
  readonly action_code: string;
  readonly rule_ref: string;
}

/** Peri-procedure anticoagulation rule: active anticoagulant + bleeding-risk procedure. */
export interface PeriProcedureAnticoagRuleV1 {
  readonly procedure_code: string;
  readonly anticoagulant_codes: readonly string[];
  readonly decision: Extract<SafetyDecisionV1, "warn" | "block">;
  readonly rule_ref: string;
}

export interface SafetyRuleSetV1 {
  readonly rule_set_id: string;
  readonly allergy_rules: readonly AllergyRuleV1[];
  readonly interaction_rules: readonly InteractionRuleV1[];
  readonly dose_rules: readonly DoseRuleV1[];
  readonly biomarker_rules: readonly BiomarkerPrerequisiteRuleV1[];
  readonly renal_hepatic_dose_rules: readonly RenalHepaticDoseRuleV1[];
  readonly duplicate_therapy_rules: readonly DuplicateTherapyRuleV1[];
  readonly high_alert_medication_rules: readonly HighAlertMedicationRuleV1[];
  readonly baseline_test_rules: readonly BaselineTestRequirementRuleV1[];
  readonly regulatory_gate_rules: readonly RegulatoryGateRuleV1[];
  readonly duplicate_test_rules: readonly DuplicateTestRuleV1[];
  readonly contrast_safety_rules: readonly ContrastSafetyRuleV1[];
  readonly sedation_risk_rules: readonly SedationRiskRuleV1[];
  readonly peri_procedure_anticoag_rules: readonly PeriProcedureAnticoagRuleV1[];
}

export interface SafetyRuleProviderV1 {
  getRuleSet: () => Promise<SafetyRuleSetV1> | SafetyRuleSetV1;
}
