# ADR: Phase 0 contract boundary for `pi-clinical-safety-review`

- Status: accepted
- Date: 2026-06-26
- Context: `clinical-safety-review-plan-v2.md` §2–§11, §18

## Context

`pi-clinical-safety-review` reviews planner candidates and hands feedback to the intervention planner's `revise_from_safety`, which fail-closed validates and independently re-digests that feedback. The safety package must conform to already-merged, already-tested planner contracts rather than invent parallel ones. This ADR records the P0 boundary decisions.

## Decision 1 — `SafetyFeedbackV1` is import-only

The planner-facing DTO is imported verbatim from `@gelato/schemas` (`SafetyFeedbackV1` / `SafetyCandidateDecisionV1`) and is never redefined or extended in this package.

- `validateSafetyFeedbackV1` rejects unknown top-level/decision keys, forbids `action`/`action_payload` inside a decision, requires `sha256:`+64-hex digests, and bounds `decisions` to 1..100.
- The planner independently recomputes `computeSafetyFeedbackDigestV1`, so any extra field would change the canonical JSON and trigger `safety_feedback_digest_mismatch`.

Consequences: the feedback digest is NOT embedded in the DTO (it lives in the store envelope); empty optional decision arrays are omitted rather than set to `[]` (R6) so the digest is path-independent; internal `suggested_revision` stays on the audit `SafetyCheckResultV1` and is dropped (or transformed into `added_safety_questions` / `requested_information` / `reason_codes`) when building feedback. The fat `SafetyReviewPackageV1` audit artifact is allowed to carry richer data but is written to the audit store only and never inlined into model-facing `details` (R4).

## Decision 2 (D1) — shared `TrustedSafetyFeedbackStore`

The producer (`site_check.put`) and consumer (planner `revise_from_safety.resolve`) use the SAME `TrustedSafetyFeedbackStore` interface, now hoisted to `@gelato/schemas` (`TrustedSafetyFeedbackStore` / `TrustedSafetyFeedbackResolverArgs` / `TrustedSafetyFeedbackResolution`). `put(feedback) -> safety_feedback_ref` and `resolve({ ref, binding, source_candidate_package_id })` are the two ends of one interface, so the `safety_feedback_ref` is a governed handoff, not a copied blob. `resolve` fails closed on `source_candidate_package_id` mismatch; a missing store yields `unavailable`, never `passed`.

## Decision 3 (D2) — reuse the planner's input resolvers; snapshot stays generic

Input resolution reuses the planner's resolver shapes (candidate package + merged snapshot/evidence) so the safety package inherits the host's existing wiring and identical binding/digest validation semantics. The locked snapshot is typed `unknown` at the resolver boundary: only the fields the checks actually read (allergies, active medications, observations/biomarkers, planned doses) are structurally extracted (`extractSnapshotView`). The package does NOT hard-depend on patient-state's `LockedPatientStateSnapshot`. Extraction reads BOTH a flat stub shape and the real patient-state `StateAtom[]` channels (codes under `atom.normalized.code`); an allergy or active-medication atom that carries no resolvable code is surfaced as an unresolved fact so the allergy/interaction/peri-procedure checks fail closed to `require_review` rather than silently allow. The resolved snapshot must be locked (`locked === true`), carry non-empty `snapshot_id` / `state_version` / `validation_id`, and match the binding `patient_id`, `snapshot_id`, and `snapshot_digest` — mirroring the planner's own `requireLockedSnapshot` boundary — or it fails closed. A resolved evidence bundle, when returned, must likewise match the binding `evidence_bundle_id` / `evidence_bundle_digest`.

## Decision 4 — single public `site_check`

P0 exposes exactly one public runtime tool, `pi_clinical_safety_review.site_check`. All normalize/check evaluators are internal (`src/checks/**`). The v0.5 flat `*_tool` names and the bare aggregate names are retired/audit-only (never callable, not canonical aliases). This mirrors the already-shipped sibling packages (patient-state, planner) and keeps the model-facing surface minimal.

## Status of P0 internal checks

The internal check matrix is implemented as deterministic, fixture-governed evaluators (no live rule engine): drug allergy, drug interaction, dose range, renal/hepatic dose, duplicate therapy, high-alert medication, baseline-test requirement, biomarker prerequisite, regulatory gate (medication); duplicate test, contrast safety, sedation risk (diagnostic test); peri-procedure anticoagulation, sedation risk, baseline-test requirement (procedure). Organ function and completed/baseline tests are modeled on the snapshot observation (biomarker) channel because the resolver-extracted snapshot view is frozen in P0; richer numeric/coded organ-function and order fields are deferred to P1 along with a real rule-engine adapter.
