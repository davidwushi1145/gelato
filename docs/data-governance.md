# Data governance and privacy

The public repository contains no patient-derived case pack, expected clinical
output, evaluation oracle, MIMIC identifier, absolute clinical date, split
label, credential, or private workspace link. The example pack is fabricated
and uses relative time, fictitious IDs, coarse ATC classes, and explicit
model-safe/audit-only/report-only field classes.

## Field visibility

- **model-facing:** minimum evidence required for the research task;
- **audit-only:** provenance and controls available to deterministic host code;
- **report-only:** explanatory material excluded from model input.

These labels describe information flow, not de-identification certification.
Synthetic fixtures must never be produced by perturbing a real patient record.

## Repository controls

`npm run audit:public-release` rejects internal directories, Parquet files,
private links, mounted-data paths, and known sensitive artifact paths. The
synthetic manifest pins file size and SHA-256. `npm run audit:workspace-packs`
checks every canonical workspace's dry-run contents against the public
allowlist boundary.

Do not commit clinical data. A downstream institution is responsible for its
own lawful basis, access controls, retention, consent, security, validation,
and jurisdiction-specific obligations. Gelato has no compliance certification.
