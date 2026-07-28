#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const packageRoot = path.resolve(__dirname, "..");
const pythonSourceRoot = path.join(packageRoot, "python", "clinical-semantic-read-layer");
const python = process.env.ONCOLOOP_SEMANTIC_PYTHON || process.env.PYTHON || "python3";

if (/\s/.test(python) || /[;&|<>`$]/.test(python)) {
  console.error("ONCOLOOP_SEMANTIC_PYTHON/PYTHON must be an executable path only, not flags or shell syntax.");
  process.exit(2);
}

const env = {
  ...process.env,
  PYTHONPATH: process.env.PYTHONPATH ? `${pythonSourceRoot}${path.delimiter}${process.env.PYTHONPATH}` : pythonSourceRoot,
};

const result = spawnSync(python, ["-m", "semantic_read_layer.cli", ...process.argv.slice(2)], {
  cwd: process.cwd(),
  env,
  stdio: "inherit",
  shell: false,
});

if (result.error) {
  console.error(`Failed to execute bundled clinical-semantic-read-layer Python CLI: ${result.error.message}`);
  process.exit(127);
}

process.exit(result.status ?? 1);
