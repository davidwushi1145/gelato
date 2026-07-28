# pyright: reportMissingImports=false
from __future__ import annotations

import json
import hashlib
from pathlib import Path

import pytest

from scripts.build_medication_atc_model_inputs_v1 import main as build_main
from scripts.validate_medication_atc_release_v1 import main as validate_main
from semantic_read_layer.feature_encoder import (
    COUNTS_SCHEMA_COLUMNS,
    TOKEN_SCHEMA_COLUMNS,
    ConsumerIntegrationError,
    build_model_input_artifacts,
    validate_feature_manifest,
    validate_medication_atc_release,
)
from semantic_read_layer.reader import SemanticDatasetReader
from tests.test_medication_atc_model_facing_view_v1 import _run_builder
from tests.test_omop_athena_medication_asset_pack_v1 import read_rows


def _canonical_manifest_sha(payload: dict[str, object]) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str).encode("utf-8")).hexdigest()


def _released_fixture(tmp_path: Path) -> tuple[Path, Path]:
    rows = [
        {"landmark_id": "L1", "event_id": "E1", "drug": "DrugA", "split": "train", "source_table": "prescriptions", "provenance_hash": "p1", "cancer_type": "lung"},
        {"landmark_id": "L1", "event_id": "E2", "drug": "DrugB", "split": "train", "source_table": "pharmacy", "provenance_hash": "p2", "cancer_type": "lung"},
        {"landmark_id": "L2", "event_id": "E3", "drug": "DrugA", "split": "validation", "source_table": "pharmacy", "provenance_hash": "p3", "cancer_type": "breast"},
        {"landmark_id": "L3", "event_id": "E4", "drug": "DrugB", "split": "test", "source_table": "prescriptions", "provenance_hash": "p4", "cancer_type": "colon"},
    ]
    top5, semantic, result = _run_builder(tmp_path, rows, release_policy="l3_l4_cap4")
    assert result["promoted"] is True
    return top5, semantic


def test_release_validator_and_model_input_builder_create_safe_artifacts(tmp_path: Path) -> None:
    top5, semantic = _released_fixture(tmp_path)
    audit = validate_medication_atc_release(semantic, top5)
    assert audit["passed"] is True
    assert (semantic / "audits" / "medication_atc_release_integrity_audit_v1.json").exists()

    result = build_model_input_artifacts(semantic, top5)
    assert result["passed"] is True
    model_input = semantic / "model_inputs" / "medication_atc_cap4_features_v1"
    token_path = model_input / "landmark_medication_atc_feature_tokens.parquet"
    counts_path = model_input / "landmark_medication_atc_feature_counts.parquet"
    feature_manifest_path = model_input / "medication_atc_feature_manifest.json"
    assert token_path.exists()
    assert counts_path.exists()
    assert feature_manifest_path.exists()
    assert (semantic / "decisions" / "medication_atc_model_facing_view_v1_release_decision.json").exists()
    assert (semantic / "README_medication_atc_model_facing_v1.md").exists()

    token_rows = read_rows(token_path)
    count_rows = read_rows(counts_path)
    assert token_rows
    assert count_rows
    assert set(token_rows[0]) == set(TOKEN_SCHEMA_COLUMNS)
    assert set(count_rows[0]) == set(COUNTS_SCHEMA_COLUMNS)
    denied = {"concept_name", "rxnorm_rxcui", "source_event_id", "source_provenance_hash"}
    assert denied.isdisjoint(set(token_rows[0]))
    assert denied.isdisjoint(set(count_rows[0]))

    feature_manifest = json.loads(feature_manifest_path.read_text())
    assert feature_manifest["schema_on_read_feature_view_cache"] is True
    assert feature_manifest["token_schema_columns"] == TOKEN_SCHEMA_COLUMNS
    assert feature_manifest["counts_schema_columns"] == COUNTS_SCHEMA_COLUMNS
    assert "source_provenance_hash" in feature_manifest["denied_columns"]
    assert feature_manifest["builder_config"]["requires_top5_root_fingerprint_validation"] is True
    assert feature_manifest["builder_config_sha256"]
    assert feature_manifest["semantic_manifest_sha256"]
    assert feature_manifest["official_table_sha256"]
    assert feature_manifest["vocab_sha256"]
    assert "semantic_read_layer/model_facing.py" in feature_manifest["builder_code_fingerprints"]
    assert validate_feature_manifest(feature_manifest_path)["accepted"] is True

    release_decision = json.loads((semantic / "decisions" / "medication_atc_model_facing_view_v1_release_decision.json").read_text())
    assert release_decision["release_status"] == "released"
    assert release_decision["policy"] == "l3_l4_cap4"
    assert release_decision["artifact_kind"] == "model_facing_feature_view_cache"
    assert release_decision["official_rows"] > 0
    assert release_decision["release_policy_decision_path"]
    assert release_decision["release_policy_decision_sha256"]

    reader = SemanticDatasetReader(semantic, top5)
    assert reader.require_model_inputs() == (token_path, counts_path)
    assert list(reader.iter_feature_tokens(limit=2))


