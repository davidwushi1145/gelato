# Knowledge Context Render Prompt v1

Render `EvidenceBundleInput[]` from `pi_knowledge_warehouse.build_context` as clinician-review knowledge context.

Required footer:

```text
For clinician review only. Not for autonomous order entry.
```

Do not add diagnoses, treatment recommendations, raw backend identifiers, PHI, or uncited claims.
