import { describe, expect, it } from "vitest";
import {
  computeSafetyContextDigestV1,
  sha256DigestCanonicalJsonV1,
  type SafetyContextDigestInputV1,
} from "@gelato/schemas";
import { digestCanonical, type JsonValue } from "../../src/runtime/canonical-identity.js";
import { assertArtifactSemanticIdentity } from "../../src/runtime/artifact-identity.js";
import { PersistenceError } from "../../src/runtime/errors.js";

const call: JsonValue = {
  operation: "pi_evidence.get_semantic_features",
  stage: "semantic_features_loaded",
  execution_input_digest: "a".repeat(64),
  operation_input: { case_id: "case-1" },
  tool_details: { status: "passed", features: [] },
  package_result: { details: { status: "passed", features: [] } },
};

const safetyContextPayload: SafetyContextDigestInputV1 = {
  schema_version: "safety_context.v1",
  context_id: "context-artifact-identity",
  binding: {
    source_candidate_package_id: "candidate-1",
    source_candidate_package_digest: `sha256:${"1".repeat(64)}`,
    snapshot_digest: `sha256:${"2".repeat(64)}`,
    evidence_bundle_digest: `sha256:${"3".repeat(64)}`,
    planner_context_digest: `sha256:${"4".repeat(64)}`,
    objective_digest: `sha256:${"5".repeat(64)}`,
    treatment_region: "US",
    practice_region: "US",
  },
  as_of: "2026-07-15T00:00:00.000Z",
  expires_at: "2026-07-16T00:00:00.000Z",
};

const safetyContext = {
  ...safetyContextPayload,
  context_digest: computeSafetyContextDigestV1(safetyContextPayload),
} as const;

function jsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

describe("artifact semantic identity", () => {
  it("recomputes package tool call identity from its canonical body", () => {
    expect(() => assertArtifactSemanticIdentity("package_tool_call", call, digestCanonical(call))).not.toThrow();
    try {
      assertArtifactSemanticIdentity("package_tool_call", {
        ...call,
        operation_input: { case_id: "case-tampered" },
      }, digestCanonical(call));
      throw new Error("expected semantic identity rejection");
    } catch (error) {
      expect(error).toMatchObject({ code: "ARTIFACT_INTEGRITY_ERROR" } satisfies Partial<PersistenceError>);
    }
  });

  it("does not invent semantic rules for package-native artifact kinds", () => {
    expect(() => assertArtifactSemanticIdentity("locked_snapshot", { snapshot_id: "snapshot-1" }, "0".repeat(64))).not.toThrow();
  });

  it("recomputes safety-context semantic and binding identity from the canonical body", () => {
    const semanticDigest = safetyContext.context_digest.slice(7);
    const bindingDigest = sha256DigestCanonicalJsonV1(safetyContext.binding).slice(7);
    expect(() => assertArtifactSemanticIdentity("safety_context", jsonValue(safetyContext), semanticDigest, bindingDigest)).not.toThrow();

    for (const attempt of [
      () => assertArtifactSemanticIdentity("safety_context", jsonValue({ ...safetyContext, expires_at: "2026-07-17T00:00:00.000Z" }), semanticDigest, bindingDigest),
      () => assertArtifactSemanticIdentity("safety_context", jsonValue(safetyContext), "a".repeat(64), bindingDigest),
      () => assertArtifactSemanticIdentity("safety_context", jsonValue(safetyContext), semanticDigest, "b".repeat(64)),
    ]) {
      expect(attempt).toThrow(expect.objectContaining({ code: "ARTIFACT_INTEGRITY_ERROR" }));
    }
  });
});
