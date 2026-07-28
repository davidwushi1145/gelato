import type { AgentTool } from "@earendil-works/pi-agent-core";
import { resolveSemanticConfig, type SemanticAdapterEnv } from "../config.ts";
import { runSemanticCli, probeSemanticCli } from "../cli-runner.ts";
import { SemanticToolParams, type SemanticToolArgs } from "../schemas.ts";
import { finalizeDetails, makeSafeText, sha256Text } from "../redaction.ts";
import {
  assertConfiguredRoots,
  assertValidationCurrent,
  clearValidationToken,
  getLastValidationJson,
  isValidationResultPassing,
  labValidateArgs,
  medicationValidateArgs,
  recordValidationToken,
  syntheticValidateArgs,
} from "../validation-state.ts";
import { SEMANTIC_POLICY_ID, type ResolvedSemanticConfig, type SemanticCliRunner, type SemanticDomain, type SemanticToolDetails, type SemanticToolResult } from "../types.ts";

export interface ClinicalSemanticToolOptions {
  env?: SemanticAdapterEnv;
  cwd?: string;
  runCli?: SemanticCliRunner;
  probeCli?: (config: ResolvedSemanticConfig) => Promise<{ executableHash?: string; versionHash?: string }>;
}


function configForArgs(options: ClinicalSemanticToolOptions, _args: SemanticToolArgs): ResolvedSemanticConfig {
  return resolveSemanticConfig(options.env ?? process.env, options.cwd ?? process.cwd());
}

function makeResult(
  toolName: string,
  domain: SemanticDomain,
  status: SemanticToolDetails["status"],
  text: string,
  details: Omit<SemanticToolDetails, "policyId" | "toolName" | "domain" | "status" | "contentHash"> = {},
): SemanticToolResult {
  const safeText = makeSafeText(text);
  return {
    content: [{ type: "text", text: safeText }],
    details: finalizeDetails({ policyId: SEMANTIC_POLICY_ID, toolName, domain, status, ...details }, safeText),
  };
}

function countBooleans(json: unknown): Record<string, number> {
  const counts: Record<string, number> = { trueFlags: 0, falseFlags: 0, objects: 0, arrays: 0 };
  const stack = [json];
  while (stack.length) {
    const item = stack.pop();
    if (Array.isArray(item)) {
      counts.arrays++;
      stack.push(...item);
    } else if (item && typeof item === "object") {
      counts.objects++;
      for (const value of Object.values(item as Record<string, unknown>)) stack.push(value);
    } else if (item === true) counts.trueFlags++;
    else if (item === false) counts.falseFlags++;
  }
  return counts;
}

function runnerFor(options: ClinicalSemanticToolOptions, config: ResolvedSemanticConfig): SemanticCliRunner {
  return options.runCli ?? ((args, runOptions) => runSemanticCli(config, args, runOptions));
}

async function probeFor(options: ClinicalSemanticToolOptions, config: ResolvedSemanticConfig): Promise<{ executableHash?: string; versionHash?: string }> {
  return options.probeCli ? options.probeCli(config) : probeSemanticCli(config);
}

async function requireCurrentValidation(options: ClinicalSemanticToolOptions, config: ResolvedSemanticConfig) {
  // Freshness is a tool-execution invariant, not just a beforeToolCall hint:
  // every post-validation semantic tool must re-probe CLI identity and bind
  // current roots/manifest/artifact fingerprints before returning data.
  return assertValidationCurrent(config, await probeFor(options, config));
}

function failureDetails(kind: string, stderr: string): { reason: string; auditRefs?: string[] } {
  if (!stderr) return { reason: kind };
  return { reason: `${kind}; diagnostic hash recorded in auditRefs`, auditRefs: [`stderr:${sha256Text(stderr)}`] };
}

