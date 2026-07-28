import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  FINAL_VERIFIER_CANONICAL_TOOL_NAMES,
  FINAL_VERIFIER_RUNTIME_TOOL_NAMES,
  RETIRED_FINAL_VERIFIER_RUNTIME_TOOL_NAMES,
  resolveFinalVerifierToolName,
  resolveRetiredFinalVerifierToolName,
} from "@gelato/schemas";
import { createFinalVerifierTools } from "../src/tools/final-verifier-tools.ts";
import { PUBLIC_FINAL_VERIFIER_TOOL_NAMES } from "../src/types.ts";
import { FINAL_VERIFIER_CONTRACT_FREEZE_GATES, FINAL_VERIFIER_G002_CONTRACT_SEAMS, FINAL_VERIFIER_G003_PIPELINE_SEAMS, assertCriticalSafetyBlockHumanReviewHandoffV1, isFinalVerifierContractGateFrozen, type FinalVerifierContractReviewRecord } from "../src/contract-seams.ts";

const PACKAGE_ROOT = "packages/gelato-pi-final-verifier";
const expectedTools = ["pi_final_verifier.verify", "pi_final_verifier.build_package"];
const expectedPackFiles = [
  "CHANGELOG.md",
  "README.md",
  "package.json",
  "dist/extensions/gelato-final-verifier.d.ts",
  "dist/extensions/gelato-final-verifier.js",
  "dist/src/contract-seams.d.ts",
  "dist/src/contract-seams.js",
  "dist/src/core.d.ts",
  "dist/src/core.js",
  "dist/src/guardrails.d.ts",
  "dist/src/guardrails.js",
  "dist/src/index.d.ts",
  "dist/src/index.js",
  "dist/src/package-builder.d.ts",
  "dist/src/package-builder.js",
  "dist/src/redaction.d.ts",
  "dist/src/redaction.js",
  "dist/src/ref-safety.d.ts",
  "dist/src/ref-safety.js",
  "dist/src/result.d.ts",
  "dist/src/result.js",
  "dist/src/schemas.d.ts",
  "dist/src/schemas.js",
  "dist/src/tools/final-verifier-tools.d.ts",
  "dist/src/tools/final-verifier-tools.js",
  "dist/src/types.d.ts",
  "dist/src/types.js",
  "extensions/gelato-final-verifier.ts",
  "src/contract-seams.ts",
  "src/core.ts",
  "src/guardrails.ts",
  "src/index.ts",
  "src/package-builder.ts",
  "src/redaction.ts",
  "src/ref-safety.ts",
  "src/result.ts",
  "src/schemas.ts",
  "src/tools/final-verifier-tools.ts",
  "src/types.ts",
  "docs/adr/2026-07-08-phase0-contract-boundary.md",
  "docs/contract-review-gates.md",
  "docs/p0-contract.md",
  "docs/pack-audit.md",
  "docs/tools/build-package.md",
  "docs/tools/verify.md",
  "prompts/final-verifier-render.md",
  "skills/gelato-final-verifier/SKILL.md",
] as const;

const validBinding = {
  run_id: "run_1",
  case_id: "case_1",
  patient_id: "patient_1",
  snapshot_id: "snapshot_1",
  snapshot_digest: `sha256:${"a".repeat(64)}`,
  evidence_bundle_id: "evidence_bundle_1",
  evidence_bundle_digest: `sha256:${"b".repeat(64)}`,
  objective_id: "objective_1",
  objective_type: "systemic_therapy",
  objective_digest: `sha256:${"c".repeat(64)}`,
  treatment_region: "US",
  practice_region: "US",
  patient_state_schema_version: "patient_state.v1",
  evidence_policy_version: "evidence_policy.v1",
};

const minimalVerifyArgs = {
  binding: validBinding,
  candidate_package_ref: "candidate_package_ref_1",
  candidate_package_digest: `sha256:${"d".repeat(64)}`,
  locked_snapshot_ref: "locked_snapshot_ref_1",
  evidence_bundle_ref: "evidence_bundle_ref_1",
  safety_review_ref: "safety_review_ref_1",
  safety_feedback_ref: "safety_feedback_ref_1",
};

