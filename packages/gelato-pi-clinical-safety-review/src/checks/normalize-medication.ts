/**
 * Narrow, deterministic normalization for medication / substance / action codes.
 * Trims surrounding whitespace, lowercases, and collapses internal whitespace.
 * This is a registry-narrow normalizer, NOT a generic terminology converter.
 */
export function normalizeMedicationCode(code: string): string {
  return code.trim().toLowerCase().replace(/\s+/g, " ");
}

export function normalizeSubstanceCode(code: string): string {
  return normalizeMedicationCode(code);
}

/**
 * Canonicalize a categorical status/result token (e.g. a biomarker result or an
 * organ-function level). Unlike codes — which legitimately carry hyphens such as
 * `rxnorm:safe-drug` — status tokens collapse BOTH whitespace and hyphens to a
 * single underscore, so `wild-type`, `wild type`, and `wild_type` all canonicalize
 * to the same value on both the rule side and the snapshot side.
 */
export function normalizeCategoricalStatus(status: string): string {
  return status.trim().toLowerCase().replace(/[\s-]+/g, "_");
}
