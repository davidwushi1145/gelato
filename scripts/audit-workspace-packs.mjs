import { execFileSync } from "node:child_process";

const workspaces = [
  "@earendil-works/pi-ai",
  "@earendil-works/pi-agent-core",
  "@gelato/schemas",
  "@gelato/pi-semantic",
  "@gelato/pi-evidence",
  "@gelato/pi-patient-state",
  "@gelato/pi-knowledge-warehouse",
  "@gelato/pi-intervention-planner",
  "@gelato/pi-clinical-safety-review",
  "@gelato/pi-final-verifier",
  "@gelato/agent-core",
];
const denied = /(^|\/)(tests?|agent_tests|sealed_oracles|private_oracles|expected_outputs|internal-case-pack|doc\/plan)(\/|$)|\.parquet$/i;
const failures = [];

for (const workspace of workspaces) {
  try {
    const raw = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--workspace", workspace], {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const result = JSON.parse(raw)[0];
    const files = result?.files?.map((entry) => entry.path) ?? [];
    const blocked = files.filter((path) => denied.test(path));
    if (blocked.length > 0) failures.push(`${workspace}: denied pack entries: ${blocked.join(", ")}`);
    if (!files.includes("package.json")) failures.push(`${workspace}: package.json missing from dry-run pack`);
  } catch (error) {
    failures.push(`${workspace}: pack dry-run failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

if (failures.length > 0) {
  process.stderr.write(`${failures.join("\n")}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`Workspace pack audit passed for ${workspaces.length} workspaces.\n`);
}
