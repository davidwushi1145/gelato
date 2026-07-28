import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  fauxAssistantMessage,
  fauxToolCall,
  registerFauxProvider,
} from "@earendil-works/pi-ai";
import type { Pool } from "pg";
import { expect, it } from "vitest";
import { createSyntheticPublicCasePackStore } from "../../src/adapters/synthetic-public-case-pack-store.js";
import { SNAPSHOT_SUCCESSFUL_OPERATION_ORDER } from "../../src/orchestrator/stage-catalog.js";
import { SNAPSHOT_STAGES } from "../../src/orchestrator/stage-machine.js";
import {
  runSyntheticAgent,
  syntheticAgentConfigFromEnvironment,
  type SyntheticAgentDependencies,
} from "../../src/runtime/synthetic-agent-runner.js";
import { rethrowSyntheticDatabaseInitializationError } from "../../src/runtime/synthetic-agent-database-initialization.js";
import type { ReferenceScenarioEvidence } from "../../src/runtime/reference-scenario-harness.js";

function terminalEvidence(): ReferenceScenarioEvidence {
  const artifactRef = "terminal/synthetic/faux";
  const artifactDigest = "f".repeat(64);
  return {
    outcome: {
      kind: "ClinicalTerminal",
      runId: "run-synthetic-faux",
      packageKind: "NeedMoreInformation",
      terminalPackageRef: artifactRef,
      terminalPackageDigest: artifactDigest,
    },
    events: SNAPSHOT_STAGES.map((stage, index) => ({
      sequence: index + 1,
      stage,
      transition: "started",
    })),
    calls: SNAPSHOT_SUCCESSFUL_OPERATION_ORDER,
    run: {
      executionStatus: "completed",
      terminalArtifactRef: artifactRef,
      terminalArtifactDigest: artifactDigest,
      terminalArtifactKind: "terminal_package",
    },
  } as unknown as ReferenceScenarioEvidence;
}

async function runWithFauxProvider(caseId?: string) {
  const faux = registerFauxProvider();
  faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall("run_synthetic_reference_scenario", {}, { id: "synthetic-tool-1" }),
      { stopReason: "toolUse" },
    ),
    (context) => {
      expect(context.messages.at(-1)?.role).toBe("toolResult");
      expect(context.messages.filter((message) => message.role === "toolResult")).toHaveLength(1);
      return fauxAssistantMessage("Synthetic scenario completed.");
    },
  ]);
  let cleanupCount = 0;
  let scenarioCount = 0;
  const dependencies: SyntheticAgentDependencies = {
    model: faux.getModel(),
    async createDatabase() {
      return {
        pool: {} as Pool,
        async cleanup() { cleanupCount += 1; },
      };
    },
    async executeScenario() {
      scenarioCount += 1;
      return terminalEvidence();
    },
  };
  try {
    const result = await runSyntheticAgent({
      databaseUrl: "postgresql://unused-by-faux",
      apiKey: "not-a-real-key",
      baseUrl: "https://example.invalid/v1",
      workspaceRoot: process.cwd(),
      caseId,
    }, dependencies);
    return {
      result,
      apiCallCount: faux.state.callCount,
      pendingResponseCount: faux.getPendingResponseCount(),
      scenarioCount,
      cleanupCount,
    };
  } finally {
    faux.unregister();
  }
}

it("runs one high-level Synthetic tool through a faux provider and always cleans up", async () => {
  const execution = await runWithFauxProvider();
  const { result } = execution;
  expect(result).toMatchObject({
    ok: true,
    model: "gpt-5.4",
    caseSplit: "synthetic",
    counts: {
      apiResponses: 2,
      assistantMessages: 2,
      toolCalls: 1,
      toolResults: 1,
      stages: 17,
      contractCalls: 18,
    },
    outcome: { kind: "ClinicalTerminal", packageKind: "NeedMoreInformation" },
    publicationIdentity: {
      artifactRef: "terminal/synthetic/faux",
      artifactDigest: "f".repeat(64),
      artifactKind: "terminal_package",
    },
  });
  expect(execution.apiCallCount).toBe(2);
  expect(execution.pendingResponseCount).toBe(0);
  expect(execution.scenarioCount).toBe(1);
  expect(execution.cleanupCount).toBe(1);
});

