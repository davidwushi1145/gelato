import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { getModel, Type, type Model } from "@earendil-works/pi-ai";
import { Pool } from "pg";
import { createSyntheticPublicCasePackStore } from "../adapters/synthetic-public-case-pack-store.js";
import { SNAPSHOT_SUCCESSFUL_OPERATION_ORDER } from "../orchestrator/stage-catalog.js";
import { SNAPSHOT_STAGES } from "../orchestrator/stage-machine.js";
import { applyMigrations } from "./postgres/migrate.js";
import { createAgentCorePool } from "./postgres/pool.js";
import { rethrowSyntheticDatabaseInitializationError } from "./synthetic-agent-database-initialization.js";
import {
  executeReferenceScenario,
  type ReferenceScenarioEvidence,
  type ReferenceScenarioInput,
} from "./reference-scenario-harness.js";

export type SyntheticPublicSplit = "synthetic";

const SYNTHETIC_PUBLIC_ROOT = "examples/synthetic/synthetic_case_pack_v1";
const PUBLIC_SPLITS = new Set<SyntheticPublicSplit>(["synthetic"]);
const DEFAULT_MODEL = "gpt-5.4";

export interface SyntheticAgentConfig {
  readonly databaseUrl: string;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly model?: string;
  readonly caseId?: string;
  readonly workspaceRoot?: string;
}

export interface SyntheticAgentResult {
  readonly ok: true;
  readonly model: string;
  readonly caseId: string;
  readonly caseSplit: SyntheticPublicSplit;
  readonly counts: Readonly<{
    apiResponses: number;
    assistantMessages: number;
    toolCalls: number;
    toolResults: number;
    stages: 17;
    contractCalls: 18;
  }>;
  readonly outcome: Readonly<{
    kind: "ClinicalTerminal";
    packageKind: string;
  }>;
  readonly publicationIdentity: Readonly<{
    artifactRef: string;
    artifactDigest: string;
    artifactKind: string;
  }>;
}

export interface SyntheticIsolatedDatabase {
  readonly pool: Pool;
  cleanup(): Promise<void>;
}

export interface SyntheticAgentDependencies {
  readonly model?: Model<any>;
  readonly createDatabase?: (databaseUrl: string) => Promise<SyntheticIsolatedDatabase>;
  readonly executeScenario?: typeof executeReferenceScenario;
}

function nonempty(value: string, code: string): string {
  if (value.trim().length === 0) throw new Error(code);
  return value;
}

function isSyntheticPublicSplit(value: string): value is SyntheticPublicSplit {
  return PUBLIC_SPLITS.has(value as SyntheticPublicSplit);
}

