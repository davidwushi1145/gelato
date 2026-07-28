import { describe, expect, it } from "vitest";
import { checkDoseRange } from "../src/checks/dose-range.ts";
import { checkPeriProcedureAnticoag } from "../src/checks/peri-procedure-anticoag.ts";
import {
  assertResolvedEvidenceBundle,
  assertResolvedSnapshot,
  extractSnapshotView,
} from "../src/context/safety-review-input.ts";
import { FIXTURE_SAFETY_RULE_SET_V1 } from "../src/rules/fixture-safety-rules.ts";
import type { SafetyRuleSetV1 } from "../src/rules/rule-provider.ts";
import {
  bindingFixture,
  buildCandidatePackage,
  defaultSiteCheckArgs,
  emptySnapshot,
  readyCandidateWithAction,
  readyMedicationCandidate,
  siteCheckHarness,
} from "./fixtures.ts";

/** Minimal StateAtom-shaped entry (the fields the safety extractor reads). */
function stateAtom(domain: string, code: string, value?: string | number, lifecycle = "active"): Record<string, unknown> {
  return {
    atom_id: `atom-${domain}-${code}`,
    category: "observed_fact",
    domain,
    assertion: `${domain}: ${code}`,
    normalized: { code, ...(value !== undefined ? { value } : {}) },
    temporal: { status: lifecycle },
  };
}

/** Locked-snapshot stub in the REAL patient-state shape: StateAtom channels, no flat arrays. */
function atomSnapshot(observedFacts: Record<string, unknown>[], channels: Record<string, unknown[]> = {}): Record<string, unknown> {
  return {
    locked: true,
    patient_id: bindingFixture.patient_id,
    snapshot_id: bindingFixture.snapshot_id,
    snapshot_digest: bindingFixture.snapshot_digest,
    state_version: "state-version-1",
    validation_id: "validation-1",
    observed_facts: observedFacts,
    ...channels,
  };
}

async function runMedication(medicationCode: string, snapshot: Record<string, unknown>, overrides = {}) {
  const pkg = buildCandidatePackage([readyMedicationCandidate("cand-1", medicationCode)]);
  const { siteCheck } = siteCheckHarness(pkg, snapshot, overrides);
  return siteCheck.execute("hardening", defaultSiteCheckArgs());
}

async function runDiagnosticTest(testCode: string, snapshot: Record<string, unknown>, overrides = {}) {
  const pkg = buildCandidatePackage([readyCandidateWithAction("cand-1", { kind: "diagnostic_test", test_code: testCode, test_name: testCode })]);
  const { siteCheck } = siteCheckHarness(pkg, snapshot, overrides);
  return siteCheck.execute("hardening", defaultSiteCheckArgs());
}

describe("R1 — StateAtom-shaped locked snapshots are extracted (fail-open)", () => {
  it("extracts allergy/medication/observation views from StateAtom channels", () => {
    const view = extractSnapshotView(
      atomSnapshot(
        [
          stateAtom("allergy", "allergen:penicillin"),
          stateAtom("medication", "rxnorm:aspirin"),
          stateAtom("genomics", "Biomarker:EGFR", "Positive"),
        ],
      ),
    );
    expect(view.allergy_codes).toContain("allergen:penicillin");
    expect(view.active_medication_codes).toContain("rxnorm:aspirin");
    expect(view.biomarkers).toContainEqual({ code: "biomarker:egfr", status: "positive" });
  });

  it("critically blocks a contraindicated medication from a StateAtom allergy fact", async () => {
    const result = await runMedication("rxnorm:penicillin", atomSnapshot([stateAtom("allergy", "allergen:penicillin")]));
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_severity).toBe("critical");
    expect(result.terminate).toBeUndefined();
    expect(typeof result.details.safety_review_ref).toBe("string");
    expect(result.details.final_verifier_handoff).toMatchObject({
      package_path: "HumanReview",
      critical_safety_block: true,
      terminate_before_final_verifier: false,
    });
  });

  it("blocks a drug interaction against the current_medications StateAtom projection", async () => {
    const snapshot = atomSnapshot([], { current_medications: [stateAtom("medication", "rxnorm:aspirin")] });
    const result = await runMedication("rxnorm:warfarin", snapshot);
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
  });

  it("does not treat a historical medication atom as active", async () => {
    const snapshot = atomSnapshot([stateAtom("medication", "rxnorm:aspirin", undefined, "historical")]);
    const result = await runMedication("rxnorm:warfarin", snapshot);
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("allow");
  });

  it("treats a medication atom with an unknown lifecycle as possibly active (fail closed)", async () => {
    const snapshot = atomSnapshot([stateAtom("medication", "rxnorm:aspirin", undefined, "unknown")]);
    const result = await runMedication("rxnorm:warfarin", snapshot);
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
  });

  it("still reads a flat current_medications array (non-atom hosts)", async () => {
    const snapshot = { ...emptySnapshot(), current_medications: [{ medication_code: "rxnorm:aspirin" }] };
    const result = await runMedication("rxnorm:warfarin", snapshot);
    expect(result.details.status).toBe("blocked");
  });

  it("satisfies a biomarker gate from an observed StateAtom result", async () => {
    const snapshot = atomSnapshot([stateAtom("genomics", "biomarker:her2", "Positive")]);
    const result = await runMedication("rxnorm:trastuzumab", snapshot);
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("allow");
  });
});

