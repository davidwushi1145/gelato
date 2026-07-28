import { describe, expect, it } from "vitest";
import { deriveSafetyContextRefV1 } from "@gelato/schemas";
import type { CandidatePackageV1 } from "@gelato/schemas";
import {
  createOncoloopClinicalSafetyReviewExtension,
  oncoloopClinicalSafetyReviewExtension,
} from "../src/index.ts";
import {
  createOncoloopInterventionPlannerExtension,
  oncoloopInterventionPlannerExtension,
  type InterventionPlannerToolOptions,
} from "../../gelato-pi-intervention-planner/src/index.ts";
import type { TrustedRevisionStorePutArgs } from "../../gelato-pi-intervention-planner/src/tools/intervention-planner-tools.ts";
import { createInMemorySafetyFeedbackStore } from "../src/stores/in-memory-safety-feedback-store.ts";
import { createInMemorySafetyReviewStore } from "../src/stores/in-memory-safety-review-store.ts";
import { bindingFixture, contraindicatedPackage, defaultSiteCheckArgs, safetyContextArtifact, snapshotWithAllergy } from "./fixtures.ts";

/**
 * Gate 1 (runtime shared-store wiring) + Gate 2 (critical-block terminate semantics).
 *
 * The pi runtime loads each package's EXTENSION (not the raw tool functions) from
 * `.pi/settings.json`. The trusted stores/resolvers are factory options the HOST must
 * inject; the no-option default exports loaded directly by `.pi/settings.json` fail
 * closed to `unavailable` by design (identical across all 6 packages). This smoke
 * proves, at the extension-factory level:
 *   1. a host that constructs BOTH extensions with the SAME TrustedSafetyFeedbackStore
 *      instance completes the site_check -> revise_from_safety handoff; and
 *   2. the no-option default exports fail closed to `unavailable` (never silently pass).
 */

const CLOCK = () => "2026-06-26T00:00:00.000Z";

function memoryRevisionStore() {
  const records = new Map<string, { fingerprint: string; candidate_package: CandidatePackageV1; candidate_package_ref: string }>();
  return {
    putIfAbsent(input: TrustedRevisionStorePutArgs) {
      const existing = records.get(input.idempotency_key);
      if (!existing) {
        const candidate_package_ref = `revision-ref-${records.size + 1}`;
        records.set(input.idempotency_key, { fingerprint: input.fingerprint, candidate_package: input.candidate_package, candidate_package_ref });
        return { status: "created" as const, candidate_package: input.candidate_package, candidate_package_ref, fingerprint: input.fingerprint };
      }
      if (existing.fingerprint !== input.fingerprint) return { status: "conflict" as const, existing_fingerprint: existing.fingerprint };
      return { status: "replayed" as const, candidate_package: existing.candidate_package, candidate_package_ref: existing.candidate_package_ref, fingerprint: existing.fingerprint };
    },
  };
}

function toolByName<TTool extends { readonly name: string }>(extension: { readonly tools: readonly TTool[] }, name: string): TTool {
  const tool = extension.tools.find((entry) => entry.name === name);
  if (!tool) throw new Error(`missing tool ${name}`);
  return tool;
}

