# pi_evidence.search_knowledge_evidence

Stable v1 public tool in `@gelato/pi-evidence`.

This tool returns evidence, policy metadata, or operation audit details only. It never returns diagnoses, predictions, treatment recommendations, raw source identifiers, absolute timestamps, labels, target metadata, or sealed oracle material.

Knowledge retrieval uses package-local multilingual token overlap scoring. Chunks with zero overlap are not returned; no-match searches return an empty `items` array with a warning instead of unrelated citations.

See `README.md` and the exported TypeScript schemas for the stable v1 field-level contract. Internal ralplan artifacts are intentionally not shipped as package provenance.
