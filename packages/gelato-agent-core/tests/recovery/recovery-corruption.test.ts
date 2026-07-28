import { expect, it } from "vitest";
import { createIsolatedDatabase, describePostgres } from "../postgres/test-database.js";
import { runRecoveryChild, type RecoveryCase } from "./recovery-matrix-harness.js";
import { executeReferenceScenario, type ReferenceScenarioInput } from "../../src/runtime/reference-scenario-harness.js";
import { canonicalJson, digestCanonical, sha256Hex } from "../../src/index.js";

const corruptions: readonly RecoveryCase[] = [
  { family: "F2", stage: "safety_reviewed", point: "after_durable_output", operationIndex: 0, outputSlot: "safety_feedback" },
  { family: "F2", stage: "terminal_package_built", point: "after_durable_output", operationIndex: 0, outputSlot: "terminal_package" },
];

async function completedOperation(
  database: Awaited<ReturnType<typeof createIsolatedDatabase>>,
  stage: string,
): Promise<{
  runId: string;
  stageKey: string;
  artifactRef: string;
  projection: Record<string, any>;
}> {
  const result = await database.pool.query<{
    run_id: string;
    stage_key: string;
    artifact_ref: string;
    query_projection: Record<string, any>;
  }>(
    `SELECT e.run_id, e.stage_key, o.artifact_ref, a.query_projection
     FROM oncoloop_run_events e
     JOIN oncoloop_stage_artifact_outputs o ON o.origin_stage_key = e.stage_key AND o.output_slot = 'operation_0'
     JOIN oncoloop_artifacts a USING (artifact_ref)
     WHERE e.stage = $1 AND e.transition = 'completed'`,
    [stage],
  );
  expect(result.rowCount).toBe(1);
  const row = result.rows[0]!;
  return { runId: row.run_id, stageKey: row.stage_key, artifactRef: row.artifact_ref, projection: row.query_projection };
}

async function rewritePackageCall(
  database: Awaited<ReturnType<typeof createIsolatedDatabase>>,
  call: Awaited<ReturnType<typeof completedOperation>>,
  projection: Record<string, any>,
  mode: "exact_only" | "semantic_column" | "self_checkpoint",
): Promise<void> {
  const text = canonicalJson(projection);
  const semanticDigest = digestCanonical(projection);
  await database.pool.query(
    `UPDATE oncoloop_artifacts SET canonical_text = $2, query_projection = $3::jsonb,
       exact_storage_digest = $4${mode === "exact_only" ? "" : ", semantic_digest = $5"}
     WHERE artifact_ref = $1`,
    mode === "exact_only"
      ? [call.artifactRef, text, projection, sha256Hex(text)]
      : [call.artifactRef, text, projection, sha256Hex(text), semanticDigest],
  );
  if (mode !== "self_checkpoint") return;
  await database.pool.query(
    `UPDATE oncoloop_stage_artifact_outputs SET expected_digest = $2
     WHERE origin_stage_key = $1 AND output_slot = 'operation_0'`,
    [call.stageKey, semanticDigest],
  );
  await database.pool.query(
    `UPDATE oncoloop_stage_results SET
       safe_outputs = jsonb_set(safe_outputs, '{digests,checkpoint_digest}', to_jsonb($2::text)),
       output_digests = jsonb_set(output_digests, '{checkpoint_digest}', to_jsonb($2::text))
     WHERE stage_key = $1`,
    [call.stageKey, semanticDigest],
  );
  await database.pool.query(
    `UPDATE oncoloop_run_events SET output_digests = jsonb_set(output_digests, '{checkpoint_digest}', to_jsonb($2::text))
     WHERE stage_key = $1 AND transition = 'completed'`,
    [call.stageKey, semanticDigest],
  );
}

