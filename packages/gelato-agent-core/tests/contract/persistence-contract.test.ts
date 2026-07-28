import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  closeSharedAgentCorePool,
  createAgentCorePool,
  getSharedAgentCorePool,
  PersistenceError,
} from "../../src/index.js";

describe("persistence kernel contract", () => {
  afterEach(async () => {
    await closeSharedAgentCorePool();
  });

  it("reserves lock clients plus independent write capacity", async () => {
    expect(() => createAgentCorePool({ maxActiveRuns: 3, writeCapacity: 2, max: 4 })).toThrowError(PersistenceError);
    const pool = createAgentCorePool({ maxActiveRuns: 2, writeCapacity: 2, max: 4 });
    await pool.end();
  });

  it("rejects shared-pool reuse when any connection-affecting option changes", () => {
    const options = {
      connectionString: "postgresql://localhost/oncoloop",
      options: "-c search_path=tenant_a",
      application_name: "agent-core-a",
      maxActiveRuns: 2,
      writeCapacity: 2,
      max: 5,
    };
    const first = getSharedAgentCorePool(options);
    expect(getSharedAgentCorePool({ ...options })).toBe(first);
    for (const changed of [
      { options: "-c search_path=tenant_b" },
      { application_name: "agent-core-b" },
      { password: "rotated-password" },
      { ssl: true },
      { statement_timeout: 1_000 },
      { query_timeout: 1_000 },
      { lock_timeout: 1_000 },
    ]) {
      expect(() => getSharedAgentCorePool({ ...options, ...changed }))
        .toThrowError(expect.objectContaining({ code: "INVALID_ARGUMENT" }));
    }
  });

  it("rejects non-serializable shared-pool configuration", () => {
    expect(() => getSharedAgentCorePool({ password: () => "secret" }))
      .toThrowError(expect.objectContaining({ code: "INVALID_ARGUMENT" }));
  });

  it("rejects shared-pool reuse when PostgreSQL environment fallbacks change", async () => {
    const keys = ["PGOPTIONS", "PGPASSWORD", "PGSSLMODE"] as const;
    const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    try {
      for (const key of keys) {
        process.env[key] = `${key.toLowerCase()}-a`;
        getSharedAgentCorePool({ connectionString: "postgresql://localhost/oncoloop" });
        process.env[key] = `${key.toLowerCase()}-b`;
        expect(() => getSharedAgentCorePool({ connectionString: "postgresql://localhost/oncoloop" }))
          .toThrowError(expect.objectContaining({ code: "INVALID_ARGUMENT" }));
        await closeSharedAgentCorePool();
      }
    } finally {
      for (const key of keys) {
        const value = original[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("keeps migrations forward-only and free of destructive statements", async () => {
    const migrationDirectory = resolve(import.meta.dirname, "../../migrations");
    const first = await readFile(resolve(migrationDirectory, "0001_runtime_ledger.sql"), "utf8");
    const second = await readFile(resolve(migrationDirectory, "0002_artifact_refs.sql"), "utf8");
    for (const sql of [first, second]) {
      expect(sql).not.toMatch(/\bDROP\s+(TABLE|COLUMN)\b/i);
      expect(sql).not.toMatch(/\bTRUNCATE\b/i);
    }
    expect(first).toContain("oncoloop_run_events");
    expect(second).toContain("oncoloop_stage_artifact_outputs");
  });
});
