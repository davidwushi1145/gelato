# `pi_final_verifier.verify`

Resolver-backed, refs-only final verification.

## Public arguments

The closed input contains:

- `binding`
- `candidate_package_ref`
- `candidate_package_digest`
- `locked_snapshot_ref`
- `evidence_bundle_ref`
- `safety_review_ref`
- `safety_feedback_ref`

Direct artifacts, unknown keys, URL/path/traversal refs, raw identifiers, and PHI/PII-like or prompt-injection-like refs are rejected before resolver/store calls. Bounded `revision-ref-<token>` is supported only by the exact candidate-ref grammar; it is not a general path or opaque-ref escape hatch.

## Trusted execution order

1. Validate binding and refs.
2. Resolve/validate current-aware `FinalVerifierLineageAttestationV1` and its source-only `SourceSafetyReviewAttestationV1`; revision 0 binds source identity equal to current, while revisions require immutable source-package proof.
3. Resolve/validate locked snapshot.
4. Resolve/validate canonical evidence bundle, normalized allowed/excluded rows, aliases, item/source digests, status/timestamp policy, and literal `recommendation_support`.
5. Resolve trusted `SitePolicyAttestationV1` for every `local_protocol` support.
6. Resolve safety feedback; prove exact source-candidate decision coverage and safety-review/policy lineage.
7. Prove immutable revision projection, unique required seams/local checks, and exact display-candidate binding.
8. Write the semantic artifact with put-if-absent, then read back the single locally computed expected ref and validate identity/fingerprint/body digest.

The package performs no network or filesystem dereference. Trusted host resolvers/stores are mandatory. No caller or model output can bypass lineage, proof, evidence/site-policy, persistence, or readback.

## Result envelope

Trusted output uses `schema_version: "final_verifier_tool_envelope.v2"`.

- `execution_status` is operational.
- `status` and `presentation_status` are derived for tool/model consumers.

Trusted completed output is exactly:

```text
[FINAL VERIFICATION] display_allowed=true
```

or:

```text
[FINAL VERIFICATION] display_allowed=false
```

For completed non-display, `execution_status` remains `passed`; `status` and `presentation_status` are `blocked`; the trusted `final_verification_ref` and digest are retained for `build_package` and HumanReview continuity. Critical safety blocks do not stop before final-verifier/package construction.

Fixed failure text is reserved for untrusted/incomplete, operationally blocked, failed, or unavailable paths:

```text
blocked: final verification is blocked
failed: final verification could not complete
unavailable: final verifier is unavailable for this tool call
```

Raw `content` is never reused. Decision, statuses, refs/digests, stable codes, audit ID, and policy tags remain validated details; raw exceptions, stacks, secrets, clinical bodies, candidate actions, and evidence are not exposed.

## Display and storage invariants

- `display_candidate_ids` is non-empty only for a complete allow path and is exact, sorted, unique, and digest-bound.
- Every required seam/local proof must pass exactly once; duplicate or conflicting check results fail closed.
- Semantic artifact identity excludes `generated_at`; the store stamps first-write time, and `final_verification_digest` covers the stored body including that time.
- Put conflict, missing readback, alternate ref, substitution, malformed timestamp/body, or digest mismatch cannot return a usable verification ref.

## Stable error categories

The complete 16-category taxonomy is defined in [`../p0-contract.md`](../p0-contract.md#stable-sanitized-error-categories) and must remain identical to `FinalVerifierStableErrorCategory` in `src/types.ts`. Verify-stage categories include lineage resolver/validation, locked snapshot resolver, evidence resolver/validation, site-policy attestation, safety-feedback resolver, source-safety attestation, final-verification store write/read/integrity, and final-verification construction. Results expose stable categories only, never raw exception text.
