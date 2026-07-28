# @gelato/pi-patient-state

P0 package for evidence-bound PatientStateSnapshot/PBS construction.

P0 implements twelve capabilities while exposing exactly six public tools. The six internal pipeline capabilities remain traceable through `build_snapshot.details.pipeline_trace` and are not public tools.

Locked snapshot reads require `snapshot_id` or `patient_id` selectors; empty selectors fail closed. Evidence marked `audit_only`, `report_only`, or `blocked` is preserved for audit visibility and cannot be locked as model-safe patient state.

Projection arrays and `evidence_map` are derived from the validated core StateAtom buckets. Validation rejects projection-only atoms or evidence entries, and locking rebuilds projections from core atoms before digesting.

## Governed knowledge admission

`knowledge_context` evidence is evidence authority, not atom authority. Patient-state preserves it as `source_type: "knowledge_context"` with `source_authority: "governed_knowledge_context"`, but it is never converted into an `observed_fact`, medication history, current medication, patient preference, treatment eligibility, dose, or candidate intervention.

Lockable knowledge-supported state must be an `inferred_state` with:

- model-safe patient evidence IDs;
- admitted governed knowledge context evidence;
- `supporting_evidence_refs` as the only canonical full `EvidenceRef[]` payload;
- ID-only `inference_basis` with `knowledge_claim_ref`, patient IDs equal to the satisfied predicate bindings, at least one required predicate, and exactly one satisfied patient-evidence binding for each predicate;
- duplicate patient IDs or raw governed capability/backend metadata (`knowledge_context_ref`, backend IDs, item digests, provenance hashes) fail closed at direct snapshot validation;
- claim type mapped by the closed table `classification_rule -> clinical_classification` and `safety_rule -> rule_derived_risk_flag`.

Patient evidence predicate bindings are allowlisted by explicit source type/authority pairs; `unknown` source type or authority fails closed even if a ref is marked model-safe. Legacy `evidence_refs` and `basis_evidence_refs` remain compatibility aliases, but validation canonicalizes against `supporting_evidence_refs` and rejects conflicting aliases or full refs embedded inside `inference_basis`.

## Snapshot store profiles

`SnapshotStore.profile` is descriptive only. `InMemorySnapshotStore` reports `fixture_in_memory` for package tests/local harnesses; the host-owned `PostgresPatientStateSnapshotHost` in `@gelato/agent-core` reports `durable_external`. Both follow the same immutable replay, conflicting-mutation rejection, selector, ordering, and frozen-readback contract. The profile must not branch or change snapshot build, validate, lock, diff, belief-deviation, knowledge-admission, or other clinical behavior.
