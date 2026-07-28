import { expect, it, vi } from "vitest";
import {
  createExecutionOnlyKnowledgeCapabilityV1,
  invokeEvidenceWithKnowledgeCapabilityV1,
  prepareKnowledgeContextArtifactV1,
  projectSafeEvidenceInvocationResultV1,
} from "../../src/index.js";

const keys = {
  activeKeyId: "key-v1" as const,
  keyVersion: "v1",
  lookupKey: "lookup-key-v1",
  getKey: (keyId: string) => keyId === "key-v1" ? "signing-key-v1" : undefined,
};

it("prepares stable canonical knowledge while keeping the random ref execution-only", async () => {
  const prepared = prepareKnowledgeContextArtifactV1({
    stableStageKey: "stage_v1_fixture",
    scope: { kind: "single_tenant_case", deployment_id: "deployment1", run_id: "run1", case_id: "case1", stage: "snapshot" },
    governanceEpoch: "epoch1",
    successfulBuildContextResult: { details: { status: "passed", governed_items: [] } },
    issuedAt: "2026-07-12T00:00:00.000Z",
    keys,
  });
  expect(prepared.artifact_digest).toMatch(/^[0-9a-f]{64}$/);
  const rawRef = "kwctx_v1_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" as const;
  const envelope = createExecutionOnlyKnowledgeCapabilityV1({
    ref: rawRef,
    ref_lookup_hash: `hmac-sha256:${"b".repeat(64)}`,
    artifact_digest: prepared.artifact_digest,
    artifact: prepared.artifact,
  });
  expect(() => JSON.stringify(envelope)).toThrowError("execution_only_knowledge_capability_not_serializable");
  const invoke = vi.fn(async (args: Readonly<Record<string, unknown>>) => ({
    details: { status: "passed", knowledge_context_ref: args.knowledge_context_ref, evidence_bundle_ref: "bundle/1" },
  }));
  const result = await invokeEvidenceWithKnowledgeCapabilityV1({ envelope, safeEvidenceArgs: { case_id: "case1" }, invoke });
  expect(invoke).toHaveBeenCalledWith({ case_id: "case1", knowledge_context_ref: rawRef });
  expect(projectSafeEvidenceInvocationResultV1(result, rawRef)).toEqual({
    details: { status: "passed", evidence_bundle_ref: "bundle/1" },
  });
});
