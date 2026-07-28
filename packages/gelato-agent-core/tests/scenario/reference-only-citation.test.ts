import { renderKnowledgeCitationV1 } from "@gelato/pi-evidence";
import { FIXTURE_REFERENCE_DATE, makeFixtureFreshness } from "@gelato/pi-knowledge-warehouse";
import { expect, it, vi } from "vitest";
import {
  canonicalJson,
  AutonomousPackageKnowledgeWorkingMemory,
  digestCanonical,
  executeOneSnapshotStage,
  PersistenceError,
  PostgresArtifactRepository,
  PostgresRunLedger,
  runSnapshot,
  sha256Hex,
  SnapshotCrashInjectionError,
  type JsonValue,
} from "../../src/index.js";
import {
  createReferenceSnapshotExecution,
  executeReferenceScenario,
  type ReferenceScenarioEvidence,
  type ReferenceScenarioInput,
  type ReferenceSnapshotExecution,
} from "../../src/runtime/reference-scenario-harness.js";
import { createIsolatedDatabase, describePostgres } from "../postgres/test-database.js";
import { SCENARIO_MANIFESTS } from "./scenario-manifests.js";
import { runScenario, type ScenarioRunReport } from "./scenario-runner.js";

const literatureOnly = SCENARIO_MANIFESTS.find((entry) => entry.name === "literature_only")!;
const structuredAllow = SCENARIO_MANIFESTS.find((entry) => entry.name === "structured_allow")!;

function plainReferenceInput(attemptId: string): ReferenceScenarioInput {
  return {
    identity: {
      scenarioId: "scenario:plain-reference-only",
      caseId: "case:plain-reference-only",
      patientId: "patient:plain-reference-only",
      landmarkId: "landmark:plain-reference-only",
      objectiveId: "objective:plain-reference-only",
    },
    regionId: "us-east-reference",
    trustedTime: "2026-07-12T00:00:00.000Z",
    knowledgeAsOf: "2026-07-01T00:00:00.000Z",
    knowledgeFixtureProfile: "plain_reference_only",
    safetyFixtureProfile: "clear",
    patientStateOverlayRef: "patient_state_overlay/plain-reference-only/v1",
    technicalFaultProfile: "none",
    policyVersions: { reference_policy: "v1" },
    attemptId,
  };
}

function governedFixtureRecoveryInput(attemptId: string): ReferenceScenarioInput {
  return {
    ...plainReferenceInput(attemptId),
    identity: {
      scenarioId: "scenario:governed-fixture-recovery",
      caseId: "case:governed-fixture-recovery",
      patientId: "patient:governed-fixture-recovery",
      landmarkId: "landmark:governed-fixture-recovery",
      objectiveId: "objective:governed-fixture-recovery",
    },
    knowledgeFixtureProfile: "complete_structured",
    patientStateOverlayRef: "patient_state_overlay/governed-fixture-recovery/v1",
  };
}

async function actualStructuredRuleMemory(
  execution: ReferenceSnapshotExecution,
): Promise<ReturnType<AutonomousPackageKnowledgeWorkingMemory["snapshot"]>> {
  const operation = "pi_knowledge_warehouse.query_structured_rule";
  const result = await execution.runtime.tools.require(operation).execute(
    "actual-fixture-query",
    { topic: "egfr", region: "US" },
  );
  expect(result).toMatchObject({
    details: {
      status: "passed",
      items: [expect.objectContaining({
        entry_id: "kw_rule_fixture_001",
        source_id: "source_kw_rule_fixture_001",
        source_type: "structured_rule",
        trust_tier: "local_fixture",
        evidence_role: "can_drive_recommendation",
        representation: "structured",
        validity: "active",
        content: expect.stringContaining("Structured fixture for egfr (US)"),
      })],
    },
  });
  const memory = new AutonomousPackageKnowledgeWorkingMemory();
  memory.observePostHookResult(operation, result as any);
  const snapshot = memory.snapshot();
  expect(snapshot.structured_items).toEqual([
    expect.objectContaining({
      entry_id: "kw_rule_fixture_001",
      source_id: "source_kw_rule_fixture_001",
      content: "Structured fixture for egfr (US)",
    }),
  ]);
  return snapshot;
}

