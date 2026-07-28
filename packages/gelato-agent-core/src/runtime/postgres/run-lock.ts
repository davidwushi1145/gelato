import type { Pool, PoolClient } from "pg";
import { deriveAdvisoryLockKey } from "../canonical-identity.js";
import { PersistenceError, asPersistenceError } from "../errors.js";

export interface RunLockHandle {
  readonly runId: string;
  readonly key: bigint;
  readonly client: PoolClient;
  readonly lost: boolean;
  assertAlive(): Promise<void>;
  release(): Promise<void>;
}

class PostgresRunLockHandle implements RunLockHandle {
  private isLost = false;
  private isReleased = false;
  private readonly onError = (): void => {
    this.isLost = true;
  };
  readonly runId: string;
  readonly key: bigint;
  readonly client: PoolClient;

  constructor(
    runId: string,
    key: bigint,
    client: PoolClient,
  ) {
    this.runId = runId;
    this.key = key;
    this.client = client;
    client.on("error", this.onError);
  }

  get lost(): boolean {
    return this.isLost;
  }

  async assertAlive(): Promise<void> {
    if (this.isLost || this.isReleased) throw new PersistenceError("RUN_LOCK_LOST");
    try {
      await this.client.query("SELECT 1");
    } catch (error) {
      this.isLost = true;
      throw new PersistenceError("RUN_LOCK_LOST", { cause: error });
    }
  }

  async release(): Promise<void> {
    if (this.isReleased) return;
    this.isReleased = true;
    this.client.removeListener("error", this.onError);
    if (!this.isLost) {
      try {
        const result = await this.client.query<{ unlocked: boolean }>("SELECT pg_advisory_unlock($1::bigint) AS unlocked", [this.key.toString()]);
        if (result.rows[0]?.unlocked !== true) this.isLost = true;
      } catch {
        this.isLost = true;
      }
    }
    this.client.release(this.isLost);
  }
}

export class PostgresRunLockManager {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  async acquire(runId: string): Promise<RunLockHandle> {
    const key = deriveAdvisoryLockKey(runId);
    const client = await this.pool.connect().catch((error: unknown) => {
      throw asPersistenceError(error);
    });
    try {
      await client.query("SELECT pg_advisory_lock($1::bigint)", [key.toString()]);
      return new PostgresRunLockHandle(runId, key, client);
    } catch (error) {
      client.release(true);
      throw asPersistenceError(error, "RUN_LOCK_LOST");
    }
  }

  async withRunLock<T>(runId: string, operation: (handle?: RunLockHandle) => Promise<T>): Promise<T> {
    const handle = await this.acquire(runId);
    try {
      const result = await operation(handle);
      await handle.assertAlive();
      return result;
    } finally {
      await handle.release();
    }
  }
}
