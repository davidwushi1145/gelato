import type {
  KnowledgeContextResolverV1,
  KnowledgeContextRuntimeContextV1 as CanonicalKnowledgeContextRuntimeContextV1,
  KnowledgeContextStoreResolveResultV1,
} from "@earendil-works/pi-agent-core/gelato";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  MODEL_FACING_ALLOWED_SEMANTICS,
  classifyEventPolicy,
  eventVisibleInMode,
  mapResolverRejectCodeToEvidenceCode,
  normalizePolicyMode,
  type CasePackStore,
  type KnowledgeContextRuntimeContextV1,
  type TrustedKnowledgeContextResolverV1,
  type TrustedKnowledgeContextResolveResultV1,
} from "../src/index.ts";
import type { ClinicalEvent, PolicyMode } from "../src/types.ts";

function event(overrides: Partial<ClinicalEvent>): ClinicalEvent {
  return {
    case_id: "case_1",
    landmark_id: "landmark_1",
    event_ref: "event_1",
    event_index: 1,
    relative_time: "-1h",
    source_event_table: "fixture",
    domain: "medication",
    domain_decision: "model_input_reuse_candidate",
    model_facing_allowed: true,
    report_only: false,
    blocked_reason: null,
    unsupported_reason: null,
    payload_summary: "safe fixture",
    audit_note: null,
    model_facing_semantics: [],
    ...overrides,
  };
}

describe("public Evidence seams", () => {
  it("exports the real CasePackStore and canonical knowledge resolver aliases", () => {
    expectTypeOf<CasePackStore>().toHaveProperty("getTimeline");
    expectTypeOf<KnowledgeContextRuntimeContextV1>().toEqualTypeOf<CanonicalKnowledgeContextRuntimeContextV1>();
    expectTypeOf<TrustedKnowledgeContextResolveResultV1>().toEqualTypeOf<KnowledgeContextStoreResolveResultV1>();
    expectTypeOf<TrustedKnowledgeContextResolverV1>().toEqualTypeOf<KnowledgeContextResolverV1>();
  });

  it.each([
    [event({ domain: "medication", model_facing_allowed: true }), "model_facing"],
    [event({ domain: "lab", model_facing_allowed: false, domain_decision: "staging_only_candidate" }), "audit_only"],
    [event({ domain: "transfer", model_facing_allowed: false, domain_decision: "staging_only_candidate" }), "audit_only"],
    [event({ domain: "careunit", model_facing_allowed: false, domain_decision: "staging_only_candidate" }), "audit_only"],
    [event({ domain: "diagnosis", model_facing_allowed: false, report_only: true, domain_decision: "report_only" }), "report_only"],
    [event({ domain: "procedure", model_facing_allowed: false, report_only: true, domain_decision: "report_only" }), "report_only"],
    [event({ domain: "microbiology", model_facing_allowed: false, report_only: true, domain_decision: "report_only" }), "report_only"],
    [event({ domain: "unsupported_report_only", model_facing_allowed: false, report_only: true, domain_decision: "report_only" }), "report_only"],
    [event({ domain: "unknown", model_facing_allowed: false, domain_decision: "blocked" }), "blocked"],
    [event({ domain: "unknown", model_facing_allowed: false, domain_decision: "staging_only_candidate" }), "audit_only"],
  ] as const)("classifies %s through the shared release policy", (input, expectedStatus) => {
    expect(classifyEventPolicy(input).policy_status).toBe(expectedStatus);
  });

  it("exports policy mode normalization, visibility, and release constants", () => {
    expect(MODEL_FACING_ALLOWED_SEMANTICS).toEqual(["medication/ATC_cap4"]);
    expect(normalizePolicyMode()).toBe("model_facing");
    expect(normalizePolicyMode("audit")).toBe("audit");
    expect(() => normalizePolicyMode("invalid")).toThrow("Invalid policy_mode");
    const matrix: Record<PolicyMode, boolean[]> = {
      model_facing: [true, false, false, false],
      audit: [true, true, true, false],
      debug: [true, true, true, false],
    };
    for (const mode of ["model_facing", "audit", "debug"] as const) {
      expect(["model_facing", "audit_only", "report_only", "blocked"].map((status) =>
        eventVisibleInMode(status as "model_facing" | "audit_only" | "report_only" | "blocked", mode)))
        .toEqual(matrix[mode]);
    }
  });

  it.each([
    ["ARTIFACT_REF_MALFORMED", "INVALID_KNOWLEDGE_CONTEXT_REF"],
    ["ARTIFACT_SCHEMA_MISMATCH", "KNOWLEDGE_CONTEXT_INCOMPATIBLE"],
    ["ARTIFACT_POLICY_VERSION_MISMATCH", "KNOWLEDGE_CONTEXT_INCOMPATIBLE"],
    ["ARTIFACT_INTERNAL_ERROR", "KNOWLEDGE_CONTEXT_INTERNAL_ERROR"],
    ["ARTIFACT_REF_NOT_FOUND", "KNOWLEDGE_CONTEXT_REJECTED"],
    ["ARTIFACT_REF_REVOKED", "KNOWLEDGE_CONTEXT_REJECTED"],
    ["ARTIFACT_DIGEST_REVOKED", "KNOWLEDGE_CONTEXT_REJECTED"],
    ["ARTIFACT_REF_EXPIRED", "KNOWLEDGE_CONTEXT_REJECTED"],
    ["ARTIFACT_REF_REPLAYED", "KNOWLEDGE_CONTEXT_REJECTED"],
    ["ARTIFACT_SCOPE_MISMATCH", "KNOWLEDGE_CONTEXT_REJECTED"],
    ["ARTIFACT_HASH_MISMATCH", "KNOWLEDGE_CONTEXT_REJECTED"],
    ["ARTIFACT_HMAC_MISMATCH", "KNOWLEDGE_CONTEXT_REJECTED"],
    ["ARTIFACT_UNSAFE_PAYLOAD", "KNOWLEDGE_CONTEXT_REJECTED"],
  ] as const)("keeps canonical reject code %s on the existing Evidence mapping", (code, expected) => {
    expect(mapResolverRejectCodeToEvidenceCode(code)).toBe(expected);
  });
});
