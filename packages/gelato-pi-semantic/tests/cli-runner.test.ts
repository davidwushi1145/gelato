import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { buildCommonCliArgs, hashFileIdentity, probeSemanticCli, resolveCliExecutable, runSemanticCli } from "../src/cli-runner.ts";
import type { ResolvedSemanticConfig } from "../src/types.ts";

function makeConfig(cliExecutable: string): ResolvedSemanticConfig {
  return { cwd: process.cwd(), cliExecutable, allowedFiles: [] };
}

describe("runSemanticCli", () => {
  it("uses argv arrays with shell false and parses JSON stdout", async () => {
    const calls: unknown[] = [];
    const spawnImpl = (cmd: string, args: readonly string[], options: Record<string, unknown>) => {
      calls.push({ cmd, args, options });
      const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; kill: () => boolean };
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => true;
      queueMicrotask(() => {
        child.stdout.end('{"passed":true}');
        child.stderr.end("");
        child.emit("close", 0);
      });
      return child;
    };
    const result = await runSemanticCli(makeConfig("clinical-semantic-read-layer"), ["medication", "validate-release"], { spawnImpl: spawnImpl as never });
    expect(result.json).toEqual({ passed: true });
    expect(calls[0]).toMatchObject({ args: ["medication", "validate-release"], options: { shell: false } });
    expect((calls[0] as { cmd: string }).cmd).toBe(resolveCliExecutable("clinical-semantic-read-layer"));
  });

  it("rejects executable overrides that contain flags", async () => {
    await expect(runSemanticCli(makeConfig("clinical-semantic-read-layer --bad"), [])).rejects.toThrow(/path only/);
  });
  it("requires --version or --help probe success", async () => {
    const calls: string[][] = [];
    const spawnImpl = (_cmd: string, args: readonly string[]) => {
      calls.push([...args]);
      const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; kill: () => boolean };
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => true;
      queueMicrotask(() => {
        child.stdout.end("");
        child.stderr.end("bad executable");
        child.emit("close", 2);
      });
      return child;
    };
    await expect(probeSemanticCli(makeConfig("fake-cli"), { spawnImpl: spawnImpl as never })).rejects.toThrow(/probe failed closed/);
    expect(calls).toEqual([["--version"], ["--help"]]);
  });

  it("resolves bare CLI names through PATH for executable identity", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "semantic-cli-"));
    const bin = path.join(dir, "clinical-semantic-read-layer");
    fs.writeFileSync(bin, "#!/bin/sh\necho ok\n");
    fs.chmodSync(bin, 0o755);
    const oldPath = process.env.PATH;
    process.env.PATH = `${dir}${path.delimiter}${oldPath ?? ""}`;
    try {
      expect(resolveCliExecutable("clinical-semantic-read-layer")).toBe(fs.realpathSync(bin));
      expect(hashFileIdentity("clinical-semantic-read-layer")).toBe(hashFileIdentity(bin));
    } finally {
      process.env.PATH = oldPath;
    }
  });

  it("rejects denied configured roots before building CLI args", () => {
    expect(() => buildCommonCliArgs({
      cwd: process.cwd(),
      cliExecutable: "fake-cli",
      semanticRoot: "/safe/sealed_oracles/semantic",
      top5Root: "/safe/top5",
      allowedFiles: [],
    })).toThrow(/Denied semanticRoot segment/);
  });

});
