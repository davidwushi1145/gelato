import { resolveKnowledgeWarehouseToolName } from "@gelato/schemas";
import { DeepxivClient } from "./deepxiv-client.ts";
import { CrossRefRetractionClient } from "./crossref-client.ts";
import { TavilyClient } from "./tavily-client.ts";
import type { WeKnoraTransport } from "./weknora-client.ts";
import { readGelatoEnv } from "./env.ts";

export type LiveBackendResolution =
  | { kind: "literature"; client: DeepxivClient }
  | { kind: "retraction"; client: CrossRefRetractionClient }
  | { kind: "web_context"; client: TavilyClient }
  | { kind: "unavailable" }
  | { kind: "fixture" };

interface LiveBackendSpec {
  /** The per-tool backend_profile value that opts into the live provider. */
  liveProfile: string;
  /** Build the live resolution if required env is present; otherwise return undefined. */
  build: (env: NodeJS.ProcessEnv, referenceDate?: Date, transport?: WeKnoraTransport) => LiveBackendResolution | undefined;
}

// Single auditable profile → provider map for all live-capable tools.
const LIVE_BACKEND_SPECS: Record<string, LiveBackendSpec> = {
  literature_search: {
    liveProfile: "deepxiv_controlled",
    // Hosts are env-only (no in-source default); the live provider needs both base URL and Bearer token.
    build: (env, referenceDate, transport) => {
      const baseUrl = readGelatoEnv(env, "GELATO_DEEPXIV_BASE_URL", "ONCOLOOP_DEEPXIV_BASE_URL");
      const token = readGelatoEnv(env, "GELATO_DEEPXIV_TOKEN", "ONCOLOOP_DEEPXIV_TOKEN");
      if (!baseUrl || !token) return undefined;
      return {
        kind: "literature",
        client: new DeepxivClient({
          baseUrl,
          token,
          timeoutMs: Number(readGelatoEnv(env, "GELATO_DEEPXIV_TIMEOUT_MS", "ONCOLOOP_DEEPXIV_TIMEOUT_MS")) || undefined,
          allowAmbientEnv: false,
          referenceDate,
          ...(transport ? { transport } : {}),
        }),
      };
    },
  },
  retraction_check: {
    liveProfile: "crossref_controlled",
    // CrossRef is keyless; the required env is the env-only CrossRef base URL.
    build: (env, _referenceDate, transport) => {
      const baseUrl = readGelatoEnv(env, "GELATO_CROSSREF_BASE_URL", "ONCOLOOP_CROSSREF_BASE_URL");
      if (!baseUrl) return undefined;
      return {
        kind: "retraction",
        client: new CrossRefRetractionClient({
          baseUrl,
          pubmedBaseUrl: readGelatoEnv(env, "GELATO_PUBMED_BASE_URL", "ONCOLOOP_PUBMED_BASE_URL"),
          mailto: readGelatoEnv(env, "GELATO_CROSSREF_MAILTO", "ONCOLOOP_CROSSREF_MAILTO"),
          pubmedApiKey: readGelatoEnv(env, "GELATO_PUBMED_API_KEY", "ONCOLOOP_PUBMED_API_KEY"),
          timeoutMs: Number(readGelatoEnv(env, "GELATO_CROSSREF_TIMEOUT_MS", "ONCOLOOP_CROSSREF_TIMEOUT_MS")) || undefined,
          allowAmbientEnv: false,
          ...(transport ? { transport } : {}),
        }),
      };
    },
  },
  web_context_search: {
    liveProfile: "tavily_controlled",
    // Hosts are env-only (no in-source default); the live provider needs both base URL and API key.
    build: (env, _referenceDate, transport) => {
      const baseUrl = readGelatoEnv(env, "GELATO_TAVILY_BASE_URL", "ONCOLOOP_TAVILY_BASE_URL");
      const apiKey = readGelatoEnv(env, "GELATO_TAVILY_API_KEY", "ONCOLOOP_TAVILY_API_KEY");
      if (!baseUrl || !apiKey) return undefined;
      return {
        kind: "web_context",
        client: new TavilyClient({
          baseUrl,
          apiKey,
          allowlist: readGelatoEnv(env, "GELATO_KW_WEB_CONTEXT_ALLOWLIST", "ONCOLOOP_KW_WEB_CONTEXT_ALLOWLIST"),
          timeoutMs: Number(readGelatoEnv(env, "GELATO_TAVILY_TIMEOUT_MS", "ONCOLOOP_TAVILY_TIMEOUT_MS")) || undefined,
          allowAmbientEnv: false,
          ...(transport ? { transport } : {}),
        }),
      };
    },
  },
};

// Normalize every valid tool-name form to the bare action key used by LIVE_BACKEND_SPECS:
// the runtime name (`pi_knowledge_warehouse.literature_search`), the canonical alias
// (`gelato_kw_literature_search`), legacy aliases, and the bare action all map to `literature_search`.
function actionKey(toolName: string): string {
  const registered = resolveKnowledgeWarehouseToolName(toolName);
  if (registered) return registered.action;
  return toolName.includes(".") ? toolName.slice(toolName.lastIndexOf(".") + 1) : toolName;
}

// Profiles that explicitly select fixture behavior for every tool.
const FIXTURE_PROFILES = new Set([undefined, "fixture_local", "test_controlled"]);

/**
 * Centralizes the per-tool live-profile → provider decision.
 * - Returns the matching live client when the tool's live profile is selected AND required env is present.
 * - Returns `{ kind: "unavailable" }` when the tool's live profile is selected but required env is absent.
 * - Returns `{ kind: "fixture" }` for the fixture profiles (`undefined`/`fixture_local`/`test_controlled`).
 * - Fails CLOSED (`{ kind: "unavailable" }`) for any OTHER `*_controlled` profile (e.g. a cross-tool controlled
 *   value like `weknora_controlled` on a literature tool, or any non-fixture profile on an unknown tool) —
 *   such a profile must NOT silently fall back to fixture.
 */
export function resolveLiveBackend(
  toolName: string,
  backendProfile: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  referenceDate?: Date,
  transport?: WeKnoraTransport,
): LiveBackendResolution {
  if (FIXTURE_PROFILES.has(backendProfile)) return { kind: "fixture" };
  // The profile is already non-fixture here (fixture profiles returned above), so an unknown tool must
  // fail CLOSED rather than silently serve fixture data under a controlled profile.
  const spec = LIVE_BACKEND_SPECS[actionKey(toolName)];
  if (!spec) return { kind: "unavailable" };
  if (backendProfile !== spec.liveProfile) return { kind: "unavailable" };
  return spec.build(env, referenceDate, transport) ?? { kind: "unavailable" };
}
