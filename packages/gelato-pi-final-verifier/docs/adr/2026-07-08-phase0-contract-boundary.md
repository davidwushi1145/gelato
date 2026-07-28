# ADR: FV-0 contract boundary

**Historical / Superseded.** This ADR records the initial registration-only boundary. The active contract is [`../p0-contract.md`](../p0-contract.md).

## Historical decision

Create the `@gelato/pi-final-verifier` package and registration surfaces with two public runtime names, while keeping the initial implementation fail closed until resolver-proven verification and package construction existed.

## Historical rationale

The final verifier is the clinician-facing gatekeeper after planner and safety review. The initial boundary established tool names and pack surfaces without implying safety approval or emitting clinician-facing package artifacts before trusted resolver/store contracts were implemented.

## Superseding decision

The package now provides resolver-backed `pi_final_verifier.verify` and trusted `final_verification_ref`-backed `pi_final_verifier.build_package`. Current status, V2 envelope semantics, proof/site-policy requirements, split attestations, deterministic store integrity, canonical rendering, and HumanReview continuity are defined only in [`../p0-contract.md`](../p0-contract.md).
