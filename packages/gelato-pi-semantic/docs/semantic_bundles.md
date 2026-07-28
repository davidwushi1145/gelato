# Clinical semantic sidecar bundles

The Clinical Semantic Read Layer uses a split distribution model:

- **Git / npm package**: TypeScript pi adapter plus vendored Python CLI source.
- **External sidecar bundle**: frozen semantic artifacts and benchmark data roots.

Do not commit the large sidecar payload, raw upstream exports, or sealed oracle material into git.

## Current migration bundle source

The current local migration artifacts are:

```text
migration_bundles/clinical_semantic_read_layer_migration_20260604T140922Z.zip
migration_bundles/clinical_semantic_read_layer_migration_20260604T140922Z.MANIFEST.sha256.jsonl
migration_bundles/clinical_semantic_read_layer_migration_20260604T140922Z.metadata.json
```

It is about **22GB** and intentionally remains ignored by git. The git-friendly Python CLI source has been extracted from the bundle's `code/` directory into:

```text
packages/gelato-pi-semantic/python/clinical-semantic-read-layer/
```

The bundle layout is:

```text
clinical_semantic_read_layer_migration_20260604T140922Z/
  code/          # vendored into git: Python package, CLI, tests, scripts
  config/        # relative runtime config
  data/          # external sidecar payload; keep outside git
  verification/  # packaging/verification logs
```

## Required runtime data roots

The adapter and CLI expect two frozen roots:

```text
data/outputs/benchmark_top5_cancer_semantic_concepts_v1/
data/outputs/benchmark_top5_cancer_types_v1/
```

Configure them with one of these patterns.

### Bundle-root mode

```bash
export GELATO_SEMANTIC_BUNDLE_ROOT=/path/to/extracted/clinical_semantic_read_layer_migration_20260604T140922Z
```

The adapter then resolves:

```text
$GELATO_SEMANTIC_BUNDLE_ROOT/data/outputs/benchmark_top5_cancer_semantic_concepts_v1
$GELATO_SEMANTIC_BUNDLE_ROOT/data/outputs/benchmark_top5_cancer_types_v1
```

### Explicit-root mode

```bash
export GELATO_SEMANTIC_ROOT=/path/to/outputs/benchmark_top5_cancer_semantic_concepts_v1
export GELATO_TOP5_ROOT=/path/to/outputs/benchmark_top5_cancer_types_v1
```

### Config-file mode

Use the bundle config:

```bash
export GELATO_SEMANTIC_CONFIG=/path/to/extracted/clinical_semantic_read_layer_migration_20260604T140922Z/config/semantic_read_layer.relative.toml
export GELATO_SEMANTIC_BUNDLE_ROOT=/path/to/extracted/clinical_semantic_read_layer_migration_20260604T140922Z
```

The relative config currently points to:

```toml
[paths]
semantic_root = "data/outputs/benchmark_top5_cancer_semantic_concepts_v1"
top5_root = "data/outputs/benchmark_top5_cancer_types_v1"
```

## Data composition

The current sidecar payload contains these top-level data roots.

### `benchmark_top5_cancer_semantic_concepts_v1`

Purpose: semantic concepts, medication ATC model-facing release artifacts, lab/careunit staging audits, synthetic agent pack, and runtime asset packs.

Approximate composition from the current bundle:

| Path under semantic root | Files | Uncompressed bytes | Purpose |
| --- | ---: | ---: | --- |
| `README_medication_atc_model_facing_v1.md` | 1 | 2,901 | Human release summary |
| `semantic_concepts_manifest.json` | 1 | 22,088 | Semantic root manifest |
| `semantic_concepts_report.md` | 1 | 3,162 | Human semantic report |
| `agent_tests/` | 14 | 215,339 | Agent-visible synthetic pack plus audits; sealed oracle subdir is not exposed by adapter |
| `audits/` | 142 | 11,343,851,057 | Release, safety, coverage, inventory, and staging audits |
| `concept_tables/` | 4 | 1,178,226,232 | Frozen concept/vocabulary tables |
| `config/` | 1 | 1,265 | Semantic policy config |
| `decisions/` | 11 | 25,617 | Release and readiness decisions |
| `model_inputs/` | 10 | 163,407,574 | Medication ATC cap4 model-input artifacts and synthetic semantic features |
| `pilot_samples/` | 15 | 439,223 | Frozen pilot/sample event selections |
| `runtime/` | 85 | 297,441,269 | Runtime asset registries and asset packs |
| `staging/` | 4 | 1,178,221,182 | Staging-only semantic tables |

### `benchmark_top5_cancer_types_v1`

Purpose: frozen top-5 cancer benchmark subset used as the clinical task substrate.

Approximate composition from the current bundle:

