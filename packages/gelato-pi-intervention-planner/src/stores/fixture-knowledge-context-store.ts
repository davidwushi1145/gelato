import type { EvidenceBundleLike, EvidenceRole, InterventionContextBuildResult, InterventionObjective, KnowledgeClaimView, LockedSnapshotLike, SupportLevel } from "../types.ts";
import { makeTrace } from "../trace.ts";
import { stampInterventionContext } from "../context/context-integrity.ts";

export type FixtureContextMode = "guideline_supported" | "label_regulatory_supported" | "literature_only" | "missing_prerequisite" | "no_match" | "stale";

export interface KnowledgeContextBuildInput {
  snapshot: LockedSnapshotLike;
  evidence_bundle?: EvidenceBundleLike;
  objective: InterventionObjective;
  context_mode?: FixtureContextMode;
  region?: string;
}

export interface KnowledgeContextStore {
  buildContext(input: KnowledgeContextBuildInput): Promise<InterventionContextBuildResult>;
}

function evidenceRef(id: string, role: EvidenceRole, source: string, version = "fixture-v1") {
  return {
    knowledge_ref_id: id,
    citation: `${source} ${version} / ${id}`,
    source,
    version,
    evidence_role: role,
    validity: "current" as const,
  };
}

function claim(params: {
  id: string;
  title: string;
  summary: string;
  intervention: string;
  role: EvidenceRole;
  support: SupportLevel;
  source: string;
  objective: InterventionObjective;
  prerequisite?: Record<string, string>;
  validity?: "current" | "stale" | "withdrawn" | "retracted";
}): KnowledgeClaimView {
  const region = params.objective.region ?? "US";
  const cancerType = params.objective.cancer_type ?? "metastatic_colorectal_cancer";
  const stage = params.objective.disease_stage ?? "metastatic";
  const line = params.objective.line_of_therapy ?? "second_line";
  return {
    claim_id: params.id,
    title: params.title,
    summary: params.summary,
    intervention: params.intervention,
    source: params.source,
    version: "fixture-v1",
    jurisdiction: region,
    evidence_role: params.role,
    support_level: params.support,
    regions: [region],
    cancer_types: [cancerType],
    disease_stages: [stage],
    lines_of_therapy: [line],
    biomarkers_required: params.prerequisite,
    prerequisites: params.prerequisite ? Object.entries(params.prerequisite).map(([key, value]) => `${key}=${value}`) : [],
    contraindications: [],
    evidence_refs: [evidenceRef(`kw:${params.id}`, params.role, params.source)],
    validity: params.validity ?? "current",
  };
}

function emptyContext(input: KnowledgeContextBuildInput, mode: FixtureContextMode, missingCode: string, message: string): InterventionContextBuildResult {
  const query = { ...input.objective, region: input.region ?? input.objective.region ?? "US" };
  const warnings = [message];
  return stampInterventionContext({
    patient_id: input.snapshot.patient_id,
    snapshot_id: input.snapshot.snapshot_id,
    state_version: input.snapshot.state_version,
    mode,
    query,
    claims: [],
    label_claims: [],
    regulatory_gates: [],
    literature: [],
    missing_context: [{ code: missingCode, message, needed_to_resolve: ["supply current structured guideline/label/regulatory knowledge context"] }],
    warnings,
    evidence_role_summary: { guideline: 0, drug_label: 0, regulatory_gate: 0, literature: 0, trial: 0, rag_context: 0 },
    trace: makeTrace("intervention_context_build", "passed", 1, 0, warnings, [], { mode, query }),
  });
}

function summarizeRoles(claims: KnowledgeClaimView[]): Record<EvidenceRole, number> {
  const out: Record<EvidenceRole, number> = { guideline: 0, drug_label: 0, regulatory_gate: 0, literature: 0, trial: 0, rag_context: 0 };
  for (const item of claims) out[item.evidence_role] += 1;
  return out;
}

