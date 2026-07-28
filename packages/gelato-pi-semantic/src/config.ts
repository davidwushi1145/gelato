import fs from "node:fs";
import path from "node:path";
import type { ResolvedSemanticConfig } from "./types.ts";

const DEFAULT_SEMANTIC_REL = "data/outputs/benchmark_top5_cancer_semantic_concepts_v1";
const DEFAULT_TOP5_REL = "data/outputs/benchmark_top5_cancer_types_v1";

const DEFAULT_ALLOWED_RELATIVE_FILES = [
  "README_medication_atc_model_facing_v1.md",
  "audits/medication_atc_feature_safety_audit_v1.json",
  "audits/lab_transfer_full_preflight_v1_validation.json",
];

export interface SemanticAdapterEnv {
  GELATO_SEMANTIC_CLI?: string;
  GELATO_SEMANTIC_CONFIG?: string;
  GELATO_SEMANTIC_BUNDLE_ROOT?: string;
  GELATO_SEMANTIC_ROOT?: string;
  GELATO_TOP5_ROOT?: string;
  /** @deprecated Use the corresponding GELATO_* variable. */
  ONCOLOOP_SEMANTIC_CLI?: string;
  /** @deprecated Use the corresponding GELATO_* variable. */
  ONCOLOOP_SEMANTIC_CONFIG?: string;
  /** @deprecated Use the corresponding GELATO_* variable. */
  ONCOLOOP_SEMANTIC_BUNDLE_ROOT?: string;
  /** @deprecated Use the corresponding GELATO_* variable. */
  ONCOLOOP_SEMANTIC_ROOT?: string;
  /** @deprecated Use the corresponding GELATO_* variable. */
  ONCOLOOP_TOP5_ROOT?: string;
}

interface ConfigFilePaths {
  semanticRoot?: string;
  top5Root?: string;
}

function canonicalMaybe(candidate: string, cwd: string): string {
  const resolved = path.resolve(cwd, candidate);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function parseConfigFile(configPath: string, cwd: string): ConfigFilePaths {
  const absolute = canonicalMaybe(configPath, cwd);
  if (!fs.existsSync(absolute)) return {};
  const raw = fs.readFileSync(absolute, "utf8");
  if (absolute.endsWith(".json")) {
    const parsed = JSON.parse(raw) as {
      paths?: { semantic_root?: string; top5_root?: string };
      semantic_root?: string;
      top5_root?: string;
      semanticRoot?: string;
      top5Root?: string;
    };
    return {
      semanticRoot: parsed.paths?.semantic_root ?? parsed.semantic_root ?? parsed.semanticRoot,
      top5Root: parsed.paths?.top5_root ?? parsed.top5_root ?? parsed.top5Root,
    };
  }
  const pathsBlock = raw.match(/\[paths\]([\s\S]*?)(?:\n\[|$)/)?.[1] ?? raw;
  const readString = (key: string) => pathsBlock.match(new RegExp(`^\\s*${key}\\s*=\\s*[\"']([^\"']+)[\"']`, "m"))?.[1];
  return { semanticRoot: readString("semantic_root"), top5Root: readString("top5_root") };
}

function resolveRelativeToBase(value: string | undefined, base: string | undefined, cwd: string): string | undefined {
  if (!value) return undefined;
  if (path.isAbsolute(value)) return canonicalMaybe(value, cwd);
  return canonicalMaybe(path.join(base ?? cwd, value), cwd);
}

function readGelatoEnv(env: SemanticAdapterEnv, suffix: "SEMANTIC_CLI" | "SEMANTIC_CONFIG" | "SEMANTIC_BUNDLE_ROOT" | "SEMANTIC_ROOT" | "TOP5_ROOT"): string | undefined {
  const current = env[`GELATO_${suffix}` as keyof SemanticAdapterEnv];
  if (current) return current;
  const legacyName = `ONCOLOOP_${suffix}` as keyof SemanticAdapterEnv;
  const legacy = env[legacyName];
  if (legacy) process.emitWarning(`${String(legacyName)} is deprecated; use GELATO_${suffix}.`, { code: "GELATO_LEGACY_ENV" });
  return legacy;
}

export function resolveSemanticConfig(
  env: SemanticAdapterEnv = process.env,
  cwd = process.cwd(),
): ResolvedSemanticConfig {
  const configuredPath = readGelatoEnv(env, "SEMANTIC_CONFIG");
  const configuredBundleRoot = readGelatoEnv(env, "SEMANTIC_BUNDLE_ROOT");
  const configuredSemanticRoot = readGelatoEnv(env, "SEMANTIC_ROOT");
  const configuredTop5Root = readGelatoEnv(env, "TOP5_ROOT");
  const configPath = configuredPath ? canonicalMaybe(configuredPath, cwd) : undefined;
  const bundleRoot = configuredBundleRoot ? canonicalMaybe(configuredBundleRoot, cwd) : undefined;
  const configPaths = configPath ? parseConfigFile(configPath, cwd) : {};
  const configBase = configPath ? path.dirname(configPath) : undefined;
  const semanticFromConfig = resolveRelativeToBase(configPaths.semanticRoot, bundleRoot ?? configBase, cwd);
  const top5FromConfig = resolveRelativeToBase(configPaths.top5Root, bundleRoot ?? configBase, cwd);
  const semanticRoot = configuredSemanticRoot
    ? canonicalMaybe(configuredSemanticRoot, cwd)
    : semanticFromConfig ?? (bundleRoot ? canonicalMaybe(path.join(bundleRoot, DEFAULT_SEMANTIC_REL), cwd) : undefined);
  const top5Root = configuredTop5Root
    ? canonicalMaybe(configuredTop5Root, cwd)
    : top5FromConfig ?? (bundleRoot ? canonicalMaybe(path.join(bundleRoot, DEFAULT_TOP5_REL), cwd) : undefined);
  return {
    cwd,
    cliExecutable: readGelatoEnv(env, "SEMANTIC_CLI") ?? "clinical-semantic-read-layer",
    configPath,
    bundleRoot,
    semanticRoot,
    top5Root,
    allowedFiles: DEFAULT_ALLOWED_RELATIVE_FILES.slice(),
  };
}
