import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertAllowedSemanticPath, hasDeniedPathSegment, isAllowedAgentVisiblePath } from "../src/path-policy.ts";
import { resolveSemanticConfig } from "../src/config.ts";

describe("clinical semantic path policy", () => {
  it("denies exact unsafe segments but not harmless substrings", () => {
    expect(hasDeniedPathSegment("/x/sealed_oracles/file.json")).toBe(true);
    expect(hasDeniedPathSegment("/x/hosp/file.json")).toBe(true);
    expect(hasDeniedPathSegment("/x/hospitality_notes/file.json")).toBe(false);
    expect(hasDeniedPathSegment("/x/discipline/file.json")).toBe(false);
    expect(hasDeniedPathSegment("/x/MRCONSO.RRF")).toBe(true);
  });

  it("allows only exact whitelisted files under configured roots", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "semantic-policy-"));
    const semanticRoot = path.join(dir, "semantic");
    fs.mkdirSync(path.join(semanticRoot, "audits"), { recursive: true });
    const allowed = path.join(semanticRoot, "audits", "medication_atc_feature_safety_audit_v1.json");
    const denied = path.join(semanticRoot, "audits", "other.json");
    fs.writeFileSync(allowed, "{}");
    fs.writeFileSync(denied, "{}");
    const config = resolveSemanticConfig({ ONCOLOOP_SEMANTIC_ROOT: semanticRoot, ONCOLOOP_TOP5_ROOT: path.join(dir, "top5") }, dir);
    expect(assertAllowedSemanticPath(allowed, config)).toBe(fs.realpathSync(allowed));
    expect(isAllowedAgentVisiblePath(denied, config)).toBe(false);
    expect(() => assertAllowedSemanticPath(path.join(semanticRoot, "sealed_oracles", "x.json"), config)).toThrow(/Denied/);
  });
});
