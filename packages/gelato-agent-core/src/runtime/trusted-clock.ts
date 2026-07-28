import type { Pool, PoolClient } from "pg";
import { databaseNow } from "./postgres/pool.js";

export interface TrustedClock {
  now(): Promise<Date>;
}

export class PostgresTrustedClock implements TrustedClock {
  private readonly queryable: Pool | PoolClient;

  constructor(queryable: Pool | PoolClient) {
    this.queryable = queryable;
  }

  now(): Promise<Date> {
    return databaseNow(this.queryable);
  }
}
