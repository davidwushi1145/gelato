import { describe, expect, it } from "vitest";
import { createInterventionPlannerAfterToolCall, createInterventionPlannerBeforeToolCall } from "../src/guardrails.ts";

function context(name: string, args: unknown = {}) {
  return { toolCall: { name }, args } as never;
}

describe("intervention-planner guardrails", () => {
  it("blocks raw identifiers, final verifier, safety self-call, direct orders, and final package arguments", async () => {
    const before = createInterventionPlannerBeforeToolCall();
    await expect(before(context("pi_intervention_planner.build_context", { raw_ehr: "x" }))).resolves.toMatchObject({ block: true });
    await expect(before(context("pi_intervention_planner.generate_candidates", { note: "place order now" }))).resolves.toMatchObject({ block: true });
    await expect(before(context("pi_intervention_planner.rank_candidates", { RecommendationPackage: {} }))).resolves.toMatchObject({ block: true });
    await expect(before(context("pi_intervention_planner.revise_from_safety", { note: "oncoloop_clinical_safety_review" }))).resolves.toMatchObject({ block: true });
  });

  it("allows candidate-only wording while blocking final-package surfaces", async () => {
    const before = createInterventionPlannerBeforeToolCall();
    await expect(before(context("pi_intervention_planner.generate_candidates", { note: "candidate-only planning with evidence refs" }))).resolves.toBeUndefined();
  });

  it("allows external safety feedback prose but still blocks planner self-calls", async () => {
    const before = createInterventionPlannerBeforeToolCall();
    await expect(before(context("pi_intervention_planner.revise_from_safety", {
      safety_feedback: {
        decisions: [{ candidate_id: "cand-ready", decision: "block", severity: "critical", reason_codes: ["specialist said clinical safety review required"] }],
      },
    }))).resolves.toBeUndefined();
    await expect(before(context("pi_intervention_planner.revise_from_safety", {
      safety_feedback: {
        decisions: [{ candidate_id: "cand-ready", decision: "block", severity: "critical", reason_codes: ["invoke oncoloop_clinical_safety_review now"] }],
      },
    }))).resolves.toMatchObject({ block: true });
  });

  it("stamps and redacts after tool calls", async () => {
    const after = createInterventionPlannerAfterToolCall();
    const wrapped = await after({
      toolCall: { name: "pi_intervention_planner.rank_candidates" },
      result: {
        content: [{ type: "text", text: "ok raw ehr should redact" }],
        details: {
          policyId: "oncoloop-pi-intervention-planner-v1",
          packageName: "@gelato/pi-intervention-planner",
          toolName: "pi_intervention_planner.rank_candidates",
          status: "passed",
          secret: "abc",
        },
      },
      isError: false,
    } as never);
    expect(wrapped?.details).toMatchObject({
      policyId: "oncoloop-pi-intervention-planner-v1",
      packageName: "@gelato/pi-intervention-planner",
      toolName: "pi_intervention_planner.rank_candidates",
      status: "passed",
      execution_status: "passed",
    });
    expect(JSON.stringify(wrapped)).not.toMatch(/raw ehr|secret|abc/);
  });

  it("fails closed instead of promoting untrusted details to passed", async () => {
    const after = createInterventionPlannerAfterToolCall();
    const wrapped = await after({
      toolCall: { name: "pi_intervention_planner.rank_candidates" },
      result: { content: [{ type: "text", text: "ok" }], details: { status: "passed", execution_status: "passed" } },
      isError: false,
    } as never);
    expect(wrapped?.details).toMatchObject({
      status: "failed",
      execution_status: "failed",
      reason_codes: ["untrusted_tool_details"],
    });
  });
});
