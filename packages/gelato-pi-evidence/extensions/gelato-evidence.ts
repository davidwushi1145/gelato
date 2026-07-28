import {
  createInMemoryEvidenceBundleArtifactStoreV1,
  createEvidenceTools,
  evidenceAfterToolCall,
  evidenceBeforeToolCall,
  EVIDENCE_POLICY_ID,
} from "../src/index.ts";

export const gelatoEvidenceBundleArtifactStore = createInMemoryEvidenceBundleArtifactStoreV1();

export const gelatoEvidenceExtension = {
  name: "gelato-pi-evidence",
  policyId: EVIDENCE_POLICY_ID,
  tools: createEvidenceTools({ evidenceBundleArtifactStore: gelatoEvidenceBundleArtifactStore }),
  beforeToolCall: evidenceBeforeToolCall,
  afterToolCall: evidenceAfterToolCall,
};

/** @deprecated Use gelatoEvidenceBundleArtifactStore. */
export const oncoloopEvidenceBundleArtifactStore = gelatoEvidenceBundleArtifactStore;
/** @deprecated Use gelatoEvidenceExtension. */
export const oncoloopEvidenceExtension = gelatoEvidenceExtension;

export default gelatoEvidenceExtension;
