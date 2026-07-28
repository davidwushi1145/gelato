import { afterEach, expect, it } from "vitest";
import { createIsolatedDatabase, describePostgres, type IsolatedDatabase } from "./test-database.js";

describePostgres("PostgreSQL service contract", () => {
  let database: IsolatedDatabase | undefined;

  afterEach(async () => {
    await database?.cleanup();
    database = undefined;
  });

  it("runs the durability suite on PostgreSQL 16", async () => {
    database = await createIsolatedDatabase();
    const version = await database.pool.query<{ server_version_num: string }>("SHOW server_version_num");
    expect(Number(version.rows[0]?.server_version_num)).toBeGreaterThanOrEqual(160000);
    expect(Number(version.rows[0]?.server_version_num)).toBeLessThan(170000);
  });
});
