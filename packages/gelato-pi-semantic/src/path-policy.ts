import path from "node:path";
import fs from "node:fs";
import type { ResolvedSemanticConfig } from "./types.ts";

const DENIED_SEGMENTS = new Set([
  "sealed_oracles",
  "mrconso.rrf",
  "hosp",
  "icu",
  "sli",
  "athena_unzip",
  "raw",
  "raw_roots",
  "mimiciii",
  "mimiciv",
  "mimic-iii",
  "mimic-iv",
]);

function canonical(candidate: string): string {
  const resolved = path.resolve(candidate);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export function pathSegments(candidate: string): string[] {
  return path.normalize(candidate).split(path.sep).filter(Boolean);
}

export function deniedPathSegments(candidate: string): string[] {
  return pathSegments(candidate).filter((segment) => DENIED_SEGMENTS.has(segment.toLowerCase()));
}

export function hasDeniedPathSegment(candidate: string): boolean {
  return deniedPathSegments(candidate).length > 0;
}

export function assertNoDeniedPathSegments(candidate: string, label = "clinical semantic path"): void {
  const denied = deniedPathSegments(candidate);
  if (denied.length > 0) {
    throw new Error(`Denied ${label} segment: ${denied.join(",")}`);
  }
}

function relativeInside(root: string, candidate: string): string | undefined {
  const rel = path.relative(root, candidate);
  if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) return rel;
  return undefined;
}

export function normalizeRelativeFile(file: string): string {
  return file.split(/[\\/]+/).filter(Boolean).join("/");
}

export function assertAllowedSemanticPath(candidate: string, config: ResolvedSemanticConfig): string {
  const absolute = canonical(candidate);
  assertNoDeniedPathSegments(absolute, "clinical semantic path");
  const roots = [config.semanticRoot, config.top5Root].filter((value): value is string => Boolean(value));
  for (const root of roots) {
    const rel = relativeInside(canonical(root), absolute);
    if (rel === undefined) continue;
    if (rel === "") return absolute;
    const normalized = normalizeRelativeFile(rel);
    if (config.allowedFiles.includes(normalized)) return absolute;
    throw new Error(`Clinical semantic path is not whitelisted: ${normalized}`);
  }
  throw new Error("Clinical semantic path is outside configured roots");
}

export function isAllowedAgentVisiblePath(candidate: string, config: ResolvedSemanticConfig): boolean {
  try {
    assertAllowedSemanticPath(candidate, config);
    return true;
  } catch {
    return false;
  }
}
