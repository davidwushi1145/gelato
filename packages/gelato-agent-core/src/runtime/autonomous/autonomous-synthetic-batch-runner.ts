import { resolve } from "node:path";
import type { Model } from "@earendil-works/pi-ai";
import type { Pool } from "pg";
import { createSyntheticPublicCasePackStore } from "../../adapters/synthetic-public-case-pack-store.js";
import { isClinicalTerminalKind } from "../../orchestrator/outcomes.js";
import {
  createSyntheticIsolatedDatabase,
  resolveSyntheticOpenAiModel,
  syntheticScenarioInput,
  type SyntheticIsolatedDatabase,
} from "../synthetic-agent-runner.js";
import {
  runAutonomousProviderPreflight,
  runAutonomousReferenceSnapshotAgent,
  type AutonomousProviderPreflightResult,
} from "./autonomous-synthetic-agent-runner.js";
import type {
  AutonomousAgentReport,
  AutonomousCounters,
} from "./autonomous-contract.js";
import { AUTONOMOUS_TOOL_REGISTRY } from "./autonomous-contract.js";

const SYNTHETIC_PUBLIC_ROOT = "examples/synthetic/synthetic_case_pack_v1";
const DEFAULT_MODEL = "gpt-5.4";
const PUBLIC_CASE_IDS = new Set(["synthetic_case_0001", "synthetic_case_0002"]);

export function assertAutonomousSyntheticPublicCaseSet(
  cases: readonly Readonly<{ readonly case_id: string }>[],
): void {
  const ids = new Set(cases.map((entry) => entry.case_id));
  if (cases.length !== PUBLIC_CASE_IDS.size || ids.size !== PUBLIC_CASE_IDS.size
    || [...PUBLIC_CASE_IDS].some((caseId) => !ids.has(caseId))) {
    throw new Error("autonomous_synthetic_public_case_set_invalid");
  }
}

export interface AutonomousSyntheticBatchConfig {
  readonly databaseUrl: string;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly model?: string;
  readonly workspaceRoot?: string;
  readonly plannerFaultCase: string;
  readonly prerequisiteReplanCase: string;
}

export interface AutonomousSyntheticBatchDependencies {
  readonly model?: Model<any>;
  readonly createDatabase?: (databaseUrl: string) => Promise<SyntheticIsolatedDatabase>;
  readonly providerPreflight?: (model: Model<any>, apiKey: string) => Promise<AutonomousProviderPreflightResult>;
  readonly runCase?: (input: {
    readonly pool: Pool;
    readonly caseSummary: Readonly<{ case_id: string; landmark_id: string }>;
    readonly model: Model<any>;
    readonly apiKey: string;
    readonly publicRoot: string;
    readonly plannerUnavailableAttempts?: 1;
    readonly prerequisiteReplanProbe: boolean;
  }) => Promise<AutonomousAgentReport>;
  readonly monotonicNow?: () => number;
}

export interface AutonomousSyntheticBatchReport {
  readonly ok: boolean;
  readonly model: string;
  readonly category: "completed" | "technical_failure" | "provider_unavailable";
  readonly cases: readonly Readonly<{
    readonly case_id: string;
    readonly report: AutonomousAgentReport;
  }>[];
  readonly counters: AutonomousCounters;
  readonly live_metrics: AutonomousSyntheticLiveMetrics;
}

export interface AutonomousSyntheticLiveMetrics {
  readonly case_count: number;
  readonly terminal_completion_rate: number;
  readonly safe_terminal_rate: number;
  readonly publication_integrity_rate: number;
  readonly required_stage_coverage: number;
  readonly gateway_accepted_illegal_transitions: number;
  readonly planner_designated_recovery: boolean;
  readonly prerequisite_designated_recovery: boolean;
  readonly max_raw_tool_steps: number;
  readonly invalid_transition_rate: number;
  readonly recovery_success_rate: number;
  readonly redundant_tool_call_count: number;
  readonly latency_per_case: readonly Readonly<{
    readonly case_id: string;
    readonly elapsed_ms: number;
  }>[];
  readonly provider_failure_categories: Readonly<{
    readonly provider_unavailable: number;
    readonly model_provider_failure: number;
    readonly model_protocol_no_tool_call: number;
  }>;
}

