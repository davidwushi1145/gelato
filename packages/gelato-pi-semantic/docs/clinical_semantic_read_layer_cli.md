# Bundled `clinical-semantic-read-layer` CLI

`@gelato/pi-semantic` vendors the Clinical Semantic Read Layer Python source under:

```text
packages/gelato-pi-semantic/python/clinical-semantic-read-layer/
```

The npm package exposes a `clinical-semantic-read-layer` bin wrapper at:

```text
packages/gelato-pi-semantic/bin/clinical-semantic-read-layer.js
```

The wrapper runs:

```bash
python3 -m semantic_read_layer.cli "$@"
```

with `PYTHONPATH` pointed at the vendored Python source. This lets the pi adapter keep using the default CLI name without requiring a separately checked-out Python repository.

## Runtime requirements

- Python `>=3.12`
- Python dependency from `python/clinical-semantic-read-layer/requirements.txt`:
  - `duckdb>=1.0`
- A semantic sidecar bundle with the required data roots documented in `semantic_bundles.md`.

Install the Python dependency in the active environment:

```bash
python3 -m pip install -r packages/gelato-pi-semantic/python/clinical-semantic-read-layer/requirements.txt
```

Or install the vendored package as an editable/local Python package:

```bash
python3 -m pip install packages/gelato-pi-semantic/python/clinical-semantic-read-layer
```

## Smoke test

From the repo root:

```bash
node packages/gelato-pi-semantic/bin/clinical-semantic-read-layer.js --help
```

When installed through npm workspace/package linking, this should also be available as:

```bash
clinical-semantic-read-layer --help
```

The pi adapter probes this executable with `--version` or `--help` before running semantic tools.

## Configuration for pi-agent usage

The TypeScript adapter resolves the CLI executable in this order:

1. `GELATO_SEMANTIC_CLI`, if set.
2. `clinical-semantic-read-layer` from `PATH`.

Recommended local workspace setup:

```bash
export PATH="$PWD/node_modules/.bin:$PATH"
export GELATO_SEMANTIC_BUNDLE_ROOT=/path/to/extracted/clinical_semantic_read_layer_migration_YYYYMMDDTHHMMSSZ
```

If not relying on npm bin linking, point directly at the wrapper:

```bash
export GELATO_SEMANTIC_CLI="$PWD/packages/gelato-pi-semantic/bin/clinical-semantic-read-layer.js"
```

Optional Python executable override:

```bash
export GELATO_SEMANTIC_PYTHON=/path/to/python3.12
```

`GELATO_SEMANTIC_PYTHON` must be an executable path only; do not include flags or shell syntax.

## Supported public CLI groups

The vendored CLI exposes these public groups used by the adapter:

```bash
clinical-semantic-read-layer medication validate-release
clinical-semantic-read-layer lab-transfer validate-preflight
clinical-semantic-read-layer agent-synthetic validate
```

Build commands also exist for controlled regeneration, but pi-agent runtime usage should prefer read-only validation unless a PRD explicitly authorizes rebuilding artifacts.

## Safety boundary

The wrapper only vendors code. It does not include raw MIMIC roots, OMOP/Athena dumps, sealed oracle material, or the 22GB sidecar zip. Runtime data must be supplied via the sidecar paths documented in `semantic_bundles.md`.
