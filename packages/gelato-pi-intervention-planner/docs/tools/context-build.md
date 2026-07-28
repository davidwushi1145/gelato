# pi_intervention_planner.build_context

Public parameters:

- `locked_snapshot_ref`
- `evidence_bundle_ref`
- `binding: PlannerRunBindingV1`

The tool must not accept direct locked snapshot DTOs, evidence bundle DTOs, `ResolvedPlannerInputsV1`, or `resolver_attestation` as public JSON arguments. Trusted objects are supplied only through the tool factory / host closure. If that trusted resolver is unavailable, the tool returns `execution_status = "unavailable"` and no planner context.

Implemented behavior:

- validates resolver attestation against public refs and `PlannerRunBindingV1` digests;
- validates locked snapshot identity/digest and trusted evidence bundle artifact identity/digest;
- extracts patient evidence only through the shared patient-evidence allowlist;
- accepts only explicit structured governed claim payloads as candidate-driving `governed_claims`;
- partitions prose-only, reference-only, missing-structure, excluded, or abstain material inside `PlannerContextV1`;
- computes deterministic `planner_context_id` / `planner_context_digest`;
- never emits `PlannerCandidateV1`, `CandidatePackageV1`, or “reference-only candidate” objects.
