import { describe, expect, it } from "vitest";
import {
  createEvidenceBundleArtifactV1,
  validateCandidatePackageCanonicalIdentityV1,
  validatePlannerContextV1,
  type ClinicalPredicateV1,
  type EvidenceBundleArtifactV1,
  type PlannerContextV1,
  type PlannerRunBindingV1,
} from "@gelato/schemas";
import { createInterventionPlannerTools } from "../src/tools/intervention-planner-tools.ts";
import { computePlannerContextDigestV1 } from "../src/context/planner-context.ts";
import { matchGovernedClaimsCanonicalV1 } from "../src/context/governed-claim-match.ts";
import { bindingFixture } from "./fixtures.ts";
import { buildSnapshotDraft, lockSnapshotDraft, validateSnapshotDraft } from "../../gelato-pi-patient-state/src/snapshot.ts";
import { InMemorySnapshotStore } from "../../gelato-pi-patient-state/src/stores/snapshot-store.ts";
import type { LockedPatientStateSnapshot } from "../../gelato-pi-patient-state/src/types.ts";

const SNAPSHOT_DIGEST = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const FIXED_TIME = "2026-06-25T00:00:00.000Z";
const LATER_TIME = "2026-06-25T00:00:01.000Z";

function lockedSnapshotFixture(snapshotDigest = SNAPSHOT_DIGEST) {
  const patientRef = {
    evidence_id: "egfr-positive",
    citation: "case:case-1/egfr-positive",
    source_type: "case_event",
    source_authority: "ehr_authoritative",
    policy_status: "model_safe",
  };
  return {
    locked: true,
    patient_id: "patient-1",
    snapshot_id: "snapshot-1",
    snapshot_digest: snapshotDigest,
    state_version: "state-v1",
    validation_id: "validation-1",
    observed_facts: [
      {
        atom_id: "atom-egfr",
        patient_id: "patient-1",
        domain: "tumor_biology",
        category: "observed_fact",
        assertion: "EGFR positive",
        normalized: { code: "EGFR", value: "positive" },
        temporal: { status: "active" },
        model_visibility: "model_safe",
        evidence_refs: [patientRef],
        supporting_evidence_refs: [patientRef],
      },
    ],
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
  };
}

function governedClaimFixture(overrides: Record<string, unknown> = {}) {
  return {
    claim_id: "claim-egfr-therapy",
    knowledge_source_type: "guideline",
    claim_type: "treatment_eligibility",
    action_payload: { kind: "medication", medication_code: "rxnorm:egfr-fixture", medication_name: "EGFR fixture therapy" },
    applicability_conditions: [{ kind: "biomarker_equals", biomarker_code: "EGFR", expected_value: "positive" }],
    exclusion_conditions: [],
    required_predicates: [{ kind: "biomarker_equals", biomarker_code: "EGFR", expected_value: "positive" }],
    region: "US",
    source_version: "v1",
    upstream_evidence_role: "can_drive_recommendation",
    planner_claim_role: "candidate_support",
    allowed_uses: ["candidate_generation"],
    canonical_citation: "Fixture guideline v1",
    ...overrides,
  };
}

function evidenceArtifactFixture(args: { claim?: Record<string, unknown>; structured?: boolean } = {}): EvidenceBundleArtifactV1<Record<string, unknown>> {
  return createEvidenceBundleArtifactV1({
    query: "EGFR therapy context",
    case_id: "case-1",
    items: [
      args.structured === false
        ? {
            source_type: "knowledge_context",
            text: "Prose-only governed evidence must stay non-driving.",
            score: null,
            policy_status: "model_facing",
            citation: "structured:fixture/prose-only",
            metadata: { governed_source_type: "guideline", evidence_role: "can_drive_recommendation", representation: "structured", allowed_uses: ["context_reference"], governance_policy_status: "allowed" },
          }
        : {
            source_type: "knowledge_context",
            text: "Structured governed payload.",
            score: null,
            policy_status: "model_facing",
            citation: "structured:fixture/claim-egfr-therapy",
            metadata: { governed_source_type: "guideline", evidence_role: "can_drive_recommendation", representation: "structured", region: "US", validity: "active", allowed_uses: ["candidate_generation"], governance_policy_status: "allowed" },
            governed_claim: args.claim ?? governedClaimFixture(),
          },
      {
        source_type: "knowledge_chunk",
        text: "Reference-only literature/RAG context.",
        score: null,
        policy_status: "model_facing",
        citation: "doc:reference-only",
        metadata: { evidence_role: "reference_only", representation: "document_rag", record_kind: "document" },
      },
    ],
    excluded_items: [],
    warnings: [],
    policy_summary: { evidence_only: true },
  });
}

