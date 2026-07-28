import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { REFERENCE_STAGE_OUTPUT_SLOTS } from "../../src/runtime/reference-scenario-harness.js";

const root = process.cwd();

describe("strict reference harness repository contracts", () => {
  it("catalogs every F2 durable output slot exactly once", () => {
    const entries = Object.entries(REFERENCE_STAGE_OUTPUT_SLOTS)
      .flatMap(([stage, slots]) => slots.map((slot) => `${stage}:${slot.outputSlot}`));
    expect(entries).toHaveLength(32);
    expect(new Set(entries)).toHaveLength(entries.length);
    expect(REFERENCE_STAGE_OUTPUT_SLOTS.safety_reviewed.map((entry) => entry.outputSlot)).toEqual([
      "safety_feedback", "safety_review", "operation_0",
    ]);
    expect(REFERENCE_STAGE_OUTPUT_SLOTS.safety_reviewed.slice(0, 1).map((entry) => entry.outputSlot))
      .toEqual(["safety_feedback"]);
    expect(REFERENCE_STAGE_OUTPUT_SLOTS.safety_reviewed.slice(0, 2).map((entry) => entry.outputSlot))
      .toEqual(["safety_feedback", "safety_review"]);
    expect(REFERENCE_STAGE_OUTPUT_SLOTS.terminal_package_built.map((entry) => entry.outputSlot)).toEqual([
      "terminal_package", "operation_0",
    ]);
  });

  it("keeps scenario evidence repository-backed rather than profile-fabricated", async () => {
    const runner = await readFile(resolve(root, "packages/gelato-agent-core/tests/scenario/scenario-runner.ts"), "utf8");
    expect(runner).toContain("executeReferenceScenario");
    expect(runner).not.toContain("TrustedProfile");
    expect(runner).not.toMatch(/calls\s*:\s*Object\.freeze\s*\(\s*\[/);
    expect(runner).not.toMatch(/events\s*:\s*Object\.freeze\s*\(\s*\[/);
    expect(runner).not.toContain('manifest.name === "guideline_conflict"');

    const harness = await readFile(resolve(root, "packages/gelato-agent-core/src/runtime/reference-scenario-harness.ts"), "utf8");
    expect(harness).toContain("runtime.tools.require(context.operation).execute");
    expect(harness).not.toContain("function terminalKind(");
    expect(harness).not.toContain("function technicalInjection(");
    expect(harness).not.toContain("input.name");
    expect(harness).not.toContain("manifestDigest");
    expect(harness).not.toContain("expectedTerminal");
    expect(harness).toContain("referenceExecutionInputDigest");
    expect(harness).toContain("boundReferenceExecutionInputDigest");
    expect(harness).toContain("caseStore.assertBoundRelease");
    expect(harness).toContain("createArtifactBackedSnapshotStageHandler");
    expect(harness).toContain("validateRecoveredLineage");
    expect(harness).toContain("evaluateTerminalLineage");
    expect(harness).not.toContain('context.operation === "host.persist_and_evaluate") {\n      packageResult = { details: { status: "passed" } }');
    for (const forbidden of [
      "fixtureClinicalSignals",
      "deriveClinicalDisposition",
      "referenceFixtureTools",
      "privateToolOverrides",
      "planner_conflict_marker",
      "planner_conflict_reason",
      "clinical_disposition",
      "fixture_signals",
    ]) expect(harness).not.toContain(forbidden);

    const publicIndex = await readFile(resolve(root, "packages/gelato-agent-core/src/index.ts"), "utf8");
    expect(publicIndex).not.toContain("reference-scenario-harness");

    const compositionRoot = await readFile(resolve(root, "packages/gelato-agent-core/src/runtime/composition-root.ts"), "utf8");
    expect(compositionRoot).not.toContain("privateToolOverrides");
    expect(compositionRoot).not.toMatch(/overrides\.get\(tool\.name\)/);
    expect(compositionRoot).toContain("runtimeToolRegistry(productionTools");
  });

  it("pins the seven public CI jobs and their executable commands", async () => {
    const workflow = await readFile(resolve(root, ".github/workflows/ci.yml"), "utf8");
    const jobSection = workflow.slice(workflow.indexOf("\njobs:\n") + "\njobs:\n".length);
    const jobs = [...jobSection.matchAll(/^  ([a-z][a-z0-9-]*):\n(?= {4})/gm)].map((match) => match[1]);
    expect(jobs).toEqual([
      "behavior-lock",
      "agent-core-unit-contract",
      "agent-core-postgres",
      "agent-core-e2e",
      "agent-core-recovery",
      "root-verify",
      "build-and-test",
    ]);
    for (const command of [
      "npm run test:behavior-lock",
      "npm run test:agent-core:unit-contract",
      "npm run test:agent-core:postgres",
      "npm run test:agent-core:e2e:reference",
      "npm run test:agent-core:recovery:full",
      "npm run verify:public",
    ]) expect(workflow).toContain(`- run: ${command}`);
    expect(workflow).toContain("Require all CI jobs to pass");
  });
});
