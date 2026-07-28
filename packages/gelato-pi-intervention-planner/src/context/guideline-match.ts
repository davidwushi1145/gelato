import type { GuidelineMatch, GuidelineMatchResult, InterventionContextBuildResult, InterventionObjective, KnowledgeClaimView } from "../types.ts";
import { assertInterventionContextBuildResult, assertInterventionObjective, canonicalizeObjectiveForContext, objectivesEquivalent, requireLockedSnapshot } from "../policy/validators.ts";
import { makeTrace, stableJsonHash } from "../trace.ts";

export interface MatchGuidelinesInput {
  snapshot: unknown;
  context: InterventionContextBuildResult;
  objective: InterventionObjective;
  region?: string;
}

function norm(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function dimensionFinding(label: string, values: string[], requested: string | undefined): { missing?: string; conflict?: string } {
  if (values.length === 0) return {};
  if (!requested) return { missing: label };
  if (!values.map(norm).includes(norm(requested))) return { conflict: `${label} mismatch` };
  return {};
}

function biomarkerValue(objective: InterventionObjective, key: string): string | undefined {
  const direct = objective.biomarkers?.[key];
  if (direct !== undefined && direct !== null) return String(direct);
  const found = Object.entries(objective.biomarkers ?? {}).find(([candidate]) => norm(candidate) === norm(key));
  return found && found[1] !== null ? String(found[1]) : undefined;
}

function prerequisiteFindings(claim: KnowledgeClaimView, objective: InterventionObjective): { satisfied: string[]; missing: string[] } {
  const required = claim.biomarkers_required ?? {};
  const satisfied: string[] = [];
  const missing: string[] = [];
  for (const [key, expected] of Object.entries(required)) {
    const actual = biomarkerValue(objective, key);
    if (actual !== undefined && norm(actual) === norm(expected)) satisfied.push(`${key}=${expected}`);
    else missing.push(`${key}=${expected}`);
  }
  return { satisfied, missing };
}

function matchClaim(claim: KnowledgeClaimView, objective: InterventionObjective): { match?: GuidelineMatch; missing: string[]; conflicts: string[] } {
  const conflicts: string[] = [];
  const missing: string[] = [];
  if (claim.validity !== "current") conflicts.push(`${claim.claim_id}: ${claim.validity} evidence cannot drive a match`);
  for (const finding of [
    dimensionFinding("region", claim.regions, objective.region),
    dimensionFinding("cancer_type", claim.cancer_types, objective.cancer_type),
    dimensionFinding("disease_stage", claim.disease_stages, objective.disease_stage),
    dimensionFinding("line_of_therapy", claim.lines_of_therapy, objective.line_of_therapy),
  ]) {
    if (finding.conflict) conflicts.push(`${claim.claim_id}: ${finding.conflict}`);
    if (finding.missing) missing.push(finding.missing);
  }
  const prereq = prerequisiteFindings(claim, objective);
  missing.push(...prereq.missing);
  if (conflicts.length > 0 || missing.length > 0) return { missing, conflicts };
  return {
    missing: [],
    conflicts: [],
    match: {
      match_id: `match:${stableJsonHash({ claim_id: claim.claim_id, objective }, 12)}`,
      claim_id: claim.claim_id,
      intervention: claim.intervention,
      evidence_role: claim.evidence_role,
      support_level: claim.support_level,
      source: claim.source,
      version: claim.version,
      knowledge_evidence_refs: claim.evidence_refs.map((ref) => ref.knowledge_ref_id),
      satisfied_prerequisites: prereq.satisfied,
      missing_prerequisites: [],
      conflicts: [],
      rationale: `${claim.source} structured ${claim.evidence_role} context matches the supplied locked-state objective and prerequisites.`,
    },
  };
}

export function matchGuidelines(input: MatchGuidelinesInput): GuidelineMatchResult {
  const snapshot = requireLockedSnapshot(input.snapshot);
  const context = assertInterventionContextBuildResult(input.context);
  const objective = assertInterventionObjective(input.objective);
  const canonicalObjective = canonicalizeObjectiveForContext(objective, input.region);
  if (context.patient_id !== snapshot.patient_id || context.snapshot_id !== snapshot.snapshot_id || context.state_version !== snapshot.state_version) throw new Error("context_snapshot_mismatch");
  if (!objectivesEquivalent(context.query, canonicalObjective)) throw new Error("context_objective_mismatch");
  const structuredClaims = [
    ...(context.claims ?? []),
    ...(context.label_claims ?? []),
    ...(context.regulatory_gates ?? []),
  ];
  const matches: GuidelineMatch[] = [];
  const conflicts: string[] = [];
  const missingSet = new Map<string, string[]>();
  for (const claim of structuredClaims) {
    const result = matchClaim(claim, canonicalObjective);
    if (result.match) matches.push(result.match);
    for (const conflict of result.conflicts) conflicts.push(conflict);
    for (const missing of result.missing) {
      const current = missingSet.get(missing) ?? [];
      current.push(claim.claim_id);
      missingSet.set(missing, current);
    }
  }
  const missing_prerequisites = [...missingSet.entries()].map(([missing, claimIds]) => ({
    code: "missing_prerequisite",
    message: `${missing} required by ${claimIds.join(", ")}`,
    needed_to_resolve: [missing],
  }));
  const warnings = [
    ...(context.literature?.length ? ["Literature/RAG-only context was excluded from guideline matching."] : []),
    ...(matches.length === 0 && structuredClaims.length === 0 ? ["No structured guideline/label/regulatory claims were available for matching."] : []),
  ];
  return {
    match_result_id: `gm:${stableJsonHash({ context_id: context.context_id, objective: canonicalObjective, matches, missing_prerequisites, conflicts }, 12)}`,
    context_id: context.context_id,
    patient_id: snapshot.patient_id,
    snapshot_id: snapshot.snapshot_id,
    matches,
    conflicts,
    missing_prerequisites,
    warnings,
    trace: makeTrace("guideline_match", "passed", structuredClaims.length, matches.length, warnings, [], { context_id: context.context_id, objective: canonicalObjective }),
  };
}
