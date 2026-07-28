import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadPromptTemplates, loadSkills } from "@earendil-works/pi-agent-core";
import { NodeExecutionEnv } from "../../../pi-agent/src/harness/env/nodejs.ts";
import { PrepareKnowledgeIngestParams, SearchKnowledgeEvidenceParams, UpsertKnowledgeCollectionParams } from "../src/schemas.ts";

const expectedTools = [
  "pi_evidence.list_cases",
  "pi_evidence.load_case",
  "pi_evidence.get_case_timeline",
  "pi_evidence.search_case_events",
  "pi_evidence.get_semantic_features",
  "pi_evidence.prepare_knowledge_ingest",
  "pi_evidence.upsert_knowledge_collection",
  "pi_evidence.search_knowledge_evidence",
  "pi_evidence.audit_evidence_policy",
  "pi_evidence.build_evidence_bundle",
];

describe("pi-evidence package manifest", () => {
  it("declares stable pi package distribution fields", () => {
    const pkg = JSON.parse(fs.readFileSync("packages/gelato-pi-evidence/package.json", "utf8"));
    expect(pkg.name).toBe("@gelato/pi-evidence");
    expect(pkg.keywords).toEqual(expect.arrayContaining(["pi-package", "gelato", "evidence", "clinical-ai"]));
    expect(pkg.main).toBe("./dist/src/index.js");
    expect(pkg.types).toBe("./dist/src/index.d.ts");
    expect(pkg.exports["."].import).toBe("./dist/src/index.js");
    expect(pkg.exports["."].types).toBe("./dist/src/index.d.ts");
    expect(pkg.files).toEqual(["dist", "src", "extensions", "skills", "prompts", "docs"]);
    expect(pkg.files).not.toContain("bin");
    expect(pkg.files).not.toContain("python");
    expect(pkg.pi).toEqual({ extensions: ["./extensions"], skills: ["./skills"], prompts: ["./prompts"] });
    expect(pkg.scripts.prepack).toBe("npm run build");
    expect(pkg.peerDependencies["@earendil-works/pi-agent-core"]).toBe("*");
    expect(pkg.peerDependencies["@earendil-works/pi-ai"]).toBe("*");
    expect(pkg.peerDependencies.typebox).toBe("*");
  });

  it("keeps pi resources loadable from source paths", async () => {
    const root = "packages/gelato-pi-evidence";
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    for (const relPath of [...pkg.pi.extensions, ...pkg.pi.skills, ...pkg.pi.prompts]) {
      expect(relPath).not.toContain("dist");
      expect(fs.existsSync(path.join(root, relPath))).toBe(true);
    }
    const env = new NodeExecutionEnv({ cwd: path.resolve(root) });
    const skills = await loadSkills(env, "./skills");
    const prompts = await loadPromptTemplates(env, "./prompts");
    expect(skills.diagnostics).toEqual([]);
    expect(skills.skills.map((skill) => skill.name)).toContain("gelato-evidence");
    expect(prompts.diagnostics).toEqual([]);
    expect(prompts.promptTemplates.map((prompt) => prompt.name)).toContain("evidence-bundle-render");
  });

  it("loads the source extension with stable public tools", async () => {
    const extensionModule = await import("../extensions/gelato-evidence.ts");
    const extension = extensionModule.default;
    expect(extension.name).toBe("gelato-pi-evidence");
    expect(extension.policyId).toBe("oncoloop-pi-evidence-v1");
    expect(extension.tools.map((tool: { name: string }) => tool.name)).toEqual(expectedTools);
    expect(typeof extension.beforeToolCall).toBe("function");
    expect(typeof extension.afterToolCall).toBe("function");
  });

  it("keeps stable public contract backend-abstract and closed where surfaced", () => {
    const sourceSurface = [
      fs.readFileSync("packages/gelato-pi-evidence/src/types.ts", "utf8"),
      fs.readFileSync("packages/gelato-pi-evidence/src/schemas.ts", "utf8"),
    ].join("\n");
    expect(sourceSurface).not.toMatch(/fhir_resource|omop_row|weknora/i);
    expect(UpsertKnowledgeCollectionParams.properties.backend_profile).toMatchObject({ enum: ["local_dev_index", "fixture_local", "test_controlled"] });
    expect(PrepareKnowledgeIngestParams.properties.documents.items.properties.metadata.additionalProperties).toBe(false);
    expect(SearchKnowledgeEvidenceParams.properties.filters.additionalProperties).toBe(false);
  });

  it("does not ship local ralplan paths in package docs", () => {
    const docs = fs.readdirSync("packages/gelato-pi-evidence/docs")
      .map((file) => fs.readFileSync(path.join("packages/gelato-pi-evidence/docs", file), "utf8"))
      .join("\n");
    expect(docs).not.toContain("/Users/tsy/.omx/plans");
  });
});
