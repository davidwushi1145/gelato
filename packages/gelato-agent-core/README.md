# @gelato/agent-core

Host orchestration and durable runtime for the Gelato research preview.

The package composes semantic preflight, governed evidence, patient-state,
candidate planning, clinical safety review, and final verification through an
artifact-backed state machine. It supplies trusted clocks, resolvers, stores,
audit redaction, PostgreSQL persistence, recovery, and replay boundaries.

The two-case public adapter reads only
`examples/synthetic/synthetic_case_pack_v1`. It requires no database or
network. PostgreSQL-backed scenarios are optional and retain historical table,
migration, error, and audit identities for compatibility.

```bash
npm run build:agent-core
npm run test:agent-core:unit-contract
npm run demo:synthetic
```

Research software only. Outputs are for clinician review and must not be used
for diagnosis, treatment, prescribing, or order entry.
