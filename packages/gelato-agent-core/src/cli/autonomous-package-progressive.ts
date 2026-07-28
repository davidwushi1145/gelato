import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import type { Model } from "@earendil-works/pi-ai";
import { createSyntheticPublicCasePackStore } from "../adapters/synthetic-public-case-pack-store.js";
import {
  createSyntheticIsolatedDatabase,
  resolveSyntheticOpenAiModel,
  syntheticScenarioInput,
  type SyntheticIsolatedDatabase,
  type SyntheticPublicSplit,
} from "../runtime/synthetic-agent-runner.js";
import {
  createReferenceSnapshotExecution,
  type ReferenceSnapshotExecution,
} from "../runtime/reference-scenario-harness.js";
import { initializeHostWeKnoraSources } from "../runtime/host-weknora-source-initializer.js";
import { AutonomousToolGateway } from "../runtime/autonomous/autonomous-tool-gateway.js";
import { createAutonomousPackageCatalog } from "../runtime/autonomous/autonomous-package-catalog.js";
import { classifyAutonomousPackageTool } from "../runtime/autonomous/autonomous-package-tool-classification.js";
import { AutonomousPackageToolGateway } from "../runtime/autonomous/autonomous-package-tool-gateway.js";
import {
  createAutonomousProgressiveAgent,
  type AutonomousProgressiveAgentReport,
} from "../runtime/autonomous/autonomous-progressive-agent-runner.js";
import {
  runAutonomousProviderPreflight,
  type AutonomousProviderPreflightResult,
} from "../runtime/autonomous/autonomous-synthetic-agent-runner.js";
import type { AutonomousCounters } from "../runtime/autonomous/autonomous-contract.js";

const DEFAULT_MODEL = "gpt-5.4";
const SYNTHETIC_PUBLIC_ROOT = "examples/synthetic/synthetic_case_pack_v1";
const PUBLIC_SPLITS = new Set<SyntheticPublicSplit>(["synthetic"]);
export function isAutonomousSmokeKnowledgeRetrievalOperation(runtimeName: string): boolean {
  return classifyAutonomousPackageTool(runtimeName).kind === "read_only_retrieval";
}

export function isAutonomousSmokeSuccessfulKnowledgeRetrieval(
  runtimeName: string,
  nativeStatus: string | undefined,
): boolean {
  return nativeStatus === "passed" && isAutonomousSmokeKnowledgeRetrievalOperation(runtimeName);
}

export function autonomousPackageProgressivePrompt(caseId: string): string {
  const buildContext = classifyAutonomousPackageTool("pi_knowledge_warehouse.build_context");
  if (buildContext.kind !== "required_stage") {
    throw new Error("autonomous_package_progressive_build_context_classification_invalid");
  }
  return [
    `Run the preselected public case ${caseId} in autonomous_package_progressive mode.`,
    "First open Knowledge and execute at least one tool whose A2 local facts say kind=read_only_retrieval, using its native authoritative schema; do not call host-only write tools.",
    `Call pi_knowledge_warehouse.build_context only when its advertised prerequisite_stage=${buildContext.prerequisiteStage} is the current sanitized stage.`,
    "Then explicitly open the packages needed to execute the required stage chain through the trusted gateway.",
    "While terminal is false, never answer with free text: return exactly one tool call. After PREREQUISITE_NOT_READY, open the package containing the required sanitized stage tool and call that tool next.",
    "Use each sanitized stage result to choose the next required stage tool, switch packages visibly, and stop only when terminal is true.",
  ].join(" ");
}

export interface AutonomousPackageProgressiveCliArguments {
  readonly caseId?: string;
}