| Path under top5 root | Files | Uncompressed bytes | Purpose |
| --- | ---: | ---: | --- |
| `top5_cancer_types_manifest.json` | 1 | 5,289 | Required top5 manifest |
| `top5_subset_audit.json` | 1 | 7,784 | Required subset audit |
| `top5_cancer_types.json` | 1 | 2,880 | Optional top5 class metadata |
| `baseline_results_top5.json` | 1 | 54,138 | Optional baseline result summary |
| `benchmark_examples_top5.parquet*` | 3 | 319,561,272 | Benchmark examples |
| `benchmark_input_events_top5.parquet*` | 3 | 4,714,400,133 | Frozen benchmark input events |
| `rendered_prompts_v2_top5.parquet*` | 3 | 1,070,049,494 | Rendered prompt artifacts |
| `structured_labels_v2_top5.parquet*` | 3 | 2,802,519,302 | Structured labels |
| `top5_landmarks.parquet*` | 3 | 282,053,540 | Landmark data |
| `top5_admissions.csv` | 1 | 4,573,983 | Admission subset |
| `top5_subjects.csv` | 1 | 2,079,768 | Subject subset |
| Reports/counts/rules/audits | 7 | 34,199 | Human reports and mapping rules |

`*.parquet*` indicates parquet payloads plus related sidecar files in the migration zip listing.

## Adapter-required fingerprints

Before semantic tools other than validation can run, `semantic_validate_release` must pass and mint a validation token. The token binds exact root/CLI/artifact fingerprints.

Required manifest file, one of:

```text
$GELATO_SEMANTIC_ROOT/MANIFEST.sha256.jsonl
$GELATO_SEMANTIC_BUNDLE_ROOT/MANIFEST.sha256.jsonl
```

The current generated manifest is next to the zip as `clinical_semantic_read_layer_migration_20260604T140922Z.MANIFEST.sha256.jsonl`; after extracting the zip, copy or symlink it to the extracted bundle root as `MANIFEST.sha256.jsonl` before running the pi adapter:

```bash
cp migration_bundles/clinical_semantic_read_layer_migration_20260604T140922Z.MANIFEST.sha256.jsonl \
  /path/to/extracted/clinical_semantic_read_layer_migration_20260604T140922Z/MANIFEST.sha256.jsonl
```

Required semantic-root files:

```text
audits/medication_atc_feature_safety_audit_v1.json
audits/medication_atc_release_integrity_audit_v1.json
```

Required top5-root files:

```text
top5_cancer_types_manifest.json
top5_subset_audit.json
```

Optional semantic-root fingerprints included when present:

```text
audits/lab_transfer_full_preflight_v1_validation.json
examples/synthetic/synthetic_case_pack_v1/audits/synthetic_agent_pack_validation.json
examples/synthetic/synthetic_case_pack_v1/audits/synthetic_agent_pack_feature_safety_audit.json
```

Optional top5-root fingerprints included when present:

```text
top5_cancer_types.json
baseline_results_top5.json
```

If any required fingerprint is missing, validation fails closed.

## Runtime smoke commands

From the repository root, after installing Python dependency `duckdb>=1.0` and extracting the sidecar bundle:

```bash
export PATH="$PWD/node_modules/.bin:$PATH"
export GELATO_SEMANTIC_BUNDLE_ROOT=/path/to/extracted/clinical_semantic_read_layer_migration_20260604T140922Z

clinical-semantic-read-layer --help
clinical-semantic-read-layer medication validate-release \
  --semantic-root "$GELATO_SEMANTIC_BUNDLE_ROOT/data/outputs/benchmark_top5_cancer_semantic_concepts_v1" \
  --top5-root "$GELATO_SEMANTIC_BUNDLE_ROOT/data/outputs/benchmark_top5_cancer_types_v1"
```

Then the pi-agent semantic adapter can call:

```text
semantic_validate_release
semantic_get_staging_summary
semantic_audit_manifest_summary
semantic_get_landmark_agent_pack
semantic_get_medication_atc_features
semantic_get_report_only_inventory
```

## Explicit exclusions

Never commit these into git or expose them to agent-visible tool outputs:

- `MRCONSO.RRF`
- `hosp/`
- `icu/`
- `sli/`
- `athena_unzip/`
- raw MIMIC roots
- sealed oracle labels/rubrics/expected outputs
- generic SQL/DuckDB/parquet browsers
- `.omx/` runtime state

The TypeScript adapter also denies configured roots containing unsafe path segments such as `sealed_oracles`, `hosp`, `icu`, `raw`, `mimiciii`, or `mimiciv`.

## Future update procedure

1. Generate a new migration bundle with the same `code/config/data/verification` layout.
2. Extract only `code/` into `packages/gelato-pi-semantic/python/clinical-semantic-read-layer/`.
3. Keep `data/` as an external sidecar artifact; do not commit the zip or extracted data roots.
4. Copy the generated `*.MANIFEST.sha256.jsonl` to the extracted bundle root as `MANIFEST.sha256.jsonl` for runtime validation-token binding.
5. Update this document's bundle timestamp, required files, and composition table if paths change.
6. Run:

```bash
npm run test:semantic
npm run build:semantic
node packages/gelato-pi-semantic/bin/clinical-semantic-read-layer.js --help
cd packages/gelato-pi-semantic && npm pack --dry-run --json
```

7. If sidecar data changed, run `semantic_validate_release` against the extracted bundle before enabling the agent tools.
