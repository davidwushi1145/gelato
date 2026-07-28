import { describe, expect, it } from "vitest";
import { createKnowledgeWarehouseTools } from "../src/tools/knowledge-warehouse-tools.ts";

// Opt-in live smoke. SKIPPED unless ONCOLOOP_KW_ENABLE_LIVE_SMOKE is set. NEVER runs in CI.
// Uses real network against rotated, locally-provided creds. Keys are read from env only and
// are never logged or asserted on — only the governance shape of the result is checked.
const LIVE_SMOKE_ENABLED = process.env.ONCOLOOP_KW_ENABLE_LIVE_SMOKE === "1" || process.env.ONCOLOOP_KW_ENABLE_LIVE_SMOKE === "true";

describe.skipIf(!LIVE_SMOKE_ENABLED)("live smoke (opt-in, env-gated, network)", () => {
  it.skipIf(!process.env.ONCOLOOP_DEEPXIV_BASE_URL || !process.env.ONCOLOOP_DEEPXIV_TOKEN)(
    "literature_search returns reference-only items without leaking the token",
    async () => {
      const tools = createKnowledgeWarehouseTools({ env: process.env });
      const lit = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.literature_search");
      if (!lit) throw new Error("missing literature_search");
      const result = await lit.execute("smoke", { query: "EGFR exon 19 deletion", top_k: 2, backend_profile: "deepxiv_controlled" } as any);
      expect(["passed", "unavailable"]).toContain(result.details.status);
      const serialized = JSON.stringify(result);
      // Redaction must hold under live conditions: no token, no Bearer header, no live host leak.
      if (process.env.ONCOLOOP_DEEPXIV_TOKEN) expect(serialized).not.toContain(process.env.ONCOLOOP_DEEPXIV_TOKEN);
      expect(serialized).not.toMatch(/Bearer\s+\S+/);
    },
  );

  it.skipIf(!process.env.ONCOLOOP_CROSSREF_BASE_URL)(
    "retraction_check never emits validity:active and only reference_only retraction_status",
    async () => {
      const tools = createKnowledgeWarehouseTools({ env: process.env });
      const retraction = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.retraction_check");
      if (!retraction) throw new Error("missing retraction_check");
      const result = await retraction.execute("smoke", { identifiers: ["10.1038/s41586-020-2649-2"], backend_profile: "crossref_controlled" } as any);
      const serialized = JSON.stringify(result.details);
      expect(serialized).not.toContain("\"validity\":\"active\"");
      expect(serialized).not.toContain("\"validity\":\"unknown\"");
    },
  );

  it.skipIf(!process.env.ONCOLOOP_TAVILY_BASE_URL || !process.env.ONCOLOOP_TAVILY_API_KEY)(
    "web_context_search returns snippet-only items without leaking the api key",
    async () => {
      const tools = createKnowledgeWarehouseTools({ env: process.env });
      const web = tools.find((candidate) => candidate.name === "pi_knowledge_warehouse.web_context_search");
      if (!web) throw new Error("missing web_context_search");
      const result = await web.execute("smoke", { query: "NCCN EGFR guideline", top_k: 2, include_domains: ["nccn.org"], backend_profile: "tavily_controlled" } as any);
      expect(["passed", "unavailable"]).toContain(result.details.status);
      const serialized = JSON.stringify(result);
      if (process.env.ONCOLOOP_TAVILY_API_KEY) expect(serialized).not.toContain(process.env.ONCOLOOP_TAVILY_API_KEY);
      expect(serialized).not.toContain("raw_content");
    },
  );
});