const minimalBuildPackageArgs = {
  binding: validBinding,
  final_verification_ref: `finalverification_v1_${"1".repeat(32)}`,
};

describe("pi-final-verifier package manifest and registration", () => {
  it("declares stable exports, exact per-file publication surface, and no maps", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8"));
    const buildConfig = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, "tsconfig.build.json"), "utf8"));
    expect(pkg.name).toBe("@gelato/pi-final-verifier");
    expect(pkg.keywords).toEqual(expect.arrayContaining(["pi-package", "gelato", "clinical-ai", "final-verifier"]));
    expect(pkg.main).toBe("./dist/src/index.js");
    expect(pkg.types).toBe("./dist/src/index.d.ts");
    expect(pkg.exports).toEqual({
      ".": {
        types: "./dist/src/index.d.ts",
        import: "./dist/src/index.js",
      },
    });
    expect(pkg.files).toEqual([...expectedPackFiles]);
    expect(pkg.files).toHaveLength(47);
    expect(pkg.files).not.toEqual(expect.arrayContaining(["src", "dist", "extensions", "skills", "prompts", "docs"]));
    expect(pkg.files.some((entry: string) => entry.includes("internal") || entry.includes("stores") || entry.includes("contracts") || entry.includes("tests"))).toBe(false);
    expect(pkg.files.some((entry: string) => entry.endsWith(".map"))).toBe(false);
    expect(buildConfig.compilerOptions).toMatchObject({ sourceMap: false, declarationMap: false });
    expect(pkg.pi).toEqual({ extensions: ["./extensions"], skills: ["./skills"], prompts: ["./prompts"] });
    expect(pkg.peerDependencies["@earendil-works/pi-agent-core"]).toBe("*");
    expect(pkg.peerDependencies["@earendil-works/pi-ai"]).toBe("*");
    expect(pkg.peerDependencies["@gelato/schemas"]).toBe("*");
    expect(pkg.scripts).toMatchObject({
      typecheck: "tsgo -p tsconfig.build.json --noEmit",
      "typecheck:tests": "tsgo -p tsconfig.test.json --noEmit",
      test: "cd ../.. && npm run test:final-verifier",
    });
  });

  it("registers final-verifier in root workspace/scripts and .pi settings", () => {
    const rootPkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
    expect(rootPkg.workspaces).toContain("packages/gelato-pi-final-verifier");
    expect(rootPkg.scripts["clean:final-verifier"]).toBe("rm -rf packages/gelato-pi-final-verifier/dist");
    expect(rootPkg.scripts["build:final-verifier"]).toMatch(/build:pi-agent.*build:schemas.*clean:final-verifier.*tsgo -p packages\/gelato-pi-final-verifier\/tsconfig\.build\.json/);
    expect(rootPkg.scripts["typecheck:final-verifier"]).toBe("npm run build:pi-agent && npm run build:schemas && tsgo -p packages/gelato-pi-final-verifier/tsconfig.test.json --noEmit");
    expect(rootPkg.scripts["test:final-verifier:runtime"]).toBe("vitest --run --config vitest.config.ts packages/gelato-pi-final-verifier");
    expect(rootPkg.scripts["test:final-verifier"]).toBe("npm run typecheck:final-verifier && npm run test:final-verifier:runtime");
    expect(rootPkg.scripts["pack:audit:final-verifier"]).toBe("npm run build:final-verifier && vitest --run --config vitest.config.ts packages/gelato-pi-final-verifier/tests/pack-audit.test.ts");
    const rootBuildGraph = [
      rootPkg.scripts.build,
      rootPkg.scripts["build:agent-core"],
      rootPkg.scripts["build:agent-core:dependencies"],
    ].join("\n");
    expect(rootBuildGraph).toContain("build:final-verifier");
    expect(rootPkg.scripts.verify).toContain("test:final-verifier");

    const settings = JSON.parse(fs.readFileSync(".pi/settings.json", "utf8"));
    expect(settings.packages).toContainEqual({
      source: "./packages/gelato-pi-final-verifier",
      extensions: ["extensions/**/*.ts"],
      skills: ["skills/**"],
      prompts: ["prompts/*.md"],
      themes: [],
    });
  });
});

