import { describe, expect, it } from "vitest";
import { stampCandidatePackageIdentityV1 } from "@gelato/schemas";
import { createInterventionPlannerTools } from "../src/tools/intervention-planner-tools.ts";
import { candidatePackageFixture } from "./fixtures.ts";

function rankTool(options = {}) {
  const found = createInterventionPlannerTools(options).find((item) => item.name === "pi_intervention_planner.rank_candidates");
  if (!found) throw new Error("missing rank_candidates tool");
  return found;
}

function compatRankTool() {
  return rankTool({ allowDirectCandidatePackageCompat: true });
}

describe("intervention-planner Goal 2 ranking", () => {
  it("requires resolver-proven candidate_package_ref in production/default mode", async () => {
    const direct = await rankTool().execute("rank-direct-blocked", {
      binding: candidatePackageFixture.binding,
      candidate_package: candidatePackageFixture,
    });
    expect(direct.details.status).toBe("blocked");
    expect(direct.details.reason_codes).toContain("direct_candidate_package_untrusted");
    expect(direct.details.rank_result).toBeUndefined();

    const unavailable = await rankTool().execute("rank-no-resolver", {
      binding: candidatePackageFixture.binding,
      candidate_package_ref: "candidate-package-ref-1",
    });
    expect(unavailable.details.status).toBe("unavailable");
    expect(unavailable.details.reason_codes).toContain("trusted_candidate_package_resolver_unavailable");

    const both = await rankTool({
      trustedCandidatePackageStore: { resolve: () => candidatePackageFixture },
    }).execute("rank-xor", {
      binding: candidatePackageFixture.binding,
      candidate_package_ref: "candidate-package-ref-1",
      candidate_package: candidatePackageFixture,
    });
    expect(both.details.status).toBe("blocked");
    expect(both.details.reason_codes).toContain("candidate_package_ref_direct_package_mutually_exclusive");
  });

  it("ranks resolver-proven packages and keeps safety_status unreviewed", async () => {
    const result = await rankTool({
      trustedCandidatePackageStore: {
        resolve(input) {
          expect(input.binding).toEqual(candidatePackageFixture.binding);
          return candidatePackageFixture;
        },
      },
    }).execute("rank-ref", {
      binding: candidatePackageFixture.binding,
      candidate_package_ref: "candidate-package-ref-1",
    });
    expect(result.details.status).toBe("passed");
    expect(result.details.rank_result).toMatchObject({
      safety_status: "unreviewed",
      ranked_candidate_ids: ["cand-ready", "cand-missing"],
    });
    expect(result.details.reason_codes).toContain("resolver_proven_candidate_package");
    expect(JSON.stringify(result.details.rank_result)).not.toMatch(/approved|safe_to_use|safety_aware|final recommendation/i);
  });

  it("allows direct package only in explicit compat mode with warning", async () => {
    const result = await compatRankTool().execute("rank-compat", {
      binding: candidatePackageFixture.binding,
      candidate_package: candidatePackageFixture,
    });
    expect(result.details.status).toBe("passed");
    expect(result.details.reason_codes).toContain("direct_candidate_package_untrusted_compat");
    expect(result.details.warnings).toContain("non_production_direct_candidate_package_compat_used");
  });

  it("rejects package/binding digest mismatches fail-closed", async () => {
    const polluted = { ...candidatePackageFixture, objective_digest: "sha256:6666666666666666666666666666666666666666666666666666666666666666" };
    const result = await compatRankTool().execute("rank-mismatch", { binding: candidatePackageFixture.binding, candidate_package: polluted });
    expect(result.details.status).toBe("blocked");
    expect(result.details.reason).toMatch(/binding_mismatch|package_digest_mismatch/);
  });

  it("rejects forged canonical package id and digest", async () => {
    const forgedId = { ...candidatePackageFixture, candidate_package_id: "candidate_package_v1_forged" };
    const idResult = await compatRankTool().execute("rank-forged-id", { binding: candidatePackageFixture.binding, candidate_package: forgedId });
    expect(idResult.details.status).toBe("blocked");
    expect(idResult.details.reason).toMatch(/candidate_package_id_mismatch/);

    const forgedDigest = { ...candidatePackageFixture, package_digest: "sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" };
    const digestResult = await compatRankTool().execute("rank-forged-digest", { binding: candidatePackageFixture.binding, candidate_package: forgedDigest });
    expect(digestResult.details.status).toBe("blocked");
    expect(digestResult.details.reason).toMatch(/package_digest_mismatch/);
  });

  it("rejects legacy or polluted CandidatePackageV1 fields even when restamped", async () => {
    const { candidate_package_id: _candidatePackageId, package_digest: _packageDigest, ...basePackageInput } = candidatePackageFixture as any;
    const pollutedTopLevel = stampCandidatePackageIdentityV1({
      ...basePackageInput,
      package_id: "legacy-package-id",
      coverage: { legacy: true },
    } as any);
    const resolverResult = await rankTool({
      trustedCandidatePackageStore: { resolve: () => pollutedTopLevel as any },
    }).execute("rank-polluted-resolver-package", {
      binding: candidatePackageFixture.binding,
      candidate_package_ref: "candidate-package-ref-1",
    });
    expect(resolverResult.details.status).toBe("blocked");
    expect(resolverResult.details.reason).toMatch(/unknown_candidate_package_key/);

    const pollutedCandidate = stampCandidatePackageIdentityV1({
      ...basePackageInput,
      candidates: [{ ...basePackageInput.candidates[0], candidate_type: "clinical_candidate" }, ...basePackageInput.candidates.slice(1)],
    } as any);
    const directSchemaResult = await compatRankTool().execute("rank-polluted-direct-candidate", {
      binding: candidatePackageFixture.binding,
      candidate_package: pollutedCandidate,
    });
    expect(directSchemaResult.details.status).toBe("failed");
    expect(directSchemaResult.details.reason).toMatch(/candidate_package\.candidates\[0\] rejected unknown key\(s\): candidate_type/);
  });

  it("rejects candidates that appear in more than one readiness bucket", async () => {
    const polluted = {
      ...candidatePackageFixture,
      readiness_buckets: {
        ...candidatePackageFixture.readiness_buckets,
        reference_only: ["cand-ready"],
      },
    };
    const result = await compatRankTool().execute("rank-bucket-conflict", { binding: candidatePackageFixture.binding, candidate_package: polluted });
    expect(result.details.status).toBe("blocked");
    expect(result.details.reason).toMatch(/candidate_in_multiple_buckets|package_digest_mismatch/);
  });

  it("rejects readiness buckets that reference unknown candidate ids", async () => {
    const polluted = {
      ...candidatePackageFixture,
      readiness_buckets: {
        ...candidatePackageFixture.readiness_buckets,
        ready_for_safety_review: ["cand-ready", "ghost-candidate"],
      },
    };
    const result = await compatRankTool().execute("rank-ghost-bucket", { binding: candidatePackageFixture.binding, candidate_package: polluted });
    expect(result.details.status).toBe("blocked");
    expect(result.details.reason).toMatch(/unknown_bucket_candidate_id|package_digest_mismatch/);
  });

  it("rejects candidate category and readiness bucket mismatches", async () => {
    const polluted = {
      ...candidatePackageFixture,
      readiness_buckets: {
        ...candidatePackageFixture.readiness_buckets,
        ready_for_safety_review: [],
        blocked_by_missing_information: ["cand-ready", "cand-missing"],
      },
    };
    const result = await compatRankTool().execute("rank-bucket-category-mismatch", { binding: candidatePackageFixture.binding, candidate_package: polluted });
    expect(result.details.status).toBe("blocked");
    expect(result.details.reason).toMatch(/candidate_bucket_mismatch|package_digest_mismatch/);
  });
});
