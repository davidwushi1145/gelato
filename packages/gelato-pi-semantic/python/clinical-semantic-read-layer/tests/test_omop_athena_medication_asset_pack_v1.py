from __future__ import annotations

import json
import hashlib
import subprocess
import sys
from pathlib import Path
from typing import Any, Mapping, Sequence

import pytest  # type: ignore[import-not-found]

from semantic_read_layer.assets.omop_athena import (
    CURATED_SEED_FIELDS,
    atc_level_from_class,
    build_omop_athena_medication_asset_pack_v1,
    validate_omop_athena_asset_pack,
)


def require_duckdb():
    return pytest.importorskip("duckdb")


def write_tsv(path: Path, rows: Sequence[Mapping[str, object]], fields: Sequence[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w") as handle:
        handle.write("\t".join(fields) + "\n")
        for row in rows:
            handle.write("\t".join(str(row.get(field, "")) for field in fields) + "\n")


def write_parquet(path: Path, rows: list[dict[str, object]], schema: list[tuple[str, str]]) -> None:
    duckdb = require_duckdb()
    con = duckdb.connect(database=":memory:")
    path.parent.mkdir(parents=True, exist_ok=True)
    table = f"tmp_{abs(hash(str(path))) % 10_000_000}"
    con.execute(f"CREATE TABLE {table} ({', '.join(f'{name} {typ}' for name, typ in schema)})")
    if rows:
        placeholders = ", ".join(["?"] * len(schema))
        con.executemany(f"INSERT INTO {table} VALUES ({placeholders})", [[row.get(name) for name, _ in schema] for row in rows])
    dest = str(path).replace("'", "''")
    con.execute(f"COPY {table} TO '{dest}' (FORMAT PARQUET)")


def read_rows(path: Path) -> list[dict[str, object]]:
    duckdb = require_duckdb()
    con = duckdb.connect(database=":memory:")
    sql_path = str(path).replace("'", "''")
    cur = con.execute(f"SELECT * FROM read_parquet('{sql_path}')")
    cols = [desc[0] for desc in cur.description]
    return [dict(zip(cols, row)) for row in cur.fetchall()]


def make_athena_pack(root: Path, *, ambiguous: bool = False) -> None:
    vocab_fields = ["vocabulary_id", "vocabulary_name", "vocabulary_reference", "vocabulary_version", "vocabulary_concept_id"]
    write_tsv(
        root / "VOCABULARY.csv",
        [
            {"vocabulary_id": "ATC", "vocabulary_name": "ATC", "vocabulary_reference": "fixture", "vocabulary_version": "ATC test", "vocabulary_concept_id": "1"},
            {"vocabulary_id": "NDC", "vocabulary_name": "NDC", "vocabulary_reference": "fixture", "vocabulary_version": "NDC test", "vocabulary_concept_id": "2"},
            {
                "vocabulary_id": "RxNorm Extension",
                "vocabulary_name": "RxNorm Extension",
                "vocabulary_reference": "fixture",
                "vocabulary_version": "RxNorm Extension test",
                "vocabulary_concept_id": "3",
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
    concepts = [
        {
            "concept_id": "100",
            "concept_name": "Fixture Standard Drug",
            "domain_id": "Drug",
            "vocabulary_id": "RxNorm Extension",
            "concept_class_id": "Clinical Drug",
            "standard_concept": "S",
            "concept_code": "RXE100",
            "valid_start_date": "20200101",
            "valid_end_date": "20991231",
        },
        {
            "concept_id": "200",
            "concept_name": "Fixture NDC Package",
            "domain_id": "Drug",
            "vocabulary_id": "NDC",
            "concept_class_id": "11-digit NDC",
            "standard_concept": "",
            "concept_code": "00000000001",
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
        {
            "concept_id": "500",
            "concept_name": "ATC L5 Fixture",
            "domain_id": "Drug",
            "vocabulary_id": "ATC",
            "concept_class_id": "ATC 5th",
            "standard_concept": "C",
            "concept_code": "A10BA02",
            "valid_start_date": "20200101",
            "valid_end_date": "20991231",
        },
        {
            "concept_id": "900",
            "concept_name": "Procedure Named Aspirin",
            "domain_id": "Procedure",
            "vocabulary_id": "RxNorm Extension",
            "concept_class_id": "Procedure",
            "standard_concept": "S",
            "concept_code": "BAD",
            "valid_start_date": "20200101",
            "valid_end_date": "20991231",
        },
    ]
    if ambiguous:
        concepts.append(
            {
                "concept_id": "101",
                "concept_name": "Second Fixture Standard Drug",
                "domain_id": "Drug",
                "vocabulary_id": "RxNorm Extension",
                "concept_class_id": "Clinical Drug",
                "standard_concept": "S",
                "concept_code": "RXE101",
                "valid_start_date": "20200101",
                "valid_end_date": "20991231",
            }
        )
    write_tsv(root / "CONCEPT.csv", concepts, concept_fields)
    rel_fields = ["concept_id_1", "concept_id_2", "relationship_id", "valid_start_date", "valid_end_date", "invalid_reason"]
    write_tsv(
        root / "CONCEPT_RELATIONSHIP.csv",
        [{"concept_id_1": "200", "concept_id_2": "100", "relationship_id": "Maps to", "valid_start_date": "20200101", "valid_end_date": "20991231"}],
        rel_fields,
    )
    ancestor_rows = [
        {"ancestor_concept_id": "300", "descendant_concept_id": "100", "min_levels_of_separation": "1", "max_levels_of_separation": "1"},
        {"ancestor_concept_id": "400", "descendant_concept_id": "100", "min_levels_of_separation": "1", "max_levels_of_separation": "1"},
        {"ancestor_concept_id": "500", "descendant_concept_id": "100", "min_levels_of_separation": "1", "max_levels_of_separation": "1"},
    ]
    if ambiguous:
        ancestor_rows.append({"ancestor_concept_id": "400", "descendant_concept_id": "101", "min_levels_of_separation": "1", "max_levels_of_separation": "1"})
    write_tsv(root / "CONCEPT_ANCESTOR.csv", ancestor_rows, ["ancestor_concept_id", "descendant_concept_id", "min_levels_of_separation", "max_levels_of_separation"])
    synonym_rows = [{"concept_id": "100", "concept_synonym_name": "Aspirin", "language_concept_id": "4180186"}]
    if ambiguous:
        synonym_rows.append({"concept_id": "101", "concept_synonym_name": "Aspirin", "language_concept_id": "4180186"})
    write_tsv(root / "CONCEPT_SYNONYM.csv", synonym_rows, ["concept_id", "concept_synonym_name", "language_concept_id"])
    write_tsv(root / "RELATIONSHIP.csv", [{"relationship_id": "Maps to", "relationship_name": "Maps to", "is_hierarchical": "0", "defines_ancestry": "0", "reverse_relationship_id": "Mapped from", "relationship_concept_id": "1"}], ["relationship_id", "relationship_name", "is_hierarchical", "defines_ancestry", "reverse_relationship_id", "relationship_concept_id"])
    write_tsv(root / "CONCEPT_CLASS.csv", [], ["concept_class_id", "concept_class_name", "concept_class_concept_id"])
    write_tsv(root / "DOMAIN.csv", [], ["domain_id", "domain_name", "domain_concept_id"])
    write_tsv(root / "DRUG_STRENGTH.csv", [], ["drug_concept_id"])


def make_inventory(path: Path) -> None:
    write_parquet(
        path,
        [
            {"normalized_drug_name": "ASPIRIN", "event_count": 10, "landmark_count": 3, "subject_count": 2},
            {"normalized_drug_name": "UNKNOWN", "event_count": 2, "landmark_count": 1, "subject_count": 1},
        ],
        [("normalized_drug_name", "VARCHAR"), ("event_count", "BIGINT"), ("landmark_count", "BIGINT"), ("subject_count", "BIGINT")],
    )


def make_frozen_inputs(top5_root: Path, sample_path: Path) -> tuple[Path, Path, Path]:
    landmark_id = "L1"
    event_row = {
        "landmark_id": landmark_id,
        "event_source_table": "prescriptions",
        "event_id": "prescriptions:1",
        "subject_id": 1,
        "hadm_id": 11,
        "stay_id": None,
        "event_available_time": "2150-01-01 01:00:00",
        "event_original_time_column": "starttime",
        "source_time_quality": "fixture",
        "event_payload_json": '{"drug":"Aspirin"}',
        "included_in_prompt": True,
        "source_rank": 1,
        "provenance_hash": "prov-1",
    }
    write_parquet(
        top5_root / "benchmark_input_events_top5.parquet",
        [event_row],
        [
            ("landmark_id", "VARCHAR"),
            ("event_source_table", "VARCHAR"),
            ("event_id", "VARCHAR"),
            ("subject_id", "BIGINT"),
            ("hadm_id", "BIGINT"),
            ("stay_id", "BIGINT"),
            ("event_available_time", "TIMESTAMP"),
            ("event_original_time_column", "VARCHAR"),
            ("source_time_quality", "VARCHAR"),
            ("event_payload_json", "VARCHAR"),
            ("included_in_prompt", "BOOLEAN"),
            ("source_rank", "INTEGER"),
            ("provenance_hash", "VARCHAR"),
        ],
    )
    write_parquet(
        top5_root / "top5_landmarks.parquet",
        [
            {
                "landmark_id": landmark_id,
                "subject_id": "1",
                "hadm_id": "11",
                "stay_id": None,
                "temporal_split": "train",
                "is_evaluation_landmark": True,
                "benchmark_stratum": "fixture",
                "landmark_type": "fixture",
                "landmark_time": "2150-01-01 02:00:00",
                "benchmark_cancer_type": "lung",
                "assignment_basis": "fixture",
                "assignment_hadm_id": "11",
                "priority_source": "fixture",
            }
        ],
        [
            ("landmark_id", "VARCHAR"),
            ("subject_id", "VARCHAR"),
            ("hadm_id", "VARCHAR"),
            ("stay_id", "VARCHAR"),
            ("temporal_split", "VARCHAR"),
            ("is_evaluation_landmark", "BOOLEAN"),
            ("benchmark_stratum", "VARCHAR"),
            ("landmark_type", "VARCHAR"),
            ("landmark_time", "TIMESTAMP"),
            ("benchmark_cancer_type", "VARCHAR"),
            ("assignment_basis", "VARCHAR"),
            ("assignment_hadm_id", "VARCHAR"),
            ("priority_source", "VARCHAR"),
        ],
    )
    sample_row = {
        "landmark_id": landmark_id,
        "subject_id": "1",
        "hadm_id": "11",
        "stay_id": None,
        "split": "train",
        "benchmark_cancer_type": "lung",
        "source_event_id": "prescriptions:1",
        "source_event_table": "prescriptions",
        "event_available_time": "2150-01-01 01:00:00",
        "landmark_time": "2150-01-01 02:00:00",
        "included_in_prompt": True,
        "event_payload_json": '{"drug":"Aspirin"}',
        "original_code": "Aspirin",
        "original_code_system": "DRUG_NAME",
        "normalized_code": "ASPIRIN",
        "source_provenance_hash": "prov-1",
        "artifact_kind": "pilot_input_sample",
        "model_facing_feature": False,
    }
    write_parquet(
        sample_path,
        [sample_row],
        [
            ("landmark_id", "VARCHAR"),
            ("subject_id", "VARCHAR"),
            ("hadm_id", "VARCHAR"),
            ("stay_id", "VARCHAR"),
            ("split", "VARCHAR"),
            ("benchmark_cancer_type", "VARCHAR"),
            ("source_event_id", "VARCHAR"),
            ("source_event_table", "VARCHAR"),
            ("event_available_time", "TIMESTAMP"),
            ("landmark_time", "TIMESTAMP"),
            ("included_in_prompt", "BOOLEAN"),
            ("event_payload_json", "VARCHAR"),
            ("original_code", "VARCHAR"),
            ("original_code_system", "VARCHAR"),
            ("normalized_code", "VARCHAR"),
            ("source_provenance_hash", "VARCHAR"),
            ("artifact_kind", "VARCHAR"),
            ("model_facing_feature", "BOOLEAN"),
        ],
    )
    manifest = sample_path.parent / "sample1000_manifest.json"
    selection = sample_path.parent / "sample1000_selection_audit.json"
    root_resolution = {
        "all_present_fields_match": True,
        "supplied_top5_root_resolved": str(top5_root.resolve()),
    }
    manifest.write_text(
        json.dumps(
            {
                "sample_size_emitted": 1,
                "hard_gate_summary": {"frozen_source_gate": True, "prompt_visibility_gate": True, "provenance_gate": True},
                "root_resolution": root_resolution,
            }
        )
    )
    selection.write_text(json.dumps({"sample_size_emitted": 1, "root_resolution": root_resolution}))
    return sample_path, manifest, selection


def make_full_preflight_inputs(
    top5_root: Path,
    *,
    source_table: str = "prescriptions",
    included_in_prompt: bool = True,
    event_available_time: str = "2150-01-01 01:00:00",
    landmark_time: str = "2150-01-01 02:00:00",
    provenance_hash: str = "prov-1",
    drug_name: str = "Aspirin",
    extra_non_pilot_row: bool = False,
) -> None:
    event_row = {
        "landmark_id": "L1",
        "event_source_table": source_table,
        "event_id": f"{source_table}:1",
        "subject_id": 1,
        "hadm_id": 11,
        "stay_id": None,
        "event_available_time": event_available_time,
        "event_original_time_column": "starttime",
        "source_time_quality": "fixture",
        "event_payload_json": f'{{"drug":"{drug_name}"}}',
        "included_in_prompt": included_in_prompt,
        "source_rank": 1,
        "provenance_hash": provenance_hash,
    }
    rows = [event_row]
    if extra_non_pilot_row:
        rows.append(
            {
                **event_row,
                "event_source_table": "labevents",
                "event_id": "labevents:1",
                "event_payload_json": '{"label":"not medication"}',
                "provenance_hash": "lab-prov-1",
            }
        )
    write_parquet(
        top5_root / "benchmark_input_events_top5.parquet",
        rows,
        [
            ("landmark_id", "VARCHAR"),
            ("event_source_table", "VARCHAR"),
            ("event_id", "VARCHAR"),
            ("subject_id", "BIGINT"),
            ("hadm_id", "BIGINT"),
            ("stay_id", "BIGINT"),
            ("event_available_time", "TIMESTAMP"),
            ("event_original_time_column", "VARCHAR"),
            ("source_time_quality", "VARCHAR"),
            ("event_payload_json", "VARCHAR"),
            ("included_in_prompt", "BOOLEAN"),
            ("source_rank", "INTEGER"),
            ("provenance_hash", "VARCHAR"),
        ],
    )
    write_parquet(
        top5_root / "top5_landmarks.parquet",
        [
            {
                "landmark_id": "L1",
                "subject_id": "1",
                "hadm_id": "11",
                "stay_id": None,
                "temporal_split": "train",
                "is_evaluation_landmark": True,
                "benchmark_stratum": "fixture",
                "landmark_type": "fixture",
                "landmark_time": landmark_time,
                "benchmark_cancer_type": "lung",
                "assignment_basis": "fixture",
                "assignment_hadm_id": "11",
                "priority_source": "fixture",
            }
        ],
        [
            ("landmark_id", "VARCHAR"),
            ("subject_id", "VARCHAR"),
            ("hadm_id", "VARCHAR"),
            ("stay_id", "VARCHAR"),
            ("temporal_split", "VARCHAR"),
            ("is_evaluation_landmark", "BOOLEAN"),
            ("benchmark_stratum", "VARCHAR"),
            ("landmark_type", "VARCHAR"),
            ("landmark_time", "TIMESTAMP"),
            ("benchmark_cancer_type", "VARCHAR"),
            ("assignment_basis", "VARCHAR"),
            ("assignment_hadm_id", "VARCHAR"),
            ("priority_source", "VARCHAR"),
        ],
    )


def test_atc_level_mapping_is_class_primary():
    assert atc_level_from_class("ATC 3rd", "A10B") == "ATC_L3"
    assert atc_level_from_class("ATC 4th", "A10BA") == "ATC_L4"
    assert atc_level_from_class("ATC 5th", "A10BA02") == "ATC_L5"


def test_synthetic_athena_full_lane_cli_builds_audit_only_outputs(tmp_path: Path):
    athena = tmp_path / "raw_athena_medication"
    semantic_root = tmp_path / "semantic"
    output_dir = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v1"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    sample = semantic_root / "pilot_samples" / "medication_atc_sample1000_v1" / "frozen_medication_events_sample1000.parquet"
    top5_root = tmp_path / "top5"
    make_athena_pack(athena)
    make_inventory(inventory)
    sample, manifest, selection = make_frozen_inputs(top5_root, sample)

    cmd = [
        sys.executable,
        "scripts/build_omop_athena_medication_asset_pack_v1.py",
        "--athena-medication-root",
        str(athena),
        "--semantic-root",
        str(semantic_root),
        "--drug-name-inventory",
        str(inventory),
        "--sample1000-parquet",
        str(sample),
        "--sample1000-manifest",
        str(manifest),
        "--sample1000-selection-audit",
        str(selection),
        "--top5-root",
        str(top5_root),
        "--output-dir",
        str(output_dir),
        "--atc-levels",
        "L3,L4",
        "--mode",
        "audit-only",
        "--build-asset-pack",
        "--run-sample1000-omop-athena-audit",
        "--run-full-omop-athena-preflight",
        "--fail-on-model-facing-emission",
        "--require-full-lanes",
    ]
    completed = subprocess.run(cmd, cwd=Path.cwd(), text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
    assert "omop_standard_drug_to_atc_bridge" in completed.stdout

    versions = json.loads((output_dir / "athena_vocabulary_versions.json").read_text())
    assert versions["selected_vocabularies"]["RxNorm"]["present"] is False
    assert versions["selected_vocabularies"]["RxNorm Extension"]["present"] is True
    bridge = read_rows(output_dir / "derived" / "omop_standard_drug_to_atc_bridge.parquet")
    assert {row["atc_level"] for row in bridge} == {"ATC_L3", "ATC_L4"}
    assert all(row["model_facing_feature"] is False for row in bridge)
    candidates = read_rows(output_dir / "derived" / "omop_drug_name_to_standard_drug_candidates.parquet")
    aspirin = next(row for row in candidates if row["normalized_drug_name"] == "ASPIRIN")
    assert aspirin["candidate_status"] == "exact_unique"
    assert aspirin["auto_eligible"] is True
    assert aspirin["rxnorm_rxcuis"] == ""

    validation = json.loads((output_dir / "audits" / "omop_athena_asset_validation.json").read_text())
    assert validation["asset_license_gate"] is False
    assert "raw_files_not_redistributed" in validation["license_evidence_required_fields"]
    assert validation["structured_license_evidence"]["status"] == "template"
    assert validation["omop_standard_drug_to_atc_bridge_available_gate"] is True
    sample_audit = json.loads((semantic_root / "audits" / "read_layer_medication_resolution_audit_sample1000_omop_athena.json").read_text())
    assert sample_audit["input_rows"] == 1
    assert sample_audit["sample_provenance_gate"] is True
    assert sample_audit["model_facing_emission_allowed"] is False
    preflight = json.loads((semantic_root / "audits" / "medication_payload_coverage_preflight_omop_athena.json").read_text())
    assert preflight["raw_mimic_rows_read"] is False
    assert preflight["raw_athena_cancer_read"] is False
    assert preflight["counts_by_source_table"] == {"prescriptions": 1}
    assert preflight["source_allowlist_evidence"]["non_pilot_sources_selected_as_patient_rows"] is False
    assert "all_frozen_source_table_counts" in preflight
    assert preflight["hard_gates"]["train_vocab_gate"] is False
    assert not (semantic_root / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()


def test_sample1000_provenance_fails_closed_without_manifest_or_revalidation(tmp_path: Path):
    athena = tmp_path / "raw_athena_medication"
    semantic_root = tmp_path / "semantic"
    output_dir = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v1"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    sample = semantic_root / "pilot_samples" / "medication_atc_sample1000_v1" / "frozen_medication_events_sample1000.parquet"
    top5_root = tmp_path / "top5"
    make_athena_pack(athena)
    make_inventory(inventory)
    sample, _manifest, _selection = make_frozen_inputs(top5_root, sample)
    result = build_omop_athena_medication_asset_pack_v1(
        athena_medication_root=athena,
        semantic_root=semantic_root,
        drug_name_inventory=inventory,
        output_dir=output_dir,
        atc_levels="L3,L4",
        sample1000_parquet=sample,
        run_sample1000_audit=True,
    )
    provenance = result["sample1000_audit"]["sample_provenance"]
    assert result["sample1000_audit"]["sample_provenance_gate"] is False
    assert provenance["manifest_present"] is False
    assert provenance["selection_audit_present"] is False
    assert provenance["frozen_revalidation_available"] is False
    assert provenance["evidence_gate"] is False


@pytest.mark.parametrize(
    ("case", "overrides", "expected_gate"),
    [
        ("outside_source", {"source_table": "labevents"}, "frozen_source_gate"),
        ("not_prompt_visible", {"included_in_prompt": False}, "prompt_visibility_gate"),
        ("future_event", {"event_available_time": "2150-01-01 03:00:00"}, "temporal_gate"),
        ("missing_provenance", {"provenance_hash": ""}, "frozen_medication_payload_coverage_gate"),
    ],
)
def test_full_preflight_negative_gates_fail_closed(tmp_path: Path, case: str, overrides: dict[str, Any], expected_gate: str):
    athena = tmp_path / "raw_athena_medication"
    semantic_root = tmp_path / f"semantic_{case}"
    output_dir = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v1"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    top5_root = tmp_path / f"top5_{case}"
    make_athena_pack(athena)
    make_inventory(inventory)
    make_full_preflight_inputs(top5_root, **overrides)
    result = build_omop_athena_medication_asset_pack_v1(
        athena_medication_root=athena,
        semantic_root=semantic_root,
        drug_name_inventory=inventory,
        output_dir=output_dir,
        atc_levels="L3,L4",
        top5_root=top5_root,
        run_full_preflight=True,
    )
    preflight = result["full_preflight"]
    assert preflight["hard_gates"][expected_gate] is False
    assert preflight["model_facing_emission_allowed"] is False
    assert not (semantic_root / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()
    if case == "outside_source":
        assert preflight["non_pilot_frozen_source_table_counts"] == {"labevents": 1}
        assert preflight["counts"]["eligible_rows"] == 0


def test_gate_scope_allows_non_pilot_input_when_candidates_are_medication_only(tmp_path: Path):
    athena = tmp_path / "raw_athena_medication"
    semantic_root = tmp_path / "semantic_gate_scope"
    output_dir = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v1"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    top5_root = tmp_path / "top5_gate_scope"
    make_athena_pack(athena)
    make_inventory(inventory)
    make_full_preflight_inputs(top5_root, extra_non_pilot_row=True)

    result = build_omop_athena_medication_asset_pack_v1(
        athena_medication_root=athena,
        semantic_root=semantic_root,
        drug_name_inventory=inventory,
        output_dir=output_dir,
        atc_levels="L3,L4",
        top5_root=top5_root,
        run_full_preflight=True,
    )

    preflight = result["full_preflight"]
    assert preflight["input_contains_non_pilot_sources"] is True
    assert preflight["source_allowlist_evidence"]["candidate_source_allowlist_gate"] is True
    assert preflight["hard_gates"]["candidate_source_allowlist_gate"] is True
    assert preflight["hard_gates"]["frozen_source_gate"] is True
    assert preflight["hard_gates"]["frozen_source_gate_semantics"] == "deprecated_compatibility_alias_for_candidate_source_allowlist_gate"
    assert "not legacy whole-input hard_gates.frozen_source_gate" in preflight["readiness_source_gate_basis"]
    assert preflight["gate_states"]["model_facing_frozen_join_gate"]["state"] == "not_applicable"


def test_failure_analysis_outputs_are_non_readiness_audit_artifacts(tmp_path: Path):
    athena = tmp_path / "raw_athena_medication"
    semantic_root = tmp_path / "semantic_failure_analysis"
    output_dir = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v1"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    top5_root = tmp_path / "top5_failure_analysis"
    make_athena_pack(athena)
    make_inventory(inventory)
    make_full_preflight_inputs(top5_root)

    result = build_omop_athena_medication_asset_pack_v1(
        athena_medication_root=athena,
        semantic_root=semantic_root,
        drug_name_inventory=inventory,
        output_dir=output_dir,
        atc_levels="L3,L4",
        top5_root=top5_root,
        run_full_preflight=True,
    )

    analysis = result["full_preflight"]["drug_name_failure_analysis_summary"]
    assert analysis["readiness_eligible"] is False
    unmatched = read_rows(semantic_root / "audits" / "omop_athena_unmatched_drug_names_top500.parquet")
    assert unmatched
    assert all(row["readiness_eligible"] is False for row in unmatched)
    assert all(row["model_facing_feature"] is False for row in unmatched)
    assert {row["artifact_kind"] for row in unmatched} == {"audit_only_unmatched_drug_name_review_queue"}

    duckdb = require_duckdb()
    con = duckdb.connect(database=":memory:")
    curve = con.execute(f"SELECT readiness_eligible, model_facing_feature, artifact_kind FROM read_csv_auto('{semantic_root / 'audits' / 'omop_athena_topk_coverage_curve.csv'}', header=true)").fetchall()
    assert curve
    assert set(curve) == {(False, False, "audit_only_topk_coverage_curve")}


def test_curated_seed_can_improve_audit_coverage_without_emitting_features(tmp_path: Path):
    athena = tmp_path / "raw_athena_medication"
    semantic_root = tmp_path / "semantic_curated"
    output_dir = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v1"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    top5_root = tmp_path / "top5_curated"
    curated_path = tmp_path / "local_curated_seed_asset.parquet"
    make_athena_pack(athena)
    make_inventory(inventory)
    make_full_preflight_inputs(top5_root, drug_name="Unknown")
    write_parquet(
        curated_path,
        [
            {
                "normalized_drug_name": "UNKNOWN",
                "raw_drug_name_examples": "Unknown",
                "omop_standard_drug_concept_id": "100",
                "omop_standard_drug_concept_code": "RXE100",
                "omop_standard_drug_concept_name": "Fixture Standard Drug",
                "omop_standard_drug_vocabulary_id": "RxNorm Extension",
                "omop_standard_drug_concept_class_id": "Clinical Drug",
                "atc_candidate_count": "2",
                "atc_codes": "A10B|A10BA",
                "mapping_method": "manual_curated",
                "review_status": "approved",
                "confidence": "reviewed",
                "reviewer_note": "fixture reviewed mapping",
                "block_reason": "",
                "asset_source": "unit_test_fixture",
                "asset_version": "v1",
                "license_reference": "fixture license/source/restriction/reviewer/reproducibility",
                "reproducibility_note": "fixture reproducibility note",
            }
        ],
        [(field, "VARCHAR") for field in CURATED_SEED_FIELDS],
    )

    result = build_omop_athena_medication_asset_pack_v1(
        athena_medication_root=athena,
        semantic_root=semantic_root,
        drug_name_inventory=inventory,
        output_dir=output_dir,
        atc_levels="L3,L4",
        top5_root=top5_root,
        curated_seed_path=curated_path,
        run_full_curated_preflight=True,
        fail_on_model_facing_emission=True,
    )

    validation = result["curated_seed_validation"]
    assert validation["curated_seed_path_source"] == "explicit_cli_path"
    assert validation["curated_approved_rows_available_gate"] is True
    preflight = result["full_curated_preflight"]
    assert preflight["curated_seed_application_gate"] is True
    assert preflight["counts"]["curated_override_count"] == 1
    assert preflight["counts"]["mapped_to_atc_count"] == 1
    assert preflight["model_facing_emission_allowed"] is False
    assert not (semantic_root / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()


def test_invalid_curated_seed_is_not_applied_to_audit_coverage(tmp_path: Path):
    athena = tmp_path / "raw_athena_medication"
    semantic_root = tmp_path / "semantic_curated_invalid"
    output_dir = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v1"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    top5_root = tmp_path / "top5_curated_invalid"
    curated_path = tmp_path / "invalid_curated_seed_asset.parquet"
    make_athena_pack(athena, ambiguous=True)
    make_inventory(inventory)
    make_full_preflight_inputs(top5_root, drug_name="Unknown")
    write_parquet(
        curated_path,
        [
            {
                "normalized_drug_name": "UNKNOWN",
                "raw_drug_name_examples": "Unknown",
                "omop_standard_drug_concept_id": "100",
                "omop_standard_drug_concept_code": "RXE100",
                "omop_standard_drug_concept_name": "Fixture Standard Drug",
                "omop_standard_drug_vocabulary_id": "RxNorm Extension",
                "omop_standard_drug_concept_class_id": "Clinical Drug",
                "atc_candidate_count": "2",
                "atc_codes": "A10B|A10BA",
                "mapping_method": "manual_curated",
                "review_status": "approved",
                "confidence": "reviewed",
                "reviewer_note": "fixture reviewed mapping one",
                "block_reason": "",
                "asset_source": "unit_test_fixture",
                "asset_version": "v1",
                "license_reference": "fixture license/source/restriction/reviewer/reproducibility",
                "reproducibility_note": "fixture reproducibility note",
            },
            {
                "normalized_drug_name": "UNKNOWN",
                "raw_drug_name_examples": "Unknown",
                "omop_standard_drug_concept_id": "101",
                "omop_standard_drug_concept_code": "RXE101",
                "omop_standard_drug_concept_name": "Second Fixture Standard Drug",
                "omop_standard_drug_vocabulary_id": "RxNorm Extension",
                "omop_standard_drug_concept_class_id": "Clinical Drug",
                "atc_candidate_count": "1",
                "atc_codes": "A10BA",
                "mapping_method": "manual_curated",
                "review_status": "approved",
                "confidence": "reviewed",
                "reviewer_note": "fixture reviewed mapping two",
                "block_reason": "",
                "asset_source": "unit_test_fixture",
                "asset_version": "v1",
                "license_reference": "fixture license/source/restriction/reviewer/reproducibility",
                "reproducibility_note": "fixture reproducibility note",
            },
        ],
        [(field, "VARCHAR") for field in CURATED_SEED_FIELDS],
    )

    result = build_omop_athena_medication_asset_pack_v1(
        athena_medication_root=athena,
        semantic_root=semantic_root,
        drug_name_inventory=inventory,
        output_dir=output_dir,
        atc_levels="L3,L4",
        top5_root=top5_root,
        curated_seed_path=curated_path,
        run_full_curated_preflight=True,
        fail_on_model_facing_emission=True,
    )

    validation = result["curated_seed_validation"]
    assert validation["curated_asset_gate"] is False
    assert validation["duplicate_approved_normalized_name_count"] == 1
    preflight = result["full_curated_preflight"]
    assert preflight["curated_seed_application_gate"] is False
    assert preflight["curated_seed_application_status"]["status"] == "blocked_by_curated_validation_errors"
    assert preflight["counts"]["curated_override_count"] == 0
    assert preflight["counts"]["mapped_to_atc_count"] == 0
    assert not (semantic_root / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()


def test_ambiguous_atc_candidates_do_not_count_as_mapped(tmp_path: Path):
    athena = tmp_path / "raw_athena_medication"
    semantic_root = tmp_path / "semantic_ambiguous_preflight"
    output_dir = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v1"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    top5_root = tmp_path / "top5_ambiguous_preflight"
    make_athena_pack(athena, ambiguous=True)
    make_inventory(inventory)
    make_full_preflight_inputs(top5_root, drug_name="Aspirin")

    result = build_omop_athena_medication_asset_pack_v1(
        athena_medication_root=athena,
        semantic_root=semantic_root,
        drug_name_inventory=inventory,
        output_dir=output_dir,
        atc_levels="L3,L4",
        top5_root=top5_root,
        run_full_preflight=True,
    )

    preflight = result["full_preflight"]
    assert preflight["candidate_status_counts"]["exact_ambiguous"] == 1
    assert preflight["counts"]["has_atc_candidate_count"] == 1
    assert preflight["counts"]["mapped_to_atc_count"] == 0
    assert preflight["counts"]["mapped_to_omop_standard_drug_count"] == 0


def test_ambiguous_exact_name_is_review_required(tmp_path: Path):
    athena = tmp_path / "raw_athena_medication"
    semantic_root = tmp_path / "semantic"
    output_dir = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v1"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    make_athena_pack(athena, ambiguous=True)
    make_inventory(inventory)
    build_omop_athena_medication_asset_pack_v1(
        athena_medication_root=athena,
        semantic_root=semantic_root,
        drug_name_inventory=inventory,
        output_dir=output_dir,
        atc_levels="L3,L4",
    )
    candidates = read_rows(output_dir / "derived" / "omop_drug_name_to_standard_drug_candidates.parquet")
    aspirin = next(row for row in candidates if row["normalized_drug_name"] == "ASPIRIN")
    assert aspirin["candidate_status"] == "exact_ambiguous"
    assert aspirin["auto_eligible"] is False
    assert aspirin["review_required"] is True
    ambiguity = read_rows(output_dir / "audits" / "omop_athena_ambiguity_audit.parquet")
    assert {row["candidate_concept_id"] for row in ambiguity} == {"100", "101"}


def test_checksum_mismatch_fails_asset_validation(tmp_path: Path):
    athena = tmp_path / "raw_athena_medication"
    semantic_root = tmp_path / "semantic"
    output_dir = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v1"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    make_athena_pack(athena)
    make_inventory(inventory)
    result = build_omop_athena_medication_asset_pack_v1(
        athena_medication_root=athena,
        semantic_root=semantic_root,
        drug_name_inventory=inventory,
        output_dir=output_dir,
        atc_levels="L3,L4",
    )
    checksums_path = output_dir / "athena_file_checksums.json"
    checksums = json.loads(checksums_path.read_text())
    checksums["files"]["CONCEPT.csv"]["sha256"] = "bad"
    checksums_path.write_text(json.dumps(checksums, indent=2) + "\n")
    validation = validate_omop_athena_asset_pack(
        output_dir,
        bridge_rows=result["asset_pack"]["row_counts"]["standard_drug_to_atc_bridge"],
        candidate_rows=result["asset_pack"]["row_counts"]["drug_name_candidate_index"],
    )
    assert validation["checksums_gate"] is False
    assert any("sha256 mismatch" in error for error in validation["checksum_errors"])


def test_structured_license_evidence_requires_local_athena_fields(tmp_path: Path):
    athena = tmp_path / "raw_athena_medication"
    semantic_root = tmp_path / "semantic_license"
    output_dir = semantic_root / "runtime" / "assets" / "omop_athena_medication_asset_pack_v1"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    make_athena_pack(athena)
    make_inventory(inventory)
    result = build_omop_athena_medication_asset_pack_v1(
        athena_medication_root=athena,
        semantic_root=semantic_root,
        drug_name_inventory=inventory,
        output_dir=output_dir,
        atc_levels="L3,L4",
    )
    license_path = output_dir / "license_notes.md"
    license_path.write_text(
        "# Local Athena License Evidence\n\n"
        "license: local test vocabulary usage basis recorded.\n"
        "source: local user-provided Athena export.\n"
        "restriction: raw vocabulary files are not redistributed; derived bridge caches are local runtime assets.\n"
        "reviewer: local benchmark owner reviewed this fixture.\n"
        "reproducibility: rebuild from the local Athena export path with recorded commands.\n"
        "vocabulary versions: recorded in athena_vocabulary_versions.json.\n"
        "sha256: recorded and validated in athena_file_checksums.json.\n"
    )
    checksums_path = output_dir / "athena_file_checksums.json"
    checksums = json.loads(checksums_path.read_text())
    checksums["files"]["license_notes.md"]["sha256"] = hashlib.sha256(license_path.read_bytes()).hexdigest()
    checksums["files"]["license_notes.md"]["size_bytes"] = license_path.stat().st_size
    checksums_path.write_text(json.dumps(checksums, indent=2, sort_keys=True) + "\n")

    validation = validate_omop_athena_asset_pack(
        output_dir,
        bridge_rows=result["asset_pack"]["row_counts"]["standard_drug_to_atc_bridge"],
        candidate_rows=result["asset_pack"]["row_counts"]["drug_name_candidate_index"],
    )

    assert validation["structured_license_evidence"]["gate"] is True
    assert validation["asset_license_gate"] is True


def test_final_lane_cli_requires_sample_and_full_flags(tmp_path: Path):
    cmd = [
        sys.executable,
        "scripts/build_omop_athena_medication_asset_pack_v1.py",
        "--athena-medication-root",
        str(tmp_path / "missing"),
        "--semantic-root",
        str(tmp_path / "semantic"),
        "--drug-name-inventory",
        str(tmp_path / "inventory.parquet"),
        "--build-asset-pack",
        "--require-full-lanes",
    ]
    completed = subprocess.run(cmd, cwd=Path.cwd(), text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert completed.returncode != 0
    assert "requires --build-asset-pack" in completed.stderr