it("locks the A0 one-tool prompt and protocol source", async () => {
  const source = await readFile(resolve(
    process.cwd(),
    "packages/gelato-agent-core/src/runtime/synthetic-agent-runner.ts",
  ), "utf8");
  expect(source).toContain(
    'systemPrompt: "Call the single available tool exactly once. After receiving the tool result, provide one concise final answer without calling the tool again. The tool owns the complete governed stage order; do not simulate or decompose it.",',
  );
  expect(source).toContain("tools: [tool],");
  expect(source).toContain('name: "run_synthetic_reference_scenario",');
  expect(source).not.toContain("runtime/autonomous");
});

it("runs an explicit public synthetic case through the same two-turn protocol and cleans up", async () => {
  const publicRoot = resolve(process.cwd(), "examples/synthetic/synthetic_case_pack_v1");
  const { store } = await createSyntheticPublicCasePackStore(publicRoot);
  const testCase = (await store.listCases()).find((entry) => entry.case_id === "synthetic_case_0002");
  expect(testCase).toBeDefined();
  const execution = await runWithFauxProvider(testCase!.case_id);
  expect(execution.result).toMatchObject({
    ok: true,
    caseId: testCase!.case_id,
    caseSplit: "synthetic",
    counts: {
      apiResponses: 2,
      assistantMessages: 2,
      toolCalls: 1,
      toolResults: 1,
      stages: 17,
      contractCalls: 18,
    },
  });
  expect(execution.apiCallCount).toBe(2);
  expect(execution.pendingResponseCount).toBe(0);
  expect(execution.scenarioCount).toBe(1);
  expect(execution.cleanupCount).toBe(1);
});

it("requires the live environment and defaults the model", () => {
  expect(syntheticAgentConfigFromEnvironment({
    DATABASE_URL: "postgresql://example",
    OPENAI_API_KEY: "not-a-real-key",
    OPENAI_BASE_URL: "https://example.invalid/v1",
  })).toMatchObject({ model: "gpt-5.4", caseId: undefined });
  expect(() => syntheticAgentConfigFromEnvironment({
    DATABASE_URL: "postgresql://example",
    OPENAI_API_KEY: "not-a-real-key",
  })).toThrow("synthetic_agent_env_missing:OPENAI_BASE_URL");
});

it("attempts every initialization cleanup and preserves initialization and cleanup failures safely", async () => {
  const secret = "postgresql://user:cleanup-secret@example.invalid/database";
  const initializationError = new Error(`migration failed for ${secret}`);
  const poolEndError = new Error(`pool end failed for ${secret}`);
  const adminEndError = new Error(`admin end failed for ${secret}`);
  const calls: string[] = [];

  const rejection = await rethrowSyntheticDatabaseInitializationError(initializationError, {
    async poolEnd() {
      calls.push("pool_end");
      throw poolEndError;
    },
    async dropSchema() {
      calls.push("drop_schema");
    },
    async adminEnd() {
      calls.push("admin_end");
      throw adminEndError;
    },
  }).catch((error: unknown) => error);

  expect(calls).toEqual(["pool_end", "drop_schema", "admin_end"]);
  expect(rejection).toBeInstanceOf(AggregateError);
  const aggregate = rejection as AggregateError;
  expect(aggregate.message).toBe("synthetic_agent_database_initialization_cleanup_failed");
  expect(aggregate.cause).toBe(initializationError);
  expect(aggregate.errors).toHaveLength(2);
  expect(aggregate.errors.map((error) => (error as Error).message)).toEqual([
    "synthetic_agent_database_initialization_cleanup_pool_end_failed",
    "synthetic_agent_database_initialization_cleanup_admin_end_failed",
  ]);
  expect((aggregate.errors[0] as Error).cause).toBe(poolEndError);
  expect((aggregate.errors[1] as Error).cause).toBe(adminEndError);
  expect([aggregate.message, ...aggregate.errors.map((error) => (error as Error).message)].join("\n"))
    .not.toContain(secret);
});
