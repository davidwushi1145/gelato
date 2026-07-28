import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { KNOWLEDGE_WAREHOUSE_ACTIONS } from "@gelato/schemas";
import { knowledgeWarehouseBeforeToolCall } from "../src/guardrails.ts";
import { FIXTURE_REFERENCE_DATE, makeFixtureFreshness } from "../src/fixture-freshness.ts";

function readAllFiles(root: string, predicate: (file: string) => boolean): string {
  const chunks: string[] = [];
  const ignoredDirs = new Set([".git", ".omc", ".omx", "coverage", "dist", "node_modules"]);
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!ignoredDirs.has(entry.name)) walk(full);
      }
      else if (predicate(full)) chunks.push(fs.readFileSync(full, "utf8"));
    }
  };
  walk(root);
  return chunks.join("\n");
}

function beforeContext(name: string, args: unknown) {
  return { toolCall: { name }, args, assistantMessage: {} as any, context: {} as any };
}

describe("knowledge warehouse contract and docs DoD", () => {
  it("has docs for every canonical tool alias plus schema ADR README changelog and prompt disclaimer", () => {
    for (const action of KNOWLEDGE_WAREHOUSE_ACTIONS) {
      expect(fs.existsSync(`packages/gelato-pi-knowledge-warehouse/docs/tools/gelato_kw_${action}.md`)).toBe(true);
    }
    expect(fs.existsSync("packages/gelato-pi-knowledge-warehouse/docs/schemas/knowledge_entry.md")).toBe(true);
    expect(fs.existsSync("packages/gelato-pi-knowledge-warehouse/docs/adr/ADR-0001-knowledge-warehouse-mvp.md")).toBe(true);
    const readme = fs.readFileSync("packages/gelato-pi-knowledge-warehouse/README.md", "utf8");
    const prompt = fs.readFileSync("packages/gelato-pi-knowledge-warehouse/prompts/knowledge-context-render.md", "utf8");
    expect(readme).toContain("For clinician review only. Not for autonomous order entry.");
    expect(prompt).toContain("Knowledge Context Render Prompt v1");
    expect(prompt).toContain("For clinician review only. Not for autonomous order entry.");
    expect(fs.existsSync("packages/gelato-pi-knowledge-warehouse/CHANGELOG.md")).toBe(true);
  });

  it("keeps package source/docs/tests free of live host and secret examples", () => {
    const text = readAllFiles("packages/gelato-pi-knowledge-warehouse", (file) => /\.(ts|md|json)$/.test(file));
    const forbiddenLiveIp = ["10", "19", "135", "134"].join(".");
    const forbiddenSwaggerPort = ["8080", "swagger"].join("/");
    expect(text).not.toContain(forbiddenLiveIp);
    expect(text).not.toContain(forbiddenSwaggerPort);
    const apiKeyEnvName = ["ONCOLOOP", "WEKNORA", "API", "KEY"].join("_");
    const committedApiKeyAssignment = new RegExp(`${apiKeyEnvName}=\\S+`);
    expect(text).not.toMatch(committedApiKeyAssignment);
  });

  it("allows new live-backend env var names but forbids assigned secret values or live hosts", () => {
    const text = readAllFiles("packages/gelato-pi-knowledge-warehouse", (file) => /\.(ts|md|json)$/.test(file));
    // New env var NAMES are permitted as identifiers; assigned secret VALUES are not.
    const envVarNames = [
      ["ONCOLOOP", "DEEPXIV", "TOKEN"].join("_"),
      ["ONCOLOOP", "TAVILY", "API", "KEY"].join("_"),
      ["ONCOLOOP", "CROSSREF", "MAILTO"].join("_"),
      ["ONCOLOOP", "PUBMED", "API", "KEY"].join("_"),
    ];
    for (const name of envVarNames) {
      const committedAssignment = new RegExp(`${name}=\\S+`);
      expect(text).not.toMatch(committedAssignment);
    }
    // No live host topology of the new backends may appear in source/docs/tests.
    const forbiddenLiveHosts = [
      ["data", "rag", "ac", "cn"].join("."),
      ["api", "crossref", "org"].join("."),
      ["eutils", "ncbi", "nlm", "nih", "gov"].join("."),
      ["api", "tavily", "com"].join("."),
    ];
    for (const host of forbiddenLiveHosts) {
      expect(text).not.toContain(host);
    }
    // No bare Tavily token value (fixed `tvly-` prefix) may be committed.
    const forbiddenTavilyToken = new RegExp(`${["tvly", ""].join("-")}[A-Za-z0-9_-]+`);
    expect(text).not.toMatch(forbiddenTavilyToken);
  });

  it("keeps root .pi/settings.json object-form and points at real workspace paths", () => {
    const settings = JSON.parse(fs.readFileSync(".pi/settings.json", "utf8"));
    expect(settings.npmCommand).toEqual(["mise", "exec", "node@22", "--", "npm"]);
    expect(Array.isArray(settings.packages)).toBe(true);
    for (const pkg of settings.packages) {
      expect(typeof pkg).toBe("object");
      expect(fs.existsSync(pkg.source)).toBe(true);
    }
    expect(settings.packages.map((pkg: { source: string }) => pkg.source)).toEqual(expect.arrayContaining([
      "./packages/gelato-pi-knowledge-warehouse",
      "./packages/gelato-schemas",
    ]));
  });

  it("wires root workspace scripts for schemas and knowledge warehouse", () => {
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
    expect(pkg.workspaces).toEqual(expect.arrayContaining(["packages/gelato-schemas", "packages/gelato-pi-knowledge-warehouse"]));
    expect(pkg.scripts["build:schemas"]).toContain("packages/gelato-schemas/tsconfig.build.json");
    expect(pkg.scripts["test:schemas"]).toContain("packages/gelato-schemas");
    expect(pkg.scripts["build:knowledge-warehouse"]).toContain("packages/gelato-pi-knowledge-warehouse/tsconfig.build.json");
    expect(pkg.scripts["test:knowledge-warehouse"]).toContain("packages/gelato-pi-knowledge-warehouse");
    expect(pkg.scripts.verify).toContain("test:knowledge-warehouse");
  });

  it("codifies governance for schema handoff redaction future live writes and ADR-0003 capability handoff", () => {
    const adr1 = fs.readFileSync("packages/gelato-pi-knowledge-warehouse/docs/adr/ADR-0001-knowledge-warehouse-mvp.md", "utf8");
    const adr3 = fs.readFileSync("packages/gelato-pi-knowledge-warehouse/docs/adr/ADR-0003-governed-context-capability-ref-handoff.md", "utf8");
    const readme = fs.readFileSync("packages/gelato-pi-knowledge-warehouse/README.md", "utf8");
    const publicPackages = fs.readFileSync("docs/packages.md", "utf8");
    const evidenceReadme = fs.readFileSync("packages/gelato-pi-evidence/README.md", "utf8");
    const text = `${adr1}
${adr3}
${readme}
${publicPackages}
${evidenceReadme}`;

    expect(text).toContain("Schema handoff governance");
    expect(text).toContain("@gelato/schemas");
    expect(text).toContain("pi-agent");
    expect(text).toContain("@earendil-works/pi-agent-core");
    expect(text).toContain("snapshot orchestrator");
    expect(text).toContain("Contract tests");
    expect(text).toContain("Centralized redaction governance");
    expect(text).toContain("new backend identifier family");
    expect(text).toContain("regression test");
    expect(text).toContain("Live-write governance");
    expect(text).toContain("dedicated write adapter");
    expect(text).toContain("Do not widen the search/query adapter");
    expect(text).toContain("hidden writes");
    expect(text).toContain('artifact_store_interface_path = "pi-agent/src/gelato/knowledge-context-artifact-store.ts"');
    expect(text).toContain('resolver_factory_path = "pi-agent/src/gelato/knowledge-context-resolver-factory.ts"');
    expect(text).toContain("INVALID_KNOWLEDGE_CONTEXT_REF");
    expect(text).toContain("KNOWLEDGE_CONTEXT_UNAVAILABLE");
    expect(text).toContain("^kwctx_v1_[A-Za-z0-9_-]{43}$");
    expect(text).toContain("KNOWLEDGE_CONTEXT_LIMITS_V1");
    expect(text).toContain("ADR-0003");
  });

  it("enforces hard-rules at beforeToolCall as a second seam", async () => {
    const baseEntry = {
      entry_id: "entry_1",
      source_type: "literature",
      trust_tier: "authoritative",
      freshness: makeFixtureFreshness(FIXTURE_REFERENCE_DATE),
      privacy_class: "public",
      evidence_role: "can_drive_recommendation",
      record_kind: "claim",
      representation: "structured",
      region: "US",
      validity: "active",
      provenance: { citation: "fixture:entry_1" },
      payload: {},
    };
    const invalid = await knowledgeWarehouseBeforeToolCall(beforeContext("pi_knowledge_warehouse.validate_entry", { entry: baseEntry }) as any);
    expect(invalid?.block).toBe(true);
    expect(invalid?.reason).toContain("literature");
    const blockedButValid = await knowledgeWarehouseBeforeToolCall(beforeContext("pi_knowledge_warehouse.validate_entry", { entry: { ...baseEntry, evidence_role: "reference_only", blocked: true } }) as any);
    expect(blockedButValid).toBeUndefined();
  });
});
