from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from semantic_read_layer.model_facing import (
    CANONICAL_SOURCE_EVENT_KEY,
    build_medication_atc_model_facing_view_v1,
    normalize_atc_level,
    parse_release_policy,
    validate_consumer_direct_feature_request,
    validate_model_facing_consumer_manifest,
)
from semantic_read_layer.vocab import TrainFrozenVocabProjector
from semantic_read_layer.models import SemanticConcept
from semantic_read_layer.assets.omop_athena import sha256_file
from tests.test_omop_athena_medication_asset_pack_v1 import read_rows, write_parquet


def _write_frozen_inputs(top5_root: Path, rows: list[dict[str, Any]]) -> None:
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
        ("event_payload_json", "VARCHAR"),
        ("included_in_prompt", "BOOLEAN"),
        ("source_rank", "INTEGER"),
        ("provenance_hash", "VARCHAR"),
    ]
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
    event_rows = []
    landmark_rows = []
    seen_landmarks: set[str] = set()
    for index, row in enumerate(rows, start=1):
        landmark_id = str(row.get("landmark_id", f"L{index}"))
        event_rows.append(
            {
                "landmark_id": landmark_id,
                "event_source_table": row.get("source_table", "prescriptions"),
                "event_id": row.get("event_id", f"E{index}"),
                "subject_id": row.get("subject_id", index),
                "hadm_id": row.get("hadm_id", index * 10),
                "stay_id": row.get("stay_id"),
                "event_available_time": row.get("event_available_time", "2150-01-01 00:00:00"),
                "event_original_time_column": row.get("event_original_time_column", "starttime"),
                "source_time_quality": row.get("source_time_quality", "exact"),
                "event_payload_json": json.dumps({"drug": row.get("drug", "DrugA")}),
                "included_in_prompt": row.get("included_in_prompt", True),
                "source_rank": row.get("source_rank", 1),
                "provenance_hash": row.get("provenance_hash", f"prov-{index}"),
            }
        )
        if landmark_id not in seen_landmarks:
            seen_landmarks.add(landmark_id)
            landmark_rows.append(
                {
                    "landmark_id": landmark_id,
                    "subject_id": str(row.get("subject_id", index)),
                    "hadm_id": str(row.get("hadm_id", index * 10)),
                    "stay_id": "",
                    "temporal_split": row.get("split", "train"),
                    "is_evaluation_landmark": True,
                    "benchmark_stratum": "fixture",
                    "landmark_type": "fixture",
                    "landmark_time": row.get("landmark_time", "2150-01-02 00:00:00"),
                    "benchmark_cancer_type": row.get("cancer_type", "lung"),
                    "assignment_basis": "fixture",
                    "assignment_hadm_id": str(row.get("hadm_id", index * 10)),
                    "priority_source": "fixture",
                }
            )
    write_parquet(top5_root / "benchmark_input_events_top5.parquet", event_rows, event_schema)
    write_parquet(top5_root / "top5_landmarks.parquet", landmark_rows, landmark_schema)


def _write_sample_audit(semantic_root: Path, *, mapped: int, total: int) -> None:
    path = semantic_root / "audits" / "read_layer_medication_resolution_audit_sample1000_auto_norm_v1.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"counts": {"mapped_to_atc_count": mapped, "total_rows": total}}))


