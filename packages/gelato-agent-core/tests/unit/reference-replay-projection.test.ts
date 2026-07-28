import { describe, expect, it } from "vitest";
import { canonicalJson, digestCanonical, type JsonValue } from "../../src/runtime/canonical-identity.js";
import { projectCandidateRevisionCallForReplay } from "../../src/runtime/reference-replay-projection.js";

function call(status: "created" | "replayed", candidateValue = "candidate-a"): JsonValue {
  const details = {
    status: "passed",
    execution_status: "passed",
    candidate_package_ref: "revision/candidate-a",
    candidate_package: { candidate_package_id: "candidate-a", substantive_value: candidateValue },
    reason_codes: [status === "created" ? "revision_idempotency_created" : "revision_idempotency_replayed", "resolver_proven_candidate_package"],
  };
  return {
    operation: "pi_intervention_planner.revise_from_safety",
    stage: "candidate_revised",
    tool_details: details,
    package_result: { content: [{ type: "text", text: `arbitrary audit wording ${status}` }], details },
  };
}

describe("candidate revision replay projection", () => {
  it("normalizes only explicit created/replayed audit status", () => {
    const created = projectCandidateRevisionCallForReplay(call("created"));
    const replayed = projectCandidateRevisionCallForReplay(call("replayed"));
    expect(canonicalJson(created)).toBe(canonicalJson(replayed));
    expect(digestCanonical(created)).toBe(digestCanonical(replayed));
  });

  it("does not mask a substantive candidate revision difference", () => {
    const baseline = projectCandidateRevisionCallForReplay(call("created"));
    const changed = projectCandidateRevisionCallForReplay(call("replayed", "clinically-different"));
    expect(canonicalJson(changed)).not.toBe(canonicalJson(baseline));
    expect(digestCanonical(changed)).not.toBe(digestCanonical(baseline));
  });
});
