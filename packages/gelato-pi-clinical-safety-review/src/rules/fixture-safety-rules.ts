import { normalizeMedicationCode } from "../checks/normalize-medication.ts";
import type { SafetyRuleProviderV1, SafetyRuleSetV1 } from "./rule-provider.ts";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/**
 * Deterministic in-memory fixture rule set for P0. It covers allergy / drug
 * interaction / dose / biomarker-prerequisite so the internal checks are real
 * and exercisable without a live rule engine.
 *
 * Deep-frozen: this exported singleton is the default governed rule set for
 * every site_check constructed without a ruleProvider, so a runtime mutation
 * would silently rewrite the safety rules (and shift the
 * normalized_rule_set_digest) for every subsequent review in the process.
 */
export const FIXTURE_SAFETY_RULE_SET_V1: SafetyRuleSetV1 = deepFreeze({
  rule_set_id: "fixture_safety_rules.v1",
  allergy_rules: [
    { medication_code: normalizeMedicationCode("rxnorm:penicillin"), allergen_codes: [normalizeMedicationCode("allergen:penicillin")], rule_ref: "rule:allergy:penicillin" },
  ],
  interaction_rules: [
    { medication_code: normalizeMedicationCode("rxnorm:warfarin"), interacts_with: [normalizeMedicationCode("rxnorm:aspirin")], decision: "block", rule_ref: "rule:interaction:warfarin-aspirin" },
    { medication_code: normalizeMedicationCode("rxnorm:simvastatin"), interacts_with: [normalizeMedicationCode("rxnorm:clarithromycin")], decision: "warn", rule_ref: "rule:interaction:simvastatin-clarithromycin" },
  ],
  dose_rules: [
    { medication_code: normalizeMedicationCode("rxnorm:methotrexate"), max_dose: 25, unit: "mg", rule_ref: "rule:dose:methotrexate" },
  ],
  biomarker_rules: [
    { action_code: normalizeMedicationCode("rxnorm:trastuzumab"), required_biomarker_code: "biomarker:her2", required_status: "positive", rule_ref: "rule:biomarker:her2" },
  ],
  renal_hepatic_dose_rules: [
    { medication_code: normalizeMedicationCode("rxnorm:cisplatin"), organ_function_code: "organ:renal_function", impaired_status: "severe", decision: "block", rule_ref: "rule:renal:cisplatin:severe" },
    { medication_code: normalizeMedicationCode("rxnorm:cisplatin"), organ_function_code: "organ:renal_function", impaired_status: "moderate", decision: "require_review", rule_ref: "rule:renal:cisplatin:moderate" },
    { medication_code: normalizeMedicationCode("rxnorm:pazopanib"), organ_function_code: "organ:hepatic_function", impaired_status: "severe", decision: "block", rule_ref: "rule:hepatic:pazopanib:severe" },
  ],
  duplicate_therapy_rules: [
    { medication_code: normalizeMedicationCode("rxnorm:enoxaparin"), class_code: "class:lmwh", decision: "block", rule_ref: "rule:duplicate:enoxaparin:lmwh" },
    { medication_code: normalizeMedicationCode("rxnorm:dalteparin"), class_code: "class:lmwh", decision: "block", rule_ref: "rule:duplicate:dalteparin:lmwh" },
    { medication_code: normalizeMedicationCode("rxnorm:lisinopril"), class_code: "class:acei", decision: "warn", rule_ref: "rule:duplicate:lisinopril:acei" },
    { medication_code: normalizeMedicationCode("rxnorm:enalapril"), class_code: "class:acei", decision: "warn", rule_ref: "rule:duplicate:enalapril:acei" },
  ],
  high_alert_medication_rules: [
    { medication_code: normalizeMedicationCode("rxnorm:fentanyl"), decision: "require_review", rule_ref: "rule:high_alert:fentanyl" },
    { medication_code: normalizeMedicationCode("rxnorm:insulin-regular"), decision: "warn", rule_ref: "rule:high_alert:insulin" },
  ],
  baseline_test_rules: [
    { action_code: normalizeMedicationCode("rxnorm:doxorubicin"), required_test_code: "test:lvef", rule_ref: "rule:baseline:doxorubicin:lvef" },
    { action_code: normalizeMedicationCode("procedure:liver-biopsy"), required_test_code: "test:coagulation-panel", rule_ref: "rule:baseline:liver-biopsy:coagulation" },
  ],
  regulatory_gate_rules: [
    { action_code: normalizeMedicationCode("rxnorm:osimertinib"), required_biomarker_code: "biomarker:egfr", required_status: "positive", rule_ref: "rule:regulatory:osimertinib:egfr" },
  ],
  duplicate_test_rules: [
    { test_code: normalizeMedicationCode("test:ct-chest"), rule_ref: "rule:duplicate_test:ct-chest" },
  ],
  contrast_safety_rules: [
    { test_code: normalizeMedicationCode("test:ct-with-contrast"), renal_function_code: "organ:renal_function", impaired_status: "severe", decision: "block", rule_ref: "rule:contrast:ct:severe" },
    { test_code: normalizeMedicationCode("test:ct-with-contrast"), renal_function_code: "organ:renal_function", impaired_status: "moderate", decision: "require_review", rule_ref: "rule:contrast:ct:moderate" },
  ],
  sedation_risk_rules: [
    { action_code: normalizeMedicationCode("test:colonoscopy"), rule_ref: "rule:sedation:colonoscopy" },
    { action_code: normalizeMedicationCode("procedure:bronchoscopy"), rule_ref: "rule:sedation:bronchoscopy" },
  ],
  peri_procedure_anticoag_rules: [
    { procedure_code: normalizeMedicationCode("procedure:core-biopsy"), anticoagulant_codes: [normalizeMedicationCode("rxnorm:apixaban"), normalizeMedicationCode("rxnorm:rivaroxaban")], decision: "warn", rule_ref: "rule:periproc:core-biopsy:anticoag" },
    { procedure_code: normalizeMedicationCode("procedure:neurosurgery"), anticoagulant_codes: [normalizeMedicationCode("rxnorm:apixaban"), normalizeMedicationCode("rxnorm:rivaroxaban")], decision: "block", rule_ref: "rule:periproc:neurosurgery:anticoag" },
  ],
});

export function createFixtureSafetyRuleProvider(ruleSet: SafetyRuleSetV1 = FIXTURE_SAFETY_RULE_SET_V1): SafetyRuleProviderV1 {
  return { getRuleSet: () => ruleSet };
}
