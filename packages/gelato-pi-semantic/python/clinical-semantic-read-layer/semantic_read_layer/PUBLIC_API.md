# Clinical Semantic Read Layer public API

This optional Python sidecar projects policy-constrained semantic concepts at
read time. It does not authorize raw clinical-data selection, distribute a
dataset, or replace Gelato's TypeScript evidence and host trust boundaries.

## Install from the source tree

```bash
python -m pip install -e .
clinical-semantic-read-layer --help
```

Python 3.12 or newer is required. Runtime dependency metadata is in
`pyproject.toml`.

## Supported API

```python
from semantic_read_layer.api import (
    open_model_input_reader,
    validate_medication_release,
    build_medication_model_inputs,
    build_medication_model_facing_view,
    run_lab_transfer_preflight,
    validate_lab_transfer_preflight,
)
from semantic_read_layer.config import (
    SemanticReadLayerConfig,
    SemanticReadLayerPaths,
    load_config,
)
```

The public CLI exposes only the `medication` and `lab-transfer` groups. It has
no patient-case pack builder, hidden-label writer, or evaluation-oracle entry.

## Configuration

TOML and JSON are supported. Callers provide `semantic_root` and `top5_root`;
model-facing medication builds also require an asset-pack directory. Config
cannot add model-facing domains, widen source-table allowlists, disable
manifest validation, authorize Lab/Careunit official tables, or expose raw
provenance fields.

Medication ATC cap4 is the only direct model-facing feature domain in this
preview. Lab/Careunit remain staging/audit-only. Diagnosis, procedure,
microbiology, and unsupported domains remain report-only.
