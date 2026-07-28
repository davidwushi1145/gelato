import type { Pool } from "pg";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { FIXTURE_REFERENCE_DATE, makeFixtureFreshness } from "@gelato/pi-knowledge-warehouse";
import {
  assertSourceSafetyReviewAttestationV1,
  computeCandidatePackageDigestV1,
  computeFinalVerifierPackageDigestV1,
  computeFinalVerifierPackageIdV1,
  computeFinalVerifierPackageIdempotencyFingerprintV1,
  computeFinalVerifierPackageRefV1,
  computeSafetyFeedbackDigestV1,
  sha256DigestCanonicalJsonV1,
  computeKnowledgeContextArtifactDigestV1,
  validatePlannerContextV1,
  validateCandidatePackageCanonicalIdentityV1,
} from "@gelato/schemas";
import { createInMemorySafetyReviewStore } from "@gelato/pi-clinical-safety-review";
import { buildFinalVerificationArtifact } from "@gelato/pi-final-verifier";
import type { ClinicalEvent, SemanticFeature } from "@gelato/pi-evidence";
import {
  canonicalJson,
  deriveRunId,
  digestCanonical,
  type JsonValue,
} from "./canonical-identity.js";
import {
  createOncoLoopRuntime,
  type OncoLoopRuntime,
} from "./composition-root.js";
import { SnapshotPersistenceContextController } from "./persistence-context.js";
import { PostgresRunLockManager } from "./postgres/run-lock.js";
import {
  runSnapshot,
  type RunSnapshotOptions,
  type SnapshotRunSpec,
} from "../orchestrator/snapshot-orchestrator.js";
import {
  SNAPSHOT_STAGE_CATALOG,
  SNAPSHOT_SUCCESSFUL_OPERATION_ORDER,
} from "../orchestrator/stage-catalog.js";
import type {
  SnapshotCheckpoint,
  SnapshotFaultInjector,
  SnapshotStageContext,
  SnapshotStageHandler,
  SnapshotStageInvocation,
} from "../orchestrator/stage-executor.js";
import type { SnapshotOutcome } from "../orchestrator/outcomes.js";
import type { SnapshotStage } from "../orchestrator/stage-machine.js";
import {
  currentSnapshotStageExecutionOptionsUnderLock,
  type SnapshotStepState,
} from "../orchestrator/snapshot-stepper.js";
import { prepareSnapshotStageExecution } from "../orchestrator/stage-executor.js";
import type { ImmutableArtifact } from "./artifact-store.js";
import type { AdoptOutputDeclaration, StageArtifactOutput } from "./artifact-store.js";
import type { RunEvent, RunRecord } from "./run-ledger.js";
import { createSyntheticPublicCasePackStore } from "../adapters/synthetic-public-case-pack-store.js";
import { createArtifactBackedSnapshotStageHandler } from "../orchestrator/artifact-backed-stage-handler.js";
import type { TrustedCaseReleaseDescriptor } from "./composition-root.js";
import {
  assertEvidenceBundleClinicalIdentity,
  assertLockedSnapshotClinicalIdentity,
} from "./clinical-artifact-identity.js";
import {
  createExecutionOnlyKnowledgeCapabilityV1,
  invokeEvidenceWithKnowledgeCapabilityV1,
  projectSafeEvidenceInvocationResultV1,
} from "../adapters/knowledge-context-capability.js";
import {
  trustedKnowledgeBuildContextInput,
  type AutonomousKnowledgeWorkingMemorySnapshot,
} from "./autonomous/autonomous-package-working-memory.js";
import type { AutonomousTrustedPlannerMatchContext } from "./autonomous/autonomous-package-tool-gateway.js";
import { renderKnowledgeEvidenceCitationV1 } from "./knowledge-evidence-citation.js";

export type ReferenceKnowledgeFixtureProfile =
  | "complete_structured"
  | "missing_biomarker"
  | "literature_only"
  | "plain_reference_only"
  | "governed_claim_conflict"
  | "synthetic_unoverlaid";

const expectedCaseReleaseByRuntime = new WeakMap<OncoLoopRuntime, TrustedCaseReleaseDescriptor>();
const trustedKnowledgeWorkingMemoryByRuntime = new WeakMap<OncoLoopRuntime, AutonomousKnowledgeWorkingMemorySnapshot>();

function retainCaseRelease(release: TrustedCaseReleaseDescriptor): TrustedCaseReleaseDescriptor {
  return Object.freeze({
    releaseId: release.releaseId,
    caseReleaseDigest: release.caseReleaseDigest,
    sourceFileDigests: Object.freeze({ ...release.sourceFileDigests }),
  });
}

export type ReferenceSafetyFixtureProfile = "clear" | "critical_allergy" | "uncoded_allergy";

export type ReferenceTechnicalFaultProfile =
  | "none"
  | "stale_knowledge"
  | "resolver_unavailable"
  | "digest_tamper";

export interface ReferenceScenarioInput {
  readonly identity: Readonly<{
    scenarioId: string;
    caseId: string;
    patientId: string;
    landmarkId: string;
    objectiveId: string;
  }>;
  readonly regionId: string;
  readonly trustedTime: string;
  readonly knowledgeAsOf: string;
  readonly knowledgeFixtureProfile: ReferenceKnowledgeFixtureProfile;
  readonly safetyFixtureProfile: ReferenceSafetyFixtureProfile;
  readonly patientStateOverlayRef: string;
  readonly patientStateOverlayFacts?: Readonly<{ untrustedConflictClaim?: string }>;
  readonly technicalFaultProfile: ReferenceTechnicalFaultProfile;
  readonly policyVersions: Readonly<Record<string, string>>;
  readonly attemptId: string;
  readonly caseSourceProfile?: "reference_fixture" | "synthetic_public_jsonl";
  readonly toolCallObserver?: (operation: string) => void;
}

export interface ReferenceScenarioExecutionOptions {
  readonly syntheticPublicPackRoot?: string;
  readonly knowledgeEnv?: NodeJS.ProcessEnv;
}

export interface ReferenceScenarioEvidence {
  readonly runtime: OncoLoopRuntime;
  readonly spec: SnapshotRunSpec;
  readonly runId: string;
  readonly executionInputDigest: string;
  readonly outcome: SnapshotOutcome;
  readonly run: RunRecord;
  readonly events: readonly RunEvent[];
  readonly calls: readonly string[];
  readonly artifacts: readonly ImmutableArtifact[];
  readonly citations: readonly string[];
}

export interface ReferenceSnapshotExecution {
  readonly runtime: OncoLoopRuntime;
  readonly spec: SnapshotRunSpec;
  readonly runId: string;
  readonly executionInputDigest: string;
  readonly snapshotOptions: RunSnapshotOptions;
  readonly operationCounts: () => Readonly<{ pi: number; host: number }>;
  readonly plannerResolverUnavailableProbe: (
    state: SnapshotStepState,
    attempt: number,
  ) => Promise<Readonly<{ reasonCode: "trusted_resolver_unavailable" }>>;
  readonly readTrustedPlannerMatchContext: () => Promise<AutonomousTrustedPlannerMatchContext | undefined>;
  readonly withTrustedKnowledgeBuildContext: <T>(
    snapshot: AutonomousKnowledgeWorkingMemorySnapshot,
    operation: () => Promise<T>,
  ) => Promise<T>;
}

const FIXTURE_VERSION = "reference_fixture_tools.v1";

const OUTPUT_KIND_BY_SLOT: Readonly<Record<string, string>> = Object.freeze({
  governed_knowledge: "governed_knowledge_input",
  evidence_bundle: "evidence_bundle",
  citation_0: "citation",
  citation_1: "citation",
  draft: "patient_state_draft",
  validation: "patient_state_validation",
  locked_snapshot: "locked_snapshot",
  planner_context: "planner_context",
  candidate_package: "candidate_package",
  safety_feedback: "safety_feedback",
  safety_review: "safety_review",
  candidate_revision: "candidate_revision",
  final_verification: "final_verification",
  terminal_package: "terminal_package",
});

function recoveryDeclarations(stage: SnapshotStage): readonly AdoptOutputDeclaration[] {
  return REFERENCE_STAGE_OUTPUT_SLOTS[stage].map(({ outputSlot }) => Object.freeze({
    outputSlot,
    expectedKind: outputSlot.startsWith("operation_") ? operationArtifactKind() : OUTPUT_KIND_BY_SLOT[outputSlot]!,
  }));
}

export interface ReferenceDurableOutputSlot {
  readonly outputSlot: string;
  readonly operationIndex: number;
}

export const REFERENCE_STAGE_OUTPUT_SLOTS: Readonly<Record<SnapshotStage, readonly ReferenceDurableOutputSlot[]>> = Object.freeze({
  preflight_validated: Object.freeze([{ outputSlot: "operation_0", operationIndex: 0 }]),
  case_loaded: Object.freeze([{ outputSlot: "operation_0", operationIndex: 0 }]),
  case_timeline_loaded: Object.freeze([{ outputSlot: "operation_0", operationIndex: 0 }]),
  semantic_features_loaded: Object.freeze([{ outputSlot: "operation_0", operationIndex: 0 }]),
  knowledge_context_issued: Object.freeze([
    { outputSlot: "operation_0", operationIndex: 0 },
    { outputSlot: "governed_knowledge", operationIndex: 1 },
    { outputSlot: "operation_1", operationIndex: 1 },
  ]),
  evidence_bundle_ready: Object.freeze([
    { outputSlot: "evidence_bundle", operationIndex: 0 },
    { outputSlot: "citation_0", operationIndex: 0 },
    { outputSlot: "citation_1", operationIndex: 0 },
    { outputSlot: "operation_0", operationIndex: 0 },
  ]),
  patient_state_draft_ready: Object.freeze([{ outputSlot: "draft", operationIndex: 0 }, { outputSlot: "operation_0", operationIndex: 0 }]),
  patient_state_validated: Object.freeze([{ outputSlot: "validation", operationIndex: 0 }, { outputSlot: "operation_0", operationIndex: 0 }]),
  patient_state_locked: Object.freeze([{ outputSlot: "locked_snapshot", operationIndex: 0 }, { outputSlot: "operation_0", operationIndex: 0 }]),
  planner_context_ready: Object.freeze([{ outputSlot: "planner_context", operationIndex: 0 }, { outputSlot: "operation_0", operationIndex: 0 }]),
  candidate_package_ready: Object.freeze([{ outputSlot: "candidate_package", operationIndex: 0 }, { outputSlot: "operation_0", operationIndex: 0 }]),
  candidate_ranked: Object.freeze([{ outputSlot: "operation_0", operationIndex: 0 }]),
  safety_reviewed: Object.freeze([
    { outputSlot: "safety_feedback", operationIndex: 0 },
    { outputSlot: "safety_review", operationIndex: 0 },
    { outputSlot: "operation_0", operationIndex: 0 },
  ]),
  candidate_revised: Object.freeze([{ outputSlot: "candidate_revision", operationIndex: 0 }, { outputSlot: "operation_0", operationIndex: 0 }]),
  final_verified: Object.freeze([{ outputSlot: "final_verification", operationIndex: 0 }, { outputSlot: "operation_0", operationIndex: 0 }]),
  terminal_package_built: Object.freeze([{ outputSlot: "terminal_package", operationIndex: 0 }, { outputSlot: "operation_0", operationIndex: 0 }]),
  persisted: Object.freeze([{ outputSlot: "operation_0", operationIndex: 0 }]),
});

function executionInputProjection(
  input: ReferenceScenarioInput,
  release?: TrustedCaseReleaseDescriptor,
): JsonValue {
  return {
    identity: input.identity,
    region_id: input.regionId,
    trusted_time: input.trustedTime,
    knowledge_as_of: input.knowledgeAsOf,
    knowledge_fixture_profile: input.knowledgeFixtureProfile,
    safety_fixture_profile: input.safetyFixtureProfile,
    patient_state_overlay_ref: input.patientStateOverlayRef,
    patient_state_overlay_facts: input.patientStateOverlayFacts ?? {},
    technical_fault_profile: input.technicalFaultProfile,
    case_source_profile: input.caseSourceProfile ?? "reference_fixture",
    policy_versions: input.policyVersions,
    ...(release === undefined ? {} : { case_release: {
      release_id: release.releaseId,
      case_release_digest: release.caseReleaseDigest,
      source_file_digests: release.sourceFileDigests,
    } }),
  };
}

