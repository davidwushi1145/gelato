import {
  Agent,
  type AgentMessage,
  type AgentTool,
  type AgentToolResult,
} from "@earendil-works/pi-agent-core";
import {
  streamSimple,
  Type,
  type Message,
  type Model,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import {
  normalizeAutonomousTransportArguments,
  type AutonomousCounters,
} from "./autonomous-contract.js";
import {
  AUTONOMOUS_PLANNER_MATCH_RUNTIME_NAME,
  composeAutonomousPackageToolDescription,
} from "./autonomous-package-tool-classification.js";
import {
  AUTONOMOUS_PACKAGE_IDS,
  AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
  autonomousPackageCatalogPrompt,
  type AutonomousPackageCatalog,
  type AutonomousPackageCatalogEntry,
  type AutonomousPackageCatalogTool,
  type AutonomousPackageId,
} from "./autonomous-package-catalog.js";
import {
  autonomousPackageRejectedGatewayResult,
  autonomousPackageToolParameters,
  autonomousStageDefinitionForRuntimeName,
  type AutonomousPackageExecutionEffect,
  type AutonomousPackageGatewayResult,
  type AutonomousPackageSafeCode,
  type AutonomousPackageToolGatewayLike,
  type AutonomousPackageToolObservation,
  type AutonomousPackageTraceRow,
} from "./autonomous-package-tool-gateway.js";
import { AutonomousPackageKnowledgeWorkingMemory } from "./autonomous-package-working-memory.js";

export const AUTONOMOUS_PROGRESSIVE_MAX_TOOL_STEPS = 48;

const AUTONOMOUS_PROGRESSIVE_PROVIDER_RETRIES = 2;
const AUTONOMOUS_PROGRESSIVE_PROVIDER_MAX_RETRY_DELAY_MS = 15_000;
const AUTONOMOUS_PROGRESSIVE_PROVIDER_TIMEOUT_MS = 120_000;

const packageOpenParameters = Type.Object({
  package: Type.Union(AUTONOMOUS_PACKAGE_IDS.map((packageId) => Type.Literal(packageId))),
}, { additionalProperties: false });

interface PackageOpenParameters {
  readonly package: AutonomousPackageId;
}

export interface AutonomousPackageDisclosureEvent {
  readonly packageId: AutonomousPackageId;
  readonly toolCount: number;
}

type AutonomousPackageToolInvoker = (
  tool: AutonomousPackageCatalogTool,
  toolCallId: string,
  params: unknown,
  signal?: AbortSignal,
) => Promise<AgentToolResult<unknown>>;

export interface AutonomousProgressiveAgentConfig {
  readonly catalog: AutonomousPackageCatalog;
  readonly model: Model<any>;
  readonly apiKey: string;
  readonly packageToolGateway: AutonomousPackageToolGatewayLike;
  readonly onPackageOpened?: (event: AutonomousPackageDisclosureEvent) => void;
}

export interface AutonomousProgressiveAgentReport {
  readonly counters: AutonomousCounters;
  readonly model_usage: Readonly<{
    readonly input_tokens: number;
    readonly output_tokens: number;
    readonly cache_read_tokens: number;
    readonly cache_write_tokens: number;
    readonly total_tokens: number;
    readonly reported_cost: number;
  }>;
  readonly proposal_trace: readonly AutonomousPackageTraceRow[];
  readonly execution_trace: readonly AutonomousPackageTraceRow[];
  readonly active_package?: AutonomousPackageId;
}

export interface AutonomousProgressiveAgentHandle {
  readonly agent: Agent;
  readonly disclosure: AutonomousPackageDisclosureController;
  report(): AutonomousProgressiveAgentReport;
}

type BeforePackageOpen = (
  toolCallId: string,
  params: PackageOpenParameters,
) => AgentToolResult<unknown> | undefined;

type AfterPackageOpen = (
  toolCallId: string,
  event: AutonomousPackageDisclosureEvent,
) => void;

function zeroTemperatureStream(
  model: Model<any>,
  context: Parameters<typeof streamSimple>[1],
  options?: SimpleStreamOptions,
) {
  return streamSimple(model, context, {
    ...options,
    temperature: 0,
    maxTokens: Math.min(model.maxTokens || 4_096, 4_096),
    timeoutMs: AUTONOMOUS_PROGRESSIVE_PROVIDER_TIMEOUT_MS,
    maxRetries: AUTONOMOUS_PROGRESSIVE_PROVIDER_RETRIES,
    maxRetryDelayMs: AUTONOMOUS_PROGRESSIVE_PROVIDER_MAX_RETRY_DELAY_MS,
  });
}

function packageProviderTool(
  entry: AutonomousPackageCatalogTool,
  invokePackageTool: AutonomousPackageToolInvoker,
): AgentTool {
  if (typeof entry.runtimeTool.description !== "string") {
    throw new Error(`autonomous_package_tool_description_missing:${entry.runtimeName}`);
  }
  return {
    name: entry.providerName,
    label: entry.runtimeTool.label ?? entry.runtimeName,
    description: composeAutonomousPackageToolDescription(entry.runtimeName, entry.runtimeTool.description),
    parameters: autonomousPackageToolParameters(entry),
    prepareArguments: normalizeAutonomousTransportArguments,
    executionMode: "sequential",
    execute: (toolCallId, params, signal) => invokePackageTool(entry, toolCallId, params, signal),
  };
}

function packageDisclosedResult(
  event: AutonomousPackageDisclosureEvent,
): AgentToolResult<AutonomousPackageDisclosureEvent> {
  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: "accepted",
        effect: "package_disclosed",
        package: event.packageId,
        tool_count: event.toolCount,
      }),
    }],
    details: event,
  };
}

