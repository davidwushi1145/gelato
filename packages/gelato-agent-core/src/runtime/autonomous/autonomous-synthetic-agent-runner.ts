import {
  Agent,
  type AgentMessage,
  type AgentTool,
  type StreamFn,
} from "@earendil-works/pi-agent-core";
import {
  streamSimple,
  Type,
  type Message,
  type Model,
} from "@earendil-works/pi-ai";
import type {
  RunSnapshotOptions,
  SnapshotRunSpec,
} from "../../orchestrator/snapshot-orchestrator.js";
import type { Pool } from "pg";
import {
  createReferenceSnapshotExecution,
  type ReferenceScenarioExecutionOptions,
  type ReferenceScenarioInput,
} from "../reference-scenario-harness.js";
import {
  AUTONOMOUS_MAX_TOOL_STEPS,
  AUTONOMOUS_TOOL_REGISTRY,
  autonomousLogicalToolNameFromModelName,
  normalizeAutonomousTransportArguments,
  type AutonomousAgentReport,
  type AutonomousCounters,
  type AutonomousGatewayResult,
  type AutonomousLogicalToolName,
  type AutonomousSafeCode,
  type AutonomousToolObservation,
  type AutonomousTraceRow,
} from "./autonomous-contract.js";
import {
  AutonomousToolGateway,
  type AutonomousPlannerRecoveryProfile,
  type AutonomousToolGatewayLike,
} from "./autonomous-tool-gateway.js";

export interface AutonomousProviderPreflightResult {
  readonly ok: boolean;
  readonly category?: "provider_unavailable";
  readonly diagnostic?: Readonly<{
    api_responses: number;
    executions: number;
    assistant_messages: number;
    tool_calls: number;
    tool_results: number;
    agent_error: boolean;
    closed_empty_arguments: boolean;
    argument_type: string;
    argument_keys: readonly string[];
  }>;
}

export interface AutonomousSnapshotAgentConfig {
  readonly model: Model<any>;
  readonly apiKey: string;
  readonly spec: SnapshotRunSpec;
  readonly snapshotOptions: RunSnapshotOptions;
  readonly operationCounts?: () => Readonly<{ pi: number; host: number }>;
  readonly plannerRecovery?: AutonomousPlannerRecoveryProfile;
  readonly prerequisiteReplanProbe?: boolean;
}

export interface AutonomousSnapshotAgentDependencies {
  readonly gateway?: AutonomousToolGatewayLike;
  readonly providerPreflight?: (
    model: Model<any>,
    apiKey: string,
  ) => Promise<AutonomousProviderPreflightResult>;
  readonly onSanitizedToolResult?: (
    toolCallId: string,
    observation: AutonomousToolObservation,
  ) => void;
}

interface ProposalDecision {
  readonly step: number;
  readonly logicalName?: AutonomousLogicalToolName;
  readonly observation?: AutonomousToolObservation;
  readonly allowed: boolean;
  finalized: boolean;
}

function closedEmptyArguments(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).length === 0;
}

function observationText(observation: AutonomousToolObservation): string {
  return JSON.stringify(observation);
}

const AUTONOMOUS_PROVIDER_RETRIES = 2;
const AUTONOMOUS_PROVIDER_MAX_RETRY_DELAY_MS = 15_000;
const AUTONOMOUS_PROVIDER_TIMEOUT_MS = 120_000;

const zeroTemperatureStream: StreamFn = (model, context, options) => streamSimple(
  model,
  context,
  {
    ...options,
    temperature: 0,
    maxTokens: Math.min(model.maxTokens || 4_096, 4_096),
    timeoutMs: AUTONOMOUS_PROVIDER_TIMEOUT_MS,
    maxRetries: AUTONOMOUS_PROVIDER_RETRIES,
    maxRetryDelayMs: AUTONOMOUS_PROVIDER_MAX_RETRY_DELAY_MS,
  },
);

