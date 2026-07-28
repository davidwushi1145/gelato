import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, extname, join, relative, resolve } from "node:path";

const root = resolve(process.cwd());
const ignoredDirectories = new Set([".git", "node_modules", "dist", "coverage", ".cache", ".omx", ".omc", "__pycache__", ".venv"]);
const forbiddenPrefixes = [
  "agent_tests/",
  "scripts/internal-case-pack/",
  "doc/plan/",
  "doc/WeKnora-docs/",
];
const forbiddenExtensions = new Set([".parquet", ".arrow", ".feather", ".sqlite", ".db", ".duckdb", ".pdf", ".zip", ".tar", ".gz"]);
const approvedBinaryDigests = new Map([
  ["pi-ai/test/data/red-circle.png", "8a0661c7398b69a4051a47733b6ed5540b23549f2245ba2d608fd9d050b7e919"],
]);
const forbiddenPathSegments = /(^|\/)(?:sealed_oracles|private_oracles|expected_outputs)(?:\/|$)/i;
const forbiddenText = [
  ["private Notion workspace link", /https:\/\/app\.notion\.com\/p\//i],
  ["private Notion workspace link", /https:\/\/(?:www\.)?notion\.so\/[0-9a-f]{20,}/i],
  ["internal mounted-volume path", /\/Volumes\/OS\//],
  ["OpenAI-style secret", /\bsk-[A-Za-z0-9_-]{20,}\b/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{20,}\b/],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["Tavily API key", /\btvly-[A-Za-z0-9_-]{20,}\b/],
  ["private key material", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
];
const requiredFiles = [
  "README.md",
  "README.zh-CN.md",
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "SECURITY.md",
  "CONTRIBUTING.md",
  "CODE_OF_CONDUCT.md",
  "SUPPORT.md",
  "CHANGELOG.md",
  "CITATION.cff",
  "docs/README.md",
  "docs/getting-started.md",
  "docs/architecture.md",
  "docs/packages.md",
  "docs/safety.md",
  "docs/data-governance.md",
  "docs/limitations.md",
  "docs/migration.md",
  "docs/integrations/weknora.md",
  "docs/research-methodology.md",
  "docs/release-checklist.md",
  "examples/synthetic/synthetic_case_pack_v1/agent_visible_cases.jsonl",
];

async function walk(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && ignoredDirectories.has(entry.name)) continue;
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(absolute));
    else if (entry.isFile()) files.push(absolute);
  }
  return files;
}

const files = await walk(root);
const paths = new Set(files.map((file) => relative(root, file).replaceAll("\\", "/")));
const failures = [];
for (const required of requiredFiles) if (!paths.has(required)) failures.push(`missing required public file: ${required}`);

for (const path of paths) {
  if (forbiddenPrefixes.some((prefix) => path.startsWith(prefix))) failures.push(`forbidden path: ${path}`);
  if (forbiddenPathSegments.test(path)) failures.push(`forbidden sensitive artifact path: ${path}`);
  if (forbiddenExtensions.has(extname(path).toLowerCase())) failures.push(`forbidden binary data file: ${path}`);
  const info = await stat(join(root, path));
  if (info.size > 2_000_000) continue;
  const bytes = await readFile(join(root, path));
  if (bytes.includes(0)) {
    const approvedDigest = approvedBinaryDigests.get(path);
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (approvedDigest !== digest) failures.push(`unapproved binary or binary metadata: ${path}`);
    continue;
  }
  const text = bytes.toString("utf8");
  for (const [label, pattern] of forbiddenText) if (pattern.test(text)) failures.push(`${label}: ${path}`);
  if (path.endsWith(".md")) {
    for (const match of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const target = match[1].trim().replace(/^<|>$/g, "").split("#", 1)[0];
      if (!target || target === "link" || /^(?:https?:|mailto:)/i.test(target)) continue;
      const resolvedTarget = relative(root, resolve(root, dirname(path), decodeURIComponent(target))).replaceAll("\\", "/");
      if (!paths.has(resolvedTarget)) failures.push(`broken local Markdown link: ${path} -> ${target}`);
    }
  }
}

const casesPath = join(root, "examples/synthetic/synthetic_case_pack_v1/agent_visible_cases.jsonl");
if (paths.has(relative(root, casesPath))) {
  const bytes = await readFile(casesPath);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const manifest = JSON.parse(await readFile(join(root, "examples/synthetic/synthetic_case_pack_v1/audits/synthetic_agent_pack_manifest.json"), "utf8"));
  const declared = manifest.output_artifacts?.agent_visible_cases;
  if (declared?.sha256 !== digest || declared?.size_bytes !== bytes.byteLength) failures.push("synthetic case-pack manifest fingerprint mismatch");
  const rows = bytes.toString("utf8").trim().split("\n").map(JSON.parse);
  if (rows.length !== 2 || rows.some((row) => !String(row.case_id).startsWith("synthetic_case_"))) failures.push("synthetic demo must contain exactly two clearly synthetic cases");
  if (rows.some((row) => Object.hasOwn(row, "split") || Object.hasOwn(row, "split_label"))) failures.push("synthetic demo cases must not contain cohort split labels");
}

if (failures.length > 0) {
  process.stderr.write(`${failures.join("\n")}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`Public release audit passed for ${paths.size} files.\n`);
}
