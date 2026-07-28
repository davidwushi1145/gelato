from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from semantic_read_layer.assets.omop_athena import (
    CURATED_SEED_V2_FIELDS,
    build_medication_mapping_coverage_lift_v2,
)

from test_omop_athena_medication_asset_pack_v1 import (  # noqa: E402
    make_athena_pack,
    make_full_preflight_inputs,
    make_inventory,
    read_rows,
    require_duckdb,
    write_parquet,
    write_tsv,
)


def make_inventory_rows(path: Path, rows: list[dict[str, object]]) -> None:
    write_parquet(
        path,
        rows,
        [
            ("normalized_drug_name", "VARCHAR"),
            ("raw_drug_name_examples", "VARCHAR"),
            ("event_count", "BIGINT"),
            ("landmark_count", "BIGINT"),
            ("subject_count", "BIGINT"),
            ("split_counts", "VARCHAR"),
            ("source_table_counts", "VARCHAR"),
            ("sample1000_count", "BIGINT"),
            ("cumulative_event_coverage", "DOUBLE"),
        ],
    )


def make_rxnorm_athena_pack(root: Path, *, synonym: str = "Rxaspirin") -> None:
    vocab_fields = ["vocabulary_id", "vocabulary_name", "vocabulary_reference", "vocabulary_version", "vocabulary_concept_id"]
    write_tsv(
        root / "VOCABULARY.csv",
        [
            {"vocabulary_id": "ATC", "vocabulary_name": "ATC", "vocabulary_reference": "fixture", "vocabulary_version": "ATC test", "vocabulary_concept_id": "1"},
            {"vocabulary_id": "NDC", "vocabulary_name": "NDC", "vocabulary_reference": "fixture", "vocabulary_version": "NDC test", "vocabulary_concept_id": "2"},
            {"vocabulary_id": "RxNorm", "vocabulary_name": "RxNorm", "vocabulary_reference": "fixture", "vocabulary_version": "RxNorm test", "vocabulary_concept_id": "3"},
            {
                "vocabulary_id": "RxNorm Extension",
                "vocabulary_name": "RxNorm Extension",
                "vocabulary_reference": "fixture",
                "vocabulary_version": "RxNorm Extension test",
                "vocabulary_concept_id": "4",
            },
        ],
        vocab_fields,
    )
    concept_fields = [
        "concept_id",
        "concept_name",
        "domain_id",
        "vocabulary_id",
        "concept_class_id",
        "standard_concept",
        "concept_code",
        "valid_start_date",
        "valid_end_date",
        "invalid_reason",
    ]
    write_tsv(
        root / "CONCEPT.csv",
        [
            {
                "concept_id": "110",
                "concept_name": "RxNorm Fixture Drug",
                "domain_id": "Drug",
                "vocabulary_id": "RxNorm",
                "concept_class_id": "Clinical Drug",
                "standard_concept": "S",
                "concept_code": "12345",
                "valid_start_date": "20200101",
                "valid_end_date": "20991231",
            },
            {
                "concept_id": "120",
                "concept_name": "Extension Fixture Drug",
                "domain_id": "Drug",
                "vocabulary_id": "RxNorm Extension",
                "concept_class_id": "Clinical Drug",
                "standard_concept": "S",
                "concept_code": "RXE120",
                "valid_start_date": "20200101",
                "valid_end_date": "20991231",
            },
            {
                "concept_id": "300",
                "concept_name": "ATC L3 Fixture",
                "domain_id": "Drug",
                "vocabulary_id": "ATC",
                "concept_class_id": "ATC 3rd",
                "standard_concept": "C",
                "concept_code": "A10B",
                "valid_start_date": "20200101",
                "valid_end_date": "20991231",
            },
            {
                "concept_id": "400",
                "concept_name": "ATC L4 Fixture",
                "domain_id": "Drug",
                "vocabulary_id": "ATC",
                "concept_class_id": "ATC 4th",
                "standard_concept": "C",
                "concept_code": "A10BA",
                "valid_start_date": "20200101",
                "valid_end_date": "20991231",
            },
        ],
        concept_fields,
    )
    write_tsv(root / "CONCEPT_RELATIONSHIP.csv", [], ["concept_id_1", "concept_id_2", "relationship_id", "valid_start_date", "valid_end_date", "invalid_reason"])
    write_tsv(
        root / "CONCEPT_ANCESTOR.csv",
        [
            {"ancestor_concept_id": "300", "descendant_concept_id": "110", "min_levels_of_separation": "1", "max_levels_of_separation": "1"},
            {"ancestor_concept_id": "400", "descendant_concept_id": "110", "min_levels_of_separation": "1", "max_levels_of_separation": "1"},
            {"ancestor_concept_id": "300", "descendant_concept_id": "120", "min_levels_of_separation": "1", "max_levels_of_separation": "1"},
        ],
        ["ancestor_concept_id", "descendant_concept_id", "min_levels_of_separation", "max_levels_of_separation"],
    )
    write_tsv(
        root / "CONCEPT_SYNONYM.csv",
        [
            {"concept_id": "110", "concept_synonym_name": synonym, "language_concept_id": "4180186"},
            {"concept_id": "120", "concept_synonym_name": "Extension Fixture", "language_concept_id": "4180186"},
        ],
        ["concept_id", "concept_synonym_name", "language_concept_id"],
    )
    write_tsv(root / "RELATIONSHIP.csv", [], ["relationship_id", "relationship_name", "is_hierarchical", "defines_ancestry", "reverse_relationship_id", "relationship_concept_id"])
    write_tsv(root / "CONCEPT_CLASS.csv", [], ["concept_class_id", "concept_class_name", "concept_class_concept_id"])
    write_tsv(root / "DOMAIN.csv", [], ["domain_id", "domain_name", "domain_concept_id"])
    write_tsv(root / "DRUG_STRENGTH.csv", [], ["drug_concept_id"])