def _write_asset_pack(root: Path, *, atc_counts: dict[str, int] | None = None) -> None:
    atc_counts = atc_counts or {"R1": 1, "R2": 1}
    derived = root / "derived"
    audits = root / "audits"
    derived.mkdir(parents=True, exist_ok=True)
    audits.mkdir(parents=True, exist_ok=True)
    drug_rows: list[dict[str, object]] = [
        {"normalized_drug_name": "DRUGA", "raw_drug_name_pattern": "DrugA", "rxnorm_rxcui": "R1", "rxnorm_tty": "SCD", "rxnorm_name": "Drug A", "mapping_method": "exact_curated", "confidence": "exact", "review_status": "approved", "asset_source": "fixture", "asset_version": "v1", "license_reference": "fixture", "reproducibility_note": "fixture"},
        {"normalized_drug_name": "DRUGB", "raw_drug_name_pattern": "DrugB", "rxnorm_rxcui": "R2", "rxnorm_tty": "SCD", "rxnorm_name": "Drug B", "mapping_method": "exact_curated", "confidence": "exact", "review_status": "approved", "asset_source": "fixture", "asset_version": "v1", "license_reference": "fixture", "reproducibility_note": "fixture"},
    ]
    write_parquet(
        derived / "auto_accepted_drug_name_to_rxcui_v1.parquet",
        drug_rows,
        [("normalized_drug_name", "VARCHAR"), ("raw_drug_name_pattern", "VARCHAR"), ("rxnorm_rxcui", "VARCHAR"), ("rxnorm_tty", "VARCHAR"), ("rxnorm_name", "VARCHAR"), ("mapping_method", "VARCHAR"), ("confidence", "VARCHAR"), ("review_status", "VARCHAR"), ("asset_source", "VARCHAR"), ("asset_version", "VARCHAR"), ("license_reference", "VARCHAR"), ("reproducibility_note", "VARCHAR")],
    )
    standard_rows: list[dict[str, object]] = [
        {"normalized_drug_name": "DRUGA", "rxnorm_rxcui": "R1", "omop_standard_drug_concept_id": "100", "omop_standard_drug_concept_code": "R1", "omop_standard_drug_concept_name": "Drug A", "omop_standard_drug_vocabulary_id": "RxNorm", "omop_standard_drug_concept_class_id": "Clinical Drug", "candidate_source": "UMLS_RXNORM_NORMALIZED", "candidate_status": "auto_eligible", "has_atc_bridge": True, "provenance_hash": "map-a"},
        {"normalized_drug_name": "DRUGB", "rxnorm_rxcui": "R2", "omop_standard_drug_concept_id": "200", "omop_standard_drug_concept_code": "R2", "omop_standard_drug_concept_name": "Drug B", "omop_standard_drug_vocabulary_id": "RxNorm", "omop_standard_drug_concept_class_id": "Clinical Drug", "candidate_source": "UMLS_RXNORM_NORMALIZED", "candidate_status": "auto_eligible", "has_atc_bridge": True, "provenance_hash": "map-b"},
    ]
    write_parquet(
        derived / "auto_accepted_drug_name_to_standard_drug_v1.parquet",
        standard_rows,
        [("normalized_drug_name", "VARCHAR"), ("rxnorm_rxcui", "VARCHAR"), ("omop_standard_drug_concept_id", "VARCHAR"), ("omop_standard_drug_concept_code", "VARCHAR"), ("omop_standard_drug_concept_name", "VARCHAR"), ("omop_standard_drug_vocabulary_id", "VARCHAR"), ("omop_standard_drug_concept_class_id", "VARCHAR"), ("candidate_source", "VARCHAR"), ("candidate_status", "VARCHAR"), ("has_atc_bridge", "BOOLEAN"), ("provenance_hash", "VARCHAR")],
    )
    atc_rows: list[dict[str, object]] = []
    for rxcui, count in atc_counts.items():
        for i in range(count):
            level = "ATC_L3" if i % 2 == 0 else "ATC_L4"
            atc_rows.append({"rxnorm_rxcui": rxcui, "atc_code": f"A{i:03d}" if rxcui == "R1" else f"B{i:03d}", "atc_name": f"ATC {rxcui} {i}", "atc_level": level, "bridge_source": "fixture", "bridge_version": "v1", "selection_policy": "sort_by_atc_level_code_name_choose_first", "asset_source": "fixture", "asset_version": "v1", "license_reference": "fixture", "reproducibility_note": "fixture"})
    write_parquet(
        derived / "rxcui_to_atc_auto_norm_v1.parquet",
        atc_rows,
        [("rxnorm_rxcui", "VARCHAR"), ("atc_code", "VARCHAR"), ("atc_name", "VARCHAR"), ("atc_level", "VARCHAR"), ("bridge_source", "VARCHAR"), ("bridge_version", "VARCHAR"), ("selection_policy", "VARCHAR"), ("asset_source", "VARCHAR"), ("asset_version", "VARCHAR"), ("license_reference", "VARCHAR"), ("reproducibility_note", "VARCHAR")],
    )
    validation = {"all_passed": True, "asset_license_gate": True, "rxnorm_present": True, "required_rows_available_gate": True, "errors": []}
    (audits / "license_validation.json").write_text(json.dumps(validation))
    registry = {
        "asset_pack": "medication_auto_normalization_asset_pack_v1",
        "assets": {
            "curated_drug_name_to_rxcui": {"path": str(derived / "auto_accepted_drug_name_to_rxcui_v1.parquet"), "sha256": sha256_file(derived / "auto_accepted_drug_name_to_rxcui_v1.parquet")},
            "rxcui_to_atc": {"path": str(derived / "rxcui_to_atc_auto_norm_v1.parquet"), "sha256": sha256_file(derived / "rxcui_to_atc_auto_norm_v1.parquet")},
        },
    }
    (root / "asset_registry.json").write_text(json.dumps(registry))