export function referenceExecutionInputDigest(input: ReferenceScenarioInput): string {
  return digestCanonical(executionInputProjection(input));
}

function boundReferenceExecutionInputDigest(
  input: ReferenceScenarioInput,
  release: TrustedCaseReleaseDescriptor,
): string {
  return digestCanonical(executionInputProjection(input, release));
}

function packageId(prefix: string, value: string): string {
  return `${prefix}_${digestCanonical({ value }).slice(0, 32)}`;
}

function trustedCaseId(input: ReferenceScenarioInput): string {
  return input.caseSourceProfile === "synthetic_public_jsonl"
    ? input.identity.caseId
    : packageId("case", input.identity.caseId);
}

interface ReferencePackageToolResult {
  readonly operation: string;
  readonly details: Readonly<Record<string, JsonValue | undefined>>;
  readonly package_result: JsonValue;
  readonly operation_input: JsonValue;
}

function fixtureBinding(executionDigest: string, stage: SnapshotStage, role: string) {
  const ref = `reference_input/${executionDigest.slice(0, 24)}/${stage}/${role}`;
  return Object.freeze({ ref, digest: digestCanonical({ ref, role, execution_input_digest: executionDigest }) });
}

function trustedRootBinding(runtime: OncoLoopRuntime, role: string): { ref: string; digest: string } | undefined {
  if (role !== "case_release") return undefined;
  const digest = digestCanonical({
    release_id: runtime.caseRelease.releaseId,
    case_release_digest: runtime.caseRelease.caseReleaseDigest,
    source_file_digests: runtime.caseRelease.sourceFileDigests,
  });
  return Object.freeze({ ref: `case_release/${runtime.caseRelease.releaseId}`, digest });
}

async function trustedSyntheticPopulation(runtime: OncoLoopRuntime): Promise<JsonValue | undefined> {
  if (!runtime.caseRelease.releaseId.startsWith("synthetic-public-")) return undefined;
  const summaries = await runtime.caseStore.listCases();
  const caseIds = summaries.map((summary) => summary.case_id).sort();
  const body = {
    schema_version: "synthetic_case_population.v1",
    source_case_release_digest: runtime.caseRelease.caseReleaseDigest,
    case_ids: caseIds,
    case_count: caseIds.length,
    model_facing_semantic_count: summaries.reduce((count, summary) => count + summary.model_safe_semantic_count, 0),
  };
  return Object.freeze({ ...body, population_digest: digestCanonical(body) });
}

function knownBindings(context: SnapshotStageContext): Map<string, { ref: string; digest: string }> {
  const known = new Map<string, { ref: string; digest: string }>();
  const take = (stage: SnapshotStage, role: string, refKey: string, digestKey: string): void => {
    const checkpoint = context.checkpoints.get(stage);
    const ref = checkpoint?.refs[refKey];
    const digest = checkpoint?.digests[digestKey];
    if (ref !== undefined && digest !== undefined) known.set(role, { ref, digest });
  };
  take("preflight_validated", "preflight", "preflight_ref", "preflight_digest");
  take("case_loaded", "case", "case_ref", "case_digest");
  take("case_timeline_loaded", "timeline", "timeline_ref", "timeline_digest");
  take("semantic_features_loaded", "semantic_features", "semantic_features_ref", "semantic_features_digest");
  take("knowledge_context_issued", "governed_knowledge", "governed_knowledge_ref", "knowledge_context_digest");
  take("patient_state_draft_ready", "patient_state_draft", "patient_state_draft_ref", "patient_state_draft_digest");
  take("patient_state_validated", "patient_state_validation", "patient_state_validation_ref", "patient_state_validation_digest");
  take("planner_context_ready", "planner_context", "planner_context_ref", "planner_context_digest");
  take("candidate_package_ready", "source_candidate", "source_candidate_ref", "source_candidate_digest");
  take("safety_reviewed", "safety_feedback", "safety_feedback_ref", "safety_feedback_digest");
  take("safety_reviewed", "safety_review", "safety_review_ref", "safety_review_digest");
  take("candidate_revised", "current_candidate", "current_candidate_ref", "current_candidate_digest");
  take("patient_state_locked", "locked_snapshot", "locked_snapshot_ref", "locked_snapshot_digest");
  take("evidence_bundle_ready", "evidence_bundle", "evidence_bundle_ref", "evidence_bundle_digest");
  take("final_verified", "final_verification", "final_verification_ref", "final_verification_digest");
  take("terminal_package_built", "terminal_package", "terminal_package_ref", "terminal_package_digest");
  return known;
}

async function putArtifact(
  runtime: OncoLoopRuntime,
  ref: string,
  kind: string,
  value: JsonValue,
  outputSlot: string,
): Promise<ImmutableArtifact> {
  const context = runtime.persistenceContextController?.current();
  if (context === undefined || context.inputBindingDigest === undefined) throw new Error("reference_persistence_context_absent");
  return runtime.artifactRepository.put({
    ...context,
    artifactRef: ref,
    refKind: "opaque",
    artifactKind: kind,
    schemaVersion: `${kind}.v1`,
    semanticDigest: digestCanonical(value),
    bindingDigest: context.inputBindingDigest,
    canonicalText: canonicalJson(value),
    outputSlot,
  });
}

async function putUnlinkedArtifact(
  runtime: OncoLoopRuntime,
  ref: string,
  kind: string,
  value: JsonValue,
): Promise<ImmutableArtifact> {
  const context = runtime.persistenceContextController?.current();
  if (context === undefined) throw new Error("reference_persistence_context_absent");
  return runtime.artifactRepository.put({
    runId: context.runId,
    attemptId: context.attemptId,
    executionEpoch: context.executionEpoch,
    artifactRef: ref,
    refKind: "opaque",
    artifactKind: kind,
    schemaVersion: `${kind}.v1`,
    semanticDigest: digestCanonical(value),
    bindingDigest: digestCanonical({ ref, kind }),
    canonicalText: canonicalJson(value),
  });
}

function operationArtifactKind(): string { return "package_tool_call"; }

function asRecord(value: unknown, code: string): Record<string, any> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(code);
  return value as Record<string, any>;
}

function packageJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

async function authoritativeEvidenceCitations(
  runtime: OncoLoopRuntime,
  evidenceBundleRef: string,
): Promise<readonly string[]> {
  const evidence = await runtime.evidenceBundleStore.resolve(evidenceBundleRef as any);
  if (evidence === undefined) throw new Error("reference_evidence_citation_bundle_missing");
  const canonical = asRecord(asRecord(evidence.bundle, "reference_evidence_bundle_invalid").canonical,
    "reference_evidence_canonical_missing");
  const caseEvents = asRecord(canonical.case_events, "reference_evidence_case_events_missing");
  const knowledge = asRecord(canonical.knowledge, "reference_evidence_knowledge_missing");
  const citations: string[] = [];
  for (const row of Array.isArray(caseEvents.included) ? caseEvents.included : []) {
    const citation = asRecord(row, "reference_evidence_case_citation_invalid").canonical_citation;
    if (typeof citation === "string") citations.push(citation);
  }
  for (const row of Array.isArray(knowledge.included) ? knowledge.included : []) {
    citations.push(renderKnowledgeEvidenceCitationV1(row, "reference_evidence_knowledge"));
  }
  return Object.freeze([...new Set(citations)].sort());
}

async function persistAuthoritativeEvidenceCitations(
  runtime: OncoLoopRuntime,
  details: Record<string, any>,
): Promise<void> {
  const citations = await authoritativeEvidenceCitations(runtime, String(details.evidence_bundle_ref));
  for (const [index, citation] of citations.entries()) {
    if (index < 2) await putArtifact(runtime, citation, "citation", { citation }, `citation_${index}`);
    else await putUnlinkedArtifact(runtime, citation, "citation", { citation });
  }
}

async function packageResultForStage(
  runtime: OncoLoopRuntime,
  context: SnapshotStageContext,
  stage: SnapshotStage,
): Promise<Record<string, any>> {
  const checkpoint = context.checkpoints.get(stage);
  const ref = checkpoint?.refs.checkpoint_ref;
  const digest = checkpoint?.digests.checkpoint_digest;
  if (ref === undefined || digest === undefined) throw new Error(`reference_package_checkpoint_missing:${stage}`);
  const completed = (await runtime.runLedger.listEvents(context.run.runId))
    .find((event) => event.stage === stage && event.transition === "completed");
  if (completed?.stageKey === undefined || completed.inputBindingDigest === undefined
    || (completed.outputRefs as Record<string, JsonValue>).checkpoint_ref !== ref
    || (completed.outputDigests as Record<string, JsonValue>).checkpoint_digest !== digest) {
    throw new Error(`reference_package_checkpoint_event_mismatch:${stage}`);
  }
  const outputs = await runtime.artifactRepository.listStageOutputs(completed.stageKey);
  const output = outputs.find((candidate) => candidate.artifactRef === ref);
  const artifact = await runtime.artifactRepository.getByRef(ref);
  if (artifact === undefined || output === undefined || output.originStageKey !== completed.stageKey
    || output.runId !== context.run.runId || output.inputBindingDigest !== completed.inputBindingDigest
    || output.executionEpoch <= 0 || output.executionEpoch > completed.executionEpoch || output.expectedDigest !== digest
    || output.expectedDigest !== artifact.semanticDigest || output.expectedKind !== artifact.artifactKind
    || output.expectedBindingDigest !== artifact.bindingDigest || artifact.bindingDigest !== completed.inputBindingDigest) {
    throw new Error(`reference_package_checkpoint_output_mismatch:${stage}`);
  }
  const projection = asRecord(artifact?.queryProjection, `reference_package_projection_missing:${stage}`);
  return asRecord(projection.package_result, `reference_package_result_missing:${stage}`);
}

async function plannerBinding(runtime: OncoLoopRuntime, input: ReferenceScenarioInput, context: SnapshotStageContext) {
  const lockedResult = await packageResultForStage(runtime, context, "patient_state_locked");
  const locked = asRecord(asRecord(lockedResult.details, "reference_locked_details_missing").state, "reference_locked_state_missing");
  const evidenceCheckpoint = context.checkpoints.get("evidence_bundle_ready");
  if (evidenceCheckpoint?.identities.evidence_bundle_id === undefined || evidenceCheckpoint.refs.evidence_bundle_ref === undefined) {
    throw new Error("reference_evidence_identity_missing");
  }
  const evidence = await runtime.evidenceBundleStore.resolve(evidenceCheckpoint.refs.evidence_bundle_ref as any);
  if (evidence === undefined) throw new Error("reference_evidence_readback_missing");
  return {
    run_id: context.run.runId,
    case_id: trustedCaseId(input),
    patient_id: packageId("patient", input.identity.patientId),
    snapshot_id: String(locked.snapshot_id),
    snapshot_digest: String(locked.snapshot_digest),
    evidence_bundle_id: evidence.evidence_bundle_id,
    evidence_bundle_digest: evidence.evidence_bundle_digest,
    objective_id: packageId("objective", input.identity.objectiveId),
    objective_type: "intervention_planning",
    objective_digest: `sha256:${digestCanonical({ objective_id: input.identity.objectiveId })}`,
    treatment_region: "US",
    practice_region: "US",
    patient_state_schema_version: "patient_state.v1",
    evidence_policy_version: "evidence_policy.v1",
  };
}

