import json
from pathlib import Path

import pytest

from semantic_read_layer.adapters.medication import MedicationIdentifierExtractor, normalize_drug_name, normalize_ndc
from semantic_read_layer.audit import run_medication_sample_read_layer_audit
from semantic_read_layer.cache import semantic_cache_key
from semantic_read_layer.gates import SemanticPolicyGate
from semantic_read_layer.models import FrozenClinicalEvent, SemanticConcept
from semantic_read_layer.registry import MappingAssetRegistry, file_sha256
from semantic_read_layer.resolver import MedicationSemanticResolver
from semantic_read_layer.vocab import TrainFrozenVocabProjector


def require_duckdb():
    return pytest.importorskip("duckdb")


def write_typed_parquet(rows, path: Path, schema):
    duckdb = require_duckdb()
    conn = duckdb.connect(database=":memory:")
    path.parent.mkdir(parents=True, exist_ok=True)
    table = f"tmp_{abs(hash(str(path))) % 10_000_000}"
    conn.execute(f"CREATE TABLE {table} ({', '.join(f'{name} {typ}' for name, typ in schema)})")
    if rows:
        placeholders = ", ".join(["?"] * len(schema))
        conn.executemany(f"INSERT INTO {table} VALUES ({placeholders})", [[row.get(name) for name, _ in schema] for row in rows])
    dest = str(path).replace("'", "''")
    conn.execute(f"COPY {table} TO '{dest}' (FORMAT PARQUET)")
    conn.execute(f"DROP TABLE {table}")


def read_parquet(path: Path):
    duckdb = require_duckdb()
    conn = duckdb.connect(database=":memory:")
    sql = str(path).replace("'", "''")
    cursor = conn.execute(f"SELECT * FROM read_parquet('{sql}')")
    cols = [d[0] for d in cursor.description]
    return [dict(zip(cols, row)) for row in cursor.fetchall()]


def write_csv(path: Path, rows, fields):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(",".join(fields) + "\n" + "".join(",".join(str(row.get(field, "")) for field in fields) + "\n" for row in rows))


def event(**overrides):
    data = {
        "landmark_id": "L1",
        "subject_id": "1",
        "hadm_id": "11",
        "stay_id": "111",
        "split": "train",
        "benchmark_cancer_type": "lung",
        "source_event_id": "rx-1",
        "source_event_table": "prescriptions",
        "source_event_time": "2150-01-01 08:00:00",
        "event_available_time": "2150-01-01 08:00:00",
        "landmark_time": "2150-01-01 12:00:00",
        "included_in_prompt": True,
        "source_time_quality": "fixture",
        "source_rank": 1,
        "event_payload_json": '{"drug":"Aspirin"}',
        "source_provenance_hash": "prov-rx-1",
        "source_event_time_policy": "alias_event_available_time",
    }
    data.update(overrides)
    return FrozenClinicalEvent.from_mapping(data)


def registry_json(tmp_path: Path, assets: dict[str, Path]) -> Path:
    payload = {"assets": {}}
    for role, path in assets.items():
        payload["assets"][role] = {
            "path": str(path),
            "source": "synthetic_fixture_local_asset",
            "version": "2026-05-27-test",
            "sha256": file_sha256(path),
            "license_note": "license: synthetic fixture; source: pytest; restriction: test-only not redistributed; reviewer: pytest; reproducibility: generated in tmp_path",
            "schema_name": role,
            "reproducibility_note": "constructed inside pytest tmp_path",
        }
    registry_path = tmp_path / "asset_registry.json"
    registry_path.write_text(json.dumps(payload, indent=2) + "\n")
    return registry_path


