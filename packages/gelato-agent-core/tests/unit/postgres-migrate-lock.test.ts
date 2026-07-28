import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../src/runtime/postgres/migrate.js";

function migrationPool(options: { unlock: "false" | "throw"; failMigration?: boolean }) {
  const release = vi.fn();
  const query = vi.fn(async (sql: string) => {
    if (sql === "SELECT current_schema() AS schema_name") return { rows: [{ schema_name: "tenant_a" }] };
    if (sql.includes("pg_advisory_unlock")) {
      if (options.unlock === "throw") throw new Error("unlock failed");
      return { rows: [{ unlocked: false }] };
    }
    if (sql === "FAIL MIGRATION" && options.failMigration) throw { code: "23505", message: "private migration detail" };
    if (sql.startsWith("SELECT version, name, checksum")) return { rows: [] };
    return { rows: [] };
  });
  const client = { query, release } as unknown as PoolClient;
  const pool = { connect: async () => client } as unknown as Pool;
  return { pool, query, release };
}

describe("migration advisory-lock cleanup", () => {
  it("destroys the client when advisory unlock reports false", async () => {
    const fake = migrationPool({ unlock: "false" });
    await expect(applyMigrations(fake.pool, {
      migrations: [{ version: 1, name: "probe", sql: "SELECT 1" }],
    })).resolves.toEqual({ applied: [1], currentVersion: 1 });
    expect(fake.release).toHaveBeenCalledWith(true);
  });

  it("preserves the sanitized migration error and destroys the client when unlock throws", async () => {
    const fake = migrationPool({ unlock: "throw", failMigration: true });
    await expect(applyMigrations(fake.pool, {
      migrations: [{ version: 1, name: "probe", sql: "FAIL MIGRATION" }],
    })).rejects.toMatchObject({ code: "TRANSACTION_FAILED" });
    expect(fake.release).toHaveBeenCalledWith(true);
  });
});
