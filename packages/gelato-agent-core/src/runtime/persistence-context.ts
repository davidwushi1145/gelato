import { AsyncLocalStorage } from "node:async_hooks";
import type { ArtifactPersistenceContext } from "../adapters/package-store-facades.js";

export class SnapshotPersistenceContextController {
  private readonly storage = new AsyncLocalStorage<ArtifactPersistenceContext>();

  readonly current = (): ArtifactPersistenceContext => {
    const context = this.storage.getStore();
    if (context === undefined) throw new Error("snapshot_persistence_context_absent");
    return context;
  };

  run<T>(context: ArtifactPersistenceContext, operation: () => Promise<T>): Promise<T> {
    return this.storage.run(Object.freeze({ ...context }), operation);
  }
}
