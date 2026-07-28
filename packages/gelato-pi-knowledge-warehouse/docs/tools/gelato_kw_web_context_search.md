# gelato_kw_web_context_search

Canonical alias for runtime tool `pi_knowledge_warehouse.web_context_search`.

All outputs are governed by @gelato/pi-knowledge-warehouse policy and must not expose raw backend identifiers, PHI, or clinical recommendations.

---

## Purpose

Retrieves governed supplementary web context from a domain-allowlisted Tavily search backend. This is the 14th tool in the knowledge warehouse and the only tool that queries the open web.

This tool is **not** a literature backend. It does not return peer-reviewed publications, retraction status, or DOI-linked citations. It does not replace `gelato_kw_literature_search` or `gelato_kw_retraction_check`. Its output is supplementary context — reference material from trusted domains — and must never drive clinical recommendations.

By default (`undefined` / `fixture_local` / `test_controlled`) the tool returns governed **fixture** results with no network calls. The live profile (`tavily_controlled`) attempts the Tavily backend; if a required env var is missing (`GELATO_TAVILY_BASE_URL` or `GELATO_TAVILY_API_KEY`) it **fails closed to `unavailable`** with zero network calls. Additionally, an empty or invalid effective domain allowlist (neither `include_domains` nor `GELATO_KW_WEB_CONTEXT_ALLOWLIST` yields a non-empty list) **fails closed to `unavailable`** with zero network calls.

---

## Backend profiles

| `backend_profile` value | Behaviour |
|---|---|
| `fixture_local` (default) | Returns the governed in-package fixture. No network. |
| `test_controlled` | Returns the in-memory test stub. No network. |
| `tavily_controlled` | **Opt-in live path.** Queries the Tavily backend at the base URL named by `GELATO_TAVILY_BASE_URL` using the key named by `GELATO_TAVILY_API_KEY`. If either is absent the tool fail-closes to `unavailable` with zero network calls. |

Any value other than `tavily_controlled` — including the default — never contacts a live provider.

---

## Environment variables (live path only)

These variables are read only when `backend_profile` is `tavily_controlled`. They must be set in local environment or a secret store and must never be committed to source, tests, or documentation. Only the variable **names** appear here; never a host value.

| Variable | Required | Description |
|---|---|---|
| `GELATO_TAVILY_BASE_URL` | Yes | Base URL of the Tavily deployment. Without it the live profile fail-closes to `unavailable` (zero network calls). |
| `GELATO_TAVILY_API_KEY` | Yes | Bearer token for the Tavily backend. Rotate immediately if exposed. Token format: `tvly-…`. Without it the live profile fail-closes to `unavailable`. |
| `GELATO_KW_WEB_CONTEXT_ALLOWLIST` | Yes (unless `include_domains` is supplied) | Comma-separated trusted-domain allowlist. Supplies the effective allowlist when a call omits `include_domains`. **Fail-closed:** if neither `include_domains` nor this env var yields a non-empty allowlist, the tool returns `unavailable` (warning `web_context_allowlist_required`) and makes **zero** network calls. |
| `GELATO_TAVILY_TIMEOUT_MS` | No | Per-request timeout override. |

---

## Parameters

| Parameter | Type | Required | Description |
|---|---|---|---|
| `query` | string | Yes | Web search query. |
| `top_k` | integer | No | Maximum number of results to return. |
| `include_domains` | string[] | No | Per-call trusted-domain allowlist. When non-empty it is the effective allowlist for the call; when omitted the effective allowlist is taken from `GELATO_KW_WEB_CONTEXT_ALLOWLIST`. All returned URLs are re-checked locally against the effective allowlist; off-allowlist results are dropped even if the provider returned them. If the effective allowlist is empty the tool fail-closes (no network call). |
| `backend_profile` | `WebContextBackendProfile` | No | Backend selector. Defaults to `fixture_local`. |

Schema is `Closed` (`additionalProperties: false`).

---

## Domain allowlist enforcement

