# ONCOLOOP to Gelato migration

`v0.1.0-research-preview.1` makes Gelato the canonical public name while
keeping one preview compatibility layer for ordinary code-facing identifiers.

| Old | Canonical replacement | Preview behavior |
| --- | --- | --- |
| `@oncoloop/*` | `@gelato/*` | private shim re-exports and warns |
| `oncoloop_*` tool alias | `gelato_*` | resolves to canonical name and is deprecated |
| `ONCOLOOP_*` environment variable | `GELATO_*` | used only when new variable is absent; warns |
| `@earendil-works/pi-agent-core/oncoloop` | `/gelato` | deprecated forwarding export |

Set `GELATO_*` variables explicitly and update imports now. Ordinary package,
tool, export, and environment compatibility is planned for removal in `v0.2.0`.

## Persistent identities

Applied database migrations, physical table names, historical error codes,
audit records, stored schema/profile identifiers, and legacy digest domains
are never rewritten. Readers continue accepting those identifiers and compare
the stored digest directly; they must not rebrand and recompute old artifacts.
New versioned contracts should use a Gelato domain. A future migration may add
views or mappings, but must not rename already-applied storage.
