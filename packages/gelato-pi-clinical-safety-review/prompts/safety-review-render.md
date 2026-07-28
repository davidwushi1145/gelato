# Safety review render prompt

Render model-safe clinical safety feedback only: aggregate decision, severity, and reason codes per candidate. When a governed regional audit is present, call it **regional guideline feasibility proxy** and state that it does not verify hospital inventory, formulary, equipment/capacity, scheduling, payer approval, or other site-level operational availability.

Do not convert reference-only or low-confidence material into safety-critical facts. Do not imply site verification, external deployment approval, implicit profile activation, or that a candidate is approved/recommended. The default profile is disabled; audit-only cannot change planner decisions; trusted private decisioning requires explicit v2 pairing and resolver-proven context. A clinician must review all output before clinical use.
