# @gelato/pi-final-verifier

Fail-closed, refs-only final verification and clinician-facing package construction for Gelato.

## Public tools

Call the tools in this order:

1. `pi_final_verifier.verify`
   - Accepts only the closed `binding` plus trusted refs/digests.
   - Resolves and validates current/source candidate lineage, locked snapshot, canonical evidence, source safety review attestation, safety feedback, and any required site-policy attestation.
   - Persists and reads back a deterministic final-verification artifact before returning a usable `final_verification_ref` and digest.
2. `pi_final_verifier.build_package`
   - Accepts only `binding` and the trusted `final_verification_ref` returned by a completed verification.
   - Revalidates the stored artifact and candidate lineage, selects one package kind, then persists and reads back the package before returning its ref/digest.

The package does not dereference URLs, paths, or raw clinical payloads. Resolution is a no-network, ref-only trust boundary supplied by trusted host resolvers and stores. Missing, throwing, malformed, substituted, or unverifiable dependencies fail closed; neither tool permits callers or model-visible text to bypass proof, site policy, deterministic storage, or expected-ref readback.

## V2 tool envelope and model-visible output

Every trusted tool result uses `schema_version: "final_verifier_tool_envelope.v2"` (`FinalVerifierToolEnvelopeV2`). These fields are intentionally separate:

- `execution_status`: operational artifact/tool execution state.
- `status` and `presentation_status`: model-facing/tool-consumer state derived from `execution_status` and `display_allowed`.

A trusted completed verification has `execution_status: "passed"` and exactly one of these model-visible texts:

```text
[FINAL VERIFICATION] display_allowed=true
[FINAL VERIFICATION] display_allowed=false
```

For the completed non-display path, `status` and `presentation_status` are `blocked`, but the trusted `final_verification_ref` and `final_verification_digest` remain available in details so `build_package` can preserve HumanReview continuity. Critical and noncritical safety blocks do not terminate before final verification/package construction.

Fixed blocked/failed/unavailable text is reserved for untrusted or incomplete results, operationally blocked results, execution failures, or unavailable dependencies. Canonical output is reconstructed only from validated V2 details; raw `content`, raw exception messages, stacks, secrets, clinical records, candidate actions, evidence bodies, and package bodies are never reused for model-visible output.

## Recommendation safety boundary

`Recommendation` is constructed only after the complete atomic readiness gate passes. Its items come only from the exact digest-bound `display_candidate_ids` set. The verifier proves per-candidate allow coverage, immutable revision projection, the unique required seams, canonical evidence eligibility, and trusted storage integrity before that set can be non-empty. Partial Recommendation construction is forbidden.

The lineage contract is split:

- Clinical safety review persists source-only `SourceSafetyReviewAttestationV1`.
- Final verifier resolves a separate, current-aware `FinalVerifierLineageAttestationV1` composite. An unrevised revision-0 package still binds source identity equal to current identity.

Evidence must use the canonical bundle, alias index, item/source digests, status and timestamp policy, and the literal allowed use `recommendation_support`. Any `local_protocol` support additionally requires a trusted `SitePolicyAttestationV1` bound to the evidence/source identity and active policy window.

Artifact and package semantic identity excludes `generated_at`. The store stamps the first valid timestamp; the persisted body digest includes that timestamp. Each caller writes with `putIfAbsent`, then performs one readback of the single locally computed expected ref and rejects conflicts, substitutions, malformed bodies, or digest mismatches.

Candidate refs support only the field-specific bounded grammars, including bounded `revision-ref-<token>` compatibility. URL/path/traversal, whitespace/control, Unicode-lookalike, PHI/PII-like, prompt-injection-like, empty, and overlength refs are rejected before resolver/store calls.

## Package variants and disclaimer

The builder can persist one of:

- `Recommendation`
- `HumanReview`
- `Abstention`
- `NeedMoreInformation`
- `ConflictEvidence`

Every stored variant carries the bilingual disclaimer:

> For clinician review only. Not for autonomous order entry.
>
> 仅供临床人员审核，不用于自动下医嘱。

## Verification

From the repository root:

```bash
npm run typecheck:final-verifier
npm run build:final-verifier
npm run test:final-verifier
npm run pack:audit:final-verifier
npm pack --dry-run --json --ignore-scripts -w @gelato/pi-final-verifier
npm pack --dry-run --json -w @gelato/pi-final-verifier
```

The pack contract is an exact 47-file set. See [`docs/pack-audit.md`](docs/pack-audit.md) for the clean-build requirement, complete path list, and evidence format.
