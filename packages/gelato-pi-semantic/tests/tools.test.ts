import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, beforeEach } from "vitest";
import { createClinicalSemanticTools } from "../src/tools/clinical-semantic-tools.ts";
import { clearValidationToken } from "../src/validation-state.ts";
import type { CliRunResult, SemanticCliRunner } from "../src/types.ts";


function makeEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "semantic-tools-"));
  const semanticRoot = path.join(dir, "semantic");
  const top5Root = path.join(dir, "top5");
  fs.mkdirSync(path.join(semanticRoot, "audits"), { recursive: true });
  fs.mkdirSync(top5Root, { recursive: true });
  fs.writeFileSync(path.join(semanticRoot, "audits", "medication_atc_feature_safety_audit_v1.json"), "{}\n");
  fs.writeFileSync(path.join(semanticRoot, "audits", "medication_atc_release_integrity_audit_v1.json"), "{}\n");
  fs.writeFileSync(path.join(semanticRoot, "MANIFEST.sha256.jsonl"), "semantic-manifest  *audits/medication_atc_release_integrity_audit_v1.json\n");
  fs.writeFileSync(path.join(top5Root, "top5_cancer_types_manifest.json"), "{}\n");
  fs.writeFileSync(path.join(top5Root, "top5_subset_audit.json"), "{}\n");
  return { ONCOLOOP_SEMANTIC_ROOT: semanticRoot, ONCOLOOP_TOP5_ROOT: top5Root, ONCOLOOP_SEMANTIC_CLI: "fake-cli" };
}

const okRunner: SemanticCliRunner = async (args): Promise<CliRunResult> => {
  const group = args.slice(0, 2).join(" ");
  if (group === "medication validate-release") return { executable: "fake", argv: args, status: 0, stdout: '{"passed":true,"safe":true}', stderr: "", json: { passed: true, safe: true } };
  if (group === "lab-transfer validate-preflight") return { executable: "fake", argv: args, status: 0, stdout: '{"passed":true,"staging":true}', stderr: "", json: { passed: true, staging: true } };
  if (group === "agent-synthetic validate") return { executable: "fake", argv: args, status: 1, stdout: '{"passed":false}', stderr: "missing endpoint", json: { passed: false } };
  return { executable: "fake", argv: args, status: 1, stdout: "", stderr: "unknown" };
};