def test_identifier_extractor_priority_and_normalization():
    extractor = MedicationIdentifierExtractor()
    assert normalize_ndc("0002-8215-01") == "00002821501"
    assert normalize_drug_name("  aspirin 81 mg, ") == "ASPIRIN 81 MG"

    assert extractor.extract('{"rx_cui":"1191","ndc":"0002-8215-01"}').original_code_system == "RxCUI"
    ndc = extractor.extract('{"ndc":"0002-8215-01"}')
    assert ndc.original_code_system == "NDC"
    assert ndc.normalized_code == "00002821501"
    drug = extractor.extract('{"drug":" HydrALAZINE "}')
    assert drug.original_code_system == "DRUG_NAME"
    assert drug.normalized_code == "HYDRALAZINE"
    gsn = extractor.extract('{"gsn":"000123"}')
    assert gsn.original_code_system == "GSN"
    assert extractor.extract("{}").original_code_system == "UNKNOWN_SOURCE_CODE"


def test_policy_gate_blocks_non_frozen_or_leaky_events():
    gate = SemanticPolicyGate()
    assert gate.allow_event(event()).allowed is True
    assert gate.allow_event(event(included_in_prompt=False)).gate == "prompt_visibility_gate"
    assert gate.allow_event(event(event_available_time="2150-01-01 13:00:00")).gate == "temporal_gate"
    assert gate.allow_event(event(source_event_table="diagnoses_icd")).gate == "report_only_domain_gate"
    assert gate.allow_event(event(source_provenance_hash="")).gate == "frozen_provenance_gate"


def test_included_in_prompt_strict_boolean_parsing_blocks_string_false():
    gate = SemanticPolicyGate()
    assert gate.allow_event(event(included_in_prompt="False")).gate == "prompt_visibility_gate"
    assert gate.allow_event(event(included_in_prompt="0")).gate == "prompt_visibility_gate"
    assert gate.allow_event(event(included_in_prompt="true")).allowed is True
    with pytest.raises(TypeError):
        event(included_in_prompt="not-a-bool")


def test_asset_registry_validation_is_fail_closed(tmp_path):
    asset = tmp_path / "rxcui_to_atc.csv"
    write_csv(asset, [{"rxnorm_rxcui": "1191", "concept_code": "B01AC06", "concept_level": "ATC_L4"}], ["rxnorm_rxcui", "concept_code", "concept_level"])
    good = MappingAssetRegistry.from_path(registry_json(tmp_path, {"rxcui_to_atc": asset}))
    assert good.validate(["rxcui_to_atc"]).all_passed is True

    bad_registry = tmp_path / "bad_registry.json"
    payload = good.to_dict()
    payload["assets"]["rxcui_to_atc"]["license_note"] = ""
    payload["assets"]["rxcui_to_atc"]["sha256"] = "bad"
    bad_registry.write_text(json.dumps(payload) + "\n")
    bad = MappingAssetRegistry.from_path(bad_registry)
    result = bad.validate(["rxcui_to_atc"])
    assert result.all_passed is False
    assert any("sha256 mismatch" in error for error in result.errors)
    assert any("missing license_note" in error for error in result.errors)

    missing_repro_registry = tmp_path / "missing_repro_registry.json"
    repro_payload = good.to_dict()
    repro_payload["assets"]["rxcui_to_atc"]["reproducibility_note"] = ""
    missing_repro_registry.write_text(json.dumps(repro_payload) + "\n")
    missing_repro = MappingAssetRegistry.from_path(missing_repro_registry)
    repro_result = missing_repro.validate(["rxcui_to_atc"])
    assert repro_result.all_passed is False
    assert any("missing reproducibility_note" in error for error in repro_result.errors)


def test_resolver_audit_only_current_drug_name_noops_without_assets():
    result = MedicationSemanticResolver().resolve_event(event(), mode="audit_only")
    assert result.model_facing_allowed is False
    assert result.concepts == []
    assert result.unmapped[0].unmapped_reason == "drug_name_mapping_asset_missing"

    model_result = MedicationSemanticResolver().resolve_event(event(), mode="model_facing")
    assert model_result.model_facing_allowed is False
    assert model_result.unmapped[0].unmapped_reason == "asset_license_gate_failed"


