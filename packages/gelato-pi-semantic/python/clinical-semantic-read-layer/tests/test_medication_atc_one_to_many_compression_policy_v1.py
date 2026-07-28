from __future__ import annotations

import csv
import json
from pathlib import Path

import pytest

from scripts.simulate_medication_atc_one_to_many_policies_v1 import main as simulation_cli_main
from semantic_read_layer.one_to_many_policy import (
    parse_policies,
    simulate_medication_atc_one_to_many_policies_v1,
)
from tests.test_medication_atc_model_facing_view_v1 import (
    _write_asset_pack,
    _write_frozen_inputs,
    _write_sample_audit,
)
from tests.test_omop_athena_medication_asset_pack_v1 import read_rows


def _fixture_roots(tmp_path: Path) -> tuple[Path, Path, Path]:
    top5 = tmp_path / "top5"
    semantic = tmp_path / "semantic"
    asset = semantic / "runtime" / "assets" / "medication_auto_normalization_asset_pack_v1"
    _write_frozen_inputs(
        top5,
        [
            {"landmark_id": "L1", "event_id": "E1", "drug": "DrugA", "split": "train", "source_table": "prescriptions", "provenance_hash": "p1", "cancer_type": "lung"},
            {"landmark_id": "L2", "event_id": "E2", "drug": "DrugA", "split": "validation", "source_table": "pharmacy", "provenance_hash": "p2", "cancer_type": "breast"},
            {"landmark_id": "L3", "event_id": "E3", "drug": "DrugB", "split": "train", "source_table": "prescriptions", "provenance_hash": "p3", "cancer_type": "lung"},
            {"landmark_id": "L4", "event_id": "E4", "drug": "DrugB", "split": "validation", "source_table": "pharmacy", "provenance_hash": "p4", "cancer_type": "breast"},
            {"landmark_id": "L5", "event_id": "E5", "drug": "DrugB", "split": "test", "source_table": "prescriptions", "provenance_hash": "p5", "cancer_type": "colon"},
            {"landmark_id": "L6", "event_id": "E6", "drug": "Unknown", "split": "test", "source_table": "pharmacy", "provenance_hash": "p6", "cancer_type": "colon"},
        ],
    )
    _write_sample_audit(semantic, mapped=4, total=6)
    _write_asset_pack(asset, atc_counts={"R1": 1, "R2": 30})
    return top5, semantic, asset


def _run_simulation(tmp_path: Path) -> tuple[Path, Path, dict[str, object]]:
    top5, semantic, asset = _fixture_roots(tmp_path)
    result = simulate_medication_atc_one_to_many_policies_v1(
        top5_root=top5,
        semantic_root=semantic,
        asset_pack_dir=asset,
        policies="l3_only,l4_only,l3_l4_cap4,l3_l4_cap6,l3_l4_cap8,l3_l4_cap12",
        threads=1,
    )
    return semantic, asset, result


def test_policy_parser_accepts_required_policies_and_rejects_invalid() -> None:
    policies = parse_policies("l3_only,l4_only,l3_l4_cap4,l3_l4_cap6,l3_l4_cap8,l3_l4_cap12")
    assert [policy.policy_id for policy in policies] == [
        "l3_only",
        "l4_only",
        "l3_l4_cap4",
        "l3_l4_cap6",
        "l3_l4_cap8",
        "l3_l4_cap12",
    ]
    assert policies[2].cap == 4
    assert "atc_code" in policies[2].deterministic_order_key
    with pytest.raises(ValueError):
        parse_policies("l3_l4_cap5")


