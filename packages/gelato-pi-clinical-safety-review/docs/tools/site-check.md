# `pi_clinical_safety_review.site_check`

The single P0 public runtime tool (canonical `gelato_clinical_safety_review_site_check`). Its exact public description is:

> Review candidate clinical safety and optional governed regional guideline-based feasibility. This stage does not verify hospital inventory, formulary, equipment/capacity, scheduling, payer approval, or other site-level operational availability.

The optional user-facing capability is **regional guideline feasibility proxy**. It evaluates governed regional guideline applicability/access signals only. It never verifies a hospital/site, recommends treatment, places orders, produces a final recommendation, or performs final verification.

## Regional proxy operating contract

`disabled` is the default and preserves the legacy clinical-review identity/output. Explicit `audit_only_v1` resolves safety context through the dedicated trusted resolver, emits a store-only audit and summary with `site_verification_status: "not_performed"`, and leaves planner-facing decisions unchanged. Explicit trusted `decisioning_v1` requires resolver-proven context and the host-owned v2 safety/planner policy pairing. Default/implicit/v1/missing-context paths reject; unknown values throw `regional_feasibility_mode_invalid`.

The public call cannot provide a regional claim, context object, mode, policy version, authority record, or audit profile. Agent-core owns these seams: disabled/audit-only inject `safety_policy.v1`, and explicit decisioning injects `safety_policy.v2`, always identically into clinical safety and planner. Regional policy semantics remain `regional_feasibility_policy.v1`.

Regional context and audit failures are closed and non-sensitive:

| Code | Status | Meaning |
| --- | --- | --- |
| `REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE` | `unavailable` | Dedicated resolver/clock/context was unavailable. |
| `REGIONAL_FEASIBILITY_CONTEXT_REJECTED` | `blocked` | Context shape, expiry, binding, digest, or regional content failed validation. |

The trusted private decisioning path is an explicit technical configuration, not a public activation surface or proof of external production approval. Rollback is return to `disabled` plus byte-identical legacy-behavior verification.

## Inputs (refs-only, closed schema)

`site_check` arguments are `additionalProperties: false`. Trust comes from host resolver/store closures, never from the tool JSON.

| Field | Required | Meaning |
| --- | --- | --- |
| `binding` | yes | `PlannerRunBindingV1` — the run lineage every resolved artifact must match. |
| `candidate_package_ref` | yes | Opaque ref the host resolves to the `CandidatePackageV1`. |
| `locked_snapshot_ref` | yes | Opaque ref the host resolves to the locked patient snapshot. |
| `evidence_bundle_ref` | yes | Opaque ref to the governed evidence bundle. |
| `safety_context_ref` | no | Opaque ref to an optional structured safety context. |
| `request_strict_safety_context` | no | When `true`, strict safety context is mandatory (see fail-closed below). |

Direct `candidate_package` / `locked_snapshot` / `evidence_bundle` / `safety_feedback` / `safety_context` objects are rejected: the closed arg schema drops unknown keys and the `beforeToolCall` guardrail blocks direct-input bypass keys.

The resolved candidate package is re-validated for canonical identity and checked field-by-field against the binding. The resolved snapshot boundary mirrors the planner's: the snapshot must be locked (`locked: true`), carry non-empty `patient_id` / `snapshot_id` / `snapshot_digest` / `state_version` / `validation_id`, and match the binding `patient_id`, `snapshot_id`, and `snapshot_digest`. When the resolver returns an evidence bundle alongside the snapshot, its `evidence_bundle_id` / `evidence_bundle_digest` must match the binding. Any mismatch fails closed (status `blocked`), never `passed`.

## Three output layers

`site_check` deliberately separates a fat internal audit artifact, the exact planner-facing DTO, and the refs-only final-verifier seam.

