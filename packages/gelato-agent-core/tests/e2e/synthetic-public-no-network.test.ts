import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createSyntheticPublicCasePackStore } from "../../src/adapters/synthetic-public-case-pack-store.js";
import { withReferenceGuards } from "../scenario/reference-guards.js";

describe("public synthetic no-network E2E", () => {
  it("loads both deterministic cases without network, database, model, or sidecar access", async () => {
    await withReferenceGuards("development", async (evidence) => {
      const { store, release } = await createSyntheticPublicCasePackStore(resolve(
        process.cwd(),
        "examples/synthetic/synthetic_case_pack_v1",
      ));
      const summaries = await store.listCases();
      expect(summaries.map((entry) => entry.case_id)).toEqual([
        "synthetic_case_0001",
        "synthetic_case_0002",
      ]);
      expect(summaries).toHaveLength(2);
      expect(release.caseReleaseDigest).toBe("b0fcb00aea9c0c64a9683d0c08819342b3026d1b9b2416ae640e4182eb694dc0");
      expect(evidence.networkAttempts).toEqual([]);
      expect(evidence.forbiddenFileAttempts).toEqual([]);
    });
  });
});
