import { describe, expect, it } from "vitest";
import {
  adaptFinalVerifierResult,
  adaptNativePackageResult,
  adaptSafetyResult,
  createRuntimeToolRegistry,
} from "../../src/index.js";

describe("package-native status adapters and tool registry", () => {
  it("reads native detail fields instead of inventing a universal top-level status", () => {
    expect(adaptNativePackageResult({ status: "failed", details: { status: "passed" } }).technicalStatus).toBe("passed");
    expect(() => adaptNativePackageResult({ status: "passed", details: {} })).toThrowError("tool_result_invalid_status");
    expect(adaptFinalVerifierResult({ details: { execution_status: "passed", decision: "abstain", display_allowed: false } })).toEqual({
      technicalStatus: "passed",
      clinicalDecision: "abstain",
      displayAllowed: false,
      continuableSafetyBlock: false,
    });
  });

  it("continues a Safety block only for the exact durable two-ref predicate", () => {
    const base = { details: { status: "blocked", safety_feedback_ref: "feedback", safety_review_ref: "review", terminate_before_final_verifier: false } };
    expect(adaptSafetyResult(base).continuableSafetyBlock).toBe(true);
    expect(adaptSafetyResult({ details: { ...base.details, safety_review_ref: undefined } }).continuableSafetyBlock).toBe(false);
    expect(adaptSafetyResult({ details: { ...base.details, terminate_before_final_verifier: true } }).continuableSafetyBlock).toBe(false);
  });

  it("rejects duplicate and unknown tool names before execution", () => {
    const tool = { name: "semantic_validate_release", execute: () => undefined };
    expect(() => createRuntimeToolRegistry([tool, tool])).toThrowError("runtime_tool_name_not_unique:semantic_validate_release");
    expect(() => createRuntimeToolRegistry([{ name: "obsolete_alias", execute: () => undefined }])).toThrowError("runtime_tool_status_adapter_missing:obsolete_alias");
  });
});
