# pi_evidence.build_evidence_bundle

Stable v1 public tool in `@gelato/pi-evidence`.

This tool returns evidence, policy metadata, or operation audit details only. It never returns diagnoses, predictions, treatment recommendations, raw source identifiers, absolute timestamps, labels, target metadata, or sealed oracle material.

When knowledge collections are requested but no positive-overlap chunks match the query, the bundle omits knowledge items and includes a no-match warning. It does not cite zero-score unrelated chunks.

See `README.md` and the exported TypeScript schemas for the stable v1 field-level contract. Internal ralplan artifacts are intentionally not shipped as package provenance.

## Governed knowledge context behavior

`knowledge_context_ref` is a real source, not an ignored optional field. The model-facing tool accepts only the opaque ref; trusted resolver/runtime context must be injected by the pi-agent/orchestrator host through package options:

- malformed ref → `blocked` with code `INVALID_KNOWLEDGE_CONTEXT_REF`;
- V1-shaped ref and no configured trusted resolver → `unavailable` with code `KNOWLEDGE_CONTEXT_UNAVAILABLE`;
- configured trusted resolver → strict-parse `knowledge_context_artifact.v1`, convert model-safe governed items, merge with case evidence, and fail closed on rejected/incompatible/empty governed context;
- `case_id + knowledge_context_ref` does not fall back to case-only success;
- `knowledge_context_ref + knowledge_collection_ids` is rejected by default with `MIXED_GOVERNED_AND_LEGACY_DISABLED`;
- `knowledge_collection_ids` alone is legacy local/offline bundle input and is disabled by default unless an explicit dev/test runtime policy enables it.

The V1 ref shape is `^kwctx_v1_[A-Za-z0-9_-]{43}$`. Model-facing output must not echo raw refs, artifact paths, backend IDs, stack traces, or blocked item text.

Rollout and rollback requirements are documented in `docs/governed-context-rollout.md`; rollback disables resolver injection first so V1-shaped refs become `unavailable` instead of silently degrading to case-only output.