def test_refuses_bad_manifest_denied_columns_and_tampered_feature_manifest(tmp_path: Path) -> None:
    top5, semantic = _released_fixture(tmp_path)
    manifest_path = semantic / "semantic_concepts_manifest.json"
    manifest = json.loads(manifest_path.read_text())
    manifest["all_passed"] = False
    manifest_path.write_text(json.dumps(manifest))
    audit = validate_medication_atc_release(semantic, top5)
    assert audit["passed"] is False
    assert "manifest_all_passed_false" in audit["errors"]
    with pytest.raises(ConsumerIntegrationError):
        SemanticDatasetReader(semantic, top5)

    top5, semantic = _released_fixture(tmp_path / "good")
    build_model_input_artifacts(semantic, top5)
    feature_manifest_path = semantic / "model_inputs" / "medication_atc_cap4_features_v1" / "medication_atc_feature_manifest.json"
    feature_manifest = json.loads(feature_manifest_path.read_text())
    feature_manifest["token_schema_columns"] = [*TOKEN_SCHEMA_COLUMNS, "concept_name"]
    feature_manifest_path.write_text(json.dumps(feature_manifest))
    rejected = validate_feature_manifest(feature_manifest_path)
    assert rejected["accepted"] is False
    assert "token_schema_columns_mismatch" in rejected["errors"]
    with pytest.raises(ConsumerIntegrationError):
        SemanticDatasetReader(semantic, top5)

    top5, semantic = _released_fixture(tmp_path / "unsafe_safe_columns")
    build_model_input_artifacts(semantic, top5)
    feature_manifest_path = semantic / "model_inputs" / "medication_atc_cap4_features_v1" / "medication_atc_feature_manifest.json"
    feature_manifest = json.loads(feature_manifest_path.read_text())
    feature_manifest["safe_columns"] = [*feature_manifest["safe_columns"], "concept_name"]
    feature_manifest_path.write_text(json.dumps(feature_manifest))
    rejected = validate_feature_manifest(feature_manifest_path)
    assert rejected["accepted"] is False
    assert "safe_columns_exact_allowlist_mismatch" in rejected["errors"]
    assert "safe_columns_include_denied_columns" in rejected["errors"]


def test_reader_requires_top5_root_and_feature_manifest(tmp_path: Path) -> None:
    top5, semantic = _released_fixture(tmp_path)
    build_model_input_artifacts(semantic, top5)
    with pytest.raises(ConsumerIntegrationError, match="top5_root is required"):
        SemanticDatasetReader(semantic)

    feature_manifest_path = semantic / "model_inputs" / "medication_atc_cap4_features_v1" / "medication_atc_feature_manifest.json"
    feature_manifest_path.unlink()
    rejected = validate_feature_manifest(feature_manifest_path)
    assert rejected["accepted"] is False
    assert "feature_manifest_missing" in rejected["errors"]
    with pytest.raises(ConsumerIntegrationError, match="feature manifest is required"):
        SemanticDatasetReader(semantic, top5)