function governedClaim(input: ReferenceScenarioInput) {
  const missing = input.knowledgeFixtureProfile === "missing_biomarker";
  const conflict = input.knowledgeFixtureProfile === "governed_claim_conflict";
  const evidenceRole = input.knowledgeFixtureProfile === "literature_only"
    || input.knowledgeFixtureProfile === "plain_reference_only"
    || input.knowledgeFixtureProfile === "synthetic_unoverlaid"
    ? "reference_only"
    : "can_drive_recommendation";
  const fixtureSuffix = packageId("fixture", input.identity.caseId);
  const actionPayload = input.safetyFixtureProfile === "clear"
    ? {
      kind: "diagnostic_test",
      test_code: "medication_reconciliation_review",
      test_name: "Medication reconciliation review",
      indication: {
        display: "Medication evidence requires reconciliation review",
        source_evidence_refs: [`case_event/ehr_authoritative/case:${trustedCaseId(input)}/e001`],
      },
    }
    : { kind: "medication", medication_code: "rxnorm:penicillin", medication_name: "Penicillin" };
  const content = input.knowledgeFixtureProfile === "plain_reference_only"
    ? `Reference context for ${fixtureSuffix}; no governed clinical claim.`
    : JSON.stringify({
      governed_clinical_claim: {
        claim_id: `claim_${input.knowledgeFixtureProfile}`,
        knowledge_source_type: "guideline",
        claim_type: "diagnostic_followup",
        action_payload: actionPayload,
        applicability_conditions: [],
        exclusion_conditions: [],
        required_predicates: [missing
          ? { kind: "biomarker_equals", biomarker_code: "KRAS", expected_value: "mutated" }
          : { kind: "biomarker_equals", biomarker_code: "ATC_L3", expected_value: conflict ? "C09A" : "B01A" }],
        region: "US",
        source_version: "v1",
        upstream_evidence_role: evidenceRole,
        planner_claim_role: evidenceRole === "reference_only" ? "reference_context" : "candidate_support",
        allowed_uses: evidenceRole === "reference_only" ? ["context_reference"] : ["candidate_generation", "recommendation_support"],
        canonical_citation: `fixture:reference/${input.knowledgeFixtureProfile}/${fixtureSuffix}`,
      },
    });
  return {
    entry_id: `reference_${input.knowledgeFixtureProfile}_${fixtureSuffix}`,
    source_id: `reference_source_${input.knowledgeFixtureProfile}_${fixtureSuffix}`,
    content,
    citation: `fixture:reference/${input.knowledgeFixtureProfile}/${fixtureSuffix}`,
    source_type: "structured_rule",
    trust_tier: "curated",
    privacy_class: "public",
    evidence_role: evidenceRole,
    representation: "structured",
    region: "US",
    validity: "active",
    freshness: makeFixtureFreshness(input.technicalFaultProfile === "stale_knowledge"
      ? new Date("2020-01-01T00:00:00.000Z")
      : FIXTURE_REFERENCE_DATE),
  };
}

async function actualOperationArgs(
  runtime: OncoLoopRuntime,
  input: ReferenceScenarioInput,
  context: SnapshotStageContext,
): Promise<Record<string, unknown>> {
  const operation = context.operation!;
  if (operation === "semantic_validate_release") return {};
  if (operation === "pi_evidence.load_case") return { case_id: trustedCaseId(input) };
  if (operation === "pi_evidence.get_case_timeline") return { case_id: trustedCaseId(input), policy_mode: "model_facing", max_events: 50 };
  if (operation === "pi_evidence.get_semantic_features") return { case_id: trustedCaseId(input) };
  const query = input.knowledgeFixtureProfile === "synthetic_unoverlaid"
    ? `Medication-only ATC context for ${trustedCaseId(input)}; no oncology biomarker facts supplied`
    : "ATC B01A medication planning context";
  if (operation === "pi_knowledge_warehouse.build_context") {
    return trustedKnowledgeBuildContextInput(
      query,
      governedClaim(input),
      trustedKnowledgeWorkingMemoryByRuntime.get(runtime),
    );
  }
  if (operation === "pi_evidence.build_evidence_bundle") {
    const expectedRelease = expectedCaseReleaseByRuntime.get(runtime);
    if (expectedRelease === undefined) throw new Error("reference_expected_case_release_missing");
    await runtime.caseStore.assertCurrentRelease(expectedRelease);
    return {
      query,
      case_id: trustedCaseId(input),
      policy_mode: "model_facing",
      request_strict_knowledge_context: true,
      artifact_digest: context.checkpoints.get("knowledge_context_issued")!.digests.knowledge_context_digest,
    };
  }
  if (operation === "pi_patient_state.build_snapshot") {
    const evidenceResult = await packageResultForStage(runtime, context, "evidence_bundle_ready");
    const semanticResult = await packageResultForStage(runtime, context, "semantic_features_loaded");
    const evidenceDetails = asRecord(evidenceResult.details, "reference_evidence_details_missing");
    const semanticDetails = asRecord(semanticResult.details, "reference_semantic_details_missing");
    return {
      patient_id: packageId("patient", input.identity.patientId),
      landmark_time: input.identity.landmarkId,
      evidence_bundle: { details: { status: evidenceDetails.status, items: evidenceDetails.items, warnings: evidenceDetails.warnings } },
      semantic_features: semanticDetails.features ?? [],
    };
  }
  if (operation === "pi_patient_state.validate_snapshot") {
    const draft = await packageResultForStage(runtime, context, "patient_state_draft_ready");
    const snapshot = asRecord(asRecord(draft.details, "reference_draft_details_missing").state, "reference_draft_state_missing");
    return { snapshot: input.technicalFaultProfile === "digest_tamper"
      ? { ...structuredClone(snapshot), patient_id: `${String(snapshot.patient_id)}-tampered` }
      : snapshot };
  }
  if (operation === "pi_patient_state.lock_snapshot") {
    const [draft, validation] = await Promise.all([
      packageResultForStage(runtime, context, "patient_state_draft_ready"),
      packageResultForStage(runtime, context, "patient_state_validated"),
    ]);
    return {
      snapshot: asRecord(draft.details, "reference_draft_details_missing").state,
      validation: asRecord(validation.details, "reference_validation_details_missing").validation,
    };
  }
  const binding = await plannerBinding(runtime, input, context);
  if (operation === "pi_intervention_planner.build_context") return {
    binding,
    locked_snapshot_ref: context.checkpoints.get("patient_state_locked")!.refs.locked_snapshot_ref,
    evidence_bundle_ref: context.checkpoints.get("evidence_bundle_ready")!.refs.evidence_bundle_ref,
  };
  if (operation === "pi_intervention_planner.generate_candidates") return {
    binding,
    planner_context_ref: context.checkpoints.get("planner_context_ready")!.refs.planner_context_ref,
  };
  if (operation === "pi_intervention_planner.rank_candidates") return {
    binding,
    candidate_package_ref: context.checkpoints.get("candidate_package_ready")!.refs.source_candidate_ref,
  };
  if (operation === "pi_clinical_safety_review.site_check") return {
    binding,
    candidate_package_ref: context.checkpoints.get("candidate_package_ready")!.refs.source_candidate_ref,
    locked_snapshot_ref: context.checkpoints.get("patient_state_locked")!.refs.locked_snapshot_ref,
    evidence_bundle_ref: context.checkpoints.get("evidence_bundle_ready")!.refs.evidence_bundle_ref,
  };
  if (operation === "pi_intervention_planner.revise_from_safety") return {
    binding,
    candidate_package_ref: context.checkpoints.get("candidate_package_ready")!.refs.source_candidate_ref,
    safety_feedback_ref: context.checkpoints.get("safety_reviewed")!.refs.safety_feedback_ref,
  };
  if (operation === "pi_final_verifier.verify") return {
    binding,
    candidate_package_ref: context.checkpoints.get("candidate_revised")!.refs.current_candidate_ref,
    candidate_package_digest: asRecord(asRecord((await packageResultForStage(runtime, context, "candidate_revised")).details, "reference_revision_details_missing").candidate_package, "reference_revision_package_missing").package_digest,
    locked_snapshot_ref: context.checkpoints.get("patient_state_locked")!.refs.locked_snapshot_ref,
    evidence_bundle_ref: context.checkpoints.get("evidence_bundle_ready")!.refs.evidence_bundle_ref,
    safety_feedback_ref: context.checkpoints.get("safety_reviewed")!.refs.safety_feedback_ref,
    safety_review_ref: context.checkpoints.get("safety_reviewed")!.refs.safety_review_ref,
  };
  if (operation === "pi_final_verifier.build_package") return {
    binding,
    final_verification_ref: context.checkpoints.get("final_verified")!.refs.final_verification_ref,
  };
  return {};
}

async function runtimeArtifactByRef(
  _context: SnapshotStageContext,
  outputs: readonly { readonly artifact: ImmutableArtifact }[],
  ref: string,
): Promise<ImmutableArtifact> {
  const artifact = outputs.find((output) => output.artifact.artifactRef === ref)?.artifact;
  if (artifact === undefined) throw new Error(`reference_authoritative_output_missing:${ref}`);
  return artifact;
}

