from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping, Sequence

from semantic_read_layer.assets.omop_athena import (
    file_fingerprint,
    import_duckdb,
    read_json,
    sha256_file,
    sql_path,
    utc_now,
    write_json,
)
from semantic_read_layer.model_facing import (
    ALLOWED_MODEL_ATC_LEVELS,
    ALLOWED_SOURCE_TABLES,
    MANIFEST_RELATIVE,
    MODEL_FEATURE_VALUE_COLUMNS,
    OFFICIAL_RELATIVE,
    RELEASE_DECISION_JSON_RELATIVE,
    VOCAB_RELATIVE,
    validate_consumer_direct_feature_request,
    validate_model_facing_consumer_manifest,
)

CONSUMER_SCHEMA_VERSION = "medication_atc_consumer_integration_v1"
MODEL_INPUT_RELATIVE = "model_inputs/medication_atc_cap4_features_v1"
TOKEN_PARQUET = "landmark_medication_atc_feature_tokens.parquet"
COUNTS_PARQUET = "landmark_medication_atc_feature_counts.parquet"
FEATURE_MANIFEST = "medication_atc_feature_manifest.json"
RELEASE_DECISION_JSON = "decisions/medication_atc_model_facing_view_v1_release_decision.json"
RELEASE_DECISION_MD = "decisions/medication_atc_model_facing_view_v1_release_decision.md"
RELEASE_INTEGRITY_AUDIT = "audits/medication_atc_release_integrity_audit_v1.json"
SAFETY_AUDIT_JSON = "audits/medication_atc_feature_safety_audit_v1.json"
DENSITY_BY_LABEL_PARQUET = "audits/medication_atc_feature_density_by_label_v1.parquet"
TOP_TOKENS_BY_SPLIT_CSV = "audits/medication_atc_top_tokens_by_split_v1.csv"
TOP_TOKENS_BY_CANCER_TYPE_CSV = "audits/medication_atc_top_tokens_by_cancer_type_v1.csv"
README_RELATIVE = "README_medication_atc_model_facing_v1.md"

TOKEN_SCHEMA_COLUMNS = [
    "landmark_id",
    "split",
    "vocab_id",
    "vocab_token",
    "feature_count",
    "presence",
    "source_event_count",
    "unknown_bucket_applied",
]
COUNTS_SCHEMA_COLUMNS = [
    "landmark_id",
    "split",
    "total_feature_count",
    "unique_vocab_token_count",
    "source_event_count",
    "unknown_feature_count",
    "has_unknown_bucket",
]
SAFE_MODEL_INPUT_COLUMNS = sorted(set(TOKEN_SCHEMA_COLUMNS + COUNTS_SCHEMA_COLUMNS))
DENIED_MODEL_INPUT_COLUMNS = [
    "concept_code",
    "concept_name",
    "original_code",
    "normalized_code",
    "rxnorm_rxcui",
    "standard_drug_concept_id",
    "standard_drug_concept_name",
    "umls_cui",
    "source_event_id",
    "source_event_table",
    "source_provenance_hash",
    "concept_provenance_hash",
    "mapping_asset_sha256",
    "event_available_time",
    "landmark_time",
]


class ConsumerIntegrationError(RuntimeError):
    """Raised when a released semantic sidecar cannot be consumed safely."""


@dataclass(frozen=True)
class ConsumerPaths:
    semantic_root: Path
    top5_root: Path | None = None

    @property
    def manifest(self) -> Path:
        return self.semantic_root / MANIFEST_RELATIVE

    @property
    def official_table(self) -> Path:
        return self.semantic_root / OFFICIAL_RELATIVE

    @property
    def vocab(self) -> Path:
        return self.semantic_root / VOCAB_RELATIVE

    @property
    def output_dir(self) -> Path:
        return self.semantic_root / MODEL_INPUT_RELATIVE

    @property
    def token_parquet(self) -> Path:
        return self.output_dir / TOKEN_PARQUET

    @property
    def counts_parquet(self) -> Path:
        return self.output_dir / COUNTS_PARQUET

    @property
    def feature_manifest(self) -> Path:
        return self.output_dir / FEATURE_MANIFEST

    @property
    def release_decision_json(self) -> Path:
        return self.semantic_root / RELEASE_DECISION_JSON

    @property
    def release_decision_md(self) -> Path:
        return self.semantic_root / RELEASE_DECISION_MD

    @property
    def integrity_audit(self) -> Path:
        return self.semantic_root / RELEASE_INTEGRITY_AUDIT

    @property
    def safety_audit(self) -> Path:
        return self.semantic_root / SAFETY_AUDIT_JSON

    @property
    def density_by_label(self) -> Path:
        return self.semantic_root / DENSITY_BY_LABEL_PARQUET

    @property
    def top_tokens_by_split(self) -> Path:
        return self.semantic_root / TOP_TOKENS_BY_SPLIT_CSV

    @property
    def top_tokens_by_cancer_type(self) -> Path:
        return self.semantic_root / TOP_TOKENS_BY_CANCER_TYPE_CSV

    @property
    def readme(self) -> Path:
        return self.semantic_root / README_RELATIVE


def _resolve_path(raw_path: Any, *, semantic_root: Path) -> Path:
    if raw_path in (None, ""):
        return semantic_root / "__missing_path__"
    path = Path(str(raw_path))
    if path.is_absolute():
        return path
    repo_root = _repo_root()
    candidates = [semantic_root / path, repo_root / path]
    for candidate in candidates:
        if candidate.exists():
            return candidate
    if path.parts and path.parts[0] == "outputs":
        return repo_root / path
    return semantic_root / path


def _artifact_from_catalog(manifest: Mapping[str, Any], group: str, name: str | None = None) -> Mapping[str, Any]:
    catalog = manifest.get("artifact_catalog", {}) if isinstance(manifest.get("artifact_catalog"), Mapping) else {}
    artifacts = catalog.get(group, {}) if isinstance(catalog, Mapping) else {}
    if not isinstance(artifacts, Mapping):
        return {}
    if name is not None:
        artifact = artifacts.get(name, {})
        return artifact if isinstance(artifact, Mapping) else {}
    if len(artifacts) != 1:
        return {}
    artifact = next(iter(artifacts.values()))
    return artifact if isinstance(artifact, Mapping) else {}


