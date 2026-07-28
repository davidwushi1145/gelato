# P0 contract

- Public tools: `pi_patient_state.build_snapshot`, `validate_snapshot`, `lock_snapshot`, `get_locked_snapshot`, `diff_snapshots`, `compute_belief_deviation`.
- Internal capabilities: `state_atom_extract`, `state_atom_evidence_bind`, `state_temporal_resolve`, `state_conflict_detect`, `uncertainty_build`, `inferred_state_generate`.
- P0 has no treatment recommendation, guideline selection, final verifier, raw EHR/assets, cohort-memory patient decisions, or production Graphiti writes.
- `get_locked_snapshot` requires `snapshot_id` or `patient_id`; empty selectors must not return a global latest snapshot.
- `report_only`, `audit_only`, and `blocked` evidence visibility is preserved and is not promoted to model-safe locked state.
- Projection arrays and `evidence_map` are derived from validated core StateAtom buckets; projection-only atoms/entries are rejected and lock rebuilds projections before digesting.
- Governed `knowledge_context` is evidence authority only: it may support patient-conditioned `inferred_state`, never `observed_fact` or treatment-like state.
- Knowledge-only guideline/rule/drug-label input remains audit/context evidence and is not lock-ready patient state.
- Knowledge-supported inference requires model-safe allowlisted patient evidence, admitted governed metadata, closed claim mapping, bound `knowledge_claim_ref`, and at least one required predicate with exactly one satisfied patient-evidence binding; `patient_evidence_ids` must equal those bound predicate IDs.
- Direct snapshot validation rejects duplicate patient IDs and raw governed capability/backend metadata (`knowledge_context_ref`, backend IDs, item digests, provenance hashes) before lock.
- `unknown` patient evidence source type/authority is never allowlisted for governed-knowledge predicate satisfaction or snapshot lock.
- Full evidence payload lives in `supporting_evidence_refs`; `inference_basis` is ID-only. Legacy `evidence_refs` / `basis_evidence_refs` are compatibility aliases and must not conflict with canonical refs.
- `pi_patient_state.build_snapshot` rejects upstream `EvidenceToolResult.details.status = blocked|failed|unavailable` before treating any payload as an evidence bundle.
