---
name: clinical-semantic
description: Validate ClinicalSemanticReadLayer before using semantic tools; medication ATC cap4 is model-safe, lab/careunit are staging-only, diagnosis/procedure/microbiology are report-only.
---

Use `semantic_validate_release` first. Treat validation as bound to the current semantic root, top5 root, CLI identity, manifest, and artifact hashes.

Allowed model-facing domain: Medication ATC cap4 token/count summaries only.
Lab and careunit outputs are staging/audit-only. Diagnosis, procedure, microbiology, and unsupported domains are report-only. Never use report-only or sealed oracle data as model features. Never request raw paths, generic SQL, DuckDB, parquet browsing, sealed oracle labels, rubrics, or provenance hashes.
