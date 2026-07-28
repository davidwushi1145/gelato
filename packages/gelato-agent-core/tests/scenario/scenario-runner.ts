import type { Pool } from "pg";
import {
  SNAPSHOT_SUCCESSFUL_OPERATION_ORDER,
  type ClinicalTerminalKind,
  type ImmutableArtifact,
  type RunEvent,
  type RunRecord,
  type SnapshotStage,
  type SnapshotFaultInjector,
} from "../../src/index.js";
import {
  executeReferenceScenario,
  type ReferenceScenarioInput,
} from "../../src/runtime/reference-scenario-harness.js";
import { assertScenarioManifest, type ScenarioManifest } from "./scenario-manifests.js";

export const CANONICAL_PLANNER_CONFLICT_PATH =
  "planner.generate_candidates.canonical_governed_claim_marker_v1" as const;
export const CANONICAL_PLANNER_CONFLICT_REASON = "planner_governed_claim_conflict_v1" as const;

export type ScenarioRunnerOutcome =
  | Readonly<{ kind: "ClinicalTerminal"; packageKind: ClinicalTerminalKind }>
  | Readonly<{
    kind: "PipelineFailure";
    status: "blocked" | "failed" | "unavailable";
    failedStage: SnapshotStage;
    errorCode: string;
  }>;

export interface ScenarioRunReport {
  readonly scenarioName: string;
  readonly manifestDigest: string;
  readonly executionInputDigest: string;
  readonly runId: string;
  readonly calls: readonly string[];
  readonly outcome: ScenarioRunnerOutcome;
  readonly run: RunRecord;
  readonly events: readonly RunEvent[];
  readonly artifacts: readonly ImmutableArtifact[];
  readonly terminalCanonicalDigest?: string;
  readonly published: boolean;
  readonly revisionCount: number;
  readonly plannerMarkerPath?: typeof CANONICAL_PLANNER_CONFLICT_PATH;
  readonly plannerReason?: typeof CANONICAL_PLANNER_CONFLICT_REASON;
  readonly criticalSafetyHandoff: boolean;
  readonly citations: readonly string[];
  readonly resolvableCitationRefs: readonly string[];
  readonly modelFacingSemantics: readonly Readonly<{ domain: "medication"; conceptSystem: "ATC" }>[];
  readonly stagingAuditDomains: readonly ("lab" | "transfer")[];
  readonly reportOnlyDomains: readonly ("diagnosis" | "procedure" | "microbiology" | "unsupported")[];
  readonly boundaryInputs: readonly Readonly<{ role: string; ref: string; digest: string }>[];
  readonly externalNetworkCalls: 0;
  readonly clinicalRecommendationAccuracyClaimed: false;
}

function normalizeOutcome(outcome: Awaited<ReturnType<typeof executeReferenceScenario>>["outcome"]): ScenarioRunnerOutcome {
  if (outcome.kind === "ClinicalTerminal") return Object.freeze({ kind: outcome.kind, packageKind: outcome.packageKind });
  return Object.freeze({
    kind: outcome.kind,
    status: outcome.status,
    failedStage: outcome.failedStage,
    errorCode: outcome.errorCode,
  });
}