export async function createSyntheticIsolatedDatabase(databaseUrl: string): Promise<SyntheticIsolatedDatabase> {
  const schema = `synthetic_agent_${randomUUID().replaceAll("-", "")}`;
  const admin = new Pool({ connectionString: databaseUrl, max: 2 });
  let pool: Pool | undefined;
  let schemaCreated = false;
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    schemaCreated = true;
    pool = createAgentCorePool({
      connectionString: databaseUrl,
      options: `-c search_path=${schema}`,
      maxActiveRuns: 1,
      writeCapacity: 2,
      max: 4,
    });
    await applyMigrations(pool);
  } catch (error) {
    const failedPool = pool;
    return rethrowSyntheticDatabaseInitializationError(error, {
      poolEnd: failedPool === undefined ? undefined : () => failedPool.end(),
      dropSchema: schemaCreated ? () => admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`) : undefined,
      adminEnd: () => admin.end(),
    });
  }
  const initializedPool = pool;
  return {
    pool: initializedPool,
    async cleanup() {
      let cleanupError: unknown;
      try {
        await initializedPool.end();
      } catch (error) {
        cleanupError = error;
      }
      try {
        await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } catch (error) {
        cleanupError ??= error;
      }
      try {
        await admin.end();
      } catch (error) {
        cleanupError ??= error;
      }
      if (cleanupError !== undefined) throw cleanupError;
    },
  };
}

export function resolveSyntheticOpenAiModel(modelId: string, baseUrl: string): Model<any> {
  const registered = getModel("openai", modelId as "gpt-5.4");
  if (registered === undefined) throw new Error("synthetic_agent_model_unknown");
  return { ...registered, baseUrl };
}

export function syntheticScenarioInput(caseSummary: { case_id: string; landmark_id: string }): ReferenceScenarioInput {
  const suffix = randomUUID();
  return {
    identity: {
      scenarioId: `synthetic-live-agent-${suffix}`,
      caseId: caseSummary.case_id,
      patientId: `synthetic-live-patient-${suffix}`,
      landmarkId: caseSummary.landmark_id,
      objectiveId: `synthetic-live-objective-${suffix}`,
    },
    regionId: "us-east-reference",
    trustedTime: "2026-07-12T00:00:00.000Z",
    knowledgeAsOf: "2026-07-01T00:00:00.000Z",
    knowledgeFixtureProfile: "synthetic_unoverlaid",
    safetyFixtureProfile: "clear",
    patientStateOverlayRef: `patient_state_overlay/synthetic-live/${suffix}/v1`,
    technicalFaultProfile: "none",
    policyVersions: { reference_policy: "v1" },
    attemptId: `attempt-synthetic-live-${suffix}`,
    caseSourceProfile: "synthetic_public_jsonl",
  };
}

function verifyScenario(evidence: ReferenceScenarioEvidence): Readonly<{
  packageKind: string;
  artifactRef: string;
  artifactDigest: string;
  artifactKind: string;
}> {
  if (evidence.outcome.kind !== "ClinicalTerminal") throw new Error("synthetic_agent_not_clinical_terminal");
  const startedStages = evidence.events.filter((event) => event.transition === "started").map((event) => event.stage);
  if (startedStages.length !== SNAPSHOT_STAGES.length
    || startedStages.some((stage, index) => stage !== SNAPSHOT_STAGES[index])) {
    throw new Error("synthetic_agent_stage_contract_failed");
  }
  if (evidence.calls.length !== SNAPSHOT_SUCCESSFUL_OPERATION_ORDER.length
    || evidence.calls.some((call, index) => call !== SNAPSHOT_SUCCESSFUL_OPERATION_ORDER[index])) {
    throw new Error("synthetic_agent_call_contract_failed");
  }
  const artifactRef = evidence.run.terminalArtifactRef;
  const artifactDigest = evidence.run.terminalArtifactDigest;
  const artifactKind = evidence.run.terminalArtifactKind;
  if (evidence.run.executionStatus !== "completed" || artifactRef === undefined || artifactDigest === undefined
    || artifactKind === undefined || artifactRef !== evidence.outcome.terminalPackageRef
    || artifactDigest !== evidence.outcome.terminalPackageDigest) {
    throw new Error("synthetic_agent_publication_identity_failed");
  }
  return Object.freeze({ packageKind: evidence.outcome.packageKind, artifactRef, artifactDigest, artifactKind });
}

export async function runSyntheticAgent(
  config: SyntheticAgentConfig,
  dependencies: SyntheticAgentDependencies = {},
): Promise<SyntheticAgentResult> {
  const databaseUrl = nonempty(config.databaseUrl, "synthetic_agent_env_missing:DATABASE_URL");
  const apiKey = nonempty(config.apiKey, "synthetic_agent_env_missing:OPENAI_API_KEY");
  const baseUrl = nonempty(config.baseUrl, "synthetic_agent_env_missing:OPENAI_BASE_URL");
  const modelId = nonempty(config.model ?? DEFAULT_MODEL, "synthetic_agent_model_missing");
  const publicRoot = resolve(config.workspaceRoot ?? process.cwd(), SYNTHETIC_PUBLIC_ROOT);
  const { store } = await createSyntheticPublicCasePackStore(publicRoot);
  const summaries = await store.listCases();
  const selected = config.caseId === undefined
    ? summaries[0]
    : summaries.find((entry) => entry.case_id === config.caseId);
  if (selected === undefined) throw new Error("synthetic_agent_case_not_found");
  if (!isSyntheticPublicSplit(selected.split)) throw new Error("synthetic_agent_case_split_forbidden");

  const model = dependencies.model ?? resolveSyntheticOpenAiModel(modelId, baseUrl);
  const clonedModel = dependencies.model === undefined ? model : { ...model, baseUrl };
  const database = await (dependencies.createDatabase ?? createSyntheticIsolatedDatabase)(databaseUrl);
  try {
    let evidence: ReferenceScenarioEvidence | undefined;
    let toolExecutions = 0;
    let apiResponses = 0;
    const executeScenario = dependencies.executeScenario ?? executeReferenceScenario;
    const tool: AgentTool = {
      name: "run_synthetic_reference_scenario",
      label: "Run Synthetic reference scenario",
      description: "Runs the complete governed Synthetic reference scenario for the preselected public case.",
      parameters: Type.Object({}, { additionalProperties: false }),
      executionMode: "sequential",
      async execute() {
        toolExecutions += 1;
        if (toolExecutions !== 1) throw new Error("synthetic_agent_tool_repeated");
        evidence = await executeScenario(database.pool, syntheticScenarioInput(selected), undefined, {
          syntheticPublicPackRoot: publicRoot,
        });
        const publication = verifyScenario(evidence);
        return {
          content: [{ type: "text", text: JSON.stringify({
            kind: "ClinicalTerminal",
            packageKind: publication.packageKind,
            stages: SNAPSHOT_STAGES.length,
            contractCalls: SNAPSHOT_SUCCESSFUL_OPERATION_ORDER.length,
          }) }],
          details: publication,
        };
      },
    };
    const agent = new Agent({
      initialState: {
        systemPrompt: "Call the single available tool exactly once. After receiving the tool result, provide one concise final answer without calling the tool again. The tool owns the complete governed stage order; do not simulate or decompose it.",
        model: clonedModel,
        thinkingLevel: "off",
        tools: [tool],
      },
      getApiKey: (provider) => provider === "openai" ? apiKey : undefined,
      onResponse: () => { apiResponses += 1; },
      toolExecution: "sequential",
    });
    await agent.prompt(`Run the preselected public Synthetic case ${selected.case_id}.`);
    const assistantMessages = agent.state.messages.filter((message) => message.role === "assistant");
    const toolResults = agent.state.messages.filter((message) => message.role === "toolResult");
    const toolCalls = assistantMessages.flatMap((message) => message.content)
      .filter((content) => content.type === "toolCall");
    if (agent.state.errorMessage !== undefined || evidence === undefined || apiResponses !== 2
      || assistantMessages.length !== 2 || toolCalls.length !== 1 || toolResults.length !== 1 || toolExecutions !== 1) {
      throw new Error("synthetic_agent_protocol_failed");
    }
    const publication = verifyScenario(evidence);
    return Object.freeze({
      ok: true,
      model: modelId,
      caseId: selected.case_id,
      caseSplit: selected.split,
      counts: Object.freeze({
        apiResponses,
        assistantMessages: assistantMessages.length,
        toolCalls: toolCalls.length,
        toolResults: toolResults.length,
        stages: 17 as const,
        contractCalls: 18 as const,
      }),
      outcome: Object.freeze({ kind: "ClinicalTerminal" as const, packageKind: publication.packageKind }),
      publicationIdentity: Object.freeze({
        artifactRef: publication.artifactRef,
        artifactDigest: publication.artifactDigest,
        artifactKind: publication.artifactKind,
      }),
    });
  } finally {
    await database.cleanup();
  }
}

function requiredEnvironment(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value.length === 0) throw new Error(`synthetic_agent_env_missing:${name}`);
  return value;
}

export function syntheticAgentConfigFromEnvironment(env: NodeJS.ProcessEnv = process.env): SyntheticAgentConfig {
  return Object.freeze({
    databaseUrl: requiredEnvironment(env, "DATABASE_URL"),
    apiKey: requiredEnvironment(env, "OPENAI_API_KEY"),
    baseUrl: requiredEnvironment(env, "OPENAI_BASE_URL"),
    model: env.OPENAI_MODEL ?? DEFAULT_MODEL,
    caseId: env.SYNTHETIC_CASE_ID,
  });
}
