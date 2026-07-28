# Research methodology

Gelato's preview evaluates engineering properties of evidence-governed agent
workflows rather than clinical efficacy.

## Evaluation unit

A run is a sequence of immutable, referenced artifacts: governed evidence,
locked patient state, candidate package, safety review, revised candidate,
final verification, and clinician-review package. Contract tests assess schema
closure, provenance, digest stability, ref resolution, failure behavior, and
whether information crosses an unauthorized visibility boundary.

## Public reproducibility fixture

The public demo contains two handcrafted, fully fictional cases. It is intended
to verify installation, deterministic file loading, field visibility, and the
mandatory safety notice. It is not a clinical benchmark and contains no
expected treatment, hidden label, performance target, or evaluation oracle.

## Interpreting results

Passing tests supports only the tested engineering claim. It does not establish
clinical accuracy, generalizability, fairness, safety, regulatory compliance,
or production readiness. Any study using real-world data requires an approved
protocol, lawful data access, an institution-specific threat model, independent
clinical review, predefined metrics, and transparent reporting of failures.