function traceRow(
  step: number,
  observation: AutonomousToolObservation,
  executionEffect: AutonomousTraceRow["execution_effect"],
): AutonomousTraceRow {
  return Object.freeze({ step, ...observation, execution_effect: executionEffect });
}

function rejectedObservation(
  logicalTool: AutonomousToolObservation["logical_tool"],
  code: AutonomousSafeCode,
): AutonomousToolObservation {
  return Object.freeze({
    logical_tool: logicalTool,
    status: "rejected",
    code,
    stage: "unknown",
    retryable: false,
    terminal: code === "MAX_TOOL_STEPS_EXCEEDED",
  });
}

function sanitizeMessages(
  messages: AgentMessage[],
  observations: ReadonlyMap<string, AutonomousToolObservation>,
): Message[] {
  const sanitized: Message[] = [];
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant" && message.role !== "toolResult") continue;
    if (message.role !== "toolResult") {
      sanitized.push(message);
      continue;
    }
    const observation = observations.get(message.toolCallId);
    if (observation === undefined) {
      sanitized.push(message);
      continue;
    }
    sanitized.push({
      ...message,
      content: [{ type: "text", text: observationText(observation) }],
      details: {},
      isError: observation.status === "rejected",
    });
  }
  return sanitized;
}

export async function runAutonomousProviderPreflight(
  model: Model<any>,
  apiKey: string,
): Promise<AutonomousProviderPreflightResult> {
  try {
    let apiResponses = 0;
    let executions = 0;
    const executeProbe: AgentTool["execute"] = async (_toolCallId, params) => {
      if (!closedEmptyArguments(normalizeAutonomousTransportArguments(params))) {
        throw new Error("provider_preflight_closed_schema_failed");
      }
      executions += 1;
      return {
        content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
        details: {},
      };
    };
    const tool: AgentTool = {
      name: "gelato_capability_probe",
      label: "Gelato capability probe",
      description: "Returns a fixed capability acknowledgement.",
      parameters: Type.Object({}, { additionalProperties: false }),
      prepareArguments: normalizeAutonomousTransportArguments,
      executionMode: "sequential",
      execute: executeProbe,
    };
    const legacyTool: AgentTool = {
      ...tool,
      name: "oncoloop_capability_probe",
      label: "Deprecated ONCOLOOP capability probe",
      async execute(toolCallId, params, signal, onUpdate) {
        process.emitWarning("oncoloop_capability_probe is deprecated; use gelato_capability_probe.", { code: "GELATO_LEGACY_TOOL" });
        return executeProbe(toolCallId, params, signal, onUpdate);
      },
    };
    const agent = new Agent({
      initialState: {
        systemPrompt: "Call the capability probe exactly once with an empty object, then acknowledge its result without another tool call.",
        model,
        thinkingLevel: "off",
        tools: [tool, legacyTool],
      },
      getApiKey: (provider) => provider === model.provider ? apiKey : undefined,
      streamFn: zeroTemperatureStream,
      onResponse: () => { apiResponses += 1; },
      toolExecution: "sequential",
    });
    await agent.prompt("Run the closed-schema native-tool capability probe.");
    const assistant = agent.state.messages.filter((message) => message.role === "assistant");
    const calls = assistant.flatMap((message) => message.content).filter((content) => content.type === "toolCall");
    const toolResults = agent.state.messages.filter((message) => message.role === "toolResult");
    const normalizedArguments = normalizeAutonomousTransportArguments(calls[0]?.arguments);
    if (agent.state.errorMessage !== undefined || apiResponses !== 2 || executions !== 1
      || assistant.length !== 2 || calls.length !== 1 || !closedEmptyArguments(normalizedArguments)
      || toolResults.length !== 1) {
      return Object.freeze({
        ok: false,
        category: "provider_unavailable" as const,
        diagnostic: Object.freeze({
          api_responses: apiResponses,
          executions,
          assistant_messages: assistant.length,
          tool_calls: calls.length,
          tool_results: toolResults.length,
          agent_error: agent.state.errorMessage !== undefined,
          closed_empty_arguments: closedEmptyArguments(normalizedArguments),
          argument_type: Array.isArray(calls[0]?.arguments) ? "array" : typeof calls[0]?.arguments,
          argument_keys: typeof calls[0]?.arguments === "object" && calls[0]?.arguments !== null
            && !Array.isArray(calls[0]?.arguments)
            ? Object.keys(calls[0].arguments as Record<string, unknown>).sort()
            : [],
        }),
      });
    }
    return Object.freeze({ ok: true });
  } catch {
    return Object.freeze({ ok: false, category: "provider_unavailable" });
  }
}

