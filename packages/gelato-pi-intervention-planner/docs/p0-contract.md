# @gelato/pi-intervention-planner contract

Status: Approved for phased implementation. The current slice implements trusted context construction, public explanatory governed-claim matching, resolver-proven `CandidatePackageV1` generation, readiness-only ranking, and immutable safety-feedback revision. Final recommendation behavior remains intentionally out of scope.

## Public runtime tools

The only callable public runtime names are:

1. `pi_intervention_planner.build_context`
2. `pi_intervention_planner.match_governed_claims`
3. `pi_intervention_planner.generate_candidates`
4. `pi_intervention_planner.rank_candidates`
5. `pi_intervention_planner.revise_from_safety`

Retired names (`oncoloop_intervention_context_build`, `oncoloop_guideline_match`, `oncoloop_intervention_candidates_generate`, `oncoloop_intervention_context_rank`, `oncoloop_intervention_revision_from_safety`) remain registry/audit metadata only and must not resolve as callable tools.

## Trust boundary

- Public tool arguments are ordinary caller JSON and are not trusted.
- `ResolvedPlannerInputsV1` is injected only through a tool factory / host closure (`trustedPlannerInputResolver`), never as a public tool parameter.
- Production default disables direct-JSON compatibility paths. Missing trusted resolvers return `execution_status = "unavailable"`; resolver-proven but inconsistent artifacts return `execution_status = "blocked"`.
- Production `match_governed_claims` and `generate_candidates` resolve only host-proven `planner_context_ref` values through `trustedPlannerContextResolver` / `trustedPlannerContextStore.resolve`; direct `planner_context` JSON is blocked by default and may be enabled only for explicit non-production compatibility with full `PlannerContextV1` schema + digest validation.
- Production `rank_candidates` resolves only host-proven `candidate_package_ref` values through `trustedCandidatePackageResolver` / `trustedCandidatePackageStore.resolve`; direct `candidate_package` JSON is blocked by default and may be enabled only for explicit non-production compatibility with canonical package id/digest validation.
- Production `revise_from_safety` accepts only `binding`, `candidate_package_ref`, and `safety_feedback_ref`. The source package and safety feedback must both be resolved by trusted host resolver/store seams. Direct `candidate_package` / `safety_feedback` JSON is explicit dev/test compatibility only (`allowDirectRevisionCompat`) and returns a compat warning.
- `planner_context_ref` and `planner_context` are mutually exclusive. `candidate_package_ref` and `candidate_package` are mutually exclusive. For safety revision, `candidate_package_ref`/`safety_feedback_ref` are mutually exclusive with direct JSON. Ref+direct combinations fail closed before either side is trusted.
- Digest values are meaningful only when produced and bound by the trusted host/store resolver. Caller-submitted object+digest pairs do not establish authenticity.

## Current runtime behavior

- `build_context`: accepts refs + `PlannerRunBindingV1`; resolves only via trusted host closure; validates resolver attestation, locked snapshot fields/digests, and trusted evidence bundle artifacts; then returns a deterministic `PlannerContextV1`. Missing structured governed payloads are classified in `source_partitions` / `missing_prerequisites` / `warnings` as `reference_only`, `missing_prerequisites`, or `abstain`.
- `match_governed_claims`: resolves trusted context by ref, recomputes deterministic canonical matches, and returns typed public explanatory `GovernedClaimMatchResultV1`. Its output is explicitly non-authoritative and cannot be supplied back as authority for candidate generation.
- `generate_candidates`: resolves trusted context by ref, validates binding/lineage/digests, calls the internal canonical matcher directly on resolver-proven context, and emits a complete `CandidatePackageV1`. Direct context is explicit non-production compatibility only and emits a compat warning.
- `rank_candidates`: resolves trusted package by ref, validates schema + canonical `candidate_package_id` + `package_digest` + binding/bucket invariants, then ranks readiness buckets only. Direct package JSON is explicit non-production compatibility only and emits a compat warning.
- `revise_from_safety`: resolves source package and `SafetyFeedbackV1` by trusted refs, validates source package canonical id/digest, binding, snapshot/evidence/objective digests, safety-feedback digest, lineage, candidate ids, duplicate decisions, and safety policy version; then creates a new immutable `CandidatePackageV1` with `revision_number + 1`, `supersedes_package_id`, and `revision_metadata`. The source package is not mutated.

