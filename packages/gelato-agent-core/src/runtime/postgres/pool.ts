import { createHash } from "node:crypto";
import { Pool, type PoolConfig, type PoolClient } from "pg";
import { PersistenceError, asPersistenceError } from "../errors.js";

export interface AgentCorePoolOptions extends Omit<PoolConfig, "max"> {
  max?: number;
  maxActiveRuns?: number;
  writeCapacity?: number;
}

let sharedPool: Pool | undefined;
let sharedPoolSignature: string | undefined;

function signatureValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new PersistenceError("INVALID_ARGUMENT");
    return value;
  }
  if (value === undefined) return undefined;
  if (typeof value !== "object") throw new PersistenceError("INVALID_ARGUMENT");
  if (seen.has(value)) throw new PersistenceError("INVALID_ARGUMENT");
  seen.add(value);
  try {
    if (value instanceof Date) {
      if (Number.isNaN(value.getTime())) throw new PersistenceError("INVALID_ARGUMENT");
      return { date: value.toISOString() };
    }
    if (ArrayBuffer.isView(value)) {
      return { bytes: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("base64") };
    }
    if (Array.isArray(value)) return value.map((entry) => signatureValue(entry, seen));
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new PersistenceError("INVALID_ARGUMENT");
    return Object.fromEntries(Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, signatureValue(entry, seen)]));
  } finally {
    seen.delete(value);
  }
}

function poolSignature(options: AgentCorePoolOptions): string {
  const maxActiveRuns = options.maxActiveRuns ?? 2;
  const writeCapacity = options.writeCapacity ?? 2;
  const connectionString = options.connectionString ?? process.env.DATABASE_URL;
  const postgresEnvironment = Object.fromEntries(Object.entries(process.env)
    .filter(([key, value]) => value !== undefined && (key === "DATABASE_URL" || key.startsWith("PG")))
    .sort(([left], [right]) => left.localeCompare(right)));
  const canonicalOptions = JSON.stringify(signatureValue({
    ...options,
    connectionString,
    postgresEnvironment,
    max: options.max ?? Math.max(5, maxActiveRuns + writeCapacity),
    maxActiveRuns,
    writeCapacity,
  }));
  return createHash("sha256").update(canonicalOptions).digest("hex");
}

export function createAgentCorePool(options: AgentCorePoolOptions = {}): Pool {
  const maxActiveRuns = options.maxActiveRuns ?? 2;
  const writeCapacity = options.writeCapacity ?? 2;
  const required = maxActiveRuns + writeCapacity;
  const max = options.max ?? Math.max(5, required);
  if (!Number.isInteger(maxActiveRuns) || maxActiveRuns < 1 || !Number.isInteger(writeCapacity) || writeCapacity < 1 || max < required) {
    throw new PersistenceError("INVALID_ARGUMENT", { safeDetails: { requiredPoolSize: required } });
  }
  const { maxActiveRuns: _maxActiveRuns, writeCapacity: _writeCapacity, ...poolOptions } = options;
  return new Pool({ ...poolOptions, max });
}

export function getSharedAgentCorePool(options: AgentCorePoolOptions = {}): Pool {
  const signature = poolSignature(options);
  if (sharedPool !== undefined && sharedPoolSignature !== signature) throw new PersistenceError("INVALID_ARGUMENT");
  sharedPool ??= createAgentCorePool(options);
  sharedPoolSignature ??= signature;
  return sharedPool;
}

export async function closeSharedAgentCorePool(): Promise<void> {
  if (sharedPool !== undefined) await sharedPool.end();
  sharedPool = undefined;
  sharedPoolSignature = undefined;
}

export async function databaseNow(queryable: Pool | PoolClient): Promise<Date> {
  try {
    const result = await queryable.query<{ now: Date }>("SELECT clock_timestamp() AS now");
    const now = result.rows[0]?.now;
    if (!(now instanceof Date)) throw new PersistenceError("TRANSACTION_FAILED");
    return now;
  } catch (error) {
    throw asPersistenceError(error);
  }
}

export async function withTransaction<T>(pool: Pool, operation: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect().catch((error: unknown) => {
    throw asPersistenceError(error);
  });
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Preserve the original sanitized failure.
    }
    throw asPersistenceError(error);
  } finally {
    client.release();
  }
}
