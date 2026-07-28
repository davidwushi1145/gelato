from __future__ import annotations

import json
from pathlib import Path

from semantic_read_layer.lab_transfer_preflight import (
    CAREUNIT_INVENTORY_COLUMNS,
    FORBIDDEN_INVENTORY_COLUMNS,
    LABITEM_INVENTORY_COLUMNS,
    run_lab_transfer_full_preflight,
    validate_lab_transfer_full_preflight,
)
from tests.test_omop_athena_medication_asset_pack_v1 import read_rows, write_parquet


def _write_full_preflight_fixture(tmp_path: Path, *, include_orphan_event: bool = False) -> tuple[Path, Path]:
    top5 = tmp_path / "top5"
    semantic = tmp_path / "semantic"
    landmark_schema = [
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
    ]
    landmarks = [
        {
            "landmark_id": "L1",
            "subject_id": "S1",
            "hadm_id": "H1",
            "stay_id": "ST1",
            "temporal_split": "train",
            "is_evaluation_landmark": True,
            "benchmark_stratum": "lung",
            "landmark_type": "admission",
            "landmark_time": "2025-01-10 00:00:00",
            "benchmark_cancer_type": "lung",
            "assignment_basis": "fixture",
            "assignment_hadm_id": "H1",
            "priority_source": "fixture",
        },
        {
            "landmark_id": "L2",
            "subject_id": "S2",
            "hadm_id": "H2",
            "stay_id": "ST2",
            "temporal_split": "validation",
            "is_evaluation_landmark": True,
            "benchmark_stratum": "breast",
            "landmark_type": "admission",
            "landmark_time": "2025-01-10 00:00:00",
            "benchmark_cancer_type": "breast",
            "assignment_basis": "fixture",
            "assignment_hadm_id": "H2",
            "priority_source": "fixture",
        },
        {
            "landmark_id": "L3",
            "subject_id": "S3",
            "hadm_id": "H3",
            "stay_id": "ST3",
            "temporal_split": "test",
            "is_evaluation_landmark": True,
            "benchmark_stratum": "lymphoma",
            "landmark_type": "admission",
            "landmark_time": "2025-01-10 00:00:00",
            "benchmark_cancer_type": "lymphoma",
            "assignment_basis": "fixture",
            "assignment_hadm_id": "H3",
            "priority_source": "fixture",
        },
    ]
    write_parquet(top5 / "top5_landmarks.parquet", landmarks, landmark_schema)
    event_schema = [
        ("landmark_id", "VARCHAR"),
        ("event_source_table", "VARCHAR"),
        ("event_id", "VARCHAR"),
        ("subject_id", "BIGINT"),
        ("hadm_id", "BIGINT"),
        ("stay_id", "BIGINT"),
        ("event_available_time", "TIMESTAMP"),
        ("event_original_time_column", "VARCHAR"),
        ("source_time_quality", "VARCHAR"),
        ("event_payload_json", "JSON"),
        ("included_in_prompt", "BOOLEAN"),
        ("source_rank", "INTEGER"),
        ("provenance_hash", "VARCHAR"),
    ]

    def payload(data: dict[str, object]) -> str:
        return json.dumps(data, sort_keys=True)

    events = [
        {
            "landmark_id": "L1",
            "event_source_table": "labevents",
            "event_id": "LAB1",
            "subject_id": 1,
            "hadm_id": 1,
            "stay_id": 1,
            "event_available_time": "2025-01-01 00:00:00",
            "event_original_time_column": "storetime",
            "source_time_quality": "known",
            "event_payload_json": payload({"itemid": "50868", "label": "Anion Gap", "category": "Chemistry", "valueuom": "mEq/L"}),
            "included_in_prompt": True,
            "source_rank": 1,
            "provenance_hash": "lab1",
        },
        {
            "landmark_id": "L2",
            "event_source_table": "poe",
            "event_id": "POELAB1",
            "subject_id": 2,
            "hadm_id": 2,
            "stay_id": 2,
            "event_available_time": "2025-01-02 00:00:00",
            "event_original_time_column": "ordertime",
            "source_time_quality": "known",
            "event_payload_json": payload({"order_type": "Lab"}),
            "included_in_prompt": True,
            "source_rank": 2,
            "provenance_hash": "poe-lab",
        },
        {
            "landmark_id": "L2",
            "event_source_table": "labevents",
            "event_id": "LAB_PROMPT_BLOCK",
            "subject_id": 2,
            "hadm_id": 2,
            "stay_id": 2,
            "event_available_time": "2025-01-02 00:00:00",
            "event_original_time_column": "storetime",
            "source_time_quality": "known",
            "event_payload_json": payload({"itemid": "50912"}),
            "included_in_prompt": False,
            "source_rank": 3,
            "provenance_hash": "lab-prompt-block",
        },
        {
            "landmark_id": "L3",
            "event_source_table": "labevents",
            "event_id": "LAB_TEMPORAL_BLOCK",
            "subject_id": 3,
            "hadm_id": 3,
            "stay_id": 3,
            "event_available_time": "2025-01-11 00:00:00",
            "event_original_time_column": "storetime",
            "source_time_quality": "known",
            "event_payload_json": payload({"itemid": "51006"}),
            "included_in_prompt": True,
            "source_rank": 4,
            "provenance_hash": "lab-temporal-block",
        },
        {
            "landmark_id": "L1",
            "event_source_table": "transfers",
            "event_id": "TR1",
            "subject_id": 1,
            "hadm_id": 1,
            "stay_id": 1,
            "event_available_time": "2025-01-01 00:00:00",
            "event_original_time_column": "intime",
            "source_time_quality": "known",
            "event_payload_json": payload({"careunit": "Medical Intensive Care Unit (MICU)"}),
            "included_in_prompt": True,
            "source_rank": 5,
            "provenance_hash": "tr1",
        },
        {
            "landmark_id": "L2",
            "event_source_table": "icustays",
            "event_id": "ICU1",
            "subject_id": 2,
            "hadm_id": 2,
            "stay_id": 2,
            "event_available_time": "2025-01-02 00:00:00",
            "event_original_time_column": "intime",
            "source_time_quality": "known",
            "event_payload_json": payload({"first_careunit": "Emergency Department"}),
            "included_in_prompt": True,
            "source_rank": 6,
            "provenance_hash": "icu1",
        },
        {
            "landmark_id": "L3",
            "event_source_table": "transfers",
            "event_id": "TR_MISSING",
            "subject_id": 3,
            "hadm_id": 3,
            "stay_id": 3,
            "event_available_time": "2025-01-02 00:00:00",
            "event_original_time_column": "intime",
            "source_time_quality": "known",
            "event_payload_json": payload({}),
            "included_in_prompt": True,
            "source_rank": 7,
            "provenance_hash": "tr-missing",
        },
        {
            "landmark_id": "L1",
            "event_source_table": "diagnoses_icd",
            "event_id": "DX1",
            "subject_id": 1,
            "hadm_id": 1,
            "stay_id": 1,
            "event_available_time": "2025-01-01 00:00:00",
            "event_original_time_column": "charttime",
            "source_time_quality": "known",
            "event_payload_json": payload({"icd_code": "123"}),
            "included_in_prompt": True,
            "source_rank": 8,
            "provenance_hash": "dx1",
        },
        {
            "landmark_id": "L2",
            "event_source_table": "procedures_icd",
            "event_id": "PR1",
            "subject_id": 2,
            "hadm_id": 2,
            "stay_id": 2,
            "event_available_time": "2025-01-01 00:00:00",
            "event_original_time_column": "charttime",
            "source_time_quality": "known",
            "event_payload_json": payload({"icd_code": "456"}),
            "included_in_prompt": True,
            "source_rank": 9,
            "provenance_hash": "pr1",
        },
        {
            "landmark_id": "L3",
            "event_source_table": "microbiologyevents",
            "event_id": "MB1",
            "subject_id": 3,
            "hadm_id": 3,
            "stay_id": 3,
            "event_available_time": "2025-01-01 00:00:00",
            "event_original_time_column": "charttime",
            "source_time_quality": "known",
            "event_payload_json": payload({"spec": "blood"}),
            "included_in_prompt": True,
            "source_rank": 10,
            "provenance_hash": "mb1",
        },
        {
            "landmark_id": "L3",
            "event_source_table": "patients",
            "event_id": "PAT1",
            "subject_id": 3,
            "hadm_id": 3,
            "stay_id": 3,
            "event_available_time": "2025-01-01 00:00:00",
            "event_original_time_column": "anchor",
            "source_time_quality": "known",
            "event_payload_json": payload({}),
            "included_in_prompt": True,
            "source_rank": 11,
            "provenance_hash": "pat1",
        },
    ]
    if include_orphan_event:
        events.append(
            {
                "landmark_id": "ORPHAN",
                "event_source_table": "labevents",
                "event_id": "LAB_ORPHAN",
                "subject_id": 99,
                "hadm_id": 99,
                "stay_id": 99,
                "event_available_time": "2025-01-01 00:00:00",
                "event_original_time_column": "storetime",
                "source_time_quality": "known",
                "event_payload_json": payload({"itemid": "50882"}),
                "included_in_prompt": True,
                "source_rank": 12,
                "provenance_hash": "lab-orphan",
            },
        )
    write_parquet(top5 / "benchmark_input_events_top5.parquet", events, event_schema)
    (semantic / "concept_tables").mkdir(parents=True, exist_ok=True)
    (semantic / "semantic_concepts_manifest.json").write_text(json.dumps({"all_passed": True}, indent=2))
    return semantic, top5


