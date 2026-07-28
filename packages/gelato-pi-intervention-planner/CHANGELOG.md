# Changelog

## 0.1.0 - 2026-06-25

- Added Phase 0 intervention planner contract boundary.
- Registered only `pi_intervention_planner.*` public runtime tools.
- Retired old `oncoloop_intervention_*` and `oncoloop_guideline_match` runtime names as non-callable audit metadata.
- Removed public fixture `context_mode`, public caller-supplied match inputs, and direct trusted DTO paths.
- Implemented trusted `build_context` for resolver-proven locked snapshots/evidence bundles, deterministic `PlannerContextV1` ids/digests, patient-evidence extraction, and governed/reference/missing/excluded source partitions without generating candidates.
- Implemented `match_governed_claims` through a trusted `planner_context_ref` resolver/store with a shared deterministic canonical matcher and typed public explanatory `GovernedClaimMatchResultV1`; direct `planner_context` is blocked by default and compatibility-only outside production.
- Implemented resolver-proven `generate_candidates` for complete `CandidatePackageV1` output: generation resolves `planner_context_ref`, validates context integrity, recomputes the canonical matcher internally, requires allowlisted patient evidence plus governed support for ready candidates, and keeps reference-only/RAG/literature/cohort/hypothesis material non-actionable.
- Added deterministic CandidatePackageV1 identity helpers: `candidate_id` excludes generated time, `candidate_package_id` excludes uncontrolled wall-clock and digest self-reference, and `package_digest` covers the full package including trusted `generated_at`.
- Strengthened `rank_candidates` so production consumes resolver-proven `candidate_package_ref`; direct package JSON is explicit non-production compatibility only with canonical id/digest validation and warnings. Ranking remains readiness-only with `safety_status: "unreviewed"`.
- Implemented production `revise_from_safety` as resolver-proven immutable `CandidatePackageV1` revision using `candidate_package_ref` + `safety_feedback_ref`, with direct JSON limited to explicit dev/test compatibility warnings.
- Added per-candidate safety decision handling (`allow`, `warn`, `require_review`, `block`, `abstain`), duplicate/unknown decision fail-closed checks, no-new-action invariants, source package immutability, `revision_number + 1`, `supersedes_package_id`, and `revision_metadata`.
- Added atomic revision-store idempotency (`source_candidate_package_id + safety_review_id`) with canonical fingerprint replay/conflict behavior.
- Added public no-network E2E coverage through warehouse → knowledge context ref → evidence bundle ref → patient-state lock → planner context/candidates/rank → safety feedback ref → safety revision, including actionable, missing-information, reference-only, and resolver-unavailable paths.
- Replaced broad package publish globs with an explicit npm pack allowlist that excludes internal/fixture resolver seams while retaining docs/prompts/skills.
