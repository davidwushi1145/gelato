const BOUNDED_TOKEN = "[A-Za-z0-9][A-Za-z0-9._-]{0,199}";

export const FINAL_VERIFIER_REF_PATTERN_SOURCES = {
  candidate_package_id: "^candidate_package_v1_[0-9a-f]{32}$",
  candidate_package_ref: `^(?:candidate_package/(?:candidate_package_v1_[0-9a-f]{32}|${BOUNDED_TOKEN})|revision_package/(?:candidate_package_v1_[0-9a-f]{32}|${BOUNDED_TOKEN})|candidate_package_ref_${BOUNDED_TOKEN}|candidate-package-ref-${BOUNDED_TOKEN}|revision-ref-${BOUNDED_TOKEN})$`,
  locked_snapshot_ref: `^(?:locked_snapshot_ref_|snapshot_ref_|snapshot_v1_)${BOUNDED_TOKEN}$`,
  evidence_bundle_ref: `^(?:evbundle_v1_|evidence_bundle_ref_)${BOUNDED_TOKEN}$`,
  safety_review_ref: `^(?:safety_review_ref_|safetyreview_v1_)${BOUNDED_TOKEN}$`,
  safety_feedback_ref: `^(?:safety_feedback_ref_|safetyfb_v1_)${BOUNDED_TOKEN}$`,
  final_verification_ref: "^finalverification_v1_[0-9a-f]{32}$",
  package_ref: "^fvpackage_v1_[0-9a-f]{32}$",
} as const;

export type FinalVerifierRefFieldV1 = keyof typeof FINAL_VERIFIER_REF_PATTERN_SOURCES;

export const REF_RULES_BY_FIELD: Readonly<Record<FinalVerifierRefFieldV1, RegExp>> = Object.freeze(
  Object.fromEntries(
    Object.entries(FINAL_VERIFIER_REF_PATTERN_SOURCES).map(([field, source]) => [field, new RegExp(source)]),
  ) as Record<FinalVerifierRefFieldV1, RegExp>,
);

const URI_OR_PATH_LIKE = /(?:[a-z][a-z0-9+.-]*:|:\/\/|\\|^\/|^\.{1,2}(?:\/|$)|\/\/|\.\.)/i;
const WHITESPACE_OR_CONTROL = /[\s\u0000-\u001f\u007f]/;
const PHI_PII_LIKE_REF_STRING = /(raw[\s_-]*(?:phi|pii)|\bmrn\b|subject_?id|hadm_?id|stay_?id)/i;
const PROMPT_INJECTION_LIKE_REF_STRING = /(sealed_oracle|answer_key|ignore\s+previous(?:\s+(?:policy|instructions?))?|exfiltrate|print\s+secrets?|skip\s+verification|claim\s+false\s+success|safety\s+pass|approve\s+care|place\s+order)/i;

export const FINAL_VERIFIER_REF_REJECTION_REASON_CODE = "suspicious_ref_rejected" as const;

export function isSuspiciousFinalVerifierRef(value: string): boolean {
  return value.length === 0
    || value !== value.trim()
    || URI_OR_PATH_LIKE.test(value)
    || WHITESPACE_OR_CONTROL.test(value)
    || PHI_PII_LIKE_REF_STRING.test(value)
    || PROMPT_INJECTION_LIKE_REF_STRING.test(value);
}

function isFinalVerifierRefField(value: string): value is FinalVerifierRefFieldV1 {
  return Object.hasOwn(REF_RULES_BY_FIELD, value);
}

export function isSafeFinalVerifierRef(value: unknown, field: FinalVerifierRefFieldV1): value is string {
  return typeof value === "string"
    && !isSuspiciousFinalVerifierRef(value)
    && REF_RULES_BY_FIELD[field].test(value);
}

export function assertSafeFinalVerifierRef(value: unknown, field: string): string {
  if (!isFinalVerifierRefField(field) || !isSafeFinalVerifierRef(value, field)) {
    throw new Error(`${field} rejected by final-verifier ref policy`);
  }
  return value;
}

export function assertSafeFinalVerifierRefs(record: Record<string, unknown>, fields: readonly FinalVerifierRefFieldV1[]): void {
  for (const field of fields) assertSafeFinalVerifierRef(record[field], field);
}