function referenceCitation(report: ReferenceScenarioEvidence | ScenarioRunReport): string {
  const evidence = report.artifacts.find((artifact) => artifact.artifactKind === "evidence_bundle");
  expect(evidence).toBeDefined();
  const row = (evidence!.queryProjection as any).bundle.canonical.knowledge.included
    .find((entry: any) => entry.evidence_role === "reference_only");
  expect(row).toBeDefined();
  expect(() => JSON.parse(row.content)).toThrow();
  return renderKnowledgeCitationV1(row.citation);
}

function packageId(prefix: string, value: string): string {
  return `${prefix}_${digestCanonical({ value }).slice(0, 32)}`;
}

function legacyLiteratureBuildInput(): Record<string, unknown> {
  const fixtureSuffix = packageId("fixture", literatureOnly.identity.caseId);
  const trustedCaseId = packageId("case", literatureOnly.identity.caseId);
  const content = JSON.stringify({
    governed_clinical_claim: {
      claim_id: "claim_literature_only",
      knowledge_source_type: "guideline",
      claim_type: "diagnostic_followup",
      action_payload: {
        kind: "diagnostic_test",
        test_code: "medication_reconciliation_review",
        test_name: "Medication reconciliation review",
        indication: {
          display: "Medication evidence requires reconciliation review",
          source_evidence_refs: [`case_event/ehr_authoritative/case:${trustedCaseId}/e001`],
        },
      },
      applicability_conditions: [],
      exclusion_conditions: [],
      required_predicates: [{ kind: "biomarker_equals", biomarker_code: "ATC_L3", expected_value: "B01A" }],
      region: "US",
      source_version: "v1",
      upstream_evidence_role: "reference_only",
      planner_claim_role: "reference_context",
      allowed_uses: ["context_reference"],
      canonical_citation: `fixture:reference/literature_only/${fixtureSuffix}`,
    },
  });
  return {
    query: "ATC B01A medication planning context",
    structured_items: [{
      entry_id: `reference_literature_only_${fixtureSuffix}`,
      source_id: `reference_source_literature_only_${fixtureSuffix}`,
      content,
      citation: `fixture:reference/literature_only/${fixtureSuffix}`,
      source_type: "structured_rule",
      trust_tier: "curated",
      privacy_class: "public",
      evidence_role: "reference_only",
      representation: "structured",
      region: "US",
      validity: "active",
      freshness: makeFixtureFreshness(FIXTURE_REFERENCE_DATE),
    }],
  };
}

function knowledgeBuildInput(report: ReferenceScenarioEvidence | ScenarioRunReport): Record<string, unknown> {
  const call = report.artifacts.find((artifact) => artifact.artifactKind === "package_tool_call"
    && (artifact.queryProjection as { operation?: string }).operation === "pi_knowledge_warehouse.build_context");
  expect(call).toBeDefined();
  return (call!.queryProjection as { operation_input: Record<string, unknown> }).operation_input;
}

async function corruptNonReferenceKnowledgeContent(
  database: Awaited<ReturnType<typeof createIsolatedDatabase>>,
): Promise<string> {
  const selected = await database.pool.query<{ artifact_ref: string; query_projection: JsonValue }>(
    "SELECT artifact_ref, query_projection FROM oncoloop_artifacts WHERE artifact_kind = 'evidence_bundle' ORDER BY first_created_at DESC LIMIT 1",
  );
  const artifact = selected.rows[0];
  if (artifact === undefined) throw new Error("test_evidence_bundle_missing");
  const projection = structuredClone(artifact.query_projection) as Record<string, any>;
  const row = projection.bundle.canonical.knowledge.included.find(
    (entry: Record<string, unknown>) => entry.evidence_role !== "reference_only",
  );
  if (row === undefined) throw new Error("test_non_reference_knowledge_missing");
  const fallbackCitation = renderKnowledgeCitationV1(row.citation);
  row.content = "malformed governed content with a valid structured fallback citation";
  const canonicalText = canonicalJson(projection as JsonValue);
  await database.pool.query(
    `UPDATE oncoloop_artifacts
     SET canonical_text = $2::text, query_projection = ($2::text)::jsonb, exact_storage_digest = $3
     WHERE artifact_ref = $1`,
    [artifact.artifact_ref, canonicalText, sha256Hex(canonicalText)],
  );
  return fallbackCitation;
}

