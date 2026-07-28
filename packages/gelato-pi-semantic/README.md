# @gelato/pi-semantic

Policy-constrained adapter for the optional Clinical Semantic Read Layer
sidecar. It validates configured roots and manifests, invokes an executable
without a shell, constrains allowed files, and returns fixed fail-closed
results when the sidecar is missing or invalid.

Canonical configuration uses `GELATO_SEMANTIC_CLI`,
`GELATO_SEMANTIC_CONFIG`, `GELATO_SEMANTIC_BUNDLE_ROOT`,
`GELATO_SEMANTIC_ROOT`, and `GELATO_TOP5_ROOT`. The corresponding
`ONCOLOOP_*` variables are deprecated fallbacks for v0.1.

The bundled Python source exposes medication and Lab/Transfer audit operations;
it does not expose a patient-case pack or evaluation-oracle builder.

```bash
npm run build:semantic
npm run test:semantic
```