def test_lab_transfer_full_preflight_builds_audit_only_artifacts(tmp_path: Path) -> None:
    semantic, top5 = _write_full_preflight_fixture(tmp_path)

    result = run_lab_transfer_full_preflight(semantic, top5)

    assert result["preflight_status"] == "passed"
    assert result["release_status"] == "not_authorized_in_preflight"
    assert result["official_lab_transfer_model_facing_tables_emitted"] is False
    assert result["gates"]["full_preflight_only_gate"] is True
    assert not (semantic / "concept_tables" / "landmark_labitem_concepts.parquet").exists()
    assert not (semantic / "concept_tables" / "landmark_careunit_concepts.parquet").exists()

    lab_rows = read_rows(semantic / "audits" / "labitem_inventory_full_v1.parquet")
    care_rows = read_rows(semantic / "audits" / "careunit_inventory_full_v1.parquet")
    forbidden_rows = read_rows(semantic / "audits" / "multidomain_report_only_forbidden_domains_full_v1.parquet")

    assert set(lab_rows[0]) == set(LABITEM_INVENTORY_COLUMNS)
    assert set(care_rows[0]) == set(CAREUNIT_INVENTORY_COLUMNS)
    assert set(forbidden_rows[0]) == set(FORBIDDEN_INVENTORY_COLUMNS)
    assert {row["model_facing_feature"] for row in lab_rows} == {False}
    assert {row["model_facing_feature"] for row in care_rows} == {False}
    assert {row["model_facing_feature"] for row in forbidden_rows} == {False}
    assert {row["artifact_kind"] for row in lab_rows} == {"full_preflight_audit_only"}
    assert {row["artifact_kind"] for row in care_rows} == {"full_preflight_audit_only"}

    lab_statuses = {row["candidate_status"] for row in lab_rows}
    assert "candidate_itemid_present" in lab_statuses
    assert "blocked_missing_itemid" in lab_statuses
    assert "blocked_prompt_visibility" in lab_statuses
    assert "blocked_temporal" in lab_statuses
    assert any(row["concept_system"] == "LABITEM" for row in lab_rows)
    assert any(row["concept_system"] is None for row in lab_rows)

    care_statuses = {row["candidate_status"] for row in care_rows}
    assert "candidate_careunit_present" in care_statuses
    assert "blocked_missing_careunit" in care_statuses
    assert {row["concept_system"] for row in care_rows if row["raw_careunit"] is not None} == {"CAREUNIT"}
    assert {row["concept_level"] for row in care_rows} <= {"icu", "intermediate", "ward", "emergency", "other", "unknown"}

    forbidden_domains = {row["domain"] for row in forbidden_rows}
    assert forbidden_domains == {"diagnosis_report_only", "procedure_report_only", "microbiology_report_only", "unsupported_report_only"}

    lab_unknown = json.loads((semantic / "audits" / "labitem_unknown_bucket_estimate_full_v1.json").read_text())
    care_unknown = json.loads((semantic / "audits" / "careunit_unknown_bucket_estimate_full_v1.json").read_text())
    assert lab_unknown["unknown_bucket"] == "UNK_LABITEM"
    assert care_unknown["unknown_bucket"] == "UNK_CAREUNIT"
    assert lab_unknown["official_unknown_bucket_emitted"] is False
    assert care_unknown["official_unknown_bucket_emitted"] is False

    validation = validate_lab_transfer_full_preflight(semantic, top5)
    assert validation["passed"] is True
    assert validation["artifact_counts"]["labitem_inventory_rows"] == 4
    assert validation["artifact_counts"]["careunit_inventory_rows"] == 3
    assert validation["artifact_counts"]["forbidden_inventory_rows"] == 4


