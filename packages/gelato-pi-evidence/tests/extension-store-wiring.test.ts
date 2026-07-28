import { describe, expect, it } from "vitest";
import {
  oncoloopEvidenceBundleArtifactStore,
  oncoloopEvidenceExtension,
} from "../extensions/gelato-evidence.ts";

describe("pi-evidence extension artifact store wiring", () => {
  it("persists and reads back repeated bundle calls through one extension-lifetime store", async () => {
    const bundleTool = oncoloopEvidenceExtension.tools.find(
      (candidate) => candidate.name === "pi_evidence.build_evidence_bundle",
    );
    expect(bundleTool).toBeDefined();

    const args = {
      case_id: "synthetic_case_0001",
      query: "ATC B01A anticoagulant",
      case_domains: ["medication"],
      policy_mode: "model_facing",
    };
    const first = await bundleTool!.execute("extension-store-first", args);
    const second = await bundleTool!.execute("extension-store-second", args);

    expect(first.details.status).toBe("passed");
    expect(second.details.status).toBe("passed");
    expect(second.details.evidence_bundle_ref).toBe(first.details.evidence_bundle_ref);

    const persisted = await oncoloopEvidenceBundleArtifactStore.resolve(first.details.evidence_bundle_ref!);
    expect(persisted?.evidence_bundle_ref).toBe(first.details.evidence_bundle_ref);
    expect(persisted?.bundle.canonical.case_events.included.length).toBeGreaterThan(0);

    for (const result of [first, second]) {
      const modelFacing = JSON.stringify(result);
      expect(modelFacing).not.toContain("evidence_bundle_artifact");
      expect(modelFacing).not.toContain('"canonical"');
      expect(modelFacing).not.toContain('"projection"');
      expect(modelFacing).not.toMatch(/sha256:[0-9a-f]{64}/);
    }
  });
});
