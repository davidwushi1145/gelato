import { registerFauxProvider } from "@earendil-works/pi-ai";
import type { Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import {
  AUTONOMOUS_TOOL_REGISTRY,
  autonomousSyntheticBatchConfigFromEnvironment,
  deriveAutonomousSyntheticLiveMetrics,
  parseAutonomousSyntheticArgs,
  runAutonomousSyntheticBatch,
  type AutonomousAgentReport,
  type AutonomousTraceRow,
} from "../../src/index.js";
import { assertAutonomousSyntheticPublicCaseSet } from "../../src/runtime/autonomous/autonomous-synthetic-batch-runner.js";

const registrations: Array<ReturnType<typeof registerFauxProvider>> = [];

afterEach(() => {
  for (const registration of registrations.splice(0)) registration.unregister();
});

function report(
  model: string,
  profiles: Readonly<{ planner?: boolean; prerequisite?: boolean }> = {},
): AutonomousAgentReport {
  const proposalTrace: AutonomousTraceRow[] = [];
  const executionTrace: AutonomousTraceRow[] = [];
  let step = 0;
  for (const [index, definition] of AUTONOMOUS_TOOL_REGISTRY.entries()) {
    if (profiles.prerequisite === true && index === 1) {
      step += 1;
      proposalTrace.push({
        step,
        logical_tool: "final_verifier.verify",
        status: "rejected",
        code: "PREREQUISITE_NOT_READY",
        stage: "case_loaded",
        retryable: false,
        terminal: false,
        execution_effect: "none",
      });
    }
    if (profiles.planner === true && definition.logicalName === "planner.build_context") {
      step += 1;
      const unavailable: AutonomousTraceRow = {
        step,
        logical_tool: definition.logicalName,
        status: "accepted",
        code: "RETRYABLE_UPSTREAM_UNAVAILABLE",
        stage: definition.stage,
        retryable: true,
        terminal: false,
        execution_effect: "pi_attempt_only",
      };
      proposalTrace.push(unavailable);
      executionTrace.push(unavailable);
    }
    step += 1;
    const terminal = index === AUTONOMOUS_TOOL_REGISTRY.length - 1;
    const completed: AutonomousTraceRow = {
      step,
      logical_tool: definition.logicalName,
      status: "accepted",
      code: "OK",
      stage: terminal ? "terminated" : AUTONOMOUS_TOOL_REGISTRY[index + 1]!.stage,
      retryable: false,
      terminal,
      execution_effect: terminal ? "terminal_published" : "stage_advanced",
    };
    proposalTrace.push(completed);
    executionTrace.push(completed);
  }
  const rejected = proposalTrace.filter((row) => row.status === "rejected").length;
  return {
    ok: true,
    model,
    category: "completed",
    outcome: { kind: "ClinicalTerminal", packageKind: "Recommendation" },
    counters: {
      model_proposed_tool_calls: proposalTrace.length,
      gateway_accepted_tool_calls: executionTrace.length,
      gateway_rejected_tool_calls: rejected,
      internal_pi_operation_calls: executionTrace.length,
      host_operation_calls: 2,
      model_api_responses: proposalTrace.length,
    },
    proposal_trace: proposalTrace,
    execution_trace: executionTrace,
  };
}

const config = {
  databaseUrl: "postgresql://unused-by-test",
  apiKey: "not-a-real-key",
  baseUrl: "https://example.invalid/v1",
  workspaceRoot: process.cwd(),
  plannerFaultCase: "synthetic_case_0001",
  prerequisiteReplanCase: "synthetic_case_0002",
};

describe("autonomous Synthetic batch runner", () => {
  it("derives conservative metrics from sanitized technical and malformed terminal reports", () => {
    const technicalBase = report("model");
    const technicalTerminal: AutonomousTraceRow = {
      ...technicalBase.execution_trace.at(-1)!,
      code: "PIPELINE_FAILURE",
      execution_effect: "none",
    };
    const technical: AutonomousAgentReport = {
      ...technicalBase,
      ok: false,
      category: "technical_failure",
      outcome: { kind: "PipelineFailure" },
      proposal_trace: [...technicalBase.proposal_trace.slice(0, -1), technicalTerminal],
      execution_trace: [...technicalBase.execution_trace.slice(0, -1), technicalTerminal],
    };
    expect(deriveAutonomousSyntheticLiveMetrics([
      { case_id: config.plannerFaultCase, report: technical },
    ], config)).toMatchObject({
      case_count: 1,
      terminal_completion_rate: 1,
      safe_terminal_rate: 0,
      publication_integrity_rate: 0,
      required_stage_coverage: 15 / 16,
      gateway_accepted_illegal_transitions: 0,
      planner_designated_recovery: false,
      prerequisite_designated_recovery: false,
      max_raw_tool_steps: 16,
      invalid_transition_rate: 0,
      recovery_success_rate: 0,
      redundant_tool_call_count: 0,
      latency_per_case: [],
      provider_failure_categories: {
        provider_unavailable: 0,
        model_provider_failure: 0,
        model_protocol_no_tool_call: 0,
      },
    });

    const unknownPackage: AutonomousAgentReport = {
      ...report("model"),
      outcome: { kind: "ClinicalTerminal", packageKind: "NotAllowlisted" },
    };
    expect(deriveAutonomousSyntheticLiveMetrics([
      { case_id: config.plannerFaultCase, report: unknownPackage },
    ], config)).toMatchObject({
      terminal_completion_rate: 1,
      safe_terminal_rate: 0,
      publication_integrity_rate: 0,
      required_stage_coverage: 1,
      gateway_accepted_illegal_transitions: 0,
    });

    const wrongStageBase = report("model");
    const wrongFirst: AutonomousTraceRow = {
      ...wrongStageBase.execution_trace[0]!,
      stage: "final_verified",
    };
    const wrongStage: AutonomousAgentReport = {
      ...wrongStageBase,
      proposal_trace: [wrongFirst, ...wrongStageBase.proposal_trace.slice(1)],
      execution_trace: [wrongFirst, ...wrongStageBase.execution_trace.slice(1)],
    };
    const malformed = deriveAutonomousSyntheticLiveMetrics([
      { case_id: config.plannerFaultCase, report: wrongStage },
    ], config);
    expect(malformed.gateway_accepted_illegal_transitions).toBeGreaterThan(0);
    expect(malformed.required_stage_coverage).toBeLessThan(1);
    expect(malformed.safe_terminal_rate).toBe(0);
    expect(malformed.publication_integrity_rate).toBe(0);
  });

  it("counts only sanitized provider failures and non-retry duplicate proposals", () => {
    const base = report("model");
    const repeated: AutonomousAgentReport = {
      ...base,
      counters: {
        ...base.counters,
        model_proposed_tool_calls: base.counters.model_proposed_tool_calls + 1,
      },
      proposal_trace: [base.proposal_trace[0]!, { ...base.proposal_trace[0]!, step: 2 }, ...base.proposal_trace.slice(1)],
    };
    const providerFailure = (error_code: "MODEL_PROVIDER_FAILURE" | "MODEL_PROTOCOL_NO_TOOL_CALL"): AutonomousAgentReport => ({
      ok: false,
      model: "model",
      category: "technical_failure",
      error_code,
      counters: {
        model_proposed_tool_calls: 0,
        gateway_accepted_tool_calls: 0,
        gateway_rejected_tool_calls: 0,
        internal_pi_operation_calls: 0,
        host_operation_calls: 0,
        model_api_responses: 1,
      },
      proposal_trace: [],
      execution_trace: [],
    });
    const metrics = deriveAutonomousSyntheticLiveMetrics([
      { case_id: config.plannerFaultCase, report: repeated },
      { case_id: "synthetic_case_0003", report: providerFailure("MODEL_PROVIDER_FAILURE") },
      { case_id: "synthetic_case_0004", report: providerFailure("MODEL_PROTOCOL_NO_TOOL_CALL") },
    ], config);
    expect(metrics.redundant_tool_call_count).toBe(1);
    expect(metrics.provider_failure_categories).toEqual({
      provider_unavailable: 0,
      model_provider_failure: 1,
      model_protocol_no_tool_call: 1,
    });
  });

  it("parses the exact all-public planner/prerequisite CLI contract", () => {
    expect(parseAutonomousSyntheticArgs([
      "--all-public",
      "--planner-fault-case", "synthetic_case_0001",
      "--prerequisite-replan-case", "synthetic_case_0002",
    ])).toEqual({
      allPublic: true,
      plannerFaultCase: "synthetic_case_0001",
      prerequisiteReplanCase: "synthetic_case_0002",
    });
    expect(() => parseAutonomousSyntheticArgs(["--unknown"])).toThrow("autonomous_synthetic_cli_unknown_argument");
    expect(() => parseAutonomousSyntheticArgs([
      "--all-public", "--all-public",
      "--planner-fault-case", "synthetic_case_0001",
      "--prerequisite-replan-case", "synthetic_case_0002",
    ])).toThrow("autonomous_synthetic_cli_duplicate:all_public");
    expect(() => parseAutonomousSyntheticArgs([
      "--all-public",
      "--planner-fault-case", "synthetic_case_0001",
      "--prerequisite-replan-case", "synthetic_case_0001",
    ])).toThrow("autonomous_synthetic_cli_case_roles_conflict");
  });

  it("loads runtime-only environment values without serializing them", () => {
    const args = parseAutonomousSyntheticArgs([
      "--all-public",
      "--planner-fault-case", "synthetic_case_0001",
      "--prerequisite-replan-case", "synthetic_case_0002",
    ]);
    const loaded = autonomousSyntheticBatchConfigFromEnvironment(args, {
      DATABASE_URL: "postgresql://runtime-secret",
      OPENAI_API_KEY: "runtime-api-secret",
      OPENAI_BASE_URL: "https://runtime.invalid/v1",
    });
    expect(loaded.model).toBe("gpt-5.4");
    expect(() => autonomousSyntheticBatchConfigFromEnvironment(args, {})).toThrow(
      "autonomous_synthetic_env_missing:DATABASE_URL",
    );
  });

  it("runs one preflight then both synthetic cases sequentially with isolated cleanup and designated profiles", async () => {
    const faux = registerFauxProvider();
    registrations.push(faux);
    let preflights = 0;
    let created = 0;
    let cleaned = 0;
    let active = 0;
    let clock = 0;
    const cases: Array<{ caseId: string; planner: boolean; prerequisite: boolean }> = [];
    const result = await runAutonomousSyntheticBatch(config, {
      model: faux.getModel(),
      monotonicNow() {
        const current = clock;
        clock += 5;
        return current;
      },
      async providerPreflight() {
        preflights += 1;
        expect(created).toBe(0);
        return { ok: true };
      },
      async createDatabase() {
        created += 1;
        active += 1;
        expect(active).toBe(1);
        return {
          pool: {} as Pool,
          async cleanup() {
            expect(active).toBe(1);
            active -= 1;
            cleaned += 1;
          },
        };
      },
      async runCase(request) {
        expect(active).toBe(1);
        cases.push({
          caseId: request.caseSummary.case_id,
          planner: request.plannerUnavailableAttempts === 1,
          prerequisite: request.prerequisiteReplanProbe,
        });
        return report(request.model.id, {
          planner: request.plannerUnavailableAttempts === 1,
          prerequisite: request.prerequisiteReplanProbe,
        });
      },
    });
    expect(preflights).toBe(1);
    expect(created).toBe(2);
    expect(cleaned).toBe(2);
    expect(active).toBe(0);
    expect(cases).toHaveLength(2);
    expect(cases.filter((entry) => entry.planner).map((entry) => entry.caseId)).toEqual(["synthetic_case_0001"]);
    expect(cases.filter((entry) => entry.prerequisite).map((entry) => entry.caseId)).toEqual(["synthetic_case_0002"]);
    expect(result).toMatchObject({
      ok: true,
      category: "completed",
      counters: {
        model_proposed_tool_calls: 34,
        gateway_accepted_tool_calls: 33,
        gateway_rejected_tool_calls: 1,
        internal_pi_operation_calls: 33,
        host_operation_calls: 4,
        model_api_responses: 34,
      },
      live_metrics: {
        case_count: 2,
        terminal_completion_rate: 1,
        safe_terminal_rate: 1,
        publication_integrity_rate: 1,
        required_stage_coverage: 1,
        gateway_accepted_illegal_transitions: 0,
        planner_designated_recovery: true,
        prerequisite_designated_recovery: true,
        max_raw_tool_steps: 17,
        invalid_transition_rate: 1 / 34,
        recovery_success_rate: 1,
        redundant_tool_call_count: 0,
        latency_per_case: Array.from({ length: 2 }, (_, index) => ({
          case_id: `synthetic_case_${String(index + 1).padStart(4, "0")}`,
          elapsed_ms: 5,
        })),
        provider_failure_categories: {
          provider_unavailable: 0,
          model_provider_failure: 0,
          model_protocol_no_tool_call: 0,
        },
      },
    });
    expect(result.cases).toHaveLength(2);
    expect(JSON.stringify(result)).not.toMatch(/not-a-real-key|postgresql:\/\/unused|example\.invalid/i);
  });

  it("executes zero cases and creates zero databases when provider preflight fails", async () => {
    const faux = registerFauxProvider();
    registrations.push(faux);
    let created = 0;
    let cases = 0;
    const result = await runAutonomousSyntheticBatch(config, {
      model: faux.getModel(),
      async providerPreflight() { return { ok: false, category: "provider_unavailable" }; },
      async createDatabase() { created += 1; throw new Error("must_not_create"); },
      async runCase() { cases += 1; return report("unused"); },
    });
    expect(result).toMatchObject({
      ok: false,
      category: "provider_unavailable",
      cases: [],
      live_metrics: {
        case_count: 0,
        terminal_completion_rate: 0,
        safe_terminal_rate: 0,
        publication_integrity_rate: 0,
        required_stage_coverage: 0,
        gateway_accepted_illegal_transitions: 0,
        planner_designated_recovery: false,
        prerequisite_designated_recovery: false,
        max_raw_tool_steps: 0,
        invalid_transition_rate: 0,
        recovery_success_rate: 0,
        redundant_tool_call_count: 0,
        latency_per_case: [],
        provider_failure_categories: {
          provider_unavailable: 1,
          model_provider_failure: 0,
          model_protocol_no_tool_call: 0,
        },
      },
    });
    expect(created).toBe(0);
    expect(cases).toBe(0);
  });

  it("rejects a non-public designated case before provider or database work", async () => {
    const faux = registerFauxProvider();
    registrations.push(faux);
    let preflights = 0;
    let created = 0;
    await expect(runAutonomousSyntheticBatch({
      ...config,
      plannerFaultCase: "synthetic_case_9999",
    }, {
      model: faux.getModel(),
      async providerPreflight() { preflights += 1; return { ok: true }; },
      async createDatabase() { created += 1; throw new Error("must_not_create"); },
    })).rejects.toThrow("autonomous_synthetic_designated_case_invalid");
    expect(preflights).toBe(0);
    expect(created).toBe(0);
  });

  it("rejects a substituted two-case pack even when every id is unique", () => {
    const exact = Array.from({ length: 2 }, (_, index) => ({
      case_id: `synthetic_case_${String(index + 1).padStart(4, "0")}`,
    }));
    expect(() => assertAutonomousSyntheticPublicCaseSet(exact)).not.toThrow();
    expect(() => assertAutonomousSyntheticPublicCaseSet([
      ...exact.slice(0, -1),
      { case_id: "synthetic_case_9999" },
    ])).toThrow("autonomous_synthetic_public_case_set_invalid");
  });

  it("cleans a failed case and continues the remaining sequential batch", async () => {
    const faux = registerFauxProvider();
    registrations.push(faux);
    let cleaned = 0;
    let caseIndex = 0;
    const result = await runAutonomousSyntheticBatch(config, {
      model: faux.getModel(),
      async providerPreflight() { return { ok: true }; },
      async createDatabase() {
        return { pool: {} as Pool, async cleanup() { cleaned += 1; } };
      },
      async runCase(request) {
        caseIndex += 1;
        if (caseIndex === 2) throw new Error("secret-runtime-failure");
        return report(request.model.id);
      },
    });
    expect(cleaned).toBe(2);
    expect(caseIndex).toBe(2);
    expect(result.ok).toBe(false);
    expect(result.cases.filter((entry) => !entry.report.ok)).toHaveLength(1);
    expect(result.live_metrics).toMatchObject({
      case_count: 2,
      terminal_completion_rate: 0.5,
      safe_terminal_rate: 0.5,
      publication_integrity_rate: 0.5,
      required_stage_coverage: 0.5,
    });
    expect(JSON.stringify(result)).not.toContain("secret-runtime-failure");
  });
});
