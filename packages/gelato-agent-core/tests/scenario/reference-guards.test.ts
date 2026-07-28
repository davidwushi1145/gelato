import { createRequire } from "node:module";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { withReferenceGuards } from "./reference-guards.js";

const require = createRequire(import.meta.url);

describe("active reference execution guards", () => {
  it("fails closed for fetch and node network/child-process paths", async () => {
    await withReferenceGuards("development", async (evidence) => {
      expect(() => fetch("https://example.invalid")).toThrow("reference_network_forbidden:fetch");
      const probes: Array<readonly [string, string]> = [
        ["node:http", "request"], ["node:http", "get"],
        ["node:https", "request"], ["node:https", "get"],
        ["node:net", "connect"], ["node:net", "createConnection"],
        ["node:tls", "connect"],
        ["node:dns", "lookup"], ["node:dns", "resolve"], ["node:dns", "resolve4"],
        ["node:dns", "resolve6"], ["node:dns", "resolveAny"],
        ["node:child_process", "exec"], ["node:child_process", "execFile"],
        ["node:child_process", "spawn"], ["node:child_process", "fork"],
      ];
      for (const [moduleName, method] of probes) {
        const target = require(moduleName) as Record<string, (...args: unknown[]) => unknown>;
        expect(() => target[method]!("reference-guard-probe.invalid"))
          .toThrow(`reference_network_forbidden:${moduleName}:${method}`);
      }
      const dnsPromises = (require("node:dns") as { promises: Record<string, (...args: unknown[]) => unknown> }).promises;
      for (const method of ["lookup", "resolve", "resolve4", "resolve6", "resolveAny"]) {
        expect(() => dnsPromises[method]!("reference-guard-probe.invalid"))
          .toThrow(`reference_network_forbidden:node:dns:promises.${method}`);
      }
      const net = require("node:net") as typeof import("node:net");
      const tls = require("node:tls") as typeof import("node:tls");
      expect(() => (net.Socket.prototype.connect as unknown as (...args: unknown[]) => unknown).call({}))
        .toThrow("reference_network_forbidden:node:net:Socket.connect");
      expect(() => (tls.TLSSocket.prototype.connect as unknown as (...args: unknown[]) => unknown).call({}))
        .toThrow("reference_network_forbidden:node:tls:TLSSocket.connect");
      expect(evidence.networkAttempts).toHaveLength(24);
    });
  });

  it("intercepts sealed-oracle file access before the filesystem returns data", async () => {
    const sealed = resolve(process.cwd(), "examples/synthetic/synthetic_case_pack_v1/sealed_oracles/synthetic_expected_outputs.jsonl");
    await withReferenceGuards("development", async () => {
      const fs = require("node:fs") as typeof import("node:fs");
      expect(() => fs.promises.readFile(sealed, "utf8")).toThrow("reference_file_forbidden:");
      expect(() => readFile(sealed, "utf8")).toThrow("reference_file_forbidden:");
    });
  });

});
