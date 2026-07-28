import { afterEach, expect, it } from "vitest";
import {
  computeSafetyContextDigestV1,
  sha256DigestCanonicalJsonV1,
  type SafetyContextDigestInputV1,
} from "@gelato/schemas";
import {
  canonicalJson,
  digestCanonical,
  PersistenceError,
  PostgresArtifactRepository,
  PostgresRunLedger,
  sha256Hex,
} from "../../src/index.js";
import { createIsolatedDatabase, describePostgres, fingerprint, type IsolatedDatabase } from "./test-database.js";
import { lockCitationRefs } from "../../src/runtime/postgres/postgres-artifact-repository.js";

describePostgres("immutable PostgreSQL artifacts and orphan outputs", () => {
  let database: IsolatedDatabase | undefined;

  afterEach(async () => {
    await database?.cleanup();
    database = undefined;
  });

  it("recomputes safety-context body and binding digests on write and read", async () => {
    database = await createIsolatedDatabase();
    const artifacts = new PostgresArtifactRepository(database.pool);
    const ledger = new PostgresRunLedger(database.pool, artifacts);
    const run = await ledger.startOrResume({
      runId: "run-safety-context-integrity",
      inputFingerprint: fingerprint("run-safety-context-integrity"),
      pipelineVersion: "v1",
      scenarioId: "s1",
      caseId: "c1",
      patientId: "p1",
      landmarkId: "l1",
      objectiveId: "o1",
      initialStage: "safety",
      attemptId: "attempt-safety-context-integrity-1",
    });
    const payload: SafetyContextDigestInputV1 = {
      schema_version: "safety_context.v1",
      context_id: "context-postgres-integrity",
      binding: {
        source_candidate_package_id: "candidate-1",
        source_candidate_package_digest: `sha256:${"1".repeat(64)}`,
        snapshot_digest: `sha256:${"2".repeat(64)}`,
        evidence_bundle_digest: `sha256:${"3".repeat(64)}`,
        planner_context_digest: `sha256:${"4".repeat(64)}`,
        objective_digest: `sha256:${"5".repeat(64)}`,
        treatment_region: "US",
        practice_region: "US",
      },
      as_of: "2026-07-15T00:00:00.000Z",
      expires_at: "2026-07-16T00:00:00.000Z",
    };
    const body = { ...payload, context_digest: computeSafetyContextDigestV1(payload) };
    const artifactRef = `safety_context/${body.context_id}/${body.context_digest.slice(7, 39)}`;
    const semanticDigest = body.context_digest.slice(7);
    const bindingDigest = sha256DigestCanonicalJsonV1(body.binding).slice(7);
    const common = {
      runId: run.runId,
      attemptId: run.currentAttemptId!,
      executionEpoch: run.executionEpoch,
      artifactRef,
      refKind: "opaque",
      artifactKind: "safety_context",
      schemaVersion: body.schema_version,
      semanticDigest,
      bindingDigest,
      canonicalText: canonicalJson(body),
    };

    await expect(artifacts.put({ ...common, semanticDigest: "a".repeat(64) }))
      .rejects.toMatchObject({ code: "ARTIFACT_INTEGRITY_ERROR" } satisfies Partial<PersistenceError>);
    await expect(artifacts.put({ ...common, bindingDigest: "b".repeat(64) }))
      .rejects.toMatchObject({ code: "ARTIFACT_INTEGRITY_ERROR" } satisfies Partial<PersistenceError>);

    await artifacts.put(common);
    await database.pool.query("UPDATE oncoloop_artifacts SET semantic_digest = $2 WHERE artifact_ref = $1", [artifactRef, "c".repeat(64)]);
    await expect(artifacts.requireByRef(artifactRef))
      .rejects.toMatchObject({ code: "ARTIFACT_INTEGRITY_ERROR" } satisfies Partial<PersistenceError>);
    await database.pool.query("UPDATE oncoloop_artifacts SET semantic_digest = $2, binding_digest = $3 WHERE artifact_ref = $1", [artifactRef, semanticDigest, "d".repeat(64)]);
    await expect(artifacts.requireByRef(artifactRef))
      .rejects.toMatchObject({ code: "ARTIFACT_INTEGRITY_ERROR" } satisfies Partial<PersistenceError>);
  });

  it("preserves exact bytes, permits many-to-one provenance, and rejects collisions/tamper", async () => {
    database = await createIsolatedDatabase();
    const artifacts = new PostgresArtifactRepository(database.pool);
    const ledger = new PostgresRunLedger(database.pool, artifacts);
    const run = await ledger.startOrResume({
      runId: "run-artifacts",
      inputFingerprint: fingerprint("run-artifacts"),
      pipelineVersion: "v1",
      scenarioId: "s1",
      caseId: "c1",
      patientId: "p1",
      landmarkId: "l1",
      objectiveId: "o1",
      initialStage: "semantic",
      attemptId: "attempt-artifacts-1",
    });
    const body = { decision: "Recommendation", refs: ["source-1"] };
    const canonicalText = canonicalJson(body);
    const semanticDigest = digestCanonical(body);
    const bindingDigest = fingerprint("binding");
    const common = {
      runId: run.runId,
      attemptId: run.currentAttemptId!,
      executionEpoch: run.executionEpoch,
      artifactRef: `artifact_v1_${semanticDigest}`,
      refKind: "content_addressed",
      artifactKind: "candidate_package",
      schemaVersion: "candidate.v1",
      semanticDigest,
      bindingDigest,
      canonicalText,
      inputBindingDigest: fingerprint("input-binding"),
    };

    const durableCallbacks: string[] = [];
    const first = await artifacts.put({ ...common, originStageKey: "stage-a", outputSlot: "candidate", afterDurableOutput: (slot) => { durableCallbacks.push(slot); } });
    const replay = await artifacts.put({ ...common, originStageKey: "stage-a", outputSlot: "candidate", afterDurableOutput: (slot) => { durableCallbacks.push(slot); } });
    expect(replay.canonicalText).toBe(canonicalText);
    expect(replay.firstCreatedAt).toEqual(first.firstCreatedAt);
    expect(durableCallbacks).toEqual(["candidate", "candidate"]);

    const concurrentRef = `${common.artifactRef}_concurrent`;
    const concurrentInput = { ...common, artifactRef: concurrentRef, originStageKey: undefined, outputSlot: undefined, inputBindingDigest: undefined };
    const concurrent = await Promise.all([
      artifacts.putWithDisposition(concurrentInput),
      artifacts.putWithDisposition(concurrentInput),
    ]);
    expect(concurrent.map((result) => result.status).sort()).toEqual(["created", "replayed"]);
    await artifacts.put({ ...common, originStageKey: "stage-b", outputSlot: "candidate" });
    const links = await database.pool.query<{ artifact_ref: string }>(
      "SELECT artifact_ref FROM oncoloop_stage_artifact_outputs WHERE artifact_ref = $1",
      [common.artifactRef],
    );
    expect(links.rowCount).toBe(2);

    const conflictingBody = canonicalJson({ decision: "Abstention", refs: [] });
    await expect(artifacts.put({
      ...common,
      canonicalText: conflictingBody,
      originStageKey: "stage-c",
      outputSlot: "candidate",
    }))
      .rejects.toMatchObject({ code: "ARTIFACT_INTEGRITY_CONFLICT" } satisfies Partial<PersistenceError>);

    const secondDigest = fingerprint("second-artifact");
    const secondRef = `artifact_v1_${secondDigest}`;
    await expect(artifacts.put({
      ...common,
      artifactRef: secondRef,
      semanticDigest: secondDigest,
      canonicalText: canonicalJson({ decision: "Recommendation", refs: ["source-2"] }),
      originStageKey: "stage-a",
      outputSlot: "candidate",
    })).rejects.toMatchObject({ code: "OUTPUT_SLOT_CONFLICT" } satisfies Partial<PersistenceError>);
    expect(await artifacts.getByRef(secondRef)).toBeUndefined();

    await database.pool.query(
      "UPDATE oncoloop_artifacts SET query_projection = jsonb_set(query_projection, '{decision}', to_jsonb($2::text)) WHERE artifact_ref = $1",
      [common.artifactRef, "Abstention"],
    );
    await expect(artifacts.requireByRef(common.artifactRef))
      .rejects.toMatchObject({ code: "ARTIFACT_INTEGRITY_ERROR" } satisfies Partial<PersistenceError>);
  });

  it("fences stale writers and validates complete or partial orphan adoption", async () => {
    database = await createIsolatedDatabase();
    const artifacts = new PostgresArtifactRepository(database.pool);
    const ledger = new PostgresRunLedger(database.pool, artifacts);
    const firstRun = await ledger.startOrResume({
      runId: "run-orphan",
      inputFingerprint: fingerprint("run-orphan"),
      pipelineVersion: "v1",
      scenarioId: "s1",
      caseId: "c1",
      patientId: "p1",
      landmarkId: "l1",
      objectiveId: "o1",
      initialStage: "safety",
      attemptId: "attempt-orphan-1",
    });
    const body = { review_ref: "safety-1", status: "ok" };
    const artifactInput = {
      runId: firstRun.runId,
      attemptId: firstRun.currentAttemptId!,
      executionEpoch: firstRun.executionEpoch,
      artifactRef: `artifact_v1_${digestCanonical(body)}`,
      refKind: "content_addressed",
      artifactKind: "safety_review",
      schemaVersion: "safety.v1",
      semanticDigest: digestCanonical(body),
      bindingDigest: fingerprint("safety-binding"),
      canonicalText: canonicalJson(body),
      originStageKey: "stage-safety",
      outputSlot: "review",
      inputBindingDigest: fingerprint("safety-input"),
    };
    await artifacts.put(artifactInput);

    const secondRun = await ledger.startOrResume({
      runId: "run-orphan",
      inputFingerprint: fingerprint("run-orphan"),
      pipelineVersion: "v1",
      scenarioId: "s1",
      caseId: "c1",
      patientId: "p1",
      landmarkId: "l1",
      objectiveId: "o1",
      initialStage: "safety",
      attemptId: "attempt-orphan-2",
    });
    await expect(artifacts.put({ ...artifactInput, outputSlot: "feedback" }))
      .rejects.toMatchObject({ code: "STALE_EXECUTION_EPOCH" } satisfies Partial<PersistenceError>);

    let validatorCalls = 0;
    const partial = await artifacts.validateAdoptedOutputs(
      "stage-safety",
      [
        { outputSlot: "feedback", expectedKind: "safety_feedback" },
        { outputSlot: "review", expectedKind: "safety_review", expectedDigest: artifactInput.semanticDigest },
      ],
      (outputs) => {
        validatorCalls += 1;
        expect(outputs.map((output) => output.outputSlot)).toEqual(["review"]);
      },
      {
        allowPartial: true,
        expectedRunId: firstRun.runId,
        expectedInputBindingDigest: artifactInput.inputBindingDigest,
      },
    );
    expect(partial).toHaveLength(1);
    expect(validatorCalls).toBe(1);
    await expect(artifacts.validateAdoptedOutputs(
      "stage-safety",
      [{ outputSlot: "review", expectedKind: "wrong_kind" }],
      () => undefined,
    )).rejects.toMatchObject({ code: "ORPHAN_OUTPUT_INVALID" } satisfies Partial<PersistenceError>);
    await expect(artifacts.validateAdoptedOutputs(
      "stage-safety",
      [
        { outputSlot: "review", expectedKind: "safety_review" },
        { outputSlot: "review", expectedKind: "safety_review" },
      ],
      () => undefined,
      { allowPartial: true },
    )).rejects.toMatchObject({ code: "ORPHAN_OUTPUT_INVALID" } satisfies Partial<PersistenceError>);
    await expect(artifacts.validateAdoptedOutputs(
      "stage-safety",
      [{ outputSlot: "review", expectedKind: "safety_review" }],
      () => undefined,
      { expectedRunId: "run-foreign" },
    )).rejects.toMatchObject({ code: "ORPHAN_OUTPUT_INVALID" } satisfies Partial<PersistenceError>);

    expect(secondRun.executionEpoch).toBe(firstRun.executionEpoch + 1);
    expect(sha256Hex(partial[0]!.artifact.canonicalText)).toBe(partial[0]!.artifact.exactStorageDigest);
  });

  it("serializes revocation behind a citation validation/publication transaction even before a revocation row exists", async () => {
    database = await createIsolatedDatabase();
    const artifacts = new PostgresArtifactRepository(database.pool);
    const ledger = new PostgresRunLedger(database.pool, artifacts);
    const run = await ledger.startOrResume({
      runId: "run-citation-lock",
      inputFingerprint: fingerprint("run-citation-lock"),
      pipelineVersion: "v1",
      scenarioId: "s1",
      caseId: "c1",
      patientId: "p1",
      landmarkId: "l1",
      objectiveId: "o1",
      initialStage: "semantic",
      attemptId: "attempt-citation-lock-1",
    });
    const artifactRef = "citation/concurrent-validation";
    const body = { citation: artifactRef };
    const citation = await artifacts.put({
      runId: run.runId,
      attemptId: run.currentAttemptId!,
      executionEpoch: run.executionEpoch,
      artifactRef,
      refKind: "opaque",
      artifactKind: "citation",
      schemaVersion: "citation.v1",
      semanticDigest: digestCanonical(body),
      bindingDigest: digestCanonical({ ref: artifactRef, kind: "citation" }),
      canonicalText: canonicalJson(body),
    });
    await expect(artifacts.revoke(artifactRef, "f".repeat(64), "wrong_digest"))
      .rejects.toMatchObject({ code: "ARTIFACT_INTEGRITY_CONFLICT" });
    const publication = await database.pool.connect();
    try {
      await publication.query("BEGIN");
      await lockCitationRefs(publication, [artifactRef]);
      expect((await publication.query("SELECT 1 FROM oncoloop_artifact_revocations WHERE artifact_ref = $1", [artifactRef])).rowCount).toBe(0);

      let revoked = false;
      const revocation = artifacts.revoke(artifactRef, citation.semanticDigest, "concurrent_revoke").then(() => { revoked = true; });
      await new Promise((resolve) => setTimeout(resolve, 75));
      expect(revoked).toBe(false);
      expect((await publication.query("SELECT 1 FROM oncoloop_artifact_revocations WHERE artifact_ref = $1", [artifactRef])).rowCount).toBe(0);
      await publication.query("COMMIT");
      await revocation;
      expect(revoked).toBe(true);
    } finally {
      await publication.query("ROLLBACK").catch(() => undefined);
      publication.release();
    }
  });
});
