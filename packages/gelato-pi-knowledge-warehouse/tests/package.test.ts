import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadPromptTemplates, loadSkills } from "@earendil-works/pi-agent-core";
import { NodeExecutionEnv } from "../../../pi-agent/src/harness/env/nodejs.ts";
import { KNOWLEDGE_WAREHOUSE_RUNTIME_TOOL_NAMES } from "@gelato/schemas";

const expectedTools = [
  "pi_knowledge_warehouse.register_source",
  "pi_knowledge_warehouse.ingest_document",
  "pi_knowledge_warehouse.validate_entry",
  "pi_knowledge_warehouse.search_document_rag",
  "pi_knowledge_warehouse.query_structured_rule",
  "pi_knowledge_warehouse.get_guideline_claims",
  "pi_knowledge_warehouse.get_drug_label",
  "pi_knowledge_warehouse.get_regulatory_gate",
  "pi_knowledge_warehouse.literature_search",
  "pi_knowledge_warehouse.retraction_check",
  "pi_knowledge_warehouse.web_context_search",
  "pi_knowledge_warehouse.get_cohort_pattern",
  "pi_knowledge_warehouse.build_context",
  "pi_knowledge_warehouse.audit_freshness",
];

describe("pi-knowledge-warehouse package manifest", () => {
  it("declares stable pi package distribution fields", () => {
    const pkg = JSON.parse(fs.readFileSync("packages/gelato-pi-knowledge-warehouse/package.json", "utf8"));
    expect(pkg.name).toBe("@gelato/pi-knowledge-warehouse");
    expect(pkg.keywords).toEqual(expect.arrayContaining(["pi-package", "gelato", "knowledge-warehouse", "clinical-ai"]));
    expect(pkg.main).toBe("./dist/src/index.js");
    expect(pkg.types).toBe("./dist/src/index.d.ts");
    expect(pkg.exports["."].import).toBe("./dist/src/index.js");
    expect(pkg.files).toEqual(["dist", "src", "extensions", "skills", "prompts", "docs"]);
    expect(pkg.pi).toEqual({ extensions: ["./extensions"], skills: ["./skills"], prompts: ["./prompts"] });
    expect(pkg.peerDependencies["@earendil-works/pi-agent-core"]).toBe("*");
    expect(pkg.peerDependencies["@earendil-works/pi-ai"]).toBe("*");
    expect(pkg.peerDependencies["@gelato/schemas"]).toBe("*");
    expect(pkg.peerDependencies.typebox).toBe("*");
  });

  it("keeps pi resources loadable from source paths", async () => {
    const root = "packages/gelato-pi-knowledge-warehouse";
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    for (const relPath of [...pkg.pi.extensions, ...pkg.pi.skills, ...pkg.pi.prompts]) {
      expect(relPath).not.toContain("dist");
      expect(fs.existsSync(path.join(root, relPath))).toBe(true);
    }
    const env = new NodeExecutionEnv({ cwd: path.resolve(root) });
    const skills = await loadSkills(env, "./skills");
    const prompts = await loadPromptTemplates(env, "./prompts");
    expect(skills.diagnostics).toEqual([]);
    expect(skills.skills.map((skill) => skill.name)).toContain("gelato-knowledge-warehouse");
    expect(prompts.diagnostics).toEqual([]);
    expect(prompts.promptTemplates.map((prompt) => prompt.name)).toContain("knowledge-context-render");
  });

  it("loads the source extension with stable public tools and no network side effects", async () => {
    const extensionModule = await import("../extensions/gelato-knowledge-warehouse.ts");
    const extension = extensionModule.default;
    expect(extension.name).toBe("gelato-pi-knowledge-warehouse");
    expect(extension.policyId).toBe("oncoloop-pi-knowledge-warehouse-v1");
    expect(extension.tools.map((tool: { name: string }) => tool.name)).toEqual(expectedTools);
    expect(extension.tools.map((tool: { name: string }) => tool.name)).toEqual([...KNOWLEDGE_WAREHOUSE_RUNTIME_TOOL_NAMES]);
    expect(typeof extension.beforeToolCall).toBe("function");
    expect(typeof extension.afterToolCall).toBe("function");
  });
});
