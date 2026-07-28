const TREATMENT_ACTION = String.raw`\b(recommend|consider|offer|plan|initiate|start|switch|escalate|prescribe|give|administer)\b`;
const TREATMENT_PASSIVE_MODAL_ACTION = String.raw`\b(?:should|must|may|could|can)\s+be\s+(recommended|considered|offered|planned|initiated|started|switched|escalated|prescribed|given|administered)\b`;
const TREATMENT_PASSIVE_RECOMMENDATION_ACTION = String.raw`\b(?:is|are|be)\s+(recommended|considered|offered|planned|prescribed)\b`;
const TREATMENT_OBJECT = String.raw`\b(chemotherapy|immunotherapy|radiation|radiotherapy|surgery|therapy|systemic\s+therapy|endocrine\s+therapy|hormonal\s+therapy|targeted\s+therapy|regimen|treatment|cisplatin|carboplatin|paclitaxel|docetaxel|pembrolizumab|nivolumab|osimertinib|bevacizumab|folfox|folfiri|capox|xelox|r-?chop|gemcitabine|trastuzumab|letrozole|anastrozole|tamoxifen)\b`;

export const FORBIDDEN_TREATMENT_RECOMMENDATION = new RegExp(
  `(?:${TREATMENT_ACTION}.{0,100}${TREATMENT_OBJECT}|${TREATMENT_OBJECT}.{0,100}(?:${TREATMENT_PASSIVE_MODAL_ACTION}|${TREATMENT_PASSIVE_RECOMMENDATION_ACTION}))`,
  "is",
);
export const FORBIDDEN_PATIENT_DECISION_SOURCE = /\bcohort[_\s-]*memory\b/i;

export function containsForbiddenTreatmentRecommendation(text: string): boolean {
  return FORBIDDEN_TREATMENT_RECOMMENDATION.test(text);
}

export function containsForbiddenPatientDecisionSource(text: string): boolean {
  return FORBIDDEN_PATIENT_DECISION_SOURCE.test(text);
}