function referenceOnlyStructuredArtifactFixture(): EvidenceBundleArtifactV1<Record<string, unknown>> {
  return createEvidenceBundleArtifactV1({
    query: "Reference-only embedded structured claim",
    case_id: "case-1",
    items: [
      {
        source_type: "literature",
        text: "A document/RAG/literature source embeds a structured claim but is still reference-only.",
        score: null,
        policy_status: "model_facing",
        citation: "literature:reference-only-structured",
        metadata: {
          governed_source_type: "guideline",
          evidence_role: "reference_only",
          representation: "document_rag",
          record_kind: "document",
          region: "US",
          validity: "active",
          allowed_uses: ["candidate_generation"],
          governance_policy_status: "allowed",
        },
        governed_claim: governedClaimFixture(),
      },
    ],
    excluded_items: [],
    warnings: [],
    policy_summary: { evidence_only: true },
  });
}

function bindingForArtifact(artifact: EvidenceBundleArtifactV1<Record<string, unknown>>, snapshotDigest = SNAPSHOT_DIGEST): PlannerRunBindingV1 {
  return {
    ...bindingFixture,
    snapshot_digest: snapshotDigest,
    evidence_bundle_id: artifact.evidence_bundle_id,
    evidence_bundle_digest: artifact.evidence_bundle_digest,
  };
}

async function buildStoredContext(args: { artifact?: EvidenceBundleArtifactV1<Record<string, unknown>>; fixedTime?: string; lockedSnapshot?: LockedPatientStateSnapshot } = {}) {
  const artifact = args.artifact ?? evidenceArtifactFixture();
  const binding = args.lockedSnapshot
    ? {
        ...bindingForArtifact(artifact, String(args.lockedSnapshot.snapshot_digest)),
        patient_id: String(args.lockedSnapshot.patient_id),
        snapshot_id: String(args.lockedSnapshot.snapshot_id),
        snapshot_digest: String(args.lockedSnapshot.snapshot_digest),
      }
    : bindingForArtifact(artifact);
  const contextRef = "planner-context-ref-1";
  let storedContext: PlannerContextV1 | undefined;
  let storedPackageRef: string | undefined;
  const tools = createInterventionPlannerTools({
    trustedRuntimeClock: () => args.fixedTime ?? FIXED_TIME,
    trustedPlannerInputResolver(input) {
      return {
        binding: input.binding,
        locked_snapshot: args.lockedSnapshot ?? lockedSnapshotFixture(input.binding.snapshot_digest),
        evidence_bundle: artifact,
        resolver_attestation: {
          snapshot_ref: input.locked_snapshot_ref,
          evidence_bundle_ref: artifact.evidence_bundle_ref,
          snapshot_digest: input.binding.snapshot_digest,
          evidence_bundle_digest: input.binding.evidence_bundle_digest,
          resolved_by: "trusted_host",
        },
      };
    },
    trustedPlannerContextStore: {
      put(context) {
        storedContext = context;
        return contextRef;
      },
      resolve(input) {
        expect(input.planner_context_ref).toBe(contextRef);
        if (!storedContext) throw new Error("missing stored context");
        return storedContext;
      },
    },
    trustedCandidatePackageStore: {
      put(candidatePackage) {
        expect(validateCandidatePackageCanonicalIdentityV1(candidatePackage).ok).toBe(true);
        storedPackageRef = "candidate-package-ref-1";
        return storedPackageRef;
      },
    },
  });
  const build = tools.find((item) => item.name === "pi_intervention_planner.build_context")!;
  const generate = tools.find((item) => item.name === "pi_intervention_planner.generate_candidates")!;
  const built = await build.execute("ctx-for-generate", {
    locked_snapshot_ref: "snapshot-ref-1",
    evidence_bundle_ref: artifact.evidence_bundle_ref,
    binding,
  });
  expect(built.details.status).toBe("passed");
  expect(validatePlannerContextV1(storedContext).ok).toBe(true);
  return { binding, contextRef, storedContext: storedContext!, generate, storedPackageRef: () => storedPackageRef };
}

