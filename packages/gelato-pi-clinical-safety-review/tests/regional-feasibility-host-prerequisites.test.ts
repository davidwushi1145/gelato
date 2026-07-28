import { describe, expect, it } from "vitest";
import {
  REGIONAL_FEASIBILITY_MODES_V1,
  REGIONAL_FEASIBILITY_POLICY_REASON_CODES_V1,
  assertCanonicalClinicalSafetyReviewSiteCheckArgsV1,
} from "../src/index.ts";
import { defaultSiteCheckArgs } from "./fixtures.ts";

describe("regional feasibility host prerequisites", () => {
  it("exports the closed authority sets without changing legacy execution", () => {
    expect(REGIONAL_FEASIBILITY_MODES_V1).toEqual(["disabled", "audit_only_v1", "decisioning_v1"]);
    expect(REGIONAL_FEASIBILITY_POLICY_REASON_CODES_V1).toHaveLength(8);
  });

  it("returns a canonical closed public site_check projection", () => {
    const input = defaultSiteCheckArgs();
    expect(assertCanonicalClinicalSafetyReviewSiteCheckArgsV1(input)).toEqual(input);
    expect(() => assertCanonicalClinicalSafetyReviewSiteCheckArgsV1({ ...input, raw_phi: "secret" }))
      .toThrow("rejected unknown top-level key");
  });
});
