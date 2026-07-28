# @gelato/pi-final-verifier changelog

## 0.1.0

- Implemented the refs-only resolver-backed `pi_final_verifier.verify` flow and trusted `final_verification_ref`-backed `pi_final_verifier.build_package` flow.
- Migrated model/tool output to `final_verifier_tool_envelope.v2`, separating operational `execution_status` from derived `status` and `presentation_status`.
- Preserved completed non-display `final_verification_ref`/digest details while exposing only `[FINAL VERIFICATION] display_allowed=false`, enabling critical and noncritical HumanReview continuity.
- Restricted Recommendation construction to exact digest-bound `display_candidate_ids` after complete atomic proof, evidence, site-policy, lineage, and store-readback readiness.
- Split source-only `SourceSafetyReviewAttestationV1` from current-aware `FinalVerifierLineageAttestationV1`; revision 0 remains explicitly source-equals-current.
- Added canonical evidence bundle/alias/digest/status/timestamp enforcement, literal `recommendation_support`, and trusted `SitePolicyAttestationV1` requirements for `local_protocol` evidence.
- Added deterministic put-if-absent stores: semantic identity excludes `generated_at`, first-write time is retained, body digests include time, and callers read back only the locally computed expected ref.
- Added bounded `revision-ref-<token>` compatibility without restoring broad URL/path/opaque-ref acceptance.
- Added 16 stable sanitized error categories and fixed fail-closed output; raw exceptions, raw tool content, clinical payloads, and partial Recommendation output are not exposed.
- Defined the release pack as an exact 47-file clean-build set and retained the original FV-0 ADR only as a superseded historical record.

No weak compatibility route accepts legacy single-status envelopes, monolithic attestations, caller-normalized evidence, alternate store refs, raw content reconstruction, or bypasses of proof/site-policy/store/readback checks.
