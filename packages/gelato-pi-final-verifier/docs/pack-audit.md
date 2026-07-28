# npm pack audit

The release boundary is an exact 47-file set. A denylist is diagnostic only and cannot replace exact sorted equality.

## Required clean sequence

From the repository root:

```bash
npm run build:final-verifier
npm pack --dry-run --json --ignore-scripts -w @gelato/pi-final-verifier
npm pack --dry-run --json -w @gelato/pi-final-verifier
```

`npm run build:final-verifier` must clean `packages/gelato-pi-final-verifier/dist` before compiling. Both dry runs must exit 0 and report the same 47 paths. The audit sorts both the actual paths and the canonical expected set below before exact equality. The non-ignored dry run exercises the package lifecycle; it must not introduce a 48th shipped file.

## Exact 47 paths

```text
CHANGELOG.md
README.md
package.json
dist/extensions/gelato-final-verifier.d.ts
dist/extensions/gelato-final-verifier.js
dist/src/contract-seams.d.ts
dist/src/contract-seams.js
dist/src/core.d.ts
dist/src/core.js
dist/src/guardrails.d.ts
dist/src/guardrails.js
dist/src/index.d.ts
dist/src/index.js
dist/src/package-builder.d.ts
dist/src/package-builder.js
dist/src/redaction.d.ts
dist/src/redaction.js
dist/src/ref-safety.d.ts
dist/src/ref-safety.js
dist/src/result.d.ts
dist/src/result.js
dist/src/schemas.d.ts
dist/src/schemas.js
dist/src/tools/final-verifier-tools.d.ts
dist/src/tools/final-verifier-tools.js
dist/src/types.d.ts
dist/src/types.js
extensions/gelato-final-verifier.ts
src/contract-seams.ts
src/core.ts
src/guardrails.ts
src/index.ts
src/package-builder.ts
src/redaction.ts
src/ref-safety.ts
src/result.ts
src/schemas.ts
src/tools/final-verifier-tools.ts
src/types.ts
docs/adr/2026-07-08-phase0-contract-boundary.md
docs/contract-review-gates.md
docs/p0-contract.md
docs/pack-audit.md
docs/tools/build-package.md
docs/tools/verify.md
prompts/final-verifier-render.md
skills/gelato-final-verifier/SKILL.md
```

Forbidden output includes source/declaration maps, tests/specs, `internal`/`stores`/`contracts` path segments, and non-`.js`/`.d.ts` files under `dist/src`.

## Evidence format

Archive the two raw npm JSON outputs and a deterministic summary with this shape:

```json
{
  "schema_version": "final_verifier_pack_audit.v1",
  "clean_build": {
    "command": "npm run build:final-verifier",
    "exit_code": 0,
    "dist_cleaned_before_compile": true
  },
  "dry_runs": [
    {
      "command": "npm pack --dry-run --json --ignore-scripts -w @gelato/pi-final-verifier",
      "exit_code": 0,
      "file_count": 47,
      "raw_json_artifact": "<artifact-ref>"
    },
    {
      "command": "npm pack --dry-run --json -w @gelato/pi-final-verifier",
      "exit_code": 0,
      "file_count": 47,
      "raw_json_artifact": "<artifact-ref>"
    }
  ],
  "comparison": {
    "expected_exact_match": true,
    "dry_run_paths_identical": true,
    "unexpected_paths": [],
    "missing_paths": [],
    "denylist_hits": []
  }
}
```

The summary is valid only when each raw JSON `files[].path`, sorted lexicographically, equals the canonical set above after the same normalization and both dry-run lists equal each other. Tarball filename, size, integrity, and shasum may vary and are not substitutes for path equality.
