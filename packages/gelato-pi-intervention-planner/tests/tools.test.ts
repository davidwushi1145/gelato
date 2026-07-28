import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createEvidenceBundleArtifactV1, computeSafetyFeedbackDigestV1, INTERVENTION_PLANNER_RUNTIME_TOOL_NAMES, resolveRetiredInterventionPlannerToolName, validateGovernedClaimMatchResultV1, validatePlannerContextV1, type CandidatePackageV1, type EvidenceBundleArtifactV1, type PlannerContextV1, type PlannerRunBindingV1 } from "@gelato/schemas";
import { createOncoloopInterventionPlannerExtension } from "../src/index.ts";
import { PUBLIC_INTERVENTION_PLANNER_TOOL_NAMES } from "../src/types.ts";
import { TOOL_PARAM_SCHEMAS } from "../src/schemas.ts";
import { createInterventionPlannerTools } from "../src/tools/intervention-planner-tools.ts";
import { bindingFixture, candidatePackageFixture, safetyFeedbackFixture, TOOL_NAMES, tool } from "./fixtures.ts";

const SNAPSHOT_DIGEST = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function lockedSnapshotFixture(snapshotDigest = SNAPSHOT_DIGEST) {
  const patientRef = {
    evidence_id: "egfr-positive",
    citation: "case:case-1/egfr-positive",
    source_type: "case_event",
    source_authority: "ehr_authoritative",
    policy_status: "model_safe",
  };
  const knowledgeRef = {
    evidence_id: "governed-knowledge",
    citation: "structured:fixture/claim_egfr",
    source_type: "knowledge_context",
    source_authority: "governed_knowledge_context",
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
        basis_evidence_refs: [knowledgeRef],
      },
      {
        atom_id: "atom-knowledge-not-patient",
        patient_id: "patient-1",
        domain: "tumor_biology",
        category: "inferred_state",
        assertion: "Knowledge-only reference must not count as patient evidence",
        normalized: { code: "ALK", value: "negative" },
        temporal: { status: "active" },
        model_visibility: "model_safe",
        evidence_refs: [knowledgeRef],
        supporting_evidence_refs: [knowledgeRef],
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

function evidenceArtifactFixture(args: { structured?: boolean; claim?: Record<string, unknown> } = {}): EvidenceBundleArtifactV1<Record<string, unknown>> {
  const structured = args.structured ?? true;
  return createEvidenceBundleArtifactV1({
    query: "EGFR therapy context",
    case_id: "case-1",
    items: [
      structured
        ? {
            source_type: "knowledge_context",
            text: "Structured governed payload present but text must not be parsed.",
            score: null,
            policy_status: "model_facing",
            citation: "structured:fixture/claim-egfr-therapy",
            metadata: {
              governed_source_type: "guideline",
              evidence_role: "can_drive_recommendation",
              representation: "structured",
              region: "US",
              validity: "active",
              allowed_uses: ["candidate_generation"],
              governance_policy_status: "allowed",
            },
            governed_claim: args.claim ?? governedClaimFixture(),
          }
        : {
            source_type: "knowledge_context",
            text: "Prose-only governed evidence must stay non-driving.",
            score: null,
            policy_status: "model_facing",
            citation: "structured:fixture/prose-only",
            metadata: {
              governed_source_type: "guideline",
              evidence_role: "can_drive_recommendation",
              representation: "structured",
              region: "US",
              validity: "active",
              allowed_uses: ["context_reference"],
              governance_policy_status: "allowed",
            },
          },
      {
        source_type: "knowledge_chunk",
        text: "Reference-only literature.",
        score: null,
        policy_status: "model_facing",
        citation: "doc:reference-only",
        metadata: { evidence_role: "reference_only", representation: "document_rag", record_kind: "document" },
      },
    ],
    excluded_items: [{ source_type: "knowledge_context", policy_status: "blocked", citation: "audit:blocked", reason: "blocked upstream" }],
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

describe("intervention-planner Phase 0 public tools", () => {
  it("exposes exactly the five pi_intervention_planner runtime tools and no retired callable names", () => {
    const tools = createInterventionPlannerTools();
    expect(tools.map((item) => item.name)).toEqual([...TOOL_NAMES]);
    expect(PUBLIC_INTERVENTION_PLANNER_TOOL_NAMES).toEqual(INTERVENTION_PLANNER_RUNTIME_TOOL_NAMES);
    for (const retired of [
      "oncoloop_intervention_context_build",
      "oncoloop_guideline_match",
      "oncoloop_intervention_candidates_generate",
      "oncoloop_intervention_context_rank",
      "oncoloop_intervention_revision_from_safety",
    ]) {
      expect(tools.some((item) => item.name === retired)).toBe(false);
      expect(resolveRetiredInterventionPlannerToolName(retired)).toMatchObject({ callable: false, status: "removed" });
    }
  });

  it("keeps public schemas ref/binding based without context_mode, match_guidelines, direct resolved inputs, or forged match fields", () => {
    const serialized = JSON.stringify(TOOL_PARAM_SCHEMAS);
    expect(serialized).not.toContain("context_mode");
    expect(serialized).not.toContain("match_guidelines");
    expect(serialized).not.toContain("guideline_match");
    expect(serialized).not.toContain("claim_match");
    expect(serialized).not.toContain("ResolvedPlannerInputs");
    expect(serialized).not.toContain("resolver_attestation");
    expect(Object.keys(TOOL_PARAM_SCHEMAS)).toEqual([...TOOL_NAMES]);
  });

  it("uses closed top-level schemas and fails closed for unknown public arguments", async () => {
    for (const item of createInterventionPlannerTools()) {
      const result = await item.execute(`unknown-${item.name}`, { unexpected: true } as never);
      expect(result.details.status, item.name).toBe("failed");
      expect(result.details.reason, item.name).toMatch(/unknown top-level key/);
    }
  });

  it("rejects forged nested planner binding fields before trusted resolver handoff", async () => {
    const result = await tool("pi_intervention_planner.build_context").execute("ctx-forged-binding", {
      locked_snapshot_ref: "snapshot-ref-1",
      evidence_bundle_ref: "evidence-ref-1",
      binding: {
        ...bindingFixture,
        resolver_attestation: { resolved_by: "trusted_host" },
      },
    } as never);
    expect(result.details.status).toBe("failed");
    expect(result.details.reason).toMatch(/binding rejected unknown key\(s\): resolver_attestation/);
  });

  it("rejects traversal-like public refs before trusted resolver handoff", async () => {
    let resolverCalled = false;
    const [buildContext] = createInterventionPlannerTools({
      trustedPlannerInputResolver() {
        resolverCalled = true;
        throw new Error("resolver must not be called for malformed refs");
      },
    });

    const result = await buildContext.execute("ctx-traversal-ref", {
      locked_snapshot_ref: "../secret",
      evidence_bundle_ref: "evidence-ref-1",
      binding: bindingFixture,
    });

    expect(result.details.status).toBe("failed");
    expect(result.details.reason).toMatch(/locked_snapshot_ref.*pattern/);
    expect(resolverCalled).toBe(false);
  });

  it("sanitizes binding objects passed to the trusted resolver closure", async () => {
    const artifact = evidenceArtifactFixture();
    const binding = bindingForArtifact(artifact);
    const pollutedBinding = { ...bindingFixture } as typeof bindingFixture & { resolver_attestation?: unknown };
    Object.assign(pollutedBinding, binding);
    Object.defineProperty(pollutedBinding, "resolver_attestation", {
      value: { resolved_by: "trusted_host" },
      enumerable: false,
    });
    let capturedBinding: unknown;
    const [buildContext] = createInterventionPlannerTools({
      trustedPlannerInputResolver(input) {
        capturedBinding = input.binding;
        return {
          binding: input.binding,
          locked_snapshot: lockedSnapshotFixture(input.binding.snapshot_digest),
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
    });

    const result = await buildContext.execute("ctx-sanitized-binding", {
      locked_snapshot_ref: "snapshot-ref-1",
      evidence_bundle_ref: artifact.evidence_bundle_ref,
      binding: pollutedBinding,
    });
    expect(result.details.status).toBe("passed");
    expect(capturedBinding).toEqual(binding);
    expect("resolver_attestation" in (capturedBinding as Record<string, unknown>)).toBe(false);
  });

  it("build_context requires trusted host resolver and never trusts direct JSON compatibility paths by default", async () => {
    const result = await tool("pi_intervention_planner.build_context").execute("ctx-no-resolver", {
      locked_snapshot_ref: "snapshot-ref-1",
      evidence_bundle_ref: "evidence-ref-1",
      binding: bindingFixture,
    });
    expect(result.details.status).toBe("unavailable");
    expect(result.details.reason_codes).toContain("trusted_resolver_unavailable");
  });

  it("build_context returns a valid deterministic PlannerContextV1 from resolver-proven snapshot and governed evidence", async () => {
    const artifact = evidenceArtifactFixture();
    const binding = bindingForArtifact(artifact);
    const [buildContext] = createInterventionPlannerTools({
      trustedPlannerInputResolver(input) {
        return {
          binding: input.binding,
          locked_snapshot: lockedSnapshotFixture(input.binding.snapshot_digest),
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
          expect(validatePlannerContextV1(context).ok).toBe(true);
          return "planner-context-ref-1";
        },
      },
    });

    const result = await buildContext.execute("ctx-happy", {
      locked_snapshot_ref: "snapshot-ref-1",
      evidence_bundle_ref: artifact.evidence_bundle_ref,
      binding,
    });

    expect(result.details.status).toBe("passed");
    expect(result.details.execution_status).toBe("passed");
    expect(result.details.planner_context_ref).toBe("planner-context-ref-1");
    expect(result.details.candidate_package).toBeUndefined();
    expect(validatePlannerContextV1(result.details.context).ok).toBe(true);
    const context = result.details.context as any;
    expect(context.planner_context_digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(context.governed_claims).toHaveLength(1);
    expect(context.patient_evidence_refs).toContain("case_event/ehr_authoritative/egfr-positive");
    expect(context.patient_evidence_refs.join(" ")).not.toContain("governed-knowledge");
    expect(context.source_partitions).toEqual(expect.arrayContaining([
      expect.objectContaining({ partition: "governed_claim" }),
      expect.objectContaining({ partition: "reference_only", reason_codes: expect.arrayContaining(["reference_only_no_structured_claim"]) }),
      expect.objectContaining({ partition: "excluded" }),
    ]));
  });

  it("build_context classifies prose-only governed evidence without generating reference-only candidates", async () => {
    const artifact = evidenceArtifactFixture({ structured: false });
    const binding = bindingForArtifact(artifact);
    const [buildContext] = createInterventionPlannerTools({
      trustedPlannerInputResolver(input) {
        return {
          binding: input.binding,
          locked_snapshot: lockedSnapshotFixture(input.binding.snapshot_digest),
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
    });

    const result = await buildContext.execute("ctx-prose-only", {
      locked_snapshot_ref: "snapshot-ref-1",
      evidence_bundle_ref: artifact.evidence_bundle_ref,
      binding,
    });

    expect(result.details.status).toBe("passed");
    const context = result.details.context as any;
    expect(context.governed_claims).toEqual([]);
    expect(context.missing_prerequisites).toContain("missing_structured_governed_claim");
    expect(context.source_partitions).toEqual(expect.arrayContaining([
      expect.objectContaining({ partition: "missing_prerequisites", reason_codes: expect.arrayContaining(["missing_structured_governed_claim"]) }),
      expect.objectContaining({ partition: "reference_only" }),
    ]));
    expect(JSON.stringify(result.details)).not.toContain("reference-only candidate");
    expect(result.details.candidate_package).toBeUndefined();
  });

  it("build_context fails closed on resolver and evidence artifact mismatches", async () => {
    const artifact = evidenceArtifactFixture();
    const binding = bindingForArtifact(artifact);
    const [snapshotMismatch] = createInterventionPlannerTools({
      trustedPlannerInputResolver(input) {
        return {
          binding: input.binding,
          locked_snapshot: lockedSnapshotFixture(input.binding.snapshot_digest),
          evidence_bundle: artifact,
          resolver_attestation: {
            snapshot_ref: "different-snapshot-ref",
            evidence_bundle_ref: artifact.evidence_bundle_ref,
            snapshot_digest: input.binding.snapshot_digest,
            evidence_bundle_digest: input.binding.evidence_bundle_digest,
            resolved_by: "trusted_host",
          },
        };
      },
    });
    const mismatchResult = await snapshotMismatch.execute("ctx-snapshot-mismatch", {
      locked_snapshot_ref: "snapshot-ref-1",
      evidence_bundle_ref: artifact.evidence_bundle_ref,
      binding,
    });
    expect(mismatchResult.details.status).toBe("failed");
    expect(mismatchResult.details.reason).toContain("resolver_snapshot_ref_mismatch");

    const tamperedArtifact = { ...artifact, bundle: { ...artifact.bundle, query: "tampered" } };
    const [tampered] = createInterventionPlannerTools({
      trustedPlannerInputResolver(input) {
        return {
          binding: input.binding,
          locked_snapshot: lockedSnapshotFixture(input.binding.snapshot_digest),
          evidence_bundle: tamperedArtifact,
          resolver_attestation: {
            snapshot_ref: input.locked_snapshot_ref,
            evidence_bundle_ref: artifact.evidence_bundle_ref,
            snapshot_digest: input.binding.snapshot_digest,
            evidence_bundle_digest: input.binding.evidence_bundle_digest,
            resolved_by: "trusted_host",
          },
        };
      },
    });
    const tamperedResult = await tampered.execute("ctx-tampered", {
      locked_snapshot_ref: "snapshot-ref-1",
      evidence_bundle_ref: artifact.evidence_bundle_ref,
      binding,
    });
    expect(tamperedResult.details.status).toBe("failed");
    expect(tamperedResult.details.reason).toContain("evidence_bundle_artifact_invalid");
  });

  it("match_governed_claims requires resolver-proven planner_context_ref in production/default mode", async () => {
    const artifact = evidenceArtifactFixture();
    const binding = bindingForArtifact(artifact);
    const contextRef = "planner-context-ref-1";
    let storedContext: PlannerContextV1 | undefined;
    const tools = createInterventionPlannerTools({
      trustedPlannerInputResolver(input) {
        return {
          binding: input.binding,
          locked_snapshot: lockedSnapshotFixture(input.binding.snapshot_digest),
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
          expect(input.binding).toEqual(binding);
          if (!storedContext) throw new Error("missing stored context");
          return storedContext;
        },
      },
    });
    const build = tools.find((item) => item.name === "pi_intervention_planner.build_context")!;
    const match = tools.find((item) => item.name === "pi_intervention_planner.match_governed_claims")!;
    const built = await build.execute("ctx-for-match", {
      locked_snapshot_ref: "snapshot-ref-1",
      evidence_bundle_ref: artifact.evidence_bundle_ref,
      binding,
    });
    expect(built.details.status).toBe("passed");

    const directBlocked = await match.execute("match-direct-blocked", {
      binding,
      planner_context: built.details.context,
    });
    expect(directBlocked.details.status).toBe("blocked");
    expect(directBlocked.details.reason_codes).toContain("direct_planner_context_untrusted");
    expect(directBlocked.details.governed_claim_match).toBeUndefined();

    const matched = await match.execute("match-ref", {
      binding,
      planner_context_ref: contextRef,
    });
    expect(matched.details.status).toBe("passed");
    expect(validateGovernedClaimMatchResultV1(matched.details.governed_claim_match).ok).toBe(true);
    const governedClaimMatch = matched.details.governed_claim_match as any;
    expect(governedClaimMatch.authoritative_for_candidate_generation).toBe(false);
    expect(governedClaimMatch.generated_from).toBe("trusted_context_resolver");
    expect(governedClaimMatch.matches).toHaveLength(1);
    expect(governedClaimMatch.matches[0]).toMatchObject({
      claim_id: "claim-egfr-therapy",
      match_status: "matched",
      patient_evidence_refs: expect.arrayContaining(["case_event/ehr_authoritative/egfr-positive"]),
    });
    expect(JSON.stringify(governedClaimMatch)).not.toMatch(/\"guideline_match\"\\s*:/);
    expect(JSON.stringify(governedClaimMatch)).not.toMatch(/\"claim_match\"\\s*:/);
  });

  it("match_governed_claims returns unavailable without trusted context resolver and allows direct context only in explicit non-production compatibility", async () => {
    const artifact = evidenceArtifactFixture();
    const binding = bindingForArtifact(artifact);
    let storedContext: PlannerContextV1 | undefined;
    const [buildContext] = createInterventionPlannerTools({
      trustedPlannerInputResolver(input) {
        return {
          binding: input.binding,
          locked_snapshot: lockedSnapshotFixture(input.binding.snapshot_digest),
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
          return "planner-context-ref-compat";
        },
      },
    });
    const built = await buildContext.execute("ctx-compat", {
      locked_snapshot_ref: "snapshot-ref-1",
      evidence_bundle_ref: artifact.evidence_bundle_ref,
      binding,
    });
    expect(built.details.status).toBe("passed");
    expect(storedContext).toBeDefined();

    const unavailable = await tool("pi_intervention_planner.match_governed_claims").execute("match-no-resolver", {
      binding,
      planner_context_ref: "planner-context-ref-compat",
    });
    expect(unavailable.details.status).toBe("unavailable");
    expect(unavailable.details.reason_codes).toContain("trusted_planner_context_resolver_unavailable");

    const compatMatch = createInterventionPlannerTools({ allowDirectPlannerContextCompat: true }).find((item) => item.name === "pi_intervention_planner.match_governed_claims")!;
    const compat = await compatMatch.execute("match-compat", {
      binding,
      planner_context: storedContext,
    });
    expect(compat.details.status).toBe("passed");
    expect((compat.details.governed_claim_match as any).generated_from).toBe("non_production_direct_context_compat");
    expect(compat.details.reason_codes).toContain("direct_planner_context_untrusted_compat");

    const staleCompat = await compatMatch.execute("match-stale-direct-context", {
      binding,
      planner_context: {
        ...storedContext,
        planner_context_digest: "sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      },
    });
    expect(staleCompat.details.status).toBe("blocked");
    expect(staleCompat.details.reason_codes).toContain("planner_context_digest_mismatch");
    expect(staleCompat.details.governed_claim_match).toBeUndefined();
  });

  it("match_governed_claims classifies missing structured claims and missing patient prerequisites without producing candidates", async () => {
    const proseArtifact = evidenceArtifactFixture({ structured: false });
    const proseBinding = bindingForArtifact(proseArtifact);
    let proseContext: PlannerContextV1 | undefined;
    const [buildProse] = createInterventionPlannerTools({
      trustedPlannerInputResolver(input) {
        return {
          binding: input.binding,
          locked_snapshot: lockedSnapshotFixture(input.binding.snapshot_digest),
          evidence_bundle: proseArtifact,
          resolver_attestation: {
            snapshot_ref: input.locked_snapshot_ref,
            evidence_bundle_ref: proseArtifact.evidence_bundle_ref,
            snapshot_digest: input.binding.snapshot_digest,
            evidence_bundle_digest: input.binding.evidence_bundle_digest,
            resolved_by: "trusted_host",
          },
        };
      },
      trustedPlannerContextStore: { put(context) { proseContext = context; return "prose-context-ref"; } },
    });
    await buildProse.execute("ctx-prose-match", { locked_snapshot_ref: "snapshot-ref-1", evidence_bundle_ref: proseArtifact.evidence_bundle_ref, binding: proseBinding });
    const matchProse = createInterventionPlannerTools({ allowDirectPlannerContextCompat: true }).find((item) => item.name === "pi_intervention_planner.match_governed_claims")!;
    const proseResult = await matchProse.execute("match-prose", { binding: proseBinding, planner_context: proseContext });
    expect(proseResult.details.status).toBe("passed");
    expect((proseResult.details.governed_claim_match as any).matches).toEqual([]);
    expect((proseResult.details.governed_claim_match as any).missing_prerequisites).toEqual(expect.arrayContaining([
      expect.objectContaining({ match_status: "missing_prerequisites" }),
    ]));
    expect(proseResult.details.candidate_package).toBeUndefined();

    const missingClaim = governedClaimFixture({
      claim_id: "claim-alk-therapy",
      required_predicates: [{ kind: "biomarker_equals", biomarker_code: "ALK", expected_value: "positive" }],
      applicability_conditions: [{ kind: "biomarker_equals", biomarker_code: "ALK", expected_value: "positive" }],
    });
    const missingArtifact = evidenceArtifactFixture({ claim: missingClaim });
    const missingBinding = bindingForArtifact(missingArtifact);
    let missingContext: PlannerContextV1 | undefined;
    const [buildMissing] = createInterventionPlannerTools({
      trustedPlannerInputResolver(input) {
        return {
          binding: input.binding,
          locked_snapshot: lockedSnapshotFixture(input.binding.snapshot_digest),
          evidence_bundle: missingArtifact,
          resolver_attestation: {
            snapshot_ref: input.locked_snapshot_ref,
            evidence_bundle_ref: missingArtifact.evidence_bundle_ref,
            snapshot_digest: input.binding.snapshot_digest,
            evidence_bundle_digest: input.binding.evidence_bundle_digest,
            resolved_by: "trusted_host",
          },
        };
      },
      trustedPlannerContextStore: { put(context) { missingContext = context; return "missing-context-ref"; } },
    });
    await buildMissing.execute("ctx-missing-match", { locked_snapshot_ref: "snapshot-ref-1", evidence_bundle_ref: missingArtifact.evidence_bundle_ref, binding: missingBinding });
    const missingResult = await matchProse.execute("match-missing", { binding: missingBinding, planner_context: missingContext });
    expect((missingResult.details.governed_claim_match as any).matches).toEqual([]);
    expect((missingResult.details.governed_claim_match as any).missing_prerequisites).toEqual(expect.arrayContaining([
      expect.objectContaining({ claim_id: "claim-alk-therapy", missing_prerequisites: expect.arrayContaining(["biomarker_equals:ALK=positive"]) }),
    ]));
    expect(missingResult.details.candidate_package).toBeUndefined();
  });

  it("does not export internal fixture stores through package exports or root barrel", () => {
    const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(Object.keys(packageJson.exports)).toEqual(["."]);
    const rootExports = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
    expect(rootExports).not.toMatch(/FixtureKnowledgeContextStore|defaultFixtureKnowledgeContextStore|fixture-knowledge-context-store/);
    expect(rootExports).not.toContain("FORBIDDEN_INTERVENTION_PLANNER_TOOL_NAMES");
  });

  it("extension factory exposes the same Phase 0 runtime names", () => {
    const extension = createOncoloopInterventionPlannerExtension();
    expect(extension.tools.map((item) => item.name)).toEqual([...TOOL_NAMES]);
  });

  it("rank_candidates returns safety_status unreviewed without safety-aware approval", async () => {
    const rank = createInterventionPlannerTools({
      trustedCandidatePackageStore: {
        resolve(input) {
          expect(input.candidate_package_ref).toBe("candidate-package-ref-1");
          return candidatePackageFixture;
        },
      },
    }).find((item) => item.name === "pi_intervention_planner.rank_candidates")!;
    const result = await rank.execute("rank-phase0", { binding: candidatePackageFixture.binding, candidate_package_ref: "candidate-package-ref-1" });
    expect(result.details.status).toBe("passed");
    expect(result.details.planning_outcome).toBe("actionable_candidates");
    expect(result.details.rank_result?.safety_status).toBe("unreviewed");
    expect(result.details.reason_codes).toContain("resolver_proven_candidate_package");
    expect(JSON.stringify(result.details.rank_result)).not.toMatch(/approved|safe_to_use|safety_aware/i);
  });

  it("revise_from_safety uses resolver-proven package and feedback refs to emit immutable revisions", async () => {
    const revisions = new Map<string, { fingerprint: string; candidate_package: CandidatePackageV1; candidate_package_ref: string }>();
    const revise = createInterventionPlannerTools({
      trustedRuntimeClock: () => "2026-06-25T00:00:00.000Z",
      trustedCandidatePackageStore: {
        resolve(input) {
          expect(input.candidate_package_ref).toBe("candidate-package-ref-1");
          return candidatePackageFixture;
        },
      },
      trustedSafetyFeedbackStore: {
        resolve(input) {
          expect(input.safety_feedback_ref).toBe("safety-feedback-ref-1");
          return { safety_feedback: safetyFeedbackFixture, safety_feedback_digest: computeSafetyFeedbackDigestV1(safetyFeedbackFixture) };
        },
      },
      trustedRevisionStore: {
        putIfAbsent(input) {
          const existing = revisions.get(input.idempotency_key);
          if (existing) return { status: "replayed", ...existing };
          const stored = { fingerprint: input.fingerprint, candidate_package: input.candidate_package, candidate_package_ref: "revision-ref-1" };
          revisions.set(input.idempotency_key, stored);
          return { status: "created", ...stored };
        },
      },
    }).find((item) => item.name === "pi_intervention_planner.revise_from_safety")!;
    const sourceBefore = JSON.stringify(candidatePackageFixture);
    const result = await revise.execute("rev-goal3", {
      binding: candidatePackageFixture.binding,
      candidate_package_ref: "candidate-package-ref-1",
      safety_feedback_ref: "safety-feedback-ref-1",
    });
    expect(result.details.status).toBe("passed");
    expect(result.details.reason_codes).toContain("resolver_proven_candidate_package");
    expect(result.details.reason_codes).toContain("resolver_proven_safety_feedback");
    const revised = result.details.candidate_package as CandidatePackageV1;
    expect(revised.supersedes_package_id).toBe(candidatePackageFixture.candidate_package_id);
    expect(revised.revision_number).toBe(candidatePackageFixture.revision_number + 1);
    expect(revised.revision_metadata?.source_safety_review_id).toBe(safetyFeedbackFixture.safety_review_id);
    expect(JSON.stringify(candidatePackageFixture)).toBe(sourceBefore);
  });
});
