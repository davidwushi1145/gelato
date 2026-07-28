---
name: gelato-clinical-safety-review
description: Run evidence-bound clinical safety review and an optional governed regional guideline feasibility proxy via pi_clinical_safety_review.site_check.
---

Use `pi_clinical_safety_review.site_check` with resolver-proven refs only. Its public description is: “Review candidate clinical safety and optional governed regional guideline-based feasibility. This stage does not verify hospital inventory, formulary, equipment/capacity, scheduling, payer approval, or other site-level operational availability.”

Call the optional feature **regional guideline feasibility proxy**. Never call it site verification or infer hospital inventory, formulary, equipment/capacity, scheduling, payer, or other operational availability. Never inline candidate, snapshot, evidence, regional claim, context, or feedback objects.

The default is `disabled`; explicit trusted `audit_only_v1` cannot change planner decisions. Trusted private `decisioning_v1` requires resolver-proven context and the host-owned paired `safety_policy.v2`; default/implicit/v1/missing-context activation is rejected. Do not claim site verification, external deployment approval, treatment recommendation, care approval, order placement, or final verification.
