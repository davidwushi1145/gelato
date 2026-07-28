import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const PACKAGE_ROOT = "packages/gelato-pi-final-verifier";

export const EXPECTED_PACK_FILES = [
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

const EXPECTED_DIST_FILES = EXPECTED_PACK_FILES.filter((file) => file.startsWith("dist/"));
const denied = /(^|\/)(tests?|specs?|internal|stores|contracts)(\/|$)|(?:^|\/)\.?[^/]*(?:\.test|\.spec)\.[^/]+$/;
const broadDirectories = new Set(["dist", "src", "extensions", "skills", "prompts", "docs"]);

function walkFiles(root: string, relative = ""): string[] {
  const directory = path.join(root, relative);
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const child = path.posix.join(relative.replaceAll(path.sep, "/"), entry.name);
    return entry.isDirectory() ? walkFiles(root, child) : [child];
  });
}

function dryRunPackFiles(): string[] {
  const packed = spawnSync(
    "npm",
    ["pack", "--dry-run", "--json", "--ignore-scripts", "-w", "@gelato/pi-final-verifier"],
    { cwd: process.cwd(), encoding: "utf8", timeout: 120_000 },
  );
  expect(packed.status, packed.stderr || packed.stdout).toBe(0);
  const parsed: unknown = JSON.parse(packed.stdout);
  expect(Array.isArray(parsed)).toBe(true);
  const entries = parsed as Array<{ files?: Array<{ path?: unknown }> }>;
  return entries.flatMap((entry) => entry.files ?? []).map((file) => {
    expect(typeof file.path).toBe("string");
    return file.path as string;
  }).sort();
}

describe("P3 exact clean-build pack audit", () => {
  it("matches the canonical 47-file publish set exactly", () => {
    const actualPackedFiles = dryRunPackFiles();
    expect(actualPackedFiles).toEqual([...EXPECTED_PACK_FILES].sort());
    expect(actualPackedFiles).toHaveLength(47);
  }, 180_000);

  it("has no forbidden paths, maps, or non-runtime dist/src outputs", () => {
    const actualPackedFiles = dryRunPackFiles();
    expect(actualPackedFiles.filter((file) => denied.test(file))).toEqual([]);
    expect(actualPackedFiles.filter((file) => file.endsWith(".map"))).toEqual([]);
    expect(actualPackedFiles.filter((file) => file.startsWith("dist/src/") && !/\.(?:js|d\.ts)$/.test(file))).toEqual([]);
  }, 180_000);

  it("uses a per-file manifest and a clean-first build with no stale dist output", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8")) as { files: string[] };
    const rootPkg = JSON.parse(fs.readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
    expect(pkg.files).toEqual([...EXPECTED_PACK_FILES]);
    expect(pkg.files).toHaveLength(47);
    expect(pkg.files.filter((entry) => broadDirectories.has(entry.replace(/\/$/, "")))).toEqual([]);
    expect(rootPkg.scripts["build:final-verifier"]).toBe("npm run build:pi-agent && npm run build:schemas && npm run clean:final-verifier && tsgo -p packages/gelato-pi-final-verifier/tsconfig.build.json");
    expect(rootPkg.scripts["pack:audit:final-verifier"]).toBe("npm run build:final-verifier && vitest --run --config vitest.config.ts packages/gelato-pi-final-verifier/tests/pack-audit.test.ts");

    const actualDistFiles = walkFiles(path.join(PACKAGE_ROOT, "dist")).map((file) => `dist/${file}`).sort();
    expect(actualDistFiles).toEqual([...EXPECTED_DIST_FILES].sort());
  });
});
