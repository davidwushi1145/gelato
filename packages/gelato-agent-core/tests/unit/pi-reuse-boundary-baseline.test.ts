import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { canonicalizeJsonV1, sha256HexCanonicalJsonV1 } from "@gelato/schemas";
import { describe, expect, it } from "vitest";
import { canonicalJson, deriveRunId, type SemanticRunIdentity } from "../../src/index.js";

interface SourceExpectation {
  readonly path: string;
  readonly includes: readonly string[];
  readonly excludes: readonly string[];
}

interface BoundaryBaseline {
  readonly schema_version: string;
  readonly baseline_commit: string;
  readonly package_boundaries: {
    readonly pi_agent: {
      readonly exports: readonly string[];
      readonly files: readonly string[];
    };
    readonly source_exports: readonly SourceExpectation[];
  };
  readonly duplicate_inventory: readonly {
    readonly id: string;
    readonly path: string;
    readonly snippets: readonly string[];
  }[];
  readonly canonical_ownership: {
    readonly owner: SourceExpectation;
    readonly delegates: readonly SourceExpectation[];
  };
  readonly canonical_vectors: readonly {
    readonly name: string;
    readonly value: unknown;
    readonly canonical: string;
    readonly sha256_hex: string;
  }[];
  readonly domain_separated_vector: {
    readonly identity: SemanticRunIdentity;
    readonly run_id: string;
  };
  readonly raw_ref_exposure: readonly {
    readonly path: string;
    readonly snippets: readonly string[];
  }[];
}

const workspaceRoot = process.cwd();
const fixturePath = resolve(
  workspaceRoot,
  "packages/gelato-agent-core/tests/fixtures/pi-reuse-boundary-baseline.v1.json",
);
const baseline = JSON.parse(readFileSync(fixturePath, "utf8")) as BoundaryBaseline;

function source(path: string): string {
  return readFileSync(resolve(workspaceRoot, path), "utf8");
}

describe("pi reuse boundary baseline", () => {
  it("locks Gelato exports and the deprecated ONCOLOOP forwarding boundary", () => {
    const packageJson = JSON.parse(source("pi-agent/package.json")) as {
      readonly exports: Readonly<Record<string, unknown>>;
      readonly files: readonly string[];
    };
    expect(Object.keys(packageJson.exports)).toEqual(baseline.package_boundaries.pi_agent.exports);
    expect(packageJson.files).toEqual(baseline.package_boundaries.pi_agent.files);

    for (const expectation of baseline.package_boundaries.source_exports) {
      const bytes = source(expectation.path);
      for (const snippet of expectation.includes) expect(bytes).toContain(snippet);
      for (const snippet of expectation.excludes) expect(bytes).not.toContain(snippet);
    }
  });

  it("removes the characterized duplicate inventory and preserves canonical owner/delegate boundary", () => {
    expect(baseline.duplicate_inventory.map((entry) => entry.id)).toEqual([
      "agent_core_knowledge_ref_scope_and_resolver",
      "agent_core_case_pack_store_contract",
      "agent_core_synthetic_policy_filtering",
    ]);
    expect(existsSync(resolve(workspaceRoot, baseline.duplicate_inventory[0]!.path))).toBe(false);
    const composition = source(baseline.duplicate_inventory[1]!.path);
    expect(composition).not.toContain("CasePackStoreContract");
    expect(composition).not.toContain("ImmutableGovernedKnowledgeHost");
    const synthetic = source(baseline.duplicate_inventory[2]!.path);
    expect(synthetic).toContain("classifyEventPolicy");
    expect(synthetic).toContain("eventVisibleInMode");
    expect(synthetic).not.toContain('event.domain === "medication" && event.model_facing_allowed && !event.report_only');

    for (const expectation of [baseline.canonical_ownership.owner, ...baseline.canonical_ownership.delegates]) {
      const bytes = source(expectation.path);
      for (const snippet of expectation.includes) expect(bytes).toContain(snippet);
      for (const snippet of expectation.excludes) expect(bytes).not.toContain(snippet);
    }
  });

  it("locks successful shared and Agent Core canonical bytes", () => {
    expect(baseline.schema_version).toBe("pi_reuse_boundary_baseline.v1");
    expect(baseline.baseline_commit).toBe("846b03fe7f6608e73d0d3f510e3ec3d342ce7167");
    for (const vector of baseline.canonical_vectors) {
      expect(canonicalizeJsonV1(vector.value), vector.name).toBe(vector.canonical);
      expect(canonicalJson(vector.value), vector.name).toBe(vector.canonical);
      expect(sha256HexCanonicalJsonV1(vector.value), vector.name).toBe(vector.sha256_hex);
    }
    expect(deriveRunId(baseline.domain_separated_vector.identity))
      .toBe(baseline.domain_separated_vector.run_id);
  });

  it("permanently forbids durable knowledge capability exposure", () => {
    const harness = source("packages/gelato-agent-core/src/runtime/reference-scenario-harness.ts");
    const composition = source("packages/gelato-agent-core/src/runtime/composition-root.ts");
    expect(harness).not.toContain("knowledge_context_ref:");
    expect(harness).not.toContain('artifactKind: "knowledge_context"');
    expect(harness).not.toContain("deriveKnowledgeContextCapabilityRef");
    expect(composition).not.toContain("ImmutableGovernedKnowledgeHost");
    expect(source("packages/gelato-agent-core/src/adapters/knowledge-context-capability.ts"))
      .toContain("invokeEvidenceWithKnowledgeCapabilityV1");
  });
});