export interface AutonomousPackageProgressiveConfig {
  readonly databaseUrl: string;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly model?: string;
  readonly caseId?: string;
  readonly workspaceRoot?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface AutonomousPackageProgressiveDependencies {
  readonly model?: Model<any>;
  readonly createDatabase?: (databaseUrl: string) => Promise<SyntheticIsolatedDatabase>;
  readonly createExecution?: typeof createReferenceSnapshotExecution;
  readonly initializeSources?: typeof initializeHostWeKnoraSources;
  readonly providerPreflight?: (
    model: Model<any>,
    apiKey: string,
  ) => Promise<AutonomousProviderPreflightResult>;
}

export interface AutonomousPackageProgressiveSmokeReport {
  readonly ok: boolean;
  readonly mode: "autonomous_package_progressive";
  readonly model: string;
  readonly case_id: string;
  readonly case_split: SyntheticPublicSplit;
  readonly category: "completed" | "technical_failure" | "provider_unavailable";
  readonly source_initialization: Readonly<{
    readonly status: "applied" | "not_configured" | "failed";
    readonly initialized: number;
  }>;
  readonly packages_opened: readonly string[];
  readonly auxiliary_knowledge_calls: number;
  readonly counters: AutonomousCounters;
  readonly proposal_trace: AutonomousProgressiveAgentReport["proposal_trace"];
  readonly execution_trace: AutonomousProgressiveAgentReport["execution_trace"];
  readonly outcome?: Readonly<{ readonly kind: "ClinicalTerminal" }>;
  readonly error_code?: string;
}

function required(value: string | undefined, code: string): string {
  if (value === undefined || value.trim().length === 0) throw new Error(code);
  return value;
}

function emptyCounters(): AutonomousCounters {
  return Object.freeze({
    model_proposed_tool_calls: 0,
    gateway_accepted_tool_calls: 0,
    gateway_rejected_tool_calls: 0,
    internal_pi_operation_calls: 0,
    host_operation_calls: 0,
    model_api_responses: 0,
  });
}

function failedSmokeReport(input: Readonly<{
  model: string;
  caseId: string;
  caseSplit: SyntheticPublicSplit;
  category: "technical_failure" | "provider_unavailable";
  sourceStatus: "applied" | "not_configured" | "failed";
  initialized: number;
  errorCode: string;
}>): AutonomousPackageProgressiveSmokeReport {
  return Object.freeze({
    ok: false,
    mode: "autonomous_package_progressive" as const,
    model: input.model,
    case_id: input.caseId,
    case_split: input.caseSplit,
    category: input.category,
    source_initialization: Object.freeze({ status: input.sourceStatus, initialized: input.initialized }),
    packages_opened: Object.freeze([]),
    auxiliary_knowledge_calls: 0,
    counters: emptyCounters(),
    proposal_trace: Object.freeze([]),
    execution_trace: Object.freeze([]),
    error_code: input.errorCode,
  });
}

function isPublicSplit(value: string): value is SyntheticPublicSplit {
  return PUBLIC_SPLITS.has(value as SyntheticPublicSplit);
}

async function safeFailureCode(
  execution: ReferenceSnapshotExecution,
  report: AutonomousProgressiveAgentReport,
  agentError: string | undefined,
): Promise<string> {
  const run = await execution.runtime.runLedger.getRun(execution.runId);
  if (run?.errorCode !== undefined) return run.errorCode;
  const lastCode = report.proposal_trace.at(-1)?.code;
  if (lastCode !== undefined && lastCode !== "OK") return lastCode;
  return agentError === undefined ? "MODEL_PROTOCOL_NO_TOOL_CALL" : "MODEL_PROVIDER_FAILURE";
}

export function parseAutonomousPackageProgressiveArgs(
  argv: readonly string[],
): AutonomousPackageProgressiveCliArguments {
  let caseId: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (argument !== "--case") throw new Error("autonomous_package_progressive_cli_unknown_argument");
    if (caseId !== undefined) throw new Error("autonomous_package_progressive_cli_duplicate:case");
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error("autonomous_package_progressive_cli_missing:case");
    }
    caseId = value;
    index += 1;
  }
  return Object.freeze(caseId === undefined ? {} : { caseId });
}

export function autonomousPackageProgressiveConfigFromEnvironment(
  args: AutonomousPackageProgressiveCliArguments,
  env: NodeJS.ProcessEnv = process.env,
): AutonomousPackageProgressiveConfig {
  return Object.freeze({
    databaseUrl: required(env.DATABASE_URL, "autonomous_package_progressive_env_missing:DATABASE_URL"),
    apiKey: required(env.OPENAI_API_KEY, "autonomous_package_progressive_env_missing:OPENAI_API_KEY"),
    baseUrl: required(env.OPENAI_BASE_URL, "autonomous_package_progressive_env_missing:OPENAI_BASE_URL"),
    model: env.OPENAI_MODEL ?? DEFAULT_MODEL,
    caseId: args.caseId ?? env.SYNTHETIC_CASE_ID,
    workspaceRoot: process.cwd(),
    env,
  });
}

