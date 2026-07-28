import { createRequire, syncBuiltinESMExports } from "node:module";

const require = createRequire(import.meta.url);

export type ReferenceGuardMode = "development" | "final_acceptance";

export interface ReferenceGuardEvidence {
  readonly networkAttempts: readonly string[];
  readonly forbiddenFileAttempts: readonly string[];
}

type Restore = () => void;

function intercepted(label: string, attempts: string[]): never {
  attempts.push(label);
  throw new Error(`reference_network_forbidden:${label}`);
}

function replace(target: Record<string, unknown>, key: string, value: unknown, restores: Restore[]): void {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (descriptor === undefined || descriptor.writable === true || descriptor.set !== undefined) {
    const previous = target[key];
    target[key] = value;
    restores.push(() => { target[key] = previous; });
    return;
  }
  if (descriptor.configurable !== true) return;
  Object.defineProperty(target, key, { ...descriptor, value });
  restores.push(() => { Object.defineProperty(target, key, descriptor); });
}

function pathText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof URL) return value.pathname;
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  return "";
}

function forbiddenPath(value: unknown): boolean {
  return /(?:^|[\\/])sealed_oracles(?:[\\/]|$)/i.test(pathText(value));
}

export async function withReferenceGuards<T>(
  mode: ReferenceGuardMode,
  operation: (evidence: ReferenceGuardEvidence) => Promise<T> | T,
): Promise<T> {
  const networkAttempts: string[] = [];
  const forbiddenFileAttempts: string[] = [];
  const evidence = Object.freeze({ networkAttempts, forbiddenFileAttempts });
  const restores: Restore[] = [];
  const blocker = (label: string) => (..._args: unknown[]) => intercepted(label, networkAttempts);

  const previousFetch = globalThis.fetch;
  globalThis.fetch = blocker("fetch") as typeof fetch;
  restores.push(() => { globalThis.fetch = previousFetch; });

  const modules: Array<[string, readonly string[]]> = [
    ["node:http", ["request", "get"]],
    ["node:https", ["request", "get"]],
    ["node:net", ["connect", "createConnection"]],
    ["node:tls", ["connect"]],
    ["node:dns", ["lookup", "resolve", "resolve4", "resolve6", "resolveAny"]],
    ["node:child_process", ["exec", "execFile", "spawn", "fork"]],
  ];
  for (const [moduleName, keys] of modules) {
    const target = require(moduleName) as Record<string, unknown>;
    for (const key of keys) replace(target, key, blocker(`${moduleName}:${key}`), restores);
    if (moduleName === "node:dns") {
      const promises = (target.promises ?? {}) as Record<string, unknown>;
      for (const key of keys) replace(promises, key, blocker(`${moduleName}:promises.${key}`), restores);
    }
  }
  const net = require("node:net") as { Socket: { prototype: Record<string, unknown> } };
  const tls = require("node:tls") as { TLSSocket: { prototype: Record<string, unknown> } };
  replace(net.Socket.prototype, "connect", blocker("node:net:Socket.connect"), restores);
  replace(tls.TLSSocket.prototype, "connect", blocker("node:tls:TLSSocket.connect"), restores);

  const fs = require("node:fs") as Record<string, unknown>;
  const fsPromises = fs.promises as Record<string, unknown>;
  const fileMethods = ["readFile", "open", "access", "stat", "lstat", "realpath", "readdir", "opendir"];
  const wrapFile = (target: Record<string, unknown>, key: string): void => {
    const original = target[key];
    if (typeof original !== "function") return;
    replace(target, key, function guardedFile(this: unknown, first: unknown, ...rest: unknown[]) {
      if (forbiddenPath(first)) {
        const path = pathText(first);
        forbiddenFileAttempts.push(path);
        throw new Error(`reference_file_forbidden:${path}`);
      }
      return original.call(this, first, ...rest);
    }, restores);
  };
  for (const key of fileMethods) {
    wrapFile(fsPromises, key);
    wrapFile(fs, key);
    wrapFile(fs, `${key}Sync`);
  }
  wrapFile(fs, "createReadStream");
  syncBuiltinESMExports();

  try {
    return await operation(evidence);
  } finally {
    for (const restore of restores.reverse()) restore();
    syncBuiltinESMExports();
    if (mode === "development" && forbiddenFileAttempts.length > 0) {
      // The attempted access already failed; retain the branch to make mode use explicit.
    }
  }
}
