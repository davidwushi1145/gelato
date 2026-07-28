# Pack audit — `@gelato/pi-clinical-safety-review`

## Public surface (P0)

Exactly one public runtime tool:

| Kind | Name |
| --- | --- |
| Runtime | `pi_clinical_safety_review.site_check` |
| Canonical | `gelato_clinical_safety_review_site_check` |

Exact public description:

> Review candidate clinical safety and optional governed regional guideline-based feasibility. This stage does not verify hospital inventory, formulary, equipment/capacity, scheduling, payer approval, or other site-level operational availability.

The public/user-facing name is **regional guideline feasibility proxy**, never site-level verification.

`createClinicalSafetyReviewTools()` returns this single tool, and `PUBLIC_CLINICAL_SAFETY_REVIEW_TOOL_NAMES` is kept in lockstep with `CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES` from `@gelato/schemas`. The 13 internal safety checks (plus the medication/order code normalizers) are internal only (`src/checks/**`); they are not exposed as tools in P0 (plan §10).

## Regional-feasibility pack boundary

The package may export schemas, canonical validators, audit-only evaluators, and the pure decisioning adapter. Export does not mean public runtime registration. The packed runtime remains one-tool-only; no regional claim source, context object, policy selector, promotion command, or decisioning tool is public.

The default is `disabled`; explicit `audit_only_v1` is non-interfering. A trusted private `decisioning_v1` path requires resolver-proven context and composition-owned `safety_policy.v2` pairing in both safety and planner. Implicit/default/v1/missing-context activation is rejected. This private path adds no public tool and does not imply external production deployment approval.

Pack review must confirm the ADR and operator documentation are included, while fixtures and audit evidence do not claim hospital/site verification, approval, promotion, or activation.

## Retired / audit-only names (never callable)

The v0.5 flat `*_tool` names and the bare aggregate names are retired and audit-only — they are NOT canonical aliases. They live in `RETIRED_CLINICAL_SAFETY_REVIEW_RUNTIME_TOOL_NAMES` purely so audit tooling can recognize and reject them; the package never registers any of them as a callable tool.

```
normalize_medication_tool        check_renal_hepatic_dose_tool     check_contrast_safety_tool
normalize_order_tool             check_duplicate_therapy_tool      check_sedation_risk_tool
check_drug_allergy_tool          check_high_alert_med_tool         check_peri_procedure_anticoag_tool
check_drug_interaction_tool      check_duplicate_test_tool         oncoloop_safety_site_check
check_dose_range_tool                                              oncoloop_clinical_safety_review
```

`oncoloop_clinical_safety_review` (the bare aggregate name) is additionally on the planner's FORBIDDEN self-call list. Canonical names are only ever `oncoloop_clinical_safety_review_<action>`.

## Registration points

| # | Location | What |
| --- | --- | --- |
| 1 | `packages/gelato-pi-clinical-safety-review/package.json` | `"pi": { extensions, skills, prompts }`, `peerDependencies: "*"`, `keywords`. |
| 2 | root `package.json` → `workspaces[]` | the package is a workspace member. |
| 3 | root `package.json` → `scripts` | `build:clinical-safety-review` (schemas first) and `test:clinical-safety-review`, folded into the aggregate `build` / `verify` chains. |
| 4 | `.pi/settings.json` → `packages[]` | runtime load entry (source/extensions/skills/prompts/themes). |
| 5 | `packages/gelato-schemas/src/toolNames.ts` | the clinical-safety-review prefix/actions/retired block + index exports. |

## Extension

`extensions/gelato-clinical-safety-review.ts` exports a factory and a default instance with `name: "gelato-pi-clinical-safety-review"`, the preserved `policyId: "oncoloop-pi-clinical-safety-review-v1"`, the single `site_check` tool, and the `beforeToolCall` / `afterToolCall` policy hooks. The before hook blocks PHI/oracle and direct-input bypass argument keys; the after hook stamps trusted policy identity and never rewrites `unavailable` / `blocked` / `failed` to `passed`.
