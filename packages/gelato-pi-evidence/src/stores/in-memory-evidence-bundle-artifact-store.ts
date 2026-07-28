import {
  canonicalizeJsonV1,
  type EvidenceBundleArtifactV1,
  type EvidenceBundleContainerV2,
  type EvidenceBundleRefV1,
} from "@gelato/schemas";

export type TrustedEvidenceBundleArtifactPutResultV1 =
  | { readonly status: "created" }
  | { readonly status: "replayed" }
  | { readonly status: "conflict" };

export interface TrustedEvidenceBundleArtifactStoreV1 {
  putIfAbsent(artifact: EvidenceBundleArtifactV1<EvidenceBundleContainerV2>): Promise<TrustedEvidenceBundleArtifactPutResultV1>;
  resolve(evidenceBundleRef: EvidenceBundleRefV1): Promise<EvidenceBundleArtifactV1<EvidenceBundleContainerV2> | undefined>;
}

function cloneArtifact(artifact: EvidenceBundleArtifactV1<EvidenceBundleContainerV2>): EvidenceBundleArtifactV1<EvidenceBundleContainerV2> {
  return JSON.parse(JSON.stringify(artifact)) as EvidenceBundleArtifactV1<EvidenceBundleContainerV2>;
}

export class InMemoryEvidenceBundleArtifactStoreV1 implements TrustedEvidenceBundleArtifactStoreV1 {
  readonly #artifacts = new Map<EvidenceBundleRefV1, EvidenceBundleArtifactV1<EvidenceBundleContainerV2>>();

  async putIfAbsent(artifact: EvidenceBundleArtifactV1<EvidenceBundleContainerV2>): Promise<TrustedEvidenceBundleArtifactPutResultV1> {
    const existing = this.#artifacts.get(artifact.evidence_bundle_ref);
    if (!existing) {
      this.#artifacts.set(artifact.evidence_bundle_ref, cloneArtifact(artifact));
      return { status: "created" };
    }
    return canonicalizeJsonV1(existing) === canonicalizeJsonV1(artifact)
      ? { status: "replayed" }
      : { status: "conflict" };
  }

  async resolve(evidenceBundleRef: EvidenceBundleRefV1): Promise<EvidenceBundleArtifactV1<EvidenceBundleContainerV2> | undefined> {
    const artifact = this.#artifacts.get(evidenceBundleRef);
    return artifact ? cloneArtifact(artifact) : undefined;
  }

  listRefsForTest(): readonly EvidenceBundleRefV1[] {
    return [...this.#artifacts.keys()].sort();
  }
}

export function createInMemoryEvidenceBundleArtifactStoreV1(): InMemoryEvidenceBundleArtifactStoreV1 {
  return new InMemoryEvidenceBundleArtifactStoreV1();
}
