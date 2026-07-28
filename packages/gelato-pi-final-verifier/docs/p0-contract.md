# @gelato/pi-final-verifier current contract

Status: resolver-backed verification and trusted package construction are active behind the original two-tool public surface.

## Public runtime surface

| Runtime name | Canonical name | Input boundary | Result |
|---|---|---|---|
| `pi_final_verifier.verify` | `gelato_final_verifier_verify` | Closed `binding` plus candidate/snapshot/evidence/safety refs and candidate digest | Persisted/read-back final-verification ref/digest and minimal V2 envelope |
| `pi_final_verifier.build_package` | `gelato_final_verifier_build_package` | Closed `binding` plus trusted `final_verification_ref` | Persisted/read-back package ref/digest/kind and minimal V2 envelope |

Retired recommendation flat names remain audit metadata only and are not callable aliases.

## Required call order

### 1. `verify`

1. Reject unknown/direct JSON fields and unsafe refs before resolver/store work.
2. Validate `binding` and resolve a trusted current/source lineage composite.
3. Validate the split attestations:
   - clinical safety persists source-only `SourceSafetyReviewAttestationV1`;
   - final verifier resolves separate current-aware `FinalVerifierLineageAttestationV1` with request echo, current identity, source identity, source-attestation digest, and trusted resolver attestation.
   - revision 0 remains explicit source-equals-current; revised packages require the immutable source package.
4. Resolve and bind the locked snapshot.
5. Resolve and validate the canonical evidence artifact, normalized items/exclusions, alias index, digests, statuses, timestamps, and trusted resolver attestation.
6. Require literal `recommendation_support`; for each `local_protocol` support, require a trusted active `SitePolicyAttestationV1` bound to site/policy/evidence/source identity and policy version.
7. Resolve safety feedback and prove source safety-review identity/policy plus exact per-source-candidate decision coverage.
8. Prove immutable revision projection, unique required seams/checks, and exact display-set binding.
9. Persist the final-verification semantic draft with put-if-absent, read back the one locally computed expected ref, validate canonical identity/body digest, and reject conflict/substitution/corruption.

### 2. `build_package`

1. Accept only the same `binding` and a grammar-valid trusted `final_verification_ref`.
2. Resolve the artifact once, validate its complete canonical body, digest, ref, binding, and checked refs.
3. If display was requested, re-check the complete atomic artifact/proof/store/ref/evidence/site-policy readiness gate before candidate resolution or package construction.
4. Resolve trusted candidate lineage, validate current/source identities against the artifact, and select exactly one package kind.
5. For `Recommendation`, copy only candidates named by exact digest-bound `display_candidate_ids`; require equality with the ready set and never emit a partial Recommendation.
6. Persist the package semantic draft with put-if-absent, read back the one locally computed expected ref, validate canonical identity/body digest, and return only validated ref/digest/kind details.

No proof, site policy, resolver attestation, deterministic store, or readback step is optional or caller-overridable.

## Operational and presentation status

Trusted details use `schema_version: "final_verifier_tool_envelope.v2"`.

| Condition | `execution_status` | `status` / `presentation_status` | Model-visible content | Ref continuity |
|---|---|---|---|---|
| Completed allow | `passed` | `passed` | `[FINAL VERIFICATION] display_allowed=true` | final-verification ref/digest retained |
| Completed non-display | `passed` | `blocked` | `[FINAL VERIFICATION] display_allowed=false` | final-verification ref/digest retained for HumanReview |
| Operational block/untrusted/incomplete | `blocked` or fallback | `blocked` | fixed blocked text | no fabricated persisted ref |
| Execution failure | `failed` | `failed` | fixed failed text | no fabricated persisted ref |
| Dependency unavailable | `unavailable` | `unavailable` | fixed unavailable text | no fabricated persisted ref |

`status` and `presentation_status` never expose model-facing `passed` for a completed non-display artifact. Fixed blocked/failed/unavailable text is not used for a trusted completed non-display artifact. Canonical model-visible output is rebuilt from validated V2 details, never from raw tool content.

