import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SCHEMAS_SRC = "packages/gelato-schemas/src";

describe("regional feasibility schema ownership", () => {
  it("keeps schemas independent from target/host packages and target-owned digest domains", () => {
    const source = fs.readdirSync(SCHEMAS_SRC)
      .filter((file) => file.endsWith(".ts"))
      .map((file) => fs.readFileSync(path.join(SCHEMAS_SRC, file), "utf8"))
      .join("\n");
    const imports = source.split("\n").filter((line) => /^import .* from /.test(line)).join("\n");

    expect(imports).not.toMatch(/@oncoloop\/pi-clinical-safety-review/);
    expect(imports).not.toMatch(/@oncoloop\/agent-core/);
    expect(source).not.toContain("oncoloop.regional_feasibility.clinical_decision_projection");
    expect(source).not.toContain("oncoloop.regional_feasibility.applied_feedback_decisions");
    expect(source).not.toContain("oncoloop.regional_feasibility.context_absent");
  });
});
