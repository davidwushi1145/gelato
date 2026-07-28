type CleanupStepName = "pool_end" | "drop_schema" | "admin_end";

type CleanupStep = readonly [CleanupStepName, (() => Promise<unknown>) | undefined];

/** @internal */
export async function rethrowSyntheticDatabaseInitializationError(
  initializationError: unknown,
  cleanup: Readonly<{
    poolEnd?: () => Promise<unknown>;
    dropSchema?: () => Promise<unknown>;
    adminEnd: () => Promise<unknown>;
  }>,
): Promise<never> {
  const cleanupErrors: Error[] = [];
  const steps: readonly CleanupStep[] = [
    ["pool_end", cleanup.poolEnd],
    ["drop_schema", cleanup.dropSchema],
    ["admin_end", cleanup.adminEnd],
  ];
  for (const [name, step] of steps) {
    if (step === undefined) continue;
    try {
      await step();
    } catch (error) {
      cleanupErrors.push(new Error(
        `synthetic_agent_database_initialization_cleanup_${name}_failed`,
        { cause: error },
      ));
    }
  }
  if (cleanupErrors.length === 0) throw initializationError;
  throw new AggregateError(
    cleanupErrors,
    "synthetic_agent_database_initialization_cleanup_failed",
    { cause: initializationError },
  );
}
