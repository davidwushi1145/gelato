---
name: gelato-knowledge-warehouse
description: Use Gelato knowledge warehouse tools for governed medical knowledge retrieval, structured fixture lookup, RAG snippets, freshness audit, and context assembly without generating clinical recommendations.
---

# Gelato Knowledge Warehouse Skill

Use `pi_knowledge_warehouse.*` tools for knowledge governance only.

Rules:

- Treat RAG snippets as `reference_only` and cite them; never promote RAG-only text to safety-critical facts.
- Do not expose raw WeKnora KB ids, raw tag ids, API keys, PHI, or live backend topology.
- Use `build_context` only as a typed assembler; it does not synthesize claims or recommendations.
- `blocked=true`, retracted, withdrawn, and stale entries must not enter model-facing output.
- The package is for clinician-review knowledge context only, not autonomous order entry.
