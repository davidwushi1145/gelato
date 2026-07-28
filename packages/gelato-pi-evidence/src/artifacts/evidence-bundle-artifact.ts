import {
  assertEvidenceBundleContainerV2,
  createEvidenceBundleArtifactV1,
  type EvidenceBundleArtifactV1,
  type EvidenceBundleContainerV2,
} from "@gelato/schemas";
import type { EvidenceBundle } from "../types.ts";

export function createTrustedEvidenceBundleArtifactV1(bundle: EvidenceBundleContainerV2): EvidenceBundleArtifactV1<EvidenceBundleContainerV2> {
  assertEvidenceBundleContainerV2(bundle);
  return createEvidenceBundleArtifactV1(bundle as unknown as Record<string, unknown>) as unknown as EvidenceBundleArtifactV1<EvidenceBundleContainerV2>;
}

/** @deprecated Compatibility helper for legacy tests only; producer paths persist v2 artifacts directly. */
export function attachTrustedEvidenceBundleArtifactIdentity(bundle: EvidenceBundle): EvidenceBundle {
  const { evidence_bundle_id: _id, evidence_bundle_ref: _ref, evidence_bundle_digest: _digest, evidence_bundle_artifact: _artifact, ...bundleBody } = bundle;
  const artifact = createEvidenceBundleArtifactV1(bundleBody);
  bundle.evidence_bundle_id = artifact.evidence_bundle_id;
  bundle.evidence_bundle_ref = artifact.evidence_bundle_ref;
  bundle.evidence_bundle_digest = artifact.evidence_bundle_digest;
  bundle.evidence_bundle_artifact = artifact as EvidenceBundleArtifactV1;
  return bundle;
}
