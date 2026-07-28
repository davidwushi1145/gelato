# gelato_kw_retraction_check

Canonical alias for runtime tool `pi_knowledge_warehouse.retraction_check`.

All outputs are governed by @gelato/pi-knowledge-warehouse policy and must not expose raw backend identifiers, PHI, or clinical recommendations.

---

## Purpose

Looks up retraction and withdrawal status for a given article identifier (DOI or PMID) using CrossRef (which incorporates Retraction Watch) as the primary source, with PubMed E-utilities as a fallback activated only on CrossRef transport failure.

The tool emits a **tool-local** `retraction_status` field. It never emits a `PiKnowledgeEntry` `validity` field directly. Promoting a positive retraction hit to `validity: "retracted"` or `validity: "withdrawn"` on a literature `PiKnowledgeEntry` is the responsibility of the assembly-tier orchestrator (`pi-agent` / `@earendil-works/pi-agent-core`).

By default (`undefined` / `fixture_local` / `test_controlled`) the tool returns governed **fixture** results with no network calls. The live profile (`crossref_controlled`) attempts the CrossRef backend; if the required env var is missing (`GELATO_CROSSREF_BASE_URL`) it **fails closed to `unavailable`** with zero network calls.

---

## Backend profiles

| `backend_profile` value | Behaviour |
|---|---|
| `fixture_local` (default) | Returns the governed in-package fixture. No network. |
| `test_controlled` | Returns the in-memory test stub. No network. |
| `crossref_controlled` | **Opt-in live path.** Queries the CrossRef backend at the base URL named by `GELATO_CROSSREF_BASE_URL`. Falls back to the PubMed E-utilities backend at the base URL named by `GELATO_PUBMED_BASE_URL` only on CrossRef transport failure (timeout, 5xx). If the CrossRef base URL is absent the tool fail-closes to `unavailable` with zero network calls. |

Any value other than `crossref_controlled` — including the default — never contacts a live provider.

---

## Environment variables (live path only)

These variables are read only when `backend_profile` is `crossref_controlled`. They must be set in local environment or a secret store and must never be committed to source, tests, or documentation. Only the variable **names** appear here; never a host value.

| Variable | Required | Description |
|---|---|---|
| `GELATO_CROSSREF_BASE_URL` | Yes | Base URL of the CrossRef deployment. Without it the live profile fail-closes to `unavailable` (zero network calls). |
| `GELATO_PUBMED_BASE_URL` | No | Base URL of the PubMed E-utilities deployment. Required only to enable the PubMed fallback; without it CrossRef transport failure resolves to `unknown` (no fallback request). |
| `GELATO_CROSSREF_MAILTO` | No | Mailto address for the CrossRef polite pool. Omitting it uses the anonymous pool with lower rate limits. |
| `GELATO_PUBMED_API_KEY` | No | API key for PubMed E-utilities. Omitting it uses the anonymous rate limit. Rotate immediately if exposed. |
| `GELATO_CROSSREF_TIMEOUT_MS` | No | Per-request timeout override. |

CrossRef is keyless; no secret is required for basic access. The PubMed key is optional and used for rate purposes only.

---

## Parameters

| Parameter | Type | Required | Description |
|---|---|---|---|
| `identifiers` | string[] | Yes | Array of DOIs or PMIDs to check. Min 1, max 50 items. Each item: string, 1–200 characters. |
| `backend_profile` | `RetractionBackendProfile` | No | Backend selector. Defaults to `fixture_local`. |

Schema is `Closed` (`additionalProperties: false`).

---

## Output

The tool returns a tool-local result object, not a `PiKnowledgeEntry`. Fields:

| Field | Value | Notes |
|---|---|---|
| `identifier` | string | The identifier that was checked. |
| `retraction_status` | `retracted` | CrossRef confirms retraction via `is-retracted` or a `update-to` relation of retraction or withdrawal type. |
| `retraction_status` | `withdrawn` | CrossRef confirms withdrawal via a `update-to` relation of withdrawal type. |
| `retraction_status` | `none_found` | CrossRef returned a clean record with no retraction or withdrawal relation. PubMed fallback was not invoked (clean no-record does not trigger fallback). |
| `retraction_status` | `unknown` | CrossRef transport failure (timeout, 429, 5xx). PubMed fallback was attempted but also failed or was inconclusive. Never interpret `unknown` as confirmation that a paper is active. |
| `evidence_role` | `reference_only` | Always. |

