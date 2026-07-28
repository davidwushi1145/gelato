import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, beforeEach } from "vitest";
import { createSemanticAfterToolCall, createSemanticBeforeToolCall } from "../src/guardrails.ts";
import { clearValidationToken, recordValidationToken } from "../src/validation-state.ts";
import { resolveSemanticConfig } from "../src/config.ts";

function makeEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "semantic-guard-"));
  const semanticRoot = path.join(dir, "semantic");
  const top5Root = path.join(dir, "top5");
  fs.mkdirSync(path.join(semanticRoot, "audits"), { recursive: true });
  fs.mkdirSync(top5Root, { recursive: true });
  fs.writeFileSync(path.join(semanticRoot, "audits", "medication_atc_feature_safety_audit_v1.json"), "{}\n");
  fs.writeFileSync(path.join(semanticRoot, "audits", "medication_atc_release_integrity_audit_v1.json"), "{}\n");
  fs.writeFileSync(path.join(semanticRoot, "MANIFEST.sha256.jsonl"), "semantic-manifest  *audits/medication_atc_release_integrity_audit_v1.json\n");
  fs.writeFileSync(path.join(top5Root, "top5_cancer_types_manifest.json"), "{}\n");
  fs.writeFileSync(path.join(top5Root, "top5_subset_audit.json"), "{}\n");
  return { ONCOLOOP_SEMANTIC_ROOT: semanticRoot, ONCOLOOP_TOP5_ROOT: top5Root, ONCOLOOP_SEMANTIC_CLI: "fake-cli" };
}

function context(toolName: string, args: unknown = {}) {
  return {
    toolCall: { type: "toolCall", id: "call-1", name: toolName, arguments: args },
    args,
    assistantMessage: { role: "assistant", content: [], api: "faux", provider: "faux", model: "faux", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "toolUse", timestamp: Date.now() },
    context: { systemPrompt: "", messages: [] },
  } as never;
}

describe("semantic beforeToolCall guardrail", () => {
  beforeEach(() => clearValidationToken());

  it("allows non-validate semantic calls when a token exists and leaves re-probe freshness to tool execution", async () => {
    const env = makeEnv();
    const config = resolveSemanticConfig(env);
    recordValidationToken(config, { passed: true }, { executableHash: "sha256:exe", versionHash: "sha256:probed" });
    const before = createSemanticBeforeToolCall(env);
    await expect(before(context("semantic_get_staging_summary"))).resolves.toBeUndefined();
  });

  it("blocks non-validate semantic calls when no validation token exists", async () => {
    const before = createSemanticBeforeToolCall(makeEnv());
    await expect(before(context("semantic_get_staging_summary"))).resolves.toMatchObject({ block: true });
  });

  it("blocks denied path segments even for validate calls", async () => {
    const before = createSemanticBeforeToolCall(makeEnv());
    await expect(before(context("semantic_validate_release", { path: "/x/sealed_oracles/y" }))).resolves.toMatchObject({ block: true });
  });
});


describe("semantic afterToolCall guardrail", () => {
  it("stamps hook-wrapped semantic errors as failed by default", async () => {
    const after = createSemanticAfterToolCall();
    await expect(after({
      ...context("semantic_get_staging_summary"),
      result: { content: [{ type: "text", text: "stale validation token" }], details: {} },
      isError: true,
    } as never)).resolves.toMatchObject({
      details: {
        policyId: "oncoloop-clinical-semantic-v1",
        toolName: "semantic_get_staging_summary",
        status: "failed",
      },
    });
  });
});