async function stageCheckpoint(
  runtime: OncoLoopRuntime,
  input: ReferenceScenarioInput,
  context: SnapshotStageContext,
  prepared: { readonly inputBindings: readonly { role: string; ref: string; digest: string }[] },
  operationArtifact: ImmutableArtifact,
  toolResult: ReferencePackageToolResult,
  stageOutputs: readonly { readonly artifact: ImmutableArtifact }[],
): Promise<SnapshotCheckpoint> {
  const binding = new Map(prepared.inputBindings.map((entry) => [entry.role, entry]));
  const details = toolResult.details as Record<string, any>;
  const packageResult = asRecord(toolResult.package_result, "reference_package_result_invalid");
  const authoritativeOutput = (kind: string): ImmutableArtifact | undefined =>
    stageOutputs.find((output) => output.artifact.artifactKind === kind)?.artifact;
  const refs: Record<string, string> = { checkpoint_ref: operationArtifact.artifactRef };
  const digests: Record<string, string> = { checkpoint_digest: operationArtifact.semanticDigest };
  const decisions: Record<string, string | boolean | number> = {};
  let evidenceIdentity: string | undefined;
  const technicalStatus = details.execution_status ?? details.status;
  if (technicalStatus !== "passed" && context.stage !== "safety_reviewed") {
    return Object.freeze({
      identities: Object.freeze({ run_id: context.run.runId, scenario_id: input.identity.scenarioId }),
      refs: Object.freeze(refs),
      digests: Object.freeze(digests),
      versions: Object.freeze({ schema: FIXTURE_VERSION }),
      decisions: Object.freeze(decisions),
    });
  }
  if (context.stage === "preflight_validated") {
    refs.preflight_ref = operationArtifact.artifactRef;
    digests.preflight_digest = operationArtifact.semanticDigest;
  }
  if (context.stage === "case_loaded") {
    refs.case_ref = operationArtifact.artifactRef;
    digests.case_digest = operationArtifact.semanticDigest;
  }
  if (context.stage === "case_timeline_loaded") {
    refs.timeline_ref = operationArtifact.artifactRef;
    digests.timeline_digest = operationArtifact.semanticDigest;
  }
  if (context.stage === "semantic_features_loaded") {
    refs.semantic_features_ref = operationArtifact.artifactRef;
    digests.semantic_features_digest = operationArtifact.semanticDigest;
  }
  if (context.stage === "knowledge_context_issued" && context.operation === "host.prepare_knowledge_context") {
    const output = authoritativeOutput("governed_knowledge_input");
    if (output === undefined) throw new Error("reference_governed_knowledge_output_missing");
    refs.governed_knowledge_ref = output.artifactRef;
    digests.knowledge_context_digest = String(details.knowledge_context_digest);
  }
  if (context.stage === "evidence_bundle_ready") {
    const evidence = await runtime.evidenceBundleStore.resolve(String(details.evidence_bundle_ref) as any);
    if (evidence === undefined) throw new Error("reference_evidence_readback_missing");
    const output = await runtime.artifactRepository.getByRef(evidence.evidence_bundle_ref);
    if (output === undefined) throw new Error("reference_evidence_output_missing");
    refs.evidence_bundle_ref = evidence.evidence_bundle_ref;
    digests.evidence_bundle_digest = output.semanticDigest;
    evidenceIdentity = evidence.evidence_bundle_id;
  }
  if (context.stage === "patient_state_draft_ready") {
    refs.patient_state_draft_ref = operationArtifact.artifactRef;
    digests.patient_state_draft_digest = operationArtifact.semanticDigest;
  }
  if (context.stage === "patient_state_validated") {
    refs.patient_state_validation_ref = operationArtifact.artifactRef;
    digests.patient_state_validation_digest = operationArtifact.semanticDigest;
  }
  if (context.stage === "patient_state_locked") {
    const output = authoritativeOutput("locked_snapshot");
    if (output === undefined) throw new Error("reference_locked_snapshot_output_missing");
    refs.locked_snapshot_ref = output.artifactRef;
    digests.locked_snapshot_digest = output.semanticDigest;
  }
  if (context.stage === "planner_context_ready") {
    const output = authoritativeOutput("planner_context");
    if (output === undefined) throw new Error("reference_planner_context_output_missing");
    refs.planner_context_ref = output.artifactRef;
    digests.planner_context_digest = output.semanticDigest;
  }
  if (context.stage === "candidate_package_ready") {
    const output = authoritativeOutput("candidate_package");
    if (output === undefined) throw new Error("reference_candidate_output_missing");
    refs.source_candidate_ref = output.artifactRef;
    digests.source_candidate_digest = output.semanticDigest;
  }
  if (["candidate_ranked", "safety_reviewed", "candidate_revised"].includes(context.stage)) {
    refs.source_candidate_ref = binding.get("source_candidate")!.ref;
    digests.source_candidate_digest = binding.get("source_candidate")!.digest;
  }
  if (context.stage === "safety_reviewed") {
    const feedback = await runtimeArtifactByRef(context, stageOutputs, String(details.safety_feedback_ref));
    const review = await runtimeArtifactByRef(context, stageOutputs, String(details.safety_review_ref));
    refs.safety_feedback_ref = feedback.artifactRef;
    refs.safety_review_ref = review.artifactRef;
    digests.safety_feedback_digest = feedback.semanticDigest;
    digests.safety_review_digest = review.semanticDigest;
  }
  if (context.stage === "candidate_revised") {
    const output = authoritativeOutput("candidate_revision");
    if (output === undefined) throw new Error("reference_revision_output_missing");
    refs.current_candidate_ref = output.artifactRef;
    digests.current_candidate_digest = output.semanticDigest;
    decisions.revision_round = 1;
  }
  if (context.stage === "final_verified") {
    const source = context.checkpoints.get("candidate_package_ready")!;
    refs.current_candidate_ref = binding.get("current_candidate")!.ref;
    refs.source_candidate_ref = source.refs.source_candidate_ref!;
    const output = authoritativeOutput("final_verification");
    if (output === undefined) throw new Error("reference_final_verification_output_missing");
    refs.final_verification_ref = output.artifactRef;
    digests.current_candidate_digest = binding.get("current_candidate")!.digest;
    digests.source_candidate_digest = source.digests.source_candidate_digest!;
    digests.final_verification_digest = output.semanticDigest;
    decisions.decision = String(details.decision);
  }
  if (context.stage === "terminal_package_built") {
    const output = authoritativeOutput("terminal_package");
    if (output === undefined) throw new Error("reference_terminal_package_output_missing");
    refs.terminal_package_ref = output.artifactRef;
    digests.terminal_package_digest = output.semanticDigest;
    decisions.package_kind = String(details.package_kind);
  }
  const identities: Record<string, string> = { run_id: context.run.runId, scenario_id: input.identity.scenarioId };
  if (evidenceIdentity !== undefined) identities.evidence_bundle_id = evidenceIdentity;
  else if (typeof details.evidence_bundle_id === "string") identities.evidence_bundle_id = details.evidence_bundle_id;
  return Object.freeze({
    identities: Object.freeze(identities),
    refs: Object.freeze(refs),
    digests: Object.freeze(digests),
    versions: Object.freeze({ schema: FIXTURE_VERSION }),
    decisions: Object.freeze(decisions),
  });
}

export async function evaluateTerminalLineage(
  runtime: Pick<OncoLoopRuntime, "artifactRepository" | "runLedger">,
  runId: string,
  bindings: readonly { role: string; ref: string; digest: string }[],
): Promise<Record<string, JsonValue>> {
  const byRole = new Map(bindings.map((binding) => [binding.role, binding]));
  const requireBinding = async (role: string): Promise<ImmutableArtifact> => {
    const binding = byRole.get(role);
    if (binding === undefined) throw new Error(`reference_evaluation_binding_missing:${role}`);
    const artifact = await runtime.artifactRepository.requireByRef(binding.ref);
    if (artifact.semanticDigest !== binding.digest) throw new Error(`reference_evaluation_digest_mismatch:${role}`);
    return artifact;
  };
  const [terminalArtifact, verificationArtifact, candidateArtifact, reviewArtifact] = await Promise.all([
    requireBinding("terminal_package"),
    requireBinding("final_verification"),
    requireBinding("current_candidate"),
    requireBinding("safety_review"),
  ]);
  const verification = asRecord(verificationArtifact.queryProjection, "reference_verification_evaluation_invalid");
  const checked = asRecord(verification.checked_refs, "reference_verification_checked_refs_missing");
  const [lockedArtifact, evidenceArtifact] = await Promise.all([
    runtime.artifactRepository.requireByRef(String(checked.locked_snapshot_ref ?? "")),
    runtime.artifactRepository.requireByRef(String(checked.evidence_bundle_ref ?? "")),
  ]);
  assertLockedSnapshotClinicalIdentity(lockedArtifact.queryProjection, {
    artifactRef: lockedArtifact.artifactRef,
    semanticDigest: lockedArtifact.semanticDigest,
    schemaVersion: lockedArtifact.schemaVersion,
  });
  assertEvidenceBundleClinicalIdentity(evidenceArtifact.queryProjection, {
    artifactRef: evidenceArtifact.artifactRef,
    semanticDigest: evidenceArtifact.semanticDigest,
  });
  const events = await runtime.runLedger.listEvents(runId);
  const completed = new Map(events.filter((event) => event.transition === "completed").map((event) => [event.stage, event]));
  const sourceCandidateEvent = completed.get("candidate_package_ready");
  const sourceCandidateRef = (sourceCandidateEvent?.outputRefs as Record<string, JsonValue> | undefined)?.source_candidate_ref;
  if (typeof sourceCandidateRef !== "string") throw new Error("reference_source_candidate_lineage_missing");
  const sourceCandidateArtifact = await runtime.artifactRepository.requireByRef(sourceCandidateRef);
  const assertOutput = async (
    stage: SnapshotStage,
    artifact: ImmutableArtifact,
    refKey: string,
    digestKey: string,
    kinds: readonly string[],
  ): Promise<void> => {
    const event = completed.get(stage);
    if (event?.stageKey === undefined || !kinds.includes(artifact.artifactKind)
      || (event.outputRefs as Record<string, JsonValue>)[refKey] !== artifact.artifactRef
      || (event.outputDigests as Record<string, JsonValue>)[digestKey] !== artifact.semanticDigest) {
      throw new Error(`reference_evaluation_output_mismatch:${stage}`);
    }
    const outputs = await runtime.artifactRepository.listStageOutputs(event.stageKey);
    const output = outputs.find((candidate) => candidate.artifactRef === artifact.artifactRef);
    if (output === undefined || output.runId !== runId || output.artifact.artifactKind !== artifact.artifactKind
      || output.artifact.semanticDigest !== artifact.semanticDigest || output.artifact.bindingDigest !== artifact.bindingDigest) {
      throw new Error(`reference_evaluation_output_mismatch:${stage}`);
    }
  };
  await Promise.all([
    assertOutput("terminal_package_built", terminalArtifact, "terminal_package_ref", "terminal_package_digest", ["terminal_package"]),
    assertOutput("final_verified", verificationArtifact, "final_verification_ref", "final_verification_digest", ["final_verification"]),
    assertOutput("candidate_package_ready", sourceCandidateArtifact, "source_candidate_ref", "source_candidate_digest", ["candidate_package"]),
    assertOutput("candidate_revised", candidateArtifact, "current_candidate_ref", "current_candidate_digest", ["candidate_package", "candidate_revision"]),
    assertOutput("safety_reviewed", reviewArtifact, "safety_review_ref", "safety_review_digest", ["safety_review"]),
    assertOutput("patient_state_locked", lockedArtifact, "locked_snapshot_ref", "locked_snapshot_digest", ["locked_snapshot"]),
    assertOutput("evidence_bundle_ready", evidenceArtifact, "evidence_bundle_ref", "evidence_bundle_digest", ["evidence_bundle"]),
  ]);
  const terminal = asRecord(terminalArtifact.queryProjection, "reference_terminal_evaluation_invalid");
  const candidateEnvelope = asRecord(candidateArtifact.queryProjection, "reference_candidate_evaluation_invalid");
  const candidate = asRecord(candidateEnvelope.candidate_package ?? candidateEnvelope, "reference_candidate_package_evaluation_invalid");
  const sourceCandidateEnvelope = asRecord(sourceCandidateArtifact.queryProjection, "reference_source_candidate_evaluation_invalid");
  const sourceCandidate = asRecord(sourceCandidateEnvelope.candidate_package ?? sourceCandidateEnvelope, "reference_source_candidate_package_evaluation_invalid");
  const review = asRecord(reviewArtifact.queryProjection, "reference_review_evaluation_invalid");
  const locked = asRecord(lockedArtifact.queryProjection, "reference_locked_snapshot_evaluation_invalid");
  const evidence = asRecord(evidenceArtifact.queryProjection, "reference_evidence_bundle_evaluation_invalid");
  const binding = asRecord(verification.binding, "reference_verification_binding_missing");
  const feedbackRef = String(checked.safety_feedback_ref ?? "");
  const feedbackArtifact = await runtime.artifactRepository.requireByRef(feedbackRef);
  await assertOutput("safety_reviewed", feedbackArtifact, "safety_feedback_ref", "safety_feedback_digest", ["safety_feedback"]);
  const feedback = asRecord(feedbackArtifact.queryProjection, "reference_feedback_evaluation_invalid");
  const { package_id: _packageId, package_ref: _packageRef, idempotency_fingerprint: _packageFingerprint,
    generated_at: _packageTime, package_digest: packageDigest, ...packageDraft } = terminal as any;
  const { package_digest: _terminalDigest, ...terminalBody } = terminal as any;
  if (terminal.package_ref !== terminalArtifact.artifactRef
    || terminal.package_id !== computeFinalVerifierPackageIdV1(packageDraft)
    || terminal.package_ref !== computeFinalVerifierPackageRefV1(packageDraft)
    || terminal.idempotency_fingerprint !== computeFinalVerifierPackageIdempotencyFingerprintV1(packageDraft)
    || packageDigest !== computeFinalVerifierPackageDigestV1(terminalBody)) throw new Error("reference_terminal_native_identity_invalid");
  const { verification_id: _verificationId, final_verification_ref: _verificationRef,
    idempotency_fingerprint: _verificationFingerprint, generated_at: verificationTime,
    final_verification_digest: _verificationDigest, ...verificationDraft } = verification as any;
  if (canonicalJson(buildFinalVerificationArtifact(verificationDraft, verificationTime) as unknown as JsonValue)
    !== canonicalJson(verification as unknown as JsonValue)) throw new Error("reference_verification_native_identity_invalid");
  const sameDigest = (left: unknown, right: unknown): boolean =>
    typeof left === "string" && typeof right === "string" && left.replace(/^sha256:/, "") === right.replace(/^sha256:/, "");
  if (!validateCandidatePackageCanonicalIdentityV1(candidate).ok
    || candidate.package_digest !== computeCandidatePackageDigestV1(candidate as any)) throw new Error("reference_candidate_native_identity_invalid");
  if (!validateCandidatePackageCanonicalIdentityV1(sourceCandidate).ok
    || sourceCandidate.package_digest !== computeCandidatePackageDigestV1(sourceCandidate as any)
    || !sourceCandidateArtifact.artifactRef.endsWith(`/${String(sourceCandidate.candidate_package_id)}`)
    || !sameDigest(sourceCandidate.package_digest, sourceCandidateArtifact.semanticDigest)) {
    throw new Error("reference_source_candidate_native_identity_invalid");
  }
  const feedbackDigest = computeSafetyFeedbackDigestV1(feedback as any);
  if (feedbackArtifact.artifactRef !== `safetyfb_v1_${feedbackDigest.slice(7, 39)}`) throw new Error("reference_feedback_native_identity_invalid");
  if (createInMemorySafetyReviewStore().put(review as any, {
    candidate_package_ref: sourceCandidateArtifact.artifactRef,
    candidate_package: sourceCandidate as any,
  }) !== reviewArtifact.artifactRef
    || sha256DigestCanonicalJsonV1(review).replace(/^sha256:/, "") !== reviewArtifact.semanticDigest.replace(/^sha256:/, "")) {
    throw new Error("reference_review_native_identity_invalid");
  }
  if (terminal.source_final_verification_ref !== verificationArtifact.artifactRef
    || !sameDigest(terminal.source_final_verification_digest, verification.final_verification_digest)
    || !sameDigest(verification.final_verification_digest, verificationArtifact.semanticDigest)
    || checked.candidate_package_ref !== candidateArtifact.artifactRef
    || !sameDigest(checked.candidate_package_digest, candidateArtifact.semanticDigest)
    || checked.safety_review_ref !== reviewArtifact.artifactRef
    || checked.safety_feedback_ref !== feedbackArtifact.artifactRef
    || checked.locked_snapshot_ref !== lockedArtifact.artifactRef
    || checked.evidence_bundle_ref !== evidenceArtifact.artifactRef
    || locked.locked !== true
    || locked.patient_id !== binding.patient_id
    || locked.snapshot_id !== binding.snapshot_id
    || !sameDigest(locked.snapshot_digest, binding.snapshot_digest)
    || evidence.evidence_bundle_id !== binding.evidence_bundle_id
    || !sameDigest(evidence.evidence_bundle_digest, binding.evidence_bundle_digest)
    || !sameDigest(lockedArtifact.semanticDigest, binding.snapshot_digest)
    || !sameDigest(evidenceArtifact.semanticDigest, binding.evidence_bundle_digest)) {
    throw new Error("reference_terminal_lineage_invalid");
  }
  const revision = asRecord(candidate.revision_metadata, "reference_candidate_revision_lineage_missing");
  if (revision.source_candidate_package_digest !== verification.source_candidate_package_digest
    || sourceCandidate.candidate_package_id !== verification.source_candidate_package_id
    || sourceCandidate.package_digest !== verification.source_candidate_package_digest
    || feedback.source_candidate_package_digest !== verification.source_candidate_package_digest
    || review.source_candidate_package_digest !== verification.source_candidate_package_digest
    || feedback.source_candidate_package_id !== verification.source_candidate_package_id
    || review.source_candidate_package_id !== verification.source_candidate_package_id) {
    throw new Error("reference_safety_candidate_lineage_invalid");
  }
  return {
    terminal_package_ref: terminalArtifact.artifactRef,
    terminal_package_digest: terminalArtifact.semanticDigest,
    final_verification_ref: verificationArtifact.artifactRef,
    final_verification_digest: verificationArtifact.semanticDigest,
    current_candidate_ref: candidateArtifact.artifactRef,
    current_candidate_digest: candidateArtifact.semanticDigest,
    safety_review_ref: reviewArtifact.artifactRef,
    safety_review_digest: reviewArtifact.semanticDigest,
    safety_feedback_ref: feedbackArtifact.artifactRef,
    safety_feedback_digest: feedbackArtifact.semanticDigest,
    locked_snapshot_ref: lockedArtifact.artifactRef,
    locked_snapshot_digest: lockedArtifact.semanticDigest,
    evidence_bundle_ref: evidenceArtifact.artifactRef,
    evidence_bundle_digest: evidenceArtifact.semanticDigest,
  };
}

