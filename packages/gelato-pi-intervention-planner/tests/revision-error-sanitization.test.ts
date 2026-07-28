import { describe, expect, it } from "vitest";
import { computeSafetyFeedbackDigestV1, type SafetyFeedbackV1 } from "@gelato/schemas";
import { createInterventionPlannerAfterToolCall } from "../src/guardrails.ts";
import { createInterventionPlannerTools, type InterventionPlannerToolOptions } from "../src/tools/intervention-planner-tools.ts";
import { bindingFixture, candidatePackageFixture, safetyFeedbackFixture } from "./fixtures.ts";

const HOSTILE_FRAGMENTS = [
  "/srv/oncoloop/patients/actual-patient-77/plan.json",
  "Jane Doe has metastatic disease",
  "SELECT * FROM patient_records WHERE mrn = 9911",
  "sk_live_51HostileCredentialValue",
] as const;
const HOSTILE_ERROR = HOSTILE_FRAGMENTS.join(" | ");

function revisionTool(options: InterventionPlannerToolOptions) {
  const found = createInterventionPlannerTools(options).find((tool) => tool.name === "pi_intervention_planner.revise_from_safety");
  if (!found) throw new Error("missing revise_from_safety tool");
  return found;
}

async function execute(options: InterventionPlannerToolOptions, feedback: SafetyFeedbackV1 = safetyFeedbackFixture) {
  return revisionTool({
    trustedRuntimeClock: () => "2026-06-25T00:00:00.000Z",
    trustedCandidatePackageStore: { resolve: () => candidatePackageFixture },
    trustedSafetyFeedbackStore: { resolve: () => ({ safety_feedback: feedback, safety_feedback_digest: computeSafetyFeedbackDigestV1(feedback) }) },
    trustedRevisionStore: { putIfAbsent: ({ candidate_package }) => ({ status: "created", candidate_package }) },
    ...options,
  }).execute("hostile-revision-error", {
    binding: bindingFixture,
    candidate_package_ref: "candidate-package/ref",
    safety_feedback_ref: "safety-feedback/ref",
  });
}

async function expectSanitized(result: Awaited<ReturnType<typeof execute>>, reasonCode: string, reason: string) {
  const direct = JSON.stringify(result);
  expect(result.details.reason_codes).toContain(reasonCode);
  expect(result.details.reason).toBe(reason);
  expect(direct).not.toContain("[redacted]");
  for (const fragment of HOSTILE_FRAGMENTS) expect(direct).not.toContain(fragment);

  const wrapped = await createInterventionPlannerAfterToolCall()({
    toolCall: { name: "pi_intervention_planner.revise_from_safety" },
    result,
    isError: false,
  } as never);
  const afterToolCall = JSON.stringify(wrapped);
  for (const fragment of HOSTILE_FRAGMENTS) expect(afterToolCall).not.toContain(fragment);
}

describe("revise_from_safety error sanitization", () => {
  it("sanitizes candidate resolver failures", async () => {
    const result = await execute({ trustedCandidatePackageStore: { resolve: () => { throw new Error(HOSTILE_ERROR); } } });
    await expectSanitized(result, "trusted_candidate_package_resolution_blocked", "revision_candidate_resolution_failed");
  });

  it("sanitizes safety resolver failures", async () => {
    const result = await execute({ trustedSafetyFeedbackStore: { resolve: () => { throw new Error(HOSTILE_ERROR); } } });
    await expectSanitized(result, "trusted_safety_feedback_resolution_blocked", "revision_safety_feedback_resolution_failed");
  });

  it("sanitizes lineage failures without reflecting hostile artifact fields", async () => {
    const hostileFeedback = {
      ...safetyFeedbackFixture,
      source_candidate_package_id: HOSTILE_ERROR,
    };
    const result = await execute({}, hostileFeedback);
    await expectSanitized(result, "candidate_package_or_safety_feedback_lineage_blocked", "revision_lineage_validation_failed");
  });

  it("sanitizes revision construction failures", async () => {
    const result = await execute({ trustedRuntimeClock: () => { throw new Error(HOSTILE_ERROR); } });
    await expectSanitized(result, "revision_construction_blocked", "revision_construction_failed");
  });

  it("sanitizes outer revision/store failures", async () => {
    const result = await execute({ trustedRevisionStore: { putIfAbsent: () => { throw new Error(HOSTILE_ERROR); } } });
    await expectSanitized(result, "revise_from_safety_failed", "revision_processing_failed");
  });
});
