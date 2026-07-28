# pi_intervention_planner.match_governed_claims

Public parameters:

- `binding: PlannerRunBindingV1`
- `planner_context_ref` for production/default matching
- `planner_context` only under explicit non-production compatibility (`allowDirectPlannerContextCompat`) with full `validatePlannerContextV1` validation

Production/default behavior:

- direct caller-supplied `planner_context` is blocked as `direct_planner_context_untrusted`;
- `planner_context_ref` must resolve through a host-injected `trustedPlannerContextResolver` or `trustedPlannerContextStore.resolve`;
- the resolved context must match `binding` and its deterministic digest must recompute correctly;
- matching is performed by the internal deterministic canonical matcher (`matchGovernedClaimsCanonicalV1`).

Organ-function threshold matching:

- numeric threshold comparison is allowed only after unit compatibility is established;
- exact normalized units compare directly;
- the only P1 cross-unit conversion is creatinine `mg/dL` ↔ `µmol/L` / `umol/L`, with the patient value converted into the governed threshold unit before comparison;
- unknown, empty, or unrecognized units are `missing_prerequisites`;
- recognized but unsupported cross-unit pairs are `conflicts`;
- incomparable organ-function evidence never appears in `satisfied_predicates` and cannot drive `ready_for_safety_review` candidates.

Output:

- returns `GovernedClaimMatchResultV1` as `governed_claim_match`;
- marks `authoritative_for_candidate_generation: false` and `result_role: "public_explanatory_non_authoritative"`;
- classifies governed material into `matches`, `missing_prerequisites`, `conflicts`, `reference_only`, or `abstain`;
- never emits `guideline_match`, `claim_match`, `PlannerCandidateV1`, or `CandidatePackageV1`.

Future candidate generation must recompute by calling the same internal canonical matcher on trusted context. It must not consume the public matcher result as authority.
