# Packages and public APIs

All workspaces are private and source-first in this preview. Their manifests
define explicit exports and file allowlists for release-audit purposes; the
repository does not run `npm publish`.

| Workspace | Public responsibility |
| --- | --- |
| `@gelato/schemas` | canonical JSON helpers, closed schemas, tool-name registry |
| `@gelato/pi-semantic` | policy-constrained semantic-sidecar adapter |
| `@gelato/pi-evidence` | case evidence, knowledge evidence, governed bundles |
| `@gelato/pi-patient-state` | draft, validate, and lock patient-state snapshots |
| `@gelato/pi-knowledge-warehouse` | governed retrieval and source bindings |
| `@gelato/pi-intervention-planner` | generate, rank, and revise candidates |
| `@gelato/pi-clinical-safety-review` | deterministic checks and regional proxy |
| `@gelato/pi-final-verifier` | lineage verification and terminal package build |
| `@gelato/agent-core` | orchestration, artifact stores, audit and PostgreSQL host |

`@earendil-works/pi-ai` and `@earendil-works/pi-agent-core` retain their
upstream names. Gelato-specific Pi integration is exported from
`@earendil-works/pi-agent-core/gelato`; `/oncoloop` is deprecated compatibility.

Runtime tool names use package-specific `pi_*` names. Stable audit-facing
canonical aliases use `gelato_*`; legacy `oncoloop_*` aliases normalize to the
Gelato canonical name. Do not build new integrations around undocumented
source paths, database tables, or error strings.

Package READMEs and TypeScript declaration output provide the detailed export
reference. See [Migration](migration.md) for the preview compatibility window.
