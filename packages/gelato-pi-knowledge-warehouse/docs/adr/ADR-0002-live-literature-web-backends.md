# ADR-0002: Live Literature, Retraction, and Web-Context Backends

Status: accepted

Supersedes: none. Extends ADR-0001 (Knowledge Warehouse MVP). ADR-0003 updates current handoff owner naming to `pi-agent` / `@earendil-works/pi-agent-core`.

---

## Context

The knowledge warehouse shipped in MVP with fail-closed stubs for `literature_search`, `retraction_check`, and `get_cohort_pattern`. No live backend was wired. The §9 constraint ("fail-closed, no live calls for these tools") was intentional for the initial cut.

This ADR records the decision to add **opt-in governed live backends** for literature, retraction, and web context while preserving the fail-closed-by-default safety posture and without wiring a live cohort backend.

A parallel deep-interview and RALPLAN-DR consensus process (OMC + OMX, cross-validated 2026-06-21) identified the following decisions, conflicts, and follow-ups. The full deliberation record is in `.omc/plans/ralplan-pi-kw-litcohort-backends.md` and `.omc/specs/deep-interview-pi-kw-litcohort-backends.md`.

---

## Decision

Add opt-in live providers behind per-tool `*_controlled` backend profiles resolved by a single `resolveLiveBackend` seam:

1. **`literature_search`** → deepxiv backend. Live **search** covers arXiv (default) plus optional bioRxiv / medRxiv preprints, selectable per call via an optional `sources` parameter (subset of `arxiv` / `biorxiv` / `medrxiv`, default `["arxiv"]`). Abstract-depth only. Identifier: the preprint id of the matched source (`arxiv_id` / `biorxiv_id` / `medrxiv_id`). DOI is **not** returned by deepxiv search for any source; it stays optional and is omitted when absent (never assumed). Published-article / PMC-DOI literature is **not** covered by deepxiv search (PMC is fetch-by-id only via `pmc_head` / `pmc_full`, with no search endpoint) and is a deferred follow-up. bioRxiv / medRxiv may be operationally unstable (e.g. 503); provider errors fail closed to `unavailable` and never throw. `evidence_role: "reference_only"`. Profile: `deepxiv_controlled`.

2. **`retraction_check`** → keyless CrossRef (which incorporates Retraction Watch) as primary. PubMed E-utilities as fallback, activated only on CrossRef transport failure (not on clean no-record). Tool-local `retraction_status ∈ {retracted, withdrawn, none_found, unknown}`. Never emits `validity: "active"`. `evidence_role: "reference_only"`. Profile: `crossref_controlled`.

3. **`web_context_search`** (new 14th tool) → Tavily REST backend. Domain-allowlist enforced server-side and via local URL re-check of returned results. Snippet-only (`raw_content` always `false`). `evidence_role: "reference_only"`. Never `can_drive_recommendation`. Profile: `tavily_controlled`.

4. **`get_cohort_pattern`** → No live backend. Light hardening only: fail-closed parity for live profiles (returns `unavailable` before the privacy gate) and `freshness.storage_mode: "on_demand_only"` enforcement.

**Default remains fail-closed.** A live profile value without the required environment configuration returns `unavailable` with zero network calls. CI never touches a live provider.

---

## Decision drivers

1. **Patient safety and correctness.** Retraction must fail safe (absence of a retraction record is not confirmation a paper is active). No copyrighted full text. No `validity: "active"` emitted by the tool. No schema-invalid `validity: "unknown"` on `PiKnowledgeEntry`. Live items must carry valid `freshness` or be silently filtered before model exposure.

2. **Secret hygiene and auditability.** Explicit per-call opt-in via profile enum. Credentials in environment variables only, never in source, tests, or documentation. Per-tool provider isolation via closed schema (it is statically impossible to pass `deepxiv_controlled` to `retraction_check`). Single auditable resolver (`resolveLiveBackend`).

3. **Contract and test stability.** `expectedTools` count and schema registry assertions must remain green. Minimal blast radius: the three new `*_controlled` profile values are per-tool enum additions invisible to the tool-name assertions. Only the 13→14 tool count bump touches those tests. Build, schema, and verify pipelines must stay green with no network access.

---

## Alternatives considered

| ID | Option | Outcome |
|---|---|---|
| D1-B | Env-only backend selector (no enum) | Rejected. Weakens the static fail-closed boundary. Any tool could be pointed at any provider by setting an env var, removing static isolation. |
| D1-C | Hybrid: enums + shared multi-provider resolver | Deferred. No second provider per tool is signaled for MVP. The single-resolver architecture (adopted from this option) is compatible with later adding a second provider. |
| D3-alt | Add `unknown` to `PiKnowledgeEntry` `VALIDITIES` enum | Rejected. `retraction_status` is a tool-local field on the lookup result, not a `PiKnowledgeEntry` validity assertion. Adding `unknown` to the governed `VALIDITIES` enum is a schema handoff event requiring coordinated release. |
| D4-alt | Require DOI from deepxiv `search()` | Rejected. The deepxiv `search()` endpoint does not return DOI for any source. Requiring it would manufacture a false-green fixture. DOI stays optional and is omitted when absent. A published-literature / DOI source is a deferred follow-up (see Follow-ups). |

---

## D3 — Retraction representation (split scope)

Retraction handling is split across two concerns with different owners:

**(a) In scope — tool-local `retraction_status`:** `retraction_check` emits `{identifier, retraction_status, evidence_role: "reference_only"}`. `retraction_status` is a tool-local field, not `PiKnowledgeEntry.validity`. The tool never emits `validity: "active"`. Absence of a retraction record → `none_found`. Transport failure → `unknown`. Corrections and errata (`update-to` relation types that are not specifically retraction or withdrawal) do not produce `retracted` or `withdrawn`.

