import type { KnowledgeContextArtifactV1 } from "@gelato/schemas";
import type {
  IssueKnowledgeContextArtifactInputV1,
  KnowledgeContextArtifactStoreV1,
  KnowledgeContextAuditEventV1,
  KnowledgeContextRuntimeContextV1,
} from "../index.ts";

export const KNOWLEDGE_CONTEXT_STORE_CONFORMANCE_SCENARIOS_V1 = [
  "issue_and_resolve",
  "one_time_replay",
  "malformed_runtime_clock",
  "malformed_ref",
  "scope_mismatch_without_consumption",
  "redacted_audit",
] as const;
export type KnowledgeContextStoreConformanceScenarioV1 = (typeof KNOWLEDGE_CONTEXT_STORE_CONFORMANCE_SCENARIOS_V1)[number];

export interface KnowledgeContextStoreConformanceAssertionsV1 {
  ok(value: unknown, message: string): void;
  equal(actual: unknown, expected: unknown, message: string): void;
}

export interface KnowledgeContextStoreConformanceAdapterV1 {
  createStore(): KnowledgeContextArtifactStoreV1;
  auditEvents(): readonly KnowledgeContextAuditEventV1[];
}

export interface RunKnowledgeContextStoreConformanceOptionsV1 {
  readonly adapter: KnowledgeContextStoreConformanceAdapterV1;
  readonly assertions: KnowledgeContextStoreConformanceAssertionsV1;
  readonly artifact: IssueKnowledgeContextArtifactInputV1["artifact"];
  readonly runtime: KnowledgeContextRuntimeContextV1;
}

export interface KnowledgeContextStoreConformanceResultV1 {
  readonly scenarios: readonly KnowledgeContextStoreConformanceScenarioV1[];
  readonly issued_artifact: KnowledgeContextArtifactV1;
}

/** Framework-neutral shared runner; consumers provide their own assertion callbacks. */
export async function runKnowledgeContextStoreConformanceV1(
  options: RunKnowledgeContextStoreConformanceOptionsV1,
): Promise<KnowledgeContextStoreConformanceResultV1> {
  const { assertions } = options;
  const store = options.adapter.createStore();
  const issued = await store.issueArtifact({ artifact: options.artifact });
  assertions.ok(/^kwctx_v1_[A-Za-z0-9_-]{43}$/.test(issued.ref), "issuance returns a canonical opaque ref");
  assertions.ok(!issued.ref_lookup_hash.includes(issued.ref), "lookup storage does not contain the raw ref");

  const wrongScope = await store.resolveArtifact(issued.ref, { ...options.runtime, run_id: `${options.runtime.run_id}_wrong` });
  assertions.equal(wrongScope.ok ? "OK" : wrongScope.code, "ARTIFACT_SCOPE_MISMATCH", "scope failure wins before replay and does not consume the ref");
  const malformedClock = await store.resolveArtifact(issued.ref, { ...options.runtime, now: "not-rfc3339" });
  assertions.equal(malformedClock.ok ? "OK" : malformedClock.code, "ARTIFACT_INTERNAL_ERROR", "malformed runtime clocks fail closed without consuming the ref");
  const first = await store.resolveArtifact(issued.ref, options.runtime);
  assertions.equal(first.ok, true, "valid resolution succeeds");
  if (issued.artifact.replay.mode === "one_time") {
    const replay = await store.resolveArtifact(issued.ref, options.runtime);
    assertions.equal(replay.ok ? "OK" : replay.code, "ARTIFACT_REF_REPLAYED", "one-time resolution succeeds exactly once");
  }
  const malformed = await store.resolveArtifact("kwctx_bad", options.runtime);
  assertions.equal(malformed.ok ? "OK" : malformed.code, "ARTIFACT_REF_MALFORMED", "malformed refs fail before lookup");

  const transcript = JSON.stringify(options.adapter.auditEvents());
  assertions.ok(!transcript.includes(issued.ref), "audit transcript never contains the raw ref");
  assertions.ok(!transcript.includes(JSON.stringify((issued.artifact.items[0] as { content?: unknown }).content)), "audit transcript never contains item content");
  return { scenarios: KNOWLEDGE_CONTEXT_STORE_CONFORMANCE_SCENARIOS_V1, issued_artifact: issued.artifact };
}
