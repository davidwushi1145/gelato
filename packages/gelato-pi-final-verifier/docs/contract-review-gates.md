# Final verifier contract review gates

These gates audit contract freeze points. Approval never weakens refs-only trust, no-network resolution, no-safety-pass behavior, evidence/site-policy proof, deterministic storage, canonical rendering, redaction, or HumanReview continuity.

Each gate requires two approvals from distinct reviewer roles. Duplicate-role approvals do not freeze a gate.

## `tool-name-convergence.v1`

Review:

- Runtime tools are exactly `pi_final_verifier.verify` and `pi_final_verifier.build_package`.
- Canonical names are exactly `gelato_final_verifier_verify` and `gelato_final_verifier_build_package`.
- Retired recommendation flat names remain non-callable audit metadata.

## `prompt-abstention-policy.v1`

Review:

- Structured indication and canonical evidence are mandatory before display.
- Trusted completed allow/non-display output is exactly `[FINAL VERIFICATION] display_allowed=true|false`.
- Fixed blocked/failed/unavailable text is limited to untrusted/incomplete, operational failure, or dependency-unavailable paths.
- Raw content cannot become canonical model-visible output.
- Bilingual disclaimer, no-medical-advice, and no-order-entry requirements remain mandatory.

## `unique-required-seams.v1`

Review:

- Each required seam and local proof check has exactly one authoritative result; duplicate/conflicting observations fail.
- Per-candidate safety decisions cover every source actionable candidate exactly once.
- The proof set includes current/source canonical identity, immutable revision projection, display-set binding, evidence eligibility, and store readiness.
- A critical safety block stops auto-display but does not terminate final-verifier/HumanReview construction.

## `split-lineage-source-package.v1`

Review:

- Clinical safety persists source-only `SourceSafetyReviewAttestationV1`.
- Final verifier resolves a separate current-aware `FinalVerifierLineageAttestationV1` bound to request/current/source/source-attestation digest.
- Revised resolution includes the immutable `source_package`; digest-only provenance is insufficient.
- Revision 0 explicitly proves source identity equal to current identity even when `source_package` is omitted.

## `display-candidate-set.v1`

Review:

- `display_candidate_ids` is exact, sorted, unique, digest-bound, and empty on every non-display path.
- `Recommendation` is constructed only from those IDs after complete atomic readiness.
- Builder equality-checks the set against the resolver-proven ready set and cannot construct a partial Recommendation.

## `evidence-site-policy.v1`

Review:

- Canonical evidence artifact, normalized rows, alias index, item/source digests, statuses, timestamps, and resolver attestation agree.
- Allowed evidence includes literal `recommendation_support`.
- `local_protocol` requires active trusted `SitePolicyAttestationV1` bound to site/policy/evidence/source identity and policy version.
- Caller-normalized rows or raw citations cannot substitute for trusted derivation.

## `store-round-trip.v1`

Review:

- Semantic identity excludes `generated_at`; first write stamps and preserves time.
- Persisted body digest includes time.
- Put-if-absent returns only `created`, `replayed`, or `conflict` and cannot choose an alternate ref.
- Artifact/package callers perform one readback of the locally computed expected ref and validate canonical identity, fingerprint, semantic body, and digest.
- Missing, substituted, corrupt, conflicting, or malformed records fail closed without usable refs.

## Review record

```yaml
gate_id: tool-name-convergence.v1 | prompt-abstention-policy.v1 | unique-required-seams.v1 | split-lineage-source-package.v1 | display-candidate-set.v1 | evidence-site-policy.v1 | store-round-trip.v1
reviewer_role: architect | critic | clinical_safety_reviewer | schema_contract_reviewer
reviewer_id: <human-or-agent-id>
verdict: approve | changes_requested
reviewed_at: <RFC3339 timestamp>
artifact_ref: <review artifact path/ref>
```
