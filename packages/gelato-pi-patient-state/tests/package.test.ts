import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadPromptTemplates, loadSkills } from "@earendil-works/pi-agent-core";
import { NodeExecutionEnv } from "../../../pi-agent/src/harness/env/nodejs.ts";
import { GetLockedPatientStateSnapshotParams } from "../src/schemas.ts";
import { PUBLIC_PATIENT_STATE_TOOL_NAMES } from "../src/types.ts";

const expectedTools = [
  "pi_patient_state.build_snapshot",
  "pi_patient_state.validate_snapshot",
  "pi_patient_state.lock_snapshot",
  "pi_patient_state.get_locked_snapshot",
  "pi_patient_state.diff_snapshots",
  "pi_patient_state.compute_belief_deviation",
];

const internalNames = [
  "state_atom_extract",
  "state_atom_evidence_bind",
  "state_temporal_resolve",
  "state_conflict_detect",
  "uncertainty_build",
  "inferred_state_generate",
];

describe("pi-patient-state package manifest", () => {
  it("declares stable pi package distribution fields without raw assets", () => {
    const pkg = JSON.parse(fs.readFileSync("packages/gelato-pi-patient-state/package.json", "utf8"));
    expect(pkg.name).toBe("@gelato/pi-patient-state");
    expect(pkg.keywords).toEqual(expect.arrayContaining(["pi-package", "gelato", "patient-state", "clinical-ai"]));
    expect(pkg.main).toBe("./dist/src/index.js");
    expect(pkg.types).toBe("./dist/src/index.d.ts");
    expect(pkg.exports["."].import).toBe("./dist/src/index.js");
    expect(pkg.files).toEqual(["dist", "src", "extensions", "skills", "prompts", "docs"]);
    expect(pkg.files).not.toContain("bin");
    expect(pkg.files).not.toContain("python");
    expect(pkg.pi).toEqual({ extensions: ["./extensions"], skills: ["./skills"], prompts: ["./prompts"] });
    expect(pkg.peerDependencies["@earendil-works/pi-agent-core"]).toBe("*");
    expect(pkg.peerDependencies["@earendil-works/pi-ai"]).toBe("*");
    expect(pkg.peerDependencies.typebox).toBe("*");
  });

  it("loads source pi resources", async () => {
    const root = "packages/gelato-pi-patient-state";
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    for (const relPath of [...pkg.pi.extensions, ...pkg.pi.skills, ...pkg.pi.prompts]) {
      expect(relPath).not.toContain("dist");
      expect(fs.existsSync(path.join(root, relPath))).toBe(true);
    }
    const env = new NodeExecutionEnv({ cwd: path.resolve(root) });
    const skills = await loadSkills(env, "./skills");
    const prompts = await loadPromptTemplates(env, "./prompts");
    expect(skills.diagnostics).toEqual([]);
    expect(skills.skills.map((skill) => skill.name)).toContain("gelato-patient-state");
    expect(prompts.diagnostics).toEqual([]);
    expect(prompts.promptTemplates.map((prompt) => prompt.name)).toContain("patient-state-render");
  });

  it("loads extension with exactly six public tools and no internal tool names", async () => {
    const extensionModule = await import("../extensions/gelato-patient-state.ts");
    const extension = extensionModule.default;
    expect(extension.name).toBe("gelato-pi-patient-state");
    expect(extension.policyId).toBe("oncoloop-pi-patient-state-v1");
    const names = extension.tools.map((tool: { name: string }) => tool.name);
    expect(names).toEqual(expectedTools);
    expect(names).toEqual([...PUBLIC_PATIENT_STATE_TOOL_NAMES]);
    for (const internalName of internalNames) expect(names.join("\n")).not.toContain(internalName);
    expect(typeof extension.beforeToolCall).toBe("function");
    expect(typeof extension.afterToolCall).toBe("function");
  });

  it("does not export internal executable pipeline functions from public root", async () => {
    const root = await import("../src/index.ts");
    for (const internalName of ["INTERNAL_PATIENT_STATE_CAPABILITIES", "stateAtomExtract", "stateAtomEvidenceBind", "stateTemporalResolve", "stateConflictDetect", "uncertaintyBuild", "inferredStateGenerate", "runPatientStatePipeline"]) {
      expect(root).not.toHaveProperty(internalName);
    }
    expect(GetLockedPatientStateSnapshotParams.properties).not.toHaveProperty("view");
    expect(GetLockedPatientStateSnapshotParams.anyOf).toEqual([{ required: ["snapshot_id"] }, { required: ["patient_id"] }]);
  });

  it("keeps docs free of local planning paths", () => {
    const docs = fs.readdirSync("packages/gelato-pi-patient-state/docs")
      .map((file) => fs.readFileSync(path.join("packages/gelato-pi-patient-state/docs", file), "utf8"))
      .join("\n");
    expect(docs).not.toContain("/Users/tsy");
    expect(docs).not.toMatch(/raw EHR assets/i);
  });
});
