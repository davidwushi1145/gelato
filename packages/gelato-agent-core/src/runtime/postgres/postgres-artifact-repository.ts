import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  canonicalJson,
  parseAndVerifyCanonicalJson,
  sha256Hex,
  type JsonValue,
} from "../canonical-identity.js";
import { PersistenceError, asPersistenceError } from "../errors.js";
import { assertArtifactSemanticIdentity } from "../artifact-identity.js";
import type {
  AdoptedOutputValidator,
  AdoptOutputDeclaration,
  ExecutionOwnership,
  ImmutableArtifact,
  PutArtifactInput,
  StageArtifactOutput,
} from "../artifact-store.js";

interface ArtifactRow extends QueryResultRow {
  artifact_ref: string;
  ref_lookup_key: string;
  ref_kind: string;
  artifact_kind: string;
  schema_version: string;
  semantic_digest: string;
  binding_digest: string;
  exact_storage_digest: string;
  canonical_text: string;
  query_projection: JsonValue;
  first_created_at: Date;
}

interface OutputRow extends QueryResultRow {
  origin_stage_key: string;
  output_slot: string;
  run_id: string;
  attempt_id: string;
  artifact_ref: string;
  expected_kind: string;
  expected_digest: string;
  expected_binding_digest: string;
  input_binding_digest: string;
  execution_epoch: string | number;
  created_at: Date;
}

const artifactColumns = `
  artifact_ref, ref_lookup_key, ref_kind, artifact_kind, schema_version,
  semantic_digest, binding_digest, exact_storage_digest, canonical_text,
  query_projection, first_created_at
`;

function assertDigest(value: string): void {
  if (!/^[0-9a-f]{64}$/.test(value)) throw new PersistenceError("INVALID_ARGUMENT");
}

function assertNonempty(...values: string[]): void {
  if (values.some((value) => value.length === 0)) throw new PersistenceError("INVALID_ARGUMENT");
}

/** Serializes citation publication/display decisions with revocation even when
 * no revocation row exists yet. Transaction-scoped advisory locks are ordered
 * by artifact ref so multi-citation terminals cannot deadlock one another. */
export async function lockCitationRefs(client: PoolClient, artifactRefs: readonly string[]): Promise<void> {
  for (const artifactRef of [...new Set(artifactRefs)].sort()) {
    assertNonempty(artifactRef);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [artifactRef]);
  }
}

function mapAndVerifyArtifact(row: ArtifactRow): ImmutableArtifact {
  const projectionText = canonicalJson(row.query_projection);
  parseAndVerifyCanonicalJson(row.canonical_text);
  if (
    !(row.first_created_at instanceof Date)
    || Number.isNaN(row.first_created_at.getTime())
    || projectionText !== row.canonical_text
    || sha256Hex(row.canonical_text) !== row.exact_storage_digest
    || sha256Hex(row.artifact_ref) !== row.ref_lookup_key
  ) {
    throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
  }
  assertArtifactSemanticIdentity(row.artifact_kind, row.query_projection, row.semantic_digest, row.binding_digest);
  return {
    artifactRef: row.artifact_ref,
    refLookupKey: row.ref_lookup_key,
    refKind: row.ref_kind,
    artifactKind: row.artifact_kind,
    schemaVersion: row.schema_version,
    semanticDigest: row.semantic_digest,
    bindingDigest: row.binding_digest,
    exactStorageDigest: row.exact_storage_digest,
    canonicalText: row.canonical_text,
    queryProjection: row.query_projection,
    firstCreatedAt: row.first_created_at,
  };
}

function artifactsEqual(actual: ImmutableArtifact, expected: Omit<ImmutableArtifact, "firstCreatedAt">): boolean {
  return actual.artifactRef === expected.artifactRef
    && actual.refLookupKey === expected.refLookupKey
    && actual.refKind === expected.refKind
    && actual.artifactKind === expected.artifactKind
    && actual.schemaVersion === expected.schemaVersion
    && actual.semanticDigest === expected.semanticDigest
    && actual.bindingDigest === expected.bindingDigest
    && actual.exactStorageDigest === expected.exactStorageDigest
    && actual.canonicalText === expected.canonicalText
    && canonicalJson(actual.queryProjection) === canonicalJson(expected.queryProjection);
}

