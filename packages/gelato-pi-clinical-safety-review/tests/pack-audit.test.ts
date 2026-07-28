import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const PACKAGE_NAME = "@gelato/pi-clinical-safety-review";
const PACKAGE_ROOT = "packages/gelato-pi-clinical-safety-review";

const REQUIRED_FILES = [
  "README.md",
  "package.json",
  "dist/src/index.js",
  "dist/src/index.d.ts",
  "dist/extensions/gelato-clinical-safety-review.js",
  "dist/extensions/gelato-clinical-safety-review.d.ts",
  "extensions/gelato-clinical-safety-review.ts",
  "docs/p0-contract.md",
  "docs/pack-audit.md",
  "docs/tools/site-check.md",
  "prompts/safety-review-render.md",
  "skills/gelato-clinical-safety-review/SKILL.md",
] as const;

const FORBIDDEN_PATH_PATTERNS = [
  {
    label: "test or spec material",
    pattern: /(^|\/)(?:tests?|specs?)(\/|$)|(?:^|\/)[^/]*\.(?:test|spec)\.[^/]+$/i,
  },
  {
    label: "OMX/OMC state",
    pattern: /(^|\/)\.(?:omx|omc)(\/|$)/i,
  },
  {
    label: "temporary output",
    pattern: /(^|\/)(?:tmp|temp)(\/|$)/i,
  },
  {
    label: "raw guideline/source artifact directory",
    pattern: /(^|\/)(?:raw|data|datasets?|artifacts?|corpus|corpora|source-data|guideline-data|governed-claims?|site-snapshots?)(\/|$)/i,
  },
  {
    label: "PHI/PII or site-operational data directory",
    pattern: /(^|\/)(?:phi|pii|patient-data|patient-records?|case-data|clinical-data|site-operational-data|site-inventory|formulary-data|payer-data)(\/|$)/i,
  },
  {
    label: "raw data artifact format",
    pattern: /\.(?:csv|tsv|jsonl|ndjson|parquet|avro|sqlite3?|db|dump|sql|fhir|hl7)$/i,
  },
  {
    label: "credential or secret material",
    pattern: /(^|\/)\.env(?:\.|$)|\.(?:pem|key|p12|pfx)$/i,
  },
] as const;

interface PackFileEntry {
  readonly path?: unknown;
}

interface PackResultEntry {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly files?: unknown;
}

function dryRunPack(): { readonly metadata: PackResultEntry; readonly files: readonly string[] } {
  const packed = spawnSync(
    "npm",
    ["pack", "--dry-run", "--json", "--ignore-scripts", "-w", PACKAGE_NAME],
    { cwd: process.cwd(), encoding: "utf8", timeout: 120_000 },
  );
  expect(packed.status, packed.stderr || packed.stdout).toBe(0);

  const parsed: unknown = JSON.parse(packed.stdout);
  expect(Array.isArray(parsed)).toBe(true);
  expect(parsed).toHaveLength(1);
  const metadata = (parsed as PackResultEntry[])[0]!;
  expect(Array.isArray(metadata.files)).toBe(true);

  const files = (metadata.files as PackFileEntry[]).map((entry) => {
    expect(typeof entry.path).toBe("string");
    const packedPath = entry.path as string;
    expect(packedPath).not.toMatch(/^\/|\\|(^|\/)\.\.(\/|$)/);
    return packedPath;
  }).sort();
  expect(new Set(files).size).toBe(files.length);
  return { metadata, files };
}

describe("clinical-safety-review npm pack audit", () => {
  it("is preceded by an explicit clean-checkout build in the behavior lock", () => {
    const rootPkg = JSON.parse(fs.readFileSync("package.json", "utf8")) as { readonly scripts: Readonly<Record<string, string>> };
    const behaviorLock = rootPkg.scripts["test:behavior-lock"] ?? "";
    const buildIndex = behaviorLock.indexOf("npm run build:clinical-safety-review");
    const testIndex = behaviorLock.indexOf("npm run test:clinical-safety-review");
    expect(buildIndex).toBeGreaterThanOrEqual(0);
    expect(testIndex).toBeGreaterThan(buildIndex);
  });

  it("ships the required runtime, declarations, documentation, and Pi resources", () => {
    const { metadata, files } = dryRunPack();
    const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8")) as {
      readonly name: string;
      readonly version: string;
      readonly main: string;
      readonly types: string;
      readonly pi: {
        readonly extensions: readonly string[];
        readonly skills: readonly string[];
        readonly prompts: readonly string[];
      };
    };

    expect(metadata.name).toBe(pkg.name);
    expect(metadata.version).toBe(pkg.version);
    expect(pkg.name).toBe(PACKAGE_NAME);
    expect(files).toEqual(expect.arrayContaining([...REQUIRED_FILES]));
    expect(files).toContain(pkg.main.replace(/^\.\//, ""));
    expect(files).toContain(pkg.types.replace(/^\.\//, ""));

    for (const resourceDirectory of [...pkg.pi.extensions, ...pkg.pi.skills, ...pkg.pi.prompts]) {
      const prefix = `${resourceDirectory.replace(/^\.\//, "").replace(/\/$/, "")}/`;
      expect(files.some((file) => file.startsWith(prefix)), `missing packed Pi resource directory ${prefix}`).toBe(true);
    }
    expect(files.some((file) => file.startsWith("docs/adr/") && file.endsWith(".md"))).toBe(true);
  }, 180_000);

  it("excludes tests, workflow state, raw data, PHI/PII, and site-operational artifacts", () => {
    const { files } = dryRunPack();
    for (const { label, pattern } of FORBIDDEN_PATH_PATTERNS) {
      expect(files.filter((file) => pattern.test(file)), label).toEqual([]);
    }
    expect(files.filter((file) => file.endsWith(".json") && file !== "package.json"), "unexpected JSON/data artifact").toEqual([]);
  }, 180_000);
});
