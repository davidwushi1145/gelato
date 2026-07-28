# pi_evidence.upsert_knowledge_collection

Stable v1 public tool in `@gelato/pi-evidence`.

This tool returns evidence, policy metadata, or operation audit details only. It never returns diagnoses, predictions, treatment recommendations, raw source identifiers, absolute timestamps, labels, target metadata, or sealed oracle material.

In v1, `mode: "apply"` is non-destructive merge/upsert: it inserts missing chunks, updates changed chunks, and preserves existing chunks absent from the manifest. `mode: "reconcile"` reports full-diff delete candidates as audit-only warnings and does not delete stored chunks.

See `README.md` and the exported TypeScript schemas for the stable v1 field-level contract. Internal ralplan artifacts are intentionally not shipped as package provenance.