def test_lab_transfer_validator_rejects_official_table_emission(tmp_path: Path) -> None:
    semantic, top5 = _write_full_preflight_fixture(tmp_path)
    run_lab_transfer_full_preflight(semantic, top5)
    forbidden = semantic / "concept_tables" / "landmark_labitem_concepts.parquet"
    write_parquet(forbidden, [], [("landmark_id", "VARCHAR")])

    validation = validate_lab_transfer_full_preflight(semantic, top5)

    assert validation["passed"] is False
    assert any("forbidden_official_table_exists" in error for error in validation["errors"])


def test_lab_transfer_validator_rejects_source_fingerprint_mismatch(tmp_path: Path) -> None:
    semantic, top5 = _write_full_preflight_fixture(tmp_path)
    run_lab_transfer_full_preflight(semantic, top5)
    decision_path = semantic / "decisions" / "lab_transfer_full_preflight_v1_decision.json"
    decision = json.loads(decision_path.read_text())
    decision["gate_evidence"]["immutability"]["before"]["events"]["sha256"] = "bad-fingerprint"
    decision_path.write_text(json.dumps(decision, indent=2, sort_keys=True) + "\n")

    validation = validate_lab_transfer_full_preflight(semantic, top5)

    assert validation["passed"] is False
    assert "frozen_source_fingerprint_mismatch" in validation["errors"]


