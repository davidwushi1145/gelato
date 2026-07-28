import type {
  KnowledgeContextEffectV1,
  KnowledgeContextResolutionSnapshotV1,
  KnowledgeContextTransitionV1,
  KnowledgeContextStoreResolveResultV1,
} from "./knowledge-context-artifact.ts";

export interface KnowledgeContextPersistenceV1 {
  applyIssueTransition(transition: KnowledgeContextTransitionV1<unknown>): Promise<void>;
  withResolutionSnapshot(
    refLookupHash: string,
    transition: (snapshot: KnowledgeContextResolutionSnapshotV1) => KnowledgeContextTransitionV1<KnowledgeContextStoreResolveResultV1>,
  ): Promise<KnowledgeContextStoreResolveResultV1>;
  applyRefRevocationTransition(transition: KnowledgeContextTransitionV1<unknown>): Promise<void>;
  applyArtifactRevocationTransition(transition: KnowledgeContextTransitionV1<unknown>): Promise<void>;
  appendStandaloneRejectionAudit(transition: KnowledgeContextTransitionV1<KnowledgeContextStoreResolveResultV1>): Promise<KnowledgeContextStoreResolveResultV1>;
}

export function assertKnowledgeContextEffectSetV1(
  effects: readonly KnowledgeContextEffectV1[],
  mutationKind?: "insert_issue" | "reserve_one_time_replay" | "revoke_ref" | "revoke_artifact",
): void {
  const auditEffects = effects.filter((effect) => effect.kind === "append_redacted_audit");
  if (auditEffects.length !== 1) throw new Error("Knowledge context transition must contain exactly one redacted audit effect");
  const mutations = effects.filter((effect) => effect.kind !== "append_redacted_audit");
  if (mutationKind === undefined && mutations.length !== 0) throw new Error("Knowledge context rejection/idempotent transition contains an unexpected mutation effect");
  if (mutationKind !== undefined && (mutations.length !== 1 || mutations[0]?.kind !== mutationKind)) {
    throw new Error(`Knowledge context transition must contain exactly one ${mutationKind} effect`);
  }
  const knownKinds = new Set(["insert_issue", "reserve_one_time_replay", "revoke_ref", "revoke_artifact", "append_redacted_audit"]);
  if (effects.some((effect) => !knownKinds.has(effect.kind))) throw new Error("Knowledge context transition contains an unknown effect kind");
}
