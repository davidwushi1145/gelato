# As-built architecture and trust boundaries

Gelato is a host-orchestrated TypeScript workspace. The runtime advances an
artifact-backed state machine; packages do not share mutable clinical objects
or bypass the host's trusted resolvers.

## Four decision-support stages

1. **Patient state.** Governed case evidence, timelines, semantic features,
   and knowledge context are assembled into an evidence bundle. A draft state
   is validated and locked against its inputs.
2. **Candidate planning.** The planner receives only governed context and emits
   candidate interventions. A candidate is not a recommendation or order.
3. **Safety review.** Deterministic checks and a regional-guideline feasibility
   proxy produce findings and revision requirements. Site feasibility is not
   inferred.
4. **Final verification.** Trusted resolvers re-read referenced artifacts,
   verify lineage and safety disposition, and build a clinician-review package.

Semantic preflight, knowledge retrieval, evidence loading, persistence, and
evaluation support these stages but do not weaken their boundaries.

## Trust boundaries

| Boundary | Trusted responsibility | Untrusted or constrained input |
| --- | --- | --- |
| Semantic sidecar | release validation and file policy | data files and returned rows |
| Host runtime | clocks, resolvers, stores, policy bindings | model/tool requests |
| Package tools | closed schemas and deterministic gates | candidate prose and refs |
| Retrieval adapters | allowlists, provenance, explicit backend config | external content |
| Final verifier | ref re-resolution and digest comparison | caller-supplied artifact bodies |

Missing artifacts, policy versions, source bindings, or resolver capabilities
cause an unavailable/rejected result rather than a best-effort clinical claim.
PostgreSQL table names and historical audit identifiers are compatibility
surfaces, not branding APIs.