**(b) Out of scope — entry-validity enforcement:** The join of positive `retraction_status` onto a literature `PiKnowledgeEntry.validity = "retracted"/"withdrawn"` is performed by the `pi-agent` / `@earendil-works/pi-agent-core` assembly-tier orchestrator, not inside this package. Hard rules R4 and R6 then exclude those entries from model-facing output and from `can_drive_recommendation`. This PR ships the retraction lookup; the orchestrator join is a documented downstream dependency. `hard-rules.test.ts` demonstrates the mechanism: a literature entry with `validity: "retracted"` is excluded by `isModelFacingKnowledgeItem` and barred from `can_drive_recommendation`.

The consumer **MUST** apply the in-package, exported, typed `retractionStatusToValidityPolicy(status)` contract (exported from `@gelato/pi-knowledge-warehouse`) rather than interpreting `retraction_status` itself. The contract returns `{ entryValidity, excludeFromModelFacing, blocksRecommendation, treatAs }` and exists specifically so the orchestrator cannot misread absence/failure as safe:

- `retracted` → `{ entryValidity: "retracted", excludeFromModelFacing: true, blocksRecommendation: true, treatAs: "retracted" }`
- `withdrawn` → `{ entryValidity: "withdrawn", excludeFromModelFacing: true, blocksRecommendation: true, treatAs: "withdrawn" }`
- `none_found` → `{ entryValidity: null, excludeFromModelFacing: false, blocksRecommendation: false, treatAs: "unverified" }`
- `unknown` → `{ entryValidity: null, excludeFromModelFacing: false, blocksRecommendation: false, treatAs: "unverified" }`

`none_found` and `unknown` both map to `treatAs: "unverified"` with `entryValidity: null` — **never** "safe" or "active". Only a positive status performs the entry-validity downgrade (`entryValidity` non-null) that drives R4/R6. The join remains a downstream orchestrator concern; this contract is the seam it must consume.

---

## D4 — deepxiv identifier and depth

The deepxiv `search()` endpoint is the unified retrieve endpoint over arXiv / bioRxiv / medRxiv only (verified against the SDK reader: `_RETRIEVE_SOURCES = ("arxiv", "biorxiv", "medrxiv")`). It returns `{arxiv_id|biorxiv_id|medrxiv_id, title, authors, abstract, score, citation_count}` depending on the queried source. It does not return DOI, tldr, or date for any source (verified from the actual API response shape). PMC has **no** search endpoint — it is fetch-by-id only (`pmc_head` / `pmc_full`) — so PMC and published-article DOIs are not reachable from search.

Chosen: abstract-depth from `search()`; identifier is the preprint id of the matched source (`arxiv_id` / `biorxiv_id` / `medrxiv_id`); DOI, tldr, and date are optional — populated only if present, never blocking, and DOI is in practice always absent from search. Fixtures are captured from the actual `search()` response shape, not an idealized shape that assumes DOI or a PMC search hit is present.

---

## Consequences

- Schema gains three per-tool profile consts (`LiteratureBackendProfile`, `RetractionBackendProfile`, `WebContextBackendProfile`) and one new tool (`web_context_search`).
- Provider additions are governed schema events: a new provider requires a new `*_controlled` enum value, a new resolver entry, and a redaction regression test for its identifier family.
- The redaction deny-list grows with anchored bare-host patterns for the four new provider hosts. Patterns are anchored (not greedy) to avoid clobbering DOIs and citations that share substrings with provider hostnames.
- Retraction entry-validity enforcement is an explicit downstream dependency of `pi-agent` / `@earendil-works/pi-agent-core`. Documented here as a P1 follow-up.
- §9 and §13 of the package design document are amended to document the governed opt-in live path. Default and fixture profiles remain fail-closed.
- §21.3 two-person review is required for this change (external tool enablement + evidence_role/validity mapping touched).

---

## Follow-ups (P1)

- **Orchestrator join**: `pi-agent` / `@earendil-works/pi-agent-core` implements the positive-retraction → literature-entry `validity` downgrade join.
- **Multi-provider (D1-C)**: if a second provider per tool appears, add a second `*_controlled` enum value and extend the single resolver.
- **Published-literature / DOI source (deferred)**: deepxiv search covers only arXiv / bioRxiv / medRxiv preprints (no DOI, no PMC search). A published-article / DOI source (e.g. Europe PMC / PubMed) is deferred — it pairs with the existing PubMed retraction client and would add DOI-bearing published-literature results behind the same governed opt-in profile.
- **Cohort live provider**: when a real de-identified cohort source exists, introduce a `*_controlled` profile for `get_cohort_pattern` with the same privacy-gate requirements.

---

## Security note

All API keys and tokens for live providers (`ONCOLOOP_DEEPXIV_TOKEN`, `ONCOLOOP_TAVILY_API_KEY`, `ONCOLOOP_PUBMED_API_KEY`) must be stored in environment variables only. They must never be committed to source code, tests, or documentation. Any key that has been pasted into a chat, document, or commit must be treated as compromised and rotated before any live smoke testing. See §7.3 and §13 of the package design document.

Live path enablement triggers §21.3 two-person review.

---

## Governance constraints (from ADR-0001 and ADR-0003, still binding)

- Schema handoff changes (to `PiKnowledgeEntry`, `Freshness`, `EvidenceBundleInput`, or runtime↔canonical tool names) require coordinated release across `@gelato/schemas`, `@gelato/pi-knowledge-warehouse`, and `pi-agent` / `@earendil-works/pi-agent-core` consumers.
- New backend identifier families require a redaction regression test proving the new identifier is absent from model-facing output before the backend lands.
- Future live writes require a dedicated write adapter with idempotency and audit gates; retrieval paths must not perform hidden writes.
