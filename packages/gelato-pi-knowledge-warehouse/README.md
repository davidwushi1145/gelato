# @gelato/pi-knowledge-warehouse

Knowledge Governance pi package for Gelato.

It registers `pi_knowledge_warehouse.*` tools for source registration, WeKnora RAG, structured fixture lookup, literature/cohort governance, freshness audit, and typed context assembly. It does not generate clinical recommendations.

Governance invariants:
- Governed context handoff to `pi_evidence.build_evidence_bundle` uses a `pi-agent`-owned opaque `knowledge_context_ref`; legacy `knowledge_collection_ids` remain local/offline and are not the governed handoff path.
- `build_context` emits shared-schema strict `governed_items` for artifact creation while retaining legacy `items` for compatibility; it excludes blocked/retracted/withdrawn/stale items before handoff and never invokes `pi_evidence.build_evidence_bundle` itself.
- No-network cross-package acceptance is covered by `@gelato/pi-evidence` integration tests: warehouse fixture `governed_items` are written to a pi-agent artifact/ref and consumed by pi-evidence through a trusted resolver.
- Schema handoff changes are coordinated across `@gelato/schemas`, this package, `pi-agent` / `@earendil-works/pi-agent-core`, and `@gelato/pi-evidence` consumers (ADR-0003).
- Backend identifier redaction is centralized; new backend identifier families require regression tests before exposure.
- Future live writes require a dedicated write adapter with idempotency and audit gates; retrieval/search paths must not perform hidden writes.

For clinician review only. Not for autonomous order entry.
