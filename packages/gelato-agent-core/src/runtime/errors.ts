import type { DatabaseError } from "pg";

export const persistenceErrorCodes = [
  "INVALID_ARGUMENT",
  "DATABASE_UNAVAILABLE",
  "TRANSACTION_FAILED",
  "MIGRATION_CHECKSUM_MISMATCH",
  "MIGRATION_ORDER_INVALID",
  "KNOWLEDGE_CONTEXT_LEGACY_ROWS_PRESENT",
  "IDEMPOTENCY_FINGERPRINT_CONFLICT",
  "STAGE_IDEMPOTENCY_CONFLICT",
  "ARTIFACT_INTEGRITY_CONFLICT",
  "ARTIFACT_INTEGRITY_ERROR",
  "OUTPUT_SLOT_CONFLICT",
  "STALE_EXECUTION_EPOCH",
  "RUN_LOCK_LOST",
  "RUN_NOT_FOUND",
  "RUN_NOT_COMPLETED",
  "PUBLICATION_INTEGRITY_ERROR",
  "ORPHAN_OUTPUT_INVALID",
] as const;

export type PersistenceErrorCode = (typeof persistenceErrorCodes)[number];

const retryablePgCodes = new Set([
  "08000",
  "08001",
  "08003",
  "08004",
  "08006",
  "08007",
  "08P01",
  "40001",
  "40P01",
  "53300",
  "57P01",
  "57P02",
  "57P03",
]);

const safeMessage: Record<PersistenceErrorCode, string> = {
  INVALID_ARGUMENT: "The persistence request is invalid.",
  DATABASE_UNAVAILABLE: "PostgreSQL is temporarily unavailable.",
  TRANSACTION_FAILED: "The persistence transaction failed.",
  MIGRATION_CHECKSUM_MISMATCH: "An applied migration does not match its approved checksum.",
  MIGRATION_ORDER_INVALID: "Database migrations are not a valid forward-only sequence.",
  KNOWLEDGE_CONTEXT_LEGACY_ROWS_PRESENT: "Legacy knowledge-context rows block the clean capability cutover.",
  IDEMPOTENCY_FINGERPRINT_CONFLICT: "The run identity was reused with a different fingerprint.",
  STAGE_IDEMPOTENCY_CONFLICT: "The stage identity was reused with different immutable inputs.",
  ARTIFACT_INTEGRITY_CONFLICT: "An immutable artifact identity was reused with different content.",
  ARTIFACT_INTEGRITY_ERROR: "Artifact readback failed integrity validation.",
  OUTPUT_SLOT_CONFLICT: "An immutable stage output slot was rebound.",
  STALE_EXECUTION_EPOCH: "The execution attempt no longer owns the run.",
  RUN_LOCK_LOST: "The PostgreSQL run lock was lost.",
  RUN_NOT_FOUND: "The requested run does not exist.",
  RUN_NOT_COMPLETED: "The run has not completed publication.",
  PUBLICATION_INTEGRITY_ERROR: "The published terminal artifact does not match the completed run.",
  ORPHAN_OUTPUT_INVALID: "Recovered stage outputs failed adoption validation.",
};

export interface PersistenceErrorOptions {
  retryable?: boolean;
  cause?: unknown;
  safeDetails?: Readonly<Record<string, string | number | boolean>>;
}

export class PersistenceError extends Error {
  readonly code: PersistenceErrorCode;
  readonly retryable: boolean;
  readonly safeDetails?: Readonly<Record<string, string | number | boolean>>;

  constructor(code: PersistenceErrorCode, options: PersistenceErrorOptions = {}) {
    super(safeMessage[code], { cause: options.cause });
    this.name = "PersistenceError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.safeDetails = options.safeDetails;
  }
}

export function isRetryablePgError(error: unknown): boolean {
  const code = (error as Partial<DatabaseError> | undefined)?.code;
  return typeof code === "string" && (code.startsWith("08") || retryablePgCodes.has(code));
}

export function asPersistenceError(error: unknown, fallback: PersistenceErrorCode = "TRANSACTION_FAILED"): PersistenceError {
  if (error instanceof PersistenceError) return error;
  if (String((error as { message?: unknown } | undefined)?.message ?? "").includes("ONCOLOOP_KNOWLEDGE_CONTEXT_LEGACY_ROWS_PRESENT")) {
    return new PersistenceError("KNOWLEDGE_CONTEXT_LEGACY_ROWS_PRESENT", { cause: error });
  }
  if (isRetryablePgError(error)) {
    return new PersistenceError("DATABASE_UNAVAILABLE", { retryable: true, cause: error });
  }
  return new PersistenceError(fallback, { cause: error });
}

export function serializePersistenceError(error: unknown): {
  code: PersistenceErrorCode;
  message: string;
  retryable: boolean;
  details?: Readonly<Record<string, string | number | boolean>>;
} {
  const sanitized = asPersistenceError(error);
  return {
    code: sanitized.code,
    message: sanitized.message,
    retryable: sanitized.retryable,
    ...(sanitized.safeDetails === undefined ? {} : { details: sanitized.safeDetails }),
  };
}
