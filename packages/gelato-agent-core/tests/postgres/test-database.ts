import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { describe } from "vitest";
import { applyMigrations, createAgentCorePool } from "../../src/index.js";

export const hasPostgres = typeof process.env.DATABASE_URL === "string" && process.env.DATABASE_URL.length > 0;
export const describePostgres = hasPostgres ? describe : describe.skip;

export interface IsolatedDatabase {
  pool: Pool;
  schema: string;
  cleanup(): Promise<void>;
}

export async function createIsolatedDatabase(options: { migrate?: boolean; max?: number } = {}): Promise<IsolatedDatabase> {
  const connectionString = process.env.DATABASE_URL;
  if (connectionString === undefined) throw new Error("DATABASE_URL is required");
  const schema = `agent_core_${randomUUID().replaceAll("-", "")}`;
  const admin = new Pool({ connectionString, max: 2 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pool = createAgentCorePool({
    connectionString,
    options: `-c search_path=${schema}`,
    maxActiveRuns: 1,
    writeCapacity: 2,
    max: options.max ?? 4,
  });
  if (options.migrate !== false) await applyMigrations(pool);
  return {
    pool,
    schema,
    async cleanup() {
      await pool.end();
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.end();
    },
  };
}

export const fingerprint = (label: string): string => createHash("sha256").update(label).digest("hex");