async function invocationForOperation(
  runtime: OncoLoopRuntime,
  input: ReferenceScenarioInput,
  context: SnapshotStageContext,
  prepared: { readonly inputBindings: readonly { role: string; ref: string; digest: string }[] },
  recoveredToolResult?: ReferencePackageToolResult,
): Promise<SnapshotStageInvocation> {
  if (context.operation === undefined || context.operationIndex === undefined || context.stageKey === undefined) {
    throw new Error("reference_operation_context_absent");
  }
  const stageOutputs = await runtime.artifactRepository.listStageOutputs(context.stageKey);
  const existing = stageOutputs.find((output) => output.outputSlot === `operation_${context.operationIndex}`)?.artifact;
  let toolResult: ReferencePackageToolResult;
  if (existing === undefined) {
    const recovered = recoveredToolResult ?? recoveredPatientStateToolResult(context.stage, stageOutputs);
    if (recovered !== undefined) {
      toolResult = Object.freeze({
        ...recovered,
        operation_input: packageJson(await actualOperationArgs(runtime, input, context)),
      });
    } else {
      let packageResult: Record<string, any>;
      let operationInput: Record<string, unknown> = {};
      if (context.operation === "host.prepare_knowledge_context") {
        const producer = stageOutputs.find((output) => output.outputSlot === "operation_0")?.artifact;
        const producerProjection = asRecord(producer?.queryProjection, "reference_knowledge_producer_missing");
        const producerResult = asRecord(producerProjection.package_result, "reference_knowledge_result_missing");
        asRecord(producerResult.details, "reference_knowledge_details_missing");
        operationInput = {
          stableStageKey: context.stageKey,
          scope: {
            kind: "single_tenant_case",
            deployment_id: "reference-e2e",
            run_id: context.run.runId,
            case_id: trustedCaseId(input),
            stage: "snapshot",
          },
          governanceEpoch: `reference_${boundReferenceExecutionInputDigest(input, runtime.caseRelease).slice(0, 24)}`,
          successfulBuildContextResult: producerResult,
          issuedAt: input.trustedTime,
        };
        const preparedKnowledge = runtime.prepareKnowledgeContextArtifact(operationInput as any);
        const { digest: _preparedDigest, authenticity: _preparedAuthenticity, ...durableKnowledgeBody } = preparedKnowledge.artifact;
        const governedRef = `governed_knowledge/${preparedKnowledge.artifact_digest}`;
        const output = await putArtifact(
          runtime,
          governedRef,
          "governed_knowledge_input",
          packageJson(durableKnowledgeBody),
          "governed_knowledge",
        );
        if (output.semanticDigest !== preparedKnowledge.artifact_digest) {
          throw new Error("reference_governed_knowledge_digest_mismatch");
        }
        packageResult = {
          details: {
            status: "passed",
            governed_knowledge_ref: governedRef,
            knowledge_context_digest: preparedKnowledge.artifact_digest,
          },
        };
      } else if (context.operation === "host.persist_and_evaluate") {
        const evaluated = await evaluateTerminalLineage(runtime, context.run.runId, prepared.inputBindings);
        operationInput = evaluated;
        packageResult = { details: { status: "passed", evaluation_digest: digestCanonical(evaluated) } };
      } else if (context.operation === "pi_evidence.build_evidence_bundle") {
        operationInput = await actualOperationArgs(runtime, input, context);
        const { artifact_digest: artifactDigest, ...safeEvidenceArgs } = operationInput;
        if (typeof artifactDigest !== "string") throw new Error("reference_evidence_artifact_digest_missing");
        const binding = prepared.inputBindings.find((entry) => entry.role === "governed_knowledge");
        if (binding === undefined || binding.digest !== artifactDigest) throw new Error("reference_evidence_knowledge_binding_invalid");
        const durableKnowledge = await runtime.artifactRepository.requireByRef(binding.ref);
        const durableKnowledgeArtifact = asRecord(durableKnowledge.queryProjection, "reference_evidence_knowledge_artifact_missing");
        if (durableKnowledge.artifactKind !== "governed_knowledge_input"
          || computeKnowledgeContextArtifactDigestV1(durableKnowledgeArtifact).value !== artifactDigest) {
          throw new Error("reference_evidence_knowledge_artifact_invalid");
        }
        const issued = await runtime.knowledgeContextStore.issueArtifact({ artifact: durableKnowledgeArtifact });
        if (issued.artifact_digest !== artifactDigest) throw new Error("reference_evidence_knowledge_issue_digest_mismatch");
        const envelope = createExecutionOnlyKnowledgeCapabilityV1(issued);
        const rawResult = await invokeEvidenceWithKnowledgeCapabilityV1({
          envelope,
          safeEvidenceArgs,
          invoke: (args) => runtime.tools.require(context.operation!).execute(context.callId, args),
        });
        packageResult = asRecord(projectSafeEvidenceInvocationResultV1(rawResult, issued.ref), "reference_safe_evidence_result_invalid");
      } else {
        const args = await actualOperationArgs(runtime, input, context);
        operationInput = args;
        packageResult = await runtime.tools.require(context.operation).execute(context.callId, args) as Record<string, any>;
      }
      input.toolCallObserver?.(context.operation);
      const details = asRecord(packageResult.details, "reference_package_tool_details_missing");
      if (context.operation === "pi_evidence.build_evidence_bundle") {
        await persistAuthoritativeEvidenceCitations(runtime, details);
      }
      toolResult = Object.freeze({
        operation: context.operation,
        details: Object.freeze(packageJson(details) as Record<string, JsonValue | undefined>),
        package_result: packageJson(packageResult),
        operation_input: packageJson(operationInput),
      });
    }
  } else {
    const projection = asRecord(existing.queryProjection, "reference_package_call_projection_invalid");
    toolResult = {
      operation: String(projection.operation),
      details: Object.freeze(asRecord(projection.tool_details, "reference_package_call_details_invalid") as Record<string, JsonValue | undefined>),
      package_result: packageJson(projection.package_result),
      operation_input: packageJson(projection.operation_input ?? {}),
    };
  }
  if (toolResult.operation !== context.operation) throw new Error("reference_package_tool_result_invalid");
  const executionDigest = boundReferenceExecutionInputDigest(input, runtime.caseRelease);
  const callValue = Object.freeze({
    operation: toolResult.operation,
    stage: context.stage,
    execution_input_digest: executionDigest,
    operation_input: toolResult.operation_input,
    tool_details: toolResult.details as JsonValue,
    package_result: toolResult.package_result,
  });
  const operationArtifact = existing ?? await putArtifact(
    runtime,
    `reference_call/${executionDigest.slice(0, 24)}/${context.stage}/${context.operationIndex}`,
    operationArtifactKind(),
    callValue,
    `operation_${context.operationIndex}`,
  );
  const currentOutputs = await runtime.artifactRepository.listStageOutputs(context.stageKey);
  const checkpoint = await stageCheckpoint(runtime, input, context, prepared, operationArtifact, toolResult, currentOutputs);
  const publication = context.stage === "persisted"
    ? {
      artifactRef: prepared.inputBindings.find((entry) => entry.role === "terminal_package")!.ref,
      artifactDigest: prepared.inputBindings.find((entry) => entry.role === "terminal_package")!.digest,
      artifactKind: "terminal_package",
    }
    : undefined;
  return {
    rawResult: toolResult.package_result,
    checkpoint,
    publication,
  };
}

function recoveredPatientStateToolResult(
  stage: SnapshotStage,
  outputs: readonly { readonly outputSlot: string; readonly artifact: ImmutableArtifact }[],
): ReferencePackageToolResult | undefined {
  const specification = stage === "patient_state_draft_ready"
    ? { operation: "pi_patient_state.build_snapshot", outputSlot: "draft", field: "state" }
    : stage === "patient_state_validated"
      ? { operation: "pi_patient_state.validate_snapshot", outputSlot: "validation", field: "validation" }
      : stage === "patient_state_locked"
        ? { operation: "pi_patient_state.lock_snapshot", outputSlot: "locked_snapshot", field: "state" }
        : undefined;
  if (specification === undefined) return undefined;
  const artifact = outputs.find((output) => output.outputSlot === specification.outputSlot)?.artifact;
  if (artifact === undefined) return undefined;
  const details = Object.freeze({ status: "passed", [specification.field]: artifact.queryProjection }) as Record<string, JsonValue>;
  return Object.freeze({
    operation: specification.operation,
    details,
    package_result: { details },
    operation_input: {},
  });
}

