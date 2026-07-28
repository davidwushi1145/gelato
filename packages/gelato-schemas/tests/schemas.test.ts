import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  EVIDENCE_ROLES,
  EVIDENCE_GOVERNANCE_V1_SCHEMA,
  KNOWLEDGE_CITATION_V1_SCHEMA,
  KNOWLEDGE_CONTEXT_ARTIFACT_V1_SCHEMA,
  KNOWLEDGE_CONTEXT_LIMITS_V1,
  KNOWLEDGE_CONTEXT_REF_PATTERN_SOURCE_V1,
  KNOWLEDGE_CONTEXT_REF_V1_SCHEMA,
  KNOWLEDGE_WAREHOUSE_ACTIONS,
  KNOWLEDGE_WAREHOUSE_CANONICAL_TOOL_NAMES,
  KNOWLEDGE_WAREHOUSE_RUNTIME_TOOL_NAMES,
  KNOWLEDGE_WAREHOUSE_TOOL_REGISTRY,
  INTERVENTION_PLANNER_ACTIONS,
  FINAL_VERIFICATION_REQUIRED_SEAMS_V1,
  FINAL_VERIFIER_PACKAGE_KINDS_V1,
  FINAL_VERIFIER_PACKAGE_CONTRACT_SCHEMA_VERSION_V1,
  FINAL_VERIFIER_STRUCTURED_INDICATION_POLICY_V1,
  FINAL_VERIFIER_ACTIONS,
  FINAL_VERIFIER_CANONICAL_TOOL_NAMES,
  FINAL_VERIFIER_RUNTIME_TOOL_NAMES,
  FINAL_VERIFIER_TOOL_REGISTRY,
  RETIRED_FINAL_VERIFIER_RUNTIME_TOOL_NAMES,
  RETIRED_FINAL_VERIFIER_TOOL_REGISTRY,
  SOURCE_SAFETY_REVIEW_ATTESTATION_SCHEMA_VERSION_V1,
  FINAL_VERIFIER_LINEAGE_ATTESTATION_SCHEMA_VERSION_V1,
  SITE_POLICY_ATTESTATION_SCHEMA_VERSION_V1,
  SOURCE_SAFETY_ATTESTATION_DIGEST_DOMAIN_V1,
  actionHasStructuredIndicationV1,
  assertFinalVerifierClinicianFacingPackageV1,
  computeFinalVerifierPackageDigestV1,
  computeFinalVerifierPackageIdV1,
  computeFinalVerifierPackageIdempotencyFingerprintV1,
  computeFinalVerifierPackageRefV1,
  assertSourceSafetyReviewAttestationV1,
  assertFinalVerifierLineageResolutionV1,
  assertSitePolicyAttestationV1,
  computeSourceSafetyAttestationDigestV1,
  resolveFinalVerifierToolName,
  resolveRetiredFinalVerifierToolName,
  INTERVENTION_PLANNER_CANONICAL_TOOL_NAMES,
  INTERVENTION_PLANNER_RUNTIME_TOOL_NAMES,
  INTERVENTION_PLANNER_TOOL_REGISTRY,
  GOVERNED_CLAIM_MATCH_RESULT_SCHEMA_VERSION_V1,
  PLANNER_CANDIDATE_PACKAGE_SCHEMA_VERSION_V1,
  PLANNER_CONTEXT_SCHEMA_VERSION_V1,
  RANK_CANDIDATES_RESULT_SCHEMA_VERSION_V1,
  SAFETY_FEEDBACK_SCHEMA_VERSION_V1,
  EVIDENCE_BUNDLE_DIGEST_DOMAIN_V1,
  PI_KNOWLEDGE_ENTRY_REQUIRED,
  PRIVACY_CLASSES,
  RETIRED_INTERVENTION_PLANNER_RUNTIME_TOOL_NAMES,
  RETIRED_INTERVENTION_PLANNER_TOOL_REGISTRY,
  RECORD_KINDS,
  REGIONS,
  REPRESENTATIONS,
  SOURCE_TYPES,
  STORAGE_MODES,
  STRICT_EVIDENCE_BUNDLE_INPUT_V1_SCHEMA,
  TRUST_TIERS,
  VALIDITIES,
  canonicalizeJsonV1,
  canonicalizeRfc8785,
  createEvidenceBundleArtifactV1,
  validateTrustedEvidenceBundleArtifactV1,
  computeKnowledgeContextArtifactDigestV1,
  computeKnowledgeContextArtifactMacV1,
  computeKnowledgeContextItemDigestV1,
  decideKnowledgeContextSupportV1,
  isRfc3339UtcV1,
  validateEvidenceGovernanceV1,
  validateKnowledgeCitationV1,
  validateKnowledgeContextArtifactV1,
  validateKnowledgeContextRefV1,
  validateStrictEvidenceBundleInputV1,
  isPatientEvidenceRefV1,
  validateCandidatePackageV1,
  validateCandidatePackageCanonicalIdentityV1,
  validateCandidateReadinessBucketsV1,
  validateGovernedClaimMatchResultV1,
  validatePlannerContextV1,
  validatePlannerRunBindingV1,
  validateRankCandidatesResultV1,
  validateSafetyFeedbackV1,
  type FinalVerifierPackageSemanticDraftV1,
  computeCandidatePackageDigestV1,
  computeCandidatePackageIdV1,
  computePlannerCandidateIdV1,
  computeSafetyFeedbackDigestV1,
  aggregateSafetyFeedbackDecisionsV1,
  computeSafetyRevisionFingerprintV1,
  stampCandidatePackageIdentityV1,
  resolveKnowledgeWarehouseToolName,
  resolveInterventionPlannerToolName,
  resolveRetiredInterventionPlannerToolName,
  CLINICAL_SAFETY_REVIEW_ACTIONS,
  CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES,
  CLINICAL_SAFETY_REVIEW_CANONICAL_TOOL_NAMES,
  CLINICAL_SAFETY_REVIEW_TOOL_REGISTRY,
  RETIRED_CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES,
  RETIRED_CLINICAL_SAFETY_REVIEW_TOOL_REGISTRY,
  resolveClinicalSafetyReviewToolName,
  resolveRetiredClinicalSafetyReviewToolName,
  sha256DigestCanonicalJsonV1,
  sha256HexCanonicalJsonV1,
  sortSetLikeArrayV1,
  type CandidatePackageV1,
  type FinalVerificationResultContractV1,
  type SafetyFeedbackV1,
  type SourceSafetyReviewAttestationV1,
} from "../src/index.ts";
import { canonicalStringify as canonicalPatientStateStringify } from "../../gelato-pi-patient-state/src/canonical-json.ts";
import * as evidenceBundleSchemas from "../src/evidence-bundle.ts";

const schema = JSON.parse(fs.readFileSync("packages/gelato-schemas/knowledge_entry.schema.json", "utf8"));