describe("clinical semantic tools", () => {
  beforeEach(() => clearValidationToken());

  it("validates first, then permits redacted staging summaries", async () => {
    const tools = createClinicalSemanticTools({
      env: makeEnv(),
      runCli: okRunner,
      probeCli: async () => ({ executableHash: "sha256:exe", versionHash: "sha256:version" }),
    });
    const validate = tools.find((tool) => tool.name === "semantic_validate_release")!;
    const staging = tools.find((tool) => tool.name === "semantic_get_staging_summary")!;
    const validation = await validate.execute("call-1", {});
    expect(validation.details.status).toBe("passed");
    expect(validation.details.validationTokenDigest).toMatch(/^sha256:/);
    const summary = await staging.execute("call-2", {});
    expect(summary.details.status).toBe("passed");
    expect(summary.content[0]).toMatchObject({ type: "text" });
    expect(JSON.stringify(summary)).not.toMatch(/subject_id|rxnorm|sealed_oracles/i);
  });

  it("fails query tools closed before validation and keeps MVP feature query unavailable", async () => {
    const tools = createClinicalSemanticTools({ env: makeEnv(), runCli: okRunner, probeCli: async () => ({}) });
    const features = tools.find((tool) => tool.name === "semantic_get_medication_atc_features")!;
    await expect(features.execute("call-1", {})).rejects.toThrow(/validation token is absent/);
    const validate = tools.find((tool) => tool.name === "semantic_validate_release")!;
    await validate.execute("call-2", {});
    const result = await features.execute("call-3", {});
    expect(result.details.status).toBe("unavailable");
    expect(result.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("does not read parquet") });
  });
  it("rejects CLI identity drift after validation", async () => {
    let versionHash = "sha256:version-a";
    const tools = createClinicalSemanticTools({
      env: makeEnv(),
      runCli: okRunner,
      probeCli: async () => ({ executableHash: "sha256:exe", versionHash }),
    });
    await tools.find((tool) => tool.name === "semantic_validate_release")!.execute("call-1", {});
    versionHash = "sha256:version-b";
    await expect(tools.find((tool) => tool.name === "semantic_get_staging_summary")!.execute("call-2", {})).rejects.toThrow(/stale/);
  });

  it("does not expose tool-argument path overrides", () => {
    const tool = createClinicalSemanticTools()[0];
    expect(tool.parameters).toEqual({ type: "object", properties: {}, additionalProperties: false });
  });

  it("does not copy raw stderr into failure details", async () => {
    const runner: SemanticCliRunner = async (args): Promise<CliRunResult> => ({ executable: "fake", argv: args, status: 1, stdout: '{"passed":false}', stderr: "/tmp/sealed_oracles/subject_id_rxnorm_leak", json: { passed: false } });
    const tools = createClinicalSemanticTools({
      env: makeEnv(),
      runCli: runner,
      probeCli: async () => ({ executableHash: "sha256:exe", versionHash: "sha256:version" }),
    });
    const result = await tools.find((tool) => tool.name === "semantic_validate_release")!.execute("call-1", {});
    expect(JSON.stringify(result.details)).not.toContain("sealed_oracles");
    expect(JSON.stringify(result.details)).not.toContain("subject_id");
    expect(result.details.reason).toContain("diagnostic hash");
  });

  it("clears a prior token when validation fails", async () => {
    let pass = true;
    const runner: SemanticCliRunner = async (args): Promise<CliRunResult> => {
      const group = args.slice(0, 2).join(" ");
      if (group === "medication validate-release") {
        return pass
          ? { executable: "fake", argv: args, status: 0, stdout: '{"passed":true}', stderr: "", json: { passed: true } }
          : { executable: "fake", argv: args, status: 1, stdout: '{"passed":false}', stderr: "bad", json: { passed: false } };
      }
      return okRunner(args);
    };
    const tools = createClinicalSemanticTools({ env: makeEnv(), runCli: runner, probeCli: async () => ({ executableHash: "sha256:exe", versionHash: "sha256:version" }) });
    await tools.find((tool) => tool.name === "semantic_validate_release")!.execute("call-1", {});
    pass = false;
    const failed = await tools.find((tool) => tool.name === "semantic_validate_release")!.execute("call-2", {});
    expect(failed.details.status).toBe("failed");
    await expect(tools.find((tool) => tool.name === "semantic_get_report_only_inventory")!.execute("call-3", {})).rejects.toThrow(/validation token is absent/);
  });

  it("stales validation when top5 root metadata changes", async () => {
    const env = makeEnv();
    const tools = createClinicalSemanticTools({ env, runCli: okRunner, probeCli: async () => ({ executableHash: "sha256:exe", versionHash: "sha256:version" }) });
    await tools.find((tool) => tool.name === "semantic_validate_release")!.execute("call-1", {});
    fs.writeFileSync(path.join(env.ONCOLOOP_TOP5_ROOT, "top5_cancer_types_manifest.json"), "{\"changed\":true}\n");
    await expect(tools.find((tool) => tool.name === "semantic_get_report_only_inventory")!.execute("call-2", {})).rejects.toThrow(/stale/);
  });

  it("requires configured existing roots before validation", async () => {
    const tools = createClinicalSemanticTools({ env: { ONCOLOOP_SEMANTIC_CLI: "fake-cli" }, runCli: okRunner, probeCli: async () => ({}) });
    await expect(tools.find((tool) => tool.name === "semantic_validate_release")!.execute("call-1", {})).rejects.toThrow(/semanticRoot and top5Root/);
  });

  it("rejects denied configured roots before CLI access", async () => {
    const env = makeEnv();
    const deniedRoot = path.join(path.dirname(env.ONCOLOOP_SEMANTIC_ROOT), "sealed_oracles", "semantic");
    fs.mkdirSync(path.join(deniedRoot, "audits"), { recursive: true });
    const calls: string[][] = [];
    const tools = createClinicalSemanticTools({
      env: { ...env, ONCOLOOP_SEMANTIC_ROOT: deniedRoot },
      runCli: async (args) => {
        calls.push(args);
        return okRunner(args);
      },
      probeCli: async () => ({ executableHash: "sha256:exe", versionHash: "sha256:version" }),
    });
    await expect(tools.find((tool) => tool.name === "semantic_validate_release")!.execute("call-1", {})).rejects.toThrow(/Denied semanticRoot segment/);
    expect(calls).toEqual([]);
  });

  it("requires a semantic or bundle manifest before minting a validation token", async () => {
    const env = makeEnv();
    fs.rmSync(path.join(env.ONCOLOOP_SEMANTIC_ROOT, "MANIFEST.sha256.jsonl"));
    const tools = createClinicalSemanticTools({
      env,
      runCli: okRunner,
      probeCli: async () => ({ executableHash: "sha256:exe", versionHash: "sha256:version" }),
    });
    await expect(tools.find((tool) => tool.name === "semantic_validate_release")!.execute("call-1", {})).rejects.toThrow(/MANIFEST\.sha256\.jsonl/);
  });

});