function causeMessage(error: unknown): string | undefined {
  return (error as { cause?: { message?: string } } | undefined)?.cause?.message;
}

describePostgres("reference-only Knowledge citation persistence and publication", () => {
  it("preserves the exact legacy literature-only governed input and digest", async () => {
    const database = await createIsolatedDatabase();
    try {
      const report = await runScenario(database.pool, literatureOnly, "attempt-literature-legacy-lock");
      const expected = legacyLiteratureBuildInput();
      const actual = knowledgeBuildInput(report);
      expect(actual).toEqual(expected);
      expect(digestCanonical(actual as JsonValue)).toBe(digestCanonical(expected as JsonValue));
      const claim = JSON.parse((actual.structured_items as Array<{ content: string }>)[0]!.content)
        .governed_clinical_claim;
      expect(claim).toMatchObject({
        upstream_evidence_role: "reference_only",
        planner_claim_role: "reference_context",
        allowed_uses: ["context_reference"],
      });
    } finally {
      await database.cleanup();
    }
  }, 30_000);

  it("persists plain reference prose and accepts it during PostgreSQL commit and terminal resolution", async () => {
    const database = await createIsolatedDatabase();
    try {
      const report = await executeReferenceScenario(database.pool, plainReferenceInput("attempt-plain-reference-publication"));
      const citation = referenceCitation(report);
      expect(report.outcome).toMatchObject({ kind: "ClinicalTerminal" });
      expect(report.citations).toHaveLength(2);
      expect(report.citations).toEqual([...new Set(report.citations)].sort());
      expect(report.citations).toContain(citation);
      expect(report.artifacts).toContainEqual(expect.objectContaining({
        artifactRef: citation,
        artifactKind: "citation",
        semanticDigest: digestCanonical({ citation }),
        queryProjection: { citation },
      }));

      const ledger = new PostgresRunLedger(database.pool, new PostgresArtifactRepository(database.pool));
      await expect(ledger.resolvePublishedTerminal(report.runId)).resolves.toMatchObject({
        artifactRef: report.run.terminalArtifactRef,
        semanticDigest: report.run.terminalArtifactDigest,
      });
    } finally {
      await database.cleanup();
    }
  }, 30_000);

  it("rehydrates plain reference citation lineage after a durable-output crash", async () => {
    const database = await createIsolatedDatabase();
    try {
      let injected = false;
      await expect(executeReferenceScenario(
        database.pool,
        plainReferenceInput("attempt-plain-reference-crash"),
        (point) => {
          if (injected || point.stage !== "evidence_bundle_ready" || point.point !== "after_durable_output"
            || point.outputSlot !== "citation_1") return;
          injected = true;
          throw new Error("simulated_plain_reference_process_loss");
        },
      )).rejects.toBeInstanceOf(SnapshotCrashInjectionError);
      expect(injected).toBe(true);

      const recovered = await executeReferenceScenario(
        database.pool,
        plainReferenceInput("attempt-plain-reference-recovered"),
      );
      const citation = referenceCitation(recovered);
      expect(recovered.outcome).toMatchObject({ kind: "ClinicalTerminal" });
      expect(recovered.citations).toContain(citation);
      expect(recovered.run.executionEpoch).toBe(2);
    } finally {
      await database.cleanup();
    }
  }, 30_000);

  it("persists and cold-recovers one actual governed fixture citation through Evidence", async () => {
    const database = await createIsolatedDatabase();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FIXTURE_REFERENCE_DATE);
    const fixtureCitation = "fixture:source_kw_rule_fixture_001/kw_rule_fixture_001";
    try {
      let injected = false;
      const first = await createReferenceSnapshotExecution(
        database.pool,
        governedFixtureRecoveryInput("attempt-governed-fixture-crash"),
        (point) => {
          if (injected || point.stage !== "evidence_bundle_ready" || point.point !== "after_durable_output"
            || point.outputSlot !== "operation_0") return;
          injected = true;
          throw new Error("simulated_governed_fixture_process_loss");
        },
      );
      const firstMemory = await actualStructuredRuleMemory(first);
      await expect(first.withTrustedKnowledgeBuildContext(
        firstMemory,
        () => runSnapshot(first.spec, first.snapshotOptions),
      )).rejects.toBeInstanceOf(SnapshotCrashInjectionError);
      expect(injected).toBe(true);

      const contextCalls = await database.pool.query<{ query_projection: Record<string, any> }>(
        "SELECT query_projection FROM oncoloop_artifacts WHERE artifact_kind = 'package_tool_call' AND query_projection->>'operation' = 'pi_knowledge_warehouse.build_context'",
      );
      expect(contextCalls.rows[0]?.query_projection.operation_input.structured_items).toEqual(
        expect.arrayContaining([expect.objectContaining({ entry_id: "kw_rule_fixture_001" })]),
      );
      const evidenceBundles = await database.pool.query<{ query_projection: Record<string, any> }>(
        "SELECT query_projection FROM oncoloop_artifacts WHERE artifact_kind = 'evidence_bundle'",
      );
      const fixtureRow = evidenceBundles.rows[0]?.query_projection.bundle.canonical.knowledge.included
        .find((row: Record<string, unknown>) => row.entry_id === "kw_rule_fixture_001");
      expect(fixtureRow).toMatchObject({
        entry_id: "kw_rule_fixture_001",
        source_id: "source_kw_rule_fixture_001",
        source_type: "structured_rule",
        trust_tier: "local_fixture",
        evidence_role: "can_drive_recommendation",
        representation: "structured",
        validity: "active",
        citation: {
          kind: "governed_fixture",
          fixture_id: "source_kw_rule_fixture_001",
          entry_id: "kw_rule_fixture_001",
          fixture_version: "v1",
        },
        content: "Structured fixture for egfr (US)",
      });

      const persisted = await database.pool.query<{ artifact_ref: string; semantic_digest: string; query_projection: JsonValue }>(
        "SELECT artifact_ref, semantic_digest, query_projection FROM oncoloop_artifacts WHERE artifact_kind = 'citation' ORDER BY artifact_ref",
      );
      expect(persisted.rows).toContainEqual(expect.objectContaining({
        artifact_ref: fixtureCitation,
        semantic_digest: digestCanonical({ citation: fixtureCitation }),
        query_projection: { citation: fixtureCitation },
      }));

      const recovered = await createReferenceSnapshotExecution(
        database.pool,
        governedFixtureRecoveryInput("attempt-governed-fixture-recovered"),
      );
      const recoveredMemory = await actualStructuredRuleMemory(recovered);
      const recoveredStage = await recovered.withTrustedKnowledgeBuildContext(
        recoveredMemory,
        () => executeOneSnapshotStage(recovered.spec, "evidence_bundle_ready", recovered.snapshotOptions),
      );
      expect(recoveredStage).toMatchObject({
        requestedStage: "evidence_bundle_ready",
        executedStages: ["evidence_bundle_ready"],
      });
      const run = await recovered.runtime.runLedger.getRun(recovered.runId);
      expect(run).toMatchObject({ executionStatus: "running", currentStage: "patient_state_draft_ready", executionEpoch: 2 });
    } finally {
      await database.cleanup();
      vi.useRealTimers();
    }
  }, 30_000);

  it("fails persistence closed instead of falling back to a structured citation", async () => {
    const database = await createIsolatedDatabase();
    try {
      let injected = false;
      let fallbackCitation = "";
      const report = await runScenario(
        database.pool,
        structuredAllow,
        "attempt-malformed-persistence",
        undefined,
        undefined,
        async (point) => {
          if (injected || point.stage !== "evidence_bundle_ready" || point.point !== "after_durable_output"
            || point.outputSlot !== "evidence_bundle") return;
          injected = true;
          fallbackCitation = await corruptNonReferenceKnowledgeContent(database);
        },
      );
      expect(injected).toBe(true);
      expect(report.outcome).toEqual({
        kind: "PipelineFailure",
        status: "failed",
        failedStage: "evidence_bundle_ready",
        errorCode: "STAGE_EXECUTION_ERROR",
      });
      expect(report.citations).not.toContain(fallbackCitation);
      expect(report.artifacts.filter((artifact) => artifact.artifactKind === "citation")).toEqual([]);
    } finally {
      await database.cleanup();
    }
  }, 30_000);

  it("fails recovered evidence lineage with the stable recovery helper path", async () => {
    const database = await createIsolatedDatabase();
    try {
      let injected = false;
      await expect(runScenario(
        database.pool,
        structuredAllow,
        "attempt-malformed-recovery-crash",
        undefined,
        undefined,
        async (point) => {
          if (injected || point.stage !== "evidence_bundle_ready" || point.point !== "after_durable_output"
            || point.outputSlot !== "evidence_bundle") return;
          injected = true;
          await corruptNonReferenceKnowledgeContent(database);
          throw new Error("simulated_malformed_recovery_process_loss");
        },
      )).rejects.toBeInstanceOf(SnapshotCrashInjectionError);
      const error = await runScenario(
        database.pool,
        structuredAllow,
        "attempt-malformed-recovery-resume",
      ).catch((caught) => caught);
      expect(error).toBeInstanceOf(PersistenceError);
      expect(error).toMatchObject({ code: "ORPHAN_OUTPUT_INVALID" });
      expect(causeMessage(error)).toBe("reference_recovered_knowledge_governed_content_invalid");
    } finally {
      await database.cleanup();
    }
  }, 30_000);

  it("uses the strict helper before PostgreSQL publication commit", async () => {
    const database = await createIsolatedDatabase();
    try {
      await expect(runScenario(
        database.pool,
        structuredAllow,
        "attempt-malformed-publication-crash",
        undefined,
        undefined,
        (point) => {
          if (point.stage === "persisted" && point.point === "after_durable_output" && point.outputSlot === "operation_0") {
            throw new Error("simulated_prepublication_process_loss");
          }
        },
      )).rejects.toBeInstanceOf(SnapshotCrashInjectionError);
      await corruptNonReferenceKnowledgeContent(database);
      const artifacts = new PostgresArtifactRepository(database.pool);
      const ledger = new PostgresRunLedger(database.pool, artifacts);
      const runId = (await database.pool.query<{ run_id: string }>("SELECT run_id FROM oncoloop_runs LIMIT 1"))
        .rows[0]?.run_id;
      const run = runId === undefined ? undefined : await ledger.getRun(runId);
      if (run === undefined) throw new Error("test_publication_run_missing");
      const events = await ledger.listEvents(run.runId);
      const started = events.find((event) => event.stage === "persisted" && event.transition === "started");
      const terminal = events.find((event) => event.stage === "terminal_package_built" && event.transition === "completed");
      if (started?.stageKey === undefined || started.inputBindingDigest === undefined || started.operationInputDigest === undefined
        || run.currentAttemptId === undefined || terminal === undefined) throw new Error("test_publication_lineage_missing");
      const terminalRef = (terminal.outputRefs as Record<string, string>).terminal_package_ref;
      const terminalDigest = (terminal.outputDigests as Record<string, string>).terminal_package_digest;
      const error = await ledger.finalizeStage({
        runId: run.runId,
        attemptId: run.currentAttemptId,
        executionEpoch: run.executionEpoch,
        stageKey: started.stageKey,
        stage: "persisted",
        inputFingerprint: run.inputFingerprint,
        inputBindingDigest: started.inputBindingDigest,
        operationInputDigest: started.operationInputDigest,
        technicalStatus: "completed",
        publication: {
          artifactRef: terminalRef,
          artifactDigest: terminalDigest,
          artifactKind: "terminal_package",
        },
      }).catch((caught) => caught);
      expect(error).toBeInstanceOf(PersistenceError);
      expect(error).toMatchObject({ code: "PUBLICATION_INTEGRITY_ERROR" });
      expect(causeMessage(error)).toBe("publication_evidence_knowledge_governed_content_invalid");
    } finally {
      await database.cleanup();
    }
  }, 30_000);

  it("uses the strict helper during PostgreSQL terminal resolution", async () => {
    const database = await createIsolatedDatabase();
    try {
      const report = await runScenario(database.pool, structuredAllow, "attempt-malformed-terminal-resolution");
      await corruptNonReferenceKnowledgeContent(database);
      const ledger = new PostgresRunLedger(database.pool, new PostgresArtifactRepository(database.pool));
      const error = await ledger.resolvePublishedTerminal(report.runId).catch((caught) => caught);
      expect(error).toBeInstanceOf(PersistenceError);
      expect(error).toMatchObject({ code: "PUBLICATION_INTEGRITY_ERROR" });
      expect(causeMessage(error)).toBe("publication_evidence_knowledge_governed_content_invalid");
    } finally {
      await database.cleanup();
    }
  }, 30_000);
});