async function validateRecoveredLineage(
  runtime: OncoLoopRuntime,
  input: ReferenceScenarioInput,
  stage: SnapshotStage,
  context: SnapshotStageContext,
  prepared: { readonly inputBindings: readonly { role: string; ref: string; digest: string }[] },
  outputs: readonly StageArtifactOutput[],
): Promise<void> {
  const operations = outputs.filter((output) => output.outputSlot.startsWith("operation_"));
  const definition = SNAPSHOT_STAGE_CATALOG.find((entry) => entry.stage === stage);
  if (definition === undefined) throw new Error("reference_recovered_stage_missing");
  for (const output of operations) {
    const projection = asRecord(output.artifact.queryProjection, "reference_recovered_operation_invalid");
    const index = Number(output.outputSlot.slice("operation_".length));
    if (projection.stage !== stage || projection.operation !== definition.operations[index]) {
      throw new Error("reference_recovered_operation_lineage_invalid");
    }
    if (projection.execution_input_digest !== boundReferenceExecutionInputDigest(input, runtime.caseRelease)) {
      throw new Error("reference_recovered_operation_execution_identity_invalid");
    }
    const packageResult = asRecord(projection.package_result, "reference_recovered_package_result_invalid");
    if (canonicalJson(asRecord(projection.tool_details, "reference_recovered_tool_details_invalid") as JsonValue)
      !== canonicalJson(asRecord(packageResult.details, "reference_recovered_package_details_invalid") as JsonValue)) {
      throw new Error("reference_recovered_operation_result_identity_invalid");
    }
    const operation = String(projection.operation);
    if (!operation.startsWith("host.")) {
      const expectedInput = await actualOperationArgs(runtime, input, {
        ...context,
        operation,
        operationIndex: index,
        operationCount: definition.operations.length,
      });
      if (canonicalJson(projection.operation_input) !== canonicalJson(packageJson(expectedInput))) {
        throw new Error("reference_recovered_operation_input_binding_invalid");
      }
    }
  }

  if (stage === "semantic_features_loaded") {
    const operation = operations[0]?.artifact.queryProjection;
    const call = asRecord(operation, "reference_recovered_semantic_call_missing");
    const details = asRecord(asRecord(call.package_result, "reference_recovered_semantic_result_missing").details,
      "reference_recovered_semantic_details_missing");
    const expectedFeatures = await runtime.caseStore.getSemanticFeatures(trustedCaseId(input));
    if (details.case_id !== trustedCaseId(input)
      || canonicalJson(details.features as JsonValue) !== canonicalJson(packageJson(expectedFeatures))) {
      throw new Error("reference_recovered_semantic_result_binding_invalid");
    }
  }
  const sameDigest = (left: unknown, right: unknown): boolean => typeof left === "string" && typeof right === "string"
    && left.replace(/^sha256:/, "") === right.replace(/^sha256:/, "");
  const operationFor = (outputSlot: string): Record<string, any> | undefined => {
    const declaration = REFERENCE_STAGE_OUTPUT_SLOTS[stage].find((entry) => entry.outputSlot === outputSlot);
    if (declaration === undefined) throw new Error("reference_recovered_output_declaration_missing");
    const operation = outputs.find((output) => output.outputSlot === `operation_${declaration.operationIndex}`);
    return operation === undefined
      ? undefined
      : asRecord(operation.artifact.queryProjection, "reference_recovered_operation_invalid");
  };
  const requireDetails = (outputSlot: string): Record<string, any> | undefined => {
    const operation = operationFor(outputSlot);
    if (operation === undefined) return undefined;
    return asRecord(asRecord(operation.package_result, "reference_recovered_package_result_invalid").details,
      "reference_recovered_package_details_invalid");
  };
  for (const output of outputs.filter((entry) => !entry.outputSlot.startsWith("operation_") && !entry.outputSlot.startsWith("citation_"))) {
    const details = requireDetails(output.outputSlot);
    if (details === undefined) continue;
    const body = asRecord(output.artifact.queryProjection, "reference_recovered_output_invalid");
    const assertRef = (field: string): void => {
      if (details[field] !== output.artifactRef) throw new Error("reference_recovered_output_call_ref_mismatch");
    };
    const assertDigest = (field: string): void => {
      if (!sameDigest(details[field], output.artifact.semanticDigest)) throw new Error("reference_recovered_output_call_digest_mismatch");
    };
    if (output.outputSlot === "governed_knowledge") {
      assertRef("governed_knowledge_ref");
      assertDigest("knowledge_context_digest");
      if (!sameDigest(computeKnowledgeContextArtifactDigestV1(body).value, output.artifact.semanticDigest)) {
        throw new Error("reference_recovered_knowledge_native_identity_invalid");
      }
    } else if (output.outputSlot === "evidence_bundle") {
      assertRef("evidence_bundle_ref");
      if (body.evidence_bundle_ref !== output.artifactRef || !sameDigest(body.evidence_bundle_digest, output.artifact.semanticDigest)) {
        throw new Error("reference_recovered_evidence_native_identity_invalid");
      }
    } else if (output.outputSlot === "draft" || output.outputSlot === "locked_snapshot") {
      if (canonicalJson(body as JsonValue) !== canonicalJson(asRecord(details.state, "reference_recovered_state_missing") as JsonValue)) {
        throw new Error("reference_recovered_state_call_body_mismatch");
      }
    } else if (output.outputSlot === "validation") {
      if (canonicalJson(body as JsonValue) !== canonicalJson(asRecord(details.validation, "reference_recovered_validation_missing") as JsonValue)) {
        throw new Error("reference_recovered_validation_call_body_mismatch");
      }
    } else if (output.outputSlot === "planner_context") {
      assertRef("planner_context_ref");
      if (!sameDigest(body.planner_context_digest, output.artifact.semanticDigest)) throw new Error("reference_recovered_planner_context_identity_invalid");
    } else if (output.outputSlot === "candidate_package") {
      assertRef("candidate_package_ref");
      const candidate = body;
      if (canonicalJson(candidate as JsonValue) !== canonicalJson(asRecord(details.candidate_package, "reference_recovered_candidate_missing") as JsonValue)
        || !validateCandidatePackageCanonicalIdentityV1(candidate as any).ok
        || !sameDigest(computeCandidatePackageDigestV1(candidate as any), output.artifact.semanticDigest)) {
        throw new Error("reference_recovered_candidate_call_body_mismatch");
      }
    } else if (output.outputSlot === "candidate_revision") {
      assertRef("candidate_package_ref");
      const candidate = asRecord(body.candidate_package, "reference_recovered_revision_candidate_missing");
      if (canonicalJson(candidate as JsonValue) !== canonicalJson(asRecord(details.candidate_package, "reference_recovered_revision_result_missing") as JsonValue)
        || body.candidate_package_ref !== output.artifactRef
        || !validateCandidatePackageCanonicalIdentityV1(candidate as any).ok
        || !sameDigest(computeCandidatePackageDigestV1(candidate as any), output.artifact.semanticDigest)) {
        throw new Error("reference_recovered_revision_call_body_mismatch");
      }
    } else if (output.outputSlot === "safety_feedback") {
      assertRef("safety_feedback_ref");
      if (!sameDigest(computeSafetyFeedbackDigestV1(body as any), output.artifact.semanticDigest)) {
        throw new Error("reference_recovered_feedback_native_identity_invalid");
      }
    } else if (output.outputSlot === "safety_review") {
      assertRef("safety_review_ref");
      const sourceCandidateRef = body.source_candidate_package_ref;
      let trustedCandidateBinding: { candidate_package_ref: string; candidate_package: any } | undefined;
      if (sourceCandidateRef !== undefined) {
        if (typeof sourceCandidateRef !== "string") throw new Error("reference_recovered_review_candidate_ref_invalid");
        const sourceArtifact = await runtime.artifactRepository.requireByRef(sourceCandidateRef);
        const expectedCandidateKind = sourceCandidateRef.startsWith("candidate_package/")
          ? "candidate_package"
          : sourceCandidateRef.startsWith("revision_package/")
            ? "candidate_revision"
            : undefined;
        if (expectedCandidateKind === undefined || sourceArtifact.artifactKind !== expectedCandidateKind) {
          throw new Error("reference_recovered_review_candidate_ref_invalid");
        }
        const sourceEnvelope = asRecord(sourceArtifact.queryProjection, "reference_recovered_review_candidate_invalid");
        const sourceCandidate = asRecord(sourceEnvelope.candidate_package ?? sourceEnvelope, "reference_recovered_review_candidate_invalid");
        if (!validateCandidatePackageCanonicalIdentityV1(sourceCandidate as any).ok
          || !sameDigest(computeCandidatePackageDigestV1(sourceCandidate as any), sourceArtifact.semanticDigest)
          || !sourceArtifact.artifactRef.endsWith(`/${String(sourceCandidate.candidate_package_id)}`)) {
          throw new Error("reference_recovered_review_candidate_invalid");
        }
        trustedCandidateBinding = { candidate_package_ref: sourceCandidateRef, candidate_package: sourceCandidate };
      }
      if (createInMemorySafetyReviewStore().put(body as any, trustedCandidateBinding) !== output.artifactRef
        || !sameDigest(sha256DigestCanonicalJsonV1(body), output.artifact.semanticDigest)) {
        throw new Error("reference_recovered_review_native_identity_invalid");
      }
    } else if (output.outputSlot === "final_verification") {
      assertRef("final_verification_ref");
      assertDigest("final_verification_digest");
      const { verification_id: _id, final_verification_ref: _ref, idempotency_fingerprint: _fingerprint,
        generated_at: generatedAt, final_verification_digest: _digest, ...draft } = body;
      if (canonicalJson(buildFinalVerificationArtifact(draft as any, String(generatedAt)) as unknown as JsonValue)
        !== canonicalJson(body as JsonValue)) throw new Error("reference_recovered_verification_native_identity_invalid");
    } else if (output.outputSlot === "terminal_package") {
      assertRef("package_ref");
      assertDigest("package_digest");
      const { package_id: _id, package_ref: _ref, idempotency_fingerprint: _fingerprint,
        generated_at: _generatedAt, package_digest: packageDigest, ...draft } = body;
      const { package_digest: _bodyDigest, ...nativeBody } = body;
      if (body.package_ref !== computeFinalVerifierPackageRefV1(draft as any)
        || body.package_id !== computeFinalVerifierPackageIdV1(draft as any)
        || body.idempotency_fingerprint !== computeFinalVerifierPackageIdempotencyFingerprintV1(draft as any)
        || packageDigest !== computeFinalVerifierPackageDigestV1(nativeBody as any)) {
        throw new Error("reference_recovered_terminal_native_identity_invalid");
      }
    }
  }
  if (stage === "evidence_bundle_ready") {
    const evidence = outputs.find((output) => output.outputSlot === "evidence_bundle")?.artifact;
    if (evidence !== undefined) {
      const bundle = asRecord(asRecord(evidence.queryProjection, "reference_recovered_evidence_invalid").bundle,
        "reference_recovered_evidence_bundle_missing");
      const canonical = asRecord(bundle.canonical, "reference_recovered_evidence_canonical_missing");
      const caseEvents = asRecord(canonical.case_events, "reference_recovered_case_events_missing");
      const knowledge = asRecord(canonical.knowledge, "reference_recovered_knowledge_missing");
      const expected = [
        ...(Array.isArray(caseEvents.included) ? caseEvents.included : []).map((entry) => String(asRecord(entry, "reference_recovered_case_event_invalid").canonical_citation)),
        ...(Array.isArray(knowledge.included) ? knowledge.included : []).map((entry) =>
          renderKnowledgeEvidenceCitationV1(entry, "reference_recovered_knowledge")),
      ].sort();
      const citations = outputs.filter((output) => output.outputSlot.startsWith("citation_")).sort((a, b) => a.outputSlot.localeCompare(b.outputSlot));
      for (const citation of citations) {
        const value = asRecord(citation.artifact.queryProjection, "reference_recovered_citation_invalid").citation;
        if (typeof value !== "string" || !expected.includes(value) || citation.artifactRef !== value
          || citation.artifact.semanticDigest !== digestCanonical({ citation: value })) {
          throw new Error("reference_recovered_citation_binding_invalid");
        }
      }
    }
  }
  if (stage === "safety_reviewed") {
    const feedbackOutput = outputs.find((output) => output.outputSlot === "safety_feedback");
    const reviewOutput = outputs.find((output) => output.outputSlot === "safety_review");
    if (feedbackOutput === undefined || reviewOutput === undefined) return;
    const feedback = asRecord(feedbackOutput.artifact.queryProjection, "reference_recovered_feedback_invalid");
    const review = asRecord(reviewOutput.artifact.queryProjection, "reference_recovered_review_invalid");
    const attestation = asRecord(review.source_safety_attestation, "reference_recovered_attestation_missing");
    const source = prepared.inputBindings.find((binding) => binding.role === "source_candidate");
    if (source === undefined || source.digest.replace(/^sha256:/, "")
      !== String(feedback.source_candidate_package_digest).replace(/^sha256:/, "")) {
      throw new Error("reference_recovered_safety_source_invalid");
    }
    assertSourceSafetyReviewAttestationV1({
      attestation,
      safety_review_ref: reviewOutput.artifactRef,
      safety_review_id: String(feedback.safety_review_id),
      safety_feedback_ref: feedbackOutput.artifactRef,
      source_candidate_package_id: String(feedback.source_candidate_package_id),
      source_candidate_package_digest: String(feedback.source_candidate_package_digest),
      snapshot_digest: String(feedback.snapshot_digest),
      safety_policy_version: String(feedback.safety_policy_version),
    });
  }
  if (stage === "terminal_package_built") {
    const terminal = outputs.find((output) => output.outputSlot === "terminal_package")?.artifact;
    if (terminal === undefined) return;
    const body = asRecord(terminal.queryProjection, "reference_recovered_terminal_invalid");
    const verification = prepared.inputBindings.find((binding) => binding.role === "final_verification");
    if (verification === undefined || body.source_final_verification_ref !== verification.ref
      || String(body.source_final_verification_digest).replace(/^sha256:/, "")
        !== verification.digest.replace(/^sha256:/, "")) {
      throw new Error("reference_recovered_terminal_lineage_invalid");
    }
  }
}