def test_reader_and_validators_are_cwd_independent_with_absolute_roots(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    top5, semantic = _released_fixture(tmp_path)
    build_model_input_artifacts(semantic, top5)
    outside_cwd = tmp_path / "outside_cwd"
    outside_cwd.mkdir()
    monkeypatch.chdir(outside_cwd)

    semantic_abs = semantic.resolve()
    top5_abs = top5.resolve()
    audit = validate_medication_atc_release(semantic_abs, top5_abs)
    assert audit["passed"] is True
    feature_manifest_path = semantic_abs / "model_inputs" / "medication_atc_cap4_features_v1" / "medication_atc_feature_manifest.json"
    assert validate_feature_manifest(feature_manifest_path)["accepted"] is True
    reader = SemanticDatasetReader(semantic_abs, top5_abs)
    assert list(reader.iter_feature_tokens(limit=1))


def test_feature_manifest_rejects_bad_builder_policy_and_cwd_independent_fingerprint(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    top5, semantic = _released_fixture(tmp_path)
    build_model_input_artifacts(semantic, top5)
    feature_manifest_path = semantic / "model_inputs" / "medication_atc_cap4_features_v1" / "medication_atc_feature_manifest.json"

    feature_manifest = json.loads(feature_manifest_path.read_text())
    feature_manifest["builder_config"]["requires_top5_root_fingerprint_validation"] = False
    feature_manifest["builder_config_sha256"] = _canonical_manifest_sha(feature_manifest["builder_config"])
    feature_manifest_path.write_text(json.dumps(feature_manifest))
    rejected = validate_feature_manifest(feature_manifest_path)
    assert rejected["accepted"] is False
    assert "builder_config_policy_mismatch:requires_top5_root_fingerprint_validation" in rejected["errors"]

    build_model_input_artifacts(semantic, top5)
    feature_manifest = json.loads(feature_manifest_path.read_text())
    feature_manifest["builder_code_fingerprints"]["semantic_read_layer/feature_encoder.py"] = "0" * 64
    feature_manifest_path.write_text(json.dumps(feature_manifest))
    monkeypatch.chdir(tmp_path)
    rejected = validate_feature_manifest(feature_manifest_path)
    assert rejected["accepted"] is False
    assert "builder_code_fingerprint_mismatch:semantic_read_layer/feature_encoder.py" in rejected["errors"]


def test_release_validator_requires_expected_frozen_fingerprints(tmp_path: Path) -> None:
    top5, semantic = _released_fixture(tmp_path)
    manifest_path = semantic / "semantic_concepts_manifest.json"
    manifest = json.loads(manifest_path.read_text())
    immutability_path = Path(manifest["gate_evidence"]["immutability_audit_path"])
    immutability = json.loads(immutability_path.read_text())
    immutability["protected_inputs_after"] = {}
    immutability_path.write_text(json.dumps(immutability))

    audit = validate_medication_atc_release(semantic, top5)
    assert audit["passed"] is False
    assert "upstream_expected_fingerprint_missing:benchmark_input_events_top5.parquet" in audit["errors"]
    assert "upstream_expected_fingerprint_missing:top5_landmarks.parquet" in audit["errors"]


def test_release_validator_requires_cataloged_vocab_and_release_policy_checksums(tmp_path: Path) -> None:
    top5, semantic = _released_fixture(tmp_path)
    manifest_path = semantic / "semantic_concepts_manifest.json"

    manifest = json.loads(manifest_path.read_text())
    del manifest["artifact_catalog"]["concept_tables"]["medication_atc_vocab_train_frozen"]["sha256"]
    manifest_path.write_text(json.dumps(manifest))
    audit = validate_medication_atc_release(semantic, top5)
    assert audit["passed"] is False
    assert "train_frozen_vocab_expected_sha256_missing" in audit["errors"]

    top5, semantic = _released_fixture(tmp_path / "release_policy_sha")
    manifest_path = semantic / "semantic_concepts_manifest.json"
    manifest = json.loads(manifest_path.read_text())
    del manifest["artifact_catalog"]["release_policy"]["decision_json"]["sha256"]
    manifest_path.write_text(json.dumps(manifest))
    audit = validate_medication_atc_release(semantic, top5)
    assert audit["passed"] is False
    assert "release_policy_decision_expected_sha256_missing" in audit["errors"]


def test_cli_entrypoints_and_safety_audits(tmp_path: Path) -> None:
    top5, semantic = _released_fixture(tmp_path)
    assert validate_main(["--semantic-root", str(semantic), "--top5-root", str(top5)]) == 0
    assert build_main(["--semantic-root", str(semantic), "--top5-root", str(top5)]) == 0
    assert (semantic / "audits" / "medication_atc_feature_safety_audit_v1.json").exists()
    assert (semantic / "audits" / "medication_atc_feature_density_by_label_v1.parquet").exists()
    assert (semantic / "audits" / "medication_atc_top_tokens_by_split_v1.csv").exists()
    assert (semantic / "audits" / "medication_atc_top_tokens_by_cancer_type_v1.csv").exists()
    safety = json.loads((semantic / "audits" / "medication_atc_feature_safety_audit_v1.json").read_text())
    assert safety["label_audit_status"] == "not_applicable_missing_label_source"
    assert safety["density_by_split"]
    assert safety["density_by_cancer_type"]
    configs = semantic / "model_inputs" / "medication_atc_cap4_features_v1" / "ablation_configs"
    assert (configs / "raw_only_baseline.json").exists()
    assert (configs / "raw_plus_medication_atc_cap4.json").exists()
    assert (configs / "raw_plus_medication_atc_cap4_unknown_indicators.json").exists()
    assert (configs / "raw_plus_medication_atc_l3_only_coarse.json").exists()
