import { describe, expect, it } from "vitest";
import { createEvidenceBundleArtifactV1, validateCandidatePackageCanonicalIdentityV1, type ClinicalPredicateV1, type PlannerContextV1, type PlannerRunBindingV1 } from "@gelato/schemas";
import { computePlannerContextDigestV1 } from "../src/context/planner-context.ts";
import { matchGovernedClaimsCanonicalV1 } from "../src/context/governed-claim-match.ts";
import { TOOL_PARAM_SCHEMAS } from "../src/schemas.ts";
import { createInterventionPlannerTools } from "../src/tools/intervention-planner-tools.ts";
import { bindingFixture, candidatePackageFixture, safetyFeedbackFixture } from "./fixtures.ts";

function reorderedBinding(binding: PlannerRunBindingV1): PlannerRunBindingV1 {
  return Object.fromEntries(Object.entries(binding).reverse()) as unknown as PlannerRunBindingV1;
}

function claim(predicate: ClinicalPredicateV1, overrides: Record<string, unknown> = {}) {
  return {
    claim_id: "claim-review-fix",
    knowledge_source_type: "guideline",
    claim_type: "eligibility",
    action_payload: { kind: "medication", medication_code: "rxnorm:review-fix", medication_name: "Review Fix Therapy" },
    applicability_conditions: [],
    exclusion_conditions: [],
    required_predicates: [predicate],
    region: "US",
    source_version: "v1",
    upstream_evidence_role: "can_drive_recommendation",
    planner_claim_role: "candidate_support",
    allowed_uses: ["candidate_generation"],
    canonical_citation: "Review fix guideline v1",
    ...overrides,
  };
}

function contextWithDigest(input: Omit<PlannerContextV1, "planner_context_id" | "planner_context_digest">): PlannerContextV1 {
  const planner_context_digest = computePlannerContextDigestV1(input);
  return {
    ...input,
    planner_context_id: `planner_context_v1_${planner_context_digest.slice("sha256:".length, "sha256:".length + 32)}`,
    planner_context_digest,
  };
}

function contextFor(predicate: ClinicalPredicateV1, patientPredicates: PlannerContextV1["patient_predicates"], binding: PlannerRunBindingV1 = bindingFixture): PlannerContextV1 {
  const governedClaim = claim(predicate);
  return contextWithDigest({
    schema_version: "planner_context.v1",
    binding,
    governed_claims: [governedClaim],
    patient_evidence_refs: [...new Set(patientPredicates.flatMap((item) => [...item.patient_evidence_refs]))],
    source_partitions: [{
      partition: "governed_claim",
      source_ref: governedClaim.canonical_citation,
      reason_codes: ["structured_governed_claim"],
      source_type: "guideline",
      planner_claim_role: "candidate_support",
    }],
    patient_predicates: patientPredicates,
    missing_prerequisites: [],
    warnings: [],
    policy_summary: { review_fixes: true },
  });
}

function matchContext(context: PlannerContextV1, binding: PlannerRunBindingV1 = bindingFixture) {
  return matchGovernedClaimsCanonicalV1({
    context,
    binding,
    generated_from: "non_production_direct_context_compat",
  });
}

