import { describe, expect, it } from "vitest";
import { canonicalizeJsonV1 } from "@gelato/schemas";
import {
  CLINICAL_SAFETY_REVIEW_CLOSED_REASON_BY_CODE_V1,
  CLINICAL_SAFETY_REVIEW_CLOSED_STATUS_BY_CODE_V1,
  CLINICAL_SAFETY_REVIEW_FIXED_NON_PASSED_TEXT_V1,
  createClinicalSafetyReviewAfterToolCall,
  finalizeClinicalSafetyReviewToolResultV1,
} from "../src/index.ts";
import { buildCandidatePackage, defaultSiteCheckArgs, emptySnapshot, readyMedicationCandidate, siteCheckHarness } from "./fixtures.ts";

const TOOL = "pi_clinical_safety_review.site_check";

describe("clinical safety final result guard", () => {
  it("finalizes a real missing decisioning context as the closed REQUIRED block idempotently", async () => {
    const candidatePackage = buildCandidatePackage([readyMedicationCandidate("cand-required", "rxnorm:required")]);
    const harness = siteCheckHarness(candidatePackage, emptySnapshot(), {
      regionalFeasibilityMode: "decisioning_v1",
      safetyPolicyVersion: "safety_policy.v2",
    });
    const raw = await harness.siteCheck.execute("missing-decisioning-context", defaultSiteCheckArgs());
    const first = finalizeClinicalSafetyReviewToolResultV1({ toolName: TOOL, result: raw });
    const second = finalizeClinicalSafetyReviewToolResultV1({ toolName: TOOL, result: first });
    expect(first.details).toMatchObject({
      status: "blocked",
      code: "REGIONAL_FEASIBILITY_CONTEXT_REQUIRED",
      reason: CLINICAL_SAFETY_REVIEW_CLOSED_REASON_BY_CODE_V1.REGIONAL_FEASIBILITY_CONTEXT_REQUIRED,
    });
    expect(canonicalizeJsonV1(second)).toBe(canonicalizeJsonV1(first));
  });
  it("is canonical-idempotent and never self-reports host consumer safety", async () => {
    const raw = {
      content: [{ type: "text", text: "unsafe_raw subject_id" }, { type: "image", data: "secret" }],
      details: {
        status: "unavailable",
        code: "CLINICAL_SAFETY_REVIEW_INPUT_UNAVAILABLE",
        reason: "SECRET:/var/db/review",
        policyId: "oncoloop-pi-clinical-safety-review-v1",
        packageName: "@gelato/pi-clinical-safety-review",
        toolName: TOOL,
        policyTags: ["caller-controlled"],
        consumer_surface_safe: true,
        regional_feasibility_audit: { claim_ids: ["claim-secret"] },
      },
      terminate: true,
    };
    const first = finalizeClinicalSafetyReviewToolResultV1({ toolName: TOOL, result: raw });
    const second = finalizeClinicalSafetyReviewToolResultV1({ toolName: TOOL, result: first });
    expect(canonicalizeJsonV1(second)).toBe(canonicalizeJsonV1(first));
    expect(first.content).toEqual([{ type: "text", text: CLINICAL_SAFETY_REVIEW_FIXED_NON_PASSED_TEXT_V1.unavailable }]);
    expect(first.details.reason).toBe(CLINICAL_SAFETY_REVIEW_CLOSED_REASON_BY_CODE_V1.CLINICAL_SAFETY_REVIEW_INPUT_UNAVAILABLE);
    expect(first).not.toHaveProperty("terminate");
    expect(first.details).not.toHaveProperty("consumer_surface_safe");
    expect(first.details).not.toHaveProperty("regional_feasibility_audit");

    const after = createClinicalSafetyReviewAfterToolCall();
    const reapplied = await after({ toolCall: { name: TOOL } as never, result: first as never, isError: false } as never);
    expect(canonicalizeJsonV1(reapplied)).toBe(canonicalizeJsonV1(first));
  });

  it("converts arbitrary non-passed codes and reasons to a fixed closed failure", () => {
    const result = finalizeClinicalSafetyReviewToolResultV1({
      toolName: TOOL,
      result: {
        content: [{ type: "text", text: "attacker-controlled" }],
        details: {
          status: "failed", code: "ARBITRARY_CODE", reason: "CLOCK_SECRET",
          policyId: "oncoloop-pi-clinical-safety-review-v1",
          packageName: "@gelato/pi-clinical-safety-review", toolName: TOOL, policyTags: [],
        },
      },
    });
    expect(result.details).toMatchObject({
      status: "unavailable",
      code: "CLINICAL_SAFETY_REVIEW_RESULT_REJECTED",
      reason: CLINICAL_SAFETY_REVIEW_CLOSED_REASON_BY_CODE_V1.CLINICAL_SAFETY_REVIEW_RESULT_REJECTED,
    });
    expect(JSON.stringify(result)).not.toMatch(/CLOCK_SECRET|attacker-controlled|ARBITRARY_CODE/);
  });

  it("returns one stable canonical rejection for throwing proxies, getters, circular graphs, and sparse arrays", async () => {
    const secret = "SECRET_PROXY_GET:/var/db/finalizer";
    const throwingProxy = new Proxy({}, {
      get(_target, property) { throw new Error(`${secret}:${String(property)}`); },
    });
    const hostileResults: unknown[] = [
      throwingProxy,
      { get content() { throw new Error(`${secret}:content`); }, details: {} },
      { content: [], get details() { throw new Error(`${secret}:details`); } },
      {
        content: [{ type: "text", get text() { throw new Error(`${secret}:nested-content`); } }],
        details: {},
      },
      {
        content: [],
        details: { get status() { throw new Error(`${secret}:nested-details`); } },
      },
      {
        content: [new Proxy({}, { get() { throw new Error(`${secret}:content-proxy`); } })],
        details: {},
      },
      {
        content: [],
        details: new Proxy({}, { get() { throw new Error(`${secret}:details-proxy`); } }),
      },
    ];
    const circular: Record<string, unknown> = { content: [], details: {} };
    circular.self = circular;
    hostileResults.push(circular);
    const sparseContent = new Array(2);
    sparseContent[1] = { type: "text", text: "late" };
    hostileResults.push({ content: sparseContent, details: {} });

    const after = createClinicalSafetyReviewAfterToolCall();
    const canonical = new Set<string>();
    for (const hostile of hostileResults) {
      const direct = finalizeClinicalSafetyReviewToolResultV1({ toolName: TOOL, result: hostile });
      const hooked = await after({ toolCall: { name: TOOL } as never, result: hostile as never, isError: false } as never);
      expect(direct).toMatchObject({
        content: [{ type: "text", text: CLINICAL_SAFETY_REVIEW_FIXED_NON_PASSED_TEXT_V1.unavailable }],
        details: {
          status: "unavailable",
          code: "CLINICAL_SAFETY_REVIEW_RESULT_REJECTED",
          reason: CLINICAL_SAFETY_REVIEW_CLOSED_REASON_BY_CODE_V1.CLINICAL_SAFETY_REVIEW_RESULT_REJECTED,
        },
      });
      expect(canonicalizeJsonV1(hooked)).toBe(canonicalizeJsonV1(direct));
      expect(canonicalizeJsonV1(finalizeClinicalSafetyReviewToolResultV1({ toolName: TOOL, result: direct })))
        .toBe(canonicalizeJsonV1(direct));
      const serialized = JSON.stringify({ direct, hooked });
      expect(serialized).not.toMatch(/SECRET_PROXY_GET|\/var\/db|stack/i);
      canonical.add(canonicalizeJsonV1(direct));
    }
    expect(canonical).toHaveLength(1);

    const hostileContext = new Proxy({}, {
      get(_target, property) { throw new Error(`${secret}:context:${String(property)}`); },
    });
    const contextFallback = await after(hostileContext as never);
    expect(canonicalizeJsonV1(contextFallback)).toBe([...canonical][0]);
    expect(JSON.stringify(contextFallback)).not.toMatch(/SECRET_PROXY_GET|\/var\/db|stack/i);
  });

  it("enforces the exhaustive closed code-to-status matrix", () => {
    const statuses = ["passed", "blocked", "failed", "unavailable"] as const;
    const entries = Object.entries(CLINICAL_SAFETY_REVIEW_CLOSED_STATUS_BY_CODE_V1);
    expect(Object.isFrozen(CLINICAL_SAFETY_REVIEW_CLOSED_STATUS_BY_CODE_V1)).toBe(true);
    expect(entries.map(([code]) => code).sort()).toEqual([
      ...Object.keys(CLINICAL_SAFETY_REVIEW_CLOSED_REASON_BY_CODE_V1),
      "CLINICAL_SAFETY_REVIEW_PASSED",
      "CLINICAL_SAFETY_REVIEW_BLOCKED",
    ].sort());
    const fallback = finalizeClinicalSafetyReviewToolResultV1({
      toolName: TOOL,
      result: {
        content: [{ type: "text", text: "unknown" }],
        details: {
          status: "blocked", code: "UNKNOWN_CODE",
          policyId: "oncoloop-pi-clinical-safety-review-v1",
          packageName: "@gelato/pi-clinical-safety-review", toolName: TOOL, policyTags: [],
        },
      },
    });
    for (const [code, allowedStatus] of entries) {
      const valid = finalizeClinicalSafetyReviewToolResultV1({
        toolName: TOOL,
        result: {
          content: [{ type: "text", text: "closed matrix fixture" }],
          details: {
            status: allowedStatus, code,
            policyId: "oncoloop-pi-clinical-safety-review-v1",
            packageName: "@gelato/pi-clinical-safety-review", toolName: TOOL, policyTags: [],
          },
        },
      });
      expect(valid.details.status, code).toBe(allowedStatus);
      expect(valid.details.code, code).toBe(code);
      for (const invalidStatus of statuses.filter((status) => status !== allowedStatus)) {
        const invalid = finalizeClinicalSafetyReviewToolResultV1({
          toolName: TOOL,
          result: {
            content: [{ type: "text", text: "forged matrix fixture" }],
            details: {
              status: invalidStatus, code,
              policyId: "oncoloop-pi-clinical-safety-review-v1",
              packageName: "@gelato/pi-clinical-safety-review", toolName: TOOL, policyTags: [],
            },
          },
        });
        expect(canonicalizeJsonV1(invalid), `${invalidStatus}+${code}`).toBe(canonicalizeJsonV1(fallback));
      }
    }

    const exactVerifierProbe = finalizeClinicalSafetyReviewToolResultV1({
      toolName: TOOL,
      result: {
        content: [{ type: "text", text: "trusted-looking mismatch" }],
        details: {
          status: "blocked", code: "CLINICAL_SAFETY_REVIEW_EVALUATION_FAILED",
          policyId: "oncoloop-pi-clinical-safety-review-v1",
          packageName: "@gelato/pi-clinical-safety-review", toolName: TOOL, policyTags: [],
        },
      },
    });
    expect(canonicalizeJsonV1(exactVerifierProbe)).toBe(canonicalizeJsonV1(fallback));
  });
});