1. Internal audit — `SafetyReviewPackageV1` (`src/contracts/safety-review-package.ts`). It may be "fat": full binding, every internal `SafetyCheckResultV1` (free-text reasons, internal `suggested_revision`, `structured_rule_refs`), aggregate decision/severity, source-only `SourceSafetyReviewAttestationV1`, and a policy summary. It is written to `trustedSafetyReviewStore` only; the fat artifact is never inlined into model-facing `details`.
2. Planner-facing — `SafetyFeedbackV1`, imported verbatim from `@gelato/schemas` and never redefined or extended here. `buildSafetyFeedback` constructs exactly the imported key set, asserts it with `validateSafetyFeedbackV1`, and fails closed otherwise. Each `SafetyCandidateDecisionV1` carries only `candidate_id`, `decision`, `severity`, `reason_codes`, and (for `warn`/`require_review`) `added_safety_questions` / `requested_information`. It never carries `suggested_revision`, `action`, or `action_payload`. Empty optional decision arrays are omitted, not emitted as `[]` (R6), so the canonical feedback digest is stable across check paths.
3. Final-verifier seam — after store put + resolver readback + integrity validation, tool `details` carry canonical `safety_review_ref` (also exposed as the compatibility `safety_review_audit_ref`), `safety_feedback_ref`, `source_safety_attestation_schema_version`, and refs-only `FinalVerifierPipelineHandoffV1`. The full attestation and audit package remain store-only.

The handoff `package_path` is a safety-stage hint: `allow → Recommendation`, `warn | require_review | block → HumanReview`, and `abstain → Abstention`. It is not the authoritative terminal package kind. The final verifier evaluates the revised/current candidate package and may refine non-display outcomes to `NeedMoreInformation` or `ConflictEvidence`.

The feedback digest (`computeSafetyFeedbackDigestV1`) is NOT embedded in the DTO; it lives in the shared store envelope.

## Shared feedback store (same source as the planner)

The exact `SafetyFeedbackV1` is written to a `TrustedSafetyFeedbackStore` via `put(feedback) -> safety_feedback_ref`. This is the SAME store interface the planner's `revise_from_safety` resolves with `resolve({ safety_feedback_ref, binding, source_candidate_package_id })`. Handing both ends the same store instance is what makes the `safety_feedback_ref` a governed handoff rather than a copied blob. `resolve` fails closed when the `source_candidate_package_id` does not match.

`safety_review_id` is derived deterministically (`deriveStableSafetyReviewId`) from source package lineage + policy version + normalized rule/check input digests, so identical inputs replay an identical feedback and ref (planner idempotency).

## Internal evaluation

The rule set returned by `ruleProvider` (or the built-in fixture) is normalized once at ingestion — every rule-side code is trimmed/lowercased, every categorical status is canonicalized (whitespace AND hyphens collapse to `_`, so `wild-type`/`wild type`/`wild_type` all match), and rule `decision` vocabularies are canonicalized/validated — so a mixed-case rule code, a hyphen/space status variant, or a mixed-case decision can never silently fail to match the normalized snapshot view or downgrade a governed block. Code normalization is casing/whitespace only: there is deliberately NO terminology conversion (plan §18), so production rules MUST be authored in the same code system/namespace the snapshot extractor emits.

> **Vocabulary alignment (P0 gap).** The bundled fixture rule set uses prefixed codes (`biomarker:egfr`, `organ:renal_function`), whereas the patient-state extractor emits bare codes (`egfr`, `creatinine`) and does not code every biomarker (e.g. HER2). With a real `LockedPatientStateSnapshot` these will not match, so biomarker-gated checks degrade to `require_review` (fail-closed to review, never a silent allow). Reconciling the production rule vocabulary with the patient-state coding system is a required follow-up before the fixture rules are relied on against real snapshots; the extractor must not paper over this with terminology conversion.

Fail-closed on uncoded safety-critical facts: a real allergy or active-medication StateAtom often has no `normalized.code`. Such atoms are surfaced on the snapshot view as `unresolved_allergy_facts` / `unresolved_active_medication_facts` rather than dropped. Every check that reads those channels honors the flags: when it finds no coded conflict but the snapshot carried unresolved facts of the relevant kind, it returns `require_review` (never a silent `allow`), because a contraindication cannot be ruled out from an unreadable list. This covers drug allergy, drug interaction, and — on the procedure dispatch path, where no interaction check runs — peri-procedure anticoagulation. A coded `block` always dominates; a coded `warn` interaction is itself escalated to `require_review` when the active-medication list is also unresolved.