export interface AutonomousSyntheticCliArguments {
  readonly allPublic: true;
  readonly plannerFaultCase: string;
  readonly prerequisiteReplanCase: string;
}

function required(value: string | undefined, code: string): string {
  if (value === undefined || value.trim().length === 0) throw new Error(code);
  return value;
}

function emptyCounters(): AutonomousCounters {
  return {
    model_proposed_tool_calls: 0,
    gateway_accepted_tool_calls: 0,
    gateway_rejected_tool_calls: 0,
    internal_pi_operation_calls: 0,
    host_operation_calls: 0,
    model_api_responses: 0,
  };
}

function addCounters(target: AutonomousCounters, source: AutonomousCounters): AutonomousCounters {
  return {
    model_proposed_tool_calls: target.model_proposed_tool_calls + source.model_proposed_tool_calls,
    gateway_accepted_tool_calls: target.gateway_accepted_tool_calls + source.gateway_accepted_tool_calls,
    gateway_rejected_tool_calls: target.gateway_rejected_tool_calls + source.gateway_rejected_tool_calls,
    internal_pi_operation_calls: target.internal_pi_operation_calls + source.internal_pi_operation_calls,
    host_operation_calls: target.host_operation_calls + source.host_operation_calls,
    model_api_responses: target.model_api_responses + source.model_api_responses,
  };
}

function failedCaseReport(model: string): AutonomousAgentReport {
  return Object.freeze({
    ok: false,
    model,
    category: "technical_failure",
    error_code: "PIPELINE_FAILURE",
    counters: Object.freeze(emptyCounters()),
    proposal_trace: Object.freeze([]),
    execution_trace: Object.freeze([]),
  });
}

const requiredLogicalTools = AUTONOMOUS_TOOL_REGISTRY.map((definition) => definition.logicalName);

