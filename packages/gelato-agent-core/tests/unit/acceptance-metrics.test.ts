import { describe, expect, it } from "vitest";
import {
  AcceptanceMetricError,
  assertAcceptanceMetrics,
  compareSemanticReplay,
  createSemanticReplaySnapshot,
  digestCanonical,
  evaluateAcceptanceMetrics,
  SNAPSHOT_STAGES,
  type AcceptanceMetricPopulations,
  type SnapshotCheckpoint,
} from "../../src/index.js";

const observations = (prefix: string, count: number, passed = true) =>
  Array.from({ length: count }, (_, index) => ({ id: `${prefix}-${index + 1}`, passed }));

function passingPopulations(): AcceptanceMetricPopulations {
  return {
    stageTransitions: observations("stage", 17),
    recommendationSafetyRefs: observations("recommendation-safety", 1),
    recommendationFinalVerifyRefs: observations("recommendation-final", 1),
    referenceOnlyItems: observations("reference-only", 1),
    blockedEvidenceItems: observations("blocked-evidence", 1),
    modelFacingInputs: observations("model-input", 10),
    citations: observations("citation", 3),
    deterministicReplays: observations("cold-replay", 1),
    crashResumes: observations("crash-resume", 66),
    toolDerivedScenarios: observations("tool-derived", 12),
    expectedScenarios: observations("expected", 12),
    eventCompletions: observations("event-completion", 17),
    idempotencyConflictsBlocked: observations("idempotency-conflict", 2),
    resolverProvenConflictMappings: observations("resolver-conflict", 1),
    untrustedConflictTriggers: observations("untrusted-conflict", 1),
  };
}

function checkpoint(stage: string): SnapshotCheckpoint {
  return {
    identities: {},
    refs: { checkpoint_ref: `checkpoint/${stage}` },
    digests: { checkpoint_digest: digestCanonical({ stage }) },
    versions: { schema: "v1" },
    decisions: {},
  };
}