def _run_builder(tmp_path: Path, rows: list[dict[str, Any]], *, sample_mapped: int = 100, sample_total: int = 100, atc_counts: dict[str, int] | None = None, promote: bool = True, release_policy: str | None = None) -> tuple[Path, Path, dict[str, object]]:
    top5 = tmp_path / "top5"
    semantic = tmp_path / "semantic"
    asset = semantic / "runtime" / "assets" / "medication_auto_normalization_asset_pack_v1"
    _write_frozen_inputs(top5, rows)
    _write_sample_audit(semantic, mapped=sample_mapped, total=sample_total)
    _write_asset_pack(asset, atc_counts=atc_counts)
    result = build_medication_atc_model_facing_view_v1(
        top5_root=top5,
        semantic_root=semantic,
        asset_pack_dir=asset,
        staging_dir=semantic / "staging",
        release_policy=release_policy,
        promote_if_all_gates_pass=promote,
        coverage_thresholds="global=0.50,split=0.40,source_table=0.30,cancer_type=0.30,sample1000=0.50",
    )
    return top5, semantic, result


def test_train_vocab_projector_unknown_buckets_and_level_aliases() -> None:
    train = SemanticConcept(landmark_id="L1", source_event_id="E1", source_event_table="prescriptions", original_code="DrugA", original_code_system="DRUG_NAME", normalized_code="DRUGA", rxnorm_rxcui="R1", concept_system="ATC", concept_code="A001", concept_name="A", concept_level="L3", mapping_asset_name="fixture", mapping_asset_version="v1", mapping_asset_sha256="sha", source_provenance_hash="p1", concept_provenance_hash="c1", mapping_status="mapped", medication_event_semantics="order_or_prescription_visible_before_landmark", split="train")
    unseen = SemanticConcept(landmark_id="L2", source_event_id="E2", source_event_table="prescriptions", original_code="DrugB", original_code_system="DRUG_NAME", normalized_code="DRUGB", rxnorm_rxcui="R2", concept_system="ATC", concept_code="B001", concept_name="B", concept_level="ATC_L4", mapping_asset_name="fixture", mapping_asset_version="v1", mapping_asset_sha256="sha", source_provenance_hash="p2", concept_provenance_hash="c2", mapping_status="mapped", medication_event_semantics="order_or_prescription_visible_before_landmark", split="test")
    projector = TrainFrozenVocabProjector.build([train])
    assert projector.project(train).vocab_token == "ATC_L3:A001"
    assert projector.project(unseen).vocab_token == "UNK_ATC_L4"
    assert "ATC_L4:B001" not in projector.token_to_id
    assert normalize_atc_level("L4") == "ATC_L4"


