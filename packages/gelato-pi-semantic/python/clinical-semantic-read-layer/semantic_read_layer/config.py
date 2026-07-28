from __future__ import annotations

import json
import tomllib
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Mapping

from semantic_read_layer.model_facing import DEFAULT_COVERAGE_THRESHOLDS, RELEASE_POLICY_ID, parse_coverage_thresholds


class SemanticReadLayerConfigError(ValueError):
    """Raised when a semantic read-layer config is missing or unsafe."""


ConfigError = SemanticReadLayerConfigError

_ALLOWED_TOP_LEVEL_KEYS = {
    "paths",
    "semantic_root",
    "top5_root",
    "asset_pack_dir",
    "staging_dir",
    "medication_model_facing",
    "medication_model_inputs",
    "lab_transfer_preflight",
}
_ALLOWED_PATH_KEYS = {"semantic_root", "top5_root", "asset_pack_dir", "staging_dir"}
_ALLOWED_MEDICATION_MODEL_FACING_KEYS = {
    "asset_pack_dir",
    "staging_dir",
    "coverage_thresholds",
    "release_policy",
    "promote_if_all_gates_pass",
    "threads",
}
_ALLOWED_EMPTY_SECTION_KEYS: set[str] = set()
_FORBIDDEN_CONFIG_KEYS = {
    "allowed_source_tables",
    "answer_key",
    "authorize_careunit_model_facing_tables",
    "authorize_lab_model_facing_tables",
    "benchmark_cancer_type",
    "careunit_model_facing",
    "concept_name",
    "concept_systems",
    "direct_feature_columns",
    "direct_model_safe_domains",
    "disable_manifest_validation",
    "emit_careunit_model_facing_tables",
    "emit_lab_model_facing_tables",
    "expose_oracles",
    "expose_raw_source_ids",
    "include_oracles",
    "lab_model_facing",
    "manifest_validation_disabled",
    "model_facing_domains",
    "model_safe_domains",
    "oracle",
    "oracle_fields",
    "raw_rxnorm",
    "requested_direct_feature_columns",
    "rxnorm",
    "source_table_allowlist",
    "umls",
}


@dataclass(frozen=True)
class SemanticReadLayerPaths:
    """Required runtime roots plus optional domain-specific path overrides."""

    semantic_root: Path
    top5_root: Path
    asset_pack_dir: Path | None = None
    staging_dir: Path | None = None

    def __post_init__(self) -> None:
        if self.semantic_root is None or self.top5_root is None:
            raise SemanticReadLayerConfigError("semantic_root and top5_root are required")
        object.__setattr__(self, "semantic_root", Path(self.semantic_root))
        object.__setattr__(self, "top5_root", Path(self.top5_root))
        if self.asset_pack_dir is not None:
            object.__setattr__(self, "asset_pack_dir", Path(self.asset_pack_dir))
        if self.staging_dir is not None:
            object.__setattr__(self, "staging_dir", Path(self.staging_dir))

    @classmethod
    def from_mapping(cls, raw: Mapping[str, Any]) -> "SemanticReadLayerPaths":
        _reject_unknown_keys(raw, _ALLOWED_PATH_KEYS, section="paths")
        semantic_root = raw.get("semantic_root")
        top5_root = raw.get("top5_root")
        if semantic_root in (None, "") or top5_root in (None, ""):
            raise SemanticReadLayerConfigError("semantic_root and top5_root are required")
        return cls(
            semantic_root=Path(str(semantic_root)),
            top5_root=Path(str(top5_root)),
            asset_pack_dir=_optional_path(raw.get("asset_pack_dir")),
            staging_dir=_optional_path(raw.get("staging_dir")),
        )


