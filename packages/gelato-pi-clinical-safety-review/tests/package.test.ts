import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES, CLINICAL_SAFETY_REVIEW_TOOL_REGISTRY, RETIRED_CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES } from "@gelato/schemas";
import { createClinicalSafetyReviewTools, SiteCheckParams } from "../src/tools/clinical-safety-review-tools.ts";
import { PUBLIC_CLINICAL_SAFETY_REVIEW_TOOL_NAMES } from "../src/types.ts";

const PACKAGE_ROOT = "packages/gelato-pi-clinical-safety-review";
const expectedTools = ["pi_clinical_safety_review.site_check"];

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

const minimalSiteCheckArgs = {
  binding: validBinding,
  candidate_package_ref: "candidate_package_ref_1",
  locked_snapshot_ref: "locked_snapshot_ref_1",
  evidence_bundle_ref: "evidence_bundle_ref_1",
};

describe("pi-clinical-safety-review package manifest", () => {
  it("declares stable pi package distribution fields", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8"));
    expect(pkg.name).toBe("@gelato/pi-clinical-safety-review");
    expect(pkg.keywords).toEqual(expect.arrayContaining(["pi-package", "gelato", "clinical-safety-review", "clinical-ai"]));
    expect(pkg.main).toBe("./dist/src/index.js");
    expect(pkg.types).toBe("./dist/src/index.d.ts");
    expect(pkg.exports["."].import).toBe("./dist/src/index.js");
    expect(pkg.files).toEqual(["dist", "src", "extensions", "skills", "prompts", "docs"]);
    expect(pkg.pi).toEqual({ extensions: ["./extensions"], skills: ["./skills"], prompts: ["./prompts"] });
    expect(pkg.peerDependencies["@earendil-works/pi-agent-core"]).toBe("*");
    expect(pkg.peerDependencies["@earendil-works/pi-ai"]).toBe("*");
    expect(pkg.peerDependencies["@gelato/schemas"]).toBe("*");
    expect(pkg.peerDependencies.typebox).toBe("*");
  });

  it("ships the declared pi resource directories", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8"));
    for (const relPath of [...pkg.pi.extensions, ...pkg.pi.skills, ...pkg.pi.prompts]) {
      expect(relPath).not.toContain("dist");
      expect(fs.existsSync(path.join(PACKAGE_ROOT, relPath))).toBe(true);
    }
  });
});

