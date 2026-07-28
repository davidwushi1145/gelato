import type { AgentToolResult } from "@earendil-works/pi-agent-core";

export const SEMANTIC_POLICY_ID = "oncoloop-clinical-semantic-v1";

export type SemanticDomain = "medication" | "lab-careunit" | "agent-pack" | "report-only" | "manifest";
export type SemanticToolStatus = "passed" | "failed" | "blocked" | "unavailable";

export interface ResolvedSemanticConfig {
  cwd: string;
  cliExecutable: string;
  configPath?: string;
  bundleRoot?: string;
  semanticRoot?: string;
  top5Root?: string;
  allowedFiles: string[];
}

export interface CliRunResult<TJson = unknown> {
  argv: string[];
  executable: string;
  status: number;
  stdout: string;
  stderr: string;
  json?: TJson;
  timedOut?: boolean;
}

export interface SemanticCliRunner {
  (args: string[], options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<CliRunResult>;
}

export interface SemanticToolDetails {
  policyId: typeof SEMANTIC_POLICY_ID;
  toolName: string;
  domain: SemanticDomain;
  status: SemanticToolStatus;
  contentHash: string;
  validationTokenDigest?: string;
  cli?: {
    executableHash?: string;
    versionHash?: string;
    status?: number;
  };
  counts?: Record<string, number>;
  flags?: Record<string, boolean | string>;
  artifactHashes?: Record<string, string>;
  auditRefs?: string[];
  reason?: string;
}

export type SemanticToolResult = AgentToolResult<SemanticToolDetails>;