@dataclass(frozen=True)
class MedicationModelFacingConfig:
    paths: SemanticReadLayerPaths
    coverage_thresholds: Mapping[str, float] = field(default_factory=lambda: dict(DEFAULT_COVERAGE_THRESHOLDS))
    release_policy: str | None = None
    promote_if_all_gates_pass: bool = False
    threads: int = 4

    def __post_init__(self) -> None:
        if self.release_policy not in (None, "", RELEASE_POLICY_ID):
            raise SemanticReadLayerConfigError(f"unsupported medication ATC release policy: {self.release_policy}")
        if type(self.promote_if_all_gates_pass) is not bool:
            raise SemanticReadLayerConfigError("promote_if_all_gates_pass must be a boolean")
        if int(self.threads) < 1:
            raise SemanticReadLayerConfigError("threads must be >= 1")
        object.__setattr__(self, "threads", int(self.threads))
        object.__setattr__(self, "coverage_thresholds", _parse_coverage_thresholds_or_config_error(self.coverage_thresholds))

    @classmethod
    def from_mapping(cls, paths: SemanticReadLayerPaths, raw: Mapping[str, Any]) -> "MedicationModelFacingConfig":
        _reject_unknown_keys(raw, _ALLOWED_MEDICATION_MODEL_FACING_KEYS, section="medication_model_facing")
        sub_paths = _paths_with_overrides(paths, raw)
        thresholds = raw.get("coverage_thresholds", dict(DEFAULT_COVERAGE_THRESHOLDS))
        return cls(
            paths=sub_paths,
            coverage_thresholds=_parse_coverage_thresholds_or_config_error(thresholds),
            release_policy=_optional_str(raw.get("release_policy")),
            promote_if_all_gates_pass=_required_bool(
                raw.get("promote_if_all_gates_pass", False),
                section="medication_model_facing",
                key="promote_if_all_gates_pass",
            ),
            threads=int(raw.get("threads", 4)),
        )


@dataclass(frozen=True)
class MedicationModelInputsConfig:
    paths: SemanticReadLayerPaths

    @classmethod
    def from_mapping(cls, paths: SemanticReadLayerPaths, raw: Mapping[str, Any]) -> "MedicationModelInputsConfig":
        _reject_unknown_keys(raw, _ALLOWED_EMPTY_SECTION_KEYS, section="medication_model_inputs")
        return cls(paths=paths)


@dataclass(frozen=True)
class LabTransferPreflightConfig:
    paths: SemanticReadLayerPaths

    @classmethod
    def from_mapping(cls, paths: SemanticReadLayerPaths, raw: Mapping[str, Any]) -> "LabTransferPreflightConfig":
        _reject_unknown_keys(raw, _ALLOWED_EMPTY_SECTION_KEYS, section="lab_transfer_preflight")
        return cls(paths=paths)


