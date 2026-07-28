# Changelog

## 0.2.1

- **ADR-0003** added: governed context capability-ref handoff contract lock. Current handoff owner is `pi-agent` / `@earendil-works/pi-agent-core`; production handoff uses a `pi-agent`-owned opaque `knowledge_context_ref`, not legacy `knowledge_collection_ids` or model-supplied raw `EvidenceBundleInput[]`.
- **`build_context` strict governed output**: the assembler now emits shared-schema `StrictEvidenceBundleInputV1`-compatible `governed_items` alongside legacy `items`, excludes blocked/retracted/withdrawn/stale items before artifact creation, keeps RAG/document/literature items reference-only, and still never calls `pi_evidence.build_evidence_bundle` directly.
- **No-network handoff integration verified**: evidence package integration tests now cover warehouse fixture `governed_items` → pi-agent artifact/ref → pi-evidence bundle, preserving warehouse ownership of retrieval/RAG/governance and keeping rollback fail-closed.

## 0.2.0

- **14th tool: `web_context_search`** — governed supplementary web context via Tavily (`tavily_controlled` profile). Domain-allowlist enforced server-side and via local URL re-check. Snippet-only (`raw_content` always false). `evidence_role: "reference_only"`. Never `can_drive_recommendation`. Registered as runtime `pi_knowledge_warehouse.web_context_search` / canonical `oncoloop_kw_web_context_search` in `@gelato/schemas`.
- **`literature_search` live backend** — opt-in `deepxiv_controlled` profile wires the deepxiv unified retrieve endpoint. Live search covers arXiv (default) plus optional bioRxiv / medRxiv preprints via a new `sources` parameter (subset of `arxiv` / `biorxiv` / `medrxiv`, default `["arxiv"]`). Abstract-depth only; identifier is the matched source's preprint id (`arxiv_id` / `biorxiv_id` / `medrxiv_id`); DOI is not returned by search for any source (optional, omitted when absent). bioRxiv / medRxiv may be operationally unstable; provider errors fail closed to `unavailable` and never throw. Published-article / PMC-DOI literature is not covered by deepxiv search (PMC is fetch-by-id only) and is a deferred follow-up. Freshness stamped as `live_query` with `as_of` and `freshness_sla`. Default profile remains `fixture_local` (fail-closed).
- **`retraction_check` live backend** — opt-in `crossref_controlled` profile queries CrossRef (keyless, incorporates Retraction Watch) with PubMed E-utilities fallback on transport failure only. Tool-local `retraction_status ∈ {retracted, withdrawn, none_found, unknown}`. Never emits `validity: "active"`. Entry-validity enforcement (positive retraction → `PiKnowledgeEntry.validity`) is an assembly-tier concern owned by `pi-agent` / `@earendil-works/pi-agent-core` (documented downstream dependency). Default profile remains `fixture_local` (fail-closed).
- **`get_cohort_pattern` hardening** — live profiles return `unavailable` before the privacy gate (fail-closed parity). `freshness.storage_mode` enforced as `on_demand_only`. No live cohort backend.
- **Per-tool backend profile consts** — `LiteratureBackendProfile`, `RetractionBackendProfile`, `WebContextBackendProfile` added to `src/schemas.ts`. Single `resolveLiveBackend` resolver replaces inline profile sentinels.
- **Redaction deny-list hardened** — anchored bare-host patterns added for the four new provider hosts. DOI, `arxiv_id`, `citation`, and `provenance` confirmed to survive `finalizeDetails` including concatenated host+DOI substrings.
- **`expectedTools` bumped 13 → 14**; both `schemas.test.ts` length assertions (registry + actions) updated to 14.
- **ADR-0002** added: `docs/adr/ADR-0002-live-literature-web-backends.md`.
- **SSOT doc amended**: §4 tool table updated to 14 tools; §5 registry notes `web_context_search` registration; §9 documents governed opt-in live path (default still fail-closed, no CI network); §13 adds external-tool enablement note and key-rotation requirement.
- All provider credentials (`ONCOLOOP_DEEPXIV_TOKEN`, `ONCOLOOP_TAVILY_API_KEY`, `ONCOLOOP_PUBMED_API_KEY`, `ONCOLOOP_CROSSREF_MAILTO`) are env-only. Live smoke is opt-in local only (`ONCOLOOP_KW_ENABLE_LIVE_SMOKE`). §21.3 two-person review required.

## 0.1.0

- Initial package skeleton, extension, resources, and shared schema wiring.