describePostgres("actual reference handler orphan validation", () => {
  it.each(corruptions)("rejects a corrupt $stage/$outputSlot durable output before publication", async (fault) => {
    const database = await createIsolatedDatabase();
    try {
      const crashed = await runRecoveryChild(database.schema, `attempt-corrupt-${fault.stage}`, fault);
      expect(crashed.crashed).toBe(true);
      const changed = await database.pool.query(
        `UPDATE oncoloop_stage_artifact_outputs
         SET input_binding_digest = $1
         WHERE output_slot = $2 AND origin_stage_key IN (
           SELECT stage_key FROM oncoloop_run_events WHERE stage = $3 AND transition = 'started'
         )`,
        ["0".repeat(64), fault.outputSlot, fault.stage],
      );
      expect(changed.rowCount).toBe(1);
      await expect(runRecoveryChild(database.schema, `attempt-corrupt-resume-${fault.stage}`))
        .rejects.toThrow(/reference_child_failed|ORPHAN_OUTPUT_INVALID|PUBLICATION_INTEGRITY/);
      const run = await database.pool.query<{ execution_status: string; terminal_artifact_ref: string | null }>(
        "SELECT execution_status, terminal_artifact_ref FROM oncoloop_runs",
      );
      expect(run.rows[0]).toMatchObject({ execution_status: "running", terminal_artifact_ref: null });
    } finally {
      await database.cleanup();
    }
  }, 60_000);

  it.each([
    { stage: "candidate_package_ready", outputSlot: "candidate_package" },
    { stage: "safety_reviewed", outputSlot: "safety_review" },
    { stage: "final_verified", outputSlot: "final_verification" },
    { stage: "terminal_package_built", outputSlot: "terminal_package" },
  ] as const)("rejects coherent $outputSlot substitution when its package call is unchanged", async ({ stage, outputSlot }) => {
    const database = await createIsolatedDatabase({ max: 8 });
    try {
      const alternate: ReferenceScenarioInput = {
        identity: { scenarioId: `alternate-${stage}`, caseId: `alternate-${stage}`, patientId: "alternate-patient", landmarkId: "alternate-landmark", objectiveId: "alternate-objective" },
        regionId: "us-east-reference",
        trustedTime: "2026-07-12T00:00:00.000Z",
        knowledgeAsOf: "2026-07-01T00:00:00.000Z",
        knowledgeFixtureProfile: "complete_structured",
        safetyFixtureProfile: "clear",
        patientStateOverlayRef: `patient_state_overlay/alternate/${stage}`,
        technicalFaultProfile: "none",
        policyVersions: { reference_policy: "v1" },
        attemptId: `attempt-alternate-${stage}`,
      };
      const alternateRun = await executeReferenceScenario(database.pool, alternate);
      expect(alternateRun.outcome.kind).toBe("ClinicalTerminal");
      const fault: RecoveryCase = { family: "F2", stage, point: "after_durable_output", operationIndex: 0, outputSlot: "operation_0" };
      expect((await runRecoveryChild(database.schema, `attempt-substitution-${stage}`, fault)).crashed).toBe(true);
      const target = await database.pool.query<{ run_id: string }>(
        "SELECT run_id FROM oncoloop_runs WHERE scenario_id = 'scenario-recovery-matrix'",
      );
      const targetRunId = target.rows[0]!.run_id;
      const substitute = await database.pool.query<{
        artifact_ref: string; artifact_kind: string; semantic_digest: string; binding_digest: string;
      }>(
        `SELECT a.artifact_ref, a.artifact_kind, a.semantic_digest, a.binding_digest
         FROM oncoloop_stage_artifact_outputs o JOIN oncoloop_artifacts a USING (artifact_ref)
         WHERE o.run_id = $1 AND o.output_slot = $2`,
        [alternateRun.runId, outputSlot],
      );
      expect(substitute.rowCount).toBe(1);
      const replacement = substitute.rows[0]!;
      const changed = await database.pool.query(
        `UPDATE oncoloop_stage_artifact_outputs SET artifact_ref = $3, expected_kind = $4,
           expected_digest = $5, expected_binding_digest = $6
         WHERE run_id = $1 AND output_slot = $2`,
        [targetRunId, outputSlot, replacement.artifact_ref, replacement.artifact_kind, replacement.semantic_digest, replacement.binding_digest],
      );
      expect(changed.rowCount).toBe(1);
      await expect(runRecoveryChild(database.schema, `attempt-substitution-resume-${stage}`))
        .rejects.toThrow(/reference_child_failed|ORPHAN_OUTPUT_INVALID|PUBLICATION_INTEGRITY/);
      const run = await database.pool.query<{ execution_status: string; terminal_artifact_ref: string | null }>(
        "SELECT execution_status, terminal_artifact_ref FROM oncoloop_runs WHERE run_id = $1",
        [targetRunId],
      );
      expect(run.rows[0]).toMatchObject({ execution_status: "running", terminal_artifact_ref: null });
    } finally {
      await database.cleanup();
    }
  }, 90_000);

  it("revalidates a coherently tampered completed Evidence prefix before any PatientState continuation", async () => {
    const database = await createIsolatedDatabase({ max: 8 });
    try {
      const fault: RecoveryCase = {
        family: "F3",
        stage: "evidence_bundle_ready",
        point: "after_stage_finalized",
      };
      expect((await runRecoveryChild(database.schema, "attempt-completed-prefix", fault)).crashed).toBe(true);
      const stage = await database.pool.query<{
        run_id: string;
        stage_key: string;
        input_binding_digest: string;
      }>(
        `SELECT e.run_id, e.stage_key, e.input_binding_digest
         FROM oncoloop_run_events e
         WHERE e.stage = 'evidence_bundle_ready' AND e.transition = 'completed'`,
      );
      const completed = stage.rows[0]!;
      const outputs = await database.pool.query<{
        output_slot: string;
        artifact_ref: string;
        semantic_digest: string;
        query_projection: Record<string, any>;
      }>(
        `SELECT o.output_slot, o.artifact_ref, a.semantic_digest, a.query_projection
         FROM oncoloop_stage_artifact_outputs o
         JOIN oncoloop_artifacts a USING (artifact_ref)
         WHERE o.origin_stage_key = $1 AND o.output_slot IN ('operation_0', 'evidence_bundle')`,
        [completed.stage_key],
      );
      const call = outputs.rows.find((row) => row.output_slot === "operation_0")!;
      const evidence = outputs.rows.find((row) => row.output_slot === "evidence_bundle")!;
      const tamperedEvidenceDigest = "0".repeat(64);
      const tamperedCall = structuredClone(call.query_projection);
      tamperedCall.package_result.details.evidence_bundle_digest = `sha256:${tamperedEvidenceDigest}`;
      tamperedCall.tool_details.evidence_bundle_digest = `sha256:${tamperedEvidenceDigest}`;
      const tamperedCallText = canonicalJson(tamperedCall);
      const tamperedCallDigest = digestCanonical(tamperedCall);
      const tamperedEvidence = {
        ...evidence.query_projection,
        evidence_bundle_digest: `sha256:${tamperedEvidenceDigest}`,
      };
      const tamperedEvidenceText = canonicalJson(tamperedEvidence);
      const client = await database.pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `UPDATE oncoloop_artifacts SET canonical_text = $2, query_projection = $3::jsonb,
             semantic_digest = $4, exact_storage_digest = $5 WHERE artifact_ref = $1`,
          [call.artifact_ref, tamperedCallText, tamperedCall, tamperedCallDigest, sha256Hex(tamperedCallText)],
        );
        await client.query(
          `UPDATE oncoloop_stage_artifact_outputs SET expected_digest = $2
           WHERE origin_stage_key = $1 AND output_slot = 'operation_0'`,
          [completed.stage_key, tamperedCallDigest],
        );
        await client.query(
          `UPDATE oncoloop_stage_results SET
             safe_outputs = jsonb_set(safe_outputs, '{digests,checkpoint_digest}', to_jsonb($2::text)),
             output_digests = jsonb_set(output_digests, '{checkpoint_digest}', to_jsonb($2::text))
           WHERE stage_key = $1`,
          [completed.stage_key, tamperedCallDigest],
        );
        await client.query(
          `UPDATE oncoloop_run_events SET output_digests = jsonb_set(output_digests, '{checkpoint_digest}', to_jsonb($2::text))
           WHERE stage_key = $1 AND transition = 'completed'`,
          [completed.stage_key, tamperedCallDigest],
        );
        await client.query(
          `UPDATE oncoloop_artifacts SET canonical_text = $2, query_projection = $3::jsonb,
             semantic_digest = $4, exact_storage_digest = $5 WHERE artifact_ref = $1`,
          [evidence.artifact_ref, tamperedEvidenceText, tamperedEvidence, tamperedEvidenceDigest, sha256Hex(tamperedEvidenceText)],
        );
        await client.query(
          `UPDATE oncoloop_stage_artifact_outputs SET expected_digest = $2
           WHERE origin_stage_key = $1 AND output_slot = 'evidence_bundle'`,
          [completed.stage_key, tamperedEvidenceDigest],
        );
        await client.query(
          `UPDATE oncoloop_stage_results SET
             safe_outputs = jsonb_set(safe_outputs, '{digests,evidence_bundle_digest}', to_jsonb($2::text)),
             output_digests = jsonb_set(output_digests, '{evidence_bundle_digest}', to_jsonb($2::text))
           WHERE stage_key = $1`,
          [completed.stage_key, tamperedEvidenceDigest],
        );
        await client.query(
          `UPDATE oncoloop_run_events SET output_digests = jsonb_set(output_digests, '{evidence_bundle_digest}', to_jsonb($2::text))
           WHERE stage_key = $1 AND transition = 'completed'`,
          [completed.stage_key, tamperedEvidenceDigest],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }

      await expect(runRecoveryChild(database.schema, "attempt-completed-prefix-resume"))
        .rejects.toThrow(/reference_child_failed|ARTIFACT_INTEGRITY|ORPHAN_OUTPUT_INVALID/);
      const downstream = await database.pool.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM oncoloop_run_events
         WHERE run_id = $1 AND stage LIKE 'patient_state_%' AND transition = 'started'`,
        [completed.run_id],
      );
      expect(downstream.rows[0]!.count).toBe(0);
      const run = await database.pool.query<{ execution_status: string; current_stage: string; terminal_artifact_ref: string | null }>(
        "SELECT execution_status, current_stage, terminal_artifact_ref FROM oncoloop_runs WHERE run_id = $1",
        [completed.run_id],
      );
      expect(run.rows[0]).toMatchObject({
        execution_status: "running",
        current_stage: "patient_state_draft_ready",
        terminal_artifact_ref: null,
      });
    } finally {
      await database.cleanup();
    }
  }, 90_000);

  it.each([
    ["exact_only", "recomputed package-tool semantic identity"],
    ["semantic_column", "immutable output/event digest binding"],
    ["self_checkpoint", "trusted CasePack semantic result binding"],
  ] as const)("rejects completed Semantic ATC call tamper via %s (%s)", async (mode, _gate) => {
    const database = await createIsolatedDatabase({ max: 8 });
    try {
      const fault: RecoveryCase = { family: "F3", stage: "semantic_features_loaded", point: "after_stage_finalized" };
      expect((await runRecoveryChild(database.schema, `attempt-semantic-call-${mode}`, fault)).crashed).toBe(true);
      const call = await completedOperation(database, "semantic_features_loaded");
      const tampered = structuredClone(call.projection);
      const details = tampered.package_result.details;
      expect(details.features.length).toBeGreaterThan(0);
      details.features[0] = {
        ...details.features[0],
        concept_code: "Z99Z",
        vocab_token: "ATC:Z99Z",
      };
      tampered.tool_details = structuredClone(details);
      await rewritePackageCall(database, call, tampered, mode);

      await expect(runRecoveryChild(database.schema, `attempt-semantic-call-resume-${mode}`))
        .rejects.toThrow(/reference_child_failed|ARTIFACT_INTEGRITY|ORPHAN_OUTPUT_INVALID/);
      const downstream = await database.pool.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM oncoloop_run_events
         WHERE run_id = $1 AND stage = 'knowledge_context_issued' AND transition = 'started'`,
        [call.runId],
      );
      expect(downstream.rows[0]!.count).toBe(0);
    } finally {
      await database.cleanup();
    }
  }, 90_000);

  it.each([
    ["exact_only", "recomputed package-tool semantic identity"],
    ["self_checkpoint", "trusted PatientState draft binding"],
  ] as const)("rejects a completed PatientState validation call rebound via %s (%s)", async (mode, _gate) => {
    const database = await createIsolatedDatabase({ max: 8 });
    try {
      const fault: RecoveryCase = { family: "F3", stage: "patient_state_validated", point: "after_stage_finalized" };
      expect((await runRecoveryChild(database.schema, "attempt-patient-call-binding", fault)).crashed).toBe(true);
      const call = await completedOperation(database, "patient_state_validated");
      const tampered = structuredClone(call.projection);
      tampered.operation_input.snapshot = {
        ...tampered.operation_input.snapshot,
        patient_id: `${String(tampered.operation_input.snapshot.patient_id)}-rebound`,
      };
      await rewritePackageCall(database, call, tampered, mode);

      await expect(runRecoveryChild(database.schema, `attempt-patient-call-binding-resume-${mode}`))
        .rejects.toThrow(/reference_child_failed|ARTIFACT_INTEGRITY|ORPHAN_OUTPUT_INVALID/);
      const downstream = await database.pool.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM oncoloop_run_events
         WHERE run_id = $1 AND stage = 'patient_state_locked' AND transition = 'started'`,
        [call.runId],
      );
      expect(downstream.rows[0]!.count).toBe(0);
    } finally {
      await database.cleanup();
    }
  }, 90_000);
});