@dataclass(frozen=True)
class SemanticReadLayerConfig:
    """Composite package config for schema-on-read semantic operations.

    The config object is deliberately safety-conservative: it can point the
    reader/builders at roots and approved policy parameters, but it cannot add
    model-facing domains, alter source allowlists, disable manifest validation,
    or expose oracle/provenance-only fields.
    """

    paths: SemanticReadLayerPaths
    medication_model_facing: MedicationModelFacingConfig | None = None
    medication_model_inputs: MedicationModelInputsConfig | None = None
    lab_transfer_preflight: LabTransferPreflightConfig | None = None

    def __post_init__(self) -> None:
        if self.medication_model_facing is None:
            object.__setattr__(self, "medication_model_facing", MedicationModelFacingConfig(paths=self.paths))
        if self.medication_model_inputs is None:
            object.__setattr__(self, "medication_model_inputs", MedicationModelInputsConfig(paths=self.paths))
        if self.lab_transfer_preflight is None:
            object.__setattr__(self, "lab_transfer_preflight", LabTransferPreflightConfig(paths=self.paths))

    @classmethod
    def from_mapping(cls, raw: Mapping[str, Any]) -> "SemanticReadLayerConfig":
        _scan_for_forbidden_keys(raw)
        _reject_unknown_keys(raw, _ALLOWED_TOP_LEVEL_KEYS, section="config")
        path_payload: dict[str, Any] = {}
        if isinstance(raw.get("paths"), Mapping):
            path_payload.update(dict(raw["paths"]))
        for key in _ALLOWED_PATH_KEYS:
            if key in raw:
                path_payload[key] = raw[key]
        paths = SemanticReadLayerPaths.from_mapping(path_payload)
        med_facing_raw = _section(raw, "medication_model_facing")
        model_inputs_raw = _section(raw, "medication_model_inputs")
        lab_transfer_raw = _section(raw, "lab_transfer_preflight")
        med_facing = MedicationModelFacingConfig.from_mapping(paths, med_facing_raw)
        return cls(
            paths=paths,
            medication_model_facing=med_facing,
            medication_model_inputs=MedicationModelInputsConfig.from_mapping(paths, model_inputs_raw),
            lab_transfer_preflight=LabTransferPreflightConfig.from_mapping(paths, lab_transfer_raw),
        )

    @classmethod
    def from_file(cls, path: str | Path) -> "SemanticReadLayerConfig":
        file_path = Path(path)
        if not file_path.exists():
            raise SemanticReadLayerConfigError(f"config file does not exist: {file_path}")
        suffix = file_path.suffix.lower()
        if suffix == ".toml":
            with file_path.open("rb") as handle:
                payload = tomllib.load(handle)
        elif suffix == ".json":
            payload = json.loads(file_path.read_text())
        else:
            raise SemanticReadLayerConfigError("config file must be TOML or JSON")
        if not isinstance(payload, Mapping):
            raise SemanticReadLayerConfigError("config file root must be an object/table")
        return cls.from_mapping(payload)

    def with_overrides(
        self,
        *,
        semantic_root: str | Path | None = None,
        top5_root: str | Path | None = None,
        asset_pack_dir: str | Path | None = None,
        staging_dir: str | Path | None = None,
        coverage_thresholds: str | Mapping[str, float] | None = None,
        release_policy: str | None = None,
        promote_if_all_gates_pass: bool | None = None,
        threads: int | None = None,
    ) -> "SemanticReadLayerConfig":
        paths = replace(
            self.paths,
            semantic_root=Path(semantic_root) if semantic_root is not None else self.paths.semantic_root,
            top5_root=Path(top5_root) if top5_root is not None else self.paths.top5_root,
            asset_pack_dir=Path(asset_pack_dir) if asset_pack_dir is not None else self.paths.asset_pack_dir,
            staging_dir=Path(staging_dir) if staging_dir is not None else self.paths.staging_dir,
        )
        current_med = self.medication_model_facing
        if current_med is None:
            current_med = MedicationModelFacingConfig(paths=paths)
        med = MedicationModelFacingConfig(
            paths=paths,
            coverage_thresholds=_parse_coverage_thresholds_or_config_error(coverage_thresholds) if coverage_thresholds is not None else current_med.coverage_thresholds,
            release_policy=release_policy if release_policy is not None else current_med.release_policy,
            promote_if_all_gates_pass=promote_if_all_gates_pass if promote_if_all_gates_pass is not None else current_med.promote_if_all_gates_pass,
            threads=threads if threads is not None else current_med.threads,
        )
        return SemanticReadLayerConfig(
            paths=paths,
            medication_model_facing=med,
            medication_model_inputs=MedicationModelInputsConfig(paths=paths),
            lab_transfer_preflight=LabTransferPreflightConfig(paths=paths),
        )


def load_config(path: str | Path) -> SemanticReadLayerConfig:
    return SemanticReadLayerConfig.from_file(path)


def config_from_paths(
    *,
    semantic_root: str | Path,
    top5_root: str | Path,
    asset_pack_dir: str | Path | None = None,
    staging_dir: str | Path | None = None,
) -> SemanticReadLayerConfig:
    paths = SemanticReadLayerPaths(
        semantic_root=Path(semantic_root),
        top5_root=Path(top5_root),
        asset_pack_dir=_optional_path(asset_pack_dir),
        staging_dir=_optional_path(staging_dir),
    )
    return SemanticReadLayerConfig(paths=paths)