export function createClinicalSemanticTools(options: ClinicalSemanticToolOptions = {}): AgentTool<any>[] {
  const validate: AgentTool<typeof SemanticToolParams, SemanticToolDetails> = {
    name: "semantic_validate_release",
    label: "Validate clinical semantic release",
    description: "Validate the ClinicalSemanticReadLayer medication release and bind a fail-closed validation token to roots, CLI identity, manifest, and artifact hashes.",
    parameters: SemanticToolParams,
    executionMode: "sequential",
    execute: async (_toolCallId, args, signal) => {
      const config = configForArgs(options, args);
      clearValidationToken();
      assertConfiguredRoots(config);
      const cliIdentity = await probeFor(options, config);
      const result = await runnerFor(options, config)(medicationValidateArgs(config), { signal, timeoutMs: 120_000 });
      if (result.status !== 0 || !isValidationResultPassing(result.json)) {
        return makeResult("semantic_validate_release", "medication", "failed", "Clinical semantic medication release validation failed closed.", {
          cli: { ...cliIdentity, status: result.status },
          counts: countBooleans(result.json),
          ...failureDetails("release validation did not pass", result.stderr),
        });
      }
      const token = recordValidationToken(config, result.json, cliIdentity);
      return makeResult("semantic_validate_release", "medication", "passed", "Clinical semantic medication release validation passed. Semantic query tools are enabled for this exact validated root/CLI/artifact fingerprint.", {
        validationTokenDigest: token.digest,
        cli: { ...cliIdentity, status: result.status },
        artifactHashes: token.artifactHashes,
        counts: countBooleans(result.json),
        flags: { medicationAtcCap4ModelSafe: true, labCareunitStagingOnly: true, reportOnlyDomainsBlocked: true },
      });
    },
  };

  const staging: AgentTool<typeof SemanticToolParams, SemanticToolDetails> = {
    name: "semantic_get_staging_summary",
    label: "Clinical semantic staging summary",
    description: "Return a redacted Lab/Careunit staging-only preflight status summary after medication release validation.",
    parameters: SemanticToolParams,
    executionMode: "sequential",
    execute: async (_toolCallId, args, signal) => {
      const config = configForArgs(options, args);
      const token = await requireCurrentValidation(options, config);
      const result = await runnerFor(options, config)(labValidateArgs(config), { signal, timeoutMs: 120_000 });
      const status = result.status === 0 && isValidationResultPassing(result.json) ? "passed" : "failed";
      return makeResult("semantic_get_staging_summary", "lab-careunit", status, `Lab/Careunit preflight is ${status}; it remains staging/audit-only and is not model-facing.`, {
        validationTokenDigest: token.digest,
        cli: { status: result.status },
        counts: countBooleans(result.json),
        flags: { stagingOnly: true, modelFacing: false },
        ...(status === "failed" ? failureDetails("preflight validation did not pass", result.stderr) : {}),
      });
    },
  };

  const manifest: AgentTool<typeof SemanticToolParams, SemanticToolDetails> = {
    name: "semantic_audit_manifest_summary",
    label: "Clinical semantic manifest audit summary",
    description: "Summarize validated manifest/audit status using validation outputs only; does not browse arbitrary files.",
    parameters: SemanticToolParams,
    executionMode: "sequential",
    execute: async (_toolCallId, args) => {
      const config = configForArgs(options, args);
      const token = await requireCurrentValidation(options, config);
      const counts = countBooleans(getLastValidationJson());
      return makeResult("semantic_audit_manifest_summary", "manifest", "passed", "Validated manifest/audit state is available as hashes, counts, and policy flags only.", {
        validationTokenDigest: token.digest,
        artifactHashes: { ...(token.manifestHash ? { manifest: token.manifestHash } : {}), ...token.artifactHashes },
        counts,
        flags: { manifestFirst: true, arbitraryFileWalking: false },
      });
    },
  };

  const landmark: AgentTool<typeof SemanticToolParams, SemanticToolDetails> = {
    name: "semantic_get_landmark_agent_pack",
    label: "Clinical semantic landmark agent pack",
    description: "Validate the agent synthetic pack if available; returns only redacted status, not raw cases or sealed oracles.",
    parameters: SemanticToolParams,
    executionMode: "sequential",
    execute: async (_toolCallId, args, signal) => {
      const config = configForArgs(options, args);
      const token = await requireCurrentValidation(options, config);
      const result = await runnerFor(options, config)(syntheticValidateArgs(config), { signal, timeoutMs: 120_000 });
      if (result.status !== 0 || !isValidationResultPassing(result.json)) {
        return makeResult("semantic_get_landmark_agent_pack", "agent-pack", "unavailable", "Landmark agent pack query is unavailable until the package-owned Python endpoint validates the agent-visible pack. No raw pack content was exposed.", {
          validationTokenDigest: token.digest,
          cli: { status: result.status },
          counts: countBooleans(result.json),
          ...failureDetails("agent-synthetic validation endpoint unavailable or failed", result.stderr),
        });
      }
      return makeResult("semantic_get_landmark_agent_pack", "agent-pack", "passed", "Landmark agent pack validation passed. Only redacted status/counts are returned; raw cases and sealed oracles remain inaccessible.", {
        validationTokenDigest: token.digest,
        cli: { status: result.status },
        counts: countBooleans(result.json),
        flags: { rawPackContentExposed: false, sealedOracleAccess: false },
      });
    },
  };

  const features: AgentTool<typeof SemanticToolParams, SemanticToolDetails> = {
    name: "semantic_get_medication_atc_features",
    label: "Medication ATC feature query",
    description: "Fail-closed placeholder for medication ATC cap4 feature queries until a package-owned Python model-input reader/query endpoint is present.",
    parameters: SemanticToolParams,
    executionMode: "sequential",
    execute: async (_toolCallId, args) => {
      const config = configForArgs(options, args);
      const token = await requireCurrentValidation(options, config);
      return makeResult("semantic_get_medication_atc_features", "medication", "unavailable", "Medication ATC feature query endpoint is unavailable in the MVP adapter. The TypeScript adapter does not read parquet, DuckDB, SQL, or raw files.", {
        validationTokenDigest: token.digest,
        flags: { endpointBacked: false, typescriptParquetReader: false, failClosed: true },
        reason: "awaiting package-owned Python model-input query endpoint",
      });
    },
  };

  const reportOnly: AgentTool<typeof SemanticToolParams, SemanticToolDetails> = {
    name: "semantic_get_report_only_inventory",
    label: "Report-only clinical semantic inventory",
    description: "Return static policy inventory for report-only domains without exposing raw artifacts or model features.",
    parameters: SemanticToolParams,
    executionMode: "sequential",
    execute: async (_toolCallId, args) => {
      const config = configForArgs(options, args);
      const token = await requireCurrentValidation(options, config);
      return makeResult("semantic_get_report_only_inventory", "report-only", "passed", "Diagnosis, procedure, microbiology, unsupported, lab, and careunit domains are not authorized as model-facing features by this adapter.", {
        validationTokenDigest: token.digest,
        flags: {
          diagnosisReportOnly: true,
          procedureReportOnly: true,
          microbiologyReportOnly: true,
          unsupportedReportOnly: true,
          labCareunitStagingOnly: true,
          modelFeatureConversionAllowed: false,
        },
      });
    },
  };

  return [validate, staging, manifest, landmark, features, reportOnly];
}
