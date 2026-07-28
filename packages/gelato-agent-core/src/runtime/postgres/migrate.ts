import { access, readFile, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool, PoolClient } from "pg";
import { sha256Hex } from "../canonical-identity.js";
import { PersistenceError, asPersistenceError } from "../errors.js";

export interface Migration {
  version: number;
  name: string;
  sql: string;
  checksum: string;
}

export interface MigrationOptions {
  directory?: string;
  migrations?: readonly Omit<Migration, "checksum">[];
}

export interface MigrationResult {
  applied: readonly number[];
  currentVersion: number;
}

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const MIGRATION_LOCK_NAMESPACE = "oncoloop-agent-core:migrations.v1";

async function defaultMigrationDirectory(): Promise<string> {
  const candidates = [
    resolve(moduleDirectory, "../../../migrations"),
    resolve(moduleDirectory, "../../../../migrations"),
  ];
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Try the source-layout or compiled-layout alternative.
    }
  }
  throw new PersistenceError("MIGRATION_ORDER_INVALID");
}

async function loadMigrations(options: MigrationOptions): Promise<Migration[]> {
  if (options.migrations !== undefined) {
    return options.migrations.map((migration) => ({ ...migration, checksum: sha256Hex(migration.sql) }));
  }
  const directory = options.directory ?? await defaultMigrationDirectory();
  const files = (await readdir(directory)).filter((file) => /^\d{4}_.+\.sql$/.test(file)).sort();
  return Promise.all(files.map(async (file) => {
    const version = Number.parseInt(file.slice(0, 4), 10);
    const name = file.slice(5, -4);
    const sql = await readFile(resolve(directory, file), "utf8");
    return { version, name, sql, checksum: sha256Hex(sql) };
  }));
}

function validateMigrationSequence(migrations: readonly Migration[]): void {
  if (migrations.length === 0) throw new PersistenceError("MIGRATION_ORDER_INVALID");
  for (let index = 0; index < migrations.length; index += 1) {
    const migration = migrations[index];
    if (migration === undefined || migration.version !== index + 1 || migration.name.length === 0) {
      throw new PersistenceError("MIGRATION_ORDER_INVALID");
    }
  }
}

async function bootstrap(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS oncoloop_schema_migrations (
      version integer PRIMARY KEY CHECK (version > 0),
      name text NOT NULL UNIQUE,
      checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
      applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )
  `);
}

export async function applyMigrations(pool: Pool, options: MigrationOptions = {}): Promise<MigrationResult> {
  const migrations = await loadMigrations(options);
  validateMigrationSequence(migrations);
  const client = await pool.connect().catch((error: unknown) => {
    throw asPersistenceError(error);
  });
  let migrationSchema: string | undefined;
  let lockAcquired = false;
  try {
    const schemaResult = await client.query<{ schema_name: string | null }>("SELECT current_schema() AS schema_name");
    migrationSchema = schemaResult.rows[0]?.schema_name ?? undefined;
    if (migrationSchema === undefined) throw new PersistenceError("TRANSACTION_FAILED");
    await client.query("SELECT pg_advisory_lock(hashtext($1), hashtext($2))", [MIGRATION_LOCK_NAMESPACE, migrationSchema]);
    lockAcquired = true;
    await bootstrap(client);
    const appliedResult = await client.query<{ version: number; name: string; checksum: string }>(
      "SELECT version, name, checksum FROM oncoloop_schema_migrations ORDER BY version",
    );
    if (appliedResult.rows.length > migrations.length) throw new PersistenceError("MIGRATION_ORDER_INVALID");
    for (let index = 0; index < appliedResult.rows.length; index += 1) {
      const applied = appliedResult.rows[index];
      const source = migrations[index];
      if (applied === undefined || source === undefined || applied.version !== source.version || applied.name !== source.name) {
        throw new PersistenceError("MIGRATION_ORDER_INVALID");
      }
      if (applied.checksum !== source.checksum) {
        throw new PersistenceError("MIGRATION_CHECKSUM_MISMATCH", { safeDetails: { version: source.version } });
      }
    }

    const newlyApplied: number[] = [];
    for (const migration of migrations.slice(appliedResult.rows.length)) {
      try {
        await client.query("BEGIN");
        await client.query(migration.sql);
        await client.query(
          "INSERT INTO oncoloop_schema_migrations (version, name, checksum) VALUES ($1, $2, $3)",
          [migration.version, migration.name, migration.checksum],
        );
        await client.query("COMMIT");
        newlyApplied.push(migration.version);
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    }
    return { applied: newlyApplied, currentVersion: migrations.at(-1)?.version ?? 0 };
  } catch (error) {
    throw asPersistenceError(error);
  } finally {
    let destroyClient = false;
    if (lockAcquired && migrationSchema !== undefined) {
      try {
        const unlocked = await client.query<{ unlocked: boolean }>(
          "SELECT pg_advisory_unlock(hashtext($1), hashtext($2)) AS unlocked",
          [MIGRATION_LOCK_NAMESPACE, migrationSchema],
        );
        destroyClient = unlocked.rows[0]?.unlocked !== true;
      } catch {
        destroyClient = true;
      }
    }
    client.release(destroyClient);
  }
}
