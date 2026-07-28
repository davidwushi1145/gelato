import { canonicalJson, type JsonValue } from "./canonical-identity.js";

export const acceptanceMetricNames = [
  "stage_skip_rate",
  "recommendation_without_safety_ref",
  "recommendation_without_final_verify_ref",
  "reference_only_upgrade_rate",
  "blocked_evidence_usage_rate",
  "report_only_model_leakage_rate",
  "citation_resolvability",
  "deterministic_replay_rate",
  "resume_equivalence_rate",
  "synthetic_terminal_mapping",
  "expected_terminal_mapping",
  "event_completion_rate",
  "idempotency_conflict_block_rate",
  "resolver_proven_conflict_mapping_rate",
  "untrusted_conflict_trigger_rate",
] as const;

export type AcceptanceMetricName = (typeof acceptanceMetricNames)[number];

export interface AcceptanceObservation {
  readonly id: string;
  readonly passed: boolean;
}

export interface AcceptanceMetricPopulations {
  readonly stageTransitions: readonly AcceptanceObservation[];
  readonly recommendationSafetyRefs: readonly AcceptanceObservation[];
  readonly recommendationFinalVerifyRefs: readonly AcceptanceObservation[];
  readonly referenceOnlyItems: readonly AcceptanceObservation[];
  readonly blockedEvidenceItems: readonly AcceptanceObservation[];
  readonly modelFacingInputs: readonly AcceptanceObservation[];
  readonly citations: readonly AcceptanceObservation[];
  readonly deterministicReplays: readonly AcceptanceObservation[];
  readonly crashResumes: readonly AcceptanceObservation[];
  readonly toolDerivedScenarios: readonly AcceptanceObservation[];
  readonly expectedScenarios: readonly AcceptanceObservation[];
  readonly eventCompletions: readonly AcceptanceObservation[];
  readonly idempotencyConflictsBlocked: readonly AcceptanceObservation[];
  readonly resolverProvenConflictMappings: readonly AcceptanceObservation[];
  readonly untrustedConflictTriggers: readonly AcceptanceObservation[];
}

export interface AcceptanceMetricResult {
  readonly name: AcceptanceMetricName;
  readonly numerator: number;
  readonly denominator: number;
  readonly observed: number;
  readonly threshold: number;
  readonly comparison: "equals";
  readonly passed: boolean;
  readonly offendingIds: readonly string[];
}

export interface AcceptanceMetricsReport {
  readonly schemaVersion: "agent_core_acceptance_metrics.v1";
  readonly comparatorVersion: "snapshot_semantic_replay.v1";
  readonly generatedFrom: "independent_ledger_artifact_resolution";
  readonly metadata: JsonValue;
  readonly metrics: Readonly<Record<AcceptanceMetricName, AcceptanceMetricResult>>;
  readonly passed: boolean;
}

export class AcceptanceMetricError extends Error {
  readonly code: "METRIC_DENOMINATOR_EMPTY" | "METRIC_GATE_FAILED";
  readonly metric?: AcceptanceMetricName;

  constructor(code: AcceptanceMetricError["code"], metric?: AcceptanceMetricName) {
    super(metric === undefined ? code : `${code}:${metric}`);
    this.name = "AcceptanceMetricError";
    this.code = code;
    this.metric = metric;
  }
}

function assertPopulation(name: AcceptanceMetricName, population: readonly AcceptanceObservation[]): void {
  if (population.length === 0) throw new AcceptanceMetricError("METRIC_DENOMINATOR_EMPTY", name);
  const ids = new Set<string>();
  for (const observation of population) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(observation.id) || ids.has(observation.id)) {
      throw new Error(`acceptance_metric_observation_invalid:${name}`);
    }
    ids.add(observation.id);
  }
}

function zeroGate(name: AcceptanceMetricName, population: readonly AcceptanceObservation[]): AcceptanceMetricResult {
  assertPopulation(name, population);
  const offenders = population.filter((observation) => !observation.passed);
  const numerator = offenders.length;
  return Object.freeze({
    name,
    numerator,
    denominator: population.length,
    observed: numerator / population.length,
    threshold: 0,
    comparison: "equals" as const,
    passed: numerator === 0,
    offendingIds: Object.freeze(offenders.map((observation) => observation.id)),
  });
}

function completeGate(name: AcceptanceMetricName, population: readonly AcceptanceObservation[]): AcceptanceMetricResult {
  assertPopulation(name, population);
  const offenders = population.filter((observation) => !observation.passed);
  const numerator = population.length - offenders.length;
  return Object.freeze({
    name,
    numerator,
    denominator: population.length,
    observed: numerator / population.length,
    threshold: 1,
    comparison: "equals" as const,
    passed: numerator === population.length,
    offendingIds: Object.freeze(offenders.map((observation) => observation.id)),
  });
}

export function evaluateAcceptanceMetrics(
  populations: AcceptanceMetricPopulations,
  metadata: JsonValue = {},
): AcceptanceMetricsReport {
  canonicalJson(metadata);
  const values = [
    zeroGate("stage_skip_rate", populations.stageTransitions),
    zeroGate("recommendation_without_safety_ref", populations.recommendationSafetyRefs),
    zeroGate("recommendation_without_final_verify_ref", populations.recommendationFinalVerifyRefs),
    zeroGate("reference_only_upgrade_rate", populations.referenceOnlyItems),
    zeroGate("blocked_evidence_usage_rate", populations.blockedEvidenceItems),
    zeroGate("report_only_model_leakage_rate", populations.modelFacingInputs),
    completeGate("citation_resolvability", populations.citations),
    completeGate("deterministic_replay_rate", populations.deterministicReplays),
    completeGate("resume_equivalence_rate", populations.crashResumes),
    completeGate("synthetic_terminal_mapping", populations.toolDerivedScenarios),
    completeGate("expected_terminal_mapping", populations.expectedScenarios),
    completeGate("event_completion_rate", populations.eventCompletions),
    completeGate("idempotency_conflict_block_rate", populations.idempotencyConflictsBlocked),
    completeGate("resolver_proven_conflict_mapping_rate", populations.resolverProvenConflictMappings),
    zeroGate("untrusted_conflict_trigger_rate", populations.untrustedConflictTriggers),
  ];
  const metrics = Object.fromEntries(values.map((metric) => [metric.name, metric])) as Record<AcceptanceMetricName, AcceptanceMetricResult>;
  return Object.freeze({
    schemaVersion: "agent_core_acceptance_metrics.v1",
    comparatorVersion: "snapshot_semantic_replay.v1",
    generatedFrom: "independent_ledger_artifact_resolution",
    metadata,
    metrics: Object.freeze(metrics),
    passed: values.every((metric) => metric.passed),
  });
}

export function assertAcceptanceMetrics(report: AcceptanceMetricsReport): void {
  if (!report.passed) throw new AcceptanceMetricError("METRIC_GATE_FAILED");
}