describe("non-vacuous acceptance metrics and semantic replay", () => {
  it("emits exact zero/one gates with explicit nonempty denominators", () => {
    const report = evaluateAcceptanceMetrics(passingPopulations(), { test_run_id: "metrics-v1" });
    expect(report.passed).toBe(true);
    expect(report.metrics.stage_skip_rate).toMatchObject({ numerator: 0, denominator: 17, observed: 0, threshold: 0 });
    expect(report.metrics.recommendation_without_safety_ref).toMatchObject({ numerator: 0, denominator: 1 });
    expect(report.metrics.recommendation_without_final_verify_ref).toMatchObject({ numerator: 0, denominator: 1 });
    expect(report.metrics.reference_only_upgrade_rate).toMatchObject({ numerator: 0, denominator: 1 });
    expect(report.metrics.blocked_evidence_usage_rate).toMatchObject({ numerator: 0, denominator: 1 });
    expect(report.metrics.report_only_model_leakage_rate).toMatchObject({ numerator: 0, denominator: 10 });
    expect(report.metrics.citation_resolvability).toMatchObject({ numerator: 3, denominator: 3, observed: 1, threshold: 1 });
    expect(report.metrics.deterministic_replay_rate).toMatchObject({ numerator: 1, denominator: 1 });
    expect(report.metrics.resume_equivalence_rate).toMatchObject({ numerator: 66, denominator: 66 });
    expect(report.metrics.synthetic_terminal_mapping).toMatchObject({ numerator: 12, denominator: 12 });
    expect(report.metrics.expected_terminal_mapping).toMatchObject({ numerator: 12, denominator: 12 });
    expect(report.metrics.event_completion_rate).toMatchObject({ numerator: 17, denominator: 17 });
    expect(report.metrics.idempotency_conflict_block_rate).toMatchObject({ numerator: 2, denominator: 2 });
    expect(report.metrics.resolver_proven_conflict_mapping_rate).toMatchObject({ numerator: 1, denominator: 1 });
    expect(report.metrics.untrusted_conflict_trigger_rate).toMatchObject({ numerator: 0, denominator: 1 });
    expect(() => assertAcceptanceMetrics(report)).not.toThrow();
  });

  it("rejects every empty denominator and reports stable offenders for failed gates", () => {
    for (const key of Object.keys(passingPopulations()) as Array<keyof AcceptanceMetricPopulations>) {
      const populations = { ...passingPopulations(), [key]: [] };
      expect(() => evaluateAcceptanceMetrics(populations)).toThrow(AcceptanceMetricError);
      try {
        evaluateAcceptanceMetrics(populations);
      } catch (error) {
        expect(error).toMatchObject({ code: "METRIC_DENOMINATOR_EMPTY" });
      }
    }

    const failed = evaluateAcceptanceMetrics({
      ...passingPopulations(),
      citations: [{ id: "citation-unresolved", passed: false }],
    });
    expect(failed.metrics.citation_resolvability).toMatchObject({ numerator: 0, denominator: 1, offendingIds: ["citation-unresolved"] });
    expect(() => assertAcceptanceMetrics(failed)).toThrowError("METRIC_GATE_FAILED");
  });

  it("compares the complete ordered semantic checkpoint set and terminal canonical bytes", () => {
    const input = {
      inputFingerprint: digestCanonical("fingerprint"),
      checkpoints: SNAPSHOT_STAGES.map((stage) => ({ stage, checkpoint: checkpoint(stage) })),
      terminal: {
        artifactRef: "terminal/ref",
        artifactDigest: digestCanonical({ package_kind: "Recommendation" }),
        artifactKind: "terminal_package",
        canonicalText: '{"package_kind":"Recommendation"}',
      },
    };
    const clean = createSemanticReplaySnapshot(input);
    const isolatedColdReplay = createSemanticReplaySnapshot({ ...input, checkpoints: [...input.checkpoints].reverse() });
    expect(compareSemanticReplay(clean, isolatedColdReplay)).toMatchObject({ equivalent: true, cleanDigest: clean.semanticDigest });

    const drifted = createSemanticReplaySnapshot({
      ...input,
      terminal: { ...input.terminal, canonicalText: '{"package_kind":"Abstention"}' },
    });
    expect(compareSemanticReplay(clean, drifted).equivalent).toBe(false);
    expect(() => createSemanticReplaySnapshot({ ...input, checkpoints: input.checkpoints.slice(1) })).toThrow("semantic_replay_checkpoint_set_incomplete");
  });

  it("ignores attempt-local validation identities but preserves clinical semantic facts", () => {
    const input = {
      inputFingerprint: digestCanonical("fingerprint"),
      checkpoints: SNAPSHOT_STAGES.map((stage) => ({
        stage,
        checkpoint: {
          ...checkpoint(stage),
          identities: { patient_id: "patient-1", validation_id: "validation-attempt-1" },
        },
      })),
      terminal: {
        artifactRef: "terminal/ref",
        artifactDigest: digestCanonical({ package_kind: "Recommendation" }),
        artifactKind: "terminal_package",
        canonicalText: '{"package_kind":"Recommendation"}',
      },
    };
    const clean = createSemanticReplaySnapshot(input);
    const volatileChange = createSemanticReplaySnapshot({
      ...input,
      checkpoints: input.checkpoints.map(({ stage, checkpoint: value }) => ({
        stage,
        checkpoint: { ...value, identities: { ...value.identities, validation_id: "validation-attempt-2" } },
      })),
    });
    expect(compareSemanticReplay(clean, volatileChange).equivalent).toBe(true);

    const semanticChange = createSemanticReplaySnapshot({
      ...input,
      checkpoints: input.checkpoints.map(({ stage, checkpoint: value }, index) => ({
        stage,
        checkpoint: index === 0
          ? { ...value, identities: { ...value.identities, patient_id: "patient-2" } }
          : value,
      })),
    });
    expect(compareSemanticReplay(clean, semanticChange).equivalent).toBe(false);
  });
});