export async function runAutonomousPackageProgressiveSmoke(
  config: AutonomousPackageProgressiveConfig,
  dependencies: AutonomousPackageProgressiveDependencies = {},
): Promise<AutonomousPackageProgressiveSmokeReport> {
  const databaseUrl = required(config.databaseUrl, "autonomous_package_progressive_env_missing:DATABASE_URL");
  const apiKey = required(config.apiKey, "autonomous_package_progressive_env_missing:OPENAI_API_KEY");
  const baseUrl = required(config.baseUrl, "autonomous_package_progressive_env_missing:OPENAI_BASE_URL");
  const modelId = required(config.model ?? DEFAULT_MODEL, "autonomous_package_progressive_model_missing");
  const publicRoot = resolve(config.workspaceRoot ?? process.cwd(), SYNTHETIC_PUBLIC_ROOT);
  const { store } = await createSyntheticPublicCasePackStore(publicRoot);
  const summaries = await store.listCases();
  const selected = config.caseId === undefined
    ? summaries[0]
    : summaries.find((entry) => entry.case_id === config.caseId);
  if (selected === undefined) throw new Error("autonomous_package_progressive_case_not_found");
  if (!isPublicSplit(selected.split)) throw new Error("autonomous_package_progressive_case_split_forbidden");

  const model = dependencies.model === undefined
    ? resolveSyntheticOpenAiModel(modelId, baseUrl)
    : { ...dependencies.model, baseUrl };
  const database = await (dependencies.createDatabase ?? createSyntheticIsolatedDatabase)(databaseUrl);
  try {
    const execution = await (dependencies.createExecution ?? createReferenceSnapshotExecution)(
      database.pool,
      syntheticScenarioInput(selected),
      undefined,
      { syntheticPublicPackRoot: publicRoot, knowledgeEnv: config.env },
    );
    let initialized: number;
    try {
      initialized = (await (dependencies.initializeSources ?? initializeHostWeKnoraSources)({
        runtime: execution.runtime.tools,
        env: config.env,
      })).initialized;
    } catch {
      return failedSmokeReport({
        model: modelId,
        caseId: selected.case_id,
        caseSplit: selected.split,
        category: "technical_failure",
        sourceStatus: "failed",
        initialized: 0,
        errorCode: "WEKNORA_SOURCE_INITIALIZATION_FAILED",
      });
    }
    const sourceStatus = initialized > 0 ? "applied" as const : "not_configured" as const;
    const preflight = await (dependencies.providerPreflight ?? runAutonomousProviderPreflight)(model, apiKey);
    if (!preflight.ok) {
      return failedSmokeReport({
        model: modelId,
        caseId: selected.case_id,
        caseSplit: selected.split,
        category: "provider_unavailable",
        sourceStatus,
        initialized,
        errorCode: "PROVIDER_UNAVAILABLE",
      });
    }

    const catalog = createAutonomousPackageCatalog(execution.runtime.tools);
    const stageGateway = new AutonomousToolGateway(
      execution.spec,
      execution.snapshotOptions,
      undefined,
      execution.operationCounts,
    );
    const packageToolGateway = new AutonomousPackageToolGateway({
      catalog,
      runtime: execution.runtime.tools,
      stageGateway,
      readTrustedPlannerMatchContext: execution.readTrustedPlannerMatchContext,
      withTrustedKnowledgeBuildContext: execution.withTrustedKnowledgeBuildContext,
    });
    const handle = createAutonomousProgressiveAgent({ catalog, model, apiKey, packageToolGateway });
    await handle.agent.prompt(autonomousPackageProgressivePrompt(selected.case_id));
    const report = handle.report();
    const packagesOpened = Object.freeze([...new Set(report.execution_trace
      .filter((row) => row.runtime_tool === "package_open" && row.status === "accepted")
      .map((row) => row.package_id)
      .filter((packageId): packageId is NonNullable<typeof packageId> => packageId !== undefined))]);
    const auxiliaryKnowledgeCalls = report.execution_trace.filter((row) => row.package_id === "knowledge"
      && row.execution_effect === "auxiliary_tool_call"
      && isAutonomousSmokeSuccessfulKnowledgeRetrieval(row.runtime_tool, row.native_status)).length;
    const run = await execution.runtime.runLedger.getRun(execution.runId);
    const completed = run?.executionStatus === "completed" && run.currentStage === "terminated";
    const requirementsMet = packagesOpened.length >= 2 && auxiliaryKnowledgeCalls >= 1;
    if (!completed || !requirementsMet) {
      return Object.freeze({
        ok: false,
        mode: "autonomous_package_progressive" as const,
        model: modelId,
        case_id: selected.case_id,
        case_split: selected.split,
        category: "technical_failure" as const,
        source_initialization: Object.freeze({ status: sourceStatus, initialized }),
        packages_opened: packagesOpened,
        auxiliary_knowledge_calls: auxiliaryKnowledgeCalls,
        counters: report.counters,
        proposal_trace: report.proposal_trace,
        execution_trace: report.execution_trace,
        error_code: requirementsMet
          ? await safeFailureCode(execution, report, handle.agent.state.errorMessage)
          : "SMOKE_REQUIREMENTS_NOT_MET",
      });
    }
    return Object.freeze({
      ok: true,
      mode: "autonomous_package_progressive" as const,
      model: modelId,
      case_id: selected.case_id,
      case_split: selected.split,
      category: "completed" as const,
      source_initialization: Object.freeze({ status: sourceStatus, initialized }),
      packages_opened: packagesOpened,
      auxiliary_knowledge_calls: auxiliaryKnowledgeCalls,
      counters: report.counters,
      proposal_trace: report.proposal_trace,
      execution_trace: report.execution_trace,
      outcome: Object.freeze({ kind: "ClinicalTerminal" as const }),
    });
  } finally {
    await database.cleanup();
  }
}

async function main(): Promise<void> {
  try {
    const args = parseAutonomousPackageProgressiveArgs(process.argv.slice(2));
    const result = await runAutonomousPackageProgressiveSmoke(
      autonomousPackageProgressiveConfigFromEnvironment(args),
    );
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.ok) process.exitCode = 1;
  } catch {
    process.stderr.write(`${JSON.stringify({ ok: false, error: "autonomous_package_progressive_failed" })}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