async function lockedSnapshotFromEvidenceText(text: string): Promise<LockedPatientStateSnapshot> {
  const draft = buildSnapshotDraft({
    patient_id: "patient-1",
    landmark_time: "T0",
    evidence_bundle: {
      items: [{ evidence_id: "mixed-egfr-alk", citation: "case:case-1/mixed-egfr-alk", source_type: "case_event", source_authority: "ehr_authoritative", text, policy_status: "model_safe" }],
    },
  });
  const validation = validateSnapshotDraft(draft);
  expect(validation.valid).toBe(true);
  return lockSnapshotDraft(draft, validation, new InMemorySnapshotStore());
}

function contextWithDigest(context: Omit<PlannerContextV1, "planner_context_id" | "planner_context_digest">): PlannerContextV1 {
  const planner_context_digest = computePlannerContextDigestV1(context);
  return {
    ...context,
    planner_context_id: `planner_context_v1_${planner_context_digest.slice("sha256:".length, "sha256:".length + 32)}`,
    planner_context_digest,
  };
}

type OrganFunctionPredicate = Extract<ClinicalPredicateV1, { kind: "organ_function_threshold" }>;

function organFunctionPredicate(args: {
  measurement_code: string;
  operator?: OrganFunctionPredicate["operator"];
  value: number;
  unit: string;
}): OrganFunctionPredicate {
  return {
    kind: "organ_function_threshold",
    measurement_code: args.measurement_code,
    operator: args.operator ?? ">=",
    value: args.value,
    unit: args.unit,
  };
}

function organFunctionClaimFixture(predicate: OrganFunctionPredicate, overrides: Record<string, unknown> = {}) {
  return governedClaimFixture({
    claim_id: `claim-${predicate.measurement_code.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-organ-function`,
    claim_type: "organ_function_eligibility",
    action_payload: { kind: "diagnostic_test", test_code: "organ_function_review", test_name: "Organ function review" },
    applicability_conditions: [],
    required_predicates: [predicate],
    canonical_citation: `Fixture organ function threshold ${predicate.measurement_code}`,
    ...overrides,
  });
}

function patientOrganFunctionPredicate(args: {
  measurement_code: string;
  value: number;
  unit: string;
  ref?: string;
  status?: "satisfied" | "not_satisfied" | "unknown";
}) {
  const ref = args.ref ?? `case_event/ehr_authoritative/${args.measurement_code.toLowerCase()}-${String(args.value).replace(".", "-")}`;
  return {
    predicate: organFunctionPredicate(args),
    status: args.status ?? "satisfied",
    patient_evidence_refs: [ref],
    reason_codes: ["unit_regression_fixture"],
  };
}

function organFunctionContext(args: {
  claimPredicate: OrganFunctionPredicate;
  patientPredicates: ReturnType<typeof patientOrganFunctionPredicate>[];
  claimOverrides?: Record<string, unknown>;
}): PlannerContextV1 {
  const claim = organFunctionClaimFixture(args.claimPredicate, args.claimOverrides);
  const patient_evidence_refs = [...new Set(args.patientPredicates.flatMap((item) => item.patient_evidence_refs))];
  return contextWithDigest({
    schema_version: "planner_context.v1",
    binding: bindingFixture,
    governed_claims: [claim],
    patient_evidence_refs,
    source_partitions: [{
      partition: "governed_claim",
      source_ref: claim.canonical_citation,
      reason_codes: ["structured_governed_claim"],
      source_type: "guideline",
      planner_claim_role: "candidate_support",
    }],
    patient_predicates: args.patientPredicates,
    missing_prerequisites: [],
    warnings: [],
    policy_summary: { context_only: true },
  });
}

function matchOrganFunctionContext(context: PlannerContextV1) {
  return matchGovernedClaimsCanonicalV1({
    context,
    binding: bindingFixture,
    generated_from: "non_production_direct_context_compat",
    additional_reason_codes: ["direct_planner_context_untrusted_compat"],
  });
}