def test_lab_transfer_preflight_fails_closed_on_orphan_frozen_events(tmp_path: Path) -> None:
    semantic, top5 = _write_full_preflight_fixture(tmp_path, include_orphan_event=True)

    result = run_lab_transfer_full_preflight(semantic, top5)
    validation = validate_lab_transfer_full_preflight(semantic, top5)

    domain_coverage = result["gate_evidence"]["domain_coverage"]
    assert result["preflight_status"] == "failed"
    assert result["gates"]["frozen_source_gate"] is False
    assert result["gates"]["domain_decision_coverage_gate"] is False
    assert result["gates"]["no_raw_reselection_gate"] is False
    assert domain_coverage["raw_frozen_event_count"] == 12
    assert domain_coverage["joined_event_count"] == 11
    assert domain_coverage["unmatched_frozen_event_count"] == 1
    assert domain_coverage["silent_drop_count"] == 1
    assert validation["passed"] is False
    assert "frozen_source_coverage_mismatch" in validation["errors"]
    assert "domain_decision_coverage_not_passed" in validation["errors"]


def test_lab_transfer_validator_rejects_missing_forbidden_domain_inventory_rows(tmp_path: Path) -> None:
    semantic, top5 = _write_full_preflight_fixture(tmp_path)
    run_lab_transfer_full_preflight(semantic, top5)
    write_parquet(
        semantic / "audits" / "multidomain_report_only_forbidden_domains_full_v1.parquet",
        [],
        [
            ("landmark_id", "VARCHAR"),
            ("source_event_table", "VARCHAR"),
            ("source_event_id", "VARCHAR"),
            ("domain", "VARCHAR"),
            ("event_available_time", "TIMESTAMP"),
            ("landmark_time", "TIMESTAMP"),
            ("included_in_prompt", "BOOLEAN"),
            ("report_only_reason", "VARCHAR"),
            ("model_facing_feature", "BOOLEAN"),
            ("artifact_kind", "VARCHAR"),
        ],
    )

    validation = validate_lab_transfer_full_preflight(semantic, top5)

    assert validation["passed"] is False
    assert "forbidden_inventory_counts_mismatch" in validation["errors"]
