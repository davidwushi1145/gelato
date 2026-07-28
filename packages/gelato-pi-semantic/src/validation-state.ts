import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { ResolvedSemanticConfig } from "./types.ts";
import { SEMANTIC_POLICY_ID } from "./types.ts";
import { buildCommonCliArgs, hashFileIdentity } from "./cli-runner.ts";
import { assertNoDeniedPathSegments } from "./path-policy.ts";

export interface ValidationToken {
  policyId: typeof SEMANTIC_POLICY_ID;
  semanticRoot?: string;
  top5Root?: string;
  cliExecutableHash: string;
  cliVersionHash: string;
  manifestHash: string;
  artifactHashes: Record<string, string>;
  releaseDecisionHash: string;
  digest: string;
}

let currentToken: ValidationToken | undefined;
let lastValidationJson: unknown;

const REQUIRED_SEMANTIC_ARTIFACTS = [
  "audits/medication_atc_feature_safety_audit_v1.json",
  "audits/medication_atc_release_integrity_audit_v1.json",
];

const OPTIONAL_SEMANTIC_ARTIFACTS = [
  "audits/lab_transfer_full_preflight_v1_validation.json",
  "examples/synthetic/synthetic_case_pack_v1/audits/synthetic_agent_pack_validation.json",
  "examples/synthetic/synthetic_case_pack_v1/audits/synthetic_agent_pack_feature_safety_audit.json",
];

const REQUIRED_TOP5_ARTIFACTS = [
  "top5_cancer_types_manifest.json",
  "top5_subset_audit.json",
];

const OPTIONAL_TOP5_ARTIFACTS = [
  "top5_cancer_types.json",
  "baseline_results_top5.json",
];

function sha256(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function hashFileIfExists(file: string): string | undefined {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return undefined;
  const h = createHash("sha256");
  h.update(fs.readFileSync(file));
  return `sha256:${h.digest("hex")}`;
}

function hashRequiredFile(root: string, rel: string, label: string): string {
  const digest = hashFileIfExists(path.join(root, rel));
  if (!digest) throw new Error(`Clinical semantic validation missing required ${label} fingerprint`);
  return digest;
}

function hashExactArtifacts(root: string, label: string, required: string[], optional: string[]): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const rel of required) hashes[`${label}:${rel}`] = hashRequiredFile(root, rel, label);
  for (const rel of optional) {
    const digest = hashFileIfExists(path.join(root, rel));
    if (digest) hashes[`${label}:${rel}`] = digest;
  }
  return hashes;
}

function hashKnownArtifacts(config: ResolvedSemanticConfig): Record<string, string> {
  assertConfiguredRoots(config);
  const semanticRoot = config.semanticRoot!;
  const top5Root = config.top5Root!;
  return {
    ...hashExactArtifacts(semanticRoot, "semantic", REQUIRED_SEMANTIC_ARTIFACTS, OPTIONAL_SEMANTIC_ARTIFACTS),
    ...hashExactArtifacts(top5Root, "top5", REQUIRED_TOP5_ARTIFACTS, OPTIONAL_TOP5_ARTIFACTS),
  };
}

function extractManifestHash(config: ResolvedSemanticConfig): string {
  const candidates = [
    config.semanticRoot && path.join(config.semanticRoot, "MANIFEST.sha256.jsonl"),
    config.bundleRoot && path.join(config.bundleRoot, "MANIFEST.sha256.jsonl"),
  ].filter((value): value is string => Boolean(value));
  for (const candidate of candidates) {
    const digest = hashFileIfExists(candidate);
    if (digest) return digest;
  }
  throw new Error("Clinical semantic validation missing required MANIFEST.sha256.jsonl fingerprint");
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => `${JSON.stringify(key)}:${stableStringify(child)}`).join(",")}}`;
}

export function assertConfiguredRoots(config: ResolvedSemanticConfig): void {
  if (!config.semanticRoot || !config.top5Root) {
    throw new Error("Clinical semantic validation requires configured semanticRoot and top5Root");
  }
  for (const [label, root] of [["semanticRoot", config.semanticRoot], ["top5Root", config.top5Root]] as const) {
    assertNoDeniedPathSegments(root, label);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw new Error(`Clinical semantic validation requires existing ${label}: ${root}`);
    }
  }
}

export function buildValidationToken(
  config: ResolvedSemanticConfig,
  cliIdentity: { executableHash?: string; versionHash?: string } = {},
  releaseJson: unknown = {},
): ValidationToken {
  assertConfiguredRoots(config);
  const tokenBody = {
    policyId: SEMANTIC_POLICY_ID as typeof SEMANTIC_POLICY_ID,
    semanticRoot: config.semanticRoot,
    top5Root: config.top5Root,
    cliExecutableHash: cliIdentity.executableHash ?? hashFileIdentity(config.cliExecutable),
    cliVersionHash: cliIdentity.versionHash ?? sha256(config.cliExecutable),
    manifestHash: extractManifestHash(config),
    artifactHashes: hashKnownArtifacts(config),
    releaseDecisionHash: sha256(stableStringify(releaseJson)),
  };
  return { ...tokenBody, digest: sha256(stableStringify(tokenBody)) };
}

export function recordValidationToken(
  config: ResolvedSemanticConfig,
  releaseJson: unknown,
  cliIdentity?: { executableHash?: string; versionHash?: string },
): ValidationToken {
  currentToken = buildValidationToken(config, cliIdentity, releaseJson);
  lastValidationJson = releaseJson;
  return currentToken;
}

export function getValidationToken(): ValidationToken | undefined {
  return currentToken;
}

export function getLastValidationJson(): unknown {
  return lastValidationJson;
}

export function clearValidationToken(): void {
  currentToken = undefined;
  lastValidationJson = undefined;
}

export function isValidationResultPassing(json: unknown): boolean {
  if (!json || typeof json !== "object") return false;
  const record = json as Record<string, unknown>;
  return record.passed === true || record.all_passed === true || record.release_status === "passed" || record.status === "passed";
}

export function assertValidationCurrent(
  config: ResolvedSemanticConfig,
  currentCliIdentity?: { executableHash?: string; versionHash?: string },
): ValidationToken {
  if (!currentToken) throw new Error("Clinical semantic validation token is absent; call semantic_validate_release first");
  const next = buildValidationToken(config, currentCliIdentity, lastValidationJson);
  if (next.digest !== currentToken.digest) throw new Error("Clinical semantic validation token is stale for current roots, CLI, manifest, artifacts, or executable identity");
  return currentToken;
}

export function medicationValidateArgs(config: ResolvedSemanticConfig): string[] {
  return ["medication", "validate-release", ...buildCommonCliArgs(config)];
}

export function labValidateArgs(config: ResolvedSemanticConfig): string[] {
  return ["lab-transfer", "validate-preflight", ...buildCommonCliArgs(config)];
}

export function syntheticValidateArgs(config: ResolvedSemanticConfig): string[] {
  return ["agent-synthetic", "validate", ...buildCommonCliArgs(config)];
}