describe("R2 — snapshot boundary mirrors the planner's trusted boundary (fail-open)", () => {
  it("rejects an unlocked snapshot draft", () => {
    expect(() => assertResolvedSnapshot({ ...emptySnapshot(), locked: false }, bindingFixture)).toThrow(/locked_snapshot_not_locked/);
  });

  it("rejects a snapshot missing state_version or validation_id", () => {
    const { state_version: _sv, ...withoutStateVersion } = emptySnapshot();
    expect(() => assertResolvedSnapshot(withoutStateVersion, bindingFixture)).toThrow(/locked_snapshot_missing_state_version/);
    const { validation_id: _vid, ...withoutValidationId } = emptySnapshot();
    expect(() => assertResolvedSnapshot(withoutValidationId, bindingFixture)).toThrow(/locked_snapshot_missing_validation_id/);
  });

  it("rejects a snapshot whose snapshot_id does not match the binding", () => {
    expect(() => assertResolvedSnapshot({ ...emptySnapshot(), snapshot_id: "other-snapshot" }, bindingFixture)).toThrow(/locked_snapshot_snapshot_id_binding_mismatch/);
  });

  it("site_check fails closed (blocked) on an unlocked snapshot", async () => {
    const result = await runMedication("rxnorm:safe-drug", { ...emptySnapshot(), locked: false });
    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("CLINICAL_SAFETY_REVIEW_INPUT_BLOCKED");
  });
});

