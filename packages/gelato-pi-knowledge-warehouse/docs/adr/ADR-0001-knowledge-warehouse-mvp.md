# ADR-0001: Knowledge Warehouse MVP

Status: accepted for MVP implementation. Updated by ADR-0003 for governed capability-ref handoff ownership.

- Runtime tools use `pi_knowledge_warehouse.*` names.
- Canonical audit aliases use `oncoloop_kw_*` through `@gelato/schemas`.
- WeKnora RAG belongs to this package; pi-evidence remains evidence bundle infrastructure.
- `build_context` produces assembly-tier governed context items and does not call `pi_evidence.build_evidence_bundle` directly. ADR-0003 supersedes the old broad "no adapter" reading: governed production handoff uses a `pi-agent`-owned opaque `knowledge_context_ref`, never legacy `knowledge_collection_ids` or model-supplied `EvidenceBundleInput[]`.

## Governance constraints

- **Schema handoff governance**: changes to `PiKnowledgeEntry`, `Freshness`, `EvidenceBundleInput`, or runtime↔canonical tool names require a coordinated release across `@gelato/schemas`, `@gelato/pi-knowledge-warehouse`, and the `pi-agent` / `@earendil-works/pi-agent-core` snapshot orchestrator consumers. Contract tests must be updated in the same change so stale schema handoffs fail fast.
- **Centralized redaction governance**: backend identifier families stay behind `redaction.ts` and adapter-local mapping. Introducing a new backend identifier family requires a regression test proving that the new identifier is absent from model-facing `content`, `details`, citations, and audit-visible metadata unless explicitly allow-listed as safe.
- **Live-write governance**: future live write enablement requires a dedicated write adapter with idempotency and audit gates. Do not widen the search/query adapter or the document RAG retrieval path to perform hidden writes.
