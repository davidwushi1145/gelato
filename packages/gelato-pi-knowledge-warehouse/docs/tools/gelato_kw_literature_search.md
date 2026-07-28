# gelato_kw_literature_search

Canonical alias for runtime tool `pi_knowledge_warehouse.literature_search`.

All outputs are governed by @gelato/pi-knowledge-warehouse policy and must not expose raw backend identifiers, PHI, or clinical recommendations.

---

## Purpose

Retrieves governed preprint citations from a live deepxiv backend when an explicit opt-in profile is active. Live search covers arXiv (default) plus optional bioRxiv / medRxiv preprints. Returns abstract-depth results only — title, authors, preprint identifier, abstract, score, and citation count. No DOI is returned from search, and no copyright-restricted full text is ever returned. Published-article / PMC-DOI literature is **not** covered by deepxiv search (PMC is fetch-by-id only, with no search endpoint) and is a deferred follow-up.

By default (`undefined` / `fixture_local` / `test_controlled`) the tool returns governed **fixture** results with no network calls. The live profile (`deepxiv_controlled`) attempts the deepxiv backend; if a required env var is missing (`GELATO_DEEPXIV_BASE_URL` or `GELATO_DEEPXIV_TOKEN`) it **fails closed to `unavailable`** with zero network calls.

---

## Backend profiles

| `backend_profile` value | Behaviour |
|---|---|
| `fixture_local` (default) | Returns the governed in-package fixture. No network. |
| `test_controlled` | Returns the in-memory test stub. No network. |
| `deepxiv_controlled` | **Opt-in live path.** Queries the deepxiv API host configured via `GELATO_DEEPXIV_BASE_URL`. Requires `GELATO_DEEPXIV_TOKEN` to be set. If either is absent the tool returns `unavailable` with zero network calls. |

Any value other than `deepxiv_controlled` — including the default — never contacts a live provider.

---

## Environment variables (live path only)

These variables are read only when `backend_profile` is `deepxiv_controlled`. They must be set in local environment or a secret store and must never be committed to source, tests, or documentation.

Only the variable **names** appear here; never a host value.

| Variable | Required | Description |
|---|---|---|
| `GELATO_DEEPXIV_BASE_URL` | Yes | Base URL of the deepxiv deployment. Without it the live profile fail-closes to `unavailable` (zero network calls). |
| `GELATO_DEEPXIV_TOKEN` | Yes | Bearer token for the deepxiv backend. Rotate immediately if exposed. Without it the live profile fail-closes to `unavailable`. |
| `GELATO_DEEPXIV_TIMEOUT_MS` | No | Per-request timeout override. |

---

## Parameters

| Parameter | Type | Required | Description |
|---|---|---|---|
| `query` | string | Yes | Literature search query. |
| `top_k` | integer | No | Maximum number of results to return. |
| `sources` | string[] | No | Subset of searchable preprint sources: `"arxiv"`, `"biorxiv"`, `"medrxiv"` (max 3). Defaults to `["arxiv"]`. PMC is not a searchable source. |
| `backend_profile` | `LiteratureBackendProfile` | No | Backend selector. Defaults to `fixture_local`. |

Schema is `Closed` (`additionalProperties: false`).

---

## Output

Each result item is a `reference_only` citation envelope. Fields:

| Field | Notes |
|---|---|
| `arxiv_id` | Present for arXiv results. |
| `biorxiv_id` | Present for bioRxiv results. |
| `medrxiv_id` | Present for medRxiv results. |
| `doi` | Optional. Not returned by deepxiv search for any source; in practice always absent. Included only if a record carries it; never assumed. |
| `title` | Article title. |
| `authors` | Author list. |
| `abstract` | Full abstract text. No full-text body is ever returned. |
| `score` | Relevance score from the deepxiv search. |
| `citation_count` | Citation count when available. |
| `tldr` | Optional. Not returned by the search endpoint. |
| `date` | Optional. Not returned by the search endpoint. |
| `evidence_role` | Always `reference_only`. |
| `source_type` | Always `literature`. |
| `privacy_class` | Always `public`. |
| `freshness.storage_mode` | Always `live_query` for live results. Carries `as_of` (retrieval ISO timestamp) and `freshness_sla`. |

Live results that do not carry a valid `freshness` value are silently filtered before model exposure.

---

## Governance

- Output is always `evidence_role: "reference_only"`. It cannot be promoted to `can_drive_recommendation`.
- Hard rule R1 (`source_type=literature` → `reference_only`) is enforced at the `hard-rules.ts` seam and at `beforeToolCall`.
- No full-text body is ever returned regardless of what the upstream provider makes available.
- The orchestrator (assembly-tier owner, `pi-agent` / `@earendil-works/pi-agent-core`) is responsible for joining retraction status from `gelato_kw_retraction_check` onto literature entries and downgrading `validity` to `retracted` or `withdrawn` as appropriate. This tool does not perform that join.
- Raw backend identifiers (API host, token, topology) are stripped by the centralized redaction pipeline before any model-facing output.

---

## Retraction note

This tool does not check retraction status. Use `gelato_kw_retraction_check` alongside this tool when retraction safety is required. The orchestrator is responsible for the join.

---

## Example (fixture profile — no network)

```json
{
  "tool": "pi_knowledge_warehouse.literature_search",
  "params": {
    "query": "KRAS G12C inhibitor lung adenocarcinoma",
    "top_k": 5
  }
}
```

The default `fixture_local` profile returns the governed in-package fixture with `evidence_role: "reference_only"`. No network call is made.

---

## Example (live profile — opt-in, local only)

```json
{
  "tool": "pi_knowledge_warehouse.literature_search",
  "params": {
    "query": "KRAS G12C inhibitor lung adenocarcinoma",
    "top_k": 5,
    "backend_profile": "deepxiv_controlled"
  }
}
```

Requires `GELATO_DEEPXIV_TOKEN` and `GELATO_DEEPXIV_BASE_URL` in the local environment. Not for use in CI. Keys must be rotated if exposed.

---

## Security note

API keys and tokens for the live path must be stored in environment variables only and rotated immediately if exposed. Never commit key values to source code, tests, or documentation. See §7.3 and §13 of the package design document.

Enabling the live path triggers the §21.3 two-person review requirement.
