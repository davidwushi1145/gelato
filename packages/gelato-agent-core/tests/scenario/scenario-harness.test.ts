import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  digestCanonical,
  PostgresArtifactRepository,
  PostgresRunLedger,
  sha256Hex,
  SNAPSHOT_STAGE_CATALOG,
  SNAPSHOT_SUCCESSFUL_OPERATION_ORDER,
  type JsonValue,
} from "../../src/index.js";
import { createIsolatedDatabase, describePostgres } from "../postgres/test-database.js";
import {
  assertScenarioManifest,
  SCENARIO_MANIFESTS,
  SCENARIO_NAMES,
  type ScenarioManifest,
} from "./scenario-manifests.js";
import {
  CANONICAL_PLANNER_CONFLICT_PATH,
  CANONICAL_PLANNER_CONFLICT_REASON,
  runScenario,
} from "./scenario-runner.js";
import { withReferenceGuards } from "./reference-guards.js";
import { evaluateTerminalLineage } from "../../src/runtime/reference-scenario-harness.js";
import { lockCitationRefs } from "../../src/runtime/postgres/postgres-artifact-repository.js";


function rehashManifest(manifest: ScenarioManifest, changes: Partial<Omit<ScenarioManifest, "manifestDigest">>): ScenarioManifest {
  const { manifestDigest: _manifestDigest, ...payload } = manifest;
  const changed = { ...payload, ...changes };
  return Object.freeze({ ...changed, manifestDigest: digestCanonical(changed as unknown as JsonValue) });
}

function runtimeBytes(report: Awaited<ReturnType<typeof runScenario>>): string {
  const value = {
    execution_input_digest: report.executionInputDigest,
    run_id: report.runId,
    outcome: report.outcome,
    run: report.run,
    events: report.events,
    calls: report.calls,
    artifacts: [...report.artifacts]
      .sort((left, right) => left.artifactRef.localeCompare(right.artifactRef))
      .map((artifact) => ({
        ref: artifact.artifactRef,
        ref_lookup_key: artifact.refLookupKey,
        kind: artifact.artifactKind,
        semantic_digest: artifact.semanticDigest,
        binding_digest: artifact.bindingDigest,
        exact_storage_digest: artifact.exactStorageDigest,
        canonical_text: artifact.canonicalText,
        query_projection: artifact.queryProjection,
      })),
    citations: report.citations,
    boundary_inputs: report.boundaryInputs,
    publication: {
      ref: report.run.terminalArtifactRef ?? null,
      digest: report.run.terminalArtifactDigest ?? null,
      kind: report.run.terminalArtifactKind ?? null,
      terminal_canonical_digest: report.terminalCanonicalDigest ?? null,
    },
  };
  return canonicalJson(JSON.parse(JSON.stringify(value)) as JsonValue);
}

describe("reference scenario manifest contract", () => {
  it("freezes, validates, and hashes exactly the approved 12 manifests", () => {
    expect(SCENARIO_MANIFESTS.map((manifest) => manifest.name)).toEqual(SCENARIO_NAMES);
    expect(new Set(SCENARIO_MANIFESTS.map((manifest) => manifest.name))).toHaveLength(12);
    for (const manifest of SCENARIO_MANIFESTS) {
      expect(() => assertScenarioManifest(manifest)).not.toThrow();
      expect(Object.isFrozen(manifest)).toBe(true);
      expect(Object.isFrozen(manifest.identity)).toBe(true);
      expect(Object.isFrozen(manifest.trustedTimes)).toBe(true);
      expect(Object.isFrozen(manifest.policyVersions)).toBe(true);
    }
  });
});