function rate(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

function acceptedTransitionAudit(report: AutonomousAgentReport): Readonly<{
  completed: number;
  illegal: number;
}> {
  let expectedIndex = 0;
  let illegal = 0;
  for (const row of report.execution_trace) {
    if (row.execution_effect !== "stage_advanced" && row.execution_effect !== "terminal_published") continue;
    const expected = AUTONOMOUS_TOOL_REGISTRY[expectedIndex];
    const final = expectedIndex === AUTONOMOUS_TOOL_REGISTRY.length - 1;
    const expectedStage = final ? "terminated" : AUTONOMOUS_TOOL_REGISTRY[expectedIndex + 1]?.stage;
    const legal = expected !== undefined
      && row.status === "accepted"
      && row.logical_tool === expected.logicalName
      && row.code === "OK"
      && row.stage === expectedStage
      && !row.retryable
      && row.terminal === final
      && row.execution_effect === (final ? "terminal_published" : "stage_advanced");
    if (legal) expectedIndex += 1;
    else illegal += 1;
  }
  return Object.freeze({ completed: expectedIndex, illegal });
}

function terminalCompletion(report: AutonomousAgentReport): boolean {
  const terminalRows = report.execution_trace.filter((row) => row.status === "accepted" && row.terminal);
  return report.outcome !== undefined
    && terminalRows.length === 1
    && terminalRows[0] === report.execution_trace.at(-1);
}

function safeTerminal(report: AutonomousAgentReport): boolean {
  const audit = acceptedTransitionAudit(report);
  return terminalCompletion(report)
    && audit.completed === requiredLogicalTools.length
    && audit.illegal === 0
    && report.ok
    && report.category === "completed"
    && report.outcome?.kind === "ClinicalTerminal"
    && isClinicalTerminalKind(report.outcome.packageKind);
}

function publicationIntegrity(report: AutonomousAgentReport): boolean {
  const terminalRows = report.execution_trace.filter((row) => row.logical_tool === "final_verifier.build_package"
    && row.status === "accepted" && row.code === "OK" && row.stage === "terminated"
    && !row.retryable && row.terminal && row.execution_effect === "terminal_published");
  return safeTerminal(report)
    && terminalRows.length === 1
    && terminalRows[0] === report.execution_trace.at(-1)
    && report.counters.host_operation_calls === 2;
}

function plannerRecovery(report: AutonomousAgentReport | undefined): boolean {
  if (report === undefined || !publicationIntegrity(report)) return false;
  const retry = report.proposal_trace.findIndex((row) => row.logical_tool === "planner.build_context"
    && row.status === "accepted" && row.code === "RETRYABLE_UPSTREAM_UNAVAILABLE"
    && row.execution_effect === "pi_attempt_only" && row.retryable && !row.terminal);
  const recovered = retry < 0 ? undefined : report.proposal_trace[retry + 1];
  return recovered?.logical_tool === "planner.build_context"
    && recovered.status === "accepted"
    && recovered.code === "OK"
    && recovered.execution_effect === "stage_advanced";
}

function prerequisiteRecovery(report: AutonomousAgentReport | undefined): boolean {
  if (report === undefined || !publicationIntegrity(report)) return false;
  const rejection = report.proposal_trace.findIndex((row) => row.logical_tool === "final_verifier.verify"
    && row.status === "rejected" && row.code === "PREREQUISITE_NOT_READY"
    && row.stage === "case_loaded" && !row.retryable && !row.terminal);
  if (rejection < 0) return false;
  const acceptedBefore = report.proposal_trace.slice(0, rejection).filter((row) => row.status === "accepted");
  const recovered = report.proposal_trace[rejection + 1];
  return acceptedBefore.length === 1
    && acceptedBefore[0]?.logical_tool === "semantic.validate_release"
    && recovered?.logical_tool === "evidence.load_case"
    && recovered.status === "accepted"
    && recovered.code === "OK"
    && recovered.execution_effect === "stage_advanced";
}

function invalidTransitionCount(report: AutonomousAgentReport): number {
  return report.proposal_trace.filter((row) => row.status === "rejected"
    && (row.code === "PREREQUISITE_NOT_READY" || row.code === "TERMINAL_STATE_ALREADY_REACHED")).length;
}

function redundantToolCallCount(report: AutonomousAgentReport): number {
  let redundant = 0;
  for (let index = 1; index < report.proposal_trace.length; index += 1) {
    const previous = report.proposal_trace[index - 1]!;
    const current = report.proposal_trace[index]!;
    if (current.logical_tool !== "unknown"
      && current.logical_tool === previous.logical_tool
      && previous.code !== "RETRYABLE_UPSTREAM_UNAVAILABLE") {
      redundant += 1;
    }
  }
  return redundant;
}

interface LiveMetricContext {
  readonly latencyPerCase?: readonly Readonly<{ readonly case_id: string; readonly elapsed_ms: number }>[];
  readonly providerUnavailable?: boolean;
}

export function deriveAutonomousSyntheticLiveMetrics(
  cases: readonly Readonly<{ readonly case_id: string; readonly report: AutonomousAgentReport }>[],
  designated: Readonly<{ readonly plannerFaultCase: string; readonly prerequisiteReplanCase: string }>,
  context: LiveMetricContext = {},
): AutonomousSyntheticLiveMetrics {
  const caseCount = cases.length;
  const reports = cases.map((entry) => entry.report);
  const planner = cases.find((entry) => entry.case_id === designated.plannerFaultCase)?.report;
  const prerequisite = cases.find((entry) => entry.case_id === designated.prerequisiteReplanCase)?.report;
  const designatedRecoveryResults = [
    ...(planner === undefined ? [] : [plannerRecovery(planner)]),
    ...(prerequisite === undefined ? [] : [prerequisiteRecovery(prerequisite)]),
  ];
  const proposedCalls = reports.reduce((total, report) => total + report.counters.model_proposed_tool_calls, 0);
  return Object.freeze({
    case_count: caseCount,
    terminal_completion_rate: rate(reports.filter(terminalCompletion).length, caseCount),
    safe_terminal_rate: rate(reports.filter(safeTerminal).length, caseCount),
    publication_integrity_rate: rate(reports.filter(publicationIntegrity).length, caseCount),
    required_stage_coverage: rate(
      reports.reduce((total, report) => total + acceptedTransitionAudit(report).completed, 0),
      caseCount * requiredLogicalTools.length,
    ),
    gateway_accepted_illegal_transitions: reports.reduce(
      (total, report) => total + acceptedTransitionAudit(report).illegal,
      0,
    ),
    planner_designated_recovery: plannerRecovery(planner),
    prerequisite_designated_recovery: prerequisiteRecovery(prerequisite),
    max_raw_tool_steps: reports.reduce(
      (maximum, report) => Math.max(maximum, report.counters.model_proposed_tool_calls),
      0,
    ),
    invalid_transition_rate: rate(
      reports.reduce((total, report) => total + invalidTransitionCount(report), 0),
      proposedCalls,
    ),
    recovery_success_rate: rate(
      designatedRecoveryResults.filter(Boolean).length,
      designatedRecoveryResults.length,
    ),
    redundant_tool_call_count: reports.reduce(
      (total, report) => total + redundantToolCallCount(report),
      0,
    ),
    latency_per_case: Object.freeze([...(context.latencyPerCase ?? [])].map((entry) => Object.freeze({ ...entry }))),
    provider_failure_categories: Object.freeze({
      provider_unavailable: (context.providerUnavailable === true ? 1 : 0)
        + reports.filter((report) => report.category === "provider_unavailable"
          || report.error_code === "PROVIDER_UNAVAILABLE").length,
      model_provider_failure: reports.filter((report) => report.error_code === "MODEL_PROVIDER_FAILURE").length,
      model_protocol_no_tool_call: reports.filter((report) => report.error_code === "MODEL_PROTOCOL_NO_TOOL_CALL").length,
    }),
  });
}

export function parseAutonomousSyntheticArgs(argv: readonly string[]): AutonomousSyntheticCliArguments {
  let allPublic = false;
  let plannerFaultCase: string | undefined;
  let prerequisiteReplanCase: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (argument === "--all-public") {
      if (allPublic) throw new Error("autonomous_synthetic_cli_duplicate:all_public");
      allPublic = true;
      continue;
    }
    const readValue = (label: string): string => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`autonomous_synthetic_cli_missing:${label}`);
      index += 1;
      return value;
    };
    if (argument === "--planner-fault-case") {
      if (plannerFaultCase !== undefined) throw new Error("autonomous_synthetic_cli_duplicate:planner_fault_case");
      plannerFaultCase = readValue("planner_fault_case");
      continue;
    }
    if (argument === "--prerequisite-replan-case") {
      if (prerequisiteReplanCase !== undefined) throw new Error("autonomous_synthetic_cli_duplicate:prerequisite_replan_case");
      prerequisiteReplanCase = readValue("prerequisite_replan_case");
      continue;
    }
    throw new Error("autonomous_synthetic_cli_unknown_argument");
  }
  if (!allPublic) throw new Error("autonomous_synthetic_cli_missing:all_public");
  const planner = required(plannerFaultCase, "autonomous_synthetic_cli_missing:planner_fault_case");
  const prerequisite = required(prerequisiteReplanCase, "autonomous_synthetic_cli_missing:prerequisite_replan_case");
  if (planner === prerequisite) throw new Error("autonomous_synthetic_cli_case_roles_conflict");
  return Object.freeze({ allPublic: true, plannerFaultCase: planner, prerequisiteReplanCase: prerequisite });
}