describe("generate_candidates Goal 2", () => {
  it("returns unavailable without a trusted planner context resolver", async () => {
    const result = await createInterventionPlannerTools().find((item) => item.name === "pi_intervention_planner.generate_candidates")!.execute("gen-no-resolver", {
      binding: bindingFixture,
      planner_context_ref: "planner-context-ref-1",
    });
    expect(result.details.status).toBe("unavailable");
    expect(result.details.reason_codes).toContain("trusted_planner_context_resolver_unavailable");
    expect(result.details.candidate_package).toBeUndefined();
  });

  it("blocks direct planner context in production and enforces planner_context_ref XOR planner_context", async () => {
    const { binding, contextRef, storedContext, generate } = await buildStoredContext();
    const direct = await generate.execute("gen-direct-blocked", { binding, planner_context: storedContext });
    expect(direct.details.status).toBe("blocked");
    expect(direct.details.reason_codes).toContain("direct_planner_context_untrusted");

    const both = await generate.execute("gen-xor-blocked", { binding, planner_context_ref: contextRef, planner_context: storedContext });
    expect(both.details.status).toBe("blocked");
    expect(both.details.reason_codes).toContain("planner_context_ref_direct_context_mutually_exclusive");
    expect(both.details.candidate_package).toBeUndefined();
  });

  it("rejects stale direct planner context digests in explicit compatibility mode", async () => {
    const { binding, storedContext } = await buildStoredContext();
    const compatGenerate = createInterventionPlannerTools({ allowDirectPlannerContextCompat: true, trustedRuntimeClock: () => FIXED_TIME }).find((item) => item.name === "pi_intervention_planner.generate_candidates")!;
    const staleContext = {
      ...storedContext,
      planner_context_digest: "sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    };
    const result = await compatGenerate.execute("gen-stale-direct-context", { binding, planner_context: staleContext });
    expect(result.details.status).toBe("blocked");
    expect(result.details.reason_codes).toContain("planner_context_digest_mismatch");
    expect(result.details.reason_codes).toContain("planner_context_integrity_or_lineage_blocked");
    expect(result.details.candidate_package).toBeUndefined();
  });

  it("generates complete canonical CandidatePackageV1 from resolver-proven context and fixed runtime clock", async () => {
    const { binding, contextRef, generate, storedPackageRef } = await buildStoredContext();
    const result = await generate.execute("gen-happy", { binding, planner_context_ref: contextRef });
    expect(result.details.status).toBe("passed");
    expect(result.details.reason_codes).toContain("canonical_matcher_recomputed_from_trusted_context");
    expect(result.details.reason_codes).toContain("resolver_proven_planner_context");
    expect(result.details.candidate_package_ref).toBe("candidate-package-ref-1");
    expect(storedPackageRef()).toBe("candidate-package-ref-1");

    const pkg = result.details.candidate_package as any;
    expect(validateCandidatePackageCanonicalIdentityV1(pkg).ok).toBe(true);
    expect(pkg.generated_at).toBe(FIXED_TIME);
    expect(pkg.policy_summary.resolver_proven).toBe(true);
    expect(pkg.readiness_buckets.ready_for_safety_review).toHaveLength(1);
    expect(pkg.readiness_buckets.reference_only).toHaveLength(1);
    const ready = pkg.candidates.find((candidate: any) => candidate.candidate_category === "ready_for_safety_review");
    expect(ready).toMatchObject({ requires_safety_review: true, action: { kind: "medication" } });
    expect(ready.patient_evidence_refs).toEqual(expect.arrayContaining(["case_event/ehr_authoritative/egfr-positive"]));
    expect(ready.knowledge_supports).toEqual(expect.arrayContaining([expect.objectContaining({ upstream_evidence_role: "can_drive_recommendation", planner_claim_role: "candidate_support" })]));
    for (const candidate of pkg.candidates) {
      const bucketCount = Object.values(pkg.readiness_buckets).filter((ids: any) => ids.includes(candidate.candidate_id)).length;
      expect(bucketCount).toBe(1);
    }
  });

  it("keeps candidate ids/package id time-independent while package digest covers generated_at", async () => {
    const first = await buildStoredContext({ fixedTime: FIXED_TIME });
    const firstResult = await first.generate.execute("gen-t0", { binding: first.binding, planner_context_ref: first.contextRef });
    const secondTools = createInterventionPlannerTools({
      trustedRuntimeClock: () => LATER_TIME,
      trustedPlannerContextStore: { resolve: () => first.storedContext },
    });
    const secondGenerate = secondTools.find((item) => item.name === "pi_intervention_planner.generate_candidates")!;
    const secondResult = await secondGenerate.execute("gen-t1", { binding: first.binding, planner_context_ref: first.contextRef });
    const pkg0 = firstResult.details.candidate_package as any;
    const pkg1 = secondResult.details.candidate_package as any;
    expect(pkg1.generated_at).toBe(LATER_TIME);
    expect(pkg1.candidates.map((candidate: any) => candidate.candidate_id)).toEqual(pkg0.candidates.map((candidate: any) => candidate.candidate_id));
    expect(pkg1.candidate_package_id).toBe(pkg0.candidate_package_id);
    expect(pkg1.package_digest).not.toBe(pkg0.package_digest);
  });

  it("returns the authoritative first stored candidate package on semantic replay", async () => {
    const first = await buildStoredContext({ fixedTime: FIXED_TIME });
    let authoritative: any;
    const store = {
      put(candidatePackage: any) {
        authoritative ??= structuredClone(candidatePackage);
        return "candidate-package-ref-authoritative";
      },
      resolve() {
        return structuredClone(authoritative);
      },
    };
    const createGenerate = (time: string) => createInterventionPlannerTools({
      trustedRuntimeClock: () => time,
      trustedPlannerContextStore: { resolve: () => first.storedContext },
      trustedCandidatePackageStore: store,
    }).find((item) => item.name === "pi_intervention_planner.generate_candidates")!;

    const firstResult = await createGenerate(FIXED_TIME).execute("gen-authoritative-t0", { binding: first.binding, planner_context_ref: first.contextRef });
    const replayResult = await createGenerate(LATER_TIME).execute("gen-authoritative-t1", { binding: first.binding, planner_context_ref: first.contextRef });

    expect(firstResult.details.status).toBe("passed");
    expect(replayResult.details.status).toBe("passed");
    expect(replayResult.details.candidate_package).toEqual(firstResult.details.candidate_package);
    expect((replayResult.details.candidate_package as any).generated_at).toBe(FIXED_TIME);
  });

  it("turns missing prerequisites into missing-information candidates without fabricating actions", async () => {
    const missingClaim = governedClaimFixture({
      claim_id: "claim-alk-therapy",
      required_predicates: [{ kind: "biomarker_equals", biomarker_code: "ALK", expected_value: "positive" }],
      applicability_conditions: [{ kind: "biomarker_equals", biomarker_code: "ALK", expected_value: "positive" }],
    });
    const { binding, contextRef, generate } = await buildStoredContext({ artifact: evidenceArtifactFixture({ claim: missingClaim }) });
    const result = await generate.execute("gen-missing", { binding, planner_context_ref: contextRef });
    const pkg = result.details.candidate_package as any;
    expect(result.details.planning_outcome).toBe("missing_information");
    expect(pkg.readiness_buckets.ready_for_safety_review).toEqual([]);
    expect(pkg.readiness_buckets.blocked_by_missing_information).toHaveLength(1);
    const missing = pkg.candidates.find((candidate: any) => candidate.candidate_category === "blocked_by_missing_information");
    expect(missing.action).toBeUndefined();
    expect(missing.requires_safety_review).toBe(false);
    expect(missing.missing_information).toEqual(expect.arrayContaining(["biomarker_equals:ALK=positive"]));
  });

  it("does not satisfy or generate ready candidates from organ-function thresholds with incomparable units", async () => {
    const claimPredicate = organFunctionPredicate({ measurement_code: "creatinine", operator: ">=", value: 2, unit: "mg/dL" });
    const context = organFunctionContext({
      claimPredicate,
      patientPredicates: [patientOrganFunctionPredicate({ measurement_code: "creatinine", value: 88, unit: "µmol/L" })],
    });
    const label = "organ_function_threshold:creatinine>=2mg/dL";

    const match = matchOrganFunctionContext(context);
    expect(match.matches).toEqual([]);
    expect(match.conflicts).toHaveLength(1);
    expect(match.conflicts[0]?.conflicts).toEqual(expect.arrayContaining([label]));
    expect(match.conflicts[0]?.satisfied_predicates).not.toContain(label);

    const compatGenerate = createInterventionPlannerTools({ allowDirectPlannerContextCompat: true, trustedRuntimeClock: () => FIXED_TIME }).find((item) => item.name === "pi_intervention_planner.generate_candidates")!;
    const result = await compatGenerate.execute("gen-creatinine-unit-mismatch", { binding: bindingFixture, planner_context: context });
    const pkg = result.details.candidate_package as any;
    expect(result.details.status).toBe("passed");
    expect(result.details.planning_outcome).not.toBe("actionable_candidates");
    expect(pkg.readiness_buckets.ready_for_safety_review).toEqual([]);
    expect(pkg.readiness_buckets.abstain).toHaveLength(1);
    const abstain = pkg.candidates.find((candidate: any) => candidate.candidate_category === "abstain");
    expect(abstain.action).toBeUndefined();
    expect(abstain.missing_information).toEqual(expect.arrayContaining([label]));
  });

  it("supports explicit creatinine conversion before organ-function threshold comparison", async () => {
    const claimPredicate = organFunctionPredicate({ measurement_code: "creatinine", operator: ">=", value: 100, unit: "µmol/L" });
    const context = organFunctionContext({
      claimPredicate,
      patientPredicates: [patientOrganFunctionPredicate({ measurement_code: "creatinine", value: 2, unit: "mg/dL" })],
    });
    const label = "organ_function_threshold:creatinine>=100µmol/L";

    const match = matchOrganFunctionContext(context);
    expect(match.matches).toHaveLength(1);
    expect(match.matches[0]?.satisfied_predicates).toContain(label);

    const compatGenerate = createInterventionPlannerTools({ allowDirectPlannerContextCompat: true, trustedRuntimeClock: () => FIXED_TIME }).find((item) => item.name === "pi_intervention_planner.generate_candidates")!;
    const result = await compatGenerate.execute("gen-creatinine-converted", { binding: bindingFixture, planner_context: context });
    const pkg = result.details.candidate_package as any;
    expect(result.details.planning_outcome).toBe("actionable_candidates");
    expect(pkg.readiness_buckets.ready_for_safety_review).toHaveLength(1);
    expect(pkg.candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({
        candidate_category: "ready_for_safety_review",
        action: expect.objectContaining({ kind: "diagnostic_test", test_code: "organ_function_review" }),
      }),
    ]));
  });

  it("treats unknown-unit organ-function evidence as missing even when predicate status is unknown", async () => {
    const claimPredicate = organFunctionPredicate({ measurement_code: "creatinine", operator: ">=", value: 2, unit: "mg/dL" });
    const context = organFunctionContext({
      claimPredicate,
      patientPredicates: [patientOrganFunctionPredicate({ measurement_code: "creatinine", value: 3, unit: "unknown", status: "unknown" })],
    });
    const label = "organ_function_threshold:creatinine>=2mg/dL";

    const match = matchOrganFunctionContext(context);
    expect(match.matches).toEqual([]);
    expect(match.conflicts).toEqual([]);
    expect(match.missing_prerequisites).toHaveLength(1);
    expect(match.missing_prerequisites[0]?.missing_prerequisites).toEqual(expect.arrayContaining([label]));
    expect(match.missing_prerequisites[0]?.satisfied_predicates).not.toContain(label);

    const compatGenerate = createInterventionPlannerTools({ allowDirectPlannerContextCompat: true, trustedRuntimeClock: () => FIXED_TIME }).find((item) => item.name === "pi_intervention_planner.generate_candidates")!;
    const result = await compatGenerate.execute("gen-creatinine-unknown-unit-status", { binding: bindingFixture, planner_context: context });
    const pkg = result.details.candidate_package as any;
    expect(result.details.planning_outcome).toBe("missing_information");
    expect(pkg.readiness_buckets.ready_for_safety_review).toEqual([]);
    expect(pkg.readiness_buckets.blocked_by_missing_information).toHaveLength(1);
    const blocked = pkg.candidates.find((candidate: any) => candidate.candidate_category === "blocked_by_missing_information");
    expect(blocked.action).toBeUndefined();
    expect(blocked.missing_information).toEqual(expect.arrayContaining([label]));
  });

  it("classifies organ-function same-unit, unsupported-unit, unknown-unit, and mixed-unit cases fail-closed", () => {
    const cases = [
      {
        name: "same-unit threshold true",
        claim: organFunctionPredicate({ measurement_code: "eGFR", operator: ">=", value: 60, unit: "mL/min/1.73m2" }),
        patient: [patientOrganFunctionPredicate({ measurement_code: "eGFR", value: 62, unit: "mL/min/1.73m2" })],
        expected: "match",
      },
      {
        name: "same-unit threshold false",
        claim: organFunctionPredicate({ measurement_code: "eGFR", operator: ">=", value: 60, unit: "mL/min/1.73m2" }),
        patient: [patientOrganFunctionPredicate({ measurement_code: "eGFR", value: 42, unit: "mL/min/1.73m2" })],
        expected: "conflict",
      },
      {
        name: "unsupported known unit pair",
        claim: organFunctionPredicate({ measurement_code: "creatinine", operator: ">=", value: 2, unit: "mg/dL" }),
        patient: [patientOrganFunctionPredicate({ measurement_code: "creatinine", value: 3, unit: "IU/L" })],
        expected: "conflict",
      },
      {
        name: "unknown unit only",
        claim: organFunctionPredicate({ measurement_code: "creatinine", operator: ">=", value: 2, unit: "mg/dL" }),
        patient: [patientOrganFunctionPredicate({ measurement_code: "creatinine", value: 3, unit: "unknown" })],
        expected: "missing",
      },
      {
        name: "mixed unknown and threshold-false comparable evidence",
        claim: organFunctionPredicate({ measurement_code: "creatinine", operator: ">=", value: 2, unit: "mg/dL" }),
        patient: [
          patientOrganFunctionPredicate({ measurement_code: "creatinine", value: 3, unit: "unknown", ref: "case_event/ehr_authoritative/creatinine-unknown" }),
          patientOrganFunctionPredicate({ measurement_code: "creatinine", value: 88, unit: "µmol/L", ref: "case_event/ehr_authoritative/creatinine-si-low" }),
        ],
        expected: "conflict",
      },
    ] as const;

    for (const item of cases) {
      const context = organFunctionContext({ claimPredicate: item.claim, patientPredicates: [...item.patient] });
      const label = `organ_function_threshold:${item.claim.measurement_code}${item.claim.operator}${item.claim.value}${item.claim.unit}`;
      const match = matchOrganFunctionContext(context);
      if (item.expected === "match") {
        expect(match.matches, item.name).toHaveLength(1);
        expect(match.matches[0]?.satisfied_predicates, item.name).toContain(label);
      } else {
        expect(match.matches, item.name).toEqual([]);
        expect(match.conflicts.flatMap((entry) => entry.satisfied_predicates), item.name).not.toContain(label);
        expect(match.missing_prerequisites.flatMap((entry) => entry.satisfied_predicates), item.name).not.toContain(label);
        if (item.expected === "conflict") {
          expect(match.conflicts, item.name).toHaveLength(1);
          expect(match.conflicts[0]?.conflicts, item.name).toEqual(expect.arrayContaining([label]));
        } else {
          expect(match.missing_prerequisites, item.name).toHaveLength(1);
          expect(match.missing_prerequisites[0]?.missing_prerequisites, item.name).toEqual(expect.arrayContaining([label]));
        }
      }
    }
  });

  it("does not generate an EGFR-positive candidate from mixed EGFR-negative and ALK-positive patient evidence", async () => {
    const lockedSnapshot = await lockedSnapshotFromEvidenceText("EGFR is negative and ALK is positive");
    expect(lockedSnapshot.observed_facts[0]?.normalized).toMatchObject({ code: "EGFR", value: "negative" });

    const { binding, contextRef, storedContext, generate } = await buildStoredContext({ lockedSnapshot });
    expect(storedContext.patient_predicates).not.toEqual(expect.arrayContaining([
      expect.objectContaining({
        status: "satisfied",
        predicate: expect.objectContaining({ kind: "biomarker_equals", biomarker_code: "EGFR", expected_value: "positive" }),
      }),
    ]));

    const result = await generate.execute("gen-mixed-biomarker", { binding, planner_context_ref: contextRef });
    expect(result.details.status).toBe("passed");
    expect(result.details.planning_outcome).not.toBe("actionable_candidates");
    const pkg = result.details.candidate_package as any;
    expect(pkg.readiness_buckets.ready_for_safety_review).toEqual([]);
    expect(pkg.candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({
        candidate_category: "abstain",
        missing_information: expect.arrayContaining(["biomarker_equals:EGFR=positive"]),
      }),
    ]));
    expect(pkg.candidates.some((candidate: any) => candidate.action?.medication_code === "rxnorm:egfr-fixture")).toBe(false);
  });

  it("does not upgrade reference-only RAG, literature, cohort, or hypothesis-generating material to actionable", async () => {
    const embeddedReferenceOnly = await buildStoredContext({ artifact: referenceOnlyStructuredArtifactFixture() });
    expect(embeddedReferenceOnly.storedContext.governed_claims).toEqual([]);
    expect(embeddedReferenceOnly.storedContext.source_partitions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        partition: "reference_only",
        reason_codes: expect.arrayContaining(["reference_only_source_with_structured_claim_not_candidate_driving"]),
      }),
    ]));
    const embeddedReferenceOnlyResult = await embeddedReferenceOnly.generate.execute("gen-reference-only-embedded-structured", {
      binding: embeddedReferenceOnly.binding,
      planner_context_ref: embeddedReferenceOnly.contextRef,
    });
    const embeddedReferenceOnlyPkg = embeddedReferenceOnlyResult.details.candidate_package as any;
    expect(embeddedReferenceOnlyResult.details.planning_outcome).toBe("reference_only");
    expect(embeddedReferenceOnlyPkg.readiness_buckets.ready_for_safety_review).toEqual([]);
    expect(embeddedReferenceOnlyPkg.readiness_buckets.reference_only).toHaveLength(1);

    const hypothesis = await buildStoredContext({ artifact: evidenceArtifactFixture({ claim: governedClaimFixture({ upstream_evidence_role: "hypothesis_generating" }) }) });
    const hypothesisResult = await hypothesis.generate.execute("gen-hypothesis", { binding: hypothesis.binding, planner_context_ref: hypothesis.contextRef });
    const hypothesisPkg = hypothesisResult.details.candidate_package as any;
    expect(hypothesisPkg.readiness_buckets.ready_for_safety_review).toEqual([]);
    expect(hypothesisPkg.readiness_buckets.reference_only.length).toBeGreaterThan(0);

    const binding = bindingFixture;
    const cohortContext = contextWithDigest({
      schema_version: "planner_context.v1",
      binding,
      governed_claims: [governedClaimFixture()],
      patient_evidence_refs: ["case_event/cohort_memory/cohort-egfr"],
      source_partitions: [{ partition: "governed_claim", source_ref: "structured:fixture/claim-egfr-therapy", reason_codes: ["structured_governed_claim"], source_type: "guideline", planner_claim_role: "candidate_support" }],
      patient_predicates: [{
        predicate: { kind: "biomarker_equals", biomarker_code: "EGFR", expected_value: "positive" },
        status: "satisfied",
        patient_evidence_refs: ["case_event/cohort_memory/cohort-egfr"],
        reason_codes: ["cohort_memory_is_hypothesis_generating"],
      }],
      missing_prerequisites: [],
      warnings: [],
      policy_summary: { context_only: true },
    });
    const compatGenerate = createInterventionPlannerTools({ allowDirectPlannerContextCompat: true, trustedRuntimeClock: () => FIXED_TIME }).find((item) => item.name === "pi_intervention_planner.generate_candidates")!;
    const cohortResult = await compatGenerate.execute("gen-cohort", { binding, planner_context: cohortContext });
    const cohortPkg = cohortResult.details.candidate_package as any;
    expect(cohortResult.details.status).toBe("passed");
    expect(cohortPkg.policy_summary.resolver_proven).toBe(false);
    expect(cohortPkg.readiness_buckets.ready_for_safety_review).toEqual([]);
    expect(cohortPkg.readiness_buckets.blocked_by_missing_information).toHaveLength(1);
    expect(cohortPkg.candidates[0].missing_information).toContain("allowlisted_patient_evidence");
    expect(cohortResult.details.warnings).toContain("non_production_direct_planner_context_compat_used");
  });
});