function mapAndVerifyOutputs(rows: readonly (OutputRow & ArtifactRow)[]): readonly StageArtifactOutput[] {
  return rows.map((row) => {
    const artifact = mapAndVerifyArtifact(row);
    if (artifact.artifactKind !== row.expected_kind
      || artifact.semanticDigest !== row.expected_digest
      || artifact.bindingDigest !== row.expected_binding_digest) {
      throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
    }
    return {
      originStageKey: row.origin_stage_key,
      outputSlot: row.output_slot,
      runId: row.run_id,
      attemptId: row.attempt_id,
      artifactRef: row.artifact_ref,
      expectedKind: row.expected_kind,
      expectedDigest: row.expected_digest,
      expectedBindingDigest: row.expected_binding_digest,
      inputBindingDigest: row.input_binding_digest,
      executionEpoch: Number(row.execution_epoch),
      createdAt: row.created_at,
      artifact,
    };
  });
}

async function assertOwnership(client: PoolClient, ownership: ExecutionOwnership): Promise<void> {
  const result = await client.query<{ execution_epoch: string | number; current_attempt_id: string | null }>(
    "SELECT execution_epoch, current_attempt_id FROM oncoloop_runs WHERE run_id = $1 FOR UPDATE",
    [ownership.runId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new PersistenceError("RUN_NOT_FOUND");
  if (Number(row.execution_epoch) !== ownership.executionEpoch || row.current_attempt_id !== ownership.attemptId) {
    throw new PersistenceError("STALE_EXECUTION_EPOCH");
  }
}

export class PostgresArtifactRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  async put(input: PutArtifactInput): Promise<ImmutableArtifact> {
    return (await this.putWithDisposition(input)).artifact;
  }

  async putWithDisposition(input: PutArtifactInput): Promise<{
    readonly artifact: ImmutableArtifact;
    readonly status: "created" | "replayed";
  }> {
    assertNonempty(input.artifactRef, input.refKind, input.artifactKind, input.schemaVersion, input.runId, input.attemptId);
    assertDigest(input.semanticDigest);
    assertDigest(input.bindingDigest);
    if ((input.originStageKey === undefined) !== (input.outputSlot === undefined)
      || (input.originStageKey === undefined) !== (input.inputBindingDigest === undefined)) {
      throw new PersistenceError("INVALID_ARGUMENT");
    }
    if (input.inputBindingDigest !== undefined) assertDigest(input.inputBindingDigest);
    const parsed = parseAndVerifyCanonicalJson(input.canonicalText);
    const queryProjection = input.queryProjection ?? parsed;
    if (canonicalJson(queryProjection) !== input.canonicalText) throw new PersistenceError("INVALID_ARGUMENT");
    assertArtifactSemanticIdentity(input.artifactKind, queryProjection, input.semanticDigest, input.bindingDigest);
    const expected: Omit<ImmutableArtifact, "firstCreatedAt"> = {
      artifactRef: input.artifactRef,
      refLookupKey: input.refLookupKey ?? sha256Hex(input.artifactRef),
      refKind: input.refKind,
      artifactKind: input.artifactKind,
      schemaVersion: input.schemaVersion,
      semanticDigest: input.semanticDigest,
      bindingDigest: input.bindingDigest,
      exactStorageDigest: sha256Hex(input.canonicalText),
      canonicalText: input.canonicalText,
      queryProjection,
    };
    if (expected.refLookupKey !== sha256Hex(input.artifactRef)) throw new PersistenceError("INVALID_ARGUMENT");
    if (input.outputSlot !== undefined) await input.beforeDurableOutput?.(input.outputSlot);

    const client = await this.pool.connect().catch((error: unknown) => {
      throw asPersistenceError(error);
    });
    let persisted: ImmutableArtifact | undefined;
    let created = false;
    try {
      await client.query("BEGIN");
      await assertOwnership(client, input);
      const insertResult = await client.query<{ artifact_ref: string }>(
        `INSERT INTO oncoloop_artifacts (
          artifact_ref, ref_lookup_key, ref_kind, artifact_kind, schema_version,
          semantic_digest, binding_digest, exact_storage_digest, canonical_text, query_projection
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
        ON CONFLICT (artifact_ref) DO NOTHING
        RETURNING artifact_ref`,
        [
          expected.artifactRef,
          expected.refLookupKey,
          expected.refKind,
          expected.artifactKind,
          expected.schemaVersion,
          expected.semanticDigest,
          expected.bindingDigest,
          expected.exactStorageDigest,
          expected.canonicalText,
          expected.canonicalText,
        ],
      );
      created = insertResult.rows[0] !== undefined;
      const artifactResult = await client.query<ArtifactRow>(
        `SELECT ${artifactColumns} FROM oncoloop_artifacts WHERE artifact_ref = $1 FOR SHARE`,
        [input.artifactRef],
      );
      const artifactRow = artifactResult.rows[0];
      if (artifactRow === undefined) throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
      const artifact = mapAndVerifyArtifact(artifactRow);
      if (!artifactsEqual(artifact, expected)) throw new PersistenceError("ARTIFACT_INTEGRITY_CONFLICT");

      if (input.originStageKey !== undefined && input.outputSlot !== undefined && input.inputBindingDigest !== undefined) {
        await client.query(
          `INSERT INTO oncoloop_stage_artifact_outputs (
            origin_stage_key, output_slot, run_id, attempt_id, artifact_ref,
            expected_kind, expected_digest, expected_binding_digest, input_binding_digest, execution_epoch
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
          ON CONFLICT (origin_stage_key, output_slot) DO NOTHING`,
          [
            input.originStageKey,
            input.outputSlot,
            input.runId,
            input.attemptId,
            input.artifactRef,
            input.artifactKind,
            input.semanticDigest,
            input.bindingDigest,
            input.inputBindingDigest,
            input.executionEpoch,
          ],
        );
        const outputResult = await client.query<OutputRow>(
          "SELECT * FROM oncoloop_stage_artifact_outputs WHERE origin_stage_key = $1 AND output_slot = $2 FOR SHARE",
          [input.originStageKey, input.outputSlot],
        );
        const output = outputResult.rows[0];
        if (output === undefined
          || output.run_id !== input.runId
          || output.artifact_ref !== input.artifactRef
          || output.expected_kind !== input.artifactKind
          || output.expected_digest !== input.semanticDigest
          || output.expected_binding_digest !== input.bindingDigest
          || output.input_binding_digest !== input.inputBindingDigest) {
          throw new PersistenceError("OUTPUT_SLOT_CONFLICT");
        }
      }
      await client.query("COMMIT");
      persisted = artifact;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw asPersistenceError(error);
    } finally {
      client.release();
    }
    if (persisted === undefined) throw new PersistenceError("TRANSACTION_FAILED");
    if (input.outputSlot !== undefined) await input.afterDurableOutput?.(input.outputSlot);
    return { artifact: persisted, status: created ? "created" : "replayed" };
  }

  async getByRef(artifactRef: string): Promise<ImmutableArtifact | undefined> {
    try {
      const result = await this.pool.query<ArtifactRow>(
        `SELECT ${artifactColumns} FROM oncoloop_artifacts WHERE artifact_ref = $1`,
        [artifactRef],
      );
      const row = result.rows[0];
      return row === undefined ? undefined : mapAndVerifyArtifact(row);
    } catch (error) {
      throw asPersistenceError(error, "ARTIFACT_INTEGRITY_ERROR");
    }
  }

  async requireByRef(artifactRef: string): Promise<ImmutableArtifact> {
    const artifact = await this.getByRef(artifactRef);
    if (artifact === undefined) throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
    return artifact;
  }

  /** Internal transaction-scoped read used by the publication gate so it
   * cannot exhaust the pool while retaining advisory/row locks. */
  async requireByRefWithClient(client: PoolClient, artifactRef: string): Promise<ImmutableArtifact> {
    try {
      const result = await client.query<ArtifactRow>(
        `SELECT ${artifactColumns} FROM oncoloop_artifacts WHERE artifact_ref = $1`,
        [artifactRef],
      );
      const row = result.rows[0];
      if (row === undefined) throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
      return mapAndVerifyArtifact(row);
    } catch (error) {
      throw asPersistenceError(error, "ARTIFACT_INTEGRITY_ERROR");
    }
  }

  async listStageOutputs(originStageKey: string): Promise<readonly StageArtifactOutput[]> {
    try {
      const result = await this.pool.query<OutputRow & ArtifactRow>(
        `SELECT o.*, ${artifactColumns.split(",").map((column) => `a.${column.trim()}`).join(", ")}
         FROM oncoloop_stage_artifact_outputs o
         JOIN oncoloop_artifacts a ON a.artifact_ref = o.artifact_ref
         WHERE o.origin_stage_key = $1
         ORDER BY o.output_slot`,
        [originStageKey],
      );
      return mapAndVerifyOutputs(result.rows);
    } catch (error) {
      throw asPersistenceError(error, "ARTIFACT_INTEGRITY_ERROR");
    }
  }

  async listStageOutputsWithClient(client: PoolClient, originStageKey: string): Promise<readonly StageArtifactOutput[]> {
    try {
      const result = await client.query<OutputRow & ArtifactRow>(
        `SELECT o.*, ${artifactColumns.split(",").map((column) => `a.${column.trim()}`).join(", ")}
         FROM oncoloop_stage_artifact_outputs o
         JOIN oncoloop_artifacts a ON a.artifact_ref = o.artifact_ref
         WHERE o.origin_stage_key = $1
         ORDER BY o.output_slot`,
        [originStageKey],
      );
      return mapAndVerifyOutputs(result.rows);
    } catch (error) {
      throw asPersistenceError(error, "ARTIFACT_INTEGRITY_ERROR");
    }
  }

  async validateAdoptedOutputs(
    originStageKey: string,
    declarations: readonly AdoptOutputDeclaration[],
    validator: AdoptedOutputValidator,
    options: {
      allowPartial?: boolean;
      expectedRunId?: string;
      expectedInputBindingDigest?: string;
      maximumExecutionEpoch?: number;
    } = {},
  ): Promise<readonly StageArtifactOutput[]> {
    try {
      if (declarations.length === 0) throw new PersistenceError("ORPHAN_OUTPUT_INVALID");
      if (options.expectedInputBindingDigest !== undefined) assertDigest(options.expectedInputBindingDigest);
      const outputs = await this.listStageOutputs(originStageKey);
      const declarationBySlot = new Map(declarations.map((declaration) => [declaration.outputSlot, declaration]));
      if (declarationBySlot.size !== declarations.length || outputs.length === 0) throw new PersistenceError("ORPHAN_OUTPUT_INVALID");
      if (!options.allowPartial && outputs.length !== declarations.length) throw new PersistenceError("ORPHAN_OUTPUT_INVALID");
      for (const output of outputs) {
        const declaration = declarationBySlot.get(output.outputSlot);
        if (output.originStageKey !== originStageKey
          || (options.expectedRunId !== undefined && output.runId !== options.expectedRunId)
          || (options.expectedInputBindingDigest !== undefined && output.inputBindingDigest !== options.expectedInputBindingDigest)
          || (options.maximumExecutionEpoch !== undefined
            && (output.executionEpoch <= 0 || output.executionEpoch > options.maximumExecutionEpoch))
          || declaration === undefined
          || declaration.expectedKind !== output.artifact.artifactKind
          || (declaration.expectedDigest !== undefined && declaration.expectedDigest !== output.artifact.semanticDigest)
          || (declaration.expectedBindingDigest !== undefined && declaration.expectedBindingDigest !== output.artifact.bindingDigest)) {
          throw new PersistenceError("ORPHAN_OUTPUT_INVALID");
        }
      }
      if (!options.allowPartial && declarations.some((declaration) => !outputs.some((output) => output.outputSlot === declaration.outputSlot))) {
        throw new PersistenceError("ORPHAN_OUTPUT_INVALID");
      }
      await validator(outputs);
      return outputs;
    } catch (error) {
      if (error instanceof PersistenceError && error.code === "ORPHAN_OUTPUT_INVALID") throw error;
      throw new PersistenceError("ORPHAN_OUTPUT_INVALID", { cause: error });
    }
  }

  async revoke(artifactRef: string, semanticDigest: string, reasonCode: string): Promise<void> {
    assertDigest(semanticDigest);
    assertNonempty(reasonCode);
    const client = await this.pool.connect().catch((error: unknown) => {
      throw asPersistenceError(error);
    });
    try {
      await client.query("BEGIN");
      await lockCitationRefs(client, [artifactRef]);
      const artifact = await client.query<{ semantic_digest: string }>(
        "SELECT semantic_digest FROM oncoloop_artifacts WHERE artifact_ref = $1 FOR SHARE",
        [artifactRef],
      );
      if (artifact.rows[0]?.semantic_digest !== semanticDigest) {
        throw new PersistenceError("ARTIFACT_INTEGRITY_CONFLICT");
      }
      await client.query(
        `INSERT INTO oncoloop_artifact_revocations (artifact_ref, semantic_digest, reason_code)
         VALUES ($1,$2,$3)
         ON CONFLICT (artifact_ref) DO NOTHING`,
        [artifactRef, semanticDigest, reasonCode],
      );
      const result = await client.query<{ semantic_digest: string; reason_code: string }>(
        "SELECT semantic_digest, reason_code FROM oncoloop_artifact_revocations WHERE artifact_ref = $1",
        [artifactRef],
      );
      const row = result.rows[0];
      if (row === undefined || row.semantic_digest !== semanticDigest || row.reason_code !== reasonCode) {
        throw new PersistenceError("ARTIFACT_INTEGRITY_CONFLICT");
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw asPersistenceError(error);
    } finally {
      client.release();
    }
  }

  async isRevoked(artifactRef: string, semanticDigest?: string): Promise<boolean> {
    try {
      const result = await this.pool.query<{ semantic_digest: string }>(
        "SELECT semantic_digest FROM oncoloop_artifact_revocations WHERE artifact_ref = $1",
        [artifactRef],
      );
      const row = result.rows[0];
      if (row === undefined) return false;
      return semanticDigest === undefined || row.semantic_digest === semanticDigest;
    } catch (error) {
      throw asPersistenceError(error, "ARTIFACT_INTEGRITY_ERROR");
    }
  }
}
