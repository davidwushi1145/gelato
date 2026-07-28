import { describe, expect, it } from "vitest";
import { createEvidenceBeforeToolCall, createEvidenceAfterToolCall } from "../src/guardrails.ts";

function context(toolName: string, args: unknown = {}) {
  return {
    toolCall: { type: "toolCall", id: "call-1", name: toolName, arguments: args },
    args,
    assistantMessage: { role: "assistant", content: [], api: "faux", provider: "faux", model: "faux", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "toolUse", timestamp: Date.now() },
    context: { systemPrompt: "", messages: [] },
  } as never;
}

describe("evidence guardrails", () => {
  it("blocks denied arguments and unsafe raw mode", async () => {
    const before = createEvidenceBeforeToolCall();
    await expect(before(context("pi_evidence.load_case", { case_id: "../../sealed_oracles/x" }))).resolves.toMatchObject({ block: true });
    await expect(before(context("pi_evidence.load_case", { mode: "unsafe_raw" }))).resolves.toMatchObject({ block: true });
  });

  it("blocks uncontrolled apply upserts", async () => {
    const before = createEvidenceBeforeToolCall();
    await expect(before(context("pi_evidence.upsert_knowledge_collection", { collection_id: "c", manifest_id: "m", mode: "apply" }))).resolves.toMatchObject({ block: true });
  });

  it("redacts unsafe result content and stamps details", async () => {
    const after = createEvidenceAfterToolCall();
    const wrapped = await after({
      ...context("pi_evidence.list_cases"),
      result: {
        content: [{ type: "text", text: "safe summary subject_id sha256:bad" }],
        details: {
          status: "passed",
          raw_source_id: "subject_id",
          contentHash: "sha256:bad",
          redactedFieldHashes: { field: "sha256:bad" },
        },
      },
      isError: false,
    } as never);
    expect(wrapped?.details.policyId).toBe("oncoloop-pi-evidence-v1");
    expect(JSON.stringify(wrapped)).not.toMatch(/raw_source_id|subject_id/);
    expect(JSON.stringify(wrapped)).not.toMatch(/sha256:|contentHash|redactedFieldHashes/);
  });
});