def test_missing_v2_root_writes_status_queues_and_v2_curated_schema(tmp_path: Path):
    require_duckdb()
    athena_v1 = tmp_path / "raw_athena_medication"
    semantic_root = tmp_path / "semantic"
    output_v1 = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v1"
    output_v2 = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v2"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    top5_root = tmp_path / "top5"
    make_athena_pack(athena_v1)
    make_inventory(inventory)
    make_full_preflight_inputs(top5_root, drug_name="Aspirin", extra_non_pilot_row=True)

    result = build_medication_mapping_coverage_lift_v2(
        athena_medication_root=athena_v1,
        athena_medication_root_v2=tmp_path / "raw_athena_medication_rxnorm_full_missing",
        semantic_root=semantic_root,
        drug_name_inventory=inventory,
        output_dir_v1=output_v1,
        output_dir_v2=output_v2,
        atc_levels="L3,L4",
        top5_root=top5_root,
    )

    assert result["full_preflight_v2"]["athena_v2_asset_status"] == "missing_optional_root"
    preflight_v1 = result["full_preflight_v1"]
    assert preflight_v1["input_contains_non_pilot_sources"] is True
    assert preflight_v1["gate_states"]["candidate_source_allowlist_gate"]["state"] == "pass"
    assert preflight_v1["gate_states"]["unknown_bucket_gate"]["state"] == "blocked"
    assert (output_v2 / "curated" / "drug_name_curation_queue_top250.csv").exists()
    validation = result["curated_seed_v2_validation"]
    assert validation["curated_seed_version"] == "v2"
    assert {"event_count", "cumulative_event_coverage", "atc_codes", "atc_levels"}.issubset(validation["required_fields"])
    checksums = json.loads((output_v2 / "curated" / "curated_mapping_checksums.json").read_text())
    assert any("curated_drug_name_to_omop_standard_drug_v2" in name for name in checksums["files"])
    assert result["concept_table_exists"] is False
    assert not (semantic_root / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()


def test_rxnorm_inclusive_v2_can_improve_exact_audit_coverage_without_emission(tmp_path: Path):
    require_duckdb()
    athena_v1 = tmp_path / "raw_athena_medication"
    athena_v2 = tmp_path / "raw_athena_medication_rxnorm_full"
    semantic_root = tmp_path / "semantic_rxnorm"
    output_v1 = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v1"
    output_v2 = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v2"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    top5_root = tmp_path / "top5_rxnorm"
    make_athena_pack(athena_v1)
    make_rxnorm_athena_pack(athena_v2, synonym="Rxaspirin")
    make_inventory_rows(
        inventory,
        [
            {
                "normalized_drug_name": "RXASPIRIN",
                "raw_drug_name_examples": "Rxaspirin",
                "event_count": 9,
                "landmark_count": 3,
                "subject_count": 2,
                "split_counts": "train:9",
                "source_table_counts": "prescriptions:9",
                "sample1000_count": 0,
                "cumulative_event_coverage": 1.0,
            }
        ],
    )
    make_full_preflight_inputs(top5_root, drug_name="Rxaspirin")

    result = build_medication_mapping_coverage_lift_v2(
        athena_medication_root=athena_v1,
        athena_medication_root_v2=athena_v2,
        semantic_root=semantic_root,
        drug_name_inventory=inventory,
        output_dir_v1=output_v1,
        output_dir_v2=output_v2,
        atc_levels="L3,L4",
        top5_root=top5_root,
    )

    assert result["asset_pack_v2"]["asset_validation"]["rxnorm_present"] is True
    assert result["full_preflight_v1"]["counts"]["mapped_to_atc_count"] == 0
    assert result["full_preflight_v2"]["counts"]["mapped_to_atc_count"] == 1
    comparison_rows = {row["asset_pack_version"]: row for row in result["coverage_comparison"]["rows"]}
    assert comparison_rows["v2"]["mapped_to_atc_count"] > comparison_rows["v1"]["mapped_to_atc_count"]
    assert comparison_rows["v2"]["coverage_by_split"]["train"]["mapped_to_atc_count"] == 1
    assert comparison_rows["v2"]["coverage_by_source_table"]["prescriptions"]["mapped_to_atc_count"] == 1
    assert comparison_rows["v2"]["coverage_by_cancer_type"]["lung"]["mapped_to_atc_count"] == 1
    assert json.loads((output_v2 / "athena_asset_manifest.json").read_text())["asset_pack"] == "omop_athena_medication_asset_pack_v2"
    assert json.loads((output_v2 / "athena_file_checksums.json").read_text())["asset_pack"] == "omop_athena_medication_asset_pack_v2"
    mapped_rows = read_rows(semantic_root / "audits" / "medication_atc_mapping_audit_full_omop_athena_v2.parquet")
    assert mapped_rows[0]["rxnorm_rxcuis"] == "12345"
    assert not (semantic_root / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()


def test_curated_v2_positive_seed_improves_audit_counts_and_stays_noop(tmp_path: Path):
    require_duckdb()
    athena_v1 = tmp_path / "raw_athena_medication"
    semantic_root = tmp_path / "semantic_curated_v2"
    output_v1 = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v1"
    output_v2 = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v2"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    top5_root = tmp_path / "top5_curated_v2"
    curated_path = tmp_path / "curated_drug_name_to_omop_standard_drug_v2.parquet"
    make_athena_pack(athena_v1)
    make_inventory_rows(
        inventory,
        [
            {
                "normalized_drug_name": "UNKNOWN",
                "raw_drug_name_examples": "Unknown",
                "event_count": 8,
                "landmark_count": 2,
                "subject_count": 1,
                "split_counts": "train:8",
                "source_table_counts": "prescriptions:8",
                "sample1000_count": 0,
                "cumulative_event_coverage": 1.0,
            }
        ],
    )
    make_full_preflight_inputs(top5_root, drug_name="Unknown")
    write_parquet(
        curated_path,
        [
            {
                "normalized_drug_name": "UNKNOWN",
                "raw_drug_name_examples": "Unknown",
                "event_count": "8",
                "cumulative_event_coverage": "1.0",
                "omop_standard_drug_concept_id": "100",
                "omop_standard_drug_concept_code": "RXE100",
                "omop_standard_drug_concept_name": "Fixture Standard Drug",
                "omop_standard_drug_vocabulary_id": "RxNorm Extension",
                "omop_standard_drug_concept_class_id": "Clinical Drug",
                "atc_candidate_count": "2",
                "atc_codes": "A10B|A10BA",
                "atc_levels": "ATC_L3|ATC_L4",
                "mapping_method": "manual_curated",
                "review_status": "approved",
                "confidence": "reviewed",
                "reviewer_note": "fixture reviewer approved exact local mapping",
                "block_reason": "",
                "asset_source": "unit_test_fixture_source",
                "asset_version": "v2",
                "license_reference": "fixture license source restriction reviewer reproducibility",
                "reproducibility_note": "fixture reproducibility note with checksum source",
            }
        ],
        [(field, "VARCHAR") for field in CURATED_SEED_V2_FIELDS],
    )

    result = build_medication_mapping_coverage_lift_v2(
        athena_medication_root=athena_v1,
        athena_medication_root_v2=None,
        semantic_root=semantic_root,
        drug_name_inventory=inventory,
        output_dir_v1=output_v1,
        output_dir_v2=output_v2,
        atc_levels="L3,L4",
        top5_root=top5_root,
        curated_seed_v2_path=curated_path,
    )

    validation = result["curated_seed_v2_validation"]
    assert validation["curated_seed_version"] == "v2"
    assert validation["curated_approved_rows_available_gate"] is True
    curated = result["full_curated_v2_preflight"]
    assert curated["curated_seed_application_gate"] is True
    assert curated["counts"]["curated_override_count"] == 1
    assert curated["counts"]["mapped_to_atc_count"] == 1
    assert curated["model_facing_emission_allowed"] is False
    one_to_many = read_rows(semantic_root / "audits" / "medication_atc_one_to_many_audit_full_omop_curated_v2.parquet")
    assert one_to_many and one_to_many[0]["atc_bridge_candidate_count"] == 2
    assert not (semantic_root / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()


def test_coverage_lift_v2_emission_flag_is_unsupported(tmp_path: Path):
    athena_v1 = tmp_path / "raw_athena_medication"
    semantic_root = tmp_path / "semantic_cli"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    make_athena_pack(athena_v1)
    make_inventory(inventory)
    cmd = [
        sys.executable,
        "scripts/build_omop_athena_medication_asset_pack_v1.py",
        "--athena-medication-root",
        str(athena_v1),
        "--semantic-root",
        str(semantic_root),
        "--drug-name-inventory",
        str(inventory),
        "--run-coverage-lift-v2",
        "--emit-model-facing-atc",
    ]
    completed = subprocess.run(cmd, cwd=Path(__file__).resolve().parents[1], text=True, capture_output=True, check=False)
    assert completed.returncode != 0
    assert "unrecognized arguments: --emit-model-facing-atc" in completed.stderr
    assert not (semantic_root / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()