Critical and noncritical blocks continue through final verification and can construct `HumanReview`; `critical_safety_block` must not cause an early stop before final-verifier/package construction.

## Recommendation and evidence invariants

- `display_candidate_ids` is empty unless every display candidate has an exact allow decision and every required seam/local proof passes exactly once.
- Revision may remove or downgrade only declared source candidates; it may not inject candidates or mutate retained action, patient-evidence, or knowledge-support projections.
- `Recommendation` items are derived only from exact `display_candidate_ids`, never from the entire candidate package or raw model text.
- Evidence aliases are accepted only when the canonical alias index resolves exactly one allowed item with matching item digest.
- Allowed evidence must be active, fresh, verified/not-applicable, not retracted/withdrawn, policy-allowed, not excluded, without exclusion markers, and include literal `recommendation_support`.
- `local_protocol` additionally requires trusted `SitePolicyAttestationV1`; caller assertions or normalized metadata cannot substitute for it.

## Deterministic atomic stores

The final-verification and package stores share the same protocol:

- Semantic ID/ref/idempotency fingerprint exclude `generated_at`.
- The store stamps `generated_at` only on first creation and preserves the first body on replay.
- The persisted body digest includes `generated_at`.
- Put results are closed to `created`, `replayed`, or `conflict`; alternate refs or extra fields are invalid.
- The caller resolves exactly the single locally computed expected ref after the write.
- Readback must match identity, fingerprint, semantic draft, timestamp grammar, and full body digest. Conflict, missing body, substitution, or corruption fails closed.

## Ref and no-network boundary

Refs are opaque identifiers only to trusted host resolvers/stores; this package does not fetch networks or open filesystem paths. Field-specific bounded grammars reject schemes, colon/path/traversal forms, backslashes/UNC, whitespace/control characters, prompt-injection/PHI-like values, Unicode lookalikes, empty suffixes, and overlength tokens before side effects.

`candidate_package_ref` supports canonical candidate/revision namespaces plus bounded compatibility forms, including exact `revision-ref-<token>` where `<token>` begins alphanumeric and contains at most 200 `[A-Za-z0-9._-]` characters total under the runtime grammar. It does not permit additional slashes, `..`, schemes, or arbitrary paths.

## Stable sanitized error categories

The following 16 values are the complete `FinalVerifierStableErrorCategory` union in `src/types.ts`:

| # | Category |
|---:|---|
| 1 | `final_verifier_lineage_resolver_error` |
| 2 | `final_verifier_lineage_validation_error` |
| 3 | `locked_snapshot_resolver_error` |
| 4 | `evidence_bundle_resolver_error` |
| 5 | `evidence_bundle_validation_error` |
| 6 | `site_policy_attestation_error` |
| 7 | `safety_feedback_resolver_error` |
| 8 | `source_safety_review_attestation_error` |
| 9 | `final_verification_store_write_error` |
| 10 | `final_verification_store_read_error` |
| 11 | `final_verification_store_integrity_error` |
| 12 | `final_verification_construction_error` |
| 13 | `final_verifier_package_construction_error` |
| 14 | `final_verifier_package_store_write_error` |
| 15 | `final_verifier_package_store_read_error` |
| 16 | `final_verifier_package_store_integrity_error` |

External results expose only stable categories/public codes and sanitized audit correlation metadata. They never expose raw exception messages, stack traces, secrets, attacker-controlled refs, or underlying clinical content. Integrity/corruption failures block; unreachable dependencies are unavailable; local deterministic construction failures fail.

## Package variants and disclaimer

The only package kinds are `Recommendation`, `HumanReview`, `Abstention`, `NeedMoreInformation`, and `ConflictEvidence`. Every persisted variant includes:

> For clinician review only. Not for autonomous order entry.
>
> 仅供临床人员审核，不用于自动下医嘱。

Tool/model-visible content never includes a package body.
