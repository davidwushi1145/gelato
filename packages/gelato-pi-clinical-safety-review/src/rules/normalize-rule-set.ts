import { normalizeCategoricalStatus, normalizeMedicationCode } from "../checks/normalize-medication.ts";
import type { SafetyRuleSetV1 } from "./rule-provider.ts";

const norm = normalizeMedicationCode;
const status = normalizeCategoricalStatus;

const WARN_BLOCK = ["warn", "block"] as const;
const REVIEW_BLOCK = ["require_review", "block"] as const;
const WARN_REVIEW = ["warn", "require_review"] as const;

function normalizeDecision<T extends string>(decision: unknown, allowed: readonly T[], context: string): T {
  if (typeof decision !== "string") throw new Error(`rule_decision_invalid:${context}`);
  const normalized = decision.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!allowed.includes(normalized as T)) throw new Error(`rule_decision_invalid:${context}:${normalized}`);
  return normalized as T;
}

/**
 * Normalize every rule-side code, categorical status, and decision ONCE where the
 * rule set enters evaluation. The "Normalized" doc comments in rule-provider.ts
 * are not enforced at runtime, so an injected provider carrying mixed-case codes
 * (e.g. `RxNorm:Aspirin`, `Allergen:Penicillin`, `Organ:Renal_Function`) would
 * silently never match the normalized lowercase snapshot view — a fail-open on
 * allergy / interaction / organ-function / contrast rules and a false-positive
 * review on biomarker / baseline-test rules. Decisions are normalized/validated
 * here too so malformed provider output cannot downgrade a governed block to a
 * warn/allow path.
 */
export function normalizeSafetyRuleSet(ruleSet: SafetyRuleSetV1): SafetyRuleSetV1 {
  return {
    rule_set_id: ruleSet.rule_set_id,
    allergy_rules: ruleSet.allergy_rules.map((rule) => ({ ...rule, medication_code: norm(rule.medication_code), allergen_codes: rule.allergen_codes.map(norm) })),
    interaction_rules: ruleSet.interaction_rules.map((rule, index) => ({ ...rule, medication_code: norm(rule.medication_code), interacts_with: rule.interacts_with.map(norm), decision: normalizeDecision(rule.decision, WARN_BLOCK, `interaction_rules[${index}]`) })),
    dose_rules: ruleSet.dose_rules.map((rule) => ({ ...rule, medication_code: norm(rule.medication_code), unit: norm(rule.unit) })),
    biomarker_rules: ruleSet.biomarker_rules.map((rule) => ({ ...rule, action_code: norm(rule.action_code), required_biomarker_code: norm(rule.required_biomarker_code), required_status: status(rule.required_status) })),
    renal_hepatic_dose_rules: ruleSet.renal_hepatic_dose_rules.map((rule, index) => ({ ...rule, medication_code: norm(rule.medication_code), organ_function_code: norm(rule.organ_function_code), impaired_status: status(rule.impaired_status), decision: normalizeDecision(rule.decision, REVIEW_BLOCK, `renal_hepatic_dose_rules[${index}]`) })),
    duplicate_therapy_rules: ruleSet.duplicate_therapy_rules.map((rule, index) => ({ ...rule, medication_code: norm(rule.medication_code), class_code: norm(rule.class_code), decision: normalizeDecision(rule.decision, WARN_BLOCK, `duplicate_therapy_rules[${index}]`) })),
    high_alert_medication_rules: ruleSet.high_alert_medication_rules.map((rule, index) => ({ ...rule, medication_code: norm(rule.medication_code), decision: normalizeDecision(rule.decision, WARN_REVIEW, `high_alert_medication_rules[${index}]`) })),
    baseline_test_rules: ruleSet.baseline_test_rules.map((rule) => ({ ...rule, action_code: norm(rule.action_code), required_test_code: norm(rule.required_test_code) })),
    regulatory_gate_rules: ruleSet.regulatory_gate_rules.map((rule) => ({ ...rule, action_code: norm(rule.action_code), required_biomarker_code: norm(rule.required_biomarker_code), required_status: status(rule.required_status) })),
    duplicate_test_rules: ruleSet.duplicate_test_rules.map((rule) => ({ ...rule, test_code: norm(rule.test_code) })),
    contrast_safety_rules: ruleSet.contrast_safety_rules.map((rule, index) => ({ ...rule, test_code: norm(rule.test_code), renal_function_code: norm(rule.renal_function_code), impaired_status: status(rule.impaired_status), decision: normalizeDecision(rule.decision, REVIEW_BLOCK, `contrast_safety_rules[${index}]`) })),
    sedation_risk_rules: ruleSet.sedation_risk_rules.map((rule) => ({ ...rule, action_code: norm(rule.action_code) })),
    peri_procedure_anticoag_rules: ruleSet.peri_procedure_anticoag_rules.map((rule, index) => ({ ...rule, procedure_code: norm(rule.procedure_code), anticoagulant_codes: rule.anticoagulant_codes.map(norm), decision: normalizeDecision(rule.decision, WARN_BLOCK, `peri_procedure_anticoag_rules[${index}]`) })),
  };
}