function createHandlers(runtime: OncoLoopRuntime, input: ReferenceScenarioInput): Record<SnapshotStage, SnapshotStageHandler> {
  const executionDigest = boundReferenceExecutionInputDigest(input, runtime.caseRelease);
  return Object.fromEntries(SNAPSHOT_STAGE_CATALOG.map((definition) => {
    const handler: Pick<SnapshotStageHandler, "prepare" | "invoke"> = {
      prepare(context: SnapshotStageContext) {
        const known = knownBindings(context);
        const inputBindings = definition.requiredInputRoles.map((role) => ({
          role,
          ...(known.get(role) ?? trustedRootBinding(runtime, role) ?? fixtureBinding(executionDigest, definition.stage, role)),
        }));
        return {
          inputBindings,
          operationInput: {
            execution_input_digest: executionDigest,
            stage: definition.stage,
          },
        };
      },
      invoke(context: SnapshotStageContext, prepared: { readonly inputBindings: readonly { role: string; ref: string; digest: string }[] }) {
        return invocationForOperation(runtime, input, context, prepared);
      },
    };
    return [definition.stage, createArtifactBackedSnapshotStageHandler({
      handler,
      repository: runtime.artifactRepository,
      recovery: {
        outputs: recoveryDeclarations(definition.stage),
        validateLineage: ({ context, prepared, outputs }) => validateRecoveredLineage(runtime, input, definition.stage, context, prepared, outputs),
        restore: ({ context, prepared, complete }) => complete
          ? invocationForOperation(runtime, input, {
            ...context,
            operation: definition.operations.at(-1),
            operationIndex: definition.operations.length - 1,
            operationCount: definition.operations.length,
          }, prepared)
          : undefined,
      },
    })] as const;
  })) as unknown as Record<SnapshotStage, SnapshotStageHandler>;
}

function referenceCase(input: ReferenceScenarioInput) {
  const semantic: SemanticFeature = {
    domain: "medication",
    concept_system: "ATC",
    vocab_id: "B01A",
    vocab_token: "ATC_L3:B01A",
    feature_count: 1,
    presence: true,
    source_event_count: 1,
    unknown_bucket_applied: false,
  };
  const timeline: ClinicalEvent[] = [{
    case_id: trustedCaseId(input),
    landmark_id: packageId("landmark", input.identity.landmarkId),
    event_ref: "e001",
    event_index: 1,
    relative_time: "-1h",
    seconds_from_landmark: -3600,
    source_event_table: "pharmacy",
    domain: "medication",
    domain_decision: "model_input_reuse_candidate",
    model_facing_allowed: true,
    report_only: false,
    blocked_reason: null,
    unsupported_reason: null,
    payload_summary: "Medication evidence with ATC_L3:B01A.",
    audit_note: null,
    model_facing_semantics: [semantic],
  }];
  if (input.safetyFixtureProfile !== "clear") timeline.push({
    ...timeline[0]!,
    event_ref: "e002",
    event_index: 2,
    payload_summary: input.safetyFixtureProfile === "critical_allergy"
      ? "Recorded allergy allergen:penicillin."
      : "Recorded allergy is present but uncoded.",
    model_facing_semantics: [],
  });
  return {
    case_id: trustedCaseId(input),
    landmark_id: packageId("landmark", input.identity.landmarkId),
    summary: "Governed reference case for package-boundary execution.",
    timeline,
    semantic_features: [semantic],
  };
}

function referenceSemanticFixture() {
  const root = join(tmpdir(), "gelato-reference-semantic-v1");
  const semanticRoot = join(root, "semantic");
  const top5Root = join(root, "top5");
  mkdirSync(join(semanticRoot, "audits"), { recursive: true });
  mkdirSync(top5Root, { recursive: true });
  for (const file of [
    join(semanticRoot, "audits", "medication_atc_feature_safety_audit_v1.json"),
    join(semanticRoot, "audits", "medication_atc_release_integrity_audit_v1.json"),
    join(top5Root, "top5_cancer_types_manifest.json"),
    join(top5Root, "top5_subset_audit.json"),
  ]) writeFileSync(file, "{\"passed\":true}\n", { flag: "w" });
  writeFileSync(join(semanticRoot, "MANIFEST.sha256.jsonl"), "{\"fixture\":\"reference-semantic-v1\"}\n", { flag: "w" });
  return { semanticRoot, top5Root };
}

async function runtimeOptions(
  pool: Pool,
  controller: SnapshotPersistenceContextController,
  input: ReferenceScenarioInput,
  executionOptions: ReferenceScenarioExecutionOptions,
) {
  if ((input.caseSourceProfile === "synthetic_public_jsonl") !== (input.knowledgeFixtureProfile === "synthetic_unoverlaid")) {
    throw new Error("synthetic_case_source_requires_unoverlaid_knowledge");
  }
  const clock = { now: () => input.trustedTime };
  const executionDigest = referenceExecutionInputDigest(input);
  const semanticFixture = referenceSemanticFixture();
  const referenceStore = {
    async listCases() {
      const record = referenceCase(input);
      return [{ case_id: record.case_id, landmark_id: record.landmark_id, split: "public", event_count: record.timeline.length, model_safe_semantic_count: record.semantic_features.length, audit_only_count: 0, report_only_count: 0 }];
    },
    async loadCase(caseId: string) {
      if (caseId !== trustedCaseId(input)) throw new Error("reference_case_not_found");
      return structuredClone(referenceCase(input));
    },
    async getTimeline(caseId: string) {
      if (caseId !== trustedCaseId(input)) throw new Error("reference_case_not_found");
      return structuredClone(referenceCase(input).timeline);
    },
    async getSemanticFeatures(caseId: string) {
      if (caseId !== trustedCaseId(input)) throw new Error("reference_case_not_found");
      return structuredClone(referenceCase(input).semantic_features);
    },
  };
  const caseSource = input.caseSourceProfile === "synthetic_public_jsonl"
    ? await createSyntheticPublicCasePackStore(executionOptions.syntheticPublicPackRoot
      ?? resolve(process.cwd(), "examples/synthetic/synthetic_case_pack_v1"))
    : {
      store: referenceStore,
      release: {
        releaseId: `release-${executionDigest.slice(0, 24)}`,
        caseReleaseDigest: digestCanonical({ execution_input_digest: executionDigest }),
        sourceFileDigests: { "fixture.json": digestCanonical({ execution_input_digest: executionDigest, source: "fixture.json" }) },
      },
    };
  return {
    pool,
    clock,
    caseRelease: caseSource.release,
    caseStore: caseSource.store,
    persistenceContext: controller,
    faultInjection: {
      plannerInputResolverUnavailable: input.technicalFaultProfile === "resolver_unavailable",
    },
    semantic: {
      env: {
        GELATO_SEMANTIC_ROOT: semanticFixture.semanticRoot,
        GELATO_TOP5_ROOT: semanticFixture.top5Root,
      },
      async runCli(argv: string[]) { return { status: 0, stdout: "", stderr: "", json: { passed: true }, argv, executable: "reference-semantic-cli" }; },
      async probeCli() { return { executableHash: `sha256:${digestCanonical("reference-semantic-cli")}`, versionHash: `sha256:${digestCanonical("reference-semantic-version")}` }; },
    },
    knowledge: {
      referenceDate: new Date(input.trustedTime),
      ...(executionOptions.knowledgeEnv === undefined ? {} : { env: executionOptions.knowledgeEnv }),
    },
    knowledgeKeys: { activeKeyId: "reference-key-v1", keyVersion: "v1", lookupKey: "lookup-key-v1", getKey: () => "reference-secret" },
    knowledgeRuntimeContext: () => ({
      deployment_id: "reference-e2e",
      run_id: deriveRunId({ pipelineVersion: "pipeline.v1", ...input.identity }),
      case_id: trustedCaseId(input),
      stage: "snapshot" as const,
      now: clock.now(),
    }),
  };
}

export async function createReferenceRuntime(
  pool: Pool,
  input: ReferenceScenarioInput,
  executionOptions: ReferenceScenarioExecutionOptions = {},
): Promise<OncoLoopRuntime> {
  const controller = new SnapshotPersistenceContextController();
  const options = await runtimeOptions(pool, controller, input, executionOptions);
  const expectedRelease = retainCaseRelease(options.caseRelease);
  const runtime = createOncoLoopRuntime(options);
  expectedCaseReleaseByRuntime.set(runtime, expectedRelease);
  return runtime;
}

function semanticRunIdentity(input: ReferenceScenarioInput) {
  return {
    pipelineVersion: "pipeline.v1",
    scenarioId: input.identity.scenarioId,
    caseId: input.identity.caseId,
    patientId: input.identity.patientId,
    landmarkId: input.identity.landmarkId,
    objectiveId: input.identity.objectiveId,
  };
}

