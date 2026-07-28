# pi_intervention_planner.revise_from_safety

Public production parameters:

- `binding: PlannerRunBindingV1`
- `candidate_package_ref`
- `safety_feedback_ref`

Production/default behavior:

- resolves the source `CandidatePackageV1` through `trustedCandidatePackageResolver` or `trustedCandidatePackageStore.resolve`;
- resolves `SafetyFeedbackV1` through `trustedSafetyFeedbackResolver` or `trustedSafetyFeedbackStore.resolve`;
- rejects direct `candidate_package` / `safety_feedback` JSON unless `allowDirectRevisionCompat` is explicitly enabled for dev/test compatibility;
- requires a trusted atomic `trustedRevisionStore.putIfAbsent` before emitting a production revision;
- validates package canonical id/digest, binding equality, snapshot/evidence/objective digests, safety-feedback digest, safety policy version, source package lineage, candidate ids, and duplicate decisions;
- creates a new `CandidatePackageV1` with `revision_number + 1`, `supersedes_package_id`, `revision_metadata`, and a fresh canonical package id/digest;
- never mutates the source package and never introduces a clinical action from safety feedback.

Decision table:

| Decision | Revised candidate behavior |
| --- | --- |
| `allow` | Retain unchanged. |
| `warn` | Retain with appended safety questions; record as downgraded. |
| `require_review` | Retain, move ready candidates to missing-information bucket, append requested information, record as downgraded. |
| `block` | Remove and record removed id/block reasons. |
| `abstain` | Remove the clinical-action candidate; do not keep it actionable. |

Planning outcome priority after revision:

1. ready bucket → `actionable_candidates`
2. missing-information bucket → `missing_information`
3. reference-only bucket → `reference_only`
4. otherwise → `abstain`

Idempotency:

- key: `source_candidate_package_id + safety_review_id`
- fingerprint: source package id/digest + safety review id + safety feedback digest + safety policy version + revision policy version
- replay: return existing artifact
- conflict: fail closed without emitting a second revision
