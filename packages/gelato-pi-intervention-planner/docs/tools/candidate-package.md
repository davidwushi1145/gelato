# CandidatePackageV1 generation, readiness ranking, and safety revision

`CandidatePackageV1` is an intermediate planner artifact, not a care recommendation.

## Production inputs

- `generate_candidates` production/default mode consumes `binding` + `planner_context_ref` only. It resolves the context through a trusted host resolver/store and recomputes the internal canonical matcher; public `match_governed_claims` output is never authority for candidate generation.
- `rank_candidates` production/default mode consumes `binding` + `candidate_package_ref` only. It resolves the package through a trusted host resolver/store before ranking.
- `revise_from_safety` production/default mode consumes `binding` + `candidate_package_ref` + `safety_feedback_ref` only. It resolves both artifacts through trusted host resolvers/stores before revision.
- Direct `planner_context` / `candidate_package` / `safety_feedback` JSON is non-production compatibility only and must be explicitly enabled by tool factory options. Compat outputs include warnings and are not marked resolver-proven.
- Ref + direct JSON combinations are mutually exclusive and fail closed.

## Required fields and canonicalization

Required properties include package identity/digest, planner context id/digest, binding, snapshot/evidence/objective digests, treatment/practice regions, `generated_at`, `revision_number`, candidates, readiness buckets, and policy summary. Top-level duplicate binding fields must exactly equal `binding` values or validation fails closed.

Identity rules:

- `candidate_id` excludes `generated_at` and remains stable for retained candidates after safety revision.
- `candidate_package_id` excludes uncontrolled wall-clock time and `package_digest`, but includes the semantic `revision_number` and revision lineage fields.
- `package_digest` includes the complete actual package including `generated_at`, excluding only the digest field itself.
- Revised packages use `revision_number = source.revision_number + 1`, `supersedes_package_id = source.candidate_package_id`, and `revision_metadata` with removed/downgraded candidate ids and block reason codes.
- The source package must serialize identically before/after revision and keep its original digest.

## Readiness buckets and planning outcome

Each `PlannerCandidateV1` must belong to exactly one readiness bucket:

- `ready_for_safety_review`
- `blocked_by_missing_information`
- `reference_only`
- `abstain`

Actionable/ready candidates require both allowlisted patient evidence refs and governed knowledge support. Missing prerequisites become `blocked_by_missing_information`; reference-only/RAG/literature/cohort/hypothesis-generating material cannot become actionable.

Planning outcome priority is bucket-based:

1. any `ready_for_safety_review` → `actionable_candidates`
2. else any `blocked_by_missing_information` → `missing_information`
3. else any `reference_only` → `reference_only`
4. else → `abstain`

`rank_candidates` preserves those buckets and emits `RankCandidatesResultV1.safety_status = "unreviewed"`; it does not make safety-aware, approval, or final-recommendation claims.

## Safety feedback revision table

Safety feedback is applied by `candidate_id`; a candidate can have only one decision. Duplicate or unknown candidate decisions fail closed. Safety feedback is never allowed to introduce a new action.

| Decision | Effect on revised package |
| --- | --- |
| `allow` | Candidate is retained unchanged; readiness bucket and `requires_safety_review` are unchanged. |
| `warn` | Candidate is retained with appended safety questions; action, patient evidence refs, knowledge support, and id remain unchanged; candidate id is listed in `downgraded_candidate_ids`. |
| `require_review` | Candidate is retained, ready candidates move to `blocked_by_missing_information`, requested information is appended, `requires_safety_review` becomes false, and candidate id is listed in `downgraded_candidate_ids`. |
| `block` | Candidate is removed and listed in `removed_candidate_ids`; reason codes are copied into `block_reason_codes`. |
| `abstain` | Candidate is removed (or represented only by aggregate abstain outcome); its original clinical action is not retained as actionable. |

`policy_summary.downstream_safety_review_required` is true when any revised candidate still requires safety review or when safety feedback downgraded a candidate.

## Revision idempotency

The trusted revision store must atomically `putIfAbsent` using `source_candidate_package_id + safety_review_id`. Replaying the same source package and safety review returns the original revision artifact. A different canonical fingerprint for the same idempotency key (`source package digest`, `safety feedback digest`, `safety policy version`, `revision policy version`) is a fail-closed conflict.