export async function createReferenceSnapshotExecution(
  pool: Pool,
  input: ReferenceScenarioInput,
  faultInjector?: SnapshotFaultInjector,
  executionOptions: ReferenceScenarioExecutionOptions = {},
): Promise<ReferenceSnapshotExecution> {
  const counts = { pi: 0, host: 0 };
  const observedInput: ReferenceScenarioInput = {
    ...input,
    toolCallObserver(operation) {
      input.toolCallObserver?.(operation);
      if (operation.startsWith("host.")) counts.host += 1;
      else counts.pi += 1;
    },
  };
  const runtime = await createReferenceRuntime(pool, observedInput, executionOptions);
  runtime.caseStore.assertBoundRelease(runtime.caseRelease.caseReleaseDigest);
  const casePopulation = await trustedSyntheticPopulation(runtime);
  const executionDigest = boundReferenceExecutionInputDigest(observedInput, runtime.caseRelease);
  const spec: SnapshotRunSpec = {
    pipelineVersion: "pipeline.v1",
    scenarioId: observedInput.identity.scenarioId,
    caseId: observedInput.identity.caseId,
    patientId: observedInput.identity.patientId,
    landmarkId: observedInput.identity.landmarkId,
    objectiveId: observedInput.identity.objectiveId,
    attemptId: observedInput.attemptId,
    trustedTime: observedInput.trustedTime,
    fingerprintMaterial: { execution_input_digest: executionDigest },
    policyVersions: observedInput.policyVersions,
    promptVersions: { reference_prompt: "v1" },
    toolVersions: { reference_tools: FIXTURE_VERSION },
  };
  const snapshotOptions: RunSnapshotOptions = {
    ledger: {
      getRun: runtime.runLedger.getRun.bind(runtime.runLedger),
      getStageResult: runtime.runLedger.getStageResult.bind(runtime.runLedger),
      appendStartedEvent: runtime.runLedger.appendStartedEvent.bind(runtime.runLedger),
      finalizeStage: runtime.runLedger.finalizeStage.bind(runtime.runLedger),
      resolvePublishedTerminal: runtime.runLedger.resolvePublishedTerminal.bind(runtime.runLedger),
      startOrResume: (request) => runtime.runLedger.startOrResume({
        ...request,
        runnerMetadata: {
          runner: "agent_core_snapshot_fsm.v1",
          execution_input_digest: executionDigest,
          trusted_source_binding: {
            source_profile: observedInput.caseSourceProfile ?? "reference_fixture",
            case_release: {
              release_id: runtime.caseRelease.releaseId,
              case_release_digest: runtime.caseRelease.caseReleaseDigest,
              source_file_digests: runtime.caseRelease.sourceFileDigests,
            },
            ...(casePopulation === undefined ? {} : { case_population: casePopulation }),
          },
        },
      }),
    },
    lock: new PostgresRunLockManager(pool),
    handlers: createHandlers(runtime, observedInput),
    faultInjector,
    runInPersistenceContext: (context, operation) => runtime.persistenceContextController!.run(context, operation),
  };
  const plannerResolverUnavailableProbe = async (
    state: SnapshotStepState,
    attempt: number,
  ): Promise<Readonly<{ reasonCode: "trusted_resolver_unavailable" }>> => {
    if (state.run.currentStage !== "planner_context_ready" || !Number.isSafeInteger(attempt) || attempt < 1 || attempt > 3) {
      throw new Error("planner_resolver_unavailable_probe_invalid");
    }
    const stageOptions = currentSnapshotStageExecutionOptionsUnderLock(state);
    const metadata = await prepareSnapshotStageExecution(stageOptions);
    if (metadata.replay !== undefined) throw new Error("planner_resolver_unavailable_probe_replay_forbidden");
    const beforeRun = await runtime.runLedger.getRun(state.runId);
    const beforeEvents = await runtime.runLedger.listEvents(state.runId);
    const beforeOutputs = await runtime.artifactRepository.listStageOutputs(metadata.stageKey);
    if (beforeRun === undefined || beforeOutputs.length !== 0) throw new Error("planner_resolver_unavailable_probe_state_invalid");
    const operation = "pi_intervention_planner.build_context";
    const context: SnapshotStageContext = {
      ...stageOptions.context,
      stageKey: metadata.stageKey,
      callId: `${metadata.callId}:resolver_unavailable:${attempt}`,
      retryIndex: attempt - 1,
      operation,
      operationIndex: 0,
      operationCount: 1,
    };
    const args = await actualOperationArgs(runtime, observedInput, context);
    const result = asRecord(
      await runtime.plannerResolverUnavailableTool.execute(context.callId, args),
      "planner_resolver_unavailable_result_invalid",
    );
    observedInput.toolCallObserver?.(operation);
    const details = asRecord(result.details, "planner_resolver_unavailable_details_invalid");
    const reasons = Array.isArray(details.reason_codes) ? details.reason_codes : [];
    if (details.status !== "unavailable" || !reasons.includes("trusted_resolver_unavailable")) {
      throw new Error("planner_resolver_unavailable_result_invalid");
    }
    const [afterRun, afterEvents, afterResult, afterOutputs] = await Promise.all([
      runtime.runLedger.getRun(state.runId),
      runtime.runLedger.listEvents(state.runId),
      runtime.runLedger.getStageResult(metadata.stageKey),
      runtime.artifactRepository.listStageOutputs(metadata.stageKey),
    ]);
    if (afterRun === undefined || afterResult !== undefined || afterOutputs.length !== 0
      || afterEvents.length !== beforeEvents.length
      || afterRun.currentStage !== beforeRun.currentStage || afterRun.executionStatus !== beforeRun.executionStatus
      || afterRun.version !== beforeRun.version || afterRun.executionEpoch !== beforeRun.executionEpoch
      || afterRun.terminalArtifactRef !== beforeRun.terminalArtifactRef
      || afterRun.terminalArtifactDigest !== beforeRun.terminalArtifactDigest) {
      throw new Error("planner_resolver_unavailable_probe_mutated_state");
    }
    return Object.freeze({ reasonCode: "trusted_resolver_unavailable" });
  };
  const withTrustedKnowledgeBuildContext = async <T>(
    snapshot: AutonomousKnowledgeWorkingMemorySnapshot,
    operation: () => Promise<T>,
  ): Promise<T> => {
    if (trustedKnowledgeWorkingMemoryByRuntime.has(runtime)) throw new Error("reference_knowledge_working_memory_nested");
    trustedKnowledgeWorkingMemoryByRuntime.set(runtime, snapshot);
    try {
      return await operation();
    } finally {
      trustedKnowledgeWorkingMemoryByRuntime.delete(runtime);
    }
  };
  const readTrustedPlannerMatchContext = async (): Promise<AutonomousTrustedPlannerMatchContext | undefined> => {
    const runId = deriveRunId(semanticRunIdentity(observedInput));
    const completed = (await runtime.runLedger.listEvents(runId))
      .find((event) => event.stage === "planner_context_ready" && event.transition === "completed");
    if (completed === undefined) return undefined;
    const outputRefs = asRecord(completed.outputRefs, "reference_planner_match_output_refs_invalid");
    const outputDigests = asRecord(completed.outputDigests, "reference_planner_match_output_digests_invalid");
    const plannerContextRef = outputRefs.planner_context_ref;
    const plannerContextDigest = outputDigests.planner_context_digest;
    if (completed.runId !== runId || completed.stageKey === undefined || completed.inputBindingDigest === undefined
      || typeof plannerContextRef !== "string" || plannerContextRef.length === 0
      || typeof plannerContextDigest !== "string" || plannerContextDigest.length === 0) {
      throw new Error("reference_planner_match_completed_event_invalid");
    }
    const outputs = await runtime.artifactRepository.listStageOutputs(completed.stageKey);
    const output = outputs.find((candidate) => candidate.outputSlot === "planner_context"
      && candidate.artifactRef === plannerContextRef);
    const artifact = output?.artifact;
    const sameDigest = (left: string, right: string): boolean => left.replace(/^sha256:/, "") === right.replace(/^sha256:/, "");
    if (output === undefined || artifact === undefined || output.originStageKey !== completed.stageKey
      || output.runId !== runId || output.inputBindingDigest !== completed.inputBindingDigest
      || output.executionEpoch <= 0 || output.executionEpoch > completed.executionEpoch
      || output.expectedKind !== "planner_context" || artifact.artifactKind !== "planner_context"
      || output.expectedDigest !== artifact.semanticDigest || !sameDigest(output.expectedDigest, plannerContextDigest)
      || output.expectedBindingDigest !== artifact.bindingDigest || artifact.artifactRef !== plannerContextRef) {
      throw new Error("reference_planner_match_context_output_invalid");
    }
    const validated = validatePlannerContextV1(artifact.queryProjection);
    if (!validated.ok) throw new Error("reference_planner_match_context_invalid");
    const expectedBindingDigest = sha256DigestCanonicalJsonV1(validated.value.binding);
    if (validated.value.binding.run_id !== runId
      || !sameDigest(validated.value.planner_context_digest, artifact.semanticDigest)
      || !sameDigest(expectedBindingDigest, artifact.bindingDigest)) {
      throw new Error("reference_planner_match_context_identity_invalid");
    }
    return Object.freeze({
      binding: validated.value.binding,
      planner_context_ref: plannerContextRef,
    });
  };
  return {
    runtime,
    spec,
    runId: deriveRunId(semanticRunIdentity(observedInput)),
    executionInputDigest: executionDigest,
    snapshotOptions,
    operationCounts: () => Object.freeze({ ...counts }),
    plannerResolverUnavailableProbe,
    readTrustedPlannerMatchContext,
    withTrustedKnowledgeBuildContext,
  };
}

export async function executeReferenceScenario(
  pool: Pool,
  input: ReferenceScenarioInput,
  faultInjector?: SnapshotFaultInjector,
  executionOptions: ReferenceScenarioExecutionOptions = {},
): Promise<ReferenceScenarioEvidence> {
  const execution = await createReferenceSnapshotExecution(pool, input, faultInjector, executionOptions);
  const { runtime, spec, runId, executionInputDigest } = execution;
  const outcome = await runSnapshot(spec, execution.snapshotOptions);
  const [run, events] = await Promise.all([
    runtime.runLedger.getRun(runId),
    runtime.runLedger.listEvents(runId),
  ]);
  if (run === undefined) throw new Error("reference_run_missing");
  const stageKeys = events.filter((event) => event.transition === "started").map((event) => event.stageKey).filter((value): value is string => value !== undefined);
  const stageOutputs = (await Promise.all(stageKeys.map((key) => runtime.artifactRepository.listStageOutputs(key)))).flat();
  const artifactByRef = new Map(stageOutputs.map((output) => [output.artifact.artifactRef, output.artifact]));
  const evidenceArtifact = stageOutputs.find((output) => output.artifact.artifactKind === "evidence_bundle")?.artifact;
  if (evidenceArtifact !== undefined) {
    try {
      const citationRefs = await authoritativeEvidenceCitations(runtime, evidenceArtifact.artifactRef);
      for (const ref of citationRefs) {
        artifactByRef.set(ref, await runtime.artifactRepository.requireByRef(ref));
      }
    } catch (error) {
      if (outcome.kind === "ClinicalTerminal") throw error;
    }
  }
  if (outcome.kind === "ClinicalTerminal") {
    const published = await runtime.runLedger.resolvePublishedTerminal(runId);
    artifactByRef.set(published.artifactRef, published);
  }
  const artifacts = Object.freeze([...artifactByRef.values()]);
  const calls = Object.freeze(stageOutputs
    .filter((output) => output.outputSlot.startsWith("operation_"))
    .sort((left, right) => {
      const stageOrder = SNAPSHOT_STAGE_CATALOG.findIndex((entry) => entry.stage === events.find((event) => event.stageKey === left.originStageKey)?.stage)
        - SNAPSHOT_STAGE_CATALOG.findIndex((entry) => entry.stage === events.find((event) => event.stageKey === right.originStageKey)?.stage);
      return stageOrder || left.outputSlot.localeCompare(right.outputSlot);
    })
    .map((output) => (output.artifact.queryProjection as Record<string, JsonValue>).operation)
    .filter((operation): operation is string => typeof operation === "string"));
  if (new Set(calls).size !== calls.length || calls.some((call) => !SNAPSHOT_SUCCESSFUL_OPERATION_ORDER.includes(call))) {
    throw new Error("reference_persisted_call_order_invalid");
  }
  const citations = Object.freeze(artifacts.filter((artifact) => artifact.artifactKind === "citation").map((artifact) => artifact.artifactRef).sort());
  return Object.freeze({ runtime, spec, runId, executionInputDigest, outcome, run, events, calls, artifacts, citations });
}