describe("pi-clinical-safety-review public tool surface", () => {
  it("LOCK-004 pins the exact public registry and closed site_check schema keys", () => {
    expect([...CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES]).toEqual(["pi_clinical_safety_review.site_check"]);
    expect(CLINICAL_SAFETY_REVIEW_TOOL_REGISTRY).toEqual([{
      action: "site_check",
      runtimeName: "pi_clinical_safety_review.site_check",
      canonicalName: "gelato_clinical_safety_review_site_check",
      alias_of: "pi_clinical_safety_review.site_check",
    }]);
    expect(Object.keys(SiteCheckParams.properties)).toEqual([
      "binding",
      "candidate_package_ref",
      "locked_snapshot_ref",
      "evidence_bundle_ref",
      "safety_context_ref",
      "request_strict_safety_context",
    ]);
    expect(SiteCheckParams.required).toEqual([
      "binding",
      "candidate_package_ref",
      "locked_snapshot_ref",
      "evidence_bundle_ref",
    ]);
    expect(SiteCheckParams.additionalProperties).toBe(false);
    expect(Object.keys(SiteCheckParams.properties.binding.properties)).toEqual([
      "run_id",
      "case_id",
      "patient_id",
      "snapshot_id",
      "snapshot_digest",
      "evidence_bundle_id",
      "evidence_bundle_digest",
      "objective_id",
      "objective_type",
      "objective_digest",
      "treatment_region",
      "practice_region",
      "patient_state_schema_version",
      "evidence_policy_version",
    ]);
    expect(SiteCheckParams.properties.binding.required).toEqual(Object.keys(SiteCheckParams.properties.binding.properties));
    expect(SiteCheckParams.properties.binding.additionalProperties).toBe(false);
    expect(SiteCheckParams).toEqual({
      type: "object",
      properties: {
        binding: {
          type: "object",
          properties: {
            run_id: { type: "string", minLength: 1, maxLength: 240, pattern: "^[A-Za-z0-9_.:/-]+$" },
            case_id: { type: "string", minLength: 1, maxLength: 240, pattern: "^[A-Za-z0-9_.:/-]+$" },
            patient_id: { type: "string", minLength: 1, maxLength: 240, pattern: "^[A-Za-z0-9_.:/-]+$" },
            snapshot_id: { type: "string", minLength: 1, maxLength: 240, pattern: "^[A-Za-z0-9_.:/-]+$" },
            snapshot_digest: { type: "string", minLength: 71, maxLength: 71, pattern: "^sha256:[0-9a-f]{64}$" },
            evidence_bundle_id: { type: "string", minLength: 1, maxLength: 240, pattern: "^[A-Za-z0-9_.:/-]+$" },
            evidence_bundle_digest: { type: "string", minLength: 71, maxLength: 71, pattern: "^sha256:[0-9a-f]{64}$" },
            objective_id: { type: "string", minLength: 1, maxLength: 240, pattern: "^[A-Za-z0-9_.:/-]+$" },
            objective_type: { type: "string", minLength: 1, maxLength: 240, pattern: "^[A-Za-z0-9_.:/-]+$" },
            objective_digest: { type: "string", minLength: 71, maxLength: 71, pattern: "^sha256:[0-9a-f]{64}$" },
            treatment_region: { type: "string", minLength: 1, maxLength: 240, pattern: "^[A-Za-z0-9_.:/-]+$" },
            practice_region: { type: "string", minLength: 1, maxLength: 240, pattern: "^[A-Za-z0-9_.:/-]+$" },
            patient_state_schema_version: { type: "string", minLength: 1, maxLength: 240, pattern: "^[A-Za-z0-9_.:/-]+$" },
            evidence_policy_version: { type: "string", minLength: 1, maxLength: 240, pattern: "^[A-Za-z0-9_.:/-]+$" },
          },
          required: ["run_id", "case_id", "patient_id", "snapshot_id", "snapshot_digest", "evidence_bundle_id", "evidence_bundle_digest", "objective_id", "objective_type", "objective_digest", "treatment_region", "practice_region", "patient_state_schema_version", "evidence_policy_version"],
          additionalProperties: false,
        },
        candidate_package_ref: { type: "string", minLength: 1, maxLength: 240, pattern: "^(?!.*\\.\\.)[A-Za-z0-9_.:/-]+$" },
        locked_snapshot_ref: { type: "string", minLength: 1, maxLength: 240, pattern: "^(?!.*\\.\\.)[A-Za-z0-9_.:/-]+$" },
        evidence_bundle_ref: { type: "string", minLength: 1, maxLength: 240, pattern: "^(?!.*\\.\\.)[A-Za-z0-9_.:/-]+$" },
        safety_context_ref: { type: "string", minLength: 1, maxLength: 240, pattern: "^(?!.*\\.\\.)[A-Za-z0-9_.:/-]+$" },
        request_strict_safety_context: { type: "boolean" },
      },
      required: ["binding", "candidate_package_ref", "locked_snapshot_ref", "evidence_bundle_ref"],
      additionalProperties: false,
    });
  });

  it("registers exactly the single site_check public tool", () => {
    const tools = createClinicalSafetyReviewTools();
    const names = tools.map((tool) => tool.name);
    expect(names).toEqual(expectedTools);
    expect(names).toEqual([...PUBLIC_CLINICAL_SAFETY_REVIEW_TOOL_NAMES]);
    expect(tools[0]?.label).toBe("Clinical safety review and regional guideline feasibility proxy");
    expect(tools[0]?.description).toBe("Review candidate clinical safety and optional governed regional guideline-based feasibility. This stage does not verify hospital inventory, formulary, equipment/capacity, scheduling, payer approval, or other site-level operational availability.");
  });

  it("keeps PUBLIC tool names in lockstep with the schemas registry", () => {
    expect([...PUBLIC_CLINICAL_SAFETY_REVIEW_TOOL_NAMES]).toEqual([...CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES]);
  });

  it("never exposes a retired tool name as a callable tool", () => {
    const names = createClinicalSafetyReviewTools().map((tool) => tool.name);
    for (const retired of RETIRED_CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES) {
      expect(names).not.toContain(retired);
    }
  });
});

describe("pi-clinical-safety-review extension", () => {
  it("exposes a single-tool extension with policy hooks", async () => {
    const extensionModule = await import("../extensions/gelato-clinical-safety-review.ts");
    const extension = extensionModule.default;
    expect(typeof extension.name).toBe("string");
    expect(extension.name).toBe("gelato-pi-clinical-safety-review");
    expect(typeof extension.policyId).toBe("string");
    expect(extension.policyId).toBe("oncoloop-pi-clinical-safety-review-v1");
    expect(typeof extension.beforeToolCall).toBe("function");
    expect(typeof extension.afterToolCall).toBe("function");
    expect(extension.tools.map((tool: { name: string }) => tool.name)).toEqual(expectedTools);
  });
});

describe("pi-clinical-safety-review site_check fail-closed scaffold", () => {
  it("returns unavailable when no resolver is configured", async () => {
    const [siteCheck] = createClinicalSafetyReviewTools();
    const result = await siteCheck.execute("test-call-1", minimalSiteCheckArgs);
    expect(result.details.status).toBe("unavailable");
    expect(result.details.code).toBe("CLINICAL_SAFETY_REVIEW_INPUT_UNAVAILABLE");
    expect(result.details.toolName).toBe("pi_clinical_safety_review.site_check");
  });
});