def test_synthetic_assets_resolve_atc_at_read_time_and_train_vocab_freezes(tmp_path):
    from semantic_read_layer.assets.validators import validate_medication_asset_pack

    output = tmp_path / "semantic_pack"
    registry_path = _write_valid_asset_pack(output, tmp_path)
    asset_dir = registry_path.parent
    validation = validate_medication_asset_pack(asset_dir, registry_path)
    assert validation["all_passed"] is True
    validation = {**validation, "model_facing_readiness": True, "model_facing_emission_allowed": True}
    registry = MappingAssetRegistry.from_path(registry_path)
    resolver = MedicationSemanticResolver(registry=registry, synthetic_only=True, asset_pack_validation=validation)

    result = resolver.resolve_event(event(), mode="model_facing")
    assert result.model_facing_allowed is True
    assert len(result.concepts) == 1
    concept = result.concepts[0]
    assert concept.concept_system == "ATC"
    assert concept.bridge_system == "RxNorm/RxClass"
    assert concept.rxnorm_rxcui == "1191"
    assert concept.concept_code == "B01AC06"
    assert concept.synthetic_only is True
    assert result.mapping_audit[0]["one_to_many_candidate_count"] == 2

    unseen = SemanticConcept(
        landmark_id="L2",
        source_event_id="rx-2",
        source_event_table="pharmacy",
        original_code="Metformin",
        original_code_system="DRUG_NAME",
        normalized_code="METFORMIN",
        rxnorm_rxcui="9999",
        concept_system="ATC",
        concept_code="A10BA02",
        concept_name="metformin",
        concept_level="ATC_L4",
        mapping_asset_name="rxcui_to_atc",
        mapping_asset_version="test",
        mapping_asset_sha256="abc",
        source_provenance_hash="prov-rx-2",
        concept_provenance_hash="hash",
        mapping_status="mapped",
        medication_event_semantics="synthetic_test",
        split="test",
        synthetic_only=True,
    )
    vocab = TrainFrozenVocabProjector.build([concept])
    assert vocab.project(concept, split="validation").unknown_bucket_applied is None
    projected_unseen = vocab.project(unseen, split="test")
    assert projected_unseen.unknown_bucket_applied == "UNK_ATC_L4"


