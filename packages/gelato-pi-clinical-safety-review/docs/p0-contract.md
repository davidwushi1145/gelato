# P0 contract

P0 exposes exactly one public runtime tool: `pi_clinical_safety_review.site_check` (canonical `gelato_clinical_safety_review_site_check`).

> Review candidate clinical safety and optional governed regional guideline-based feasibility. This stage does not verify hospital inventory, formulary, equipment/capacity, scheduling, payer approval, or other site-level operational availability.

The user-facing optional capability is the **regional guideline feasibility proxy**. It is not a hospital/site check and must never be described as verifying site-level availability.

## Trust and output boundaries

Public arguments are refs-only and closed: `binding`, candidate/snapshot/evidence refs, and optional `safety_context_ref` plus `request_strict_safety_context`. Candidate packages, snapshots, evidence, regional claims, safety contexts, and feedback objects come only from host-owned resolver/store seams. The agent-core composition root owns the active regional profile and injects one shared safety-policy version into clinical safety and planner; caller policy, source, context, and authority overrides are ignored.

The result is `AgentToolResult<ClinicalSafetyReviewToolDetails>` with `status` in `passed | blocked | failed | unavailable`. A completed review persists exact planner-facing `SafetyFeedbackV1` and a source-only attestation, then returns refs-only downstream handoff data after trusted readback. A critical block remains nonterminal to the final verifier; resolver, integrity, or persistence failures fail closed without a usable handoff.

## Regional modes and policy versions

- `disabled`: current production default; no regional audit and exact legacy clinical-review identity.
- `audit_only_v1`: explicit trusted private profile. It validates dedicated host context, records the regional proxy audit, reports `site_verification_status: "not_performed"`, and leaves planner decisions unchanged.
- `decisioning_v1`: explicit trusted private profile only. It requires resolver-proven context and an exact host-owned `safety_policy.v2` pairing in clinical safety and planner. Implicit/default selection, v1 policy, missing context, or mismatch fails closed.
- Any other mode is rejected with `regional_feasibility_mode_invalid`.

Disabled and audit-only pair `safety_policy.v1` in clinical safety and planner. Explicit decisioning pairs `safety_policy.v2` in both from one composition-owned profile. Regional policy evaluation remains `regional_feasibility_policy.v1`.

Regional fail-closed codes include:

| Code | Result/meaning |
| --- | --- |
| `REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE` | `unavailable`; dedicated host context/resolver/clock is absent or unavailable. |
| `REGIONAL_FEASIBILITY_CONTEXT_REJECTED` | `blocked`; context shape, lifetime, binding, digest, or regional content failed integrity validation. |

## Explicit profile and rollback

The public tool cannot activate a profile. Agent-core defaults to `disabled`; a trusted private host may explicitly select audit-only or decisioning. Decisioning is accepted only with the composition-owned v2 pairing and a valid context ref. This technical path does not self-authorize external production deployment.

Rollback is host-controlled return to `disabled`, followed by byte-identical legacy-behavior verification. No separate rollout ledger, approval artifact, or data migration is required by this package contract.
