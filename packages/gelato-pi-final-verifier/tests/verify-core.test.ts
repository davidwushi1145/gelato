import { describe, expect, it } from "vitest";
import { computeSafetyFeedbackDigestV1, type FinalVerifierLineageResolutionV1 } from "@gelato/schemas";
import { deriveFinalVerifierToolStatus, makeFinalVerifierResult } from "../src/result.ts";
import { verifyFinalVerifierCoreV1 } from "../src/core.ts";
import { createFinalVerifierTools } from "../src/tools/final-verifier-tools.ts";
import { FINAL_VERIFIER_REF_REJECTION_REASON_CODE } from "../src/ref-safety.ts";
import {
  binding,
  coreOptionsFixture,
  createFinalVerifierCallCounters,
  digest,
  expectVerifyBlockedButPersisted,
  lockedSnapshotResolutionFixture,
  safetyFeedbackFixture,
  verifyArgs,
  verifyCoreArgs,
} from "./fixtures.ts";

async function runVerify(options = coreOptionsFixture(), args: unknown = verifyArgs) {
  const [verify] = createFinalVerifierTools({ trustedResolvers: options });
  return verify.execute("verify-core-test", args);
}

describe("G013 P1 final-verifier status and source-attestation consumer", () => {
  it("FV-STATUS-001 derives the synthetic future allow envelope without persisting a P1 allow artifact", () => {
    expect(deriveFinalVerifierToolStatus("passed", true)).toBe("passed");
    const synthetic = makeFinalVerifierResult(
      "pi_final_verifier.verify",
      "passed",
      "[FINAL VERIFICATION] display_allowed=true",
      { decision: "allow_display", display_allowed: true },
    );
    expect(synthetic.details).toMatchObject({
      schema_version: "final_verifier_tool_envelope.v2",
      execution_status: "passed",
      status: "passed",
      presentation_status: "passed",
      decision: "allow_display",
      display_allowed: true,
      modelFacingText: "[FINAL VERIFICATION] display_allowed=true",
    });
  });

  it("FV-STATUS-007 core persists a completed allow artifact only after all atomic proofs pass", async () => {
    const options = coreOptionsFixture();
    const result = await runVerify(options);
    expect(result.details).toMatchObject({
      schema_version: "final_verifier_tool_envelope.v2",
      execution_status: "passed",
      status: "passed",
      presentation_status: "passed",
      decision: "allow_display",
      display_allowed: true,
    });
    const artifact = await options.finalVerificationStore.resolveFinalVerificationArtifactV1(result.details.final_verification_ref as string);
    expect(artifact.display_candidate_ids).toEqual(["candidate_1"]);
    expect(artifact.decision).toBe("allow_display");
    expect(artifact.display_allowed).toBe(true);
    expect(artifact.reason_codes).toEqual([]);
  });

  it("FV-STATUS-002/003 maps completed noncritical and critical blocks to blocked presentation while preserving canonical refs", async () => {
    const noncriticalFeedback = safetyFeedbackFixture({
      decisions: [{ candidate_id: "candidate_1", decision: "require_review", severity: "high", reason_codes: ["review_required"] }],
    });
    const noncritical = await runVerify(coreOptionsFixture({ feedback: noncriticalFeedback, attestation: { aggregate_decision: "require_review", aggregate_severity: "high" } }));
    expectVerifyBlockedButPersisted(noncritical);
    expect(noncritical.details.decision).toBe("require_revision");

    const criticalFeedback = safetyFeedbackFixture({
      decisions: [{ candidate_id: "candidate_1", decision: "block", severity: "critical", reason_codes: ["critical_drug_interaction"] }],
    });
    const criticalOptions = coreOptionsFixture({ feedback: criticalFeedback, attestation: { aggregate_decision: "block", aggregate_severity: "critical" } });
    const critical = await runVerify(criticalOptions);
    expectVerifyBlockedButPersisted(critical);
    const artifact = await criticalOptions.finalVerificationStore.resolveFinalVerificationArtifactV1(critical.details.final_verification_ref as string);
    expect(artifact?.critical_safety_block).toBe(true);
    expect(artifact?.display_candidate_ids).toEqual([]);
  });

  it("FV-STATUS-004 preserves require-revision and abstention as completed non-display", async () => {
    const revision = await runVerify(coreOptionsFixture({ evidenceRefs: ["patient_ref_1"] }));
    expect(revision.details.status).toBe("blocked");
    expect(revision.details.decision).toBe("abstain");
    expect(revision.content[0]?.type === "text" ? revision.content[0].text : "").toBe("[FINAL VERIFICATION] display_allowed=false");
    expect(revision.details.final_verification_ref).toBeTypeOf("string");
  });

  it.each([
    ["missing", undefined, true],
    ["correct", "computed", true],
    ["incorrect", digest("f"), false],
  ] as const)("binds the %s supplied resolver digest to computed feedback", async (_name, suppliedDigest, accepted) => {
    const feedback = safetyFeedbackFixture();
    const options = coreOptionsFixture({ feedback });
    const computedDigest = computeSafetyFeedbackDigestV1(feedback);
    let safetyFeedbackDigest: string | undefined;
    if (suppliedDigest === "computed") {
      safetyFeedbackDigest = computedDigest;
    } else {
      safetyFeedbackDigest = suppliedDigest;
    }
    const configured = {
      ...options,
      safetyFeedbackResolver: () => ({
        safety_feedback: feedback,
        ...(safetyFeedbackDigest === undefined ? {} : { safety_feedback_digest: safetyFeedbackDigest }),
      }),
    };
    const result = await runVerify(configured);
    expect(result.details.display_allowed).toBe(accepted);
    const artifact = await configured.finalVerificationStore.resolveFinalVerificationArtifactV1(result.details.final_verification_ref as string);
    if (accepted) {
      expect(artifact.safety_feedback_digest).toBe(computedDigest);
    } else {
      expect(result.details.status).toBe("blocked");
      expect(result.details.decision).not.toBe("allow_display");
      expect(artifact.safety_feedback_digest).toBeUndefined();
    }
  });

  it("FV-STATUS-005 returns fixed unavailable text without a forged persisted ref", async () => {
    const result = await runVerify(coreOptionsFixture({
      finalVerificationStore: {
        putFinalVerificationArtifactV1: () => { throw new Error("SECRET_TOKEN_store"); },
        resolveFinalVerificationArtifactV1: () => undefined,
      },
    }));
    expect(result.details).toMatchObject({ execution_status: "unavailable", status: "unavailable", presentation_status: "unavailable", display_allowed: false });
    expect(result.details.final_verification_ref).toBeUndefined();
    expect(result.details.final_verification_digest).toBeUndefined();
    expect(result.content[0]?.type === "text" ? result.content[0].text : "").toBe("unavailable: final verifier is unavailable for this tool call");
    expect(JSON.stringify(result)).not.toContain("SECRET_TOKEN_store");
  });

  it("FV-MIGRATION-005 rejects the old monolithic safety attestation shape", async () => {
    const options = coreOptionsFixture();
    const legacy: unknown = {
      schema_version: "final_verifier_safety_review_attestation.v1",
      safety_review_ref: verifyArgs.safety_review_ref,
      safety_review_id: "safety_review_v1_fixture",
      safety_feedback_ref: verifyArgs.safety_feedback_ref,
      source_candidate_package_id: "candidate_package_v1_fixture",
      source_candidate_package_digest: digest("d"),
      safety_policy_version: "safety_policy.v1",
      aggregate_decision: "allow",
      aggregate_severity: "low",
      resolver_attestation: { resolved_by: "trusted_host", resolver_id: "legacy" },
    };
    const result = await runVerify({
      ...options,
      finalVerifierLineageResolver: {
        resolveFinalVerifierLineageV1: () => legacy as FinalVerifierLineageResolutionV1,
      },
    });
    expect(result.details.status).toBe("blocked");
    expect(result.details.decision).toBe("block");
    expect(result.details.reason_codes).toContain("candidate_package_lineage_provenance_unverifiable");
  });

  it("rejects hostile refs before any resolver or store call", async () => {
    const counters = createFinalVerifierCallCounters();
    const artifact = await verifyFinalVerifierCoreV1(
      { ...verifyCoreArgs, candidate_package_ref: "https://example.invalid/candidate" },
      coreOptionsFixture({ counters }),
    );
    expect(artifact.execution_status).toBe("blocked");
    expect(artifact.display_allowed).toBe(false);
    expect(artifact.display_candidate_ids).toEqual([]);
    expect(artifact.reason_codes).toEqual([FINAL_VERIFIER_REF_REJECTION_REASON_CODE]);
    expect(Object.values(counters).every((count) => count === 0)).toBe(true);
  });

  it.each([
    ["unlocked body", lockedSnapshotResolutionFixture(binding, { locked: false }), "locked_snapshot_not_locked"],
    ["missing state version", lockedSnapshotResolutionFixture(binding, { state_version: "" }), "locked_snapshot_missing_state_version"],
    ["missing validation id", lockedSnapshotResolutionFixture(binding, { validation_id: "" }), "locked_snapshot_missing_validation_id"],
    ["wrong patient", lockedSnapshotResolutionFixture(binding, { patient_id: "patient_other" }), "locked_snapshot_patient_id_mismatch"],
    ["wrong body id", lockedSnapshotResolutionFixture(binding, { snapshot_id: "snapshot_other" }), "locked_snapshot_snapshot_id_mismatch"],
    ["wrong body digest", lockedSnapshotResolutionFixture(binding, { snapshot_digest: digest("b") }), "locked_snapshot_digest_mismatch"],
    ["wrong wrapper id", lockedSnapshotResolutionFixture(binding, {}, { snapshot_id: "snapshot_other" }), "locked_snapshot_wrapper_snapshot_id_mismatch"],
    ["wrong wrapper digest", lockedSnapshotResolutionFixture(binding, {}, { snapshot_digest: digest("b") }), "locked_snapshot_wrapper_snapshot_digest_mismatch"],
  ] as const)("rejects a resolver-provided %s before downstream evidence access", async (_label, resolution, reasonCode) => {
    const counters = createFinalVerifierCallCounters();
    const base = coreOptionsFixture({ counters });
    const artifact = await verifyFinalVerifierCoreV1(verifyCoreArgs, {
      ...base,
      lockedSnapshotResolver: {
        resolveLockedSnapshotV1: () => structuredClone(resolution),
      },
    });
    expect(artifact.execution_status).toBe("blocked");
    expect(artifact.display_allowed).toBe(false);
    expect(artifact.reason_codes).toContain(reasonCode);
    expect(counters.evidenceBundleResolver).toBe(0);
  });
});
