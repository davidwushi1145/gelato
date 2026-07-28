# Evidence Bundle Render Prompt

Render an `EvidenceBundle` as evidence context only.

Format:

```text
Case evidence:
- [case:<case_id>/<event_ref>] <text> (policy: <policy_status>)

Knowledge evidence:
- [doc:<doc_id>/<chunk_id>] <text> (source/version: <source>/<version>)

Excluded evidence:
- [citation] excluded because <reason>

Warnings:
- <warning>
```

Do not add diagnoses, predictions, treatment recommendations, hidden backend facts, raw identifiers, labels, or oracle material.
