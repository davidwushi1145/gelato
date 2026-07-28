# Safety model

> **Research software only.** Gelato is not a diagnostic or treatment system,
> is not validated for clinical deployment, and must not place orders.
>
> **仅供研究与临床人员审核，不用于诊断、治疗或自动下医嘱。**

Gelato treats model output and external retrieval as untrusted. Safety comes
from constrained inputs, closed schemas, deterministic checks, immutable
artifact references, explicit revision loops, and final re-resolution by the
host—not from an assertion that a model is clinically correct.

Core invariants are:

- planners emit candidates only;
- model-facing, audit-only, and report-only fields remain separated;
- every material claim must resolve to governed patient or knowledge evidence;
- safety findings cannot be silently dropped during revision;
- the final verifier compares trusted stored artifacts and lineage;
- missing policy, provenance, or capability fails closed;
- terminal output always carries the clinician-review-only statement.

The regional-guideline feasibility check is a jurisdiction-level proxy. It
does not establish local inventory, formulary status, staffing, scheduling,
payer approval, legal authorization, or suitability for an individual.

No result from this repository should be used to diagnose, prescribe, select a
treatment, modify care, or enter an order.