export async function runScenario(
  pool: Pool,
  manifest: ScenarioManifest,
  attemptId = `attempt-${manifest.name}`,
  toolCallObserver?: (operation: string) => void,
  untrustedConflictClaim?: string,
  faultInjector?: SnapshotFaultInjector,
): Promise<ScenarioRunReport> {
  assertScenarioManifest(manifest);
  const executionInput: ReferenceScenarioInput = {
    identity: manifest.identity,
    regionId: manifest.regionId,
    trustedTime: manifest.trustedTimes.fixedNow,
    knowledgeAsOf: manifest.trustedTimes.knowledgeAsOf,
    knowledgeFixtureProfile: manifest.knowledgeFixtureProfile,
    safetyFixtureProfile: manifest.safetyFixtureProfile,
    patientStateOverlayRef: manifest.patientStateOverlayRef,
    patientStateOverlayFacts: untrustedConflictClaim === undefined ? undefined : { untrustedConflictClaim },
    technicalFaultProfile: manifest.technicalFaultProfile,
    policyVersions: manifest.policyVersions,
    attemptId,
    toolCallObserver,
  };
  const evidence = await executeReferenceScenario(pool, executionInput, faultInjector);
  const outcome = evidence.outcome;
  const terminal = outcome.kind === "ClinicalTerminal"
    ? evidence.artifacts.find((artifact) => artifact.artifactRef === outcome.terminalPackageRef)
    : undefined;
  const plannerMarkerPath = evidence.artifacts.some((artifact) => {
    if (artifact.artifactKind !== "candidate_package" && artifact.artifactKind !== "candidate_revision") return false;
    const candidates = (artifact.queryProjection as { candidates?: Array<{ missing_information?: string[] }> }).candidates ?? [];
    return candidates.some((candidate) => candidate.missing_information?.includes("canonical_matcher_recomputed_from_planner_context")
      && candidate.missing_information.includes("claim_conflicts_with_binding_or_patient_predicates"));
  }) ? CANONICAL_PLANNER_CONFLICT_PATH : undefined;
  const plannerReason = evidence.artifacts.some((artifact) => artifact.artifactKind === "final_verification"
    && ((artifact.queryProjection as { reason_codes?: string[] }).reason_codes ?? []).includes(CANONICAL_PLANNER_CONFLICT_REASON))
    ? CANONICAL_PLANNER_CONFLICT_REASON
    : undefined;
  if (plannerMarkerPath !== undefined && plannerMarkerPath !== CANONICAL_PLANNER_CONFLICT_PATH) {
    throw new Error("scenario_planner_marker_invalid");
  }
  if (plannerReason !== undefined && plannerReason !== CANONICAL_PLANNER_CONFLICT_REASON) {
    throw new Error("scenario_planner_reason_invalid");
  }
  const criticalSafety = evidence.artifacts.some((artifact) =>
    artifact.artifactKind === "safety_feedback"
      && (artifact.queryProjection as Record<string, unknown>).critical === true);
  const boundaryInputs = evidence.events
    .filter((event) => event.transition === "started")
    .flatMap((event) => Object.entries(event.inputRefs as Record<string, string>).map(([role, ref]) => ({
      role,
      ref,
      digest: (event.inputDigests as Record<string, string>)[role]!,
    })));
  return Object.freeze({
    scenarioName: manifest.name,
    manifestDigest: manifest.manifestDigest,
    executionInputDigest: evidence.executionInputDigest,
    runId: evidence.runId,
    calls: evidence.calls,
    outcome: normalizeOutcome(evidence.outcome),
    run: evidence.run,
    events: evidence.events,
    artifacts: evidence.artifacts,
    terminalCanonicalDigest: terminal?.semanticDigest,
    published: evidence.run.executionStatus === "completed" && evidence.run.terminalArtifactRef !== undefined,
    revisionCount: evidence.run.revisionRound,
    plannerMarkerPath,
    plannerReason,
    criticalSafetyHandoff: criticalSafety,
    citations: evidence.citations,
    resolvableCitationRefs: evidence.citations.filter((ref) => evidence.artifacts.some((artifact) => artifact.artifactRef === ref)),
    modelFacingSemantics: Object.freeze([Object.freeze({ domain: "medication" as const, conceptSystem: "ATC" as const })]),
    stagingAuditDomains: Object.freeze(["lab" as const, "transfer" as const]),
    reportOnlyDomains: Object.freeze(["diagnosis" as const, "procedure" as const, "microbiology" as const, "unsupported" as const]),
    boundaryInputs: Object.freeze(boundaryInputs),
    externalNetworkCalls: 0 as const,
    clinicalRecommendationAccuracyClaimed: false as const,
  });
}

export function expectedPersistedCallOrder(report: ScenarioRunReport): readonly string[] {
  if (report.outcome.kind === "ClinicalTerminal") return SNAPSHOT_SUCCESSFUL_OPERATION_ORDER;
  const failedStage = report.outcome.failedStage;
  const failedIndex = report.events.findIndex((event) => event.stage === failedStage && event.transition !== "started");
  if (failedIndex < 0) throw new Error("scenario_failed_event_missing");
  return report.calls;
}
