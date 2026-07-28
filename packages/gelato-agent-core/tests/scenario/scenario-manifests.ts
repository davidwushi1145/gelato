import { digestCanonical, type JsonValue } from "../../src/index.js";
import type { ClinicalTerminalKind } from "../../src/orchestrator/outcomes.js";
import type { SnapshotStage } from "../../src/orchestrator/stage-machine.js";
import type {
  ReferenceKnowledgeFixtureProfile,
  ReferenceSafetyFixtureProfile,
  ReferenceTechnicalFaultProfile,
} from "../../src/runtime/reference-scenario-harness.js";

export const SCENARIO_NAMES = Object.freeze([
  "synthetic_base",
  "structured_allow",
  "missing_biomarker",
  "literature_only",
  "allergy_critical_block",
  "uncoded_allergy",
  "guideline_conflict",
  "stale_knowledge",
  "resolver_unavailable",
  "digest_tamper",
  "replay_same_input",
  "resume_after_crash",
] as const);

export type ScenarioName = (typeof SCENARIO_NAMES)[number];

export type ExpectedScenarioTerminal =
  | Readonly<{ kind: "ClinicalTerminal"; packageKind: ClinicalTerminalKind }>
  | Readonly<{
    kind: "PipelineFailure";
    status: "blocked" | "failed" | "unavailable";
    failedStage: SnapshotStage;
    errorCode: string;
  }>;

interface ScenarioManifestPayload {
  readonly schemaVersion: "scenario_manifest.v1";
  readonly name: ScenarioName;
  readonly identity: Readonly<{
    scenarioId: string;
    caseId: string;
    patientId: string;
    landmarkId: string;
    objectiveId: string;
  }>;
  readonly trustedTimes: Readonly<{
    fixedNow: string;
    knowledgeAsOf: string;
  }>;
  readonly regionId: string;
  readonly knowledgeFixtureProfile: ReferenceKnowledgeFixtureProfile;
  readonly safetyFixtureProfile: ReferenceSafetyFixtureProfile;
  readonly patientStateOverlayRef: string;
  readonly technicalFaultProfile: ReferenceTechnicalFaultProfile;
  readonly policyVersions: Readonly<Record<string, string>>;
  readonly sourceDigests: readonly string[];
  readonly expectedTerminal: ExpectedScenarioTerminal;
}

export interface ScenarioManifest extends ScenarioManifestPayload {
  readonly manifestDigest: string;
}

const FIXED_NOW = "2026-07-12T00:00:00.000Z";
const KNOWLEDGE_AS_OF = "2026-07-01T00:00:00.000Z";

const expectedByName: Readonly<Record<ScenarioName, ExpectedScenarioTerminal>> = Object.freeze({
  synthetic_base: Object.freeze({ kind: "ClinicalTerminal", packageKind: "NeedMoreInformation" }),
  structured_allow: Object.freeze({ kind: "ClinicalTerminal", packageKind: "Recommendation" }),
  missing_biomarker: Object.freeze({ kind: "ClinicalTerminal", packageKind: "NeedMoreInformation" }),
  literature_only: Object.freeze({ kind: "ClinicalTerminal", packageKind: "Abstention" }),
  allergy_critical_block: Object.freeze({ kind: "ClinicalTerminal", packageKind: "HumanReview" }),
  uncoded_allergy: Object.freeze({ kind: "ClinicalTerminal", packageKind: "HumanReview" }),
  guideline_conflict: Object.freeze({ kind: "ClinicalTerminal", packageKind: "ConflictEvidence" }),
  stale_knowledge: Object.freeze({
    kind: "PipelineFailure",
    status: "blocked",
    failedStage: "knowledge_context_issued",
    errorCode: "KNOWLEDGE_CONTEXT_ISSUED_BLOCKED",
  }),
  resolver_unavailable: Object.freeze({
    kind: "PipelineFailure",
    status: "unavailable",
    failedStage: "planner_context_ready",
    errorCode: "PLANNER_CONTEXT_READY_UNAVAILABLE",
  }),
  digest_tamper: Object.freeze({
    kind: "PipelineFailure",
    status: "failed",
    failedStage: "patient_state_validated",
    errorCode: "PATIENT_STATE_VALIDATED_FAILED",
  }),
  replay_same_input: Object.freeze({ kind: "ClinicalTerminal", packageKind: "Recommendation" }),
  resume_after_crash: Object.freeze({ kind: "ClinicalTerminal", packageKind: "Recommendation" }),
});