describePostgres("PostgreSQL-backed no-network scenario harness", () => {
  it("composes the production runtime and derives all 12 exact terminals from persisted runs", async () => {
    const database = await createIsolatedDatabase({ max: 8 });
    try {
      const warm = await Promise.all(Array.from({ length: 8 }, () => database.pool.connect()));
      for (const client of warm) client.release();
      const reports = await withReferenceGuards("development", async (guardEvidence) => {
        const guardedReports = [];
        for (const manifest of SCENARIO_MANIFESTS) {
          const observed: string[] = [];
          const report = await runScenario(database.pool, manifest, `attempt-${manifest.name}`, (operation) => observed.push(operation));
          expect(observed).toEqual(report.calls);
          guardedReports.push(report);
        }
        expect(guardEvidence.networkAttempts).toEqual([]);
        expect(guardEvidence.forbiddenFileAttempts).toEqual([]);
        return guardedReports;
      });
      expect(reports).toHaveLength(12);
      for (const [index, report] of reports.entries()) {
        const manifest = SCENARIO_MANIFESTS[index]!;
        expect(report.outcome).toEqual(manifest.expectedTerminal);
        expect(report.events.length).toBeGreaterThan(0);
        expect(report.events.filter((event) => event.transition === "started")).toHaveLength(
          report.events.filter((event) => event.transition !== "started").length,
        );
        expect(report.calls.every((call) => SNAPSHOT_SUCCESSFUL_OPERATION_ORDER.includes(call))).toBe(true);
        expect(new Set(report.calls).size).toBe(report.calls.length);
        expect(report.artifacts.length).toBeGreaterThan(0);
        expect(report.artifacts.some((artifact) => artifact.artifactKind === "package_tool_call")).toBe(true);
        expect(report.artifacts.every((artifact) => !artifact.canonicalText.includes("fixture_signals"))).toBe(true);
        expect(report.boundaryInputs.length).toBeGreaterThan(0);
        expect(report.externalNetworkCalls).toBe(0);
        expect(report.clinicalRecommendationAccuracyClaimed).toBe(false);
        if (report.outcome.kind === "ClinicalTerminal") {
          expect(report.calls).toEqual(SNAPSHOT_SUCCESSFUL_OPERATION_ORDER);
          expect(report.published).toBe(true);
          expect(report.revisionCount).toBe(1);
          expect(report.citations).toHaveLength(2);
          expect(report.resolvableCitationRefs).toEqual(report.citations);
        } else {
          const failedStage = report.outcome.failedStage;
          const failedIndex = SNAPSHOT_STAGE_CATALOG.findIndex((entry) => entry.stage === failedStage);
          const attemptedPrefix = SNAPSHOT_STAGE_CATALOG.slice(0, failedIndex + 1).flatMap((entry) => entry.operations);
          expect(report.calls).toEqual(attemptedPrefix.slice(0, report.calls.length));
          expect(report.calls.some((call) => SNAPSHOT_STAGE_CATALOG[failedIndex]!.operations.includes(call))).toBe(true);
          expect(report.published).toBe(false);
          expect(report.run.terminalArtifactRef).toBeUndefined();
        }
      }
      const conflict = reports.find((report) => report.scenarioName === "guideline_conflict")!;
      expect(conflict.plannerMarkerPath).toBe(CANONICAL_PLANNER_CONFLICT_PATH);
      expect(conflict.plannerReason).toBe(CANONICAL_PLANNER_CONFLICT_REASON);
      expect(conflict.outcome).toEqual({ kind: "ClinicalTerminal", packageKind: "ConflictEvidence" });
    } finally {
      await database.cleanup();
    }
  }, 120_000);

  it("returns a completed cached replay without adding events or fabricated calls", async () => {
    const database = await createIsolatedDatabase();
    try {
      const manifest = SCENARIO_MANIFESTS.find((entry) => entry.name === "replay_same_input")!;
      const first = await runScenario(database.pool, manifest, "attempt-replay-first");
      const second = await runScenario(database.pool, manifest, "attempt-replay-second");
      expect(second.runId).toBe(first.runId);
      expect(second.outcome).toEqual(first.outcome);
      expect(second.terminalCanonicalDigest).toBe(first.terminalCanonicalDigest);
      expect(second.events).toEqual(first.events);
      expect(second.calls).toEqual(first.calls);
      expect(second.run.executionEpoch).toBe(first.run.executionEpoch);
    } finally {
      await database.cleanup();
    }
  }, 30_000);

  it("keeps all runtime identity bytes independent from name and expectedTerminal", async () => {
    const database = await createIsolatedDatabase();
    try {
      const original = SCENARIO_MANIFESTS.find((entry) => entry.name === "structured_allow")!;
      const changed = rehashManifest(original, {
        name: "replay_same_input",
        expectedTerminal: { kind: "ClinicalTerminal" as const, packageKind: "HumanReview" as const },
      });
      expect(() => assertScenarioManifest(changed)).not.toThrow();
      expect(changed.manifestDigest).not.toBe(original.manifestDigest);
      const baseline = await runScenario(database.pool, original, "attempt-identity-independent");
      const adversarial = await runScenario(database.pool, changed, "attempt-identity-independent");
      expect(adversarial.scenarioName).not.toBe(baseline.scenarioName);
      expect(adversarial.manifestDigest).not.toBe(baseline.manifestDigest);
      expect(adversarial.outcome).not.toEqual(changed.expectedTerminal);
      expect(adversarial.calls).toEqual(SNAPSHOT_SUCCESSFUL_OPERATION_ORDER);
      expect(adversarial.executionInputDigest).toBe(baseline.executionInputDigest);
      expect(runtimeBytes(adversarial)).toBe(runtimeBytes(baseline));
    } finally {
      await database.cleanup();
    }
  }, 30_000);

  it("changes runtime facts and downstream bindings only when an explicit execution profile changes", async () => {
    const baselineDatabase = await createIsolatedDatabase();
    const mutatedDatabase = await createIsolatedDatabase();
    try {
      const original = SCENARIO_MANIFESTS.find((entry) => entry.name === "structured_allow")!;
      const changed = rehashManifest(original, { knowledgeFixtureProfile: "missing_biomarker" });
      const [baseline, mutated] = await Promise.all([
        runScenario(baselineDatabase.pool, original, "attempt-profile-sensitive"),
        runScenario(mutatedDatabase.pool, changed, "attempt-profile-sensitive"),
      ]);
      expect(mutated.runId).toBe(baseline.runId);
      expect(mutated.executionInputDigest).not.toBe(baseline.executionInputDigest);
      expect(mutated.outcome).toEqual({ kind: "ClinicalTerminal", packageKind: "NeedMoreInformation" });
      expect(mutated.events.map((event) => event.stageKey)).not.toEqual(baseline.events.map((event) => event.stageKey));
      expect(mutated.boundaryInputs).not.toEqual(baseline.boundaryInputs);
      expect(mutated.terminalCanonicalDigest).not.toBe(baseline.terminalCanonicalDigest);
      expect(runtimeBytes(mutated)).not.toBe(runtimeBytes(baseline));
    } finally {
      await Promise.all([baselineDatabase.cleanup(), mutatedDatabase.cleanup()]);
    }
  }, 30_000);

  it("fails closed at display resolution when persisted dependency lineage diverges", async () => {
    const database = await createIsolatedDatabase();
    try {
      const report = await runScenario(database.pool, SCENARIO_MANIFESTS[0]!, "attempt-publication-lineage");
      expect(report.outcome.kind).toBe("ClinicalTerminal");
      const ledger = new PostgresRunLedger(database.pool, new PostgresArtifactRepository(database.pool));
      await expect(ledger.resolvePublishedTerminal(report.runId)).resolves.toMatchObject({ artifactRef: report.run.terminalArtifactRef });
      await database.pool.query(
        `UPDATE oncoloop_run_events
         SET output_digests = jsonb_set(output_digests, '{current_candidate_digest}', to_jsonb($2::text))
         WHERE run_id = $1 AND stage = 'candidate_revised' AND transition = 'completed'`,
        [report.runId, "0".repeat(64)],
      );
      await expect(ledger.resolvePublishedTerminal(report.runId)).rejects.toMatchObject({ code: "PUBLICATION_INTEGRITY_ERROR" });
    } finally {
      await database.cleanup();
    }
  }, 30_000);

  it("revalidates all persisted lineage after the final durable operation and before atomic publication", async () => {
    const database = await createIsolatedDatabase();
    try {
      let injected = false;
      const report = await runScenario(
        database.pool,
        SCENARIO_MANIFESTS.find((entry) => entry.name === "structured_allow")!,
        "attempt-prepublication-lineage-rewrite",
        undefined,
        undefined,
        async (point) => {
          if (injected || point.stage !== "persisted" || point.point !== "after_durable_output" || point.outputSlot !== "operation_0") return;
          injected = true;
          const artifacts = await database.pool.query<{ artifact_ref: string; query_projection: JsonValue }>(
            "SELECT artifact_ref, query_projection FROM oncoloop_artifacts WHERE artifact_kind IN ('terminal_package', 'candidate_revision')",
          );
          for (const artifact of artifacts.rows) {
            const value = { ...(artifact.query_projection as Record<string, JsonValue>), coherent_prepublication_tamper: true };
            const canonicalText = canonicalJson(value);
            await database.pool.query(
              "UPDATE oncoloop_artifacts SET canonical_text = $2::text, query_projection = $2::text::jsonb, exact_storage_digest = $3 WHERE artifact_ref = $1",
              [artifact.artifact_ref, canonicalText, sha256Hex(canonicalText)],
            );
          }
        },
      );
      expect(injected).toBe(true);
      expect(report.outcome).toMatchObject({ kind: "PipelineFailure", failedStage: "persisted" });
      expect(report.run.executionStatus).not.toBe("completed");
      expect(report.run.terminalArtifactRef).toBeUndefined();
      const publication = await database.pool.query(
        "SELECT terminal_artifact_ref FROM oncoloop_runs WHERE run_id = $1",
        [report.runId],
      );
      expect(publication.rows[0]?.terminal_artifact_ref).toBeNull();
    } finally {
      await database.cleanup();
    }
  }, 30_000);

  it.each(["evidence_payload", "locked_observed_fact"] as const)(
    "atomically rejects a coherent %s clinical-body rewrite before publication",
    async (mode) => {
      const database = await createIsolatedDatabase();
      try {
        let injected = false;
        const report = await runScenario(
          database.pool,
          SCENARIO_MANIFESTS.find((entry) => entry.name === "structured_allow")!,
          `attempt-prepublication-clinical-body-${mode}`,
          undefined,
          undefined,
          async (point) => {
            if (injected || point.stage !== "persisted" || point.point !== "after_durable_output" || point.outputSlot !== "operation_0") return;
            injected = true;
            const kind = mode === "evidence_payload" ? "evidence_bundle" : "locked_snapshot";
            const selected = await database.pool.query<{ artifact_ref: string; query_projection: JsonValue }>(
              "SELECT artifact_ref, query_projection FROM oncoloop_artifacts WHERE artifact_kind = $1",
              [kind],
            );
            const row = selected.rows[0];
            if (row === undefined) throw new Error(`test_${kind}_missing`);
            const value = structuredClone(row.query_projection) as Record<string, any>;
            if (mode === "evidence_payload") {
              const event = value.bundle.canonical.case_events.included[0];
              event.original_event.payload_summary = `${event.original_event.payload_summary} tampered`;
            } else {
              const atom = value.observed_facts[0];
              atom.assertion = `${atom.assertion} tampered`;
              for (const field of ["current_clinical_state", "treatment_history", "current_medications", "risks_and_red_flags", "care_context"]) {
                for (const projection of value[field] ?? []) {
                  if (projection.atom_id === atom.atom_id) projection.assertion = atom.assertion;
                }
              }
            }
            const canonicalText = canonicalJson(value as JsonValue);
            await database.pool.query(
              "UPDATE oncoloop_artifacts SET canonical_text = $2::text, query_projection = ($2::text)::jsonb, exact_storage_digest = $3 WHERE artifact_ref = $1",
              [row.artifact_ref, canonicalText, sha256Hex(canonicalText)],
            );
          },
        );
        expect(injected).toBe(true);
        expect(report.outcome).toMatchObject({ kind: "PipelineFailure", failedStage: "persisted" });
        expect(report.run.executionStatus).not.toBe("completed");
        expect(report.run.terminalArtifactRef).toBeUndefined();
      } finally {
        await database.cleanup();
      }
    },
    30_000,
  );

  it.each(["deleted", "coherently_corrupted"] as const)("atomically rejects a %s terminal citation before publication", async (mode) => {
    const database = await createIsolatedDatabase();
    try {
      let injected = false;
      const report = await runScenario(
        database.pool,
        SCENARIO_MANIFESTS.find((entry) => entry.name === "structured_allow")!,
        `attempt-prepublication-citation-${mode}`,
        undefined,
        undefined,
        async (point) => {
          if (injected || point.stage !== "persisted" || point.point !== "after_durable_output" || point.outputSlot !== "operation_0") return;
          injected = true;
          const selected = await database.pool.query<{ artifact_ref: string }>(
            "SELECT artifact_ref FROM oncoloop_artifacts WHERE artifact_kind = 'citation' ORDER BY artifact_ref LIMIT 1",
          );
          const ref = selected.rows[0]?.artifact_ref;
          if (ref === undefined) throw new Error("test_terminal_citation_missing");
          if (mode === "deleted") {
            await database.pool.query("DELETE FROM oncoloop_stage_artifact_outputs WHERE artifact_ref = $1", [ref]);
            await database.pool.query("DELETE FROM oncoloop_artifacts WHERE artifact_ref = $1", [ref]);
          } else {
            const value = { citation: ref, coherent_tamper: true };
            const canonicalText = canonicalJson(value);
            const semanticDigest = digestCanonical(value);
            await database.pool.query(
              `UPDATE oncoloop_artifacts SET canonical_text = $2::text, query_projection = $2::text::jsonb,
                 exact_storage_digest = $3, semantic_digest = $4 WHERE artifact_ref = $1`,
              [ref, canonicalText, sha256Hex(canonicalText), semanticDigest],
            );
            await database.pool.query(
              "UPDATE oncoloop_stage_artifact_outputs SET expected_digest = $2 WHERE artifact_ref = $1",
              [ref, semanticDigest],
            );
          }
        },
      );
      expect(injected).toBe(true);
      expect(report.outcome).toMatchObject({ kind: "PipelineFailure", failedStage: "persisted" });
      expect(report.run.executionStatus).not.toBe("completed");
      expect(report.run.terminalArtifactRef).toBeUndefined();
    } finally {
      await database.cleanup();
    }
  }, 30_000);

  it("refuses display after a terminal citation is revoked", async () => {
    const database = await createIsolatedDatabase();
    try {
      const report = await runScenario(database.pool, SCENARIO_MANIFESTS.find((entry) => entry.name === "structured_allow")!, "attempt-citation-revocation");
      expect(report.outcome.kind).toBe("ClinicalTerminal");
      const artifacts = new PostgresArtifactRepository(database.pool);
      const ledger = new PostgresRunLedger(database.pool, artifacts);
      const citation = report.artifacts.find((artifact) => artifact.artifactKind === "citation");
      expect(citation).toBeDefined();
      await artifacts.revoke(citation!.artifactRef, citation!.semanticDigest, "test_revoked");
      await expect(ledger.resolvePublishedTerminal(report.runId))
        .rejects.toMatchObject({ code: "PUBLICATION_INTEGRITY_ERROR" });
    } finally {
      await database.cleanup();
    }
  }, 30_000);

  it("gives display a lock-protected moment-in-time result before a concurrently queued revocation", async () => {
    const database = await createIsolatedDatabase();
    try {
      const report = await runScenario(database.pool, SCENARIO_MANIFESTS.find((entry) => entry.name === "structured_allow")!, "attempt-display-revocation-race");
      const artifacts = new PostgresArtifactRepository(database.pool);
      const ledger = new PostgresRunLedger(database.pool, artifacts);
      const citation = report.artifacts.find((artifact) => artifact.artifactKind === "citation")!;
      const blocker = await database.pool.connect();
      await blocker.query("BEGIN");
      await lockCitationRefs(blocker, [citation.artifactRef]);
      try {
        let displayed = false;
        const display = ledger.resolvePublishedTerminal(report.runId).then((terminal) => {
          displayed = true;
          return terminal;
        });
        await new Promise((resolve) => setTimeout(resolve, 75));
        expect(displayed).toBe(false);

        let revoked = false;
        const revocation = artifacts.revoke(citation.artifactRef, citation.semanticDigest, "concurrent_display_revoke")
          .then(() => { revoked = true; });
        await new Promise((resolve) => setTimeout(resolve, 75));
        expect(displayed).toBe(false);
        expect(revoked).toBe(false);

        await blocker.query("COMMIT");
        await expect(display).resolves.toMatchObject({ artifactRef: report.run.terminalArtifactRef });
        await revocation;
        expect(revoked).toBe(true);
        await expect(ledger.resolvePublishedTerminal(report.runId))
          .rejects.toMatchObject({ code: "PUBLICATION_INTEGRITY_ERROR" });
      } finally {
        await blocker.query("ROLLBACK").catch(() => undefined);
        blocker.release();
      }
    } finally {
      await database.cleanup();
    }
  }, 30_000);

  it("resolves concurrent displays within the bounded pool without retaining a client needed by lineage reads", async () => {
    const database = await createIsolatedDatabase({ max: 4 });
    try {
      const report = await runScenario(database.pool, SCENARIO_MANIFESTS.find((entry) => entry.name === "structured_allow")!, "attempt-concurrent-display-pool-bound");
      const ledger = new PostgresRunLedger(database.pool, new PostgresArtifactRepository(database.pool));
      const startedAt = Date.now();
      const displays = await Promise.all(Array.from({ length: 12 }, () => ledger.resolvePublishedTerminal(report.runId)));
      expect(displays.every((terminal) => terminal.artifactRef === report.run.terminalArtifactRef)).toBe(true);
      expect(Date.now() - startedAt).toBeLessThan(5_000);
    } finally {
      await database.cleanup();
    }
  }, 30_000);

  it("fails closed when locked-state or evidence artifact bytes, digests, or event lineage are tampered", async () => {
    const database = await createIsolatedDatabase();
    try {
      const report = await runScenario(database.pool, SCENARIO_MANIFESTS[0]!, "attempt-patient-evidence-lineage");
      expect(report.outcome.kind).toBe("ClinicalTerminal");
      const completed = new Map(report.events.filter((event) => event.transition === "completed").map((event) => [event.stage, event]));
      const output = (stage: string, refKey: string, digestKey: string, role: string) => {
        const event = completed.get(stage);
        if (event === undefined) throw new Error(`test_event_missing:${stage}`);
        return {
          role,
          ref: String((event.outputRefs as Record<string, JsonValue>)[refKey]),
          digest: String((event.outputDigests as Record<string, JsonValue>)[digestKey]),
        };
      };
      const bindings = [
        { role: "terminal_package", ref: report.run.terminalArtifactRef!, digest: report.run.terminalArtifactDigest! },
        output("final_verified", "final_verification_ref", "final_verification_digest", "final_verification"),
        output("candidate_revised", "current_candidate_ref", "current_candidate_digest", "current_candidate"),
        output("safety_reviewed", "safety_review_ref", "safety_review_digest", "safety_review"),
        output("patient_state_locked", "locked_snapshot_ref", "locked_snapshot_digest", "locked_snapshot"),
        output("evidence_bundle_ready", "evidence_bundle_ref", "evidence_bundle_digest", "evidence_bundle"),
      ];
      const artifactRepository = new PostgresArtifactRepository(database.pool);
      const ledger = new PostgresRunLedger(database.pool, artifactRepository);
      const lineageRuntime = { artifactRepository, runLedger: ledger };
      const lockedRef = bindings.find((binding) => binding.role === "locked_snapshot")!.ref;
      const evidenceRef = bindings.find((binding) => binding.role === "evidence_bundle")!.ref;
      const evidenceCanonical = report.artifacts.find((artifact) => artifact.artifactRef === evidenceRef)!.canonicalText;
      const lockedCanonical = report.artifacts.find((artifact) => artifact.artifactRef === lockedRef)!.canonicalText;
      const nativeIdentityArtifacts = ["terminal_package", "final_verification", "candidate_package", "candidate_revision", "safety_review", "safety_feedback"]
        .map((kind) => report.artifacts.find((artifact) => artifact.artifactKind === kind)!)
        .map((artifact) => {
          const original = JSON.parse(artifact.canonicalText) as Record<string, JsonValue>;
          const tampered = artifact.artifactKind === "candidate_revision" || artifact.artifactKind === "candidate_package"
            ? { ...original, candidate_package: { ...(original.candidate_package as Record<string, JsonValue>), coherent_tamper: true } }
            : { ...original, coherent_tamper: true };
          const canonicalText = canonicalJson(tampered as JsonValue);
          return {
            apply: () => database.pool.query(
              "UPDATE oncoloop_artifacts SET canonical_text = $2::text, query_projection = ($2::text)::jsonb, exact_storage_digest = $3 WHERE artifact_ref = $1",
              [artifact.artifactRef, canonicalText, sha256Hex(canonicalText)],
            ),
            restore: () => database.pool.query(
              "UPDATE oncoloop_artifacts SET canonical_text = $2::text, query_projection = ($2::text)::jsonb, exact_storage_digest = $3 WHERE artifact_ref = $1",
              [artifact.artifactRef, artifact.canonicalText, sha256Hex(artifact.canonicalText)],
            ),
          };
        });
      const mutations = [
        ...nativeIdentityArtifacts,
        {
          apply: () => database.pool.query("UPDATE oncoloop_artifacts SET query_projection = jsonb_set(query_projection, '{locked}', 'false'::jsonb) WHERE artifact_ref = $1", [lockedRef]),
          restore: () => database.pool.query("UPDATE oncoloop_artifacts SET query_projection = canonical_text::jsonb WHERE artifact_ref = $1", [lockedRef]),
        },
        {
          apply: () => database.pool.query("UPDATE oncoloop_artifacts SET canonical_text = canonical_text || ' ' WHERE artifact_ref = $1", [evidenceRef]),
          restore: () => database.pool.query("UPDATE oncoloop_artifacts SET canonical_text = $2 WHERE artifact_ref = $1", [evidenceRef, evidenceCanonical]),
        },
        {
          apply: async () => {
            const value = JSON.parse(evidenceCanonical) as Record<string, any>;
            const event = value.bundle.canonical.case_events.included[0];
            event.original_event.payload_summary = `${event.original_event.payload_summary} tampered`;
            const canonicalText = canonicalJson(value as JsonValue);
            await database.pool.query(
              "UPDATE oncoloop_artifacts SET canonical_text = $2::text, query_projection = ($2::text)::jsonb, exact_storage_digest = $3 WHERE artifact_ref = $1",
              [evidenceRef, canonicalText, sha256Hex(canonicalText)],
            );
          },
          restore: () => database.pool.query(
            "UPDATE oncoloop_artifacts SET canonical_text = $2::text, query_projection = ($2::text)::jsonb, exact_storage_digest = $3 WHERE artifact_ref = $1",
            [evidenceRef, evidenceCanonical, sha256Hex(evidenceCanonical)],
          ),
        },
        {
          apply: async () => {
            const value = JSON.parse(lockedCanonical) as Record<string, any>;
            const atom = value.observed_facts[0];
            atom.assertion = `${atom.assertion} tampered`;
            for (const field of ["current_clinical_state", "treatment_history", "current_medications", "risks_and_red_flags", "care_context"]) {
              for (const projection of value[field] ?? []) {
                if (projection.atom_id === atom.atom_id) projection.assertion = atom.assertion;
              }
            }
            const canonicalText = canonicalJson(value as JsonValue);
            await database.pool.query(
              "UPDATE oncoloop_artifacts SET canonical_text = $2::text, query_projection = ($2::text)::jsonb, exact_storage_digest = $3 WHERE artifact_ref = $1",
              [lockedRef, canonicalText, sha256Hex(canonicalText)],
            );
          },
          restore: () => database.pool.query(
            "UPDATE oncoloop_artifacts SET canonical_text = $2::text, query_projection = ($2::text)::jsonb, exact_storage_digest = $3 WHERE artifact_ref = $1",
            [lockedRef, lockedCanonical, sha256Hex(lockedCanonical)],
          ),
        },
        {
          apply: () => database.pool.query("UPDATE oncoloop_artifacts SET semantic_digest = $2 WHERE artifact_ref = $1", [lockedRef, "0".repeat(64)]),
          restore: () => database.pool.query("UPDATE oncoloop_artifacts SET semantic_digest = $2 WHERE artifact_ref = $1", [lockedRef, bindings.find((binding) => binding.role === "locked_snapshot")!.digest]),
        },
        {
          apply: () => database.pool.query("UPDATE oncoloop_run_events SET output_digests = jsonb_set(output_digests, '{evidence_bundle_digest}', to_jsonb($2::text)) WHERE run_id = $1 AND stage = 'evidence_bundle_ready' AND transition = 'completed'", [report.runId, "0".repeat(64)]),
          restore: () => database.pool.query("UPDATE oncoloop_run_events SET output_digests = jsonb_set(output_digests, '{evidence_bundle_digest}', to_jsonb($2::text)) WHERE run_id = $1 AND stage = 'evidence_bundle_ready' AND transition = 'completed'", [report.runId, bindings.find((binding) => binding.role === "evidence_bundle")!.digest]),
        },
      ];
      for (const mutation of mutations) {
        await mutation.apply();
        await expect(ledger.resolvePublishedTerminal(report.runId)).rejects.toMatchObject({ code: "PUBLICATION_INTEGRITY_ERROR" });
        await expect(evaluateTerminalLineage(lineageRuntime, report.runId, bindings)).rejects.toThrow();
        await mutation.restore();
      }
      await expect(ledger.resolvePublishedTerminal(report.runId)).resolves.toMatchObject({ artifactRef: report.run.terminalArtifactRef });
      await expect(evaluateTerminalLineage(lineageRuntime, report.runId, bindings)).resolves.toMatchObject({ terminal_package_ref: report.run.terminalArtifactRef });
    } finally {
      await database.cleanup();
    }
  }, 30_000);
});