def test_simulation_outputs_are_audit_only_and_never_write_official_table(tmp_path: Path) -> None:
    semantic, _, result = _run_simulation(tmp_path)
    audits = semantic / "audits"
    decisions = semantic / "decisions"
    assert result["official_model_facing_table_absent"] is True
    assert not (semantic / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()
    assert (decisions / "medication_atc_model_facing_view_v1_delivery_status.json").exists()
    assert (audits / "medication_atc_one_to_many_expansion_summary_v1.json").exists()
    assert (audits / "medication_atc_one_to_many_top_offenders_v1.parquet").exists()
    assert (audits / "medication_atc_one_to_many_top_offenders_v1.csv").exists()
    assert (audits / "medication_atc_policy_simulation_summary.csv").exists()
    assert (audits / "medication_atc_policy_feasibility_report_v1.json").exists()

    delivery = json.loads((decisions / "medication_atc_model_facing_view_v1_delivery_status.json").read_text())
    assert delivery["release_status"] == "blocked"
    assert delivery["official_model_facing_table_emitted"] is False
    assert delivery["blocking_gate"] == "one_to_many_gate"

    top_offenders = read_rows(audits / "medication_atc_one_to_many_top_offenders_v1.parquet")
    assert top_offenders[0]["normalized_drug_name"] == "DRUGB"
    assert int(str(top_offenders[0]["candidate_atc_count"])) == 30
    assert top_offenders[0]["model_facing_feature"] is False
    assert top_offenders[0]["readiness_eligible"] is False

    feasibility = json.loads((audits / "medication_atc_policy_feasibility_report_v1.json").read_text())
    option_d = feasibility["options"]["option_d_canonical_by_rxnorm_omop_and_atc_level"]
    option_e = feasibility["options"]["option_e_landmark_level_set_aggregation"]
    assert option_d["model_facing_feature"] is False
    assert option_d["readiness_eligible"] is False
    assert option_d["release_recommendation"] == "blocked_requires_separate_release_prd"
    assert option_e["model_facing_feature"] is False
    assert option_e["readiness_eligible"] is False
    assert option_e["contract_change_required"] is True
    assert option_e["semantic_quality_checks"]["contract_change_required"] is True
    assert option_e["release_recommendation"] == "blocked_requires_separate_release_prd"


def test_policy_metrics_caps_levels_unknown_buckets_and_semantic_quality(tmp_path: Path) -> None:
    semantic, _, _ = _run_simulation(tmp_path)
    audits = semantic / "audits"
    l3 = json.loads((audits / "medication_atc_policy_simulation_l3_only.json").read_text())
    l4 = json.loads((audits / "medication_atc_policy_simulation_l4_only.json").read_text())
    cap4 = json.loads((audits / "medication_atc_policy_simulation_l3_l4_cap4.json").read_text())

    assert l3["allowed_levels"] == ["ATC_L3"]
    assert l4["allowed_levels"] == ["ATC_L4"]
    assert cap4["max_atc_per_source_event"] <= 4
    assert cap4["one_to_many_gate_would_pass"] is True
    assert cap4["model_facing_feature"] is False
    assert cap4["artifact_kind"] == "audit_only_policy_simulation"
    assert cap4["readiness_eligible"] is False
    assert cap4["release_recommendation"] != "consider_separate_model_facing_prd"
    assert cap4["semantic_quality_checks"]["deterministic_tie_break_documented"] is True
    assert cap4["semantic_quality_checks"]["clinical_semantic_loss_warning"] is True
    assert cap4["semantic_quality_checks"]["contract_change_required"] is False
    assert "top_offender_reduction_rate" in cap4["semantic_quality_checks"]
    assert "atc_level_distribution_shift" in cap4["semantic_quality_checks"]
    assert "unique_atc_retention_rate_vs_emit_all" in cap4["semantic_quality_checks"]
    assert "combo_drug_retention_or_block_rate" in cap4["semantic_quality_checks"]
    assert "high_multiplicity_reason_coverage_rate" in cap4["semantic_quality_checks"]
    assert cap4["unknown_bucket_rate_test"] >= 0.0
    assert cap4["coverage_by_split"]
    assert cap4["coverage_by_source_table"]
    assert cap4["coverage_by_cancer_type"]


def test_summary_csv_includes_semantic_quality_columns_and_cli_runs(tmp_path: Path) -> None:
    top5, semantic, asset = _fixture_roots(tmp_path)
    assert (
        simulation_cli_main(
            [
                "--semantic-root",
                str(semantic),
                "--top5-root",
                str(top5),
                "--asset-pack-dir",
                str(asset),
                "--mode",
                "audit-only",
                "--policies",
                "l3_only,l3_l4_cap4",
                "--threads",
                "1",
            ]
        )
        == 0
    )
    summary_path = semantic / "audits" / "medication_atc_policy_simulation_summary.csv"
    rows = list(csv.DictReader(summary_path.open()))
    assert {row["policy_id"] for row in rows} == {"l3_only", "l3_l4_cap4"}
    assert "top_offender_reduction_rate" in rows[0]
    assert "unique_atc_retention_rate_vs_emit_all" in rows[0]
    assert "clinical_semantic_loss_warning" in rows[0]
    assert "contract_change_required" in rows[0]
    assert "deterministic_tie_break_documented" in rows[0]
    assert not (semantic / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()
