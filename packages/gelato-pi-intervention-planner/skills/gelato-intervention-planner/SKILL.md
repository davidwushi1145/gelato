---
name: gelato-intervention-planner
description: Use Gelato intervention planner trusted context, governed matcher, CandidatePackageV1 generation, readiness ranking, and candidate-only planning artifacts without clinical safety approval or final recommendation.
---

Use only the five public runtime tools:

1. `pi_intervention_planner.build_context`
2. `pi_intervention_planner.match_governed_claims`
3. `pi_intervention_planner.generate_candidates`
4. `pi_intervention_planner.rank_candidates`
5. `pi_intervention_planner.revise_from_safety`

Rules:

- `ResolvedPlannerInputsV1` is host/factory closure-injected only, never a public tool argument.
- Do not pass `context_mode`, `claim_match`, `guideline_match`, resolver attestations, or direct trusted DTOs as public JSON inputs.
- Use `planner_context_ref` for production `match_governed_claims` and `generate_candidates`; direct `planner_context` is explicit non-production compatibility only.
- Treat matcher output as explanatory/non-authoritative only; `generate_candidates` recomputes with the internal canonical matcher on trusted context.
- Use `candidate_package_ref` for production `rank_candidates`; direct `candidate_package` is explicit non-production compatibility only.

- Use `candidate_package_ref` + `safety_feedback_ref` for production `revise_from_safety`; direct package/feedback JSON is explicit dev/test compatibility only and must carry a compat warning.
- Safety revision may only revise/remove existing candidates by `candidate_id`; it must not introduce new actions or change retained candidate action, patient evidence refs, or knowledge support.
- Interpret revised planning outcomes by bucket priority: ready → actionable, missing-information → missing_information, reference-only → reference_only, otherwise abstain.
- Treat `revision_number`, `supersedes_package_id`, and `revision_metadata` as the revision contract; do not invent a separate `revision`/`revision_number` dual field.
- Do not submit both a ref and direct JSON for the same artifact.
- Ready/actionable candidates require both allowlisted patient evidence and governed knowledge support.
- Missing structured governed payload, RAG/literature, cohort memory, hypothesis-generating evidence, and reference-only material must not become actionable.
- Ranking must keep `safety_status = "unreviewed"`.
- Do not call safety/final-verifier tools from this package.
- Do not place orders or present planner artifacts as final clinical decisions.