describe("intervention-planner Phase 0 regression closure", () => {
  it("removed behavior-heavy pre-Phase0 runtime generation tests in favor of contract scaffolding", () => {
    const publicContract = JSON.stringify(TOOL_PARAM_SCHEMAS);
    expect(publicContract).toContain("locked_snapshot_ref");
    expect(publicContract).toContain("evidence_bundle_ref");
    expect(publicContract).toContain("candidate_package");
    expect(publicContract).toContain("safety_feedback");
    expect(publicContract).not.toContain("context_mode");
  });

  it("fails closed on conflicting organ-function evidence before accepting a passing reading", () => {
    const predicate = { kind: "organ_function_threshold", measurement_code: "eGFR", operator: ">=", value: 60, unit: "mL/min/1.73m2" } as const;
    const context = contextFor(predicate, [
      { predicate: { ...predicate, value: 42 }, status: "satisfied", patient_evidence_refs: ["case_event/ehr_authoritative/egfr-42"], reason_codes: ["low"] },
      { predicate: { ...predicate, value: 62 }, status: "satisfied", patient_evidence_refs: ["case_event/ehr_authoritative/egfr-62"], reason_codes: ["passing"] },
    ]);

    const result = matchContext(context);
    expect(result.matches).toEqual([]);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]?.conflicts).toContain("organ_function_threshold:eGFR>=60mL/min/1.73m2");
  });

  it("accumulates all satisfying organ-function evidence refs", () => {
    const predicate = { kind: "organ_function_threshold", measurement_code: "eGFR", operator: ">=", value: 60, unit: "mL/min/1.73m2" } as const;
    const context = contextFor(predicate, [
      { predicate: { ...predicate, value: 61 }, status: "satisfied", patient_evidence_refs: ["case_event/ehr_authoritative/egfr-61"], reason_codes: ["passing"] },
      { predicate: { ...predicate, value: 62 }, status: "satisfied", patient_evidence_refs: ["case_event/ehr_authoritative/egfr-62"], reason_codes: ["passing"] },
    ]);

    const result = matchContext(context);
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]?.patient_evidence_refs).toEqual(["case_event/ehr_authoritative/egfr-61", "case_event/ehr_authoritative/egfr-62"]);
  });

  it("rounds creatinine unit conversion at clinical precision boundaries", () => {
    for (const operator of [">=", "<="] as const) {
      const predicate = { kind: "organ_function_threshold", measurement_code: "creatinine", operator, value: 1.5, unit: "mg/dL" } as const;
      const context = contextFor(predicate, [
        { predicate: { ...predicate, value: 132.6, unit: "µmol/L" }, status: "satisfied", patient_evidence_refs: [`case_event/ehr_authoritative/creatinine-${operator}`], reason_codes: ["boundary"] },
      ]);
      const result = matchContext(context);
      expect(result.matches, operator).toHaveLength(1);
      expect(result.conflicts, operator).toEqual([]);
    }
  });

  it("fails closed on same-code biomarker uncertainty and contradictory satisfied values", () => {
    const positive = { kind: "biomarker_equals", biomarker_code: "EGFR", expected_value: "positive" } as const;
    const exactOnly = matchContext(contextFor(positive, [
      { predicate: positive, status: "satisfied", patient_evidence_refs: ["case_event/ehr_authoritative/egfr-positive"], reason_codes: ["exact"] },
    ]));
    expect(exactOnly.matches).toHaveLength(1);

    const unknown = matchContext(contextFor(positive, [
      { predicate: positive, status: "satisfied", patient_evidence_refs: ["case_event/ehr_authoritative/egfr-positive"], reason_codes: ["exact"] },
      { predicate: positive, status: "unknown", patient_evidence_refs: ["case_event/ehr_authoritative/egfr-unknown"], reason_codes: ["unknown"] },
    ]));
    expect(unknown.matches).toEqual([]);
    expect(unknown.conflicts).toHaveLength(1);

    const mutated = { kind: "biomarker_equals", biomarker_code: "EGFR", expected_value: "mutated" } as const;
    const wildType = { kind: "biomarker_equals", biomarker_code: "EGFR", expected_value: "wild_type" } as const;
    const contradictory = matchContext(contextFor(mutated, [
      { predicate: mutated, status: "satisfied", patient_evidence_refs: ["case_event/ehr_authoritative/egfr-mutated"], reason_codes: ["mutated"] },
      { predicate: wildType, status: "satisfied", patient_evidence_refs: ["case_event/ehr_authoritative/egfr-wild-type"], reason_codes: ["wild_type"] },
    ]));
    expect(contradictory.matches).toEqual([]);
    expect(contradictory.conflicts).toHaveLength(1);
  });

  it("blocks claims when exclusion evidence is conflicted", () => {
    const exclusion = { kind: "biomarker_equals", biomarker_code: "EGFR", expected_value: "positive" } as const;
    const governedClaim = claim(exclusion, {
      required_predicates: [],
      exclusion_conditions: [exclusion],
    });
    const patientPredicates: PlannerContextV1["patient_predicates"] = [
      { predicate: exclusion, status: "satisfied", patient_evidence_refs: ["case_event/ehr_authoritative/egfr-positive"], reason_codes: ["exact"] },
      { predicate: exclusion, status: "unknown", patient_evidence_refs: ["case_event/ehr_authoritative/egfr-unknown"], reason_codes: ["unknown"] },
    ];
    const context = contextWithDigest({
      schema_version: "planner_context.v1",
      binding: bindingFixture,
      governed_claims: [governedClaim],
      patient_evidence_refs: patientPredicates.flatMap((item) => [...item.patient_evidence_refs]),
      source_partitions: [],
      patient_predicates: patientPredicates,
      missing_prerequisites: [],
      warnings: [],
      policy_summary: { review_fixes: true },
    });

    const result = matchContext(context);
    expect(result.matches).toEqual([]);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]?.conflicts).toContain("exclusion:biomarker_equals:EGFR=positive");
    expect(result.conflicts[0]?.patient_evidence_refs).toEqual(["case_event/ehr_authoritative/egfr-positive", "case_event/ehr_authoritative/egfr-unknown"]);
  });

  it("accepts resolver-proven bindings that are equal independent of object key order", async () => {
    let storedContext: PlannerContextV1 | undefined;
    const artifact = createEvidenceBundleArtifactV1({
      query: "key-order binding regression",
      case_id: bindingFixture.case_id,
      items: [],
      warnings: [],
      policy_summary: {},
    });
    const binding = {
      ...bindingFixture,
      evidence_bundle_id: artifact.evidence_bundle_id,
      evidence_bundle_digest: artifact.evidence_bundle_digest,
    };
    const tools = createInterventionPlannerTools({
      trustedPlannerInputResolver(input) {
        return {
          binding: reorderedBinding(input.binding),
          locked_snapshot: {
            locked: true,
            patient_id: input.binding.patient_id,
            snapshot_id: input.binding.snapshot_id,
            snapshot_digest: input.binding.snapshot_digest,
            state_version: "state-v1",
            validation_id: "validation-v1",
            observed_facts: [],
            inferred_state: [],
            patient_reported_beliefs_preferences: [],
            uncertainty: [],
            current_clinical_state: [],
            treatment_history: [],
            current_medications: [],
            risks_and_red_flags: [],
            care_context: [],
            evidence_map: {},
            review_flags: [],
          },
          evidence_bundle: artifact,
          resolver_attestation: {
            snapshot_ref: input.locked_snapshot_ref,
            evidence_bundle_ref: input.evidence_bundle_ref,
            snapshot_digest: input.binding.snapshot_digest,
            evidence_bundle_digest: input.binding.evidence_bundle_digest,
            resolved_by: "trusted_host",
          },
        };
      },
      trustedPlannerContextStore: {
        put(context) {
          storedContext = context;
          return "ctx-ref";
        },
      },
    });
    const build = tools.find((item) => item.name === "pi_intervention_planner.build_context")!;
    const result = await build.execute("build-reordered-binding", {
      locked_snapshot_ref: "snapshot-ref",
      evidence_bundle_ref: artifact.evidence_bundle_ref,
      binding,
    });
    expect(result.details.status).toBe("passed");
    expect(storedContext?.binding).toEqual(binding);
  });

  it("preserves store resolver this binding and enforces match ref/direct XOR", async () => {
    const context = contextFor({ kind: "biomarker_equals", biomarker_code: "EGFR", expected_value: "positive" }, [
      { predicate: { kind: "biomarker_equals", biomarker_code: "EGFR", expected_value: "positive" }, status: "satisfied", patient_evidence_refs: ["case_event/ehr_authoritative/egfr-positive"], reason_codes: ["exact"] },
    ]);
    const plannerContextStore = {
      context,
      resolve(input: { planner_context_ref: string }) {
        expect(this.context).toBe(context);
        expect(input.planner_context_ref).toBe("ctx-ref");
        return this.context;
      },
    };
    const candidatePackageStore = {
      candidatePackage: candidatePackageFixture,
      resolve() {
        expect(this.candidatePackage).toBe(candidatePackageFixture);
        return this.candidatePackage;
      },
    };
    const safetyFeedbackStore = {
      safetyFeedback: safetyFeedbackFixture,
      resolve() {
        expect(this.safetyFeedback).toBe(safetyFeedbackFixture);
        return this.safetyFeedback;
      },
    };
    const tools = createInterventionPlannerTools({
      trustedRuntimeClock: () => "2026-06-25T00:00:00.000Z",
      trustedPlannerContextStore: plannerContextStore,
      trustedCandidatePackageStore: candidatePackageStore,
      trustedSafetyFeedbackStore: safetyFeedbackStore,
      trustedRevisionStore: {
        putIfAbsent(input) {
          expect(validateCandidatePackageCanonicalIdentityV1(input.candidate_package).ok).toBe(true);
          return { status: "created", candidate_package: input.candidate_package };
        },
      },
      allowDirectPlannerContextCompat: true,
    });
    const match = tools.find((item) => item.name === "pi_intervention_planner.match_governed_claims")!;
    const both = await match.execute("match-xor", { binding: bindingFixture, planner_context_ref: "ctx-ref", planner_context: context });
    expect(both.details.status).toBe("blocked");
    expect(both.details.reason_codes).toContain("planner_context_ref_direct_context_mutually_exclusive");

    await expect(match.execute("match-store-this", { binding: bindingFixture, planner_context_ref: "ctx-ref" })).resolves.toMatchObject({ details: { status: "passed" } });
    const generate = tools.find((item) => item.name === "pi_intervention_planner.generate_candidates")!;
    await expect(generate.execute("generate-store-this", { binding: bindingFixture, planner_context_ref: "ctx-ref" })).resolves.toMatchObject({ details: { status: "passed" } });
    const rank = tools.find((item) => item.name === "pi_intervention_planner.rank_candidates")!;
    await expect(rank.execute("rank-store-this", { binding: bindingFixture, candidate_package_ref: "pkg-ref" })).resolves.toMatchObject({ details: { status: "passed" } });
    const revise = tools.find((item) => item.name === "pi_intervention_planner.revise_from_safety")!;
    await expect(revise.execute("revise-store-this", { binding: bindingFixture, candidate_package_ref: "pkg-ref", safety_feedback_ref: "feedback-ref" })).resolves.toMatchObject({ details: { status: "passed" } });
  });
});