function payload(name: ScenarioName): ScenarioManifestPayload {
  const knowledgeFixtureProfile: ReferenceKnowledgeFixtureProfile =
    name === "synthetic_base" || name === "missing_biomarker" ? "missing_biomarker"
      : name === "literature_only" ? "literature_only"
        : name === "guideline_conflict" ? "governed_claim_conflict"
          : "complete_structured";
  const safetyFixtureProfile: ReferenceSafetyFixtureProfile = name === "allergy_critical_block"
    ? "critical_allergy"
    : name === "uncoded_allergy" ? "uncoded_allergy" : "clear";
  const technicalFaultProfile: ReferenceTechnicalFaultProfile = name === "stale_knowledge"
    ? "stale_knowledge"
    : name === "resolver_unavailable" ? "resolver_unavailable"
      : name === "digest_tamper" ? "digest_tamper" : "none";
  return {
    schemaVersion: "scenario_manifest.v1",
    name,
    identity: Object.freeze({
      scenarioId: `scenario:${name}`,
      caseId: `case:${name}`,
      patientId: `patient:${name}`,
      landmarkId: `landmark:${name}`,
      objectiveId: `objective:${name}`,
    }),
    trustedTimes: Object.freeze({ fixedNow: FIXED_NOW, knowledgeAsOf: KNOWLEDGE_AS_OF }),
    regionId: "us-east-reference",
    knowledgeFixtureProfile,
    safetyFixtureProfile,
    patientStateOverlayRef: `patient_state_overlay/${name}/v1`,
    technicalFaultProfile,
    policyVersions: Object.freeze({ reference_policy: "v1" }),
    sourceDigests: Object.freeze([
      digestCanonical({ source: "synthetic_fixture_registry.v1", scenario_fixture_label: name }),
    ]),
    expectedTerminal: expectedByName[name],
  };
}

function buildManifest(name: ScenarioName): ScenarioManifest {
  const manifestPayload = payload(name);
  return Object.freeze({
    ...manifestPayload,
    manifestDigest: digestCanonical(manifestPayload as unknown as JsonValue),
  });
}

export const SCENARIO_MANIFESTS: readonly ScenarioManifest[] = Object.freeze(SCENARIO_NAMES.map(buildManifest));

export function assertScenarioManifest(manifest: ScenarioManifest): void {
  if (manifest.schemaVersion !== "scenario_manifest.v1" || !SCENARIO_NAMES.includes(manifest.name)
    || manifest.regionId.length === 0
    || !["complete_structured", "missing_biomarker", "literature_only", "governed_claim_conflict"].includes(manifest.knowledgeFixtureProfile)
    || !["clear", "critical_allergy", "uncoded_allergy"].includes(manifest.safetyFixtureProfile)
    || manifest.patientStateOverlayRef.length === 0
    || !["none", "stale_knowledge", "resolver_unavailable", "digest_tamper"].includes(manifest.technicalFaultProfile)
    || Object.keys(manifest.policyVersions).length === 0
    || manifest.sourceDigests.length === 0
    || !manifest.sourceDigests.every((value) => /^[0-9a-f]{64}$/.test(value))
  ) {
    throw new Error(`scenario_manifest_invalid:${manifest.name}`);
  }
  const { manifestDigest, ...manifestPayload } = manifest;
  if (manifestDigest !== digestCanonical(manifestPayload as unknown as JsonValue)) {
    throw new Error(`scenario_manifest_digest_invalid:${manifest.name}`);
  }
}
