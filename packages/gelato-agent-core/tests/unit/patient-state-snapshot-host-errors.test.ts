import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { PostgresPatientStateSnapshotHost } from "../../src/adapters/patient-state-snapshot-host.js";
import type { PostgresExactArtifactFacade } from "../../src/adapters/package-store-facades.js";
import { PersistenceError } from "../../src/runtime/errors.js";

function hostRejecting(error: unknown): PostgresPatientStateSnapshotHost {
  const pool = { query: async () => { throw error; } } as unknown as Pool;
  return new PostgresPatientStateSnapshotHost(pool, {} as PostgresExactArtifactFacade);
}

describe("PostgresPatientStateSnapshotHost query error sanitization", () => {
  it("maps retryable connection SQLSTATEs to DATABASE_UNAVAILABLE", async () => {
    const secret = "postgresql://user:password@private.invalid/db";
    const failure = await hostRejecting({ code: "08006", message: secret }).listLocked().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PersistenceError);
    expect(failure).toMatchObject({ code: "DATABASE_UNAVAILABLE", retryable: true });
    expect((failure as Error).message).not.toContain(secret);
  });

  it("maps nonretryable SQLSTATEs to the safe transaction fallback", async () => {
    const secret = "duplicate key detail for private patient row";
    const failure = await hostRejecting({ code: "23505", message: secret }).listLocked().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PersistenceError);
    expect(failure).toMatchObject({ code: "TRANSACTION_FAILED", retryable: false });
    expect((failure as Error).message).not.toContain(secret);
  });
});