Definitive gate statuses that may hard-block a contradicted regulatory gate are `positive`, `negative`, `mutated`, `wild_type`, `amplified`, `high`, `low` (the patient-state biomarker value vocabulary). Any other observed status (pending / indeterminate / equivocal / unknown) is not proof of contradiction and fails closed to `require_review`.

Only `ready_for_safety_review` candidates that carry an `action` are evaluated. `reference_only` / `blocked_by_missing_information` / `abstain` candidates receive no decision so the planner preserves them unchanged. Checks are dispatched by `action.kind`:

- `medication`: drug allergy, drug interaction, dose range, renal/hepatic dose, duplicate therapy, high-alert medication, baseline-test requirement, biomarker prerequisite, regulatory gate. Renal/hepatic rules fail closed to `require_review` when governed organ-function evidence is absent or not explicitly modeled as impaired/safe in P0.
- `diagnostic_test`: biomarker prerequisite, duplicate test, contrast safety, sedation risk. Contrast safety likewise requires review when governed renal-function evidence is absent or unverified.
- `procedure`: peri-procedure anticoagulation, sedation risk, baseline-test requirement.

Per-candidate aggregation is `block > require_review > warn > allow` with severity = max of contributing findings. The review rollup blocks if any candidate blocks. A completed critical block returns tool-facing `status: "blocked"` without tool-level `terminate`; its handoff sets `critical_safety_block: true`, `package_path: "HumanReview"`, and `terminate_before_final_verifier: false`. If persistence or integrity validation fails, no usable handoff is returned.

## Result envelope and fail-closed statuses

The result is `AgentToolResult<ClinicalSafetyReviewToolDetails>` with `status` in `passed | blocked | failed | unavailable`. The `afterToolCall` guardrail never coerces `unavailable` / `blocked` / `failed` into `passed`.

| Situation | Status |
| --- | --- |
| Resolvers/store not configured | `unavailable` |
| `request_strict_safety_context=true` but no `safety_context_ref` | `unavailable` (`..._STRICT_SAFETY_CONTEXT_REQUIRED`) |
| `request_strict_safety_context=true` but the host did not resolve a safety context | `unavailable` (`..._STRICT_SAFETY_CONTEXT_UNRESOLVED`) |
| Candidate package / snapshot / evidence bundle not trustable (unlocked, or binding/digest/patient mismatch) | `blocked` |
| Rule provider rejected or returned a malformed rule set | `unavailable` (`..._RULES_UNAVAILABLE`) |
| Internal evaluation or review-id derivation threw | `failed` (`..._EVALUATION_FAILED`) |
| Feedback could not be built/validated | `failed` |
| Review package could not be built | `failed` (`..._PERSISTENCE_PACKAGE_FAILED`) |
| Review store missing or put/resolve failed | `unavailable` (`..._PERSISTENCE_UNAVAILABLE`) |
| Review package or source-attestation readback failed integrity validation | `blocked` (`..._PERSISTENCE_INTEGRITY_BLOCKED`) |
| Aggregate decision `block` | `blocked`; a completed critical block continues to final verification with a `HumanReview` hint and no tool-level `terminate` |
| Otherwise | `passed` |

Non-`passed` results return fixed non-sensitive model-facing text; all reasons, check results, and refs live in `details` / audit.

## Downstream lineage

`FinalVerifierPipelineHandoffV1.candidate_package_ref/digest` identify the source package actually reviewed. If `pi_intervention_planner.revise_from_safety` emits an immutable revision, `pi_final_verifier.verify` must receive that revised current package ref/digest together with the handoff's source `safety_review_ref` and `safety_feedback_ref`. A successful verify call yields a trusted `final_verification_ref`; the orchestrator must then call `pi_final_verifier.build_package` with the same binding to construct the terminal package.
