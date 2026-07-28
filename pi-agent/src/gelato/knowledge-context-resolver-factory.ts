import type { KnowledgeContextRefV1 } from "@gelato/schemas";
import type {
  KnowledgeContextArtifactStoreV1,
  KnowledgeContextRuntimeContextV1,
  KnowledgeContextStoreResolveResultV1,
} from "./knowledge-context-artifact-store.ts";

export type KnowledgeContextRuntimeContextProviderV1 = () => KnowledgeContextRuntimeContextV1 | Promise<KnowledgeContextRuntimeContextV1>;

export interface KnowledgeContextResolverV1 {
  resolve(ref: KnowledgeContextRefV1 | string, runtimeContext?: KnowledgeContextRuntimeContextV1): Promise<KnowledgeContextStoreResolveResultV1>;
}

export interface KnowledgeContextResolverFactoryOptionsV1 {
  artifactStore: KnowledgeContextArtifactStoreV1;
  runtimeContextProvider?: KnowledgeContextRuntimeContextProviderV1;
}

export function createStaticKnowledgeContextRuntimeContextProviderV1(runtimeContext: KnowledgeContextRuntimeContextV1): KnowledgeContextRuntimeContextProviderV1 {
  return () => ({ ...runtimeContext });
}

export function createKnowledgeContextResolverFactoryV1(options: KnowledgeContextResolverFactoryOptionsV1): KnowledgeContextResolverV1 {
  return {
    async resolve(ref: KnowledgeContextRefV1 | string, runtimeContext?: KnowledgeContextRuntimeContextV1): Promise<KnowledgeContextStoreResolveResultV1> {
      const effectiveRuntimeContext = runtimeContext ?? await options.runtimeContextProvider?.();
      if (!effectiveRuntimeContext) throw new Error("Knowledge context runtime context is required for resolver consumption");
      return options.artifactStore.resolveArtifact(ref, effectiveRuntimeContext);
    },
  };
}