describe("pi-final-verifier public tool registry", () => {
  it("registers exactly the two public runtime tools and canonical names", () => {
    expect([...FINAL_VERIFIER_RUNTIME_TOOL_NAMES]).toEqual(expectedTools);
    expect([...PUBLIC_FINAL_VERIFIER_TOOL_NAMES]).toEqual([...FINAL_VERIFIER_RUNTIME_TOOL_NAMES]);
    expect([...FINAL_VERIFIER_CANONICAL_TOOL_NAMES]).toEqual(["gelato_final_verifier_verify", "gelato_final_verifier_build_package"]);
    expect(resolveFinalVerifierToolName("pi_final_verifier.verify")?.canonicalName).toBe("gelato_final_verifier_verify");
    expect(resolveFinalVerifierToolName("oncoloop_final_verifier_build_package")?.runtimeName).toBe("pi_final_verifier.build_package");
  });

  it("keeps retired recommendation aliases non-callable", () => {
    expect([...RETIRED_FINAL_VERIFIER_RUNTIME_TOOL_NAMES]).toEqual(["oncoloop_recommendation_verify", "oncoloop_recommendation_package_build"]);
    const names = createFinalVerifierTools().map((tool) => tool.name);
    for (const retired of RETIRED_FINAL_VERIFIER_RUNTIME_TOOL_NAMES) {
      expect(names).not.toContain(retired);
      expect(resolveRetiredFinalVerifierToolName(retired)?.callable).toBe(false);
    }
  });
});

describe("pi-final-verifier extension and trusted host boundary", () => {
  it("exposes a two-tool extension with policy hooks", async () => {
    const extensionModule = await import("../extensions/gelato-final-verifier.ts");
    const extension = extensionModule.default;
    expect(extension.name).toBe("gelato-pi-final-verifier");
    expect(extension.policyId).toBe("oncoloop-pi-final-verifier-v1");
    expect(typeof extension.beforeToolCall).toBe("function");
    expect(typeof extension.afterToolCall).toBe("function");
    expect(extension.tools.map((tool: { name: string }) => tool.name)).toEqual(expectedTools);
  });

  it("requires trusted resolvers for verify and keeps build_package unavailable without clinical output", async () => {
    const [verify, buildPackage] = createFinalVerifierTools();
    const verifyResult = await verify.execute("verify-smoke", minimalVerifyArgs);
    expect(verifyResult.details.status).toBe("unavailable");
    expect(verifyResult.details.code).toBe("FINAL_VERIFIER_TRUSTED_RESOLVERS_REQUIRED");
    expect(verifyResult.content[0]).toEqual({ type: "text", text: "unavailable: final verifier is unavailable for this tool call" });

    const buildResult = await buildPackage.execute("build-smoke", minimalBuildPackageArgs);
    expect(buildResult.details.status).toBe("unavailable");
    expect(buildResult.details.code).toBe("FINAL_VERIFIER_PACKAGE_BUILDER_UNAVAILABLE");
    expect(JSON.stringify(buildResult)).not.toMatch(/RecommendationPackage|HumanReviewPackage|allow_display|safety pass/i);
  });
});