describe("oncoloop shared schemas", () => {
  it("keeps PiKnowledgeEntry spine required fields synchronized with JSON Schema", () => {
    expect(schema.required).toEqual([...PI_KNOWLEDGE_ENTRY_REQUIRED]);
    expect(schema.properties.payload.additionalProperties).toBe(true);
    expect(schema.properties.freshness.required).toEqual(["freshness_sla", "as_of", "storage_mode"]);
  });

  it("keeps PiKnowledgeEntry enum spines synchronized with JSON Schema", () => {
    expect(schema.properties.source_type.enum).toEqual([...SOURCE_TYPES]);
    expect(schema.properties.trust_tier.enum).toEqual([...TRUST_TIERS]);
    expect(schema.properties.freshness.properties.storage_mode.enum).toEqual([...STORAGE_MODES]);
    expect(schema.properties.privacy_class.enum).toEqual([...PRIVACY_CLASSES]);
    expect(schema.properties.evidence_role.enum).toEqual([...EVIDENCE_ROLES]);
    expect(schema.properties.record_kind.enum).toEqual([...RECORD_KINDS]);
    expect(schema.properties.representation.enum).toEqual([...REPRESENTATIONS]);
    expect(schema.properties.region.enum).toEqual([...REGIONS]);
    expect(schema.properties.validity.enum).toEqual([...VALIDITIES]);
  });

  it("maps every runtime knowledge warehouse tool to its Gelato canonical name and legacy alias", () => {
    expect(KNOWLEDGE_WAREHOUSE_TOOL_REGISTRY).toHaveLength(14);
    expect(KNOWLEDGE_WAREHOUSE_ACTIONS).toHaveLength(14);
    expect(KNOWLEDGE_WAREHOUSE_RUNTIME_TOOL_NAMES).toEqual(KNOWLEDGE_WAREHOUSE_ACTIONS.map((action) => `pi_knowledge_warehouse.${action}`));
    expect(KNOWLEDGE_WAREHOUSE_CANONICAL_TOOL_NAMES).toEqual(KNOWLEDGE_WAREHOUSE_ACTIONS.map((action) => `gelato_kw_${action}`));
    for (const entry of KNOWLEDGE_WAREHOUSE_TOOL_REGISTRY) {
      expect(entry.alias_of).toBe(entry.runtimeName);
      expect(resolveKnowledgeWarehouseToolName(entry.runtimeName)).toEqual(entry);
      expect(resolveKnowledgeWarehouseToolName(entry.canonicalName)).toEqual(entry);
      expect(resolveKnowledgeWarehouseToolName(`oncoloop_kw_${entry.action}`)).toEqual(entry);
    }
  });

  it("registers intervention planner runtime names while keeping retired names audit-only", () => {
    expect(INTERVENTION_PLANNER_TOOL_REGISTRY).toHaveLength(5);
    expect(INTERVENTION_PLANNER_ACTIONS).toEqual([
      "build_context",
      "match_governed_claims",
      "generate_candidates",
      "rank_candidates",
      "revise_from_safety",
    ]);
    expect(INTERVENTION_PLANNER_RUNTIME_TOOL_NAMES).toEqual(INTERVENTION_PLANNER_ACTIONS.map((action) => `pi_intervention_planner.${action}`));
    expect(INTERVENTION_PLANNER_CANONICAL_TOOL_NAMES).toEqual(INTERVENTION_PLANNER_ACTIONS.map((action) => `gelato_intervention_planner_${action}`));

    for (const entry of INTERVENTION_PLANNER_TOOL_REGISTRY) {
      expect(entry.alias_of).toBe(entry.runtimeName);
      expect(resolveInterventionPlannerToolName(entry.runtimeName)).toEqual(entry);
      expect(resolveInterventionPlannerToolName(entry.canonicalName)).toEqual(entry);
      expect(resolveInterventionPlannerToolName(`oncoloop_intervention_planner_${entry.action}`)).toEqual(entry);
    }

    expect(RETIRED_INTERVENTION_PLANNER_RUNTIME_TOOL_NAMES).toEqual([
      "oncoloop_intervention_context_build",
      "oncoloop_guideline_match",
      "oncoloop_intervention_candidates_generate",
      "oncoloop_intervention_context_rank",
      "oncoloop_intervention_revision_from_safety",
    ]);
    for (const retiredName of RETIRED_INTERVENTION_PLANNER_RUNTIME_TOOL_NAMES) {
      expect(resolveInterventionPlannerToolName(retiredName)).toBeUndefined();
      expect(resolveRetiredInterventionPlannerToolName(retiredName)).toMatchObject({
        retiredName,
        status: "removed",
        callable: false,
      });
    }
    expect(RETIRED_INTERVENTION_PLANNER_TOOL_REGISTRY.map((entry) => entry.replacementRuntimeName)).toEqual([...INTERVENTION_PLANNER_RUNTIME_TOOL_NAMES]);
  });

  it("exports final verifier package variant contract constants", () => {
    expect(FINAL_VERIFIER_PACKAGE_CONTRACT_SCHEMA_VERSION_V1).toBe("final_verifier_package_contract.v1");
    expect(FINAL_VERIFIER_PACKAGE_KINDS_V1).toEqual(["Recommendation", "HumanReview", "Abstention", "NeedMoreInformation", "ConflictEvidence"]);
  });

  it("defines deterministic closed clinician-facing package identity fields", () => {
    const requiredDisclaimer = {
      en: "For clinician review only. Not for autonomous order entry.",
      zh: "仅供临床人员审核，不用于自动下医嘱。",
    } as const;
    const draft: FinalVerifierPackageSemanticDraftV1 = {
      schema_version: FINAL_VERIFIER_PACKAGE_CONTRACT_SCHEMA_VERSION_V1,
      package_kind: "HumanReview",
      source_final_verification_ref: `finalverification_v1_${"1".repeat(32)}`,
      source_final_verification_digest: `sha256:${"2".repeat(64)}`,
      source_candidate_package_id: `candidate_package_v1_${"3".repeat(32)}`,
      source_candidate_package_digest: `sha256:${"4".repeat(64)}`,
      disclaimer: requiredDisclaimer,
      reason_codes: ["safety_review_required"],
      review_reason: "safety_block",
    };
    const body = {
      ...draft,
      package_id: computeFinalVerifierPackageIdV1(draft),
      package_ref: computeFinalVerifierPackageRefV1(draft),
      idempotency_fingerprint: computeFinalVerifierPackageIdempotencyFingerprintV1(draft),
      generated_at: "2026-07-09T12:00:00.123Z",
    };
    const pkg = { ...body, package_digest: computeFinalVerifierPackageDigestV1(body) };
    expect(assertFinalVerifierClinicianFacingPackageV1(pkg)).toEqual(pkg);
    expect(() => assertFinalVerifierClinicianFacingPackageV1({ ...pkg, unexpected: true })).toThrow(/invalid_fields/);
    expect(() => assertFinalVerifierClinicianFacingPackageV1({ ...pkg, generated_at: "2026-07-09T08:00:00-04:00" })).toThrow(/generated_at_invalid/);

    const alternateDraft: FinalVerifierPackageSemanticDraftV1 = {
      ...draft,
      disclaimer: { ...requiredDisclaimer, en: "Clinical decision support only; independent clinician review is required." },
    };
    const alternateBody = {
      ...alternateDraft,
      package_id: computeFinalVerifierPackageIdV1(alternateDraft),
      package_ref: computeFinalVerifierPackageRefV1(alternateDraft),
      idempotency_fingerprint: computeFinalVerifierPackageIdempotencyFingerprintV1(alternateDraft),
      generated_at: "2026-07-09T12:00:00.123Z",
    };
    const alternatePackage = { ...alternateBody, package_digest: computeFinalVerifierPackageDigestV1(alternateBody) };
    expect(() => assertFinalVerifierClinicianFacingPackageV1(alternatePackage)).toThrow(/disclaimer_invalid/);
  });

  it("registers final verifier runtime names while keeping retired recommendation aliases audit-only", () => {
    expect(FINAL_VERIFIER_TOOL_REGISTRY).toHaveLength(2);
    expect(FINAL_VERIFIER_ACTIONS).toEqual(["verify", "build_package"]);
    expect(FINAL_VERIFIER_RUNTIME_TOOL_NAMES).toEqual(["pi_final_verifier.verify", "pi_final_verifier.build_package"]);
    expect(FINAL_VERIFIER_CANONICAL_TOOL_NAMES).toEqual(["gelato_final_verifier_verify", "gelato_final_verifier_build_package"]);
    for (const entry of FINAL_VERIFIER_TOOL_REGISTRY) {
      expect(entry.alias_of).toBe(entry.runtimeName);
      expect(resolveFinalVerifierToolName(entry.runtimeName)).toEqual(entry);
      expect(resolveFinalVerifierToolName(entry.canonicalName)).toEqual(entry);
      expect(resolveFinalVerifierToolName(`oncoloop_final_verifier_${entry.action}`)).toEqual(entry);
    }
    expect(RETIRED_FINAL_VERIFIER_RUNTIME_TOOL_NAMES).toEqual(["oncoloop_recommendation_verify", "oncoloop_recommendation_package_build"]);
    for (const retiredName of RETIRED_FINAL_VERIFIER_RUNTIME_TOOL_NAMES) {
      expect(resolveFinalVerifierToolName(retiredName)).toBeUndefined();
      expect(resolveRetiredFinalVerifierToolName(retiredName)).toMatchObject({ retiredName, status: "removed", callable: false });
    }
    expect(RETIRED_FINAL_VERIFIER_TOOL_REGISTRY.map((entry) => entry.replacementRuntimeName)).toEqual([...FINAL_VERIFIER_RUNTIME_TOOL_NAMES]);
  });

  it("registers clinical safety review with a single public site_check and audit-only retired flat names", () => {
    expect(CLINICAL_SAFETY_REVIEW_TOOL_REGISTRY).toHaveLength(1);
    expect(CLINICAL_SAFETY_REVIEW_ACTIONS).toEqual(["site_check"]);
    expect(CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES).toEqual(["pi_clinical_safety_review.site_check"]);
    expect(CLINICAL_SAFETY_REVIEW_CANONICAL_TOOL_NAMES).toEqual(["gelato_clinical_safety_review_site_check"]);

    for (const entry of CLINICAL_SAFETY_REVIEW_TOOL_REGISTRY) {
      expect(entry.alias_of).toBe(entry.runtimeName);
      expect(resolveClinicalSafetyReviewToolName(entry.runtimeName)).toEqual(entry);
      expect(resolveClinicalSafetyReviewToolName(entry.canonicalName)).toEqual(entry);
      expect(resolveClinicalSafetyReviewToolName(`oncoloop_clinical_safety_review_${entry.action}`)).toEqual(entry);
    }

    expect(RETIRED_CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES).toEqual([
      "normalize_medication_tool",
      "normalize_order_tool",
      "check_drug_allergy_tool",
      "check_drug_interaction_tool",
      "check_dose_range_tool",
      "check_renal_hepatic_dose_tool",
      "check_duplicate_therapy_tool",
      "check_high_alert_med_tool",
      "check_duplicate_test_tool",
      "check_contrast_safety_tool",
      "check_sedation_risk_tool",
      "check_peri_procedure_anticoag_tool",
      "oncoloop_safety_site_check",
      "oncoloop_clinical_safety_review",
    ]);
    for (const retiredName of RETIRED_CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES) {
      expect(resolveClinicalSafetyReviewToolName(retiredName)).toBeUndefined();
      expect(resolveRetiredClinicalSafetyReviewToolName(retiredName)).toMatchObject({
        retiredName,
        status: "removed",
        callable: false,
      });
    }
    // every retired flat name routes to the single P0 public tool
    for (const entry of RETIRED_CLINICAL_SAFETY_REVIEW_TOOL_REGISTRY) {
      expect(entry.replacementRuntimeName).toBe("pi_clinical_safety_review.site_check");
    }
  });

  it("locks KnowledgeContextRefV1 as a fixed opaque 256-bit bearer capability", () => {
    expect(KNOWLEDGE_CONTEXT_REF_PATTERN_SOURCE_V1).toBe("^kwctx_v1_[A-Za-z0-9_-]{43}$");
    expect(KNOWLEDGE_CONTEXT_REF_V1_SCHEMA).toMatchObject({ minLength: 52, maxLength: 52 });
    expect(validateKnowledgeContextRefV1("kwctx_v1_1234567890123456789012345678901234567890123").ok).toBe(true);
    expect(validateKnowledgeContextRefV1("kwctx_v1_tenant_case_digest_encoded_value_leak").ok).toBe(false);
  });

  it("accepts canonical RFC3339 UTC timestamps with up to nanosecond precision", () => {
    expect(isRfc3339UtcV1("2026-06-22T08:03:00Z")).toBe(true);
    expect(isRfc3339UtcV1("2026-06-22T08:03:00.123Z")).toBe(true);
    expect(isRfc3339UtcV1("2026-06-22T08:03:00.123456789Z")).toBe(true);
    expect(isRfc3339UtcV1("2026-02-31T08:03:00.123456789Z")).toBe(false);
    expect(isRfc3339UtcV1("2026-06-22T08:03:60.123456789Z")).toBe(false);
  });

  it("exports closed v1 model-safe schema surfaces", () => {
    expect(EVIDENCE_GOVERNANCE_V1_SCHEMA.additionalProperties).toBe(false);
    expect(KNOWLEDGE_CITATION_V1_SCHEMA.oneOf.every((schema) => schema.additionalProperties === false)).toBe(true);
    expect(STRICT_EVIDENCE_BUNDLE_INPUT_V1_SCHEMA.additionalProperties).toBe(false);
    expect(KNOWLEDGE_CONTEXT_ARTIFACT_V1_SCHEMA.additionalProperties).toBe(false);
    expect(KNOWLEDGE_CONTEXT_LIMITS_V1).toMatchObject({
      maxItems: 64,
      maxItemContentChars: 4_000,
      maxTotalCanonicalBytes: 256 * 1024,
      maxTtlSeconds: 600,
      allowedClockSkewSeconds: 60,
    });
  });

  it("rejects free-form governance, warnings, opaque citation namespaces, and blocked item text", () => {
    expect(validateEvidenceGovernanceV1({
      blocked: false,
      visibility: "model_safe",
      verification_status: "verified",
      retraction_status: "none_found",
      allowed_uses: ["context_reference"],
      policy_status: "allowed",
      policy_codes: ["governance_checked"],
      warnings: ["free form text"],
    }).ok).toBe(false);
    expect(validateKnowledgeCitationV1({ kind: "opaque", issuer: "pi-knowledge-warehouse", namespace: "backend-table-42", opaque_id: "row_1" }).ok).toBe(false);
    expect(validateStrictEvidenceBundleInputV1({
      ...validStrictItem(),
      validity: "blocked",
      content: "blocked content must not become model-facing",
    }).ok).toBe(false);
  });

  it("validates StrictEvidenceBundleInputV1 and the signed KnowledgeContextArtifactV1 envelope", () => {
    const item = validStrictItem();
    const artifactBody = validArtifactBody([item]);
    const digest = computeKnowledgeContextArtifactDigestV1(artifactBody);
    const mac = computeKnowledgeContextArtifactMacV1(artifactBody, "key_1", "test-secret-key");
    const artifact = {
      ...artifactBody,
      digest,
      authenticity: { mechanism: "hmac-sha256" as const, key_id: "key_1", mac },
    };

    expect(validateStrictEvidenceBundleInputV1(item).ok).toBe(true);
    expect(validateKnowledgeContextArtifactV1(artifact, {
      now: "2026-06-22T08:03:00Z",
      hmacKeys: { key_1: "test-secret-key" },
    }).ok).toBe(true);
    expect(validateKnowledgeContextArtifactV1({ ...artifact, excluded_items: [] }, {
      now: "2026-06-22T08:03:00Z",
      hmacKeys: { key_1: "test-secret-key" },
    }).ok).toBe(false);
    expect(validateKnowledgeContextArtifactV1({ ...artifact, expires_at: "2026-06-22T09:00:31Z" }, {
      now: "2026-06-22T08:03:00Z",
      hmacKeys: { key_1: "test-secret-key" },
    }).ok).toBe(false);
  });

  it("keeps RFC8785 canonicalization, digest, and HMAC vectors golden", () => {
    const artifactBody = validArtifactBody([]);
    expect(canonicalizeRfc8785({ b: 1, a: [true, null, "x"] })).toBe("{\"a\":[true,null,\"x\"],\"b\":1}");
    expect(canonicalizeRfc8785(artifactBody)).toBe("{\"audience\":\"pi-evidence\",\"expires_at\":\"2026-06-22T08:05:30Z\",\"governance_checked_at\":\"2026-06-22T08:00:00Z\",\"governance_epoch\":\"epoch_1\",\"issued_at\":\"2026-06-22T08:00:30Z\",\"issuer\":\"oncoloop-orchestrator\",\"items\":[],\"limits_policy\":\"knowledge_context_limits.v1\",\"policy_version\":\"knowledge_governance.v1\",\"producer\":\"pi-knowledge-warehouse\",\"replay\":{\"mode\":\"one_time\"},\"retraction_policy_version\":\"retraction_policy.v1\",\"schema_version\":\"knowledge_context_artifact.v1\",\"scope\":{\"case_id\":\"case_1\",\"deployment_id\":\"dep_1\",\"kind\":\"single_tenant_case\",\"run_id\":\"run_1\",\"snapshot_id\":\"snap_1\",\"stage\":\"cip\"},\"warning_codes\":[]}");
    expect(computeKnowledgeContextArtifactDigestV1(artifactBody).value).toBe("6a8c3ad252b46d97b928c4567ab55b0e913a6bae32083b34d3405afd2a22a189");
    expect(computeKnowledgeContextArtifactMacV1(artifactBody, "key_1", "test-secret-key")).toBe("oYb9bwH6r9wWoidBzngzvXo1Dqr6ltXbYbrjot-Fcv4");
  });

  it("centralizes canonical JSON, Unicode NFC, SHA-256, set-like sorting, and patient-state parity", () => {
    const ascii = { b: 1, a: [true, null, "x"], nested: { z: "last", c: "first" } };
    expect(canonicalizeJsonV1(ascii)).toBe("{\"a\":[true,null,\"x\"],\"b\":1,\"nested\":{\"c\":\"first\",\"z\":\"last\"}}");
    expect(canonicalizeJsonV1(ascii)).toBe(canonicalPatientStateStringify(ascii));

    const decomposed = "e\u0301";
    const composed = "\u00e9";
    expect(canonicalizeJsonV1({ value: decomposed })).toBe(canonicalizeJsonV1({ value: composed }));
    expect(sha256HexCanonicalJsonV1({ value: decomposed })).toBe(sha256HexCanonicalJsonV1({ value: composed }));
    expect(sha256DigestCanonicalJsonV1({ value: composed })).toMatch(/^sha256:[0-9a-f]{64}$/);

    expect(sortSetLikeArrayV1(["b", "a", "a"])).toEqual(["a", "a", "b"]);
    expect(canonicalizeJsonV1({ refs: sortSetLikeArrayV1([{ id: "b" }, { id: "a" }]) })).toBe("{\"refs\":[{\"id\":\"a\"},{\"id\":\"b\"}]}");
  });

  it("validates evidence bundle artifact identity only across trusted host closure boundaries", () => {
    const bundle = {
      query: "EGFR evidence",
      case_id: "case_1",
      items: [{ citation: "case:case_1/event_1", source_type: "case_event", policy_status: "model_facing" }],
      excluded_items: [],
      warnings: [],
      policy_summary: { evidence_only: true },
    };
    const artifact = createEvidenceBundleArtifactV1(bundle);
    expect(artifact.evidence_bundle_id).toMatch(/^evidence_bundle_v1_[0-9a-f]{32}$/);
    expect(artifact.evidence_bundle_ref).toMatch(/^evbundle_v1_[0-9a-f]{43}$/);
    expect(artifact.evidence_bundle_digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(validateTrustedEvidenceBundleArtifactV1(artifact, { inputBoundary: "trusted_host_closure" }).ok).toBe(true);
    expect(validateTrustedEvidenceBundleArtifactV1(artifact, { inputBoundary: "caller_json" })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "untrusted_evidence_bundle_artifact_boundary" })]),
    });
    expect(validateTrustedEvidenceBundleArtifactV1({
      ...artifact,
      bundle: { ...bundle, query: "tampered" },
    }, { inputBoundary: "trusted_host_closure" })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "digest_mismatch" })]),
    });
    expect(validateTrustedEvidenceBundleArtifactV1({
      ...artifact,
      resolver_attestation: { ...artifact.resolver_attestation, resolved_by: "caller_json" },
    }, { inputBoundary: "trusted_host_closure" })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "invalid_resolved_by" })]),
    });
    expect(validateTrustedEvidenceBundleArtifactV1({
      ...artifact,
      resolver_attestation: { ...artifact.resolver_attestation, evidence_bundle_ref: "evbundle_v1_tampered" },
    }, { inputBoundary: "trusted_host_closure" })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "attestation_ref_mismatch" })]),
    });
    expect(validateTrustedEvidenceBundleArtifactV1({
      ...artifact,
      resolver_attestation: { ...artifact.resolver_attestation, evidence_bundle_digest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
    }, { inputBoundary: "trusted_host_closure" })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "attestation_digest_mismatch" })]),
    });
    expect(validateTrustedEvidenceBundleArtifactV1({
      ...artifact,
      digest_domain: { ...EVIDENCE_BUNDLE_DIGEST_DOMAIN_V1, schema_version: "tampered" },
    }, { inputBoundary: "trusted_host_closure" })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "invalid_digest_domain" })]),
    });

    const wrappedBundle = { ...bundle, evidence_bundle_artifact: artifact };
    const wrappedArtifact = createEvidenceBundleArtifactV1(wrappedBundle);
    expect(wrappedArtifact.evidence_bundle_id).toBe(artifact.evidence_bundle_id);
    expect(wrappedArtifact.evidence_bundle_ref).toBe(artifact.evidence_bundle_ref);
    expect(wrappedArtifact.evidence_bundle_digest).toBe(artifact.evidence_bundle_digest);
    expect(validateTrustedEvidenceBundleArtifactV1(wrappedArtifact, { inputBoundary: "trusted_host_closure" }).ok).toBe(true);
  });

  it("shares the patient-evidence allowlist predicate", () => {
    expect(isPatientEvidenceRefV1({ source_type: "case_event", source_authority: "ehr_authoritative", policy_status: "model_safe" })).toBe(true);
    expect(isPatientEvidenceRefV1({ source_type: "semantic_feature", source_authority: "semantic_safe_view", policy_status: "model_safe" })).toBe(true);
    expect(isPatientEvidenceRefV1({ source_type: "semantic_feature", source_authority: "ehr_authoritative", policy_status: "model_safe" })).toBe(false);
    expect(isPatientEvidenceRefV1({ source_type: "knowledge_context", source_authority: "governed_knowledge_context", policy_status: "model_safe" })).toBe(false);
    expect(isPatientEvidenceRefV1({ source_type: "case_event", source_authority: "ehr_authoritative", policy_status: "audit_only" })).toBe(false);
  });

  it("freezes planner Phase 0 contract validators", () => {
    const binding = validPlannerBinding();
    expect(validatePlannerRunBindingV1(binding).ok).toBe(true);
    expect(validatePlannerRunBindingV1({ ...binding, resolver_attestation: { resolved_by: "trusted_host" } })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.resolver_attestation", code: "unknown_binding_key" })]),
    });
    expect(validatePlannerRunBindingV1({ ...binding, snapshot_digest: "sha256:not-a-real-digest" })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.snapshot_digest", code: "invalid_digest" })]),
    });
    expect(validatePlannerRunBindingV1({ ...binding, objective_digest: "" })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.objective_digest", code: "missing_required_string" })]),
    });

    const governedClaim = {
      claim_id: "claim_egfr_1",
      knowledge_source_type: "guideline",
      claim_type: "treatment_eligibility",
      action_payload: { kind: "medication", medication_code: "rxnorm:fixture", medication_name: "Fixture therapy" },
      applicability_conditions: [{ kind: "biomarker_equals", biomarker_code: "EGFR", expected_value: "positive" }],
      exclusion_conditions: [{ kind: "organ_function_threshold", measurement_code: "eGFR", operator: "<", value: 30, unit: "mL/min/1.73m2" }],
      required_predicates: [{ kind: "biomarker_equals", biomarker_code: "EGFR", expected_value: "positive" }],
      region: "US",
      source_version: "v1",
      upstream_evidence_role: "can_drive_recommendation",
      planner_claim_role: "candidate_support",
      allowed_uses: ["candidate_generation"],
      canonical_citation: "Fixture guideline v1",
    };
    const plannerContext = {
      schema_version: PLANNER_CONTEXT_SCHEMA_VERSION_V1,
      binding,
      planner_context_id: "ctx_1",
      planner_context_digest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      governed_claims: [governedClaim],
      patient_evidence_refs: ["case_event/ehr_authoritative/egfr"],
      source_partitions: [
        {
          partition: "governed_claim",
          source_ref: "structured:fixture/claim_egfr_1",
          reason_codes: ["structured_governed_claim"],
          source_type: "guideline",
          planner_claim_role: "candidate_support",
        },
        {
          partition: "reference_only",
          source_ref: "doc:reference_only",
          reason_codes: ["reference_only_no_structured_claim"],
          source_type: "literature",
          planner_claim_role: "reference_only",
        },
      ],
      patient_predicates: [
        {
          predicate: { kind: "biomarker_equals", biomarker_code: "EGFR", expected_value: "positive" },
          status: "satisfied",
          patient_evidence_refs: ["case_event/ehr_authoritative/egfr"],
          reason_codes: ["patient_predicate_satisfied"],
        },
      ],
      missing_prerequisites: [],
      warnings: ["public context classifies non-driving material; it does not create candidates"],
      policy_summary: { context_only: true },
    };
    expect(validatePlannerContextV1(plannerContext).ok).toBe(true);
    expect(validatePlannerContextV1({ ...plannerContext, source_partitions: undefined })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.source_partitions", code: "invalid_source_partitions" })]),
    });
    expect(validatePlannerContextV1({ ...plannerContext, reference_only_candidate: { candidate_id: "bad" } })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "unknown_planner_context_key" })]),
    });
    expect(validatePlannerContextV1({ ...plannerContext, governed_claims: [{ ...governedClaim, action_payload: { kind: "medication" } }] })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "missing_required_string", path: "$.governed_claims[0].action_payload.medication_code" })]),
    });

    const matchEntry = {
      match_id: "match_claim_egfr_1",
      claim_id: governedClaim.claim_id,
      match_status: "matched",
      patient_evidence_refs: ["case_event/ehr_authoritative/egfr"],
      knowledge_evidence_refs: ["structured:fixture/claim_egfr_1"],
      satisfied_predicates: ["biomarker_equals:EGFR=positive"],
      missing_prerequisites: [],
      conflicts: [],
      reason_codes: ["canonical_match"],
    };
    const governedClaimMatch = {
      schema_version: GOVERNED_CLAIM_MATCH_RESULT_SCHEMA_VERSION_V1,
      binding,
      result_id: "gcm_1",
      planner_context_id: plannerContext.planner_context_id,
      planner_context_digest: plannerContext.planner_context_digest,
      result_role: "public_explanatory_non_authoritative",
      authoritative_for_candidate_generation: false,
      generated_from: "trusted_context_resolver",
      matches: [matchEntry],
      missing_prerequisites: [],
      conflicts: [],
      reference_only: [{
        ...matchEntry,
        match_id: "match_ref_1",
        claim_id: "reference_only_source",
        match_status: "reference_only",
        patient_evidence_refs: [],
        knowledge_evidence_refs: ["doc:reference_only"],
        satisfied_predicates: [],
        reason_codes: ["reference_only"],
      }],
      abstain: [],
      warnings: ["public result is explanatory only"],
      reason_codes: ["public_match_result_non_authoritative"],
    };
    expect(validateGovernedClaimMatchResultV1(governedClaimMatch).ok).toBe(true);
    expect(validateGovernedClaimMatchResultV1({ ...governedClaimMatch, authoritative_for_candidate_generation: true })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "invalid_authority_flag" })]),
    });
    expect(validateGovernedClaimMatchResultV1({ ...governedClaimMatch, matches: [{ ...matchEntry, match_status: "reference_only" }] })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "match_status_bucket_mismatch" })]),
    });

    const buckets = {
      ready_for_safety_review: ["candidate_1"],
      blocked_by_missing_information: [],
      reference_only: [],
      abstain: [],
    };
    expect(validateCandidateReadinessBucketsV1(buckets).ok).toBe(true);
    expect(validateCandidateReadinessBucketsV1({ ...buckets, reference_only: ["candidate_1"] })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "candidate_in_multiple_buckets" })]),
    });

    const candidatePackage: CandidatePackageV1 = {
      schema_version: PLANNER_CANDIDATE_PACKAGE_SCHEMA_VERSION_V1,
      candidate_package_id: "pkg_1",
      package_digest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      planner_context_id: "ctx_1",
      planner_context_digest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      binding,
      snapshot_digest: binding.snapshot_digest,
      evidence_bundle_digest: binding.evidence_bundle_digest,
      objective_id: binding.objective_id,
      objective_digest: binding.objective_digest,
      treatment_region: binding.treatment_region,
      practice_region: binding.practice_region,
      generated_at: "2026-06-24T00:00:00.000Z",
      revision_number: 1,
      candidates: [{
        candidate_id: "candidate_1",
        candidate_category: "ready_for_safety_review",
        action: { kind: "medication", medication_code: "rxnorm:fixture" },
        rationale: "structured contract fixture",
        planner_confidence: 0.5,
        patient_evidence_refs: ["case_ref_1"],
        knowledge_supports: [{
          evidence_ref: "kw_ref_1",
          source_type: "guideline",
          trust_tier: "authoritative",
          upstream_evidence_role: "can_drive_recommendation",
          planner_claim_role: "candidate_support",
          region: "US",
          canonical_citation: "Guideline v1",
        }],
        missing_information: [],
        safety_questions: ["external safety review required"],
        requires_safety_review: true,
      }],
      readiness_buckets: buckets,
      policy_summary: { candidate_only: true },
    };
    expect(validateCandidatePackageV1(candidatePackage).ok).toBe(true);
    expect(validateCandidatePackageV1({ ...candidatePackage, package_id: "legacy_pkg_1" })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.package_id", code: "unknown_candidate_package_key" })]),
    });
    expect(validateCandidatePackageV1({ ...candidatePackage, coverage: { legacy: true } })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.coverage", code: "unknown_candidate_package_key" })]),
    });
    expect(validateCandidatePackageV1({
      ...candidatePackage,
      candidates: [{ ...candidatePackage.candidates[0], candidate_type: "clinical_candidate" }],
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.candidates[0].candidate_type", code: "unknown_planner_candidate_key" })]),
    });
    expect(validateCandidatePackageV1({
      ...candidatePackage,
      candidates: [{
        ...candidatePackage.candidates[0],
        knowledge_supports: [{ ...candidatePackage.candidates[0].knowledge_supports[0], coverage: "legacy" }],
      }],
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.candidates[0].knowledge_supports[0].coverage", code: "unknown_knowledge_support_key" })]),
    });
    expect(validateCandidatePackageV1({
      ...candidatePackage,
      revision_metadata: {
        source_safety_review_id: "safety_1",
        removed_candidate_ids: [],
        block_reason_codes: [],
        downgraded_candidate_ids: [],
        legacy_note: "not allowed",
      },
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.revision_metadata.legacy_note", code: "unknown_revision_metadata_key" })]),
    });
    const { package_digest: _missingPackageDigest, ...candidatePackageWithoutDigest } = candidatePackage;
    expect(validateCandidatePackageV1(candidatePackageWithoutDigest)).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.package_digest", code: "missing_required_string" })]),
    });
    const { planner_context_digest: _missingContextDigest, ...candidatePackageWithoutContextDigest } = candidatePackage;
    expect(validateCandidatePackageV1(candidatePackageWithoutContextDigest)).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.planner_context_digest", code: "missing_required_string" })]),
    });
    expect(validateCandidatePackageV1({ ...candidatePackage, objective_digest: "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc" })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "binding_mismatch", path: "$.objective_digest" })]),
    });
    expect(validateCandidatePackageV1({ ...candidatePackage, candidates: [{ ...candidatePackage.candidates[0], planner_confidence: 1.1 }] })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "invalid_planner_confidence" })]),
    });
    expect(validateCandidatePackageV1({
      ...candidatePackage,
      candidates: [{
        ...candidatePackage.candidates[0],
        knowledge_supports: [{ ...candidatePackage.candidates[0].knowledge_supports[0], upstream_evidence_role: "candidate_support" }],
      }],
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "invalid_upstream_evidence_role" })]),
    });
    expect(validateCandidatePackageV1({
      ...candidatePackage,
      candidates: [{
        ...candidatePackage.candidates[0],
        knowledge_supports: [],
      }],
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "missing_candidate_support" })]),
    });
    expect(validateCandidatePackageV1({
      ...candidatePackage,
      readiness_buckets: { ...candidatePackage.readiness_buckets, ready_for_safety_review: ["candidate_1", "ghost_candidate"] },
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "unknown_bucket_candidate_id" })]),
    });
    expect(validateCandidatePackageV1({
      ...candidatePackage,
      readiness_buckets: { ...candidatePackage.readiness_buckets, ready_for_safety_review: [], blocked_by_missing_information: ["candidate_1"] },
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "candidate_bucket_mismatch" })]),
    });

    expect(validateRankCandidatesResultV1({
      schema_version: RANK_CANDIDATES_RESULT_SCHEMA_VERSION_V1,
      binding,
      source_candidate_package_id: "pkg_1",
      source_candidate_package_digest: candidatePackage.package_digest,
      safety_status: "unreviewed",
      readiness_buckets: buckets,
      ranked_candidate_ids: ["candidate_1"],
      reason_codes: ["readiness_bucketed"],
    }).ok).toBe(true);
    expect(validateRankCandidatesResultV1({
      schema_version: RANK_CANDIDATES_RESULT_SCHEMA_VERSION_V1,
      binding,
      source_candidate_package_id: "pkg_1",
      source_candidate_package_digest: candidatePackage.package_digest,
      safety_status: "unreviewed",
      readiness_buckets: buckets,
      ranked_candidate_ids: ["candidate_1"],
      reason_codes: ["readiness_bucketed"],
      unexpected: true,
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.unexpected", code: "unknown_rank_candidates_result_key" })]),
    });
    expect(validateRankCandidatesResultV1({
      schema_version: RANK_CANDIDATES_RESULT_SCHEMA_VERSION_V1,
      binding,
      source_candidate_package_id: "pkg_1",
      safety_status: "unreviewed",
      readiness_buckets: buckets,
      ranked_candidate_ids: ["candidate_1"],
      reason_codes: ["readiness_bucketed"],
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.source_candidate_package_digest", code: "missing_required_string" })]),
    });
    expect(validateRankCandidatesResultV1({
      schema_version: RANK_CANDIDATES_RESULT_SCHEMA_VERSION_V1,
      binding,
      source_candidate_package_id: "pkg_1",
      source_candidate_package_digest: candidatePackage.package_digest,
      safety_status: "unreviewed",
      readiness_buckets: buckets,
      reason_codes: ["readiness_bucketed"],
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.ranked_candidate_ids", code: "invalid_string_array" })]),
    });
    expect(validateRankCandidatesResultV1({
      schema_version: RANK_CANDIDATES_RESULT_SCHEMA_VERSION_V1,
      binding,
      source_candidate_package_id: "pkg_1",
      source_candidate_package_digest: candidatePackage.package_digest,
      safety_status: "safe",
      readiness_buckets: buckets,
      ranked_candidate_ids: ["candidate_1"],
      reason_codes: ["unsafe_claim"],
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "invalid_safety_status" })]),
    });

    const safetyFeedback: SafetyFeedbackV1 = {
      schema_version: SAFETY_FEEDBACK_SCHEMA_VERSION_V1,
      safety_review_id: "safety_1",
      source_candidate_package_id: "pkg_1",
      source_candidate_package_digest: candidatePackage.package_digest,
      snapshot_digest: binding.snapshot_digest,
      planner_context_digest: candidatePackage.planner_context_digest,
      safety_policy_version: "safety_policy.v1",
      decisions: [{ candidate_id: "candidate_1", decision: "block", severity: "critical", reason_codes: ["contraindicated"] }],
    };
    expect(validateSafetyFeedbackV1(safetyFeedback).ok).toBe(true);
    const zeroActionablePackage = {
      ...candidatePackage,
      readiness_buckets: {
        ready_for_safety_review: [],
        blocked_by_missing_information: [],
        reference_only: ["candidate_1"],
        abstain: [],
      },
    };
    const zeroActionableFeedback = { ...safetyFeedback, decisions: [] };
    expect(validateSafetyFeedbackV1(zeroActionableFeedback).ok).toBe(true);
    expect(validateSafetyFeedbackV1(zeroActionableFeedback, zeroActionablePackage).ok).toBe(true);
    expect(validateSafetyFeedbackV1(zeroActionableFeedback, candidatePackage)).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "missing_decisions" })]),
    });
    expect(validateSafetyFeedbackV1(safetyFeedback, zeroActionablePackage)).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "non_actionable_decisions_forbidden" })]),
    });
    expect(computeSafetyFeedbackDigestV1(safetyFeedback)).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(aggregateSafetyFeedbackDecisionsV1(safetyFeedback.decisions)).toEqual({ decision: "block", severity: "critical" });
    expect(computeSafetyRevisionFingerprintV1({
      source_candidate_package_id: safetyFeedback.source_candidate_package_id,
      source_candidate_package_digest: safetyFeedback.source_candidate_package_digest,
      safety_review_id: safetyFeedback.safety_review_id,
      safety_feedback_digest: computeSafetyFeedbackDigestV1(safetyFeedback),
      safety_policy_version: safetyFeedback.safety_policy_version,
      revision_policy_version: "planner_safety_revision_policy.v1",
    })).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(validateSafetyFeedbackV1({ ...safetyFeedback, evidence_bundle_digest: binding.evidence_bundle_digest })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.evidence_bundle_digest", code: "unknown_safety_feedback_key" })]),
    });
    expect(validateSafetyFeedbackV1({
      schema_version: SAFETY_FEEDBACK_SCHEMA_VERSION_V1,
      safety_review_id: "safety_1",
      source_candidate_package_id: "pkg_1",
      source_candidate_package_digest: candidatePackage.package_digest,
      snapshot_digest: binding.snapshot_digest,
      planner_context_digest: candidatePackage.planner_context_digest,
      safety_policy_version: "safety_policy.v1",
      decisions: [{ candidate_id: "candidate_1", decision: "approve", severity: "critical", reason_codes: ["bad"], action_payload: { kind: "medication" } }],
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([
        expect.objectContaining({ code: "invalid_decision_vocabulary" }),
        expect.objectContaining({ code: "safety_feedback_must_not_introduce_action" }),
      ]),
    });
  });

  it("aggregates safety feedback decisions with canonical deterministic precedence", () => {
    expect(aggregateSafetyFeedbackDecisionsV1([])).toEqual({ decision: "abstain", severity: "low" });
    expect(aggregateSafetyFeedbackDecisionsV1([
      { candidate_id: "allow", decision: "allow", severity: "critical", reason_codes: [] },
      { candidate_id: "abstain", decision: "abstain", severity: "medium", reason_codes: [] },
      { candidate_id: "warn", decision: "warn", severity: "high", reason_codes: [] },
      { candidate_id: "review", decision: "require_review", severity: "medium", reason_codes: [] },
      { candidate_id: "block", decision: "block", severity: "low", reason_codes: [] },
    ])).toEqual({ decision: "block", severity: "critical" });
    const warnAndAbstain = [
      { candidate_id: "warn", decision: "warn", severity: "medium", reason_codes: [] },
      { candidate_id: "abstain", decision: "abstain", severity: "high", reason_codes: [] },
    ] satisfies SafetyFeedbackV1["decisions"];
    expect(aggregateSafetyFeedbackDecisionsV1([...warnAndAbstain].reverse())).toEqual({ decision: "warn", severity: "high" });
  });

  it("adds G002 structured indication and candidate package lineage seams without free-text trust", () => {
    const binding = validPlannerBinding();
    const action = {
      kind: "medication" as const,
      medication_code: "rxnorm:fixture",
      medication_name: "Fixture therapy",
      indication: { display: "EGFR-positive NSCLC", code: "snomed:fixture", source_evidence_refs: ["case_ref_1"] },
    };
    const knowledgeSupport = {
      evidence_ref: "kw_ref_1",
      source_type: "guideline" as const,
      trust_tier: "authoritative",
      upstream_evidence_role: "can_drive_recommendation" as const,
      planner_claim_role: "candidate_support" as const,
      region: "US",
      canonical_citation: "Guideline v1",
    };
    const candidate = {
      candidate_id: "candidate_1",
      candidate_category: "ready_for_safety_review" as const,
      action,
      rationale: "free text remains non-authoritative",
      planner_confidence: 0.5,
      patient_evidence_refs: ["case_ref_1"],
      knowledge_supports: [knowledgeSupport],
      missing_information: [],
      safety_questions: ["external safety review required"],
      requires_safety_review: true,
    };
    const pkg = stampCandidatePackageIdentityV1({
      schema_version: PLANNER_CANDIDATE_PACKAGE_SCHEMA_VERSION_V1,
      planner_context_id: "ctx_1",
      planner_context_digest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      binding,
      snapshot_digest: binding.snapshot_digest,
      evidence_bundle_digest: binding.evidence_bundle_digest,
      objective_id: binding.objective_id,
      objective_digest: binding.objective_digest,
      treatment_region: binding.treatment_region,
      practice_region: binding.practice_region,
      generated_at: "2026-06-25T00:00:00.000Z",
      revision_number: 1,
      supersedes_package_id: "source_pkg_1",
      candidates: [candidate],
      readiness_buckets: { ready_for_safety_review: ["candidate_1"], blocked_by_missing_information: [], reference_only: [], abstain: [] },
      policy_summary: { candidate_only: true },
      revision_metadata: {
        source_safety_review_id: "safety_1",
        source_candidate_package_id: "source_pkg_1",
        source_candidate_package_digest: "sha256:9999999999999999999999999999999999999999999999999999999999999999",
        removed_candidate_ids: [],
        block_reason_codes: [],
        downgraded_candidate_ids: [],
      },
    });
    expect(validateCandidatePackageV1(pkg).ok).toBe(true);
    expect(actionHasStructuredIndicationV1(action)).toBe(true);
    expect(actionHasStructuredIndicationV1({ ...action, indication: undefined })).toBe(false);
    expect(FINAL_VERIFIER_STRUCTURED_INDICATION_POLICY_V1).toMatchObject({
      effect: "fail_closed_without_structured_action_indication",
      forbidden_source: "candidate.rationale_free_text",
    });
    expect([...FINAL_VERIFICATION_REQUIRED_SEAMS_V1]).toEqual(expect.arrayContaining([
      "candidate_package_digest_binding",
      "structured_action_indication_for_display",
      "candidate_package_lineage_resolver",
    ]));

    expect(validateCandidatePackageV1({
      ...pkg,
      revision_metadata: {
        ...pkg.revision_metadata,
        source_candidate_package_digest: "sha256:not-a-real-digest",
      },
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.revision_metadata.source_candidate_package_digest", code: "invalid_digest" })]),
    });
    expect(validateCandidatePackageV1({
      ...pkg,
      candidates: [{ ...candidate, action: { ...action, indication: { display: "EGFR-positive NSCLC", source_evidence_refs: [] } } }],
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: "$.candidates[0].action.indication.source_evidence_refs", code: "missing_indication_evidence_refs" })]),
    });
  });

  it("freezes CandidatePackageV1 canonical candidate/package identity and digest semantics", () => {
    const binding = validPlannerBinding();
    const knowledgeSupport = {
      evidence_ref: "kw_ref_1",
      source_type: "guideline" as const,
      trust_tier: "authoritative",
      upstream_evidence_role: "can_drive_recommendation" as const,
      planner_claim_role: "candidate_support" as const,
      region: "US",
      canonical_citation: "Guideline v1",
    };
    const action = { kind: "medication" as const, medication_code: "rxnorm:fixture", medication_name: "Fixture therapy" };
    const candidateId = computePlannerCandidateIdV1({
      binding,
      planner_context_id: "ctx_1",
      planner_context_digest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      candidate_category: "ready_for_safety_review",
      source_match_id: "match_1",
      source_claim_id: "claim_1",
      action,
      patient_evidence_refs: ["case_ref_1"],
      knowledge_supports: [knowledgeSupport],
      missing_information: [],
    });
    const candidateIdWithDifferentClock = computePlannerCandidateIdV1({
      binding,
      planner_context_id: "ctx_1",
      planner_context_digest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      candidate_category: "ready_for_safety_review",
      source_match_id: "match_1",
      source_claim_id: "claim_1",
      action,
      patient_evidence_refs: ["case_ref_1"],
      knowledge_supports: [knowledgeSupport],
      missing_information: [],
    });
    expect(candidateIdWithDifferentClock).toBe(candidateId);
    expect(computePlannerCandidateIdV1({
      binding,
      planner_context_id: "ctx_1",
      planner_context_digest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      candidate_category: "ready_for_safety_review",
      source_match_id: "match_1",
      source_claim_id: "claim_1",
      action: { ...action, medication_code: "rxnorm:changed" },
      patient_evidence_refs: ["case_ref_1"],
      knowledge_supports: [knowledgeSupport],
      missing_information: [],
    })).not.toBe(candidateId);

    const candidate = {
      candidate_id: candidateId,
      candidate_category: "ready_for_safety_review" as const,
      action,
      rationale: "structured contract fixture",
      planner_confidence: 0.5,
      patient_evidence_refs: ["case_ref_1"],
      knowledge_supports: [knowledgeSupport],
      missing_information: [],
      safety_questions: ["external safety review required"],
      requires_safety_review: true,
    };
    const basePackage = {
      schema_version: PLANNER_CANDIDATE_PACKAGE_SCHEMA_VERSION_V1,
      planner_context_id: "ctx_1",
      planner_context_digest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      binding,
      snapshot_digest: binding.snapshot_digest,
      evidence_bundle_digest: binding.evidence_bundle_digest,
      objective_id: binding.objective_id,
      objective_digest: binding.objective_digest,
      treatment_region: binding.treatment_region,
      practice_region: binding.practice_region,
      generated_at: "2026-06-25T00:00:00.000Z",
      revision_number: 0,
      candidates: [candidate],
      readiness_buckets: {
        ready_for_safety_review: [candidateId],
        blocked_by_missing_information: [],
        reference_only: [],
        abstain: [],
      },
      policy_summary: { candidate_only: true },
    };
    const pkgAtT0 = stampCandidatePackageIdentityV1(basePackage);
    const pkgAtT1 = stampCandidatePackageIdentityV1({ ...basePackage, generated_at: "2026-06-25T00:00:01.000Z" });

    expect(validateCandidatePackageCanonicalIdentityV1(pkgAtT0).ok).toBe(true);
    expect(computeCandidatePackageIdV1(pkgAtT0)).toBe(pkgAtT0.candidate_package_id);
    expect(computeCandidatePackageDigestV1(pkgAtT0)).toBe(pkgAtT0.package_digest);
    expect(pkgAtT1.candidate_package_id).toBe(pkgAtT0.candidate_package_id);
    expect(pkgAtT1.package_digest).not.toBe(pkgAtT0.package_digest);
    expect(stampCandidatePackageIdentityV1({ ...basePackage, revision_number: 1 }).candidate_package_id).not.toBe(pkgAtT0.candidate_package_id);
    expect(stampCandidatePackageIdentityV1({ ...basePackage, candidates: [{ ...candidate, rationale: "changed" }] }).candidate_package_id).not.toBe(pkgAtT0.candidate_package_id);

    const stampedPollutedPackage = stampCandidatePackageIdentityV1({ ...basePackage, package_id: "legacy_pkg_1" } as any);
    expect(validateCandidatePackageCanonicalIdentityV1(stampedPollutedPackage)).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "unknown_candidate_package_key" })]),
    });
    const stampedPollutedCandidate = stampCandidatePackageIdentityV1({
      ...basePackage,
      candidates: [{ ...candidate, candidate_type: "clinical_candidate" }],
    } as any);
    expect(validateCandidatePackageCanonicalIdentityV1(stampedPollutedCandidate)).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "unknown_planner_candidate_key" })]),
    });

    expect(validateCandidatePackageCanonicalIdentityV1({
      ...pkgAtT0,
      candidate_package_id: "candidate_package_v1_tampered",
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "candidate_package_id_mismatch" })]),
    });
    expect(validateCandidatePackageCanonicalIdentityV1({
      ...pkgAtT0,
      generated_at: "2026-06-25T00:00:01.000Z",
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "package_digest_mismatch" })]),
    });
    expect(validateCandidatePackageCanonicalIdentityV1({
      ...pkgAtT0,
      package_digest: "sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "package_digest_mismatch" })]),
    });
  });

  it("locks freshness/retraction allowed-use decisions as a shared golden matrix", () => {
    const governance = validGovernance();
    expect(decideKnowledgeContextSupportV1({
      freshness_status: "fresh",
      retraction_status: "not_applicable",
      representation: "structured",
      source_type: "guideline",
      governance,
    }).final_support).toBe("stage_allowed_recommendation_support");
    expect(decideKnowledgeContextSupportV1({
      freshness_status: "fresh",
      retraction_status: "not_applicable",
      representation: "document_rag",
      source_type: "literature",
      governance,
    })).toMatchObject({ final_support: "reference_only", allowed_uses: ["context_reference", "audit"] });
    expect(decideKnowledgeContextSupportV1({
      freshness_status: "unknown",
      retraction_status: "not_applicable",
      representation: "structured",
      source_type: "guideline",
      governance,
    })).toMatchObject({ final_support: "unverified_reference_only", visibility: "audit_only" });
    expect(decideKnowledgeContextSupportV1({
      freshness_status: "fresh",
      retraction_status: "unknown",
      representation: "structured",
      source_type: "guideline",
      governance,
    }).allowed_uses).not.toContain("recommendation_support");
    expect(decideKnowledgeContextSupportV1({
      freshness_status: "fresh",
      retraction_status: "retracted",
      representation: "structured",
      source_type: "guideline",
      governance,
    })).toMatchObject({ final_support: "hard_excluded", allowed_uses: [], visibility: "excluded" });
  });
});

