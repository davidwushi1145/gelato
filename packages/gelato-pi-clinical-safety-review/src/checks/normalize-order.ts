import { normalizeMedicationCode } from "./normalize-medication.ts";

export interface NormalizedMedicationOrderV1 {
  readonly medication_code: string;
  readonly intent?: string;
}

/**
 * Order-level normalizer (the order analog of normalizeMedicationCode). P0 keeps
 * a narrow, deterministic shape: a normalized medication code plus optional
 * normalized intent. It is NOT a generic order / terminology converter (plan §18).
 */
export function normalizeMedicationOrder(action: { readonly medication_code: string; readonly intent?: string }): NormalizedMedicationOrderV1 {
  const intent = action.intent?.trim().toLowerCase();
  return {
    medication_code: normalizeMedicationCode(action.medication_code),
    ...(intent ? { intent } : {}),
  };
}