export class AutonomousPackageDisclosureController {
  private active?: AutonomousPackageCatalogEntry;
  private revisionValue = 0;
  private readonly catalog: AutonomousPackageCatalog;
  private readonly selector: AgentTool;

  constructor(
    catalog: AutonomousPackageCatalog,
    onPackageOpened?: (event: AutonomousPackageDisclosureEvent) => void,
    beforePackageOpen?: BeforePackageOpen,
    afterPackageOpen?: AfterPackageOpen,
  ) {
    this.catalog = catalog;
    this.selector = {
      name: AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
      label: "Open Gelato package",
      description: `Select exactly one active PI package. Valid package ids: ${AUTONOMOUS_PACKAGE_IDS.join(", ")}. The selected package replaces any previously active package on the next model turn.`,
      parameters: packageOpenParameters,
      prepareArguments: normalizeAutonomousTransportArguments,
      executionMode: "sequential",
      execute: async (toolCallId: string, rawParams: unknown) => {
        const params = normalizeAutonomousTransportArguments(rawParams) as PackageOpenParameters;
        const blocked = beforePackageOpen?.(toolCallId, params);
        if (blocked !== undefined) return blocked;
        const entry = this.openPackage(params.package);
        const details = Object.freeze({ packageId: entry.id, toolCount: entry.tools.length });
        onPackageOpened?.(details);
        afterPackageOpen?.(toolCallId, details);
        return packageDisclosedResult(details);
      },
    };
  }

  get activePackage(): AutonomousPackageId | undefined {
    return this.active?.id;
  }

  get revision(): number {
    return this.revisionValue;
  }

  openPackage(packageId: string): AutonomousPackageCatalogEntry {
    const entry = this.catalog.requirePackage(packageId);
    this.active = entry;
    this.revisionValue += 1;
    return entry;
  }

  visibleTools(invokePackageTool: AutonomousPackageToolInvoker): readonly AgentTool[] {
    if (this.active === undefined) return Object.freeze([this.selector]);
    return Object.freeze([
      this.selector,
      ...this.active.tools.map((entry) => packageProviderTool(entry, invokePackageTool)),
    ]);
  }
}

