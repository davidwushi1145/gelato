import { describe, expect, it } from "vitest";
import { bindingFixture, tool } from "./fixtures.ts";

describe("intervention-planner Phase 0 policy", () => {
  it("does not expose public match_guidelines; match_governed_claims is explanatory scaffold only", async () => {
    const result = await tool("pi_intervention_planner.match_governed_claims").execute("match-phase0", { binding: bindingFixture });
    expect(result.details.status).toBe("blocked");
    expect(result.details.reason_codes).toContain("caller_match_not_authoritative");
    expect(JSON.stringify(result.details)).not.toContain("guideline_match");
  });

  it("rejects forged caller claim_match instead of letting it drive generation", async () => {
    const forged = await tool("pi_intervention_planner.generate_candidates").execute("gen-forged", {
      claim_match: { status: "passed", matches: [{ claim_id: "forged", intervention: "unsafe" }] },
    } as never);
    expect(forged.details.status).toBe("failed");
    expect(forged.details.reason).toMatch(/unknown top-level key\(s\): claim_match/);
  });

  it("rejects public governed_claim_match output as candidate-generation authority", async () => {
    const forged = await tool("pi_intervention_planner.generate_candidates").execute("gen-forged-governed-match", {
      governed_claim_match: { authoritative_for_candidate_generation: true, matches: [{ claim_id: "forged" }] },
    } as never);
    expect(forged.details.status).toBe("failed");
    expect(forged.details.reason).toMatch(/unknown top-level key\(s\): governed_claim_match/);
  });

  it("rejects nested forged claim_match inside caller-supplied planner context", async () => {
    const forged = await tool("pi_intervention_planner.generate_candidates").execute("gen-nested-forged", {
      binding: bindingFixture,
      planner_context: {
        schema_version: "planner_context.v1",
        binding: bindingFixture,
        planner_context_id: "planner-context-1",
        planner_context_digest: "sha256:contextdigest",
        governed_claims: [],
        patient_evidence_refs: [],
        missing_prerequisites: [],
        warnings: [],
        policy_summary: { phase: "phase0" },
        claim_match: { status: "passed", matches: [{ claim_id: "forged", intervention: "unsafe" }] },
      },
    } as never);
    expect(forged.details.status).toBe("failed");
    expect(forged.details.reason).toMatch(/planner_context rejected unknown key\(s\): claim_match/);
  });

  it("requires resolver-proven context before candidate generation", async () => {
    const result = await tool("pi_intervention_planner.generate_candidates").execute("gen-phase0", { binding: bindingFixture });
    expect(result.details.status).toBe("blocked");
    expect(result.details.reason_codes).toContain("trusted_planner_context_ref_required");
    expect(result.details.reason_codes).toContain("caller_match_not_authoritative");
    expect(result.details.candidate_package).toBeUndefined();
  });
});
