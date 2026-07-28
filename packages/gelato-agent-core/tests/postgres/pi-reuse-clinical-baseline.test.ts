import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  fauxAssistantMessage,
  fauxToolCall,
  registerFauxProvider,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { createSyntheticPublicCasePackStore } from "../../src/adapters/synthetic-public-case-pack-store.js";
import { runSyntheticAgent } from "../../src/runtime/synthetic-agent-runner.js";
import { describePostgres } from "./test-database.js";

interface ClinicalBaselineCase {
  readonly case_id: string;
  readonly terminal_class: "ClinicalTerminal";
  readonly package_kind: string;
}

interface ClinicalBaseline {
  readonly schema_version: string;
  readonly baseline_commit: string;
  readonly deterministic_test_provider: {
    readonly profile: string;
    readonly version: string;
  };
  readonly runner_config_sha256: string;
  readonly cases: readonly ClinicalBaselineCase[];
}

const workspaceRoot = process.cwd();
const publicRoot = resolve(workspaceRoot, "examples/synthetic/synthetic_case_pack_v1");
const baselinePath = resolve(
  workspaceRoot,
  "packages/gelato-agent-core/tests/fixtures/pi-reuse-clinical-baseline.v1.json",
);
const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as ClinicalBaseline;

describe("immutable Synthetic clinical baseline fixture", () => {
  it("contains exactly the ten current public cases and public-safe terminal fields", async () => {
    expect(baseline).toMatchObject({
      schema_version: "pi_reuse_clinical_baseline.v1",
      baseline_commit: "846b03fe7f6608e73d0d3f510e3ec3d342ce7167",
      deterministic_test_provider: { profile: "faux", version: "faux-1" },
      runner_config_sha256: "494687e03e4c2d01b222d1ecc4f26396dabf060a615bd9e71a590d915e71e23c",
    });
    expect(baseline.runner_config_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(baseline.cases).toHaveLength(10);
    expect(new Set(baseline.cases.map((entry) => entry.case_id))).toHaveLength(10);
    expect(baseline.cases.every((entry) => Object.keys(entry).sort().join(",")
      === "case_id,package_kind,terminal_class")).toBe(true);

    const { store } = await createSyntheticPublicCasePackStore(publicRoot);
    const publicCaseIds = (await store.listCases()).map((entry) => entry.case_id).sort();
    expect(baseline.cases.map((entry) => entry.case_id).sort()).toEqual(publicCaseIds);
  });
});

describePostgres("Synthetic clinical terminal baseline", () => {
  it.sequential("matches every case one-to-one without missing or extra outcomes", async () => {
    const actual: ClinicalBaselineCase[] = [];
    for (const expected of baseline.cases) {
      const faux = registerFauxProvider();
      faux.setResponses([
        fauxAssistantMessage(
          fauxToolCall("run_synthetic_reference_scenario", {}, { id: `pi-reuse-baseline-${expected.case_id}` }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage("Synthetic baseline scenario completed."),
      ]);
      try {
        const result = await runSyntheticAgent({
          databaseUrl: process.env.DATABASE_URL!,
          apiKey: "pi-reuse-clinical-baseline-key",
          baseUrl: "https://example.invalid/v1",
          caseId: expected.case_id,
          workspaceRoot,
        }, { model: faux.getModel() });
        actual.push({
          case_id: result.caseId,
          terminal_class: result.outcome.kind,
          package_kind: result.outcome.packageKind,
        });
      } finally {
        faux.unregister();
      }
    }

    expect(actual).toHaveLength(10);
    expect(new Set(actual.map((entry) => entry.case_id))).toHaveLength(10);
    expect([...actual].sort((left, right) => left.case_id.localeCompare(right.case_id)))
      .toEqual([...baseline.cases].sort((left, right) => left.case_id.localeCompare(right.case_id)));
  }, 1_200_000);
});