function validGovernance() {
  return {
    blocked: false,
    visibility: "model_safe" as const,
    verification_status: "verified" as const,
    retraction_status: "not_applicable" as const,
    allowed_uses: ["context_reference", "recommendation_support", "audit"] as Array<"context_reference" | "recommendation_support" | "audit">,
    policy_status: "allowed" as const,
    policy_codes: ["governance_checked"] as Array<"governance_checked">,
  };
}

describe("G018 evidence bundle v2 shared schema", () => {
  const originalEvent = {
    case_id: "synthetic_case_0001",
    landmark_id: "synthetic_landmark_0001",
    event_ref: "e001",
    event_index: 1,
    relative_time: "-5.7h",
    seconds_from_landmark: -20520,
    source_event_table: "pharmacy",
    domain: "medication",
    domain_decision: "model_input_reuse_candidate",
    model_facing_allowed: true,
    report_only: false,
    blocked_reason: null,
    unsupported_reason: null,
    payload_summary: "Medication evidence before landmark with ATC anticoagulant semantic token ATC_L3:B01A.",
    audit_note: null,
    model_facing_semantics: [{
      domain: "medication",
      concept_system: "ATC",
      vocab_id: "B01A",
      vocab_token: "ATC_L3:B01A",
      feature_count: 1,
      presence: true,
      source_event_count: 1,
      unknown_bucket_applied: false,
    }],
  };

  function validCaseRow() {
    const schema = evidenceBundleSchemas as Record<string, any>;
    const identity = {
      case_id: originalEvent.case_id,
      event_ref: originalEvent.event_ref,
      source_authority: "ehr_authoritative",
    };
    const canonical_id = schema.computeCaseEventCanonicalIdV1(identity);
    const body = {
      schema_version: "case_event_evidence.v1",
      canonical_id,
      branch: "case_events",
      disposition: "included",
      legacy_index: 0,
      case_id: originalEvent.case_id,
      event_ref: originalEvent.event_ref,
      source_authority: "ehr_authoritative",
      canonical_citation: `case_event/ehr_authoritative/case:${originalEvent.case_id}/${originalEvent.event_ref}`,
      policy_status: "model_facing",
      allowed_uses: { schema_version: "case_event_allowed_uses.v1", values: ["patient_context", "recommendation_support"] },
      original_event: originalEvent,
    };
    return { ...body, item_digest: schema.computeCaseEventEvidenceItemDigestV1(body) };
  }

  function validCaseContainer() {
    const row = validCaseRow();
    const legacy = {
      source_type: "case_event",
      case_id: row.case_id,
      event_ref: row.event_ref,
      text: row.original_event.payload_summary,
      score: 1,
      policy_status: row.policy_status,
      citation: `case:${row.case_id}/${row.event_ref}`,
      metadata: {
        relative_time: row.original_event.relative_time,
        domain: row.original_event.domain,
        domain_decision: row.original_event.domain_decision,
        model_facing_semantics: row.original_event.model_facing_semantics.map((feature: { vocab_token: string }) => feature.vocab_token),
        policy_reason: null,
      },
    };
    return {
      schema_version: "evidence_bundle_container.v2",
      query: "ATC B01A",
      case_id: row.case_id,
      items: [legacy],
      excluded_items: [],
      warnings: [],
      policy_summary: { case_item_count: 1, knowledge_item_count: 0, excluded_item_count: 0, evidence_only: true, diagnosis_prediction_recommendation: false },
      canonical: { knowledge: { included: [], excluded: [] }, case_events: { included: [row], excluded: [] } },
      projection: [{ disposition: "included", index: 0, branch: "case_events", canonical_id: row.canonical_id }],
    };
  }

  function expectDirectContainerInvalid(value: unknown) {
    const schema = evidenceBundleSchemas as Record<string, any>;
    expect(schema.validateEvidenceBundleContainerV2(value)).toMatchObject({ ok: false });
    expect(() => schema.assertEvidenceBundleContainerV2(value)).toThrow(/^evidence_bundle_container_v2_invalid:/);
  }

  it("freezes the case item digest and canonical-id domains and exact formulas", () => {
    const schema = evidenceBundleSchemas as Record<string, any>;
    expect(schema.CASE_EVENT_EVIDENCE_DIGEST_DOMAIN_V1).toEqual({
      domain: "oncoloop.case_event_evidence",
      schema_version: "case_event_evidence.v1",
      canonicalization: "oncoloop_canonical_json.v1",
      digest_algorithm: "sha-256",
      excluded_fields: ["item_digest"],
    });
    expect(schema.CASE_EVENT_CANONICAL_ID_DOMAIN_V1).toEqual({
      domain: "oncoloop.case_event_evidence_id",
      schema_version: "case_event_evidence.v1",
      canonicalization: "oncoloop_canonical_json.v1",
      digest_algorithm: "sha-256",
      excluded_fields: [],
    });
    const row = validCaseRow();
    const { item_digest: _itemDigest, ...body } = row;
    expect(row.item_digest).toBe(sha256DigestCanonicalJsonV1({ digest_domain: schema.CASE_EVENT_EVIDENCE_DIGEST_DOMAIN_V1, item: body }));
    const expectedIdDigest = sha256DigestCanonicalJsonV1({
      digest_domain: schema.CASE_EVENT_CANONICAL_ID_DOMAIN_V1,
      identity: { case_id: row.case_id, event_ref: row.event_ref, source_authority: row.source_authority },
    });
    expect(row.canonical_id).toBe(`caseevent_v1_${expectedIdDigest.slice("sha256:".length)}`);
    expect(row.canonical_id).toMatch(/^caseevent_v1_[0-9a-f]{64}$/);
  });

  const frozenDomainMutations = [
    ["domain", (domain: Record<string, unknown>) => ({ ...domain, domain: `${domain.domain}.hostile` })],
    ["schema_version", (domain: Record<string, unknown>) => ({ ...domain, schema_version: "case_event_evidence.v0" })],
    ["canonicalization", (domain: Record<string, unknown>) => ({ ...domain, canonicalization: "rfc8785" })],
    ["digest_algorithm", (domain: Record<string, unknown>) => ({ ...domain, digest_algorithm: "sha-512" })],
    ["excluded_fields", (domain: Record<string, unknown>) => ({ ...domain, excluded_fields: ["canonical_id"] })],
  ] as const;

  const digestDomainMisuseRows = [
    {
      label: "swapped canonical-ID domain used for item digest",
      mutate(row: any, schema: Record<string, any>) {
        const { item_digest: _itemDigest, ...body } = row;
        return { ...row, item_digest: sha256DigestCanonicalJsonV1({ digest_domain: schema.CASE_EVENT_CANONICAL_ID_DOMAIN_V1, item: body }) };
      },
    },
    {
      label: "swapped item domain used for canonical ID",
      mutate(row: any, schema: Record<string, any>) {
        const identity = { case_id: row.case_id, event_ref: row.event_ref, source_authority: row.source_authority };
        const digest = sha256DigestCanonicalJsonV1({ digest_domain: schema.CASE_EVENT_EVIDENCE_DIGEST_DOMAIN_V1, identity });
        const changed = { ...row, canonical_id: `caseevent_v1_${digest.slice("sha256:".length)}` };
        return { ...changed, item_digest: schema.computeCaseEventEvidenceItemDigestV1(changed) };
      },
    },
    ...frozenDomainMutations.map(([field, mutateDomain]) => ({
      label: `item digest domain mutation: ${field}`,
      mutate(row: any, schema: Record<string, any>) {
        const { item_digest: _itemDigest, ...body } = row;
        const digestDomain = mutateDomain(schema.CASE_EVENT_EVIDENCE_DIGEST_DOMAIN_V1);
        return { ...row, item_digest: sha256DigestCanonicalJsonV1({ digest_domain: digestDomain, item: body }) };
      },
    })),
    ...frozenDomainMutations.map(([field, mutateDomain]) => ({
      label: `canonical-ID domain mutation: ${field}`,
      mutate(row: any, schema: Record<string, any>) {
        const identity = { case_id: row.case_id, event_ref: row.event_ref, source_authority: row.source_authority };
        const digestDomain = mutateDomain(schema.CASE_EVENT_CANONICAL_ID_DOMAIN_V1);
        const digest = sha256DigestCanonicalJsonV1({ digest_domain: digestDomain, identity });
        const changed = { ...row, canonical_id: `caseevent_v1_${digest.slice("sha256:".length)}` };
        return { ...changed, item_digest: schema.computeCaseEventEvidenceItemDigestV1(changed) };
      },
    })),
    {
      label: "item digest reused as canonical-ID digest source",
      mutate(row: any, schema: Record<string, any>) {
        const changed = { ...row, canonical_id: `caseevent_v1_${row.item_digest.slice("sha256:".length)}` };
        return { ...changed, item_digest: schema.computeCaseEventEvidenceItemDigestV1(changed) };
      },
    },
    {
      label: "canonical-ID digest reused as item digest",
      mutate(row: any) {
        return { ...row, item_digest: `sha256:${row.canonical_id.slice("caseevent_v1_".length)}` };
      },
    },
  ];

  it.each(digestDomainMisuseRows)("G018-EVIDENCE-005 rejects $label", ({ mutate }) => {
    const schema = evidenceBundleSchemas as Record<string, any>;
    const container = validCaseContainer();
    const row = mutate(container.canonical.case_events.included[0], schema);
    const projection = [{ ...container.projection[0], canonical_id: row.canonical_id }];
    expectDirectContainerInvalid({
      ...container,
      canonical: { ...container.canonical, case_events: { ...container.canonical.case_events, included: [row] } },
      projection,
    });
  });

  const legacyCanonicalProjectionMismatchRows = [
    ["raw citation mismatch", (container: any) => { container.items[0].citation = "case:synthetic_case_0001/e999"; }],
    ["legacy case_id mismatch", (container: any) => { container.items[0].case_id = "synthetic_case_9999"; }],
    ["legacy event_ref mismatch", (container: any) => { container.items[0].event_ref = "e999"; }],
    ["legacy source_type mismatch", (container: any) => { container.items[0].source_type = "knowledge_context"; }],
    ["legacy text mismatch", (container: any) => { container.items[0].text = "hostile text"; }],
    ["legacy source relative_time mismatch", (container: any) => { container.items[0].metadata.relative_time = "+1h"; }],
    ["legacy source domain mismatch", (container: any) => { container.items[0].metadata.domain = "diagnosis"; }],
    ["legacy source domain_decision mismatch", (container: any) => { container.items[0].metadata.domain_decision = "report_only"; }],
    ["legacy source semantics mismatch", (container: any) => { container.items[0].metadata.model_facing_semantics = ["ATC_L3:C01A"]; }],
    ["canonical original-event case identity mismatch", (container: any) => {
      const schema = evidenceBundleSchemas as Record<string, any>;
      const row = container.canonical.case_events.included[0];
      const changed = { ...row, original_event: { ...row.original_event, case_id: "synthetic_case_9999" } };
      changed.item_digest = schema.computeCaseEventEvidenceItemDigestV1(changed);
      container.canonical.case_events.included[0] = changed;
    }],
    ["canonical original-event event identity mismatch", (container: any) => {
      const schema = evidenceBundleSchemas as Record<string, any>;
      const row = container.canonical.case_events.included[0];
      const changed = { ...row, original_event: { ...row.original_event, event_ref: "e999" } };
      changed.item_digest = schema.computeCaseEventEvidenceItemDigestV1(changed);
      container.canonical.case_events.included[0] = changed;
    }],
    ["canonical original-event payload mismatch", (container: any) => {
      const schema = evidenceBundleSchemas as Record<string, any>;
      const row = container.canonical.case_events.included[0];
      const changed = { ...row, original_event: { ...row.original_event, payload_summary: "hostile source payload" } };
      changed.item_digest = schema.computeCaseEventEvidenceItemDigestV1(changed);
      container.canonical.case_events.included[0] = changed;
    }],
    ["projection disposition mismatch", (container: any) => { container.projection[0].disposition = "excluded"; }],
    ["projection index mismatch", (container: any) => { container.projection[0].index = 1; }],
    ["projection branch mismatch", (container: any) => { container.projection[0].branch = "knowledge"; }],
    ["projection canonical_id mismatch", (container: any) => { container.projection[0].canonical_id = `caseevent_v1_${"0".repeat(64)}`; }],
    ["included legacy row mapped to excluded disposition", (container: any) => {
      const legacy = container.items[0];
      container.items = [];
      container.excluded_items = [{
        source_type: legacy.source_type,
        case_id: legacy.case_id,
        event_ref: legacy.event_ref,
        policy_status: legacy.policy_status,
        citation: legacy.citation,
        reason: "hostile remap",
      }];
      container.projection[0].disposition = "excluded";
    }],
  ] as const;

  it.each(legacyCanonicalProjectionMismatchRows)("G018-EVIDENCE-004 rejects %s", (_label, mutate) => {
    const container = structuredClone(validCaseContainer());
    mutate(container);
    expectDirectContainerInvalid(container);
  });

  it("rejects every digest-covered case-row tamper and separately validates canonical id", () => {
    const schema = evidenceBundleSchemas as Record<string, any>;
    const row = validCaseRow();
    const mutations: Array<[string, (value: any) => any]> = [
      ["case_id", (value) => ({ ...value, case_id: "synthetic_case_9999" })],
      ["event_ref", (value) => ({ ...value, event_ref: "e999" })],
      ["source_authority", (value) => ({ ...value, source_authority: "human_reviewed" })],
      ["original source", (value) => ({ ...value, original_event: { ...value.original_event, source_event_table: "prescriptions" } })],
      ["disposition", (value) => ({ ...value, disposition: "excluded" })],
      ["legacy index", (value) => ({ ...value, legacy_index: 1 })],
      ["canonical id", (value) => ({ ...value, canonical_id: `caseevent_v1_${"f".repeat(64)}` })],
      ["allowed uses", (value) => ({ ...value, allowed_uses: { ...value.allowed_uses, values: ["patient_context"] } })],
    ];
    for (const [label, mutate] of mutations) {
      expect(schema.validateCanonicalCaseEventEvidenceV1(mutate(row)), label).toMatchObject({
        ok: false,
        errors: expect.arrayContaining([expect.objectContaining({ code: "case_event_item_digest_mismatch" })]),
      });
    }
    const wrongId = { ...row, canonical_id: `caseevent_v1_${"f".repeat(64)}` };
    wrongId.item_digest = schema.computeCaseEventEvidenceItemDigestV1(wrongId);
    expect(schema.validateCanonicalCaseEventEvidenceV1(wrongId)).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ code: "case_event_canonical_id_mismatch" })]),
    });
  });

  it("keeps projection digest-free and validates exact one-to-one case projection/content", () => {
    const schema = evidenceBundleSchemas as Record<string, any>;
    const row = validCaseRow();
    const legacy = {
      source_type: "case_event",
      case_id: row.case_id,
      event_ref: row.event_ref,
      text: row.original_event.payload_summary,
      score: 1,
      policy_status: row.policy_status,
      citation: `case:${row.case_id}/${row.event_ref}`,
      metadata: {
        relative_time: row.original_event.relative_time,
        domain: row.original_event.domain,
        domain_decision: row.original_event.domain_decision,
        model_facing_semantics: ["ATC_L3:B01A"],
        policy_reason: null,
      },
    };
    const container = {
      schema_version: "evidence_bundle_container.v2",
      query: "ATC B01A",
      case_id: row.case_id,
      items: [legacy],
      excluded_items: [],
      warnings: [],
      policy_summary: { case_item_count: 1, knowledge_item_count: 0, excluded_item_count: 0, evidence_only: true, diagnosis_prediction_recommendation: false },
      canonical: { knowledge: { included: [], excluded: [] }, case_events: { included: [row], excluded: [] } },
      projection: [{ disposition: "included", index: 0, branch: "case_events", canonical_id: row.canonical_id }],
    };
    expect(schema.validateEvidenceBundleContainerV2(container)).toMatchObject({ ok: true });
    expect(JSON.stringify(container.projection)).not.toMatch(/digest/i);
    for (const projection of [
      [],
      [...container.projection, container.projection[0]],
      [{ ...container.projection[0], index: 1 }],
      [{ ...container.projection[0], branch: "knowledge" }],
      [{ ...container.projection[0], disposition: "excluded" }],
      [{ ...container.projection[0], canonical_id: `caseevent_v1_${"0".repeat(64)}` }],
    ]) {
      expect(schema.validateEvidenceBundleContainerV2({ ...container, projection })).toMatchObject({ ok: false });
    }
    expect(schema.validateEvidenceBundleContainerV2({ ...container, items: [{ ...legacy, text: "tampered" }] })).toMatchObject({ ok: false });
  });

  it("enforces closed sorted case allowed uses and exact strict-knowledge projection content", () => {
    const schema = evidenceBundleSchemas as Record<string, any>;
    const row = validCaseRow();
    for (const values of [["recommendation_support", "patient_context"], ["patient_context", "blocked"], ["patient_context", "patient_context"]]) {
      const changed = { ...row, allowed_uses: { schema_version: "case_event_allowed_uses.v1", values } };
      changed.item_digest = schema.computeCaseEventEvidenceItemDigestV1(changed);
      expect(schema.validateCanonicalCaseEventEvidenceV1(changed)).toMatchObject({ ok: false });
    }

    const knowledge = validStrictItem();
    const legacy = {
      source_type: "knowledge_context",
      text: knowledge.content,
      score: null,
      policy_status: "model_facing",
      citation: "structured:guideline/source_1/entry_1",
      metadata: {},
    };
    const container = {
      schema_version: "evidence_bundle_container.v2",
      query: "guideline",
      case_id: null,
      items: [legacy],
      excluded_items: [],
      warnings: [],
      policy_summary: { evidence_only: true, diagnosis_prediction_recommendation: false },
      canonical: { knowledge: { included: [knowledge], excluded: [] }, case_events: { included: [], excluded: [] } },
      projection: [{ disposition: "included", index: 0, branch: "knowledge", canonical_id: schema.canonicalKnowledgeEvidenceIdV2(knowledge) }],
    };
    expect(schema.validateEvidenceBundleContainerV2(container)).toMatchObject({ ok: true });
    expect(schema.validateEvidenceBundleContainerV2({ ...container, items: [{ ...legacy, text: "tampered" }] })).toMatchObject({ ok: false });
    expect(schema.validateEvidenceBundleContainerV2({ ...container, projection: [{ ...container.projection[0], disposition: "excluded" }] })).toMatchObject({ ok: false });
  });
});