interface ProgressiveProposalDecision {
  readonly step: number;
  readonly runtimeTool: string;
  readonly packageId?: AutonomousPackageId;
  readonly tool?: AutonomousPackageCatalogTool;
  readonly observation?: AutonomousPackageToolObservation;
  readonly allowed: boolean;
  finalized: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isClosedEmptyArguments(value: unknown): boolean {
  return isRecord(value) && Object.keys(value).length === 0;
}

function packageIdFromOpenArguments(
  value: unknown,
  catalog: AutonomousPackageCatalog,
): AutonomousPackageId | undefined {
  if (!isRecord(value) || Object.keys(value).length !== 1 || typeof value.package !== "string") return undefined;
  return catalog.getPackage(value.package)?.id;
}

function packageOpenObservation(
  packageId: AutonomousPackageId,
): AutonomousPackageToolObservation {
  return Object.freeze({
    runtime_tool: AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
    package_id: packageId,
    status: "accepted",
    code: "OK",
    stage: "unknown",
    retryable: false,
    terminal: false,
  });
}

function traceRow(
  step: number,
  observation: AutonomousPackageToolObservation,
  executionEffect: AutonomousPackageExecutionEffect,
): AutonomousPackageTraceRow {
  return Object.freeze({ step, ...observation, execution_effect: executionEffect });
}

function sanitizeMessages(
  messages: AgentMessage[],
  replacements: ReadonlyMap<string, AgentToolResult<unknown>>,
): Message[] {
  const sanitized: Message[] = [];
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant" && message.role !== "toolResult") continue;
    if (message.role !== "toolResult") {
      sanitized.push(message);
      continue;
    }
    const replacement = replacements.get(message.toolCallId);
    if (replacement === undefined) {
      sanitized.push(message);
      continue;
    }
    sanitized.push({
      ...message,
      content: replacement.content,
      details: replacement.details,
      isError: true,
    });
  }
  return sanitized;
}

function frozenCounters(counters: AutonomousCounters): AutonomousCounters {
  return Object.freeze({ ...counters });
}

function aggregateModelUsage(messages: readonly AgentMessage[]): AutonomousProgressiveAgentReport["model_usage"] {
  const usage = {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    total_tokens: 0,
    reported_cost: 0,
  };
  for (const message of messages) {
    if (message.role !== "assistant" || !("usage" in message)) continue;
    usage.input_tokens += message.usage.input;
    usage.output_tokens += message.usage.output;
    usage.cache_read_tokens += message.usage.cacheRead;
    usage.cache_write_tokens += message.usage.cacheWrite;
    usage.total_tokens += message.usage.totalTokens;
    usage.reported_cost += message.usage.cost.total;
  }
  return Object.freeze(usage);
}