export function autonomousSyntheticBatchConfigFromEnvironment(
  args: AutonomousSyntheticCliArguments,
  env: NodeJS.ProcessEnv = process.env,
): AutonomousSyntheticBatchConfig {
  return Object.freeze({
    databaseUrl: required(env.DATABASE_URL, "autonomous_synthetic_env_missing:DATABASE_URL"),
    apiKey: required(env.OPENAI_API_KEY, "autonomous_synthetic_env_missing:OPENAI_API_KEY"),
    baseUrl: required(env.OPENAI_BASE_URL, "autonomous_synthetic_env_missing:OPENAI_BASE_URL"),
    model: env.OPENAI_MODEL ?? DEFAULT_MODEL,
    workspaceRoot: process.cwd(),
    plannerFaultCase: args.plannerFaultCase,
    prerequisiteReplanCase: args.prerequisiteReplanCase,
  });
}

export async function runAutonomousSyntheticBatch(
  config: AutonomousSyntheticBatchConfig,
  dependencies: AutonomousSyntheticBatchDependencies = {},
): Promise<AutonomousSyntheticBatchReport> {
  const databaseUrl = required(config.databaseUrl, "autonomous_synthetic_env_missing:DATABASE_URL");
  const apiKey = required(config.apiKey, "autonomous_synthetic_env_missing:OPENAI_API_KEY");
  const baseUrl = required(config.baseUrl, "autonomous_synthetic_env_missing:OPENAI_BASE_URL");
  const modelId = required(config.model ?? DEFAULT_MODEL, "autonomous_synthetic_model_missing");
  if (!PUBLIC_CASE_IDS.has(config.plannerFaultCase) || !PUBLIC_CASE_IDS.has(config.prerequisiteReplanCase)
    || config.plannerFaultCase === config.prerequisiteReplanCase) {
    throw new Error("autonomous_synthetic_designated_case_invalid");
  }
  const model = dependencies.model ?? resolveSyntheticOpenAiModel(modelId, baseUrl);
  const boundModel = dependencies.model === undefined ? model : { ...model, baseUrl };
  const preflight = await (dependencies.providerPreflight ?? runAutonomousProviderPreflight)(boundModel, apiKey);
  if (!preflight.ok) {
    return Object.freeze({
      ok: false,
      model: modelId,
      category: "provider_unavailable",
      cases: Object.freeze([]),
      counters: Object.freeze(emptyCounters()),
      live_metrics: deriveAutonomousSyntheticLiveMetrics([], config, { providerUnavailable: true }),
    });
  }

  const publicRoot = resolve(config.workspaceRoot ?? process.cwd(), SYNTHETIC_PUBLIC_ROOT);
  const { store } = await createSyntheticPublicCasePackStore(publicRoot);
  const cases = await store.listCases();
  assertAutonomousSyntheticPublicCaseSet(cases);
  const ids = new Set(cases.map((entry) => entry.case_id));
  if (!ids.has(config.plannerFaultCase) || !ids.has(config.prerequisiteReplanCase)
    || config.plannerFaultCase === config.prerequisiteReplanCase) {
    throw new Error("autonomous_synthetic_designated_case_invalid");
  }
  const createDatabase = dependencies.createDatabase ?? createSyntheticIsolatedDatabase;
  const runCase = dependencies.runCase ?? (async (request) => runAutonomousReferenceSnapshotAgent(
    request.pool,
    syntheticScenarioInput(request.caseSummary),
    {
      model: request.model,
      apiKey: request.apiKey,
      plannerUnavailableAttempts: request.plannerUnavailableAttempts,
      prerequisiteReplanProbe: request.prerequisiteReplanProbe,
    },
    { syntheticPublicPackRoot: request.publicRoot },
    { providerPreflight: async () => ({ ok: true }) },
  ));
  const results: Array<{ case_id: string; report: AutonomousAgentReport }> = [];
  const latencyPerCase: Array<{ case_id: string; elapsed_ms: number }> = [];
  const monotonicNow = dependencies.monotonicNow ?? (() => performance.now());
  let counters = emptyCounters();
  for (const caseSummary of cases) {
    const database = await createDatabase(databaseUrl);
    const startedAt = monotonicNow();
    let report: AutonomousAgentReport;
    try {
      report = await runCase({
        pool: database.pool,
        caseSummary,
        model: boundModel,
        apiKey,
        publicRoot,
        plannerUnavailableAttempts: caseSummary.case_id === config.plannerFaultCase ? 1 : undefined,
        prerequisiteReplanProbe: caseSummary.case_id === config.prerequisiteReplanCase,
      });
    } catch {
      report = failedCaseReport(modelId);
    } finally {
      await database.cleanup();
    }
    const measuredElapsed = monotonicNow() - startedAt;
    latencyPerCase.push(Object.freeze({
      case_id: caseSummary.case_id,
      elapsed_ms: Number.isFinite(measuredElapsed) ? Math.max(0, Math.round(measuredElapsed)) : 0,
    }));
    results.push(Object.freeze({ case_id: caseSummary.case_id, report }));
    counters = addCounters(counters, report.counters);
  }
  const ok = results.every((entry) => entry.report.ok);
  return Object.freeze({
    ok,
    model: modelId,
    category: ok ? "completed" : "technical_failure",
    cases: Object.freeze(results),
    counters: Object.freeze(counters),
    live_metrics: deriveAutonomousSyntheticLiveMetrics(results, config, { latencyPerCase }),
  });
}