def test_read_layer_audit_writes_noop_artifacts_without_model_facing_table(tmp_path):
    sample = tmp_path / "sample.parquet"
    rows = [
        {
            "landmark_id": "L1",
            "subject_id": "1",
            "hadm_id": "11",
            "stay_id": "111",
            "split": "train",
            "benchmark_cancer_type": "lung",
            "source_event_id": "rx-1",
            "source_event_table": "prescriptions",
            "source_event_time": "2150-01-01 08:00:00",
            "source_event_time_policy": "alias_event_available_time",
            "event_available_time": "2150-01-01 08:00:00",
            "landmark_time": "2150-01-01 12:00:00",
            "included_in_prompt": True,
            "source_time_quality": "fixture",
            "source_rank": 1,
            "event_payload_json": '{"drug":"Aspirin"}',
            "source_provenance_hash": "prov-rx-1",
        },
        {
            "landmark_id": "L2",
            "subject_id": "2",
            "hadm_id": "22",
            "stay_id": "222",
            "split": "validation",
            "benchmark_cancer_type": "breast",
            "source_event_id": "rx-2",
            "source_event_table": "pharmacy",
            "source_event_time": "2150-01-02 08:00:00",
            "source_event_time_policy": "alias_event_available_time",
            "event_available_time": "2150-01-02 08:00:00",
            "landmark_time": "2150-01-02 12:00:00",
            "included_in_prompt": True,
            "source_time_quality": "fixture",
            "source_rank": 1,
            "event_payload_json": "{}",
            "source_provenance_hash": "prov-rx-2",
        },
    ]
    schema = [
        ("landmark_id", "VARCHAR"),
        ("subject_id", "VARCHAR"),
        ("hadm_id", "VARCHAR"),
        ("stay_id", "VARCHAR"),
        ("split", "VARCHAR"),
        ("benchmark_cancer_type", "VARCHAR"),
        ("source_event_id", "VARCHAR"),
        ("source_event_table", "VARCHAR"),
        ("source_event_time", "TIMESTAMP"),
        ("source_event_time_policy", "VARCHAR"),
        ("event_available_time", "TIMESTAMP"),
        ("landmark_time", "TIMESTAMP"),
        ("included_in_prompt", "BOOLEAN"),
        ("source_time_quality", "VARCHAR"),
        ("source_rank", "INTEGER"),
        ("event_payload_json", "VARCHAR"),
        ("source_provenance_hash", "VARCHAR"),
    ]
    write_typed_parquet(rows, sample, schema)
    output = tmp_path / "semantic"

    result = run_medication_sample_read_layer_audit(sample_parquet_path=sample, output_dir=output, mode="audit_only")

    assert Path(result["manifest_path"]).exists()
    manifest = json.loads((output / "runtime" / "semantic_read_layer_manifest.json").read_text())
    assert manifest["all_passed"] is True
    assert manifest["artifact_kinds"]["model_facing"] == []
    noop = json.loads((output / "audits" / "read_layer_noop_decision.json").read_text())
    assert noop["model_facing_emission_allowed"] is False
    assert noop["drug_name_present"] == 1
    assert noop["unknown_identifier"] == 1
    assert not (output / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()
    unmapped = read_parquet(output / "audits" / "read_layer_medication_unmapped_sample1000.parquet")
    assert len(unmapped) == 2


def test_cache_key_changes_with_asset_registry_hash():
    base = {
        "input_events_fingerprint": "events",
        "sample_preflight_fingerprint": "sample",
        "asset_registry_sha256": "registry-a",
        "semantic_policy_hash": "policy",
        "train_vocab_sha256": "vocab",
    }
    first = semantic_cache_key(**base)
    second = semantic_cache_key(**{**base, "asset_registry_sha256": "registry-b"})
    assert first != second


def test_medication_asset_pack_templates_fail_closed_without_fake_rows(tmp_path):
    from semantic_read_layer.audit import ensure_medication_asset_pack

    output = tmp_path / "semantic"
    result = ensure_medication_asset_pack(output)
    validation = result["validation"]

    assert Path(result["asset_registry_path"]).exists()
    assert Path(result["license_notes_path"]).exists()
    assert Path(result["mapping_policy_path"]).exists()
    assert Path(result["checksums_path"]).exists()
    assert validation["all_passed"] is False
    assert validation["asset_license_gate"] is False
    assert validation["asset_rows_available"] is False
    assert read_parquet(Path(result["drug_name_to_rxcui_path"])) == []
    assert read_parquet(Path(result["rxcui_to_atc_path"])) == []


def test_model_facing_requires_strict_asset_pack_validation(tmp_path):
    registry_path = _write_valid_asset_pack(tmp_path / "semantic", tmp_path)
    registry = MappingAssetRegistry.from_path(registry_path)
    resolver_without_validation = MedicationSemanticResolver(registry=registry, synthetic_only=True)

    result = resolver_without_validation.resolve_event(event(), mode="model_facing")

    assert result.model_facing_allowed is False
    assert result.unmapped[0].unmapped_reason == "asset_license_gate_failed"
    assert result.mapping_audit[0]["asset_pack_validation_required"] is True


def test_model_facing_requires_explicit_readiness_and_emission_gates(tmp_path):
    from semantic_read_layer.assets.validators import validate_medication_asset_pack

    registry_path = _write_valid_asset_pack(tmp_path / "semantic", tmp_path)
    asset_dir = registry_path.parent
    validation = validate_medication_asset_pack(asset_dir, registry_path)
    assert validation["all_passed"] is True
    registry = MappingAssetRegistry.from_path(registry_path)
    resolver = MedicationSemanticResolver(registry=registry, synthetic_only=True, asset_pack_validation=validation)

    result = resolver.resolve_event(event(), mode="model_facing")

    assert result.model_facing_allowed is False
    assert result.unmapped[0].unmapped_reason == "model_facing_readiness_gate_failed"
    assert result.mapping_audit[0]["model_facing_readiness_gate"] is False
    assert result.mapping_audit[0]["model_facing_emission_allowed_gate"] is False
    assert "separate model-facing PRD" in result.mapping_audit[0]["asset_pack_validation_error"]


def test_asset_pack_policy_and_checksum_fail_closed(tmp_path):
    from semantic_read_layer.assets.validators import validate_medication_asset_pack

    registry_path = _write_valid_asset_pack(tmp_path / "semantic", tmp_path)
    asset_dir = registry_path.parent
    assert validate_medication_asset_pack(asset_dir, registry_path)["all_passed"] is True

    (asset_dir / "mapping_policy.yaml").write_text("schema_version: medication_semantic_asset_pack_policy_v1\n")
    invalid_policy = validate_medication_asset_pack(asset_dir, registry_path)
    assert invalid_policy["all_passed"] is False
    assert invalid_policy["mapping_policy_gate"] is False
    assert invalid_policy["checksums_gate"] is False


def test_asset_pack_rejects_ambiguous_drug_name_and_missing_atc_policy(tmp_path):
    from semantic_read_layer.assets.validators import validate_medication_asset_pack

    registry_path = _write_valid_asset_pack(tmp_path / "semantic", tmp_path)
    asset_dir = registry_path.parent
    drug_asset = asset_dir / "drug_name_to_rxcui.parquet"
    atc_asset = asset_dir / "rxcui_to_atc.parquet"
    write_typed_parquet(
        [
            {
                "normalized_drug_name": "ASPIRIN",
                "raw_drug_name_pattern": "Aspirin",
                "rxnorm_rxcui": "1191",
                "rxnorm_tty": "IN",
                "rxnorm_name": "aspirin",
                "mapping_method": "exact_curated",
                "confidence": "exact",
                "review_status": "approved",
                "asset_source": "synthetic_fixture",
                "asset_version": "v1",
                "license_reference": "synthetic fixture license",
                "reproducibility_note": "created by pytest",
            },
            {
                "normalized_drug_name": "ASPIRIN",
                "raw_drug_name_pattern": "Aspirin alt",
                "rxnorm_rxcui": "9999",
                "rxnorm_tty": "IN",
                "rxnorm_name": "aspirin alt",
                "mapping_method": "manual_reviewed",
                "confidence": "reviewed",
                "review_status": "approved",
                "asset_source": "synthetic_fixture",
                "asset_version": "v1",
                "license_reference": "synthetic fixture license",
                "reproducibility_note": "created by pytest",
            },
        ],
        drug_asset,
        [(field, "VARCHAR") for field in [
            "normalized_drug_name",
            "raw_drug_name_pattern",
            "rxnorm_rxcui",
            "rxnorm_tty",
            "rxnorm_name",
            "mapping_method",
            "confidence",
            "review_status",
            "asset_source",
            "asset_version",
            "license_reference",
            "reproducibility_note",
        ]],
    )
    write_typed_parquet(
        [
            {
                "rxnorm_rxcui": "1191",
                "atc_code": "B01AC06",
                "atc_name": "aspirin",
                "atc_level": "ATC_L4",
                "bridge_source": "synthetic_fixture",
                "bridge_version": "v1",
                "selection_policy": "",
                "asset_source": "synthetic_fixture",
                "asset_version": "v1",
                "license_reference": "synthetic fixture license",
                "reproducibility_note": "created by pytest",
            }
        ],
        atc_asset,
        [(field, "VARCHAR") for field in [
            "rxnorm_rxcui",
            "atc_code",
            "atc_name",
            "atc_level",
            "bridge_source",
            "bridge_version",
            "selection_policy",
            "asset_source",
            "asset_version",
            "license_reference",
            "reproducibility_note",
        ]],
    )
    payload = json.loads(registry_path.read_text())
    payload["assets"]["curated_drug_name_to_rxcui"]["sha256"] = file_sha256(drug_asset)
    payload["assets"]["rxcui_to_atc"]["sha256"] = file_sha256(atc_asset)
    registry_path.write_text(json.dumps(payload, indent=2) + "\n")
    checksums = {
        "schema_version": "medication_semantic_asset_pack_checksums_v1",
        "files": {
            "drug_name_to_rxcui.parquet": file_sha256(drug_asset),
            "rxcui_to_atc.parquet": file_sha256(atc_asset),
            "asset_registry.json": file_sha256(registry_path),
            "license_notes.md": file_sha256(asset_dir / "license_notes.md"),
            "mapping_policy.yaml": file_sha256(asset_dir / "mapping_policy.yaml"),
        },
    }
    (asset_dir / "checksums.json").write_text(json.dumps(checksums, indent=2) + "\n")

    validation = validate_medication_asset_pack(asset_dir, registry_path)

    assert validation["all_passed"] is False
    assert validation["ambiguous_approved_drug_name_count"] == 1
    assert validation["one_to_many_gate"] is False


def _write_valid_asset_pack(output: Path, tmp_path: Path) -> Path:
    from semantic_read_layer.audit import ensure_medication_asset_pack

    info = ensure_medication_asset_pack(output)
    asset_dir = Path(info["asset_pack_dir"])
    drug_asset = asset_dir / "drug_name_to_rxcui.parquet"
    atc_asset = asset_dir / "rxcui_to_atc.parquet"
    write_typed_parquet(
        [
            {
                "normalized_drug_name": "ASPIRIN",
                "raw_drug_name_pattern": "Aspirin",
                "rxnorm_rxcui": "1191",
                "rxnorm_tty": "IN",
                "rxnorm_name": "aspirin",
                "mapping_method": "exact_curated",
                "confidence": "exact",
                "review_status": "approved",
                "asset_source": "synthetic_fixture",
                "asset_version": "v1",
                "license_reference": "synthetic fixture license",
                "reproducibility_note": "created by pytest",
            },
            {
                "normalized_drug_name": "AMBIGUOUS",
                "raw_drug_name_pattern": "Ambiguous",
                "rxnorm_rxcui": "0000",
                "rxnorm_tty": "IN",
                "rxnorm_name": "ambiguous",
                "mapping_method": "manual_reviewed",
                "confidence": "ambiguous_blocked",
                "review_status": "blocked",
                "asset_source": "synthetic_fixture",
                "asset_version": "v1",
                "license_reference": "synthetic fixture license",
                "reproducibility_note": "created by pytest",
            },
        ],
        drug_asset,
        [(field, "VARCHAR") for field in [
            "normalized_drug_name",
            "raw_drug_name_pattern",
            "rxnorm_rxcui",
            "rxnorm_tty",
            "rxnorm_name",
            "mapping_method",
            "confidence",
            "review_status",
            "asset_source",
            "asset_version",
            "license_reference",
            "reproducibility_note",
        ]],
    )
    write_typed_parquet(
        [
            {
                "rxnorm_rxcui": "1191",
                "atc_code": "B01AC06",
                "atc_name": "aspirin",
                "atc_level": "ATC_L4",
                "bridge_source": "synthetic_fixture",
                "bridge_version": "v1",
                "selection_policy": "sort_by_atc_level_code_name_choose_first",
                "asset_source": "synthetic_fixture",
                "asset_version": "v1",
                "license_reference": "synthetic fixture license",
                "reproducibility_note": "created by pytest",
            },
            {
                "rxnorm_rxcui": "1191",
                "atc_code": "B01AC07",
                "atc_name": "later",
                "atc_level": "ATC_L4",
                "bridge_source": "synthetic_fixture",
                "bridge_version": "v1",
                "selection_policy": "sort_by_atc_level_code_name_choose_first",
                "asset_source": "synthetic_fixture",
                "asset_version": "v1",
                "license_reference": "synthetic fixture license",
                "reproducibility_note": "created by pytest",
            },
        ],
        atc_asset,
        [(field, "VARCHAR") for field in [
            "rxnorm_rxcui",
            "atc_code",
            "atc_name",
            "atc_level",
            "bridge_source",
            "bridge_version",
            "selection_policy",
            "asset_source",
            "asset_version",
            "license_reference",
            "reproducibility_note",
        ]],
    )
    license_text = (
        "license: synthetic fixture\n"
        "source: pytest local asset\n"
        "restriction: test-only, not redistributed\n"
        "reviewer: pytest\n"
        "reproducibility: generated by test\n"
    )
    (asset_dir / "license_notes.md").write_text(license_text)
    note = "license synthetic; source pytest; restriction test-only; reviewer pytest; reproducibility generated"
    payload = {
        "assets": {
            "curated_drug_name_to_rxcui": {
                "path": str(drug_asset),
                "source": "synthetic_fixture",
                "version": "v1",
                "sha256": file_sha256(drug_asset),
                "license_note": note,
                "schema_name": "medication_drug_name_to_rxcui_v1",
                "reproducibility_note": "created by pytest",
            },
            "rxcui_to_atc": {
                "path": str(atc_asset),
                "source": "synthetic_fixture",
                "version": "v1",
                "sha256": file_sha256(atc_asset),
                "license_note": note,
                "schema_name": "medication_rxcui_to_atc_v1",
                "reproducibility_note": "created by pytest",
            },
        }
    }
    registry_path = asset_dir / "asset_registry.json"
    registry_path.write_text(json.dumps(payload, indent=2) + "\n")
    checksums = {
        "schema_version": "medication_semantic_asset_pack_checksums_v1",
        "files": {
            "drug_name_to_rxcui.parquet": file_sha256(drug_asset),
            "rxcui_to_atc.parquet": file_sha256(atc_asset),
            "asset_registry.json": file_sha256(registry_path),
            "license_notes.md": file_sha256(asset_dir / "license_notes.md"),
            "mapping_policy.yaml": file_sha256(asset_dir / "mapping_policy.yaml"),
        },
    }
    (asset_dir / "checksums.json").write_text(json.dumps(checksums, indent=2) + "\n")
    return registry_path


def test_sample_with_assets_audit_maps_synthetic_but_emits_no_feature_table(tmp_path):
    from semantic_read_layer.audit import run_medication_sample_with_assets_audit

    sample = tmp_path / "sample.parquet"
    schema = [
        ("landmark_id", "VARCHAR"),
        ("subject_id", "VARCHAR"),
        ("hadm_id", "VARCHAR"),
        ("stay_id", "VARCHAR"),
        ("split", "VARCHAR"),
        ("benchmark_cancer_type", "VARCHAR"),
        ("source_event_id", "VARCHAR"),
        ("source_event_table", "VARCHAR"),
        ("source_event_time", "TIMESTAMP"),
        ("source_event_time_policy", "VARCHAR"),
        ("event_available_time", "TIMESTAMP"),
        ("landmark_time", "TIMESTAMP"),
        ("included_in_prompt", "BOOLEAN"),
        ("source_time_quality", "VARCHAR"),
        ("source_rank", "INTEGER"),
        ("event_payload_json", "VARCHAR"),
        ("source_provenance_hash", "VARCHAR"),
    ]
    write_typed_parquet(
        [
            {
                "landmark_id": "L1",
                "subject_id": "1",
                "hadm_id": "11",
                "stay_id": "111",
                "split": "train",
                "benchmark_cancer_type": "lung",
                "source_event_id": "rx-1",
                "source_event_table": "prescriptions",
                "source_event_time": "2150-01-01 08:00:00",
                "source_event_time_policy": "alias_event_available_time",
                "event_available_time": "2150-01-01 08:00:00",
                "landmark_time": "2150-01-01 12:00:00",
                "included_in_prompt": True,
                "source_time_quality": "fixture",
                "source_rank": 1,
                "event_payload_json": '{"drug":"Aspirin"}',
                "source_provenance_hash": "prov-rx-1",
            }
        ],
        sample,
        schema,
    )
    output = tmp_path / "semantic"
    registry_path = _write_valid_asset_pack(output, tmp_path)

    result = run_medication_sample_with_assets_audit(
        sample_parquet_path=sample,
        output_dir=output,
        asset_registry_path=registry_path,
        synthetic_only=True,
    )

    audit = json.loads(Path(result["resolution_audit_path"]).read_text())
    assert audit["mapped_to_rxcui_count"] == 1
    assert audit["mapped_to_atc_count"] == 1
    assert audit["model_facing_emission_allowed"] is False
    assert result["validation"]["all_passed"] is True
    one_to_many = read_parquet(Path(result["one_to_many_path"]))
    assert one_to_many[0]["candidate_count"] == 2
    assert not (output / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()
