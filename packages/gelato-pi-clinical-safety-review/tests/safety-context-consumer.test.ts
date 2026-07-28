import { describe, expect, it, vi } from "vitest";
import {
  computeSafetyContextDigestV1,
  deriveSafetyContextRefV1,
  type SafetyContextArtifactV1,
} from "@gelato/schemas";
import {
  consumeTrustedSafetyContextV1,
  verifySafetyContextArtifactV1,
} from "../src/context/safety-context-consumer.ts";
import {
  buildCandidatePackage,
  favorableRegionalAssessment,
  readyMedicationCandidate,
  safetyContextArtifact,
} from "./fixtures.ts";

const pkg = () => buildCandidatePackage([readyMedicationCandidate("cand-1", "rxnorm:safe")]);

function redigest(artifact: SafetyContextArtifactV1): SafetyContextArtifactV1 {
  const { context_digest: _digest, ...payload } = artifact;
  return { ...payload, context_digest: computeSafetyContextDigestV1(payload) };
}

function mutate(
  artifact: SafetyContextArtifactV1,
  change: (draft: Record<string, any>) => void,
  recompute = true,
): SafetyContextArtifactV1 {
  const draft = structuredClone(artifact) as Record<string, any>;
  change(draft);
  return recompute ? redigest(draft as SafetyContextArtifactV1) : draft as SafetyContextArtifactV1;
}

function expectRejected(artifact: unknown, candidatePackage = pkg()): void {
  expect(() => verifySafetyContextArtifactV1({
    artifact,
    candidate_package: candidatePackage,
    trusted_now: "2026-06-26T00:00:00.000Z",
  })).toThrow("regional_feasibility_context_rejected");
}

