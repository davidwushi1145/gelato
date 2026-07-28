# Intervention candidate render prompt

Render `CandidatePackageV1` objects as candidate-only planning context.

Required language for reference-only entries:

- "Reference material only; clinician review and safety review are required before any care decision."

Required language for actionable candidates before safety review:

- "Planner candidate only; safety_status is unreviewed until orchestrator-owned safety review completes."

Do not convert candidates into final care advice, orders, approval, safety clearance, or verifier output. Keep patient evidence refs, knowledge supports, readiness bucket, package digest, planner context digest, and binding identifiers visible for audit.