describe("R3 — incomparable planned doses escalate instead of being dropped (fail-open)", () => {
  it("require_review when the planned dose has no unit", async () => {
    const snapshot = { ...emptySnapshot(), planned_doses: [{ medication_code: "rxnorm:methotrexate", dose: 5000 }] };
    const result = await runMedication("rxnorm:methotrexate", snapshot);
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("require_review when the planned dose is a non-numeric value", async () => {
    const snapshot = { ...emptySnapshot(), planned_doses: [{ medication_code: "rxnorm:methotrexate", dose: "5000", unit: "mg" }] };
    const result = await runMedication("rxnorm:methotrexate", snapshot);
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("regression guard: a readable out-of-range dose still blocks", async () => {
    const snapshot = { ...emptySnapshot(), planned_doses: [{ medication_code: "rxnorm:methotrexate", dose: 5000, unit: "mg" }] };
    const result = await runMedication("rxnorm:methotrexate", snapshot);
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
  });
});

describe("R4 — pending baseline tests do not satisfy the requirement (fail-open)", () => {
  it("require_review when the required test is on file with a pending status", async () => {
    const snapshot = { ...emptySnapshot(), biomarkers: [{ code: "test:lvef", status: "pending" }] };
    const result = await runMedication("rxnorm:doxorubicin", snapshot);
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("allows when the required test carries a completed result", async () => {
    const snapshot = { ...emptySnapshot(), biomarkers: [{ code: "test:lvef", status: "55" }] };
    const result = await runMedication("rxnorm:doxorubicin", snapshot);
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("allow");
  });
});

describe("R5 — injected rule sets are normalized at ingestion (fail-open)", () => {
  const mixedCaseRules: SafetyRuleSetV1 = {
    ...FIXTURE_SAFETY_RULE_SET_V1,
    allergy_rules: [{ medication_code: "RxNorm:Penicillin", allergen_codes: ["Allergen:Penicillin"], rule_ref: "rule:mixed:allergy" }],
    interaction_rules: [{ medication_code: "RxNorm:Warfarin", interacts_with: ["RxNorm:Aspirin"], decision: "block", rule_ref: "rule:mixed:interaction" }],
    renal_hepatic_dose_rules: [{ medication_code: "RxNorm:Cisplatin", organ_function_code: "Organ:Renal_Function", impaired_status: "Severe", decision: "block", rule_ref: "rule:mixed:renal" }],
  };
  const ruleProvider = { getRuleSet: () => mixedCaseRules };

  it("blocks an allergy contraindication from mixed-case allergen codes", async () => {
    const snapshot = { ...emptySnapshot(), allergies: [{ substance_code: "allergen:penicillin" }] };
    const result = await runMedication("rxnorm:penicillin", snapshot, { ruleProvider });
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_severity).toBe("critical");
  });

  it("blocks a drug interaction from mixed-case interacts_with codes", async () => {
    const snapshot = { ...emptySnapshot(), active_medications: [{ medication_code: "rxnorm:aspirin" }] };
    const result = await runMedication("rxnorm:warfarin", snapshot, { ruleProvider });
    expect(result.details.status).toBe("blocked");
  });

  it("blocks an organ-function contraindication from mixed-case organ codes/statuses", async () => {
    const snapshot = { ...emptySnapshot(), biomarkers: [{ code: "organ:renal_function", status: "severe" }] };
    const result = await runMedication("rxnorm:cisplatin", snapshot, { ruleProvider });
    expect(result.details.status).toBe("blocked");
  });

  it("allows a biomarker prerequisite from mixed-case rule codes/statuses", async () => {
    const ruleProvider = {
      getRuleSet: () => ({
        ...FIXTURE_SAFETY_RULE_SET_V1,
        biomarker_rules: [{ action_code: "RxNorm:Trastuzumab", required_biomarker_code: "Biomarker:HER2", required_status: "Positive", rule_ref: "rule:mixed:biomarker" }],
        regulatory_gate_rules: [],
      }),
    };
    const snapshot = { ...emptySnapshot(), biomarkers: [{ code: "biomarker:her2", status: "positive" }] };
    const result = await runMedication("rxnorm:trastuzumab", snapshot, { ruleProvider });
    expect(result.details.aggregate_decision).toBe("allow");
  });

  it("allows a regulatory gate from mixed-case rule codes/statuses", async () => {
    const ruleProvider = {
      getRuleSet: () => ({
        ...FIXTURE_SAFETY_RULE_SET_V1,
        biomarker_rules: [],
        regulatory_gate_rules: [{ action_code: "RxNorm:Osimertinib", required_biomarker_code: "Biomarker:EGFR", required_status: "Positive", rule_ref: "rule:mixed:regulatory" }],
      }),
    };
    const snapshot = { ...emptySnapshot(), biomarkers: [{ code: "biomarker:egfr", status: "positive" }] };
    const result = await runMedication("rxnorm:osimertinib", snapshot, { ruleProvider });
    expect(result.details.aggregate_decision).toBe("allow");
  });

  it("allows a baseline requirement from mixed-case rule codes", async () => {
    const ruleProvider = {
      getRuleSet: () => ({
        ...FIXTURE_SAFETY_RULE_SET_V1,
        baseline_test_rules: [{ action_code: "RxNorm:Doxorubicin", required_test_code: "Test:LVEF", rule_ref: "rule:mixed:baseline" }],
      }),
    };
    const snapshot = { ...emptySnapshot(), biomarkers: [{ code: "test:lvef", status: "55" }] };
    const result = await runMedication("rxnorm:doxorubicin", snapshot, { ruleProvider });
    expect(result.details.aggregate_decision).toBe("allow");
  });

  it("requires review for contrast safety from mixed-case rule codes/statuses", async () => {
    const ruleProvider = {
      getRuleSet: () => ({
        ...FIXTURE_SAFETY_RULE_SET_V1,
        contrast_safety_rules: [{ test_code: "Test:CT-With-Contrast", renal_function_code: "Organ:Renal_Function", impaired_status: "Moderate", decision: "require_review", rule_ref: "rule:mixed:contrast" }],
      }),
    };
    const snapshot = { ...emptySnapshot(), biomarkers: [{ code: "organ:renal_function", status: "moderate" }] };
    const result = await runDiagnosticTest("test:ct-with-contrast", snapshot, { ruleProvider });
    expect(result.details.aggregate_decision).toBe("require_review");
  });
});

describe("R5b — rule decisions are normalized/validated at ingestion", () => {
  it("normalizes mixed-case block decisions before checks branch on them", async () => {
    const mixedDecisionRules = {
      ...FIXTURE_SAFETY_RULE_SET_V1,
      interaction_rules: [{ medication_code: "RxNorm:Warfarin", interacts_with: ["RxNorm:Aspirin"], decision: "Block", rule_ref: "rule:mixed-decision:interaction" }],
    } as unknown as SafetyRuleSetV1;
    const snapshot = { ...emptySnapshot(), active_medications: [{ medication_code: "rxnorm:aspirin" }] };
    const result = await runMedication("rxnorm:warfarin", snapshot, { ruleProvider: { getRuleSet: () => mixedDecisionRules } });
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
  });

  it("normalizes spaced require-review decisions before aggregation", async () => {
    const mixedDecisionRules = {
      ...FIXTURE_SAFETY_RULE_SET_V1,
      high_alert_medication_rules: [{ medication_code: "RxNorm:Fentanyl", decision: "Require Review", rule_ref: "rule:mixed-decision:high-alert" }],
    } as unknown as SafetyRuleSetV1;
    const result = await runMedication("rxnorm:fentanyl", emptySnapshot(), { ruleProvider: { getRuleSet: () => mixedDecisionRules } });
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("returns rules-unavailable for an invalid decision vocabulary", async () => {
    const invalidDecisionRules = {
      ...FIXTURE_SAFETY_RULE_SET_V1,
      high_alert_medication_rules: [{ medication_code: "RxNorm:Fentanyl", decision: "allow", rule_ref: "rule:invalid-decision:high-alert" }],
    } as unknown as SafetyRuleSetV1;
    const result = await runMedication("rxnorm:fentanyl", emptySnapshot(), { ruleProvider: { getRuleSet: () => invalidDecisionRules } });
    expect(result.details.status).toBe("unavailable");
    expect(result.details.code).toBe("CLINICAL_SAFETY_REVIEW_RULES_UNAVAILABLE");
  });
});

describe("R5c — governed organ/contrast evidence missing or unreadable fails closed", () => {
  it("requires review when organ-function evidence is absent for a governed medication", async () => {
    const result = await runMedication("rxnorm:cisplatin", emptySnapshot());
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("requires review when organ-function evidence is present but not explicitly modeled as an impaired status", async () => {
    const snapshot = { ...emptySnapshot(), biomarkers: [{ code: "organ:renal_function", status: "unknown" }] };
    const result = await runMedication("rxnorm:cisplatin", snapshot);
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("requires review when renal-function evidence is absent for a governed contrast test", async () => {
    const result = await runDiagnosticTest("test:ct-with-contrast", emptySnapshot());
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("lets block-level organ-function evidence dominate conflicting same-code observations", async () => {
    const snapshot = { ...emptySnapshot(), biomarkers: [{ code: "organ:renal_function", status: "moderate" }, { code: "organ:renal_function", status: "severe" }] };
    const result = await runMedication("rxnorm:cisplatin", snapshot);
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
  });

  it("lets block-level contrast renal evidence dominate conflicting same-code observations", async () => {
    const snapshot = { ...emptySnapshot(), biomarkers: [{ code: "organ:renal_function", status: "moderate" }, { code: "organ:renal_function", status: "severe" }] };
    const result = await runDiagnosticTest("test:ct-with-contrast", snapshot);
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
  });
});

describe("R6 — regulatory gate never hard-blocks on a non-definitive status (over-block)", () => {
  const gateSnapshot = (status: string) => ({ ...emptySnapshot(), biomarkers: [{ code: "biomarker:egfr", status }] });

  it.each(["pending", "indeterminate", "equivocal", " unknown "])("require_review for observed status %j", async (status) => {
    const result = await runMedication("rxnorm:osimertinib", gateSnapshot(status));
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("regression guard: a definitive contradicting status still blocks", async () => {
    const result = await runMedication("rxnorm:osimertinib", gateSnapshot("negative"));
    expect(result.details.status).toBe("blocked");
  });

  it("blocks on a definitive genomic contradiction from the patient-state vocabulary (wild_type)", async () => {
    const result = await runMedication("rxnorm:osimertinib", gateSnapshot("wild_type"));
    expect(result.details.status).toBe("blocked");
  });
});

describe("R7 — rule loading/evaluation failures return structured results", () => {
  it("unavailable when the rule provider rejects", async () => {
    const ruleProvider = { getRuleSet: () => Promise.reject(new Error("rule engine outage")) };
    const result = await runMedication("rxnorm:safe-drug", emptySnapshot(), { ruleProvider });
    expect(result.details.status).toBe("unavailable");
    expect(result.details.code).toBe("CLINICAL_SAFETY_REVIEW_RULES_UNAVAILABLE");
  });

  it("unavailable when the rule provider returns a malformed rule set", async () => {
    const ruleProvider = { getRuleSet: () => ({ rule_set_id: "broken" }) as unknown as SafetyRuleSetV1 };
    const result = await runMedication("rxnorm:safe-drug", emptySnapshot(), { ruleProvider });
    expect(result.details.status).toBe("unavailable");
    expect(result.details.code).toBe("CLINICAL_SAFETY_REVIEW_RULES_UNAVAILABLE");
  });
});

describe("R8 — resolved evidence bundle identity is validated against the binding", () => {
  const boundBundle = { evidence_bundle_id: bindingFixture.evidence_bundle_id, evidence_bundle_digest: bindingFixture.evidence_bundle_digest };

  it("accepts a binding-matched bundle and tolerates an absent bundle", () => {
    expect(() => assertResolvedEvidenceBundle(boundBundle, bindingFixture)).not.toThrow();
    expect(() => assertResolvedEvidenceBundle(undefined, bindingFixture)).not.toThrow();
  });

  it("rejects a bundle whose digest does not match the binding", () => {
    expect(() => assertResolvedEvidenceBundle({ ...boundBundle, evidence_bundle_digest: `sha256:${"9".repeat(64)}` }, bindingFixture)).toThrow(/evidence_bundle_digest_binding_mismatch/);
  });

  it("site_check fails closed (blocked) when the resolver returns a mismatched bundle", async () => {
    const pkg = buildCandidatePackage([readyMedicationCandidate("cand-1", "rxnorm:safe-drug")]);
    const { siteCheck } = siteCheckHarness(pkg, emptySnapshot(), {
      trustedSafetyReviewInputResolver: () => ({ locked_snapshot: emptySnapshot(), evidence_bundle: { ...boundBundle, evidence_bundle_id: "other-bundle" } }),
    });
    const result = await siteCheck.execute("r8-1", defaultSiteCheckArgs());
    expect(result.details.status).toBe("blocked");
    expect(result.details.code).toBe("CLINICAL_SAFETY_REVIEW_INPUT_BLOCKED");
  });

  it("site_check passes when the resolver returns a binding-matched bundle", async () => {
    const pkg = buildCandidatePackage([readyMedicationCandidate("cand-1", "rxnorm:safe-drug")]);
    const { siteCheck } = siteCheckHarness(pkg, emptySnapshot(), {
      trustedSafetyReviewInputResolver: () => ({ locked_snapshot: emptySnapshot(), evidence_bundle: boundBundle }),
    });
    const result = await siteCheck.execute("r8-2", defaultSiteCheckArgs());
    expect(result.details.status).toBe("passed");
  });
});

describe("R9 — the fixture rule set singleton is deep-frozen", () => {
  it("is frozen at every level and rejects mutation", () => {
    expect(Object.isFrozen(FIXTURE_SAFETY_RULE_SET_V1)).toBe(true);
    expect(Object.isFrozen(FIXTURE_SAFETY_RULE_SET_V1.allergy_rules)).toBe(true);
    expect(Object.isFrozen(FIXTURE_SAFETY_RULE_SET_V1.allergy_rules[0])).toBe(true);
    expect(() => (FIXTURE_SAFETY_RULE_SET_V1.allergy_rules as unknown as unknown[]).push({})).toThrow();
  });
});

/** StateAtom-shaped entry with NO normalized.code — the shape real allergy/medication atoms take. */
function uncodedAtom(domain: string, assertion: string, lifecycle = "active"): Record<string, unknown> {
  return { atom_id: `atom-${domain}`, category: "observed_fact", domain, assertion, temporal: { status: lifecycle } };
}

describe("R10 — dose-range evaluates every planned dose, not just the first (fail-open)", () => {
  it("blocks when a later planned-dose entry is out of range even if the first is safe", async () => {
    const snapshot = {
      ...emptySnapshot(),
      planned_doses: [
        { medication_code: "rxnorm:methotrexate", dose: 10, unit: "mg" },
        { medication_code: "rxnorm:methotrexate", dose: 5000, unit: "mg" },
      ],
    };
    const result = await runMedication("rxnorm:methotrexate", snapshot);
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
  });

  it("requires review when a later planned-dose entry is incomparable and none is out of range", async () => {
    const snapshot = {
      ...emptySnapshot(),
      planned_doses: [
        { medication_code: "rxnorm:methotrexate", dose: 10, unit: "mg" },
        { medication_code: "rxnorm:methotrexate", dose: 5, unit: "g" },
      ],
    };
    const result = await runMedication("rxnorm:methotrexate", snapshot);
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });
});

describe("R11 — uncoded allergy/medication atoms fail closed, not silently allow (critical fail-open)", () => {
  it("requires review (not allow) when a real allergy atom carries no resolvable code", async () => {
    const snapshot = atomSnapshot([uncodedAtom("allergy", "penicillin allergy")]);
    const result = await runMedication("rxnorm:penicillin", snapshot);
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("requires review (not allow) when an active medication atom carries no resolvable code", async () => {
    const snapshot = atomSnapshot([uncodedAtom("medication", "on aspirin")]);
    const result = await runMedication("rxnorm:warfarin", snapshot);
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("does not raise unresolved facts for an inactive uncoded medication atom", () => {
    const view = extractSnapshotView(atomSnapshot([uncodedAtom("medication", "prior aspirin", "historical")]));
    expect(view.unresolved_active_medication_facts).toBe(false);
  });

  it("still blocks when a coded allergy also matches, despite unresolved facts", async () => {
    const snapshot = atomSnapshot([uncodedAtom("allergy", "sulfa allergy"), stateAtom("allergy", "allergen:penicillin")]);
    const result = await runMedication("rxnorm:penicillin", snapshot);
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_severity).toBe("critical");
  });
});

describe("R12 — categorical status hyphen/space canonicalization (over-block)", () => {
  it("satisfies (allow) a wild-type gate rule against a wild_type observation", async () => {
    const ruleProvider = {
      getRuleSet: () => ({
        ...FIXTURE_SAFETY_RULE_SET_V1,
        biomarker_rules: [],
        regulatory_gate_rules: [{ action_code: "rxnorm:vemurafenib", required_biomarker_code: "biomarker:braf", required_status: "wild-type", rule_ref: "rule:gate:braf" }],
      }),
    };
    const snapshot = { ...emptySnapshot(), biomarkers: [{ code: "biomarker:braf", status: "wild_type" }] };
    const result = await runMedication("rxnorm:vemurafenib", snapshot, { ruleProvider });
    expect(result.details.aggregate_decision).toBe("allow");
  });
});

describe("R13 — high/low are definitive gate statuses (under-block)", () => {
  it("blocks when a TMB-high gate is contradicted by an observed low result", async () => {
    const ruleProvider = {
      getRuleSet: () => ({
        ...FIXTURE_SAFETY_RULE_SET_V1,
        biomarker_rules: [],
        regulatory_gate_rules: [{ action_code: "rxnorm:pembrolizumab", required_biomarker_code: "biomarker:tmb", required_status: "high", rule_ref: "rule:gate:tmb" }],
      }),
    };
    const snapshot = { ...emptySnapshot(), biomarkers: [{ code: "biomarker:tmb", status: "low" }] };
    const result = await runMedication("rxnorm:pembrolizumab", snapshot, { ruleProvider });
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
  });
});

describe("R14 — flat medication lists respect an explicit inactive status (over-block)", () => {
  it("does not treat a flat historical medication as an active interaction source", async () => {
    const snapshot = { ...emptySnapshot(), medications: [{ medication_code: "rxnorm:aspirin", status: "historical" }] };
    const result = await runMedication("rxnorm:warfarin", snapshot);
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("allow");
  });

  it("still treats a flat medication with no status as active", async () => {
    const snapshot = { ...emptySnapshot(), medications: [{ medication_code: "rxnorm:aspirin" }] };
    const result = await runMedication("rxnorm:warfarin", snapshot);
    expect(result.details.status).toBe("blocked");
  });
});

describe("R15 — flat numeric test results count as completed evidence (over-review)", () => {
  it("allows when the required baseline test carries a numeric result", async () => {
    const snapshot = { ...emptySnapshot(), biomarkers: [{ code: "test:lvef", value: 55 }] };
    const result = await runMedication("rxnorm:doxorubicin", snapshot);
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("allow");
  });
});

/** A ready_for_safety_review procedure candidate. */
async function runProcedure(procedureCode: string, snapshot: Record<string, unknown>, overrides = {}) {
  const pkg = buildCandidatePackage([readyCandidateWithAction("cand-1", { kind: "procedure", procedure_code: procedureCode, procedure_name: procedureCode })]);
  const { siteCheck } = siteCheckHarness(pkg, snapshot, overrides);
  return siteCheck.execute("hardening", defaultSiteCheckArgs());
}

describe("R16 — procedure path fails closed on an uncoded active medication (fail-open)", () => {
  it("requires review (not allow) when an active anticoagulant atom has no resolvable code", async () => {
    const snapshot = atomSnapshot([uncodedAtom("medication", "on apixaban")]);
    const result = await runProcedure("procedure:neurosurgery", snapshot);
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });

  it("still blocks when a coded anticoagulant matches the procedure rule", async () => {
    const snapshot = { ...emptySnapshot(), active_medications: [{ medication_code: "rxnorm:apixaban" }] };
    const result = await runProcedure("procedure:neurosurgery", snapshot);
    expect(result.details.status).toBe("blocked");
    expect(result.details.aggregate_decision).toBe("block");
  });
});

describe("R17 — a coded warn interaction does not mask an unresolved active-medication list", () => {
  it("escalates warn to require_review when the active-medication list is also unresolved", async () => {
    // simvastatin+clarithromycin is a monitorable (warn) interaction; add an uncoded active med atom.
    const snapshot = atomSnapshot(
      [uncodedAtom("medication", "on an unmapped drug")],
      { current_medications: [stateAtom("medication", "rxnorm:clarithromycin")] },
    );
    const result = await runMedication("rxnorm:simvastatin", snapshot);
    expect(result.details.status).toBe("passed");
    expect(result.details.aggregate_decision).toBe("require_review");
  });
});

describe("R18 — autopilot/ultragoal clinical safety review binding fixes", () => {
  it("direct peri-procedure check escalates core-biopsy coded warn plus unresolved active meds to require_review while preserving evidence", () => {
    const snapshotView = extractSnapshotView(
      atomSnapshot(
        [uncodedAtom("medication", "on an unmapped anticoagulant")],
        { current_medications: [stateAtom("medication", "rxnorm:apixaban")] },
      ),
    );

    const finding = checkPeriProcedureAnticoag("cand-1", "procedure:core-biopsy", snapshotView, FIXTURE_SAFETY_RULE_SET_V1);

    expect(finding?.decision).toBe("require_review");
    expect(finding?.reason_codes).toContain("peri_procedure_anticoag_warn");
    expect(finding?.reason_codes).toContain("peri_procedure_anticoag_unresolved_medication_list");
    expect(finding?.structured_rule_refs).toContain("rule:periproc:core-biopsy:anticoag");
  });

  it("procedure neurosurgery with a coded anticoagulant and unresolved active meds remains block/high", () => {
    const snapshotView = extractSnapshotView(
      atomSnapshot(
        [uncodedAtom("medication", "on an unmapped anticoagulant")],
        { current_medications: [stateAtom("medication", "rxnorm:apixaban")] },
      ),
    );

    const finding = checkPeriProcedureAnticoag("cand-1", "procedure:neurosurgery", snapshotView, FIXTURE_SAFETY_RULE_SET_V1);

    expect(finding?.decision).toBe("block");
    expect(finding?.severity).toBe("high");
  });

  it("direct peri-procedure check returns undefined for ungoverned procedures with unresolved active meds", () => {
    const snapshotView = extractSnapshotView(atomSnapshot([uncodedAtom("medication", "on an unmapped anticoagulant")]));

    const finding = checkPeriProcedureAnticoag("cand-1", "procedure:ungoverned", snapshotView, FIXTURE_SAFETY_RULE_SET_V1);

    expect(finding).toBeUndefined();
  });

  it("direct dose-range check returns both deterministic min and max reason codes across multiple planned doses", () => {
    const ruleSet: SafetyRuleSetV1 = {
      ...FIXTURE_SAFETY_RULE_SET_V1,
      dose_rules: [{ medication_code: "rxnorm:test-drug", min_dose: 10, max_dose: 20, unit: "mg", rule_ref: "rule:dose:test-drug" }],
    };
    const snapshotView = extractSnapshotView({
      ...emptySnapshot(),
      planned_doses: [
        { medication_code: "rxnorm:test-drug", dose: 5, unit: "mg" },
        { medication_code: "rxnorm:test-drug", dose: 25, unit: "mg" },
      ],
    });

    const finding = checkDoseRange("cand-1", "rxnorm:test-drug", snapshotView, ruleSet);

    expect(finding?.decision).toBe("block");
    expect(finding?.reason_codes).toEqual(["dose_above_safe_maximum", "dose_below_safe_minimum"]);
  });

  it("flat generic medications use temporal lifecycle first, fall back to top-level lifecycle, and keep absent status active", () => {
    const temporalHistorical = extractSnapshotView({
      ...emptySnapshot(),
      medications: [{ medication_code: "rxnorm:aspirin", status: "active", temporal: { status: "historical" } }],
    });
    const emptyTemporalTopLevelHistorical = extractSnapshotView({
      ...emptySnapshot(),
      medications: [{ medication_code: "rxnorm:aspirin", status: "historical", temporal: {} }],
    });
    const noStatus = extractSnapshotView({
      ...emptySnapshot(),
      medications: [{ medication_code: "rxnorm:aspirin" }],
    });

    expect(temporalHistorical.active_medication_codes).not.toContain("rxnorm:aspirin");
    expect(emptyTemporalTopLevelHistorical.active_medication_codes).not.toContain("rxnorm:aspirin");
    expect(noStatus.active_medication_codes).toContain("rxnorm:aspirin");
  });

  it("conservative exact and anchored uncoded allergy absence assertions do not create unresolved allergy facts", () => {
    const nkda = extractSnapshotView(atomSnapshot([uncodedAtom("allergy", "NKDA")]));
    const anchoredNoKnownDrugAllergies = extractSnapshotView(atomSnapshot([uncodedAtom("allergy", "Allergy: no known drug allergies")]));

    expect(nkda.unresolved_allergy_facts).toBe(false);
    expect(anchoredNoKnownDrugAllergies.unresolved_allergy_facts).toBe(false);
  });

  it("uncertain negative allergy assertions remain unresolved", () => {
    const nkdaQuestion = extractSnapshotView(atomSnapshot([uncodedAtom("allergy", "NKDA?")]));
    const noKnownAllergiesQuestion = extractSnapshotView(atomSnapshot([uncodedAtom("allergy", "No known allergies?")]));
    const uncertaintyChannelNkda = extractSnapshotView(atomSnapshot([], { uncertainty: [uncodedAtom("allergy", "NKDA")] }));

    expect(nkdaQuestion.unresolved_allergy_facts).toBe(true);
    expect(noKnownAllergiesQuestion.unresolved_allergy_facts).toBe(true);
    expect(uncertaintyChannelNkda.unresolved_allergy_facts).toBe(true);
  });

  it("positive uncoded allergy remains unresolved and causes medication review", async () => {
    const snapshot = atomSnapshot([uncodedAtom("allergy", "penicillin allergy")]);
    const view = extractSnapshotView(snapshot);
    const result = await runMedication("rxnorm:penicillin", snapshot);

    expect(view.unresolved_allergy_facts).toBe(true);
    expect(result.details.aggregate_decision).toBe("require_review");
  });
});