def coerce_config(
    config_or_paths: SemanticReadLayerConfig | SemanticReadLayerPaths | Mapping[str, Any] | str | Path | None = None,
    *,
    semantic_root: str | Path | None = None,
    top5_root: str | Path | None = None,
    asset_pack_dir: str | Path | None = None,
    staging_dir: str | Path | None = None,
    coverage_thresholds: str | Mapping[str, float] | None = None,
    release_policy: str | None = None,
    promote_if_all_gates_pass: bool | None = None,
    threads: int | None = None,
) -> SemanticReadLayerConfig:
    if isinstance(config_or_paths, SemanticReadLayerConfig):
        config = config_or_paths
    elif isinstance(config_or_paths, SemanticReadLayerPaths):
        config = SemanticReadLayerConfig(paths=config_or_paths)
    elif isinstance(config_or_paths, Mapping):
        config = SemanticReadLayerConfig.from_mapping(config_or_paths)
    elif config_or_paths is not None:
        config = SemanticReadLayerConfig.from_file(config_or_paths)
    else:
        if semantic_root is None or top5_root is None:
            raise SemanticReadLayerConfigError("semantic_root and top5_root are required")
        config = config_from_paths(
            semantic_root=semantic_root,
            top5_root=top5_root,
            asset_pack_dir=asset_pack_dir,
            staging_dir=staging_dir,
        )
        # Path overrides were already applied at construction time.
        asset_pack_dir = None
        staging_dir = None
    return config.with_overrides(
        semantic_root=semantic_root,
        top5_root=top5_root,
        asset_pack_dir=asset_pack_dir,
        staging_dir=staging_dir,
        coverage_thresholds=coverage_thresholds,
        release_policy=release_policy,
        promote_if_all_gates_pass=promote_if_all_gates_pass,
        threads=threads,
    )


def _parse_coverage_thresholds_or_config_error(raw: str | Mapping[str, float] | None) -> dict[str, float]:
    try:
        return parse_coverage_thresholds(raw)
    except ValueError as exc:
        raise SemanticReadLayerConfigError(str(exc)) from exc


def _required_bool(value: Any, *, section: str, key: str) -> bool:
    if type(value) is not bool:
        raise SemanticReadLayerConfigError(f"{section}.{key} must be a boolean")
    return value


def _optional_path(value: Any) -> Path | None:
    if value in (None, ""):
        return None
    return Path(str(value))


def _optional_str(value: Any) -> str | None:
    if value in (None, ""):
        return None
    return str(value)


def _section(raw: Mapping[str, Any], key: str) -> Mapping[str, Any]:
    value = raw.get(key, {})
    if value in (None, ""):
        return {}
    if not isinstance(value, Mapping):
        raise SemanticReadLayerConfigError(f"{key} must be an object/table")
    return value


def _paths_with_overrides(paths: SemanticReadLayerPaths, raw: Mapping[str, Any]) -> SemanticReadLayerPaths:
    return replace(
        paths,
        asset_pack_dir=_optional_path(raw.get("asset_pack_dir")) if "asset_pack_dir" in raw else paths.asset_pack_dir,
        staging_dir=_optional_path(raw.get("staging_dir")) if "staging_dir" in raw else paths.staging_dir,
    )


def _reject_unknown_keys(raw: Mapping[str, Any], allowed: set[str], *, section: str) -> None:
    unknown = sorted(str(key) for key in raw if str(key) not in allowed)
    if unknown:
        raise SemanticReadLayerConfigError(f"unsupported {section} config key(s): {', '.join(unknown)}")


def _scan_for_forbidden_keys(value: Any, *, path: str = "config") -> None:
    if isinstance(value, Mapping):
        for key, nested in value.items():
            key_text = str(key)
            if key_text in _FORBIDDEN_CONFIG_KEYS:
                raise SemanticReadLayerConfigError(f"forbidden safety-sensitive config key at {path}.{key_text}")
            _scan_for_forbidden_keys(nested, path=f"{path}.{key_text}")
    elif isinstance(value, list):
        for index, nested in enumerate(value):
            _scan_for_forbidden_keys(nested, path=f"{path}[{index}]")


__all__ = [
    "ConfigError",
    "LabTransferPreflightConfig",
    "MedicationModelFacingConfig",
    "MedicationModelInputsConfig",
    "SemanticReadLayerConfig",
    "SemanticReadLayerConfigError",
    "SemanticReadLayerPaths",
    "coerce_config",
    "config_from_paths",
    "load_config",
]
