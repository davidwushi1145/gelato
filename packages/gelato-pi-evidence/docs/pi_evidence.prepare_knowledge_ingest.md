# pi_evidence.prepare_knowledge_ingest

Stable v1 public tool in `@gelato/pi-evidence`.

This tool returns evidence, policy metadata, or operation audit details only. It never returns diagnoses, predictions, treatment recommendations, raw source identifiers, absolute timestamps, labels, target metadata, or sealed oracle material.

`deidentify` defaults to `true`; public manifests/chunks remain package-local redacted even if a caller supplies `deidentify: false`. The v1 fixture/local implementation stores package-local redacted document text and user-derived manifest metadata before later search exposure. This redaction is conservative evidence-surface safety, not a comprehensive clinical NLP de-identification backend.

Document IDs are one-way package-local stable IDs computed before presentation redaction, so distinct sources do not collapse when visible fields redact to the same placeholder.

See `README.md` and the exported TypeScript schemas for the stable v1 field-level contract. Internal ralplan artifacts are intentionally not shipped as package provenance.
