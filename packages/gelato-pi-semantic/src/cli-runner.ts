import { createHash } from "node:crypto";
import fs from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { CliRunResult, ResolvedSemanticConfig } from "./types.ts";
import { assertNoDeniedPathSegments } from "./path-policy.ts";

export interface RunCliOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  spawnImpl?: typeof spawn;
}

export function hashFileIdentity(candidate: string): string {
  const h = createHash("sha256");
  let identity = candidate;
  try {
    identity = resolveCliExecutable(candidate);
  } catch {
    identity = candidate;
  }
  try {
    const stat = fs.statSync(identity);
    h.update(`${identity}:${stat.size}:${stat.mtimeMs}`);
    if (stat.isFile() && stat.size <= 1024 * 1024) h.update(fs.readFileSync(identity));
  } catch {
    h.update(identity);
  }
  return `sha256:${h.digest("hex")}`;
}

export function resolveCliExecutable(executable: string): string {
  if (executable.trim() !== executable || executable.length === 0) throw new Error("Invalid semantic CLI executable");
  if (/\s/.test(executable)) throw new Error("GELATO_SEMANTIC_CLI must be an executable path only, not flags");
  if (/[;&|<>`$]/.test(executable)) throw new Error("GELATO_SEMANTIC_CLI contains shell metacharacters");
  const hasPathSeparator = executable.includes(path.sep) || (path.sep === "/" && executable.includes("\\"));
  const candidates = hasPathSeparator
    ? [path.resolve(executable)]
    : (process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, executable));
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return fs.realpathSync(candidate);
    } catch {
      if (os.platform() === "win32") {
        for (const ext of [".exe", ".cmd", ".bat"]) {
          try {
            fs.accessSync(`${candidate}${ext}`, fs.constants.X_OK);
            return fs.realpathSync(`${candidate}${ext}`);
          } catch {
            // keep searching PATH
          }
        }
      }
    }
  }
  if (hasPathSeparator) throw new Error("Clinical semantic CLI executable does not exist or is not executable");
  return executable;
}

export function buildCommonCliArgs(config: ResolvedSemanticConfig): string[] {
  const args: string[] = [];
  if (config.configPath) args.push("--config", config.configPath);
  if (config.semanticRoot) {
    assertNoDeniedPathSegments(config.semanticRoot, "semanticRoot");
    args.push("--semantic-root", config.semanticRoot);
  }
  if (config.top5Root) {
    assertNoDeniedPathSegments(config.top5Root, "top5Root");
    args.push("--top5-root", config.top5Root);
  }
  return args;
}

export async function runSemanticCli(
  config: ResolvedSemanticConfig,
  args: string[],
  options: RunCliOptions = {},
): Promise<CliRunResult> {
  const executable = resolveCliExecutable(config.cliExecutable);
  const spawnImpl = options.spawnImpl ?? spawn;
  const timeoutMs = options.timeoutMs ?? 30_000;
  return await new Promise<CliRunResult>((resolve) => {
    const child = spawnImpl(executable, args, {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env },
    }) as ChildProcess;
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (status: number, timedOut = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let json: unknown;
      try {
        json = stdout.trim() ? JSON.parse(stdout) : undefined;
      } catch {
        json = undefined;
      }
      resolve({ executable, argv: args.slice(), status, stdout, stderr, json, timedOut });
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => (stdout += chunk));
    child.stderr?.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => {
      stderr += error instanceof Error ? error.message : String(error);
      finish(127);
    });
    child.on("close", (code) => finish(code ?? 1));
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish(124, true);
    }, timeoutMs);
    options.signal?.addEventListener("abort", () => {
      child.kill("SIGTERM");
      finish(130);
    }, { once: true });
  });
}

export async function probeSemanticCli(config: ResolvedSemanticConfig, options: RunCliOptions = {}): Promise<{ versionHash: string; executableHash: string }> {
  const executableHash = hashFileIdentity(config.cliExecutable);
  const timeoutMs = Math.min(options.timeoutMs ?? 5000, 5000);
  const version = await runSemanticCli(config, ["--version"], { ...options, timeoutMs });
  const passedProbe = version.status === 0 ? version : await runSemanticCli(config, ["--help"], { ...options, timeoutMs });
  if (passedProbe.status !== 0) {
    throw new Error("Clinical semantic CLI probe failed closed; executable must pass --version or --help");
  }
  const probeText = passedProbe.stdout || passedProbe.stderr || String(passedProbe.status);
  return { executableHash, versionHash: `sha256:${createHash("sha256").update(probeText).digest("hex")}` };
}
