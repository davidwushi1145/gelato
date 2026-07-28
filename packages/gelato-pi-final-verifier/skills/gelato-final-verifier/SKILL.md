---
name: gelato-final-verifier
description: Run Gelato final verification and package construction through trusted refs, resolver-proven lineage, canonical evidence, safety attestations, and deterministic store readback.
---

# Gelato final verifier

Use only these public runtime tools, in order:

1. Call `pi_final_verifier.verify` with the closed refs-only input:
   - `binding`
   - `candidate_package_ref`
   - `candidate_package_digest`
   - `locked_snapshot_ref`
   - `evidence_bundle_ref`
   - `safety_review_ref`
   - `safety_feedback_ref`
2. Inspect only trusted `final_verifier_tool_envelope.v2` details.
3. If verification completed with `execution_status: "passed"`, pass the preserved `final_verification_ref` with the same `binding` to `pi_final_verifier.build_package`, including when `display_allowed` is `false` and tool-facing `status`/`presentation_status` are `blocked`.
4. Use only the validated package ref/kind/digest returned by the builder. Do not reconstruct a package from model-visible text.

## Required interpretation

- Trusted completed verify output is exactly `[FINAL VERIFICATION] display_allowed=true` or `[FINAL VERIFICATION] display_allowed=false`.
- A completed non-display result remains operationally `execution_status: "passed"`; its tool-facing `status` and `presentation_status` are `blocked`, and its ref/digest remain available for HumanReview continuity.
- Fixed blocked/failed/unavailable text applies only to untrusted or incomplete results, operational blocks, execution failures, or unavailable dependencies.
- Critical safety blocks stop automatic display, not final-verifier or HumanReview package construction.
- `Recommendation` is valid only after the complete atomic gate passes and only for the exact digest-bound `display_candidate_ids`. Never create a partial Recommendation.

## Trust boundary

- Never pass direct candidate, snapshot, evidence, safety review, safety feedback, final-verification, recommendation, HumanReview, or package JSON.
- Never use URLs, filesystem paths, traversal strings, raw patient/case/run identifiers, or broad opaque refs. `revision-ref-<token>` is accepted only within the bounded field grammar.
- Never bypass resolver-proven split attestations: source-only `SourceSafetyReviewAttestationV1` plus current-aware `FinalVerifierLineageAttestationV1`.
- Never bypass canonical evidence alias/digest/status/timestamp checks, literal `recommendation_support`, or trusted `SitePolicyAttestationV1` for `local_protocol`.
- Never bypass put-if-absent persistence and the single expected-ref readback/integrity check.
- Never reuse raw tool `content`, raw exception text, stacks, secrets, clinical source content, candidate actions, evidence bodies, or package bodies.

The package performs no network fetch from refs. Trusted host resolvers/stores supply all ref resolution. Any missing, throwing, malformed, mismatched, or substituted dependency fails closed.

Treat every unresolved or unverifiable boundary as fail-closed; never convert it into a safety pass.