The allowlist is **fail-closed and caller/env supplied**. The effective allowlist is the per-call `include_domains` when non-empty, otherwise the comma-separated `GELATO_KW_WEB_CONTEXT_ALLOWLIST`. There is no built-in default allowlist baked into source. If the effective allowlist is empty the tool returns `unavailable` (warning `web_context_allowlist_required`) and makes **zero** network calls — it never falls back to open-web search.

When the effective allowlist is non-empty, domain allowlisting is enforced at two levels:

1. **Server-side (`include_domains`)**: the Tavily request carries the effective allowlist as `include_domains`, restricting which domains the provider searches.
2. **Local re-check**: every URL in the provider response is validated against the effective allowlist before being included in the output. Results from domains not on the allowlist are silently dropped, regardless of what the provider returned.

Both levels must pass. A result that slips through the server-side restriction is still caught and dropped by the local re-check.

---

## Output

Each result item is a `reference_only` snippet envelope. Raw page content is never requested or returned (`raw_content` is always `false` in the Tavily request). Fields:

| Field | Notes |
|---|---|
| `title` | Page title from the provider. |
| `citation` | Source URL (carried as the citation string, confirmed on the domain allowlist). Also present as `provenance.citation`. There is no separate top-level `url` field. |
| `content` | Snippet text (not full page content). |
| `score` | Relevance score from the Tavily response. Present only when the provider returns a numeric score. |
| `evidence_role` | Always `reference_only`. |
| `representation` | Always `document_rag`. |
| `provenance.citation` | Duplicates `citation` at the provenance level for bundle assembly. |

There is no `published_date` field. The Tavily record shape (`TavilyWebRecord`) does not include a publication date, and `liveWebContextItem` does not emit one.

---

## Governance

- Output is always `evidence_role: "reference_only"`. It cannot be promoted to `can_drive_recommendation`.
- This tool is never consulted for retraction status. Use `gelato_kw_retraction_check` for retraction lookups.
- This tool is never placed behind `build_context` or `search_document_rag`. It is a standalone supplementary context tool. The orchestrator threads its `reference_only` snippets into the evidence bundle as `rag_snippets` with `representation: "document_rag"`.
- Raw backend identifiers (API host, token, topology) are stripped by the centralized redaction pipeline before any model-facing output.
- Full page content (`raw_content`) is never requested or returned regardless of what the provider supports. This is enforced at the client layer.
- Results must pass `isModelFacingKnowledgeItem` before being included in model-facing output.

---

## What this tool is not

| Not a replacement for | Reason |
|---|---|
| `gelato_kw_literature_search` | Does not return peer-reviewed publications, DOIs, or PMC/arXiv identifiers. |
| `gelato_kw_retraction_check` | Has no retraction signal. |
| `gelato_kw_search_document_rag` | Does not search the WeKnora knowledge base. |
| Any `can_drive_recommendation` source | Web snippets are supplementary context only. |

---

## Example (fixture profile — no network)

```json
{
  "tool": "pi_knowledge_warehouse.web_context_search",
  "params": {
    "query": "NCCN NSCLC treatment guidelines 2024",
    "top_k": 3
  }
}
```

The default `fixture_local` profile returns the governed in-package fixture. No network call is made.

---

## Example (live profile — opt-in, local only)

```json
{
  "tool": "pi_knowledge_warehouse.web_context_search",
  "params": {
    "query": "NCCN NSCLC treatment guidelines 2024",
    "top_k": 3,
    "include_domains": ["nccn.org", "asco.org"],
    "backend_profile": "tavily_controlled"
  }
}
```

Requires `GELATO_TAVILY_BASE_URL` and `GELATO_TAVILY_API_KEY` in the local environment. Not for use in CI. Keys must be rotated if exposed.

---

## Security note

The Tavily API key (`GELATO_TAVILY_API_KEY`) must be stored in environment variables only and rotated immediately if exposed. Never commit key values to source code, tests, or documentation. See §7.3 and §13 of the package design document.

Enabling the live path triggers the §21.3 two-person review requirement.

---

## Registration

- Runtime tool name: `pi_knowledge_warehouse.web_context_search`
- Canonical alias: `gelato_kw_web_context_search`
- Registered in: `packages/gelato-schemas/src/toolNames.ts`
- Tool count: 14th tool in `@gelato/pi-knowledge-warehouse`
