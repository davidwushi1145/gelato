import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveSemanticConfig } from "../src/config.ts";

describe("resolveSemanticConfig", () => {
  it("resolves bundle and relative TOML paths while explicit roots win", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "semantic-config-"));
    const bundle = path.join(dir, "bundle");
    fs.mkdirSync(bundle, { recursive: true });
    const config = path.join(dir, "semantic.toml");
    fs.writeFileSync(config, '[paths]\nsemantic_root = "semantic-rel"\ntop5_root = "top5-rel"\n');
    const resolved = resolveSemanticConfig({ ONCOLOOP_SEMANTIC_BUNDLE_ROOT: bundle, ONCOLOOP_SEMANTIC_CONFIG: config }, dir);
    expect(resolved.semanticRoot).toBe(path.join(fs.realpathSync(bundle), "semantic-rel"));
    expect(resolved.top5Root).toBe(path.join(fs.realpathSync(bundle), "top5-rel"));
    const explicit = resolveSemanticConfig({ ONCOLOOP_SEMANTIC_BUNDLE_ROOT: bundle, ONCOLOOP_SEMANTIC_ROOT: "explicit-semantic", ONCOLOOP_TOP5_ROOT: "explicit-top5" }, dir);
    expect(explicit.semanticRoot).toBe(path.resolve(dir, "explicit-semantic"));
    expect(explicit.top5Root).toBe(path.resolve(dir, "explicit-top5"));
  });

  it("uses data/outputs bundle defaults and honors top-level snake_case JSON roots", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "semantic-config-json-"));
    const bundle = path.join(dir, "bundle");
    fs.mkdirSync(bundle, { recursive: true });
    const defaults = resolveSemanticConfig({ ONCOLOOP_SEMANTIC_BUNDLE_ROOT: bundle }, dir);
    expect(defaults.semanticRoot).toBe(path.join(fs.realpathSync(bundle), "data", "outputs", "benchmark_top5_cancer_semantic_concepts_v1"));
    expect(defaults.top5Root).toBe(path.join(fs.realpathSync(bundle), "data", "outputs", "benchmark_top5_cancer_types_v1"));

    const config = path.join(dir, "semantic.json");
    fs.writeFileSync(config, JSON.stringify({ semantic_root: "json-semantic", top5_root: "json-top5" }));
    const resolved = resolveSemanticConfig({ ONCOLOOP_SEMANTIC_CONFIG: config }, dir);
    expect(resolved.semanticRoot).toBe(path.join(fs.realpathSync(dir), "json-semantic"));
    expect(resolved.top5Root).toBe(path.join(fs.realpathSync(dir), "json-top5"));
  });

});