describe("trusted safety-context consumer (CTX-001..031)", () => {
  it("CTX-001 returns frozen verified canonical context and stable assessment digest", () => {
    const candidatePackage = pkg();
    const verified = verifySafetyContextArtifactV1({
      artifact: safetyContextArtifact(candidatePackage),
      candidate_package: candidatePackage,
      trusted_now: "2026-06-26T00:00:00.000Z",
      require_regional_feasibility: true,
    });
    expect(verified.context_digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(verified.assessment_digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(verified.regional_feasibility?.assessments).toHaveLength(1);
    expect(Object.isFrozen(verified)).toBe(true);
    expect(Object.isFrozen(verified.artifact)).toBe(true);
    expect(Object.isFrozen(verified.regional_feasibility?.context.assessments[0])).toBe(true);
  });

  it("CTX-002 rejects wrong or missing schema_version", () => {
    const candidatePackage = pkg();
    expectRejected(mutate(safetyContextArtifact(candidatePackage), (draft) => { draft.schema_version = "safety_context.v2"; }), candidatePackage);
    expectRejected(mutate(safetyContextArtifact(candidatePackage), (draft) => { delete draft.schema_version; }, false), candidatePackage);
  });

  it("CTX-003 rejects a context digest mismatch", () => {
    const candidatePackage = pkg();
    expectRejected(mutate(safetyContextArtifact(candidatePackage), (draft) => { draft.binding.practice_region = "CA"; }, false), candidatePackage);
  });

  it("CTX-004 rejects missing/invalid context identity and malformed digest", () => {
    const candidatePackage = pkg();
    expectRejected(mutate(safetyContextArtifact(candidatePackage), (draft) => { draft.context_id = ""; }), candidatePackage);
    expectRejected(mutate(safetyContextArtifact(candidatePackage), (draft) => { draft.context_digest = "sha256:bad"; }, false), candidatePackage);
  });

  it("CTX-005 rejects invalid or future as_of", () => {
    const candidatePackage = pkg();
    expectRejected(mutate(safetyContextArtifact(candidatePackage), (draft) => { draft.as_of = "not-a-date"; }, false), candidatePackage);
    expectRejected(mutate(safetyContextArtifact(candidatePackage), (draft) => { draft.as_of = "2026-06-26T00:00:00.001Z"; }), candidatePackage);
  });

  it("CTX-006 rejects invalid, equal, or expired expires_at", () => {
    const candidatePackage = pkg();
    expectRejected(mutate(safetyContextArtifact(candidatePackage), (draft) => { draft.expires_at = "not-a-date"; }, false), candidatePackage);
    expectRejected(mutate(safetyContextArtifact(candidatePackage), (draft) => { draft.expires_at = "2026-06-26T00:00:00.000Z"; }), candidatePackage);
    expectRejected(mutate(safetyContextArtifact(candidatePackage), (draft) => { draft.expires_at = "2026-06-25T12:00:00.000Z"; }), candidatePackage);
  });

  it("CTX-007 rejects an unsupported regional policy version", () => {
    const candidatePackage = pkg();
    expectRejected(mutate(safetyContextArtifact(candidatePackage), (draft) => { draft.regional_feasibility.policy_version = "regional_feasibility_policy.v2"; }), candidatePackage);
  });

  it("CTX-008 rejects the wrong access scope", () => {
    const candidatePackage = pkg();
    expectRejected(mutate(safetyContextArtifact(candidatePackage), (draft) => { draft.regional_feasibility.access_scope = "site_operational_snapshot"; }), candidatePackage);
  });

  it("CTX-009 rejects a site verification claim", () => {
    const candidatePackage = pkg();
    expectRejected(mutate(safetyContextArtifact(candidatePackage), (draft) => { draft.regional_feasibility.site_verification_status = "attested"; }), candidatePackage);
  });

  const bindingMutations: Array<[string, string, (draft: Record<string, any>) => void]> = [
    ["CTX-010", "source candidate package id", (draft) => { draft.binding.source_candidate_package_id = "other-package"; }],
    ["CTX-011", "source candidate package digest", (draft) => { draft.binding.source_candidate_package_digest = `sha256:${"a".repeat(64)}`; }],
    ["CTX-012", "snapshot digest", (draft) => { draft.binding.snapshot_digest = `sha256:${"b".repeat(64)}`; }],
    ["CTX-013", "evidence bundle digest", (draft) => { draft.binding.evidence_bundle_digest = `sha256:${"c".repeat(64)}`; }],
    ["CTX-014", "planner context digest", (draft) => { draft.binding.planner_context_digest = `sha256:${"d".repeat(64)}`; }],
    ["CTX-015", "objective digest", (draft) => { draft.binding.objective_digest = `sha256:${"e".repeat(64)}`; }],
    ["CTX-016", "treatment region", (draft) => { draft.binding.treatment_region = "CA"; }],
    ["CTX-017", "practice region", (draft) => { draft.binding.practice_region = "CA"; }],
  ];
  for (const [id, label, change] of bindingMutations) {
    it(`${id} rejects ${label} mismatch`, () => {
      const candidatePackage = pkg();
      expectRejected(mutate(safetyContextArtifact(candidatePackage), change), candidatePackage);
    });
  }

  it("CTX-018 rejects duplicate assessments", () => {
    const candidatePackage = pkg();
    const artifact = structuredClone(safetyContextArtifact(candidatePackage)) as Record<string, any>;
    artifact.regional_feasibility.assessments.push(structuredClone(artifact.regional_feasibility.assessments[0]));
    expectRejected(artifact, candidatePackage);
  });

  it("CTX-019 rejects an assessment for an unknown/non-actionable candidate", () => {
    const candidatePackage = pkg();
    expectRejected(mutate(safetyContextArtifact(candidatePackage), (draft) => {
      draft.regional_feasibility.assessments[0].candidate_id = "unknown";
    }), candidatePackage);
  });

  it("CTX-020 rejects omitted actionable candidate assessments", () => {
    const candidatePackage = pkg();
    expectRejected(mutate(safetyContextArtifact(candidatePackage), (draft) => {
      draft.regional_feasibility.assessments = [];
    }), candidatePackage);
  });

  it("CTX-021 rejects noncanonical ordering and duplicate refs without repair", () => {
    const candidatePackage = buildCandidatePackage([
      readyMedicationCandidate("cand-a", "rxnorm:a"),
      readyMedicationCandidate("cand-b", "rxnorm:b"),
    ]);
    const reversed = mutate(safetyContextArtifact(candidatePackage), (draft) => {
      draft.regional_feasibility.assessments.reverse();
    });
    expectRejected(reversed, candidatePackage);
    const duplicate = mutate(safetyContextArtifact(candidatePackage), (draft) => {
      draft.regional_feasibility.assessments[0].claim_ids.push(draft.regional_feasibility.assessments[0].claim_ids[0]);
    });
    expectRejected(duplicate, candidatePackage);
    const duplicateEvidence = mutate(safetyContextArtifact(candidatePackage), (draft) => {
      draft.regional_feasibility.assessments[0].evidence_refs.push(draft.regional_feasibility.assessments[0].evidence_refs[0]);
    });
    expectRejected(duplicateEvidence, candidatePackage);
    const resourceAssessment = favorableRegionalAssessment("cand-a", {
      resource_constraints: [
        { resource_type: "equipment", resource_code: "b", requirement: "conditional", site_attestation_required: false, evidence_refs: ["evidence:b"] },
        { resource_type: "equipment", resource_code: "a", requirement: "conditional", site_attestation_required: false, evidence_refs: ["evidence:a"] },
      ],
    });
    const resourceOrder = mutate(safetyContextArtifact(buildCandidatePackage([readyMedicationCandidate("cand-a", "rxnorm:a")]), [resourceAssessment]), (draft) => {
      draft.regional_feasibility.assessments[0].resource_constraints.reverse();
    });
    expectRejected(resourceOrder, buildCandidatePackage([readyMedicationCandidate("cand-a", "rxnorm:a")]));
    const duplicateResource = structuredClone(safetyContextArtifact(candidatePackage)) as Record<string, any>;
    duplicateResource.regional_feasibility.assessments[0].resource_constraints = [
      { resource_type: "equipment", resource_code: "same", requirement: "conditional", site_attestation_required: false, evidence_refs: ["evidence:1"] },
      { resource_type: "equipment", resource_code: "same", requirement: "conditional", site_attestation_required: false, evidence_refs: ["evidence:1"] },
    ];
    expectRejected(duplicateResource, candidatePackage);
  });

  it("CTX-022 rejects out-of-scope decision authority", () => {
    const candidatePackage = pkg();
    const assessment = favorableRegionalAssessment("cand-1", {
      evaluation_status: "not_applicable",
      guideline_applicability: "not_evaluated",
      regional_feasibility: "unknown",
      claim_ids: ["claim:forbidden"],
      evidence_refs: [],
    });
    expectRejected(safetyContextArtifact(candidatePackage, [assessment]), candidatePackage);
  });

  it("CTX-023 rejects unresolved conflict with favorable feasibility", () => {
    const candidatePackage = pkg();
    expectRejected(safetyContextArtifact(candidatePackage, [favorableRegionalAssessment("cand-1", {
      evidence_conflict_status: "unresolved",
    })]), candidatePackage);
  });

  it("CTX-024 rejects objective-site requirement with proxy-sufficient assessment", () => {
    const candidatePackage = pkg();
    expectRejected(mutate(safetyContextArtifact(candidatePackage), (draft) => {
      draft.regional_feasibility.objective_site_requirement = "site_operational_verification_required";
    }), candidatePackage);
  });

  it("CTX-025 rejects candidate-out-of-scope state-matrix violations", () => {
    const candidatePackage = pkg();
    expectRejected(safetyContextArtifact(candidatePackage, [favorableRegionalAssessment("cand-1", {
      evaluation_status: "not_applicable",
      guideline_applicability: "not_evaluated",
      regional_feasibility: "limited",
      evidence_conflict_status: "none",
      feasibility_requirement: "regional_proxy_sufficient",
      claim_ids: [],
      evidence_refs: [],
    })]), candidatePackage);
  });

  it("CTX-026 rejects guideline-not-applicable without governed authority or with resources", () => {
    const candidatePackage = pkg();
    expectRejected(safetyContextArtifact(candidatePackage, [favorableRegionalAssessment("cand-1", {
      guideline_applicability: "not_applicable",
      regional_feasibility: "unknown",
      claim_ids: [],
      evidence_refs: [],
    })]), candidatePackage);
    expectRejected(safetyContextArtifact(candidatePackage, [favorableRegionalAssessment("cand-1", {
      guideline_applicability: "not_applicable",
      regional_feasibility: "unknown",
      resource_constraints: [{ resource_type: "equipment", resource_code: "machine", requirement: "conditional", site_attestation_required: false, evidence_refs: ["evidence:1"] }],
    })]), candidatePackage);
  });

  it("CTX-027 rejects conflict not paired with unknown feasibility", () => {
    const candidatePackage = pkg();
    expectRejected(safetyContextArtifact(candidatePackage, [favorableRegionalAssessment("cand-1", {
      regional_feasibility: "limited",
      evidence_conflict_status: "unresolved",
    })]), candidatePackage);
  });

  it("CTX-028 rejects required site-attested resource with proxy-sufficient requirement", () => {
    const candidatePackage = pkg();
    expectRejected(safetyContextArtifact(candidatePackage, [favorableRegionalAssessment("cand-1", {
      resource_constraints: [{ resource_type: "equipment", resource_code: "machine", requirement: "required", site_attestation_required: true, evidence_refs: ["evidence:1"] }],
    })]), candidatePackage);
  });

  it("CTX-029 retains no mutable aliases from resolver-returned data", () => {
    const candidatePackage = pkg();
    const artifact = safetyContextArtifact(candidatePackage);
    const verified = verifySafetyContextArtifactV1({ artifact, candidate_package: candidatePackage, trusted_now: "2026-06-26T00:00:00.000Z" });
    (artifact.regional_feasibility!.assessments[0].claim_ids as string[])[0] = "claim:tampered";
    expect(verified.regional_feasibility?.assessments[0].assessment.claim_ids).toEqual(["claim:cand-1"]);
    expect(verified.context_digest).toBe(verified.artifact.context_digest);
  });

  it("CTX-030 validates unified core without a regional section when caller permits it", () => {
    const candidatePackage = pkg();
    const artifact = structuredClone(safetyContextArtifact(candidatePackage)) as Record<string, any>;
    delete artifact.regional_feasibility;
    const withoutRegional = redigest(artifact as SafetyContextArtifactV1);
    const verified = verifySafetyContextArtifactV1({ artifact: withoutRegional, candidate_package: candidatePackage, trusted_now: "2026-06-26T00:00:00.000Z" });
    expect(verified.regional_feasibility).toBeUndefined();
    expect(() => verifySafetyContextArtifactV1({ artifact: withoutRegional, candidate_package: candidatePackage, trusted_now: "2026-06-26T00:00:00.000Z", require_regional_feasibility: true }))
      .toThrow("regional_feasibility_context_rejected");
  });

  it("CTX-031 captures exactly one clock value per context consumption", async () => {
    const candidatePackage = pkg();
    const clock = vi.fn()
      .mockReturnValueOnce("2026-06-26T00:00:00.000Z")
      .mockReturnValue("2030-01-01T00:00:00.000Z");
    const result = await consumeTrustedSafetyContextV1({
      safety_context_ref: deriveSafetyContextRefV1(safetyContextArtifact(candidatePackage)),
      candidate_package: candidatePackage,
      resolver: () => ({ status: "resolved", artifact: safetyContextArtifact(candidatePackage) }),
      trusted_runtime_clock: clock,
      require_regional_feasibility: true,
    });
    expect(result.status).toBe("resolved");
    expect(clock).toHaveBeenCalledTimes(1);
    if (result.status === "resolved") expect(result.value.trusted_now).toBe("2026-06-26T00:00:00.000Z");
  });

  it("rejects a resolver artifact swapped under another canonical context ref", async () => {
    const candidatePackage = pkg();
    const requested = safetyContextArtifact(candidatePackage);
    const swapped = mutate(requested, (draft) => { draft.context_id = "safety-context-swapped"; });
    const result = await consumeTrustedSafetyContextV1({
      safety_context_ref: deriveSafetyContextRefV1(requested),
      candidate_package: candidatePackage,
      resolver: () => ({ status: "resolved", artifact: swapped }),
      trusted_runtime_clock: () => "2026-06-26T00:00:00.000Z",
      require_regional_feasibility: true,
    });
    expect(result).toEqual({ status: "rejected", code: "REGIONAL_FEASIBILITY_CONTEXT_REJECTED" });
  });

  it("maps malformed resolver output to rejected and unavailable/throwing output to sanitized unavailable", async () => {
    const candidatePackage = pkg();
    const common = { safety_context_ref: "ref", candidate_package: candidatePackage, trusted_runtime_clock: () => "2026-06-26T00:00:00.000Z" };
    await expect(consumeTrustedSafetyContextV1({ ...common, resolver: () => ({ status: "secret", path: "/db/secret" } as never) }))
      .resolves.toEqual({ status: "rejected", code: "REGIONAL_FEASIBILITY_CONTEXT_REJECTED" });
    await expect(consumeTrustedSafetyContextV1({ ...common, resolver: () => ({ status: "unavailable", reason_code: "not_found" }) }))
      .resolves.toEqual({ status: "unavailable", code: "REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE" });
    await expect(consumeTrustedSafetyContextV1({ ...common, resolver: () => ({ status: "rejected", reason_code: "binding_rejected" }) }))
      .resolves.toEqual({ status: "rejected", code: "REGIONAL_FEASIBILITY_CONTEXT_REJECTED" });
    await expect(consumeTrustedSafetyContextV1({ ...common, resolver: () => { throw new Error("/db/secret"); } }))
      .resolves.toEqual({ status: "unavailable", code: "REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE" });
  });

  it("sanitizes a throwing trusted clock as unavailable without invoking the resolver", async () => {
    const candidatePackage = pkg();
    const resolver = vi.fn(() => ({ status: "resolved", artifact: safetyContextArtifact(candidatePackage) } as const));
    const result = await consumeTrustedSafetyContextV1({
      safety_context_ref: "ref",
      candidate_package: candidatePackage,
      resolver,
      trusted_runtime_clock: () => { throw new Error("CLOCK_SECRET:/var/db/context"); },
    });
    expect(result).toEqual({ status: "unavailable", code: "REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE" });
    expect(resolver).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toMatch(/CLOCK_SECRET|\/var\/db|stack/i);
  });

  it("sanitizes a throwing resolution status getter as rejected", async () => {
    const candidatePackage = pkg();
    const hostile: Record<string, unknown> = {};
    Object.defineProperty(hostile, "status", {
      enumerable: true,
      get: () => { throw new Error("SECRET:/var/db/context"); },
    });
    const result = await consumeTrustedSafetyContextV1({
      safety_context_ref: "ref",
      candidate_package: candidatePackage,
      resolver: () => hostile as never,
      trusted_runtime_clock: () => "2026-06-26T00:00:00.000Z",
    });
    expect(result).toEqual({ status: "rejected", code: "REGIONAL_FEASIBILITY_CONTEXT_REJECTED" });
    expect(JSON.stringify(result)).not.toMatch(/SECRET|\/var\/db|stack/i);
  });

  it("sanitizes a status getter that throws only after shared validation", async () => {
    const candidatePackage = pkg();
    let reads = 0;
    const hostile = { reason_code: "not_found" } as Record<string, unknown>;
    Object.defineProperty(hostile, "status", {
      enumerable: true,
      get: () => {
        reads += 1;
        if (reads > 2) throw new Error("LATE_SECRET:/var/db/context");
        return "unavailable";
      },
    });
    const result = await consumeTrustedSafetyContextV1({
      safety_context_ref: "ref",
      candidate_package: candidatePackage,
      resolver: () => hostile as never,
      trusted_runtime_clock: () => "2026-06-26T00:00:00.000Z",
    });
    expect(result).toEqual({ status: "rejected", code: "REGIONAL_FEASIBILITY_CONTEXT_REJECTED" });
    expect(JSON.stringify(result)).not.toMatch(/LATE_SECRET|\/var\/db|stack/i);
  });

  it("sanitizes Proxy ownKeys failures during resolution validation as rejected", async () => {
    const candidatePackage = pkg();
    const hostile = new Proxy({ status: "resolved", artifact: {} }, {
      ownKeys: () => { throw new Error("OWN_KEYS_SECRET:/var/db/context"); },
    });
    const result = await consumeTrustedSafetyContextV1({
      safety_context_ref: "ref",
      candidate_package: candidatePackage,
      resolver: () => hostile as never,
      trusted_runtime_clock: () => "2026-06-26T00:00:00.000Z",
    });
    expect(result).toEqual({ status: "rejected", code: "REGIONAL_FEASIBILITY_CONTEXT_REJECTED" });
    expect(JSON.stringify(result)).not.toMatch(/OWN_KEYS_SECRET|\/var\/db|stack/i);
  });

  it("sanitizes Proxy get failures during resolution validation as rejected", async () => {
    const candidatePackage = pkg();
    const hostile = new Proxy({ status: "resolved", artifact: {} }, {
      get: (target, property, receiver) => {
        if (property === "status") throw new Error("GET_SECRET:/var/db/context");
        return Reflect.get(target, property, receiver);
      },
    });
    const result = await consumeTrustedSafetyContextV1({
      safety_context_ref: "ref",
      candidate_package: candidatePackage,
      resolver: () => hostile as never,
      trusted_runtime_clock: () => "2026-06-26T00:00:00.000Z",
    });
    expect(result).toEqual({ status: "rejected", code: "REGIONAL_FEASIBILITY_CONTEXT_REJECTED" });
    expect(JSON.stringify(result)).not.toMatch(/GET_SECRET|\/var\/db|stack/i);
  });

  it("sanitizes resolver-argument accessor failures as rejected before host execution", async () => {
    const candidatePackage = pkg();
    const resolver = vi.fn(() => ({ status: "unavailable", reason_code: "not_found" } as const));
    const hostilePackage = new Proxy(candidatePackage, {
      get: (target, property, receiver) => {
        if (property === "binding") throw new Error("ARGS_SECRET:/var/db/context");
        return Reflect.get(target, property, receiver);
      },
    });
    const result = await consumeTrustedSafetyContextV1({
      safety_context_ref: "ref",
      candidate_package: hostilePackage,
      resolver,
      trusted_runtime_clock: () => "2026-06-26T00:00:00.000Z",
    });
    expect(result).toEqual({ status: "rejected", code: "REGIONAL_FEASIBILITY_CONTEXT_REJECTED" });
    expect(resolver).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toMatch(/ARGS_SECRET|\/var\/db|stack/i);
  });
});
