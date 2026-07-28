# `pi_final_verifier.build_package`

Trusted clinician-facing package builder backed by a persisted final-verification artifact.

## Public arguments

The closed input contains only:

- `binding`
- `final_verification_ref`

The builder does not accept caller-supplied decisions, display sets, candidate/action JSON, safety content, package kind, recommendation items, or package bodies.

## Trusted execution order

1. Reject an unsafe `final_verification_ref` before store/resolver work.
2. Resolve the artifact by the requested ref and validate schema, binding, checked refs, canonical identity, fingerprint, timestamp, and body digest.
3. If the artifact did not pass, preserve its source execution status and evidence without validating a disclaimer or accessing candidate/package stores.
4. Validate the exact bilingual disclaimer for a passed artifact.
5. If the artifact requests display, require complete atomic artifact/proof/store/ref/evidence/site-policy readiness before resolving candidate lineage or constructing a package.
6. Resolve trusted candidate lineage and bind current/source identities to the artifact.
7. Select exactly one of `Recommendation`, `HumanReview`, `Abstention`, `NeedMoreInformation`, or `ConflictEvidence`.
8. Build a semantic draft, write with put-if-absent, read back the single locally computed expected package ref, and validate canonical identity/fingerprint/body digest.

No artifact/store/readback, proof, lineage, evidence, or site-policy check can be bypassed by caller content.

## Exact Recommendation set

`Recommendation` is available only when the artifact is a completed `allow_display` result, `display_allowed` is true, all required seams/local proofs pass exactly once, and atomic readiness is complete.

Recommendation items come only from exact digest-bound `display_candidate_ids`. The builder requires that set to equal the resolver-proven `ready_for_safety_review` set and copies each selected candidate's immutable action/evidence projection. It never falls back to all candidates and never emits a partial Recommendation.

## HumanReview continuity

A trusted completed non-display verification has tool-facing `status`/`presentation_status: "blocked"` but retains its `final_verification_ref`/digest. Passing that ref to the builder permits `HumanReview` construction for `safety_block`, `critical_safety_block`, `revision_required`, or `verification_blocked`.

Critical safety blocks stop automatic display but must continue through final verification and produce `HumanReview` with `review_reason: "critical_safety_block"`; they cannot terminate early.

## Deterministic package store

- Package semantic ID/ref/fingerprint exclude `generated_at`.
- The store stamps time on first creation and preserves the first body on replay.
- `package_digest` includes the stored `generated_at`.
- The write result cannot supply an alternate ref and is closed to `created`, `replayed`, or `conflict`.
- The builder resolves exactly the locally computed expected ref once and rejects missing, substituted, corrupt, conflicting, or malformed records.

Successful model-visible output is reconstructed from validated fields only:

```text
package_ref:<validated_package_ref> package_kind:<validated_package_kind> status:passed
```

Package contents remain in trusted storage. Failed/unavailable/blocked paths use fixed failure text; raw content and raw exception text are never reused or exposed.

## Disclaimer

Every stored package variant contains:

> For clinician review only. Not for autonomous order entry.
>
> 仅供临床人员审核，不用于自动下医嘱。

## Stable error categories

The complete 16-category taxonomy is listed in [`../p0-contract.md`](../p0-contract.md#stable-sanitized-error-categories). Builder-stage categories include lineage resolver/validation, final-verification store read/integrity, package construction, and package store write/read/integrity. Only stable sanitized categories/public codes may escape; exceptions, stacks, secrets, raw refs, candidate actions, and package bodies do not.
