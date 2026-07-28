# Gelato: Global Evidence, Local Actions for Jurisdiction-Aware Longitudinal Oncology Decision Support

Gelato is a research-preview TypeScript framework for evidence-governed,
longitudinal oncology decision-support experiments. It separates patient-state
construction, candidate-only intervention planning, clinical safety review, and
final clinician-facing package verification into explicit, auditable stages.

> **Research software only.** Gelato is not a diagnostic or treatment system,
> does not place orders, and has not been validated for clinical deployment.
> Every terminal package is for clinician review only and must not be used for
> autonomous order entry.
>
> **仅供研究与临床人员审核，不用于诊断、治疗或自动下医嘱。**

Current release: `v0.1.0-research-preview.1`. The repository is source-first;
none of its workspaces are published to npm from this release.

## What is implemented

- Governed patient and knowledge evidence retrieval with model-facing,
  audit-only, and report-only policy boundaries.
- Evidence-bound longitudinal patient-state snapshots and immutable locks.
- Candidate-only intervention planning; planner output is never a final
  recommendation or order.
- Fail-closed safety review and final verification using trusted refs,
  digests, resolvers, and artifact stores.
- Jurisdiction-aware regional guideline feasibility as a proxy, explicitly
  distinct from hospital inventory, formulary, scheduling, payer approval, or
  site-level availability.
- A deterministic, fully synthetic, no-network demonstration.

See [Capabilities and limitations](docs/limitations.md) for the complete status
matrix and non-goals.

## Architecture

```text
Governed evidence
      ↓
Patient-state construction and lock
      ↓
Candidate-only intervention planning
      ↓
Clinical safety review
      ↓
Final verification and clinician-review package
```

Every stage fails closed when required evidence, bindings, policy versions, or
trusted host capabilities are missing or inconsistent. See
[Architecture](docs/architecture.md) and [Safety model](docs/safety.md).

## Quick start

Requirements: Node.js `>=22.19.0` and npm.

```bash
git clone https://github.com/davidwushi1145/Gelato.git
cd Gelato
npm ci
npm run build
npm run demo:synthetic
```

The synthetic demo uses two fabricated cases and requires no network, API key,
database, external model, or clinical dataset. For the complete public release
gate, run:

```bash
npm run verify:public
```

## Workspaces

| Package | Responsibility |
| --- | --- |
| `@gelato/schemas` | Shared closed schemas, canonicalization, and tool registries |
| `@gelato/pi-evidence` | Governed case and knowledge evidence |
| `@gelato/pi-semantic` | Thin adapter to an external semantic sidecar |
| `@gelato/pi-patient-state` | Evidence-bound patient-state snapshots |
| `@gelato/pi-knowledge-warehouse` | Knowledge-source governance and retrieval |
| `@gelato/pi-intervention-planner` | Candidate-only planning |
| `@gelato/pi-clinical-safety-review` | Safety review and regional feasibility proxy |
| `@gelato/pi-final-verifier` | Final verification and package construction |
| `@gelato/agent-core` | Host orchestration and durable PostgreSQL runtime |

The vendored `@earendil-works/pi-ai` and `@earendil-works/pi-agent-core`
workspaces retain their upstream package names and MIT attribution. The latter
adds the supported `./gelato` and `./gelato/testing` subpaths.

## Documentation

- [Documentation index](docs/README.md)
- [Getting started](docs/getting-started.md)
- [Architecture](docs/architecture.md)
- [Packages and public APIs](docs/packages.md)
- [Safety model](docs/safety.md)
- [Data governance and privacy](docs/data-governance.md)
- [Capabilities and limitations](docs/limitations.md)
- [ONCOLOOP to Gelato migration](docs/migration.md)
- [WeKnora integration](docs/integrations/weknora.md)
- [Research methodology](docs/research-methodology.md)
- [中文概览](README.zh-CN.md)

## Compatibility

Gelato identifiers are canonical in this release: `@gelato/*`, `gelato_*`,
and `GELATO_*`. Private `@oncoloop/*` re-export packages, legacy
`oncoloop_*` canonical tool aliases, the `./oncoloop` Pi subpath, and legacy
environment variables remain available for the `v0.1` preview with deprecation
warnings. Persisted database names, historical error codes, and legacy digest
domains remain readable indefinitely.

## Security, support, and license

Report vulnerabilities through GitHub private vulnerability reporting; see
[SECURITY.md](SECURITY.md). Use GitHub Issues for reproducible engineering bugs,
not for clinical advice. Gelato-owned code is MIT licensed. Vendored and
external components are documented in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
