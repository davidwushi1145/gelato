export const PATIENT_EVIDENCE_AUTHORITIES_BY_TYPE_V1 = {
  case_event: ["ehr_authoritative", "human_reviewed"],
  semantic_feature: ["semantic_safe_view"],
  patient_report: ["patient_reported", "human_reviewed"],
  human_review: ["human_reviewed"],
  derived_memory: ["derived_memory"],
} as const;

export type PatientEvidenceSourceTypeV1 = keyof typeof PATIENT_EVIDENCE_AUTHORITIES_BY_TYPE_V1;
export type PatientEvidenceSourceAuthorityV1 = typeof PATIENT_EVIDENCE_AUTHORITIES_BY_TYPE_V1[PatientEvidenceSourceTypeV1][number];

export interface PatientEvidenceRefLikeV1 {
  readonly source_type?: string;
  readonly source_authority?: string;
  readonly policy_status?: string;
}

export function isPatientEvidenceRefV1(ref: PatientEvidenceRefLikeV1 | null | undefined): boolean {
  if (!ref) return false;
  if (ref.source_type === "knowledge_context" || ref.source_type === "knowledge_chunk") return false;
  if (ref.source_authority === "governed_knowledge_context" || ref.source_authority === "cohort_memory") return false;
  const allowedAuthorities = PATIENT_EVIDENCE_AUTHORITIES_BY_TYPE_V1[ref.source_type as PatientEvidenceSourceTypeV1] as readonly string[] | undefined;
  return ref.policy_status === "model_safe" && Boolean(allowedAuthorities?.includes(ref.source_authority ?? ""));
}
