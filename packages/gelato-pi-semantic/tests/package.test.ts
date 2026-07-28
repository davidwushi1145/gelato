import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadPromptTemplates, loadSkills } from "@earendil-works/pi-agent-core";
import { NodeExecutionEnv } from "../../../pi-agent/src/harness/env/nodejs.ts";

describe("pi package manifest", () => {
  it("declares pi package resources and peer deps", () => {
    const pkg = JSON.parse(fs.readFileSync("packages/gelato-pi-semantic/package.json", "utf8"));
    expect(pkg.keywords).toContain("pi-package");
    expect(pkg.pi).toEqual({ extensions: ["./extensions"], skills: ["./skills"], prompts: ["./prompts"] });
    expect(pkg.main).toBe("./dist/src/index.js");
    expect(pkg.exports["."].import).toBe("./dist/src/index.js");
    expect(pkg.files).toContain("dist");
    expect(pkg.files).toContain("src");
    expect(pkg.files).toContain("extensions");
    expect(pkg.files).toContain("bin");
    expect(pkg.files).toContain("python/clinical-semantic-read-layer/semantic_read_layer");
    expect(pkg.files.some((entry: string) => entry.includes("/tests"))).toBe(false);
    expect(pkg.bin).toEqual({ "clinical-semantic-read-layer": "./bin/clinical-semantic-read-layer.js" });
    expect(pkg.scripts.prepack).toBe("npm run build");
    expect(pkg.peerDependencies["@earendil-works/pi-agent-core"]).toBe("*");
    expect(pkg.peerDependencies["@earendil-works/pi-ai"]).toBe("*");
    expect(pkg.peerDependencies.typebox).toBe("*");
  });

  it("keeps pi resources loadable from a fresh git/path package without prebuilt dist", () => {
    const root = "packages/gelato-pi-semantic";
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    for (const relPath of [...pkg.pi.extensions, ...pkg.pi.skills, ...pkg.pi.prompts]) {
      expect(relPath).not.toContain("dist");
      expect(fs.existsSync(path.join(root, relPath))).toBe(true);
    }
    expect(fs.existsSync(path.join(root, "extensions", "gelato-semantic.ts"))).toBe(true);
  });

  it("loads declared skills and prompts through pi-agent resource loaders", async () => {
    const env = new NodeExecutionEnv({ cwd: path.resolve("packages/gelato-pi-semantic") });
    const skills = await loadSkills(env, "./skills");
    const prompts = await loadPromptTemplates(env, "./prompts");
    expect(skills.diagnostics).toEqual([]);
    expect(skills.skills.map((skill) => skill.name)).toContain("clinical-semantic");
    expect(prompts.diagnostics).toEqual([]);
    expect(prompts.promptTemplates.map((prompt) => prompt.name)).toContain("landmark-semantic");
  });

  it("loads the source pi extension shape used by git/path installs", async () => {
    const extensionModule = await import("../extensions/gelato-semantic.ts");
    const extension = extensionModule.default;
    expect(extension.name).toBe("gelato-clinical-semantic");
    expect(extension.policyId).toBe("oncoloop-clinical-semantic-v1");
    expect(extension.tools.map((tool) => tool.name)).toEqual([
      "semantic_validate_release",
      "semantic_get_staging_summary",
      "semantic_audit_manifest_summary",
      "semantic_get_landmark_agent_pack",
      "semantic_get_medication_atc_features",
      "semantic_get_report_only_inventory",
    ]);
    expect(typeof extension.beforeToolCall).toBe("function");
    expect(typeof extension.afterToolCall).toBe("function");
  });

  it("vendors the Python clinical-semantic-read-layer CLI source and sidecar docs", () => {
    const root = "packages/gelato-pi-semantic";
    const cliWrapper = path.join(root, "bin", "clinical-semantic-read-layer.js");
    expect(fs.existsSync(cliWrapper)).toBe(true);
    if (process.platform !== "win32") {
      expect(fs.statSync(cliWrapper).mode & 0o111).not.toBe(0);
    }
    expect(fs.existsSync(path.join(root, "python", "clinical-semantic-read-layer", "pyproject.toml"))).toBe(true);
    expect(fs.existsSync(path.join(root, "python", "clinical-semantic-read-layer", "semantic_read_layer", "cli.py"))).toBe(true);
    expect(fs.existsSync(path.join(root, "docs", "clinical_semantic_read_layer_cli.md"))).toBe(true);
    const bundleDocs = fs.readFileSync(path.join(root, "docs", "semantic_bundles.md"), "utf8");
    expect(bundleDocs).toContain("Data composition");
    expect(bundleDocs).toContain("Future update procedure");
  });
});
