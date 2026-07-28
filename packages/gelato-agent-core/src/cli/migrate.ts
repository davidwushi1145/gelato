import { applyMigrations } from "../runtime/postgres/migrate.js";
import { closeSharedAgentCorePool, getSharedAgentCorePool } from "../runtime/postgres/pool.js";
import { serializePersistenceError } from "../runtime/errors.js";

const connectionString = process.env.DATABASE_URL;
if (connectionString === undefined || connectionString.length === 0) {
  process.stderr.write(`${JSON.stringify({ code: "INVALID_ARGUMENT", message: "DATABASE_URL is required." })}\n`);
  process.exitCode = 1;
} else {
  const pool = getSharedAgentCorePool({ connectionString });
  try {
    const result = await applyMigrations(pool);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`${JSON.stringify(serializePersistenceError(error))}\n`);
    process.exitCode = 1;
  } finally {
    await closeSharedAgentCorePool();
  }
}
