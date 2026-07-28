# @gelato/pi-clinical-safety-review

Evidence-bound review of planner candidate packages. The package does not recommend treatment, approve care, place orders, emit a final recommendation package, or perform final verification.

P0 exposes exactly one public runtime tool: `pi_clinical_safety_review.site_check`. Its public description is:

> Review candidate clinical safety and optional governed regional guideline-based feasibility. This stage does not verify hospital inventory, formulary, equipment/capacity, scheduling, payer approval, or other site-level operational availability.

The user-facing feature name is **regional guideline feasibility proxy**. It is a governed regional-guideline signal, never site-level verification. Trusted candidate, snapshot, evidence, and safety-context data are resolved through host-owned refs and stores; public tool arguments cannot supply those objects, select a profile, or select claims.

## Current regional-feasibility state

| Mode | Current behavior |
| --- | --- |
| `disabled` | Production default. Preserves legacy clinical-review identity and output. |
| `audit_only_v1` | Explicit trusted profile. Evaluates and persists the proxy audit but does not change planner-facing decisions (`decision_applied: false`). |
| `decisioning_v1` | Explicit trusted private profile only. Requires resolver-proven context and the host-owned paired `safety_policy.v2`; implicit/default/v1/missing-context paths reject. |

The host composition root owns the paired configuration and discards caller mode/policy overrides: disabled and audit-only use `safety_policy.v1`; explicit decisioning injects `safety_policy.v2` into both clinical safety and planner. Regional semantics remain `regional_feasibility_policy.v1`. Availability of the explicit private path is not an assertion that any external production deployment is enabled or approved.

See [`docs/p0-contract.md`](docs/p0-contract.md), [`docs/tools/site-check.md`](docs/tools/site-check.md), and the [regional proxy ADR](docs/adr/2026-07-15-regional-guideline-feasibility-proxy.md).