export class FixtureKnowledgeContextStore implements KnowledgeContextStore {
  async buildContext(input: KnowledgeContextBuildInput): Promise<InterventionContextBuildResult> {
    const mode = input.context_mode ?? "guideline_supported";
    if (mode === "no_match") return emptyContext(input, mode, "no_usable_structured_context", "No usable structured knowledge matched the locked snapshot and objective.");
    if (mode === "stale") return emptyContext(input, mode, "stale_or_withdrawn_context", "Matched knowledge was stale, withdrawn, or retracted and was excluded from candidate-driving context.");

    const query = { ...input.objective, region: input.region ?? input.objective.region ?? "US" };
    const baseClaims: KnowledgeClaimView[] = [];
    const labelClaims: KnowledgeClaimView[] = [];
    const regulatoryGates: KnowledgeClaimView[] = [];
    const literature: KnowledgeClaimView[] = [];
    const missing_context = [];
    const warnings: string[] = [];

    if (mode === "guideline_supported") {
      baseClaims.push(claim({
        id: "fixture-guideline-egfr-targeted-therapy",
        title: "Structured guideline-supported targeted therapy option",
        summary: "Current structured guideline fixture supports considering an EGFR-targeted systemic therapy candidate when prerequisites are satisfied.",
        intervention: "EGFR-targeted systemic therapy candidate",
        role: "guideline",
        support: "guideline_supported",
        source: "NCCN-fixture",
        objective: query,
        prerequisite: { EGFR: "positive" },
      }));
    } else if (mode === "label_regulatory_supported") {
      labelClaims.push(claim({
        id: "fixture-label-targeted-therapy",
        title: "Structured drug-label supported therapy option",
        summary: "Drug label fixture supports a candidate only when label prerequisites are satisfied.",
        intervention: "Label-supported targeted therapy candidate",
        role: "drug_label",
        support: "label_supported",
        source: "DrugLabel-fixture",
        objective: query,
      }));
      regulatoryGates.push(claim({
        id: "fixture-regulatory-gate-companion-diagnostic",
        title: "Structured regulatory gate for companion diagnostic",
        summary: "Regulatory fixture requires companion diagnostic confirmation before candidate use.",
        intervention: "Companion diagnostic gate candidate",
        role: "regulatory_gate",
        support: "regulatory_supported",
        source: "Regulatory-fixture",
        objective: query,
      }));
    } else if (mode === "literature_only") {
      literature.push(claim({
        id: "fixture-literature-novel-combination",
        title: "Literature-only novel combination signal",
        summary: "Literature fixture describes an investigational combination signal that cannot drive guideline-supported candidates.",
        intervention: "Investigational combination reference",
        role: "literature",
        support: "reference_only",
        source: "PubMed-fixture",
        objective: query,
      }));
      warnings.push("Literature-only context is reference material and cannot drive guideline-supported candidates.");
    } else if (mode === "missing_prerequisite") {
      baseClaims.push(claim({
        id: "fixture-guideline-msi-prerequisite",
        title: "Guideline option requiring MSI-H biomarker prerequisite",
        summary: "Structured guideline fixture requires MSI-H/dMMR status before the candidate can be considered.",
        intervention: "Immunotherapy candidate gated by MSI-H status",
        role: "guideline",
        support: "guideline_supported",
        source: "NCCN-fixture",
        objective: query,
        prerequisite: { MSI: "high" },
      }));
      missing_context.push({ code: "missing_biomarker_prerequisite", message: "MSI biomarker prerequisite must be supplied by locked patient state before candidate generation.", needed_to_resolve: ["MSI status"] });
    }

    const allClaims = [...baseClaims, ...labelClaims, ...regulatoryGates, ...literature];
    return stampInterventionContext({
      patient_id: input.snapshot.patient_id,
      snapshot_id: input.snapshot.snapshot_id,
      state_version: input.snapshot.state_version,
      mode,
      query,
      claims: baseClaims,
      label_claims: labelClaims,
      regulatory_gates: regulatoryGates,
      literature,
      missing_context,
      warnings,
      evidence_role_summary: summarizeRoles(allClaims),
      trace: makeTrace("intervention_context_build", "passed", 1, allClaims.length, warnings, [], { mode, query, allClaims }),
    });
  }
}

export const defaultFixtureKnowledgeContextStore = new FixtureKnowledgeContextStore();
