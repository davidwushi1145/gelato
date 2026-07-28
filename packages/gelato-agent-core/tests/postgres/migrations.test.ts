import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { applyMigrations, PersistenceError } from "../../src/index.js";
import { createIsolatedDatabase, describePostgres, type IsolatedDatabase } from "./test-database.js";

describePostgres("PostgreSQL migrations", () => {
  let database: IsolatedDatabase | undefined;

  afterEach(async () => {
    await database?.cleanup();
    database = undefined;
  });

  it("applies cleanly, repeats as a no-op, and installs required constraints/indexes", async () => {
    database = await createIsolatedDatabase({ migrate: false });
    await expect(applyMigrations(database.pool)).resolves.toEqual({ applied: [1, 2, 3, 4], currentVersion: 4 });
    await expect(applyMigrations(database.pool)).resolves.toEqual({ applied: [], currentVersion: 4 });

    const tables = await database.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() ORDER BY table_name",
    );
    expect(tables.rows.map((row) => row.table_name)).toEqual(expect.arrayContaining([
      "oncoloop_schema_migrations",
      "oncoloop_runs",
      "oncoloop_run_attempts",
      "oncoloop_run_events",
      "oncoloop_stage_results",
      "oncoloop_artifacts",
      "oncoloop_stage_artifact_outputs",
      "oncoloop_artifact_revocations",
      "oncoloop_knowledge_context_artifacts",
      "oncoloop_knowledge_context_refs",
      "oncoloop_knowledge_context_ref_revocations",
      "oncoloop_knowledge_context_artifact_revocations",
      "oncoloop_knowledge_context_audit",
    ]));
    const indexes = await database.pool.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()",
    );
    expect(indexes.rows.map((row) => row.indexname)).toEqual(expect.arrayContaining([
      "oncoloop_run_events_one_started_idx",
      "oncoloop_run_events_one_terminal_idx",
      "oncoloop_run_events_stage_key_transition_idx",
      "oncoloop_stage_artifact_outputs_pkey",
      "oncoloop_stage_artifact_outputs_ref_idx",
      "oncoloop_knowledge_context_refs_artifact_idx",
      "oncoloop_knowledge_context_audit_event_idx",
    ]));
  });

  it("serializes concurrent migration runners in the same schema", async () => {
    database = await createIsolatedDatabase({ migrate: false });
    const migrations = [{
      version: 1,
      name: "concurrent_probe",
      sql: "SELECT pg_sleep(0.2); CREATE TABLE concurrent_migration_probe (id integer);",
    }];
    const results = await Promise.all([
      applyMigrations(database.pool, { migrations }),
      applyMigrations(database.pool, { migrations }),
    ]);
    expect(results.map((result) => result.applied).sort((left, right) => left.length - right.length))
      .toEqual([[], [1]]);
  });

  it("fails closed on checksum drift", async () => {
    database = await createIsolatedDatabase();
    const directory = resolve(import.meta.dirname, "../../migrations");
    const first = await readFile(resolve(directory, "0001_runtime_ledger.sql"), "utf8");
    const second = await readFile(resolve(directory, "0002_artifact_refs.sql"), "utf8");
    const third = await readFile(resolve(directory, "0003_event_audit_identity.sql"), "utf8");
    const fourth = await readFile(resolve(directory, "0004_knowledge_context_capabilities.sql"), "utf8");
    await expect(applyMigrations(database.pool, {
      migrations: [
        { version: 1, name: "runtime_ledger", sql: `${first}\n-- unauthorized drift` },
        { version: 2, name: "artifact_refs", sql: second },
        { version: 3, name: "event_audit_identity", sql: third },
        { version: 4, name: "knowledge_context_capabilities", sql: fourth },
      ],
    })).rejects.toMatchObject({ code: "MIGRATION_CHECKSUM_MISMATCH" } satisfies Partial<PersistenceError>);
  });

  it("refuses the clean cutover when a legacy generic knowledge row exists", async () => {
    database = await createIsolatedDatabase({ migrate: false });
    const directory = resolve(import.meta.dirname, "../../migrations");
    const first = await readFile(resolve(directory, "0001_runtime_ledger.sql"), "utf8");
    const second = await readFile(resolve(directory, "0002_artifact_refs.sql"), "utf8");
    const third = await readFile(resolve(directory, "0003_event_audit_identity.sql"), "utf8");
    await applyMigrations(database.pool, { migrations: [
      { version: 1, name: "runtime_ledger", sql: first },
      { version: 2, name: "artifact_refs", sql: second },
      { version: 3, name: "event_audit_identity", sql: third },
    ] });
    await database.pool.query(
      `INSERT INTO oncoloop_artifacts (
         artifact_ref, ref_lookup_key, ref_kind, artifact_kind, schema_version,
         semantic_digest, binding_digest, exact_storage_digest, canonical_text, query_projection
       ) VALUES ('legacy/ref', $1, 'opaque', 'knowledge_context', 'legacy.v1', $2, $3, $4, '{}', '{}'::jsonb)`,
      ["1".repeat(64), "2".repeat(64), "3".repeat(64), "4".repeat(64)],
    );
    await expect(applyMigrations(database.pool)).rejects.toMatchObject({ code: "KNOWLEDGE_CONTEXT_LEGACY_ROWS_PRESENT" });
    const tables = await database.pool.query<{ relation: string | null }>(
      "SELECT to_regclass('oncoloop_knowledge_context_artifacts')::text AS relation",
    );
    expect(tables.rows[0]?.relation).toBeNull();
    const legacy = await database.pool.query("SELECT 1 FROM oncoloop_artifacts WHERE artifact_kind = 'knowledge_context'");
    expect(legacy.rowCount).toBe(1);
  });

  it("rolls a failed migration back and enforces forward-only order", async () => {
    database = await createIsolatedDatabase({ migrate: false });
    await expect(applyMigrations(database.pool, {
      migrations: [{
        version: 1,
        name: "partial_failure",
        sql: "CREATE TABLE partial_probe (id integer); SELECT * FROM definitely_missing_table;",
      }],
    })).rejects.toBeInstanceOf(PersistenceError);
    const probe = await database.pool.query<{ relation: string | null }>("SELECT to_regclass('partial_probe')::text AS relation");
    expect(probe.rows[0]?.relation).toBeNull();
    const versions = await database.pool.query("SELECT version FROM oncoloop_schema_migrations");
    expect(versions.rowCount).toBe(0);

    await expect(applyMigrations(database.pool, {
      migrations: [{ version: 2, name: "out_of_order", sql: "SELECT 1" }],
    })).rejects.toMatchObject({ code: "MIGRATION_ORDER_INVALID" } satisfies Partial<PersistenceError>);
  });
});