export function createAutonomousProgressiveAgent(
  config: AutonomousProgressiveAgentConfig,
): AutonomousProgressiveAgentHandle {
  if (config.packageToolGateway === undefined) {
    throw new Error("autonomous_progressive_package_gateway_required");
  }

  const counters = {
    model_proposed_tool_calls: 0,
    gateway_accepted_tool_calls: 0,
    gateway_rejected_tool_calls: 0,
    internal_pi_operation_calls: 0,
    host_operation_calls: 0,
    model_api_responses: 0,
  };
  const proposalTrace: AutonomousPackageTraceRow[] = [];
  const executionTrace: AutonomousPackageTraceRow[] = [];
  const decisions = new Map<string, ProgressiveProposalDecision>();
  const replacements = new Map<string, AgentToolResult<unknown>>();
  const knowledgeWorkingMemory = new AutonomousPackageKnowledgeWorkingMemory();

  const finalize = (
    decision: ProgressiveProposalDecision,
    result: AutonomousPackageGatewayResult,
  ): void => {
    if (decision.finalized) return;
    decision.finalized = true;
    const row = traceRow(decision.step, result.observation, result.execution_effect);
    proposalTrace.push(row);
    if (result.observation.status === "accepted") {
      counters.gateway_accepted_tool_calls += 1;
      counters.internal_pi_operation_calls += result.internal_pi_operation_calls;
      counters.host_operation_calls += result.host_operation_calls;
      executionTrace.push(row);
    } else {
      counters.gateway_rejected_tool_calls += 1;
    }
  };

  const finalizeById = (toolCallId: string, result: AutonomousPackageGatewayResult): void => {
    const decision = decisions.get(toolCallId);
    if (decision === undefined) return;
    finalize(decision, result);
    if (result.observation.status === "rejected") replacements.set(toolCallId, result.model_result);
  };

  const finalizePendingDecisions = (): void => {
    for (const [toolCallId, decision] of decisions) {
      if (decision.finalized) continue;
      finalizeById(toolCallId, autonomousPackageRejectedGatewayResult(
        decision.runtimeTool,
        decision.packageId,
        "PIPELINE_FAILURE",
        "unknown",
        true,
      ));
    }
  };

  let disclosure!: AutonomousPackageDisclosureController;
  const invokePackageTool: AutonomousPackageToolInvoker = async (tool, toolCallId, params, signal) => {
    const decision = decisions.get(toolCallId);
    if (decision === undefined || !decision.allowed || decision.tool !== tool) {
      const rejected = autonomousPackageRejectedGatewayResult(
        tool.runtimeName,
        tool.packageId,
        decision?.observation?.code ?? "MODEL_PROVIDER_FAILURE",
      );
      finalizeById(toolCallId, rejected);
      return rejected.model_result;
    }

    let result: AutonomousPackageGatewayResult;
    try {
      result = await config.packageToolGateway.execute(
        tool,
        toolCallId,
        normalizeAutonomousTransportArguments(params),
        disclosure.activePackage,
        signal,
        knowledgeWorkingMemory,
      );
    } catch {
      result = autonomousPackageRejectedGatewayResult(
        tool.runtimeName,
        tool.packageId,
        "PIPELINE_FAILURE",
        "unknown",
        true,
      );
    }
    finalizeById(toolCallId, result);
    return result.model_result;
  };

  disclosure = new AutonomousPackageDisclosureController(
    config.catalog,
    config.onPackageOpened,
    (toolCallId) => {
      const decision = decisions.get(toolCallId);
      if (decision?.allowed === true) return undefined;
      const result = autonomousPackageRejectedGatewayResult(
        AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME,
        decision?.packageId,
        decision?.observation?.code ?? "MODEL_PROVIDER_FAILURE",
        "unknown",
        decision?.observation?.terminal ?? false,
      );
      finalizeById(toolCallId, result);
      return result.model_result;
    },
    (toolCallId, event) => {
      const decision = decisions.get(toolCallId);
      if (decision === undefined) return;
      const observation = packageOpenObservation(event.packageId);
      finalizeById(toolCallId, Object.freeze({
        observation,
        execution_effect: "package_disclosed" as const,
        internal_pi_operation_calls: 0,
        host_operation_calls: 0,
        model_result: packageDisclosedResult(event),
      }));
    },
  );

  let appliedRevision = disclosure.revision;
  let stepLimitExceeded = false;
  let agent!: Agent;
  agent = new Agent({
    initialState: {
      systemPrompt: [
        "Choose a package by calling package_open. The first request exposes only package_open.",
        "After an accepted package_open result, the next request exposes package_open plus every tool in exactly that package. Calling package_open again replaces, rather than accumulates, the active package tools.",
        "Return exactly one tool call with no nonempty free text whenever continuing with a tool.",
        "Required stage tools accept only an empty object and execute through the trusted snapshot gateway. Auxiliary tools execute through their package-native before and after hooks.",
        autonomousPackageCatalogPrompt(config.catalog),
      ].join("\n"),
      model: config.model,
      thinkingLevel: "off",
      tools: [...disclosure.visibleTools(invokePackageTool)],
    },
    getApiKey: (provider) => provider === config.model.provider ? config.apiKey : undefined,
    streamFn: zeroTemperatureStream,
    onResponse: () => { counters.model_api_responses += 1; },
    toolExecution: "sequential",
    convertToLlm: (messages) => sanitizeMessages(messages, replacements),
    beforeToolCall: async ({ toolCall }) => {
      const decision = decisions.get(toolCall.id);
      if (decision?.allowed === true || decision?.observation?.code === "MAX_TOOL_STEPS_EXCEEDED") {
        return undefined;
      }
      return {
        block: true,
        reason: JSON.stringify(decision?.observation
          ?? autonomousPackageRejectedGatewayResult("unknown", undefined, "MODEL_PROVIDER_FAILURE").observation),
      };
    },
    prepareNextTurn: () => {
      if (stepLimitExceeded) throw new Error("MAX_TOOL_STEPS_EXCEEDED");
      if (appliedRevision === disclosure.revision) return undefined;
      appliedRevision = disclosure.revision;
      const tools = [...disclosure.visibleTools(invokePackageTool)];
      agent.state.tools = tools;
      return {
        context: {
          systemPrompt: agent.state.systemPrompt,
          messages: agent.state.messages.slice(),
          tools,
        },
      };
    },
  });

  agent.subscribe((event) => {
    if (event.type !== "message_end" || event.message.role !== "assistant") return;
    const calls = event.message.content.filter((content) => content.type === "toolCall");
    const hasFreeText = event.message.content.some(
      (content) => content.type === "text" && content.text.trim().length > 0,
    );
    for (const call of calls) {
      counters.model_proposed_tool_calls += 1;
      const step = counters.model_proposed_tool_calls;
      const normalizedArguments = normalizeAutonomousTransportArguments(call.arguments);
      const tool = call.name === AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME
        ? undefined
        : config.catalog.getByProviderName(call.name);
      const packageId = call.name === AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME
        ? packageIdFromOpenArguments(normalizedArguments, config.catalog)
        : tool?.packageId;
      const runtimeTool = call.name === AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME
        ? AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME
        : tool?.runtimeName ?? "unknown";
      const closedHostBound = tool !== undefined
        && (autonomousStageDefinitionForRuntimeName(tool.runtimeName) !== undefined
          || tool.runtimeName === AUTONOMOUS_PLANNER_MATCH_RUNTIME_NAME);
      const code: AutonomousPackageSafeCode | undefined = step > AUTONOMOUS_PROGRESSIVE_MAX_TOOL_STEPS
        ? "MAX_TOOL_STEPS_EXCEEDED"
        : calls.length !== 1
          ? "MULTIPLE_TOOL_CALLS"
          : hasFreeText
            ? "MIXED_TEXT_TOOL_RESPONSE"
            : call.name === AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME && packageId === undefined
              ? "INVALID_TOOL_ARGUMENTS"
              : call.name !== AUTONOMOUS_PACKAGE_OPEN_TOOL_NAME && tool === undefined
                ? "TOOL_NOT_REGISTERED"
                : tool !== undefined && disclosure.activePackage !== tool.packageId
                  ? "STALE_PACKAGE_TOOL"
                  : closedHostBound && !isClosedEmptyArguments(normalizedArguments)
                    ? "INVALID_TOOL_ARGUMENTS"
                    : undefined;
      if (code === undefined) {
        decisions.set(call.id, {
          step,
          runtimeTool,
          ...(packageId === undefined ? {} : { packageId }),
          ...(tool === undefined ? {} : { tool }),
          allowed: true,
          finalized: false,
        });
        continue;
      }
      const rejected = autonomousPackageRejectedGatewayResult(
        runtimeTool,
        packageId,
        code,
        "unknown",
        code === "MAX_TOOL_STEPS_EXCEEDED",
      );
      const decision: ProgressiveProposalDecision = {
        step,
        runtimeTool,
        ...(packageId === undefined ? {} : { packageId }),
        ...(tool === undefined ? {} : { tool }),
        observation: rejected.observation,
        allowed: false,
        finalized: false,
      };
      decisions.set(call.id, decision);
      finalizeById(call.id, rejected);
      if (code === "MAX_TOOL_STEPS_EXCEEDED") {
        stepLimitExceeded = true;
        agent.abort();
        break;
      }
    }
  });

  agent.subscribe((event) => {
    if (event.type !== "message_end" || event.message.role !== "toolResult") return;
    const decision = decisions.get(event.message.toolCallId);
    if (decision === undefined || decision.finalized) return;
    const rejected = autonomousPackageRejectedGatewayResult(
      decision.runtimeTool,
      decision.packageId,
      "INVALID_TOOL_ARGUMENTS",
    );
    finalizeById(event.message.toolCallId, rejected);
  });

  agent.subscribe((event) => {
    if (event.type === "agent_end") knowledgeWorkingMemory.reset();
  });

  return Object.freeze({
    agent,
    disclosure,
    report(): AutonomousProgressiveAgentReport {
      finalizePendingDecisions();
      if (counters.model_proposed_tool_calls
        !== counters.gateway_accepted_tool_calls + counters.gateway_rejected_tool_calls) {
        throw new Error("autonomous_progressive_counter_partition_invalid");
      }
      return Object.freeze({
        counters: frozenCounters(counters),
        model_usage: aggregateModelUsage(agent.state.messages),
        proposal_trace: Object.freeze([...proposalTrace].sort((left, right) => left.step - right.step)),
        execution_trace: Object.freeze([...executionTrace].sort((left, right) => left.step - right.step)),
        ...(disclosure.activePackage === undefined ? {} : { active_package: disclosure.activePackage }),
      });
    },
  });
}
