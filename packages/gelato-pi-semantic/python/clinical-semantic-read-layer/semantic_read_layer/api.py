from __future__ import annotations

from pathlib import Path
from typing import Any, Iterable, Mapping

from semantic_read_layer.config import (
    ConfigError,
    LabTransferPreflightConfig,
    MedicationModelFacingConfig,
    MedicationModelInputsConfig,
    SemanticReadLayerConfig,
    SemanticReadLayerConfigError,
    SemanticReadLayerPaths,
    coerce_config,
)
from semantic_read_layer.feature_encoder import (
    build_model_input_artifacts as _build_medication_model_inputs,
    validate_medication_atc_release as _validate_medication_release,
)
from semantic_read_layer.lab_transfer_preflight import (
    run_lab_transfer_full_preflight as _run_lab_transfer_preflight,
    validate_lab_transfer_full_preflight as _validate_lab_transfer_preflight,
)
from semantic_read_layer.model_facing import build_medication_atc_model_facing_view_v1 as _build_medication_model_facing_view
from semantic_read_layer.reader import SemanticDatasetReader

ConfigInput = SemanticReadLayerConfig | SemanticReadLayerPaths | Mapping[str, Any] | str | Path | None


def open_model_input_reader(
    config_or_paths: ConfigInput = None,
    *,
    semantic_root: str | Path | None = None,
    top5_root: str | Path | None = None,
    requested_direct_feature_columns: Iterable[str] = ("vocab_id", "vocab_token"),
    feature_manifest_path: str | Path | None = None,
) -> SemanticDatasetReader:
    """Open the manifest-first safe model-input reader.

    This exposes only validated medication ATC model-input sidecars and keeps
    provenance-rich concept rows behind the existing consumer safety gates.
    """

    config = coerce_config(config_or_paths, semantic_root=semantic_root, top5_root=top5_root)
    return SemanticDatasetReader(
        semantic_root=config.paths.semantic_root,
        top5_root=config.paths.top5_root,
        requested_direct_feature_columns=tuple(requested_direct_feature_columns),
        feature_manifest_path=Path(feature_manifest_path) if feature_manifest_path is not None else None,
    )


def validate_medication_release(
    config_or_paths: ConfigInput = None,
    *,
    semantic_root: str | Path | None = None,
    top5_root: str | Path | None = None,
    requested_direct_feature_columns: Iterable[str] = ("vocab_id", "vocab_token"),
    write_audit: bool = False,
    write_release_decision_artifacts: bool = False,
) -> dict[str, Any]:
    """Validate the released medication-only ATC model-facing sidecar."""

    config = coerce_config(config_or_paths, semantic_root=semantic_root, top5_root=top5_root)
    return _validate_medication_release(
        config.paths.semantic_root,
        config.paths.top5_root,
        requested_direct_feature_columns=tuple(requested_direct_feature_columns),
        write_audit=write_audit,
        write_release_decision_artifacts=write_release_decision_artifacts,
    )


def build_medication_model_inputs(
    config_or_paths: ConfigInput = None,
    *,
    semantic_root: str | Path | None = None,
    top5_root: str | Path | None = None,
) -> dict[str, Any]:
    """Build consumer-safe Medication ATC cap4 token/count model inputs."""

    config = coerce_config(config_or_paths, semantic_root=semantic_root, top5_root=top5_root)
    return _build_medication_model_inputs(config.paths.semantic_root, config.paths.top5_root)


def build_medication_model_facing_view(
    config_or_paths: ConfigInput = None,
    *,
    semantic_root: str | Path | None = None,
    top5_root: str | Path | None = None,
    asset_pack_dir: str | Path | None = None,
    staging_dir: str | Path | None = None,
    coverage_thresholds: str | Mapping[str, float] | None = None,
    release_policy: str | None = None,
    promote_if_all_gates_pass: bool | None = None,
    threads: int | None = None,
) -> dict[str, Any]:
    """Build the gated Medication ATC model-facing feature-view cache."""

    config = coerce_config(
        config_or_paths,
        semantic_root=semantic_root,
        top5_root=top5_root,
        asset_pack_dir=asset_pack_dir,
        staging_dir=staging_dir,
        coverage_thresholds=coverage_thresholds,
        release_policy=release_policy,
        promote_if_all_gates_pass=promote_if_all_gates_pass,
        threads=threads,
    )
    med_config = config.medication_model_facing
    if med_config is None:
        raise SemanticReadLayerConfigError("medication_model_facing config unavailable")
    if med_config.paths.asset_pack_dir is None:
        raise SemanticReadLayerConfigError("asset_pack_dir is required for medication build-model-facing")
    return _build_medication_model_facing_view(
        top5_root=med_config.paths.top5_root,
        semantic_root=med_config.paths.semantic_root,
        asset_pack_dir=med_config.paths.asset_pack_dir,
        staging_dir=med_config.paths.staging_dir,
        coverage_thresholds=med_config.coverage_thresholds,
        release_policy=med_config.release_policy,
        promote_if_all_gates_pass=med_config.promote_if_all_gates_pass,
        threads=med_config.threads,
    )


def run_lab_transfer_preflight(
    config_or_paths: ConfigInput = None,
    *,
    semantic_root: str | Path | None = None,
    top5_root: str | Path | None = None,
) -> dict[str, Any]:
    """Run Lab/Transfer audit-only full preflight artifacts."""

    config = coerce_config(config_or_paths, semantic_root=semantic_root, top5_root=top5_root)
    return _run_lab_transfer_preflight(config.paths.semantic_root, config.paths.top5_root)


def validate_lab_transfer_preflight(
    config_or_paths: ConfigInput = None,
    *,
    semantic_root: str | Path | None = None,
    top5_root: str | Path | None = None,
    write_audit: bool = False,
) -> dict[str, Any]:
    """Validate Lab/Transfer full preflight while preserving audit-only status."""

    config = coerce_config(config_or_paths, semantic_root=semantic_root, top5_root=top5_root)
    return _validate_lab_transfer_preflight(config.paths.semantic_root, config.paths.top5_root, write_audit=write_audit)


# Backwards-friendly aliases for callers that prefer the underlying v1 names.
build_medication_model_facing_view_v1 = build_medication_model_facing_view


__all__ = [
    "ConfigError",
    "LabTransferPreflightConfig",
    "MedicationModelFacingConfig",
    "MedicationModelInputsConfig",
    "SemanticDatasetReader",
    "SemanticReadLayerConfig",
    "SemanticReadLayerConfigError",
    "SemanticReadLayerPaths",
    "build_medication_model_facing_view",
    "build_medication_model_facing_view_v1",
    "build_medication_model_inputs",
    "open_model_input_reader",
    "run_lab_transfer_preflight",
    "validate_lab_transfer_preflight",
    "validate_medication_release",
]