**Semantics that must be respected by callers:**

- `none_found` means no retraction record was located. It does not mean the paper is confirmed active or safe to cite.
- `unknown` means the lookup could not be completed. Treat as unverified, not as clear.
- The tool **never** emits `validity: "active"` on any object.
- Corrections, errata, and other `update-to` relation types that are not specifically retraction or withdrawal do **not** produce `retracted` or `withdrawn`.

---

## Dispatch logic

```
crossref_controlled profile + env present
  → CrossRef /works/{doi}
      success + is-retracted or update-to retraction/withdrawal relation → retracted/withdrawn
      success + no retraction relation → none_found  (PubMed NOT called)
      transport failure (timeout / 429 / 5xx) → attempt PubMed fallback
          PubMed success → retracted/withdrawn/none_found
          PubMed failure → unknown
```

PubMed is a fallback only for transport failure, not for clean no-record responses from CrossRef.

---

## Governance

- Output is always `evidence_role: "reference_only"`.
- **Consumers MUST apply the in-package `retractionStatusToValidityPolicy` contract** (exported from `@gelato/pi-knowledge-warehouse`) to map a `retraction_status` to its entry-validity policy. They must not re-implement the mapping or interpret `retraction_status` directly. The contract returns `{ entryValidity, excludeFromModelFacing, blocksRecommendation, treatAs }`:
  - `retracted` → `{ entryValidity: "retracted", excludeFromModelFacing: true, blocksRecommendation: true, treatAs: "retracted" }`
  - `withdrawn` → `{ entryValidity: "withdrawn", excludeFromModelFacing: true, blocksRecommendation: true, treatAs: "withdrawn" }`
  - `none_found` → `{ entryValidity: null, excludeFromModelFacing: false, blocksRecommendation: false, treatAs: "unverified" }`
  - `unknown` → `{ entryValidity: null, excludeFromModelFacing: false, blocksRecommendation: false, treatAs: "unverified" }`
- `none_found` and `unknown` both mean **"unverified"** — never "safe" or "active". The contract returns `entryValidity: null` for both so a consumer can never accidentally stamp a literature entry as active from the absence of a retraction record.
- A **positive** status (`retracted` / `withdrawn`) is an entry-validity **downgrade**: the orchestrator stamps `PiKnowledgeEntry.validity` from `entryValidity`, after which hard rules R4 (`validity ∈ {retracted, withdrawn}` → cannot drive recommendation) and R6 (`blocked`/retracted/withdrawn excluded from model-facing output) fire. R4/R6 fire on the downgraded `PiKnowledgeEntry`, not on this tool's raw output (which is not a `PiKnowledgeEntry`).
- The in-scope demonstration that R4/R6 work is provided by `hard-rules.test.ts`, which asserts that a literature entry with `validity: "retracted"` is excluded by `isModelFacingKnowledgeItem` and barred from `can_drive_recommendation`.
- Entry-validity enforcement (joining positive retraction status onto a literature `PiKnowledgeEntry` via `retractionStatusToValidityPolicy`) is an assembly-tier concern owned by the `pi-agent` / `@earendil-works/pi-agent-core` orchestrator. This is a documented downstream dependency, not claimed as complete by this tool.
- Raw backend identifiers (API host, topology) are stripped by the centralized redaction pipeline before any model-facing output.

---

## Example (fixture profile — no network)

```json
{
  "tool": "pi_knowledge_warehouse.retraction_check",
  "params": {
    "identifiers": ["10.1000/example.doi"]
  }
}
```

The default `fixture_local` profile returns the governed in-package fixture. No network call is made.

---

## Example (live profile — opt-in, local only)

```json
{
  "tool": "pi_knowledge_warehouse.retraction_check",
  "params": {
    "identifiers": ["10.1000/example.doi", "10.1000/another.doi"],
    "backend_profile": "crossref_controlled"
  }
}
```

Requires local environment configuration. Not for use in CI. Any PubMed API key must be rotated if exposed.

---

## Security note

The PubMed API key (`GELATO_PUBMED_API_KEY`) must be stored in environment variables only and rotated immediately if exposed. Never commit key values to source code, tests, or documentation. See §7.3 and §13 of the package design document.

Enabling the live path triggers the §21.3 two-person review requirement.
