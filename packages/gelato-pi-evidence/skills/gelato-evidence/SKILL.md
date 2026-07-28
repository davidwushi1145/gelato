---
name: gelato-evidence
description: Use Gelato pi-evidence tools to retrieve citable, policy-marked case and knowledge evidence without generating diagnoses or recommendations.
---

# Gelato Evidence Skill

Use `pi_evidence.*` tools only for evidence infrastructure work.

Rules:

- Always cite case evidence with `event_ref` via `case:<case_id>/<event_ref>`.
- Always cite knowledge evidence with `doc:<doc_id>/<chunk_id>`.
- Preserve policy status: `model_facing`, `audit_only`, `report_only`, or `blocked`.
- Use medication ATC cap4 semantics as the only direct model-facing semantic feature in v1.
- Treat lab/transfer/careunit as audit-only.
- Treat diagnosis/procedure/microbiology/unsupported as report-only.
- Do not expose raw source IDs, absolute timestamps, provenance hashes, labels, target metadata, or sealed oracles.
- Do not use backend chat answers as evidence unless the cited chunks are returned separately.
- Do not generate diagnosis, prediction, or treatment recommendations from this package.

Typical flow:

1. `pi_evidence.list_cases`
2. `pi_evidence.load_case`
3. `pi_evidence.search_case_events`
4. `pi_evidence.prepare_knowledge_ingest` and `pi_evidence.upsert_knowledge_collection` when adding knowledge docs
5. `pi_evidence.search_knowledge_evidence`
6. `pi_evidence.build_evidence_bundle`
7. `pi_evidence.audit_evidence_policy`