## Candidate identity and package digest contract

- `candidate_id` excludes `generated_at`, package digest, and uncontrolled wall-clock time.
- Retained candidates keep stable `candidate_id`, clinical `action`, patient evidence refs, and knowledge support through safety revision.
- `generated_at` comes from a trusted runtime clock injection; tests use a fixed clock.
- `candidate_package_id` is derived from explicit semantic package fields and `revision_number`; it excludes `generated_at` and `package_digest`.
- `package_digest` covers the actual complete package payload, including `generated_at`, and excludes only `package_digest` itself to avoid circularity.

## Safety revision decision table

Safety feedback is applied per candidate. A candidate may have at most one decision; duplicate or unknown candidate decisions fail closed. Safety feedback cannot introduce a new clinical action.

| Safety decision | Candidate effect | Tracking effect |
| --- | --- | --- |
| `allow` | Keep candidate unchanged; bucket unchanged. | Adds `safety_decision_allow` reason code. |
| `warn` | Keep candidate and bucket; append safety questions/reason-derived prompts. | Adds candidate id to `revision_metadata.downgraded_candidate_ids`. |
| `require_review` | Keep candidate, move ready candidates to `blocked_by_missing_information`, set `requires_safety_review = false`, and add requested information/safety questions. | Adds candidate id to `downgraded_candidate_ids`; downstream review remains required. |
| `block` | Remove candidate from revised package. | Adds candidate id to `removed_candidate_ids` and reason codes to `block_reason_codes`. |
| `abstain` | Remove the original clinical action candidate rather than retaining it as actionable. | Adds candidate id to `removed_candidate_ids`. |

The revised planning outcome is derived from final buckets in priority order: `ready_for_safety_review` → `actionable_candidates`; else `blocked_by_missing_information` → `missing_information`; else `reference_only` → `reference_only`; else `abstain`.

## Revision idempotency

- The idempotency key is `source_candidate_package_id + safety_review_id`.
- The revision store must provide atomic `putIfAbsent` behavior so concurrent callers cannot create two different revisions for the same key.
- The canonical idempotency fingerprint covers source package id, source package digest, safety review id, safety feedback digest, safety policy version, and revision policy version.
- Replays return the original artifact; fingerprint conflicts fail closed and do not emit a second differing revision.

## Candidate construction rules

- `ready_for_safety_review` candidates require both allowlisted patient evidence and governed knowledge support.
- Missing prerequisites produce `blocked_by_missing_information` candidates without action payloads and without safety-review requirement.
- Reference-only, RAG/literature, cohort memory, hypothesis-generating material, excluded/conflicting material, and abstain sources do not upgrade to actionable candidates.
- Every candidate belongs to exactly one readiness bucket.

## Contract dependencies

The contract depends on shared schemas from `@gelato/schemas`:

- canonical JSON / SHA-256 digest primitives,
- planner runtime name registry,
- evidence bundle artifact identity/ref/digest helpers,
- shared patient-evidence predicate,
- `PlannerRunBindingV1`, `PlannerContextV1`, `GovernedClaimMatchResultV1`, `PlannerCandidateV1`, `CandidateReadinessBucketsV1`, `CandidatePackageV1`, `RankCandidatesResultV1`, and `SafetyFeedbackV1`,
- V1 candidate/package id, package digest, safety feedback digest, and safety revision fingerprint helpers.

## Candidate-only safety boundary

The package never approves care, places orders, calls clinical safety review, runs final verification, or emits a final recommendation package. `rank_candidates` always emits `RankCandidatesResultV1.safety_status = "unreviewed"`; safety revision records downstream review requirements but still emits only a revised candidate package, not a care decision.