function validPlannerBinding() {
  return {
    run_id: "run_1",
    case_id: "case_1",
    patient_id: "patient_1",
    snapshot_id: "snapshot_1",
    snapshot_digest: "sha256:1111111111111111111111111111111111111111111111111111111111111111",
    evidence_bundle_id: "evidence_bundle_v1_22222222222222222222222222222222",
    evidence_bundle_digest: "sha256:2222222222222222222222222222222222222222222222222222222222222222",
    objective_id: "objective_1",
    objective_type: "systemic_therapy_planning",
    objective_digest: "sha256:3333333333333333333333333333333333333333333333333333333333333333",
    treatment_region: "US",
    practice_region: "US",
    patient_state_schema_version: "patient-state-snapshot-digest.v1",
    evidence_policy_version: "oncoloop-pi-evidence-v1",
  };
}

function validStrictItem() {
  const body = {
    entry_id: "entry_1",
    source_id: "source_1",
    source_type: "guideline" as const,
    trust_tier: "authoritative" as const,
    freshness: { freshness_sla: "P30D", as_of: "2026-06-22T00:00:00Z", storage_mode: "stored_snapshot" as const },
    privacy_class: "public" as const,
    evidence_role: "can_drive_recommendation" as const,
    representation: "structured" as const,
    region: "US" as const,
    validity: "active" as const,
    citation: { kind: "structured_entry" as const, namespace: "guideline" as const, source_id: "source_1", entry_id: "entry_1", version: "v1" },
    content: "Use guideline-concordant evidence only.",
    governance: validGovernance(),
  };
  return {
    ...body,
    item_digest: computeKnowledgeContextItemDigestV1(body),
  };
}