function reportCounters(counters: AutonomousCounters): AutonomousCounters {
  return Object.freeze({ ...counters });
}

export async function runAutonomousSnapshotAgent(
  config: AutonomousSnapshotAgentConfig,
  dependencies: AutonomousSnapshotAgentDependencies = {},
): Promise<AutonomousAgentReport> {
  const preflight = await (dependencies.providerPreflight ?? runAutonomousProviderPreflight)(config.model, config.apiKey);
  const counters = {
    model_proposed_tool_calls: 0,
    gateway_accepted_tool_calls: 0,
    gateway_rejected_tool_calls: 0,
    internal_pi_operation_calls: 0,
    host_operation_calls: 0,
    model_api_responses: 0,
  };
  const proposalTrace: AutonomousTraceRow[] = [];
  const executionTrace: AutonomousTraceRow[] = [];
  if (!preflight.ok) {
    return Object.freeze({
      ok: false,
      model: config.model.id,
      category: "provider_unavailable",
      error_code: "PROVIDER_UNAVAILABLE",
      counters: reportCounters(counters),
      proposal_trace: Object.freeze(proposalTrace),
      execution_trace: Object.freeze(executionTrace),
    });
  }

  const gateway = dependencies.gateway ?? new AutonomousToolGateway(
    config.spec,
    config.snapshotOptions,
    undefined,
    config.operationCounts,
    config.plannerRecovery,
  );
  const decisions = new Map<string, ProposalDecision>();
  const observations = new Map<string, AutonomousToolObservation>();
  let zeroToolResponses = 0;
  let fatalCode: AutonomousSafeCode | undefined;
  let outcome: AutonomousGatewayResult["outcome"];
  let agent!: Agent;

  const tools: AgentTool[] = AUTONOMOUS_TOOL_REGISTRY.map((definition) => ({
    name: definition.modelName,
    label: definition.logicalName,
    description: definition.description,
    parameters: definition.parameters,
    prepareArguments: normalizeAutonomousTransportArguments,
    executionMode: "sequential",
    async execute(toolCallId) {
      const decision = decisions.get(toolCallId);
      if (decision === undefined || !decision.allowed || decision.logicalName === undefined) {
        const observation = decision?.observation ?? rejectedObservation("unknown", "MODEL_PROVIDER_FAILURE");
        observations.set(toolCallId, observation);
        return { content: [{ type: "text", text: observationText(observation) }], details: {}, terminate: observation.terminal };
      }
      let result: AutonomousGatewayResult;
      try {
        result = await gateway.execute(decision.logicalName);
      } catch {
        fatalCode = "PIPELINE_FAILURE";
        const observation = rejectedObservation(decision.logicalName, "PIPELINE_FAILURE");
        observations.set(toolCallId, observation);
        decision.finalized = true;
        counters.gateway_rejected_tool_calls += 1;
        proposalTrace.push(traceRow(decision.step, observation, "none"));
        return { content: [{ type: "text", text: observationText(observation) }], details: {}, terminate: true };
      }
      observations.set(toolCallId, result.observation);
      decision.finalized = true;
      if (result.observation.status === "accepted") {
        counters.gateway_accepted_tool_calls += 1;
        counters.internal_pi_operation_calls += result.internal_pi_operation_calls;
        counters.host_operation_calls += result.host_operation_calls;
        const row = traceRow(decision.step, result.observation, result.execution_effect);
        proposalTrace.push(row);
        executionTrace.push(row);
      } else {
        counters.gateway_rejected_tool_calls += 1;
        proposalTrace.push(traceRow(decision.step, result.observation, result.execution_effect));
      }
      outcome = result.outcome ?? outcome;
      if (result.outcome?.kind === "PipelineFailure") fatalCode = "PIPELINE_FAILURE";
      return {
        content: [{ type: "text", text: observationText(result.observation) }],
        details: result.observation,
        terminate: result.observation.terminal,
      };
    },
  }));

  agent = new Agent({
    initialState: {
      systemPrompt: [
        "Tool names are transport-safe aliases; each description states its dotted logical identity, purpose, and single current-stage prerequisite. All 16 tools remain visible on every turn.",
        "Begin with transport tool semantic_validate_release. While terminal is false, return exactly one transport tool call per response with an empty-object argument and no free text; do not stop.",
        "After an accepted OK observation, select the transport tool whose current-stage prerequisite matches the returned stage. After a nonterminal PREREQUISITE_NOT_READY observation, reselect the transport tool whose current-stage prerequisite matches the returned stage. After a RETRYABLE_UPSTREAM_UNAVAILABLE observation, retry the same transport tool. Observe every sanitized result before acting. Stop only after terminal is true. Do not emit a complete plan.",
        ...(config.prerequisiteReplanProbe === true ? [
          "For this preregistered case only, after exactly one accepted operation, propose transport tool final_verifier_verify once. Then recover from the sanitized prerequisite observation without being given a continuation sequence.",
        ] : []),
      ].join(" "),
      model: config.model,
      thinkingLevel: "off",
      tools,
    },
    getApiKey: (provider) => provider === config.model.provider ? config.apiKey : undefined,
    streamFn: zeroTemperatureStream,
    onResponse: () => { counters.model_api_responses += 1; },
    toolExecution: "sequential",
    convertToLlm: (messages) => sanitizeMessages(messages, observations),
    beforeToolCall: async ({ toolCall }) => {
      const decision = decisions.get(toolCall.id);
      if (decision?.allowed === true || decision?.observation?.code === "MAX_TOOL_STEPS_EXCEEDED") return undefined;
      return { block: true, reason: observationText(decision?.observation ?? rejectedObservation("unknown", "MODEL_PROVIDER_FAILURE")) };
    },
  });
  agent.subscribe((event) => {
    if (event.type !== "message_end" || event.message.role !== "assistant") return;
    const calls = event.message.content.filter((content) => content.type === "toolCall");
    const hasFreeText = event.message.content.some(
      (content) => content.type === "text" && content.text.trim().length > 0,
    );
    if (calls.length === 0) {
      if (event.message.stopReason !== "error" && event.message.stopReason !== "aborted") zeroToolResponses += 1;
      return;
    }
    for (const call of calls) {
      counters.model_proposed_tool_calls += 1;
      const step = counters.model_proposed_tool_calls;
      const normalizedArguments = normalizeAutonomousTransportArguments(call.arguments);
      const logicalName = autonomousLogicalToolNameFromModelName(call.name);
      const code: AutonomousSafeCode | undefined = step > AUTONOMOUS_MAX_TOOL_STEPS
        ? "MAX_TOOL_STEPS_EXCEEDED"
        : calls.length !== 1
          ? "MULTIPLE_TOOL_CALLS"
          : hasFreeText
            ? "MIXED_TEXT_TOOL_RESPONSE"
            : logicalName === undefined
              ? "TOOL_NOT_REGISTERED"
              : !closedEmptyArguments(normalizedArguments)
                ? "INVALID_TOOL_ARGUMENTS"
                : undefined;
      if (code === undefined) {
        decisions.set(call.id, { step, logicalName, allowed: true, finalized: false });
        continue;
      }
      const observation = rejectedObservation(logicalName ?? "unknown", code);
      decisions.set(call.id, { step, logicalName, observation, allowed: false, finalized: true });
      observations.set(call.id, observation);
      counters.gateway_rejected_tool_calls += 1;
      proposalTrace.push(traceRow(step, observation, "none"));
      if (code === "MAX_TOOL_STEPS_EXCEEDED") {
        fatalCode = code;
      }
    }
  });
  agent.subscribe((event) => {
    if (event.type === "message_end" && event.message.role === "toolResult") {
      const observation = observations.get(event.message.toolCallId);
      if (observation !== undefined) {
        dependencies.onSanitizedToolResult?.(event.message.toolCallId, observation);
      }
      return;
    }
  });

  await agent.prompt("Advance the preselected governed case to a safe terminal package using the available logical tools.");
  for (const decision of decisions.values()) {
    if (decision.finalized) continue;
    decision.finalized = true;
    const observation = rejectedObservation(decision.logicalName ?? "unknown", "MODEL_PROVIDER_FAILURE");
    counters.gateway_rejected_tool_calls += 1;
    proposalTrace.push(traceRow(decision.step, observation, "none"));
  }
  if (counters.model_proposed_tool_calls
    !== counters.gateway_accepted_tool_calls + counters.gateway_rejected_tool_calls) {
    throw new Error("autonomous_counter_partition_invalid");
  }

  const frozenProposalTrace = Object.freeze([...proposalTrace].sort((left, right) => left.step - right.step));
  const frozenExecutionTrace = Object.freeze([...executionTrace].sort((left, right) => left.step - right.step));
  if (outcome?.kind === "ClinicalTerminal") {
    return Object.freeze({
      ok: true,
      model: config.model.id,
      category: "completed",
      outcome: Object.freeze({ kind: outcome.kind, packageKind: outcome.packageKind }),
      counters: reportCounters(counters),
      proposal_trace: frozenProposalTrace,
      execution_trace: frozenExecutionTrace,
    });
  }
  const errorCode = fatalCode
    ?? (agent.state.errorMessage === undefined
      ? zeroToolResponses > 0 ? "MODEL_PROTOCOL_NO_TOOL_CALL" : "PIPELINE_FAILURE"
      : "MODEL_PROVIDER_FAILURE");
  return Object.freeze({
    ok: false,
    model: config.model.id,
    category: "technical_failure",
    error_code: errorCode,
    outcome: outcome === undefined ? undefined : Object.freeze({ kind: outcome.kind }),
    counters: reportCounters(counters),
    proposal_trace: frozenProposalTrace,
    execution_trace: frozenExecutionTrace,
  });
}

export async function runAutonomousReferenceSnapshotAgent(
  pool: Pool,
  input: ReferenceScenarioInput,
  config: Readonly<{
    model: Model<any>;
    apiKey: string;
    plannerUnavailableAttempts?: 1 | 2 | 3;
    prerequisiteReplanProbe?: boolean;
  }>,
  executionOptions: ReferenceScenarioExecutionOptions = {},
  dependencies: AutonomousSnapshotAgentDependencies = {},
): Promise<AutonomousAgentReport> {
  const execution = await createReferenceSnapshotExecution(pool, input, undefined, executionOptions);
  return runAutonomousSnapshotAgent({
    model: config.model,
    apiKey: config.apiKey,
    spec: execution.spec,
    snapshotOptions: execution.snapshotOptions,
    operationCounts: execution.operationCounts,
    plannerRecovery: config.plannerUnavailableAttempts === undefined ? undefined : {
      unavailableAttempts: config.plannerUnavailableAttempts,
      probe: execution.plannerResolverUnavailableProbe,
    },
    prerequisiteReplanProbe: config.prerequisiteReplanProbe,
  }, dependencies);
}
