export const REGIONAL_FEASIBILITY_MODES_V1 = Object.freeze(["disabled", "audit_only_v1", "decisioning_v1"] as const);
export type RegionalFeasibilityModeV1 = typeof REGIONAL_FEASIBILITY_MODES_V1[number];

export const REGIONAL_FEASIBILITY_POLICY_REASON_CODES_V1 = Object.freeze([
  "regional_feasibility_not_applicable",
  "regional_feasibility_evidence_conflict",
  "site_feasibility_unverified",
  "regional_guideline_not_applicable",
  "required_resource_unverified",
  "regional_feasibility_unknown",
  "regional_access_limited",
  "regional_feasibility_favorable",
] as const);
export type RegionalFeasibilityPolicyReasonCodeV1 = typeof REGIONAL_FEASIBILITY_POLICY_REASON_CODES_V1[number];
