# ADR: Phase 0 planner contract boundary

Date: 2026-06-25

## Decision

Implement the intervention planner Phase 0 contract as candidate-only planning tools with resolver-proven inputs and immutable safety-feedback revision. The package may build context, explain governed-claim matches, generate candidate packages, rank readiness buckets, and revise candidate packages from safety feedback. It must not emit final clinical recommendations, approve care, place orders, or call safety/final-verifier tools itself.

## Context

Planner inputs combine governed knowledge evidence and patient-state evidence. Ordinary caller JSON can forge status, allowed uses, details, matches, and digests. Candidate packages and safety feedback therefore rely on host-resolved refs, canonical digests, shared contract validation, and an atomic revision store rather than caller-submitted trusted DTOs.

## Consequences

- Public runtime names move to `pi_intervention_planner.*`.
- `match_guidelines` is replaced by `match_governed_claims` because matching covers governed clinical claims beyond guidelines.
- `ResolvedPlannerInputsV1` is host-closure injected only.
- `build_context` constructs deterministic `PlannerContextV1` only from resolver-proven locked snapshot/evidence material; missing structured governed payload is classified in context, not fabricated into actions.
- Production `match_governed_claims` resolves `planner_context_ref` through a trusted host resolver/store. Direct `planner_context` JSON is blocked by default and compatibility-only outside production.
- The public matcher result is explanatory/non-authoritative. Candidate generation reuses the internal deterministic canonical matcher directly on trusted context instead of consuming public matcher output.
- `generate_candidates` produces `CandidatePackageV1` only from resolver-proven context (or explicit non-production direct-context compatibility) and keeps reference-only/missing/abstain material non-actionable.
- `rank_candidates` resolves `candidate_package_ref`, validates canonical package identity, and emits readiness-only output with `safety_status = "unreviewed"`.
- `revise_from_safety` resolves both `candidate_package_ref` and `safety_feedback_ref`, validates lineage/digests/policy/candidate decisions, applies the frozen per-candidate decision table, and emits a new immutable package with `revision_number + 1`, `supersedes_package_id`, and `revision_metadata`.
- Revision idempotency is owned by a trusted atomic store keyed by source package id + safety review id.
- Package publication uses an explicit npm pack allowlist so internal and fixture resolver seams are not exposed.

## Rejected

- Accept caller-submitted object+digest pairs as trusted: rejected because both can be forged together.
- Accept direct caller-supplied `planner_context`, `candidate_package`, or `safety_feedback` as production happy paths: rejected because schema-valid JSON does not prove host provenance.
- Generate actionable candidates from prose/reference material: rejected because candidate actions require governed support and allowlisted patient evidence.
- Let safety feedback introduce a new clinical action: rejected because safety feedback can only revise, downgrade, or remove existing candidates.
- Preserve old runtime aliases as callable tools: rejected because the migration must be atomic and audit-only retired names are safer.
- Continue public fixture/internal resolver controls: rejected because fixture controls are not production contract inputs or publishable package surface.