describe("runtime wiring smoke (Gate 1 + Gate 2)", () => {
  it("passes audit-only options while decisioning requires an explicit coordinated v2 policy", async () => {
    expect(() => createOncoloopClinicalSafetyReviewExtension({ regionalFeasibilityMode: "decisioning_v1" }))
      .toThrow("regional_feasibility_decisioning_policy_invalid");
    const candidatePackage = contraindicatedPackage();
    const contextArtifact = safetyContextArtifact(candidatePackage);
    const extension = createOncoloopClinicalSafetyReviewExtension({
      regionalFeasibilityMode: "audit_only_v1",
      trustedRuntimeClock: CLOCK,
      trustedCandidatePackageResolver: () => candidatePackage,
      trustedSafetyReviewInputResolver: () => ({ locked_snapshot: snapshotWithAllergy() }),
      trustedSafetyContextResolver: () => ({ status: "resolved", artifact: contextArtifact }),
      trustedSafetyFeedbackStore: createInMemorySafetyFeedbackStore(),
      trustedSafetyReviewStore: createInMemorySafetyReviewStore(),
    });
    const result = await toolByName(extension, "pi_clinical_safety_review.site_check").execute("audit-smoke", {
      ...defaultSiteCheckArgs(), safety_context_ref: deriveSafetyContextRefV1(contextArtifact),
    });
    expect(result.details.status).toBe("blocked");
    expect(result.details.regional_feasibility_summary).toMatchObject({ mode: "audit_only_v1", evaluated_candidate_count: 2 });
  });

  it("host injects ONE shared store into both extension factories -> critical-block handoff completes", async () => {
    const candidatePackage = contraindicatedPackage();
    const snapshot = snapshotWithAllergy();
    const sharedFeedbackStore = createInMemorySafetyFeedbackStore();
    const reviewStore = createInMemorySafetyReviewStore();

    // Host constructs the SAFETY extension with the shared feedback store + audit store.
    const safetyExtension = createOncoloopClinicalSafetyReviewExtension({
      trustedRuntimeClock: CLOCK,
      trustedCandidatePackageResolver: () => candidatePackage,
      trustedSafetyReviewInputResolver: () => ({ locked_snapshot: snapshot }),
      trustedSafetyFeedbackStore: sharedFeedbackStore,
      trustedSafetyReviewStore: reviewStore,
    });
    const siteCheck = toolByName(safetyExtension, "pi_clinical_safety_review.site_check");
    const siteResult = await siteCheck.execute("smoke-site", defaultSiteCheckArgs());

    // Gate 2 — critical block: feedback still written + ref returned (B), audit still
    // routed (C), and resolver-proven final-verifier handoff prevents early top-level
    // termination before HumanReview package construction.
    expect(siteResult.details.status).toBe("blocked");
    expect(siteResult.details.aggregate_decision).toBe("block");
    expect(siteResult.details.aggregate_severity).toBe("critical");
    expect(siteResult.terminate).toBeUndefined();
    const safetyFeedbackRef = siteResult.details.safety_feedback_ref as string;
    expect(typeof safetyFeedbackRef).toBe("string");                  // B: feedback persisted
    expect(siteResult.details.safety_review_ref).toBe(siteResult.details.safety_review_audit_ref);
    expect(siteResult.details.source_safety_attestation_schema_version).toBe("source_safety_review_attestation.v1");
    expect(reviewStore.resolveSourceSafetyReviewAttestationV1({
      safety_review_ref: siteResult.details.safety_review_ref as string,
      safety_feedback_ref: safetyFeedbackRef,
      binding: candidatePackage.binding,
    }).aggregate_decision).toBe("block");

    // Host constructs the PLANNER extension with the SAME shared store instance.
    const plannerExtension = createOncoloopInterventionPlannerExtension({
      trustedRuntimeClock: CLOCK,
      trustedCandidatePackageStore: { resolve: () => candidatePackage },
      trustedSafetyFeedbackStore: sharedFeedbackStore,
      trustedRevisionStore: memoryRevisionStore(),
      expectedSafetyPolicyVersion: "safety_policy.v1",
      revisionPolicyVersion: "planner_safety_revision_policy.v1",
    } satisfies InterventionPlannerToolOptions);
    const revise = toolByName(plannerExtension, "pi_intervention_planner.revise_from_safety");
    const reviseResult = await revise.execute("smoke-revise", {
      binding: bindingFixture,
      candidate_package_ref: "candidate-package-ref-1",
      safety_feedback_ref: safetyFeedbackRef,
    });

    expect(reviseResult.details.status).toBe("passed");
    const revised = reviseResult.details.candidate_package as CandidatePackageV1;
    const ids = revised.candidates.map((candidate) => candidate.candidate_id);
    expect(ids).not.toContain("cand-contra");
    expect(ids).toContain("cand-safe");
  });

  it("the .pi/settings.json no-option default exports fail closed to unavailable (never silently pass)", async () => {
    // This is exactly what the pi runtime loads from `.pi/settings.json`: the default
    // export, constructed with no trusted stores. It MUST NOT silently pass.
    const safetyDefault = toolByName(oncoloopClinicalSafetyReviewExtension, "pi_clinical_safety_review.site_check");
    const safetyResult = await safetyDefault.execute("smoke-default-site", defaultSiteCheckArgs());
    expect(safetyResult.details.status).toBe("unavailable");
    expect(safetyResult.details.status).not.toBe("passed");
    expect(safetyResult.details.safety_feedback_ref).toBeUndefined();

    const plannerDefault = toolByName(oncoloopInterventionPlannerExtension, "pi_intervention_planner.revise_from_safety");
    const plannerResult = await plannerDefault.execute("smoke-default-revise", {
      binding: bindingFixture,
      candidate_package_ref: "candidate-package-ref-1",
      safety_feedback_ref: "safetyfb_v1_unresolvable",
    });
    expect(plannerResult.details.status).not.toBe("passed");
  });
});
