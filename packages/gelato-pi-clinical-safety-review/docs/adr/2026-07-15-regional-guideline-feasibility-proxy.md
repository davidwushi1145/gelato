# ADR: Regional guideline feasibility proxy boundary

- Status: accepted for default-disabled operation and explicit trusted private audit/decisioning profiles
- Date: 2026-07-15
- Scope: `@gelato/pi-clinical-safety-review` and agent-core host composition

## Context

Clinical safety can consume governed regional-guideline facts without claiming knowledge of a particular hospital's inventory or operations. The product needs one stable user-facing name, explicit trust ownership, fail-closed modes, and hard promotion gates so audit evidence cannot silently become planner decisioning.

## Decision

1. The user-facing name is **regional guideline feasibility proxy**. The exact public tool description is: “Review candidate clinical safety and optional governed regional guideline-based feasibility. This stage does not verify hospital inventory, formulary, equipment/capacity, scheduling, payer approval, or other site-level operational availability.”
2. Public calls remain refs-only. Candidate/snapshot/evidence data, context resolution, mode, and policy versions are host-owned. Caller overrides cannot select claims or activate a profile.
3. `disabled` is default. Audit-only regional results are recorded with `decision_applied: false` and `site_verification_status: "not_performed"`. Trusted private decisioning is explicit and requires a valid context.
4. Disabled/audit-only pair `safety_policy.v1`; explicit decisioning pairs `safety_policy.v2`. Agent-core injects one value into both clinical safety and planner; `regional_feasibility_policy.v1` remains the evaluator version.
5. Context failures remain closed through `REGIONAL_FEASIBILITY_CONTEXT_UNAVAILABLE` and `REGIONAL_FEASIBILITY_CONTEXT_REJECTED`.

## Activation and consequences

No implicit activation exists. Omitted profile means disabled; v1 decisioning, missing context, malformed context, and policy mismatch reject. The explicit private path is a technical capability, not a public mode selector or external production-deployment approval.

Rollback is to `disabled`, followed by exact legacy-behavior checks. Regional proxy output never establishes site-level operational availability or terminal clinical authority.