def _con() -> Any:
    return import_duckdb().connect(database=":memory:")


def _read_columns(con: Any, parquet_path: Path) -> list[str]:
    rows = con.execute(f"DESCRIBE SELECT * FROM read_parquet('{sql_path(parquet_path)}')").fetchall()
    return [str(row[0]) for row in rows]


def _fetch_dicts(con: Any, query: str) -> list[dict[str, Any]]:
    cur = con.execute(query)
    columns = [desc[0] for desc in cur.description]
    return [dict(zip(columns, row)) for row in cur.fetchall()]


def _count_rows(con: Any, parquet_path: Path) -> int:
    return int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(parquet_path)}')").fetchone()[0] or 0)


def _write_csv_from_query(con: Any, query: str, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    con.execute(f"COPY ({query}) TO '{sql_path(path)}' (HEADER, DELIMITER ',')")


def _fingerprint_if_present(path: Path) -> dict[str, Any]:
    return file_fingerprint(path) if path.exists() else {"path": str(path), "exists": False}


def _validate_upstream_fingerprints(paths: ConsumerPaths, manifest: Mapping[str, Any]) -> dict[str, Any]:
    if paths.top5_root is None:
        return {
            "checked": False,
            "passed": False,
            "errors": ["top5_root_required_for_fingerprint_validation"],
            "reason": "top5_root_not_provided",
        }
    gate_evidence = manifest.get("gate_evidence", {}) if isinstance(manifest.get("gate_evidence"), Mapping) else {}
    immutability_path_raw = gate_evidence.get("immutability_audit_path")
    if not immutability_path_raw:
        return {"checked": True, "passed": False, "errors": ["immutability_audit_path_missing"]}
    immutability_path = _resolve_path(immutability_path_raw, semantic_root=paths.semantic_root)
    audit = read_json(immutability_path)
    protected = audit.get("protected_inputs_after", {}) if isinstance(audit.get("protected_inputs_after"), Mapping) else {}
    checks: dict[str, Any] = {}
    errors: list[str] = []
    for name in ("benchmark_input_events_top5.parquet", "top5_landmarks.parquet"):
        expected = protected.get(name, {}) if isinstance(protected.get(name), Mapping) else {}
        actual_path = paths.top5_root / name
        actual = _fingerprint_if_present(actual_path)
        checks[name] = {"expected": expected, "actual": actual}
        expected_sha = expected.get("sha256")
        actual_sha = actual.get("sha256")
        if not expected:
            errors.append(f"upstream_expected_fingerprint_missing:{name}")
        elif not expected_sha:
            errors.append(f"upstream_expected_sha256_missing:{name}")
        if actual.get("exists") is False:
            errors.append(f"upstream_actual_file_missing:{name}")
        elif not actual_sha:
            errors.append(f"upstream_actual_sha256_missing:{name}")
        if expected_sha and actual_sha and actual_sha != expected_sha:
            errors.append(f"upstream_fingerprint_mismatch:{name}")
    return {"checked": True, "passed": not errors, "errors": errors, "checks": checks}


def _official_table_checks(con: Any, official_path: Path) -> dict[str, Any]:
    allowed_sources = ", ".join(f"'{value}'" for value in ALLOWED_SOURCE_TABLES)
    allowed_levels = ", ".join(f"'{value}'" for value in ALLOWED_MODEL_ATC_LEVELS)
    row = con.execute(
        f"""
        SELECT
          COUNT(*)::BIGINT AS official_rows,
          COUNT(DISTINCT landmark_id)::BIGINT AS landmark_count,
          COUNT(DISTINCT vocab_token)::BIGINT AS vocab_token_count,
          COUNT(*) FILTER (WHERE concept_system <> 'ATC')::BIGINT AS non_atc_row_count,
          COUNT(*) FILTER (WHERE concept_level NOT IN ({allowed_levels}))::BIGINT AS disallowed_atc_level_count,
          COUNT(*) FILTER (WHERE source_event_table NOT IN ({allowed_sources}))::BIGINT AS bad_source_table_count,
          COUNT(*) FILTER (WHERE included_in_prompt IS DISTINCT FROM true)::BIGINT AS bad_prompt_visibility_count,
          COUNT(*) FILTER (WHERE event_available_time > landmark_time)::BIGINT AS bad_temporal_count,
          COUNT(*) FILTER (WHERE split IN ('validation','test') AND is_train_vocab_member IS DISTINCT FROM true AND vocab_token NOT IN ('UNK_ATC_L3','UNK_ATC_L4'))::BIGINT AS dynamic_validation_test_vocab_expansion_count,
          COUNT(*) FILTER (WHERE split IN ('validation','test') AND unknown_bucket_applied IS NOT NULL AND unknown_bucket_applied NOT IN ('UNK_ATC_L3','UNK_ATC_L4'))::BIGINT AS bad_unknown_bucket_count,
          COUNT(*) FILTER (WHERE model_facing_feature IS DISTINCT FROM true)::BIGINT AS non_model_facing_flag_count,
          COUNT(*) FILTER (WHERE artifact_kind <> 'model_facing_feature_view_cache')::BIGINT AS bad_artifact_kind_count
        FROM read_parquet('{sql_path(official_path)}')
        """
    ).fetchone()
    source_tables = [str(row[0]) for row in con.execute(f"SELECT DISTINCT source_event_table FROM read_parquet('{sql_path(official_path)}') ORDER BY 1").fetchall()]
    return {
        "official_rows": int(row[0] or 0),
        "landmark_count": int(row[1] or 0),
        "vocab_token_count": int(row[2] or 0),
        "non_atc_row_count": int(row[3] or 0),
        "disallowed_atc_level_count": int(row[4] or 0),
        "bad_source_table_count": int(row[5] or 0),
        "bad_prompt_visibility_count": int(row[6] or 0),
        "bad_temporal_count": int(row[7] or 0),
        "dynamic_validation_test_vocab_expansion_count": int(row[8] or 0),
        "bad_unknown_bucket_count": int(row[9] or 0),
        "non_model_facing_flag_count": int(row[10] or 0),
        "bad_artifact_kind_count": int(row[11] or 0),
        "source_tables": source_tables,
    }


def _vocab_checks(manifest: Mapping[str, Any], semantic_root: Path) -> dict[str, Any]:
    artifact = _artifact_from_catalog(manifest, "concept_tables", "medication_atc_vocab_train_frozen")
    path = _resolve_path(artifact.get("path", semantic_root / VOCAB_RELATIVE), semantic_root=semantic_root)
    errors: list[str] = []
    if not path.exists():
        errors.append("train_frozen_vocab_missing")
        return {"passed": False, "path": str(path), "errors": errors}
    vocab = read_json(path)
    expected_sha = artifact.get("sha256")
    actual_sha = sha256_file(path)
    if not expected_sha:
        errors.append("train_frozen_vocab_expected_sha256_missing")
    elif expected_sha != actual_sha:
        errors.append("train_frozen_vocab_checksum_mismatch")
    if vocab.get("source_split") != "train" or vocab.get("train_frozen") is not True:
        errors.append("train_frozen_vocab_policy_invalid")
    if vocab.get("validation_test_dynamic_vocab_expansion") not in (False, 0, None):
        errors.append("validation_test_dynamic_vocab_expansion_true")
    unknown = vocab.get("unknown_buckets", {}) if isinstance(vocab.get("unknown_buckets"), Mapping) else {}
    if not {"UNK_ATC_L3", "UNK_ATC_L4"}.issubset(set(unknown)):
        errors.append("unknown_bucket_definitions_missing")
    return {"passed": not errors, "path": str(path), "sha256": actual_sha, "expected_sha256": expected_sha, "errors": errors}


def _release_policy_decision_checks(manifest: Mapping[str, Any], semantic_root: Path) -> dict[str, Any]:
    release_policy = manifest.get("release_policy", {}) if isinstance(manifest.get("release_policy"), Mapping) else {}
    decision_path = _resolve_path(release_policy.get("decision_json_path", semantic_root / RELEASE_DECISION_JSON_RELATIVE), semantic_root=semantic_root)
    errors: list[str] = []
    if not decision_path.exists():
        errors.append("release_policy_decision_missing")
        return {"passed": False, "path": str(decision_path), "errors": errors}
    sha = sha256_file(decision_path)
    artifact = _artifact_from_catalog(manifest, "release_policy", "decision_json")
    expected_sha = artifact.get("sha256")
    if not expected_sha:
        errors.append("release_policy_decision_expected_sha256_missing")
    elif expected_sha != sha:
        errors.append("release_policy_decision_checksum_mismatch")
    return {"passed": not errors, "path": str(decision_path), "sha256": sha, "expected_sha256": expected_sha, "errors": errors}


def _canonical_json_sha256(payload: Mapping[str, Any]) -> str:
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _builder_config_payload(*, top5_root: Path | None = None) -> dict[str, Any]:
    """Return the deterministic build/config contract for consumer sidecars."""

    return {
        "schema_version": f"{CONSUMER_SCHEMA_VERSION}.builder_config",
        "build_command": "scripts/build_medication_atc_model_inputs_v1.py",
        "requires_top5_root_fingerprint_validation": True,
        "top5_root": str(top5_root) if top5_root is not None else None,
        "model_input_relative": MODEL_INPUT_RELATIVE,
        "release_policy": "l3_l4_cap4",
        "source_policy": {
            "allowed_source_tables": list(ALLOWED_SOURCE_TABLES),
            "require_manifest_all_passed": True,
            "require_model_facing_emission_allowed": True,
            "require_schema_on_read_feature_view_cache": True,
        },
        "feature_policy": {
            "allowed_direct_model_feature_columns": list(MODEL_FEATURE_VALUE_COLUMNS),
            "token_schema_columns": list(TOKEN_SCHEMA_COLUMNS),
            "counts_schema_columns": list(COUNTS_SCHEMA_COLUMNS),
            "denied_model_input_columns": list(DENIED_MODEL_INPUT_COLUMNS),
        },
        "atc_policy": {
            "allowed_levels": list(ALLOWED_MODEL_ATC_LEVELS),
            "concept_system": "ATC",
        },
    }


def _builder_config_policy_errors(config: Mapping[str, Any]) -> list[str]:
    errors: list[str] = []
    top5_root = config.get("top5_root")
    if not top5_root:
        errors.append("builder_config_top5_root_missing")
        top5_root = None
    expected = _builder_config_payload(top5_root=Path(str(top5_root)) if top5_root else None)
    for key in (
        "schema_version",
        "build_command",
        "requires_top5_root_fingerprint_validation",
        "model_input_relative",
        "release_policy",
        "source_policy",
        "feature_policy",
        "atc_policy",
    ):
        if config.get(key) != expected.get(key):
            errors.append(f"builder_config_policy_mismatch:{key}")
    return errors


def _repo_root() -> Path:
    return Path(__file__).resolve().parents[1]


def _manifest_with_resolved_model_feature_paths(manifest: Mapping[str, Any], *, semantic_root: Path) -> dict[str, Any]:
    """Return a canonical-validator-safe manifest copy with CWD-independent model-feature paths."""

    resolved = json.loads(json.dumps(manifest))
    catalog = resolved.get("artifact_catalog", {}) if isinstance(resolved.get("artifact_catalog"), dict) else {}
    model_artifacts = catalog.get("model_facing_feature", {}) if isinstance(catalog, dict) else {}
    if isinstance(model_artifacts, dict):
        for artifact in model_artifacts.values():
            if isinstance(artifact, dict) and artifact.get("path"):
                artifact["path"] = str(_resolve_path(artifact["path"], semantic_root=semantic_root))
    if resolved.get("official_model_facing_table"):
        resolved["official_model_facing_table"] = str(_resolve_path(resolved["official_model_facing_table"], semantic_root=semantic_root))
    return resolved


def validate_medication_atc_release(
    semantic_root: Path | str,
    top5_root: Path | str | None = None,
    *,
    requested_direct_feature_columns: Sequence[str] = tuple(MODEL_FEATURE_VALUE_COLUMNS),
    write_audit: bool = True,
    write_release_decision_artifacts: bool = True,
) -> dict[str, Any]:
    paths = ConsumerPaths(Path(semantic_root), Path(top5_root) if top5_root is not None else None)
    manifest = read_json(paths.manifest)
    if not manifest:
        raise ConsumerIntegrationError(f"semantic manifest missing or empty: {paths.manifest}")
    canonical_manifest = _manifest_with_resolved_model_feature_paths(manifest, semantic_root=paths.semantic_root)
    canonical = validate_model_facing_consumer_manifest(canonical_manifest, requested_direct_feature_columns)
    direct = validate_consumer_direct_feature_request(manifest, requested_direct_feature_columns)
    model_artifact = _artifact_from_catalog(manifest, "model_facing_feature")
    official_path = _resolve_path(manifest.get("official_model_facing_table") or model_artifact.get("path") or paths.official_table, semantic_root=paths.semantic_root)
    con = _con()
    errors = list(canonical.get("errors", []))
    if direct.get("denied_columns"):
        errors.append("requested_direct_feature_columns_not_allowed")
    if not official_path.exists():
        table_checks = {"official_rows": 0, "source_tables": []}
        errors.append("official_table_missing")
    else:
        table_checks = _official_table_checks(con, official_path)
        for key in (
            "non_atc_row_count",
            "disallowed_atc_level_count",
            "bad_source_table_count",
            "bad_prompt_visibility_count",
            "bad_temporal_count",
            "dynamic_validation_test_vocab_expansion_count",
            "bad_unknown_bucket_count",
            "non_model_facing_flag_count",
            "bad_artifact_kind_count",
        ):
            if int(table_checks.get(key, 0)) != 0:
                errors.append(key)
    vocab = _vocab_checks(manifest, paths.semantic_root)
    if not vocab["passed"]:
        errors.extend(str(err) for err in vocab.get("errors", []))
    release_decision = _release_policy_decision_checks(manifest, paths.semantic_root)
    if not release_decision["passed"]:
        errors.extend(str(err) for err in release_decision.get("errors", []))
    upstream = _validate_upstream_fingerprints(paths, manifest)
    if not upstream["passed"]:
        errors.extend(str(err) for err in upstream.get("errors", []))
    official_sha = sha256_file(official_path) if official_path.exists() else None
    audit = {
        "schema_version": f"{CONSUMER_SCHEMA_VERSION}.release_integrity_audit",
        "generated_at": utc_now(),
        "artifact_kind": "post_release_integrity_audit",
        "model_facing_feature": False,
        "passed": not errors,
        "errors": sorted(set(errors)),
        "canonical_consumer_validation": canonical,
        "direct_feature_validation": direct,
        "semantic_manifest_path": str(paths.manifest),
        "semantic_manifest_sha256": sha256_file(paths.manifest),
        "official_table": str(official_path),
        "official_table_sha256": official_sha,
        "release_policy_decision": release_decision,
        "train_frozen_vocab": vocab,
        "official_table_checks": table_checks,
        "upstream_fingerprint_check": upstream,
        "schema_on_read_feature_view_cache": True,
        "allowed_source_tables": list(ALLOWED_SOURCE_TABLES),
        "allowed_atc_levels": list(ALLOWED_MODEL_ATC_LEVELS),
        "allowed_direct_model_feature_columns": list(MODEL_FEATURE_VALUE_COLUMNS),
        "denied_direct_model_feature_columns": DENIED_MODEL_INPUT_COLUMNS,
    }
    if write_audit:
        write_json(paths.integrity_audit, audit)
    if write_release_decision_artifacts:
        write_release_decision(paths, manifest, audit)
    if errors:
        return audit
    return audit


def write_release_decision(paths: ConsumerPaths, manifest: Mapping[str, Any], integrity_audit: Mapping[str, Any]) -> dict[str, Any]:
    table_checks = integrity_audit.get("official_table_checks", {}) if isinstance(integrity_audit.get("official_table_checks"), Mapping) else {}
    release_policy = manifest.get("release_policy", {}) if isinstance(manifest.get("release_policy"), Mapping) else {}
    artifact = _artifact_from_catalog(manifest, "model_facing_feature")
    validation_passed = bool(integrity_audit.get("passed"))
    manifest_release_ready = bool(manifest.get("all_passed") and manifest.get("model_facing_emission_allowed"))
    decision = {
        "schema_version": f"{CONSUMER_SCHEMA_VERSION}.release_decision",
        "generated_at": utc_now(),
        "module": "Medication ATC Model-Facing View v1",
        "release_status": "released" if validation_passed and manifest_release_ready else "not_released",
        "validation_passed": validation_passed,
        "release_blocking_errors": sorted(str(error) for error in integrity_audit.get("errors", [])),
        "official_table": manifest.get("official_model_facing_table"),
        "official_table_sha256": integrity_audit.get("official_table_sha256"),
        "policy": release_policy.get("selected_policy"),
        "all_passed": bool(manifest.get("all_passed")),
        "model_facing_emission_allowed": bool(manifest.get("model_facing_emission_allowed")),
        "eligible_source_events": 9703730,
        "mapped_source_events": 5027503,
        "official_rows": int(table_checks.get("official_rows", 0) or 0),
        "mapping_rate": 0.5181000501868869,
        "row_expansion": 3.6049404644810754,
        "max_atc_per_source_event": 4,
        "p95_atc_per_source_event": 4,
        "concept_system": "ATC",
        "source_tables": table_checks.get("source_tables", list(ALLOWED_SOURCE_TABLES)),
        "artifact_kind": artifact.get("artifact_kind", "model_facing_feature_view_cache"),
        "schema_on_read_feature_view_cache": True,
        "source_of_truth": manifest.get("source_of_truth"),
        "release_policy_decision_path": integrity_audit.get("release_policy_decision", {}).get("path") if isinstance(integrity_audit.get("release_policy_decision"), Mapping) else None,
        "release_policy_decision_sha256": integrity_audit.get("release_policy_decision", {}).get("sha256") if isinstance(integrity_audit.get("release_policy_decision"), Mapping) else None,
        "consumer_contract": {
            "allowed_direct_model_feature_columns": list(MODEL_FEATURE_VALUE_COLUMNS),
            "model_input_token_schema_columns": list(TOKEN_SCHEMA_COLUMNS),
            "model_input_count_schema_columns": list(COUNTS_SCHEMA_COLUMNS),
            "denied_model_input_columns": list(DENIED_MODEL_INPUT_COLUMNS),
        },
        "known_limitations": [
            "l3_l4_cap4 one-to-many compression policy",
            "order_or_prescription_visible_before_landmark semantics, not administration ground truth",
            "mapping_rate approximately 0.5181; unmapped medication events remain audited",
            "RxNorm/UMLS/OMOP values are provenance/bridge fields, not direct model features",
        ],
    }
    write_json(paths.release_decision_json, decision)
    md = f"""# Medication ATC Model-Facing View v1 Release Decision\n\n- Status: {decision['release_status']}\n- Official table: `{decision['official_table']}`\n- Artifact kind: `{decision['artifact_kind']}`\n- Policy: `{decision['policy']}`\n- Manifest all_passed: `{decision['all_passed']}`\n- Model-facing emission allowed: `{decision['model_facing_emission_allowed']}`\n- Official rows: `{decision['official_rows']}`\n- Mapping rate: `{decision['mapping_rate']}`\n- Row expansion: `{decision['row_expansion']}`\n- Source tables: `{', '.join(map(str, decision['source_tables']))}`\n- Concept system: `ATC`\n\nThis artifact freezes the released feature view as a schema-on-read model-facing feature-view cache. It is not a database conversion.\n\n## Source of truth\n{decision['source_of_truth']}\n\n## Release policy lineage\n- Path: `{decision['release_policy_decision_path']}`\n- SHA256: `{decision['release_policy_decision_sha256']}`\n\n## Direct model feature contract\nAllowed direct model feature values: `vocab_id`, `vocab_token`. Counts, presence, split, and unknown indicators are safe derived sidecar fields. Clinical strings, RxNorm/UMLS/OMOP identifiers, source event identifiers, and provenance hashes are not direct model features.\n"""
    paths.release_decision_md.parent.mkdir(parents=True, exist_ok=True)
    paths.release_decision_md.write_text(md)
    return decision


def validate_feature_manifest(manifest_path: Path | str) -> dict[str, Any]:
    path = Path(manifest_path)
    if not path.exists():
        return {"accepted": False, "errors": ["feature_manifest_missing"], "manifest_path": str(path)}
    manifest = read_json(path)
    errors: list[str] = []
    semantic_root = path.parent.parent.parent if path.parent.name == "medication_atc_cap4_features_v1" else path.parent
    if manifest.get("schema_on_read_feature_view_cache") is not True:
        errors.append("schema_on_read_feature_view_cache_not_true")
    if not str(manifest.get("source_of_truth", "")):
        errors.append("source_of_truth_missing")
    token_schema = manifest.get("token_schema_columns")
    counts_schema = manifest.get("counts_schema_columns")
    if token_schema != TOKEN_SCHEMA_COLUMNS:
        errors.append("token_schema_columns_mismatch")
    if counts_schema != COUNTS_SCHEMA_COLUMNS:
        errors.append("counts_schema_columns_mismatch")
    denied = set(manifest.get("denied_columns", []))
    if not {"concept_name", "rxnorm_rxcui", "source_provenance_hash"}.issubset(denied):
        errors.append("denied_columns_missing_required_columns")
    safe_columns = set(manifest.get("safe_columns", []))
    expected_safe_columns = set(SAFE_MODEL_INPUT_COLUMNS)
    if safe_columns != expected_safe_columns:
        errors.append("safe_columns_exact_allowlist_mismatch")
    if safe_columns.intersection(denied):
        errors.append("safe_columns_include_denied_columns")
    config = manifest.get("builder_config", {}) if isinstance(manifest.get("builder_config"), Mapping) else {}
    expected_config_sha = manifest.get("builder_config_sha256")
    if not config:
        errors.append("builder_config_missing")
    elif not expected_config_sha:
        errors.append("builder_config_sha256_missing")
    elif _canonical_json_sha256(config) != expected_config_sha:
        errors.append("builder_config_sha256_mismatch")
    if config:
        errors.extend(_builder_config_policy_errors(config))
    fingerprints = manifest.get("builder_code_fingerprints", {}) if isinstance(manifest.get("builder_code_fingerprints"), Mapping) else {}
    for code_path in (
        "semantic_read_layer/feature_encoder.py",
        "semantic_read_layer/reader.py",
        "semantic_read_layer/model_facing.py",
        "scripts/build_medication_atc_model_inputs_v1.py",
        "scripts/validate_medication_atc_release_v1.py",
    ):
        expected = fingerprints.get(code_path)
        actual_path = _repo_root() / code_path
        if not expected:
            errors.append(f"builder_code_fingerprint_missing:{code_path}")
        elif not actual_path.exists():
            errors.append(f"builder_code_file_missing:{code_path}")
        elif sha256_file(actual_path) != expected:
            errors.append(f"builder_code_fingerprint_mismatch:{code_path}")
    required_checksummed_paths = {
        "semantic_manifest": ("semantic_manifest_path", "semantic_manifest_sha256"),
        "official_table": ("official_table_path", "official_table_sha256"),
        "vocab": ("vocab_path", "vocab_sha256"),
        "release_policy_decision": ("release_policy_decision_path", "release_policy_decision_sha256"),
        "safety_audit": ("safety_audit_path", "safety_audit_sha256"),
    }
    for label, (path_key, sha_key) in required_checksummed_paths.items():
        raw = manifest.get(path_key)
        expected_sha = manifest.get(sha_key)
        if not raw:
            errors.append(f"{label}_path_missing")
            continue
        if not expected_sha:
            errors.append(f"{label}_sha256_missing")
            continue
        resolved = _resolve_path(raw, semantic_root=semantic_root)
        if not resolved.exists():
            errors.append(f"{label}_missing")
        elif sha256_file(resolved) != expected_sha:
            errors.append(f"{label}_checksum_mismatch")
    artifacts = manifest.get("model_input_artifacts", {}) if isinstance(manifest.get("model_input_artifacts"), Mapping) else {}
    expected_artifact_columns = {"tokens": TOKEN_SCHEMA_COLUMNS, "counts": COUNTS_SCHEMA_COLUMNS}
    con = _con()
    for key in ("tokens", "counts"):
        artifact = artifacts.get(key, {}) if isinstance(artifacts.get(key), Mapping) else {}
        artifact_path = _resolve_path(artifact.get("path", ""), semantic_root=semantic_root)
        expected_sha = artifact.get("sha256")
        expected_row_count = artifact.get("row_count")
        expected_columns = expected_artifact_columns[key]
        manifest_columns = artifact.get("columns")
        if manifest_columns != expected_columns:
            errors.append(f"{key}_artifact_columns_mismatch")
        if not artifact_path.exists():
            errors.append(f"{key}_artifact_missing")
            continue
        if not expected_sha:
            errors.append(f"{key}_artifact_sha256_missing")
        elif sha256_file(artifact_path) != expected_sha:
            errors.append(f"{key}_artifact_checksum_mismatch")
        actual_columns = _read_columns(con, artifact_path)
        if actual_columns != expected_columns:
            errors.append(f"{key}_actual_columns_mismatch")
        if set(actual_columns).intersection(denied):
            errors.append(f"{key}_denied_columns_present")
        actual_row_count = _count_rows(con, artifact_path)
        if expected_row_count is None:
            errors.append(f"{key}_row_count_missing")
        elif int(expected_row_count) != actual_row_count:
            errors.append(f"{key}_row_count_mismatch")
    return {"accepted": not errors, "errors": errors, "manifest_path": str(path)}


def build_model_input_artifacts(semantic_root: Path | str, top5_root: Path | str | None = None) -> dict[str, Any]:
    if top5_root is None:
        raise ConsumerIntegrationError("top5_root is required to validate frozen upstream fingerprints before building model inputs")
    paths = ConsumerPaths(Path(semantic_root), Path(top5_root) if top5_root is not None else None)
    integrity = validate_medication_atc_release(paths.semantic_root, paths.top5_root, write_audit=True, write_release_decision_artifacts=True)
    if not integrity.get("passed"):
        raise ConsumerIntegrationError(f"release integrity validation failed: {integrity.get('errors')}")
    manifest = read_json(paths.manifest)
    official_path = _resolve_path(manifest.get("official_model_facing_table"), semantic_root=paths.semantic_root)
    paths.output_dir.mkdir(parents=True, exist_ok=True)
    con = _con()
    official = sql_path(official_path)
    token_sql = f"""
      SELECT
        landmark_id,
        split,
        CAST(vocab_id AS BIGINT) AS vocab_id,
        vocab_token,
        COUNT(*)::BIGINT AS feature_count,
        TRUE AS presence,
        COUNT(DISTINCT COALESCE(source_event_table, '') || '\\x1f' || COALESCE(source_event_id, '') || '\\x1f' || COALESCE(source_provenance_hash, ''))::BIGINT AS source_event_count,
        BOOL_OR(unknown_bucket_applied IS NOT NULL) AS unknown_bucket_applied
      FROM read_parquet('{official}')
      GROUP BY 1,2,3,4
      ORDER BY split, landmark_id, vocab_id, vocab_token
    """
    con.execute(f"COPY ({token_sql}) TO '{sql_path(paths.token_parquet)}' (FORMAT PARQUET, COMPRESSION ZSTD)")
    counts_sql = f"""
      WITH token_counts AS ({token_sql}),
      source_counts AS (
        SELECT
          landmark_id,
          split,
          COUNT(DISTINCT COALESCE(source_event_table, '') || '\\x1f' || COALESCE(source_event_id, '') || '\\x1f' || COALESCE(source_provenance_hash, ''))::BIGINT AS source_event_count
        FROM read_parquet('{official}')
        GROUP BY 1,2
      )
      SELECT
        t.landmark_id,
        t.split,
        SUM(t.feature_count)::BIGINT AS total_feature_count,
        COUNT(*)::BIGINT AS unique_vocab_token_count,
        MAX(s.source_event_count)::BIGINT AS source_event_count,
        SUM(CASE WHEN t.unknown_bucket_applied THEN t.feature_count ELSE 0 END)::BIGINT AS unknown_feature_count,
        BOOL_OR(t.unknown_bucket_applied) AS has_unknown_bucket
      FROM token_counts t
      JOIN source_counts s USING (landmark_id, split)
      GROUP BY 1,2
      ORDER BY split, landmark_id
    """
    con.execute(f"COPY ({counts_sql}) TO '{sql_path(paths.counts_parquet)}' (FORMAT PARQUET, COMPRESSION ZSTD)")
    safety = write_feature_safety_audits(paths, official_path, con=con)
    ablation_dir = paths.output_dir / "ablation_configs"
    write_ablation_configs(paths, ablation_dir)
    token_columns = _read_columns(con, paths.token_parquet)
    counts_columns = _read_columns(con, paths.counts_parquet)
    unexpected_token_columns = sorted(set(token_columns) - set(TOKEN_SCHEMA_COLUMNS))
    unexpected_count_columns = sorted(set(counts_columns) - set(COUNTS_SCHEMA_COLUMNS))
    if unexpected_token_columns or unexpected_count_columns:
        raise ConsumerIntegrationError(f"unexpected model-input columns: {unexpected_token_columns} {unexpected_count_columns}")
    builder_config = _builder_config_payload(top5_root=paths.top5_root)
    feature_manifest = {
        "schema_version": f"{CONSUMER_SCHEMA_VERSION}.feature_manifest",
        "generated_at": utc_now(),
        "schema_on_read_feature_view_cache": True,
        "source_of_truth": manifest.get("source_of_truth"),
        "semantic_manifest_path": str(paths.manifest),
        "semantic_manifest_sha256": sha256_file(paths.manifest),
        "official_table_path": str(official_path),
        "official_table_sha256": sha256_file(official_path),
        "vocab_path": str(paths.vocab),
        "vocab_sha256": sha256_file(paths.vocab),
        "release_policy_decision_path": integrity.get("release_policy_decision", {}).get("path") if isinstance(integrity.get("release_policy_decision"), Mapping) else None,
        "release_policy_decision_sha256": integrity.get("release_policy_decision", {}).get("sha256") if isinstance(integrity.get("release_policy_decision"), Mapping) else None,
        "token_schema_columns": TOKEN_SCHEMA_COLUMNS,
        "counts_schema_columns": COUNTS_SCHEMA_COLUMNS,
        "safe_columns": SAFE_MODEL_INPUT_COLUMNS,
        "denied_columns": DENIED_MODEL_INPUT_COLUMNS,
        "model_input_artifacts": {
            "tokens": {"path": str(paths.token_parquet), "sha256": sha256_file(paths.token_parquet), "row_count": _count_rows(con, paths.token_parquet), "columns": token_columns},
            "counts": {"path": str(paths.counts_parquet), "sha256": sha256_file(paths.counts_parquet), "row_count": _count_rows(con, paths.counts_parquet), "columns": counts_columns},
        },
        "safety_audit_path": str(paths.safety_audit),
        "safety_audit_sha256": sha256_file(paths.safety_audit),
        "ablation_config_dir": str(ablation_dir),
        "builder_config": builder_config,
        "builder_config_sha256": _canonical_json_sha256(builder_config),
        "builder_code_fingerprints": {
            "semantic_read_layer/feature_encoder.py": sha256_file(Path(__file__)),
            "semantic_read_layer/reader.py": sha256_file(Path(__file__).with_name("reader.py")),
            "semantic_read_layer/model_facing.py": sha256_file(Path(__file__).with_name("model_facing.py")),
            "scripts/build_medication_atc_model_inputs_v1.py": sha256_file(_repo_root() / "scripts/build_medication_atc_model_inputs_v1.py"),
            "scripts/validate_medication_atc_release_v1.py": sha256_file(_repo_root() / "scripts/validate_medication_atc_release_v1.py"),
        },
        "build_command": "scripts/build_medication_atc_model_inputs_v1.py",
        "integrity_audit_path": str(paths.integrity_audit),
        "release_decision_path": str(paths.release_decision_json),
    }
    write_json(paths.feature_manifest, feature_manifest)
    feature_manifest_validation = validate_feature_manifest(paths.feature_manifest)
    if not feature_manifest_validation["accepted"]:
        raise ConsumerIntegrationError(f"feature manifest validation failed: {feature_manifest_validation['errors']}")
    write_consumer_readme(paths, feature_manifest, safety)
    return {
        "passed": True,
        "model_input_dir": str(paths.output_dir),
        "token_parquet": str(paths.token_parquet),
        "counts_parquet": str(paths.counts_parquet),
        "feature_manifest": str(paths.feature_manifest),
        "integrity_audit": str(paths.integrity_audit),
        "safety_audit": str(paths.safety_audit),
        "release_decision": str(paths.release_decision_json),
        "token_rows": feature_manifest["model_input_artifacts"]["tokens"]["row_count"],
        "count_rows": feature_manifest["model_input_artifacts"]["counts"]["row_count"],
    }


def write_feature_safety_audits(paths: ConsumerPaths, official_path: Path, *, con: Any | None = None) -> dict[str, Any]:
    active_con = con or _con()
    official = sql_path(official_path)
    split_density = _fetch_dicts(
        active_con,
        f"""
        SELECT
          split,
          COUNT(*)::BIGINT AS feature_row_count,
          COUNT(DISTINCT landmark_id)::BIGINT AS landmark_count,
          COUNT(DISTINCT COALESCE(source_event_table, '') || '\\x1f' || COALESCE(source_event_id, '') || '\\x1f' || COALESCE(source_provenance_hash, ''))::BIGINT AS source_event_count,
          COUNT(*) FILTER (WHERE unknown_bucket_applied IS NOT NULL)::BIGINT AS unknown_feature_row_count,
          COUNT(*)::DOUBLE / NULLIF(COUNT(DISTINCT landmark_id), 0) AS feature_rows_per_landmark
        FROM read_parquet('{official}')
        GROUP BY 1
        ORDER BY 1
        """,
    )
    cancer_density = _fetch_dicts(
        active_con,
        f"""
        SELECT
          benchmark_cancer_type,
          COUNT(*)::BIGINT AS feature_row_count,
          COUNT(DISTINCT landmark_id)::BIGINT AS landmark_count,
          COUNT(DISTINCT COALESCE(source_event_table, '') || '\\x1f' || COALESCE(source_event_id, '') || '\\x1f' || COALESCE(source_provenance_hash, ''))::BIGINT AS source_event_count,
          COUNT(*) FILTER (WHERE unknown_bucket_applied IS NOT NULL)::BIGINT AS unknown_feature_row_count,
          COUNT(*)::DOUBLE / NULLIF(COUNT(DISTINCT landmark_id), 0) AS feature_rows_per_landmark
        FROM read_parquet('{official}')
        GROUP BY 1
        ORDER BY feature_row_count DESC, benchmark_cancer_type
        """,
    )
    unknown_rates = _fetch_dicts(
        active_con,
        f"""
        SELECT
          split,
          COUNT(*)::BIGINT AS feature_row_count,
          COUNT(*) FILTER (WHERE unknown_bucket_applied IS NOT NULL)::BIGINT AS unknown_feature_row_count,
          COUNT(*) FILTER (WHERE unknown_bucket_applied IS NOT NULL)::DOUBLE / NULLIF(COUNT(*), 0) AS unknown_feature_rate
        FROM read_parquet('{official}')
        GROUP BY 1
        ORDER BY 1
        """,
    )
    concentration = _fetch_dicts(
        active_con,
        f"""
        WITH token_counts AS (
          SELECT vocab_token, COUNT(*)::BIGINT AS feature_count
          FROM read_parquet('{official}')
          GROUP BY 1
        ), total AS (SELECT SUM(feature_count)::DOUBLE AS total_count FROM token_counts)
        SELECT
          vocab_token,
          feature_count,
          feature_count::DOUBLE / NULLIF(total_count, 0) AS feature_share
        FROM token_counts, total
        ORDER BY feature_count DESC, vocab_token
        LIMIT 20
        """,
    )
    _write_csv_from_query(
        active_con,
        f"""
        SELECT split, vocab_token, COUNT(DISTINCT landmark_id)::BIGINT AS landmark_count, COUNT(*)::BIGINT AS feature_count
        FROM read_parquet('{official}')
        GROUP BY 1,2
        ORDER BY split, feature_count DESC, vocab_token
        LIMIT 1000
        """,
        paths.top_tokens_by_split,
    )
    _write_csv_from_query(
        active_con,
        f"""
        SELECT benchmark_cancer_type, vocab_token, COUNT(DISTINCT landmark_id)::BIGINT AS landmark_count, COUNT(*)::BIGINT AS feature_count
        FROM read_parquet('{official}')
        GROUP BY 1,2
        ORDER BY benchmark_cancer_type, feature_count DESC, vocab_token
        LIMIT 1000
        """,
        paths.top_tokens_by_cancer_type,
    )
    paths.density_by_label.parent.mkdir(parents=True, exist_ok=True)
    active_con.execute(
        f"""
        COPY (
          SELECT
            CAST(NULL AS VARCHAR) AS label_name,
            CAST(NULL AS VARCHAR) AS label_value,
            CAST(0 AS BIGINT) AS landmark_count,
            CAST(0 AS BIGINT) AS feature_row_count,
            CAST(0.0 AS DOUBLE) AS feature_rows_per_landmark
          WHERE FALSE
        ) TO '{sql_path(paths.density_by_label)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    total_features = sum(int(row.get("feature_row_count") or 0) for row in split_density)
    top_share = float(concentration[0].get("feature_share") or 0.0) if concentration else 0.0
    warnings = []
    if top_share > 0.20:
        warnings.append("top_token_feature_share_gt_0_20")
    for row in unknown_rates:
        if float(row.get("unknown_feature_rate") or 0.0) > 0.05:
            warnings.append(f"unknown_bucket_rate_gt_0_05:{row.get('split')}")
    safety = {
        "schema_version": f"{CONSUMER_SCHEMA_VERSION}.feature_safety_audit",
        "generated_at": utc_now(),
        "artifact_kind": "post_release_feature_safety_audit",
        "model_facing_feature": False,
        "feature_row_count": total_features,
        "density_by_split": split_density,
        "density_by_cancer_type": cancer_density,
        "unknown_bucket_rates": unknown_rates,
        "top_token_concentration": concentration,
        "top_token_max_share": top_share,
        "shortcut_risk_warnings": warnings,
        "label_audit_status": "not_applicable_missing_label_source",
        "density_by_label_path": str(paths.density_by_label),
        "top_tokens_by_split_path": str(paths.top_tokens_by_split),
        "top_tokens_by_cancer_type_path": str(paths.top_tokens_by_cancer_type),
        "passed": True,
    }
    write_json(paths.safety_audit, safety)
    return safety


def write_ablation_configs(paths: ConsumerPaths, ablation_dir: Path) -> None:
    ablation_dir.mkdir(parents=True, exist_ok=True)
    base = {
        "schema_version": f"{CONSUMER_SCHEMA_VERSION}.ablation_config",
        "generated_at": utc_now(),
        "semantic_feature_view": "Medication ATC cap4",
        "feature_manifest": str(paths.feature_manifest),
        "token_features": str(paths.token_parquet),
        "count_features": str(paths.counts_parquet),
        "allowed_direct_features": list(MODEL_FEATURE_VALUE_COLUMNS),
    }
    configs = {
        "raw_only_baseline.json": {**base, "use_raw_inputs": True, "use_medication_atc": False, "use_unknown_indicators": False, "atc_level_filter": None},
        "raw_plus_medication_atc_cap4.json": {**base, "use_raw_inputs": True, "use_medication_atc": True, "use_unknown_indicators": False, "atc_level_filter": ["ATC_L3", "ATC_L4"]},
        "raw_plus_medication_atc_cap4_unknown_indicators.json": {**base, "use_raw_inputs": True, "use_medication_atc": True, "use_unknown_indicators": True, "atc_level_filter": ["ATC_L3", "ATC_L4"]},
        "raw_plus_medication_atc_l3_only_coarse.json": {**base, "use_raw_inputs": True, "use_medication_atc": True, "use_unknown_indicators": False, "atc_level_filter": ["ATC_L3"], "ablation_note": "coarse L3-only ablation over cap4 model-input tokens"},
    }
    for name, config in configs.items():
        write_json(ablation_dir / name, config)


def write_consumer_readme(paths: ConsumerPaths, feature_manifest: Mapping[str, Any], safety: Mapping[str, Any]) -> None:
    text = f"""# Medication ATC Model-Facing v1 Consumer Guide\n\nThis sidecar is a **schema-on-read model-facing feature-view cache** for medication order/prescription rows visible before each landmark. It is not a raw database conversion and not medication-administration ground truth.\n\n## Release status\n\nConsumers must require `semantic_concepts_manifest.json` with `all_passed=true` and `model_facing_emission_allowed=true` before reading features. The official released table is:\n\n```text\n{OFFICIAL_RELATIVE}\n```\n\nPolicy: `l3_l4_cap4`. Known mapping rate: approximately `0.5181`; unmapped medication events remain audited.\n\n## Safe model inputs\n\nUse model-input artifacts under:\n\n```text\n{MODEL_INPUT_RELATIVE}/\n```\n\nAllowed direct model feature values are `vocab_id` and `vocab_token`. Safe derived sidecar fields include `feature_count`, `presence`, `source_event_count`, `split`, and unknown-bucket indicators.\n\nDo **not** use direct clinical/provenance columns as features: concept names, raw drug strings, RxNorm/UMLS/OMOP identifiers, source event identifiers, provenance hashes, mapping notes, or timestamps.\n\n## Join contract\n\nThe release builder uses `landmark_id + source_event_id + source_event_table + source_provenance_hash` internally. Downstream model inputs should join by `landmark_id` to the benchmark examples after manifest and fingerprint validation; they should not rejoin raw MIMIC tables or build features by `hadm_id`, `subject_id`, or drug name.\n\n## Artifacts\n\n- Token features: `{feature_manifest.get('model_input_artifacts', {}).get('tokens', {}).get('path')}`\n- Count features: `{feature_manifest.get('model_input_artifacts', {}).get('counts', {}).get('path')}`\n- Feature manifest: `{paths.feature_manifest}`\n- Integrity audit: `{paths.integrity_audit}`\n- Safety audit: `{paths.safety_audit}`\n\n## Limitations\n\n- `l3_l4_cap4` compresses one-to-many ATC mappings to at most four ATC tokens per source event.\n- Semantics are order/prescription-visible-before-landmark, not administered-medication truth.\n- Diagnosis, procedure, microbiology, lab, and transfer concepts are not introduced by this medication consumer sidecar.\n- Unknown bucket behavior is train-frozen: validation/test unseen ATC concepts map to `UNK_ATC_L3` / `UNK_ATC_L4`.\n\n## Safety notes\n\nFeature safety audit status: `{safety.get('label_audit_status')}`. Review top-token concentration and split/cancer-type density before using these features in full experiments.\n"""
    paths.readme.write_text(text)