describe("pi-final-verifier G002 contract seams", () => {
  it("requires candidate package digest in verify args for resolver-proven lineage", async () => {
    const [verify] = createFinalVerifierTools();
    const missingDigest = { ...minimalVerifyArgs } as Record<string, unknown>;
    delete missingDigest.candidate_package_digest;
    const result = await verify.execute("verify-missing-digest", missingDigest);
    expect(result.details.status).toBe("failed");
    expect(result.details.reason_codes).toEqual(["final_verifier_arguments_invalid"]);
    expect(JSON.stringify(result)).not.toContain("candidate_package_digest");
  });

  it("exports structured indication and lineage resolver seams without implementing stores", () => {
    expect([...FINAL_VERIFIER_G002_CONTRACT_SEAMS.requiredSeams]).toEqual(expect.arrayContaining([
      "candidate_package_digest_binding",
      "structured_action_indication_for_display",
      "candidate_package_lineage_resolver",
    ]));
    expect(FINAL_VERIFIER_G002_CONTRACT_SEAMS.structuredIndicationPolicy).toMatchObject({
      effect: "fail_closed_without_structured_action_indication",
      forbidden_source: "candidate.rationale_free_text",
    });
    expect(FINAL_VERIFIER_G002_CONTRACT_SEAMS.hasStructuredIndication({
      kind: "medication",
      medication_code: "rxnorm:fixture",
      indication: { display: "EGFR-positive NSCLC", source_evidence_refs: ["case_ref_1"] },
    })).toBe(true);
    expect(FINAL_VERIFIER_G002_CONTRACT_SEAMS.hasStructuredIndication({
      kind: "medication",
      medication_code: "rxnorm:fixture",
    })).toBe(false);
  });

  it("does not freeze tool-name or prompt/abstention contracts without two distinct reviewer roles", () => {
    expect(FINAL_VERIFIER_CONTRACT_FREEZE_GATES).toHaveLength(2);
    const oneRole: FinalVerifierContractReviewRecord[] = [
      { gate_id: "tool-name-convergence.v1", reviewer_role: "architect", reviewer_id: "reviewer_a", verdict: "approve", reviewed_at: "2026-07-08T00:00:00Z", artifact_ref: "review/a.md" },
      { gate_id: "tool-name-convergence.v1", reviewer_role: "architect", reviewer_id: "reviewer_b", verdict: "approve", reviewed_at: "2026-07-08T00:01:00Z", artifact_ref: "review/b.md" },
    ];
    expect(isFinalVerifierContractGateFrozen("tool-name-convergence.v1", oneRole)).toBe(false);

    const twoRoles: FinalVerifierContractReviewRecord[] = [
      oneRole[0],
      { gate_id: "tool-name-convergence.v1", reviewer_role: "critic", reviewer_id: "reviewer_c", verdict: "approve", reviewed_at: "2026-07-08T00:02:00Z", artifact_ref: "review/c.md" },
    ];
    expect(isFinalVerifierContractGateFrozen("tool-name-convergence.v1", twoRoles)).toBe(true);
    expect(isFinalVerifierContractGateFrozen("prompt-abstention-policy.v1", twoRoles)).toBe(false);
  });

  it("documents auditable two-person review gates", () => {
    const doc = fs.readFileSync(path.join(PACKAGE_ROOT, "docs/contract-review-gates.md"), "utf8");
    expect(doc).toMatch(/two approvals? from distinct reviewer roles/i);
    expect(doc).toContain("tool-name-convergence.v1");
    expect(doc).toContain("prompt-abstention-policy.v1");
    expect(doc).toMatch(/structured indication.*mandatory before display/i);
  });
});

describe("pi-final-verifier G003 safety/planner seam contracts", () => {
  it("requires resolver-proven safety review attestation and critical blocks route to HumanReview", () => {
    expect(FINAL_VERIFIER_G003_PIPELINE_SEAMS).toMatchObject({
      safetyReviewAttestationRequired: true,
      safetyReviewAttestationMustBeResolverProven: true,
      feedbackOnlyCannotAllowDisplay: true,
      criticalSafetyBlockPackagePath: "HumanReview",
      criticalSafetyBlockTerminatesBeforeFinalVerifier: false,
    });
    expect(assertCriticalSafetyBlockHumanReviewHandoffV1({
      schema_version: "final_verifier_pipeline_handoff.v1",
      candidate_package_ref: "candidate-package-ref-1",
      candidate_package_digest: `sha256:${"d".repeat(64)}`,
      safety_review_ref: "safetyreview_v1_fixture",
      safety_feedback_ref: "safetyfb_v1_fixture",
      package_path: "HumanReview",
      critical_safety_block: true,
      terminate_before_final_verifier: false,
    }).package_path).toBe("HumanReview");
  });
});