function validArtifactBody(items: ReturnType<typeof validStrictItem>[]) {
  return {
    schema_version: "knowledge_context_artifact.v1" as const,
    producer: "pi-knowledge-warehouse" as const,
    issuer: "oncoloop-orchestrator" as const,
    audience: "pi-evidence" as const,
    scope: { kind: "single_tenant_case" as const, deployment_id: "dep_1", run_id: "run_1", case_id: "case_1", stage: "cip" as const, snapshot_id: "snap_1" },
    policy_version: "knowledge_governance.v1" as const,
    governance_checked_at: "2026-06-22T08:00:00Z",
    governance_epoch: "epoch_1",
    retraction_policy_version: "retraction_policy.v1" as const,
    issued_at: "2026-06-22T08:00:30Z",
    expires_at: "2026-06-22T08:05:30Z",
    replay: { mode: "one_time" as const },
    limits_policy: "knowledge_context_limits.v1" as const,
    items,
    warning_codes: [],
  };
}

describe("final-verifier G013 shared safety and lineage contracts", () => {
  it("exports the exact split-attestation schema versions and digest domain", () => {
    expect(SOURCE_SAFETY_REVIEW_ATTESTATION_SCHEMA_VERSION_V1).toBe("source_safety_review_attestation.v1");
    expect(FINAL_VERIFIER_LINEAGE_ATTESTATION_SCHEMA_VERSION_V1).toBe("final_verifier_lineage_attestation.v1");
    expect(SITE_POLICY_ATTESTATION_SCHEMA_VERSION_V1).toBe("site_policy_attestation.v1");
    expect(SOURCE_SAFETY_ATTESTATION_DIGEST_DOMAIN_V1).toEqual({
      namespace: "oncoloop.source_safety_attestation_digest",
      version: 1,
    });
  });

  it("accepts only the exact source-only safety attestation fields", () => {
    const attestation = validSourceSafetyAttestation();
    expect(assertSourceSafetyReviewAttestationV1({
      attestation,
      binding_digest: attestation.binding_digest,
      safety_review_ref: attestation.safety_review_ref,
      safety_review_id: attestation.safety_review_id,
      safety_feedback_ref: attestation.safety_feedback_ref,
      source_candidate_package_id: attestation.source_candidate_package_id,
      source_candidate_package_digest: attestation.source_candidate_package_digest,
      snapshot_digest: attestation.snapshot_digest,
      evidence_bundle_digest: attestation.evidence_bundle_digest,
      safety_policy_version: attestation.safety_policy_version,
      aggregate_decision: attestation.aggregate_decision,
      aggregate_severity: attestation.aggregate_severity,
    })).toBe(attestation);
    expect(Object.keys(attestation)).toEqual([
      "schema_version",
      "safety_review_ref",
      "safety_review_id",
      "safety_feedback_ref",
      "binding_digest",
      "source_candidate_package_id",
      "source_candidate_package_digest",
      "snapshot_digest",
      "evidence_bundle_digest",
      "safety_policy_version",
      "aggregate_decision",
      "aggregate_severity",
      "review_completed_at",
      "producer_attestation",
    ]);
  });

  it.each([
    ["requested_candidate_package_ref", "candidate_package/current"],
    ["expected_current_candidate_package_digest", `sha256:${"9".repeat(64)}`],
    ["resolved_current_candidate_package_id", "current-package"],
    ["resolver_attestation", { resolved_by: "trusted_host", resolver_id: "resolver-1" }],
    ["source_safety_attestation", validSourceSafetyAttestation()],
  ])("rejects source attestation additional/current/request/resolver field %s", (field, value) => {
    const attestation = validSourceSafetyAttestation();
    expect(() => assertSourceSafetyReviewAttestationV1({
      attestation: { ...attestation, [field]: value },
      safety_review_ref: attestation.safety_review_ref,
      safety_feedback_ref: attestation.safety_feedback_ref,
      source_candidate_package_id: attestation.source_candidate_package_id,
      source_candidate_package_digest: attestation.source_candidate_package_digest,
    })).toThrow(/invalid_fields/);
  });

  it("rejects old monolithic, nested, partial, malformed digest/time, and producer shapes", () => {
    const attestation = validSourceSafetyAttestation();
    const assertRejected = (candidate: unknown) => expect(() => assertSourceSafetyReviewAttestationV1({
      attestation: candidate,
      safety_review_ref: attestation.safety_review_ref,
      safety_feedback_ref: attestation.safety_feedback_ref,
      source_candidate_package_id: attestation.source_candidate_package_id,
      source_candidate_package_digest: attestation.source_candidate_package_digest,
    })).toThrow();

    assertRejected({
      schema_version: "final_verifier_safety_review_attestation.v1",
      safety_review_ref: attestation.safety_review_ref,
      safety_review_id: attestation.safety_review_id,
      safety_feedback_ref: attestation.safety_feedback_ref,
      source_candidate_package_id: attestation.source_candidate_package_id,
      source_candidate_package_digest: attestation.source_candidate_package_digest,
      safety_policy_version: attestation.safety_policy_version,
      aggregate_decision: attestation.aggregate_decision,
      aggregate_severity: attestation.aggregate_severity,
      resolver_attestation: { resolved_by: "trusted_host", resolver_id: "resolver-1" },
    });
    const { source_candidate_package_id: _missingSourceId, ...missingSourceIdentity } = attestation;
    assertRejected(missingSourceIdentity);
    assertRejected({ ...attestation, binding_digest: "sha256:ABC" });
    assertRejected({ ...attestation, review_completed_at: "2026-02-31T00:00:00Z" });
    assertRejected({ ...attestation, producer_attestation: { ...attestation.producer_attestation, resolver_id: "forbidden" } });
  });

  it("computes a deterministic canonical source-attestation digest", () => {
    const attestation = validSourceSafetyAttestation();
    const reordered = Object.fromEntries(Object.entries(attestation).reverse()) as unknown as SourceSafetyReviewAttestationV1;
    expect(computeSourceSafetyAttestationDigestV1(attestation)).toBe(computeSourceSafetyAttestationDigestV1(reordered));
    expect(computeSourceSafetyAttestationDigestV1(attestation)).toBe(sha256DigestCanonicalJsonV1({
      digest_domain: SOURCE_SAFETY_ATTESTATION_DIGEST_DOMAIN_V1,
      source_safety_attestation: attestation,
    }));
    expect(computeSourceSafetyAttestationDigestV1(attestation)).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("accepts revision_number=0 with mandatory source identity equal to canonical current identity", () => {
    const current = validUnrevisedCandidatePackage();
    const sourceAttestation = validSourceSafetyAttestation({
      source_candidate_package_id: current.candidate_package_id,
      source_candidate_package_digest: current.package_digest,
      snapshot_digest: current.snapshot_digest,
      evidence_bundle_digest: current.evidence_bundle_digest,
    });
    const lineageAttestation = validLineageAttestation(current, sourceAttestation);
    const resolution = {
      current_package: current,
      source_safety_attestation: sourceAttestation,
      lineage_attestation: lineageAttestation,
    };
    expect(assertFinalVerifierLineageResolutionV1({
      resolution,
      binding_digest: sourceAttestation.binding_digest,
      candidate_package_ref: lineageAttestation.requested_candidate_package_ref,
      expected_current_candidate_package_digest: current.package_digest,
      safety_review_ref: sourceAttestation.safety_review_ref,
      safety_feedback_ref: sourceAttestation.safety_feedback_ref,
    })).toMatchObject({ current_package: current, source_safety_attestation: sourceAttestation });
  });

  it("fails closed on legacy/partial lineage shapes and revision-0 source mismatches", () => {
    const current = validUnrevisedCandidatePackage();
    const sourceAttestation = validSourceSafetyAttestation({
      source_candidate_package_id: current.candidate_package_id,
      source_candidate_package_digest: current.package_digest,
      snapshot_digest: current.snapshot_digest,
      evidence_bundle_digest: current.evidence_bundle_digest,
    });
    const lineageAttestation = validLineageAttestation(current, sourceAttestation);
    const assertRejected = (resolution: unknown) => expect(() => assertFinalVerifierLineageResolutionV1({
      resolution,
      binding_digest: sourceAttestation.binding_digest,
      candidate_package_ref: lineageAttestation.requested_candidate_package_ref,
      expected_current_candidate_package_digest: current.package_digest,
      safety_review_ref: sourceAttestation.safety_review_ref,
      safety_feedback_ref: sourceAttestation.safety_feedback_ref,
    })).toThrow();

    assertRejected({ current_package: current, source_safety_attestation: sourceAttestation });
    assertRejected({
      current_package: current,
      source_safety_attestation: sourceAttestation,
      lineage_attestation: { ...lineageAttestation, source_safety_attestation: sourceAttestation },
    });
    assertRejected({
      current_package: current,
      source_safety_attestation: sourceAttestation,
      lineage_attestation: lineageAttestation,
      verified: true,
    });
    assertRejected({
      current_package: current,
      source_safety_attestation: { ...sourceAttestation, source_candidate_package_id: "different-source" },
      lineage_attestation: lineageAttestation,
    });
    assertRejected({
      current_package: current,
      source_safety_attestation: sourceAttestation,
      lineage_attestation: { ...lineageAttestation, source_safety_attestation_digest: `sha256:${"0".repeat(64)}` },
    });
  });

  it("requires a canonical source package and complete bindings for revised lineage", () => {
    const source = validUnrevisedCandidatePackage();
    const current = validRevisedCandidatePackage(source);
    const sourceAttestation = validSourceSafetyAttestation({
      safety_review_id: current.revision_metadata!.source_safety_review_id,
      source_candidate_package_id: source.candidate_package_id,
      source_candidate_package_digest: source.package_digest,
      snapshot_digest: source.snapshot_digest,
      evidence_bundle_digest: source.evidence_bundle_digest,
    });
    const lineageAttestation = validLineageAttestation(current, sourceAttestation);
    const input = {
      binding_digest: sourceAttestation.binding_digest,
      candidate_package_ref: lineageAttestation.requested_candidate_package_ref,
      expected_current_candidate_package_digest: current.package_digest,
      safety_review_ref: sourceAttestation.safety_review_ref,
      safety_feedback_ref: sourceAttestation.safety_feedback_ref,
    };
    const resolution = {
      current_package: current,
      source_package: source,
      source_safety_attestation: sourceAttestation,
      lineage_attestation: lineageAttestation,
    };
    expect(assertFinalVerifierLineageResolutionV1({ resolution, ...input })).toMatchObject({
      current_package: current,
      source_package: source,
    });
    const { source_package: _sourcePackage, ...missingSourcePackage } = resolution;
    expect(() => assertFinalVerifierLineageResolutionV1({ resolution: missingSourcePackage, ...input })).toThrow(/revision_markers_incomplete/);
    const wrongSnapshotAttestation = { ...sourceAttestation, snapshot_digest: `sha256:${"f".repeat(64)}` };
    expect(() => assertFinalVerifierLineageResolutionV1({
      resolution: {
        ...resolution,
        source_safety_attestation: wrongSnapshotAttestation,
        lineage_attestation: {
          ...lineageAttestation,
          source_safety_attestation_digest: computeSourceSafetyAttestationDigestV1(wrongSnapshotAttestation),
        },
      },
      ...input,
    })).toThrow(/source_snapshot_digest_mismatch/);
  });

  it("validates the exact closed site-policy attestation and effective resolver binding", () => {
    const attestation = validSitePolicyAttestation();
    const assertionInput = {
      evidence_bundle_ref: attestation.evidence_bundle_ref,
      evidence_bundle_digest: attestation.evidence_bundle_digest,
      evidence_ref: attestation.evidence_ref,
      source_id: attestation.source_id,
      source_digest: attestation.source_digest,
      expected_site_id: attestation.site_id,
      expected_policy_id: attestation.policy_id,
      required_allowed_use: "recommendation_support" as const,
    };
    expect(assertSitePolicyAttestationV1({ attestation, ...assertionInput })).toBe(attestation);
    expect(() => assertSitePolicyAttestationV1({ attestation: { ...attestation, current_package_id: "forbidden" }, ...assertionInput })).toThrow(/invalid_fields/);
    expect(() => assertSitePolicyAttestationV1({ attestation: { ...attestation, source_digest: "sha256:BAD" }, ...assertionInput })).toThrow(/source_digest_invalid/);
    expect(() => assertSitePolicyAttestationV1({ attestation: { ...attestation, allowed_uses: ["recommendation-support"] }, ...assertionInput })).toThrow(/required_allowed_use_missing/);
    expect(() => assertSitePolicyAttestationV1({ attestation: { ...attestation, effective_until: "2026-07-09T11:59:59Z" }, ...assertionInput })).toThrow(/not_effective_at_resolution/);
    expect(() => assertSitePolicyAttestationV1({ attestation: { ...attestation, resolver_attestation: { ...attestation.resolver_attestation, resolved_at: "not-a-time" } }, ...assertionInput })).toThrow(/resolved_at_invalid/);
  });

  it("keeps the shared final-verification result free of local display/store identity fields", () => {
    const result: FinalVerificationResultContractV1 = {
      schema_version: "final_verification_result.v1",
      final_verification_ref: "final_verification/ref-1",
      final_verification_digest: `sha256:${"8".repeat(64)}`,
      source_candidate_package_id: "candidate-package-1",
      source_candidate_package_digest: `sha256:${"7".repeat(64)}`,
      execution_status: "passed",
      display_allowed: false,
      required_seams_checked: [],
    };
    expect(result).not.toHaveProperty("display_candidate_ids");
    expect(result).not.toHaveProperty("verification_id");
    expect(result).not.toHaveProperty("idempotency_fingerprint");
    expect(result).not.toHaveProperty("generated_at");
  });
});

function validSourceSafetyAttestation(
  overrides: Partial<SourceSafetyReviewAttestationV1> = {},
): SourceSafetyReviewAttestationV1 {
  return {
    schema_version: "source_safety_review_attestation.v1",
    safety_review_ref: "safety_review/review-1",
    safety_review_id: "review-1",
    safety_feedback_ref: "safety_feedback/feedback-1",
    binding_digest: `sha256:${"1".repeat(64)}`,
    source_candidate_package_id: "candidate-package-1",
    source_candidate_package_digest: `sha256:${"2".repeat(64)}`,
    snapshot_digest: `sha256:${"3".repeat(64)}`,
    evidence_bundle_digest: `sha256:${"4".repeat(64)}`,
    safety_policy_version: "safety-policy.v1",
    aggregate_decision: "block",
    aggregate_severity: "critical",
    review_completed_at: "2026-07-09T12:00:00.123456789Z",
    producer_attestation: {
      produced_by: "pi_clinical_safety_review.site_check",
      package_name: "@gelato/pi-clinical-safety-review",
      policy_id: "oncoloop-pi-clinical-safety-review-v1",
    },
    ...overrides,
  };
}

function validUnrevisedCandidatePackage() {
  const binding = validPlannerBinding();
  return stampCandidatePackageIdentityV1({
    schema_version: PLANNER_CANDIDATE_PACKAGE_SCHEMA_VERSION_V1,
    planner_context_id: "ctx_final_verifier_1",
    planner_context_digest: `sha256:${"5".repeat(64)}`,
    binding,
    snapshot_digest: binding.snapshot_digest,
    evidence_bundle_digest: binding.evidence_bundle_digest,
    objective_id: binding.objective_id,
    objective_digest: binding.objective_digest,
    treatment_region: binding.treatment_region,
    practice_region: binding.practice_region,
    generated_at: "2026-07-09T11:00:00Z",
    revision_number: 0,
    candidates: [],
    readiness_buckets: {
      ready_for_safety_review: [],
      blocked_by_missing_information: [],
      reference_only: [],
      abstain: [],
    },
    policy_summary: { candidate_only: true },
  });
}

function validLineageAttestation(
  current: ReturnType<typeof validUnrevisedCandidatePackage>,
  source: SourceSafetyReviewAttestationV1,
) {
  return {
    schema_version: "final_verifier_lineage_attestation.v1" as const,
    binding_digest: source.binding_digest,
    requested_candidate_package_ref: `candidate_package/${current.candidate_package_id}`,
    expected_current_candidate_package_digest: current.package_digest,
    resolved_current_candidate_package_id: current.candidate_package_id,
    resolved_current_candidate_package_digest: current.package_digest,
    source_safety_review_ref: source.safety_review_ref,
    source_safety_review_id: source.safety_review_id,
    source_safety_feedback_ref: source.safety_feedback_ref,
    source_safety_attestation_digest: computeSourceSafetyAttestationDigestV1(source),
    source_safety_policy_version: source.safety_policy_version,
    source_candidate_package_id: source.source_candidate_package_id,
    source_candidate_package_digest: source.source_candidate_package_digest,
    resolver_attestation: {
      resolved_by: "trusted_host" as const,
      resolver_id: "lineage-resolver-1",
      requested_candidate_package_ref: `candidate_package/${current.candidate_package_id}`,
      requested_safety_review_ref: source.safety_review_ref,
      resolved_at: "2026-07-09T12:01:00Z",
    },
  };
}

function validRevisedCandidatePackage(source: ReturnType<typeof validUnrevisedCandidatePackage>) {
  return stampCandidatePackageIdentityV1({
    schema_version: PLANNER_CANDIDATE_PACKAGE_SCHEMA_VERSION_V1,
    planner_context_id: source.planner_context_id,
    planner_context_digest: source.planner_context_digest,
    binding: source.binding,
    snapshot_digest: source.snapshot_digest,
    evidence_bundle_digest: source.evidence_bundle_digest,
    objective_id: source.objective_id,
    objective_digest: source.objective_digest,
    treatment_region: source.treatment_region,
    practice_region: source.practice_region,
    generated_at: "2026-07-09T11:30:00Z",
    revision_number: 1,
    supersedes_package_id: source.candidate_package_id,
    candidates: [],
    readiness_buckets: {
      ready_for_safety_review: [],
      blocked_by_missing_information: [],
      reference_only: [],
      abstain: [],
    },
    policy_summary: { candidate_only: true },
    revision_metadata: {
      source_safety_review_id: "review-1",
      source_candidate_package_id: source.candidate_package_id,
      source_candidate_package_digest: source.package_digest,
      removed_candidate_ids: [],
      block_reason_codes: [],
      downgraded_candidate_ids: [],
    },
  });
}

function validSitePolicyAttestation() {
  return {
    schema_version: "site_policy_attestation.v1" as const,
    site_id: "site-1",
    policy_id: "policy-1",
    policy_version: "policy-1.v3",
    evidence_bundle_ref: "evbundle_v1_fixture",
    evidence_bundle_digest: `sha256:${"a".repeat(64)}`,
    evidence_ref: "evidence-1",
    source_id: "source-1",
    source_digest: `sha256:${"b".repeat(64)}`,
    effective_from: "2026-07-01T00:00:00Z",
    effective_until: "2026-07-31T23:59:59Z",
    allowed_uses: ["recommendation_support"],
    status: "active" as const,
    resolver_attestation: {
      resolved_by: "trusted_host" as const,
      resolver_id: "site-policy-resolver-1",
      requested_site_id: "site-1",
      requested_policy_id: "policy-1",
      requested_evidence_ref: "evidence-1",
      requested_source_id: "source-1",
      requested_source_digest: `sha256:${"b".repeat(64)}`,
      resolved_at: "2026-07-09T12:00:00Z",
    },
  };
}