def test_all_gates_pass_promotes_and_unknown_buckets_consumer_contract(tmp_path: Path) -> None:
    rows: list[dict[str, Any]] = [
        {"landmark_id": "L1", "event_id": "E1", "drug": "DrugA", "split": "train", "source_table": "prescriptions", "provenance_hash": "p1"},
        {"landmark_id": "L2", "event_id": "E2", "drug": "DrugA", "split": "validation", "source_table": "pharmacy", "provenance_hash": "p2"},
        {"landmark_id": "L3", "event_id": "E3", "drug": "DrugB", "split": "test", "source_table": "prescriptions", "provenance_hash": "p3"},
    ]
    _, semantic, result = _run_builder(tmp_path, rows)
    manifest = json.loads((semantic / "semantic_concepts_manifest.json").read_text())
    assert result["all_passed"] is True
    assert manifest["all_passed"] is True
    official = semantic / "concept_tables" / "landmark_medication_atc_concepts.parquet"
    assert official.exists()
    official_rows = read_rows(official)
    assert {row["concept_system"] for row in official_rows} == {"ATC"}
    assert all(row["model_facing_feature"] is True for row in official_rows)
    test_rows = [row for row in official_rows if row["split"] == "test"]
    assert test_rows and {row["vocab_token"] for row in test_rows} == {"UNK_ATC_L3"}
    assert validate_consumer_direct_feature_request(manifest, ["vocab_id", "vocab_token"])["accepted"] is True
    denied = validate_consumer_direct_feature_request(manifest, ["vocab_id", "concept_code", "split", "landmark_id"])
    assert denied["accepted"] is False
    assert {"concept_code", "split", "landmark_id"}.issubset(set(denied["denied_columns"]))
    assert manifest["column_taxonomy"]["model_feature_value_columns"] == ["vocab_id", "vocab_token"]
    full_contract = validate_model_facing_consumer_manifest(semantic / "semantic_concepts_manifest.json", ["vocab_id", "vocab_token"])
    assert full_contract["accepted"] is True
    assert manifest["consumer_contract"]["unclassified_columns"] == []
    bad_manifest = json.loads(json.dumps(manifest))
    model_artifact = next(iter(bad_manifest["artifact_catalog"]["model_facing_feature"].values()))
    model_artifact["artifact_kind"] = "staging"
    model_artifact["path"] = str(semantic / "concept_tables" / "wrong.parquet")
    rejected_contract = validate_model_facing_consumer_manifest(bad_manifest, ["vocab_id"])
    assert rejected_contract["accepted"] is False
    assert "official_model_facing_artifact_kind_invalid" in rejected_contract["errors"]
    assert "official_model_facing_table_path_mismatch" in rejected_contract["errors"]
    missing_path_manifest = json.loads(json.dumps(manifest))
    missing_path_manifest.pop("official_model_facing_table", None)
    missing_path_contract = validate_model_facing_consumer_manifest(missing_path_manifest, ["vocab_id"])
    assert missing_path_contract["accepted"] is False
    assert "official_model_facing_table_missing" in missing_path_contract["errors"]
    missing_sha_manifest = json.loads(json.dumps(manifest))
    next(iter(missing_sha_manifest["artifact_catalog"]["model_facing_feature"].values())).pop("sha256", None)
    missing_sha_contract = validate_model_facing_consumer_manifest(missing_sha_manifest, ["vocab_id"])
    assert missing_sha_contract["accepted"] is False
    assert "official_model_facing_table_checksum_missing" in missing_sha_contract["errors"]


