import { describe, expect, it } from "vitest";
import { FINAL_VERIFICATION_REQUIRED_SEAMS_V1 } from "@gelato/schemas";
import {
  deriveRequiredSeamsCheckedV1,
  deriveUniqueFinalVerificationCheckResultsV1,
  requiredProofsExplicitlyPassV1,
  type FinalVerificationCheckResultV1,
} from "../src/core.ts";
import { FINAL_VERIFIER_LOCAL_PROOF_CHECK_IDS_V1 } from "../src/contract-seams.ts";
import { coreOptionsFixture, verifyCoreArgs } from "./fixtures.ts";
import { verifyFinalVerifierCoreV1 } from "../src/core.ts";

const allIds = [...FINAL_VERIFICATION_REQUIRED_SEAMS_V1, ...FINAL_VERIFIER_LOCAL_PROOF_CHECK_IDS_V1];
const passes = (): FinalVerificationCheckResultV1[] => allIds.map((check_id) => ({ check_id, status: "pass", reason_code: `${check_id}_passed` }));

describe("Stage A required seam and local proof uniqueness", () => {
  it.each(FINAL_VERIFICATION_REQUIRED_SEAMS_V1)("FV-SEAM-001 missing %s does not derive checked", (seam) => {
    const rows = passes().filter((row) => row.check_id !== seam);
    expect(deriveRequiredSeamsCheckedV1(rows)).not.toContain(seam);
    expect(requiredProofsExplicitlyPassV1(rows)).toBe(false);
  });

  it.each(["warn", "fail"] as const)("FV-SEAM-002/003 required seam %s is not a pass", (status) => {
    const rows = passes().map((row) => row.check_id === FINAL_VERIFICATION_REQUIRED_SEAMS_V1[0] ? { ...row, status } : row);
    expect(requiredProofsExplicitlyPassV1(rows)).toBe(false);
  });

  it("FV-SEAM-004 pass/fail conflict deterministically fails", () => {
    const seam = FINAL_VERIFICATION_REQUIRED_SEAMS_V1[0];
    const rows = [...passes(), { check_id: seam, status: "fail" as const, reason_code: "hostile_fail" }];
    expect(deriveUniqueFinalVerificationCheckResultsV1(rows)).toContainEqual({ check_id: seam, status: "fail", reason_code: "check_result_conflict" });
  });

  it("FV-SEAM-005 duplicate pass deterministically fails", () => {
    const seam = FINAL_VERIFICATION_REQUIRED_SEAMS_V1[0];
    const rows = [...passes(), { check_id: seam, status: "pass" as const, reason_code: `${seam}_passed` }];
    expect(deriveUniqueFinalVerificationCheckResultsV1(rows)).toContainEqual({ check_id: seam, status: "fail", reason_code: "check_result_duplicate" });
  });

  it("FV-SEAM-006 unrelated pass cannot substitute for required seams", () => {
    expect(requiredProofsExplicitlyPassV1([{ check_id: "fixture_pass", status: "pass", reason_code: "fixture" }])).toBe(false);
  });

  it.each(FINAL_VERIFIER_LOCAL_PROOF_CHECK_IDS_V1)("FV-SEAM-PROOF local proof %s must be exactly one pass", (proof) => {
    const base = passes();
    expect(requiredProofsExplicitlyPassV1(base.filter((row) => row.check_id !== proof))).toBe(false);
    expect(requiredProofsExplicitlyPassV1(base.map((row) => row.check_id === proof ? { ...row, status: "warn" as const } : row))).toBe(false);
    expect(requiredProofsExplicitlyPassV1(base.map((row) => row.check_id === proof ? { ...row, status: "fail" as const } : row))).toBe(false);
    expect(requiredProofsExplicitlyPassV1([...base, { check_id: proof, status: "pass", reason_code: `${proof}_passed` }])).toBe(false);
    expect(requiredProofsExplicitlyPassV1([...base, { check_id: proof, status: "fail", reason_code: "conflict" }])).toBe(false);
  });

  it("FV-SEAM-PROOF-006 core unlocks only with unique required and local proof passes", async () => {
    const artifact = await verifyFinalVerifierCoreV1(verifyCoreArgs, coreOptionsFixture());
    expect(requiredProofsExplicitlyPassV1(artifact.check_results ?? [])).toBe(true);
    expect(artifact.reason_codes).toEqual([]);
    expect(artifact.display_allowed).toBe(true);
    expect(artifact.display_candidate_ids).toEqual(["candidate_1"]);
  });
});
