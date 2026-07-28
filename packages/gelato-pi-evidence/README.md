# `@gelato/pi-evidence`

`@gelato/pi-evidence` is the Gelato evidence infrastructure pi package. It exposes a stable v1 public tool contract for upper-level agents to retrieve citable, policy-marked case and knowledge evidence.

It is not a predictor, diagnostic agent, clinical recommender, PatientBeliefState locker, raw EHR browser, or backend-specific WeKnora/FHIR/OMOP client.

## Stable v1 public tools

1. `pi_evidence.list_cases`
2. `pi_evidence.load_case`
3. `pi_evidence.get_case_timeline`
4. `pi_evidence.search_case_events`
5. `pi_evidence.get_semantic_features`
6. `pi_evidence.prepare_knowledge_ingest`
7. `pi_evidence.upsert_knowledge_collection`
8. `pi_evidence.search_knowledge_evidence`
9. `pi_evidence.audit_evidence_policy`
10. `pi_evidence.build_evidence_bundle`

## Evidence policy

- Case evidence cites `case:<case_id>/<event_ref>`.
- Knowledge evidence cites `doc:<doc_id>/<chunk_id>`.
- Audit operations cite `audit:<audit_id>`.
- Medication ATC cap4 is the only direct model-facing semantic view in v1.
- Lab/transfer/careunit are audit-only.
- Diagnosis/procedure/microbiology/unsupported are report-only.
- There is no `unsafe_raw` mode.
- Case and knowledge retrieval use package-local multilingual token overlap scoring. No-match knowledge searches return no evidence items plus a warning rather than unrelated zero-score citations.
- `pi_evidence.prepare_knowledge_ingest` defaults `deidentify` to `true`; public manifests/chunks remain package-local redacted even if a caller supplies `deidentify: false`. This is conservative evidence-surface redaction, not a full clinical NLP de-identification service.
- Knowledge document identities are derived from one-way package-local stable IDs before presentation redaction, so distinct documents do not collapse when visible titles/metadata redact to the same placeholder.
- `pi_evidence.upsert_knowledge_collection` v1 apply is non-destructive merge/upsert: it inserts missing chunks, updates changed chunks, and preserves existing chunks absent from the manifest. `mode: "reconcile"` reports full-diff delete candidates as audit-only warnings and does not delete data in v1.
- Guardrails stamp authoritative package metadata after result details are redacted; caller/tool-provided details cannot override the package policy id, package name, tool name, status, or policy tags.
- `pi_evidence.build_evidence_bundle` treats `knowledge_context_ref` as a real governed source. Malformed refs return `blocked` / `INVALID_KNOWLEDGE_CONTEXT_REF`; V1-shaped refs without a host-injected trusted resolver return `unavailable` / `KNOWLEDGE_CONTEXT_UNAVAILABLE`; configured resolvers are strict-parsed, converted into model-safe governed evidence items, and never fall back to case-only success when a ref is present.
- Governed context resolver/runtime context are injected through `createEvidenceTools()` options by the trusted pi-agent/orchestrator host, never through model-facing tool arguments.
- `CasePackStore`, `classifyEventPolicy`, `eventVisibleInMode`, `normalizePolicyMode`, and `MODEL_FACING_ALLOWED_SEMANTICS` are Evidence-owned public seams. Agent Core consumes them instead of copying policy or store shapes.
- The canonical service is imported from `@earendil-works/pi-agent-core/gelato`; `@gelato/agent-core` supplies PostgreSQL mechanics and direct execution-only ref delivery. Generic model/tool traces never contain the raw ref.
- Clean-cutover and recovery operations are documented in `docs/governed-context-rollout.md`; disabling resolver injection preserves fail-closed `KNOWLEDGE_CONTEXT_UNAVAILABLE` behavior and never restores legacy reads.
- `knowledge_context_ref` V1 shape is `^kwctx_v1_[A-Za-z0-9_-]{43}$`.
- `knowledge_collection_ids` in `build_evidence_bundle` are legacy local/offline knowledge and are disabled by default unless an explicit dev/test runtime policy enables them; governed + legacy mixed mode is rejected by default.

## Development

```bash
npm run build:evidence
npm run test:evidence
```

Fixture tests do not require external sidecar data or external knowledge services.