def test_coverage_fails_no_promotion_and_counts_source_events_not_rows(tmp_path: Path) -> None:
    rows: list[dict[str, Any]] = [
        {"landmark_id": "L1", "event_id": "E1", "drug": "DrugA", "split": "train", "provenance_hash": "p1"},
        {"landmark_id": "L2", "event_id": "E2", "drug": "Unknown", "split": "train", "provenance_hash": "p2"},
        {"landmark_id": "L3", "event_id": "E3", "drug": "Unknown", "split": "validation", "provenance_hash": "p3"},
    ]
    _, semantic, result = _run_builder(tmp_path, rows, sample_mapped=1, sample_total=3, atc_counts={"R1": 5, "R2": 1})
    manifest = json.loads((semantic / "semantic_concepts_manifest.json").read_text())
    coverage = json.loads((semantic / "audits" / "medication_atc_model_facing_coverage_gate_v1.json").read_text())
    assert result["promoted"] is False
    assert manifest["all_passed"] is False
    assert not (semantic / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()
    assert coverage["global"]["eligible_source_event_count"] == 3
    assert coverage["global"]["mapped_source_event_count"] == 1
    assert coverage["global"]["emitted_concept_row_count"] == 5
    assert coverage["global"]["mapping_rate"] == 1 / 3


def test_duplicate_canonical_source_event_is_counted_and_emitted_once(tmp_path: Path) -> None:
    rows: list[dict[str, Any]] = [
        {"landmark_id": "L1", "event_id": "E1", "drug": "DrugA", "split": "train", "source_table": "prescriptions", "provenance_hash": "same"},
        {"landmark_id": "L1", "event_id": "E1", "drug": "DrugA", "split": "train", "source_table": "prescriptions", "provenance_hash": "same", "source_rank": 2},
    ]
    _, semantic, result = _run_builder(tmp_path, rows)
    coverage = json.loads((semantic / "audits" / "medication_atc_model_facing_coverage_gate_v1.json").read_text())
    assert result["promoted"] is True
    assert coverage["global"]["eligible_source_event_count"] == 1
    assert coverage["global"]["mapped_source_event_count"] == 1
    official_rows = read_rows(semantic / "concept_tables" / "landmark_medication_atc_concepts.parquet")
    assert len(official_rows) == 1


def test_canonical_key_includes_source_table_and_missing_provenance_blocks_promotion(tmp_path: Path) -> None:
    collision_rows: list[dict[str, Any]] = [
        {"landmark_id": "L1", "event_id": "E1", "drug": "DrugA", "split": "train", "source_table": "prescriptions", "provenance_hash": "same"},
        {"landmark_id": "L1", "event_id": "E1", "drug": "DrugA", "split": "train", "source_table": "pharmacy", "provenance_hash": "same"},
    ]
    _, semantic, _ = _run_builder(tmp_path / "collision", collision_rows)
    coverage = json.loads((semantic / "audits" / "medication_atc_model_facing_coverage_gate_v1.json").read_text())
    assert coverage["canonical_source_event_key_columns"] == CANONICAL_SOURCE_EVENT_KEY
    assert coverage["global"]["eligible_source_event_count"] == 2

    missing_prov_rows: list[dict[str, Any]] = [
        {"landmark_id": "L1", "event_id": "E1", "drug": "DrugA", "split": "train", "source_table": "prescriptions", "provenance_hash": None},
        {"landmark_id": "L2", "event_id": "E2", "drug": "DrugA", "split": "validation", "source_table": "pharmacy", "provenance_hash": "p2"},
    ]
    _, semantic2, result2 = _run_builder(tmp_path / "missing", missing_prov_rows)
    join_audit = json.loads((semantic2 / "audits" / "medication_atc_model_facing_frozen_join_audit_v1.json").read_text())
    assert result2["promoted"] is False
    assert join_audit["missing_source_provenance_hash_count"] == 1
    assert not (semantic2 / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()


def test_one_to_many_bounds_fail_with_review_queue(tmp_path: Path) -> None:
    rows: list[dict[str, Any]] = [
        {"landmark_id": "L1", "event_id": "E1", "drug": "DrugA", "split": "train", "provenance_hash": "p1"},
        {"landmark_id": "L2", "event_id": "E2", "drug": "DrugA", "split": "validation", "provenance_hash": "p2"},
    ]
    _, semantic, result = _run_builder(tmp_path, rows, atc_counts={"R1": 26, "R2": 1})
    manifest = json.loads((semantic / "semantic_concepts_manifest.json").read_text())
    assert result["promoted"] is False
    assert manifest["gates"]["one_to_many_gate"] is False
    assert not (semantic / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()
    assert validate_model_facing_consumer_manifest(semantic / "semantic_concepts_manifest.json", ["vocab_id"])["accepted"] is False
    assert (semantic / "audits" / "medication_atc_model_facing_high_multiplicity_review_queue_v1.parquet").exists()
    audit_rows = read_rows(semantic / "audits" / "medication_atc_model_facing_one_to_many_audit_v1.parquet")
    assert max(int(str(row["distinct_atc_count"])) for row in audit_rows) == 26
    assert {row["source_event_id"] for row in audit_rows} == {"E1", "E2"}
    assert {row["audit_granularity"] for row in audit_rows} == {"canonical_source_event_one_to_many_audit"}


def test_release_policy_cap4_selects_deterministically_and_promotes(tmp_path: Path) -> None:
    rows: list[dict[str, Any]] = [
        {"landmark_id": "L1", "event_id": "E1", "drug": "DrugB", "split": "train", "source_table": "prescriptions", "provenance_hash": "p1"},
        {"landmark_id": "L2", "event_id": "E2", "drug": "DrugB", "split": "validation", "source_table": "pharmacy", "provenance_hash": "p2"},
        {"landmark_id": "L3", "event_id": "E3", "drug": "DrugA", "split": "test", "source_table": "prescriptions", "provenance_hash": "p3"},
    ]
    _, semantic, result = _run_builder(tmp_path, rows, atc_counts={"R1": 1, "R2": 6}, release_policy="l3_l4_cap4")
    manifest = json.loads((semantic / "semantic_concepts_manifest.json").read_text())
    assert result["promoted"] is True
    assert manifest["all_passed"] is True
    assert manifest["release_policy"]["selected_policy"] == "l3_l4_cap4"
    assert manifest["gates"]["release_policy_config_gate"] is True
    assert manifest["gates"]["selected_vs_dropped_audit_gate"] is True
    assert manifest["gates"]["top_offender_review_gate"] is True
    assert manifest["gates"]["post_promotion_checksum_reread_gate"] is True
    assert (semantic / "config" / "medication_atc_model_facing_policy_v1.yaml").exists()
    assert (semantic / "decisions" / "medication_atc_release_policy_v1_decision.json").exists()
    summary = json.loads((semantic / "audits" / "medication_atc_selected_vs_dropped_cap4_summary_v1.json").read_text())
    assert summary["total_dropped_by_cap"] > 0
    assert summary["event_weighted_candidate_retention_rate"] < 1.0
    release_manifest_gate = json.loads((semantic / "audits" / "medication_atc_release_policy_manifest_gate_v1.json").read_text())
    assert release_manifest_gate["passed"] is True
    assert release_manifest_gate["selected_policy"] == "l3_l4_cap4"
    official_rows = read_rows(semantic / "concept_tables" / "landmark_medication_atc_concepts.parquet")
    assert {row["one_to_many_policy"] for row in official_rows} == {"l3_l4_cap4"}
    by_event: dict[str, list[str]] = {}
    for row in official_rows:
        source_event_id = str(row["source_event_id"])
        concept_code = str(row["concept_code"])
        by_event.setdefault(source_event_id, []).append(concept_code)
    assert max(len(codes) for codes in by_event.values()) <= 4
    # L3 ranks ahead of L4, then code/name are stable deterministic tie-breakers.
    assert by_event["E1"] == ["B000", "B002", "B004", "B001"]


def test_release_policy_rejects_unsupported_policy() -> None:
    assert parse_release_policy("l3_l4_cap4").enabled is True
    try:
        parse_release_policy("l3_l4_cap8")
    except ValueError as exc:
        assert "unsupported medication ATC release policy" in str(exc)
    else:
        raise AssertionError("unsupported release policy should fail closed")


def test_release_policy_without_promotion_flag_keeps_official_absent(tmp_path: Path) -> None:
    rows: list[dict[str, Any]] = [
        {"landmark_id": "L1", "event_id": "E1", "drug": "DrugB", "split": "train", "source_table": "prescriptions", "provenance_hash": "p1"},
        {"landmark_id": "L2", "event_id": "E2", "drug": "DrugB", "split": "validation", "source_table": "pharmacy", "provenance_hash": "p2"},
    ]
    _, semantic, result = _run_builder(tmp_path, rows, atc_counts={"R1": 1, "R2": 6}, promote=False, release_policy="l3_l4_cap4")
    manifest = json.loads((semantic / "semantic_concepts_manifest.json").read_text())
    assert result["promoted"] is False
    assert manifest["all_passed"] is False
    assert manifest["promotion"]["reason"] == "promotion_flag_not_set"
    assert not (semantic / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()
    assert (semantic / "staging" / "landmark_medication_atc_concepts_candidate_v1.parquet").exists()
