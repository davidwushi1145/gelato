import { makeAtom } from "./atom-utils.ts";
import type { PipelineCapabilityResult, PatientStatePipelineContext } from "./pipeline-types.ts";
import type { PatientStateDomain, UncertaintyType } from "../types.ts";

const REQUIRED_DOMAINS: Array<[PatientStateDomain, string]> = [
  ["allergy", "Allergy status is not documented in model-safe evidence"],
  ["performance_status", "Performance status is not documented in model-safe evidence"],
  ["lab", "Recent renal/lab context is not documented in model-safe evidence"],
];

function addUncertainty(context: PatientStatePipelineContext, index: number, assertion: string, uncertaintyType: UncertaintyType, needed: string[]) {
  const atom = makeAtom({
    patient_id: context.patient_id,
    index,
    assertion,
    evidenceRefs: [],
    sourceAuthority: "agent_inferred",
    category: "uncertainty",
    domain: "uncertainty",
    landmark_time: context.landmark_time,
    confidence: 0.8,
    createdBy: "uncertainty_build",
    createdAt: context.compilation_time,
  });
  atom.uncertainty = { uncertainty_type: uncertaintyType, explanation: assertion, needed_to_resolve: needed };
  atom.temporal.status = "unknown";
  return atom;
}

export function uncertaintyBuild(context: PatientStatePipelineContext): PipelineCapabilityResult {
  const next = { ...context, atoms: [...context.atoms], missing_information: [...context.missing_information], review_flags: [...context.review_flags] };
  let index = next.atoms.length;
  for (const [domain, message] of REQUIRED_DOMAINS) {
    if (!next.atoms.some((atom) => atom.domain === domain && atom.category !== "uncertainty")) {
      next.missing_information.push(domain);
      next.review_flags.push(`missing_information:${domain}`);
      next.atoms.push(addUncertainty(next, index++, message, "missing_information", [`confirm_${domain}`]));
    }
  }
  for (const conflict of next.unresolved_conflicts) {
    next.atoms.push(addUncertainty(next, index++, `Unresolved patient-state conflict: ${conflict}`, "conflicting_evidence", ["human_review_conflict_resolution"]));
  }
  for (const atom of next.atoms) {
    if (atom.category === "inferred_state" && atom.confidence < 0.5) {
      next.review_flags.push(`low_confidence_inference:${atom.atom_id}`);
    }
  }
  return { context: next, warnings: next.missing_information, errors: [] };
}
