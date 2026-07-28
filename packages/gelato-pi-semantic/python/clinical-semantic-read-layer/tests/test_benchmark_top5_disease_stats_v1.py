import csv
import importlib.util
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "analyze_benchmark_top5_disease_stats_v1.py"
SPEC = importlib.util.spec_from_file_location("analyze_benchmark_top5_disease_stats_v1", SCRIPT)
assert SPEC and SPEC.loader
analyzer = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = analyzer
SPEC.loader.exec_module(analyzer)


def require_duckdb():
    return pytest.importorskip("duckdb")


def write_csv(path: Path, rows: list[dict[str, object]], fields: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)


def read_csv(path: Path) -> list[dict[str, str]]:
    with path.open(newline="") as f:
        return list(csv.DictReader(f))


def read_json(path: Path):
    return json.loads(path.read_text())


FIELDS = [
    "subset_name",
    "schema_version",
    "subject_id",
    "hadm_id",
    "landmark_id",
    "landmark_time",
    "original_split",
    "benchmark_cancer_type",
    "is_evaluation_landmark",
    "benchmark_stratum",
    "admission_count_subject_global",
    "current_admission_index_at_t",
    "past_admission_count_at_t",
    "days_since_first_observed_event_at_t",
    "days_since_first_cancer_evidence_at_t",
    "num_input_events_before_t",
    "num_prior_admissions_before_t",
    "history_days_before_t",
    "num_prior_medication_events_before_t",
    "num_prior_procedure_events_before_t",
    "num_prior_diagnostic_events_before_t",
    "history_length_bin",
    "metastatic_flag_global",
    "metastatic_known_by_t",
    "icu_exposed_global",
    "icu_status_at_or_before_t",
    "hematologic_flag",
    "solid_tumor_flag",
    "assignment_basis",
    "multiple_primary_flag",
    "metastatic_unknown_primary_flag",
    "unknown_unmapped_code_flag",
    "taxonomy_clean_flag",
    "label_family",
    "action_family_available_flag",
    "future_event_exclusion_pass",
    "prompt_v2_leakage_pass",
    "label_v2_audit_pass",
    "subject_split_leakage_pass",
]


def make_fixture(tmp_path: Path) -> Path:
    root = tmp_path / "derived"
    rows = [
        {
            "subject_id": "s1",
            "hadm_id": "h1",
            "landmark_id": "l1",
            "original_split": "train",
            "benchmark_cancer_type": "lung",
            "days_since_first_cancer_evidence_at_t": 10,
            "num_input_events_before_t": 4,
            "history_days_before_t": 1,
            "num_prior_medication_events_before_t": 1,
            "num_prior_procedure_events_before_t": 0,
            "num_prior_diagnostic_events_before_t": 2,
            "history_length_bin": "short",
            "metastatic_flag_global": "true",
            "metastatic_known_by_t": "true",
            "icu_exposed_global": "false",
            "icu_status_at_or_before_t": "false",
            "hematologic_flag": "false",
            "solid_tumor_flag": "true",
            "multiple_primary_flag": "false",
            "metastatic_unknown_primary_flag": "false",
            "unknown_unmapped_code_flag": "false",
            "taxonomy_clean_flag": "true",
        },
        {
            "subject_id": "s1",
            "hadm_id": "h1",
            "landmark_id": "l2",
            "original_split": "train",
            "benchmark_cancer_type": "lung",
            "days_since_first_cancer_evidence_at_t": 20,
            "num_input_events_before_t": 8,
            "history_days_before_t": 3,
            "num_prior_medication_events_before_t": 2,
            "num_prior_procedure_events_before_t": 1,
            "num_prior_diagnostic_events_before_t": 1,
            "history_length_bin": "medium",
            "metastatic_flag_global": "true",
            "metastatic_known_by_t": "false",
            "icu_exposed_global": "false",
            "icu_status_at_or_before_t": "true",
            "hematologic_flag": "false",
            "solid_tumor_flag": "true",
            "multiple_primary_flag": "false",
            "metastatic_unknown_primary_flag": "false",
            "unknown_unmapped_code_flag": "false",
            "taxonomy_clean_flag": "true",
        },
        {
            "subject_id": "s2",
            "hadm_id": "h2",
            "landmark_id": "l3",
            "original_split": "train",
            "benchmark_cancer_type": "lung",
            "days_since_first_cancer_evidence_at_t": 30,
            "num_input_events_before_t": 12,
            "history_days_before_t": 5,
            "num_prior_medication_events_before_t": 3,
            "num_prior_procedure_events_before_t": 0,
            "num_prior_diagnostic_events_before_t": 0,
            "history_length_bin": "long",
            "metastatic_flag_global": "false",
            "metastatic_known_by_t": "false",
            "icu_exposed_global": "true",
            "icu_status_at_or_before_t": "true",
            "hematologic_flag": "false",
            "solid_tumor_flag": "true",
            "multiple_primary_flag": "true",
            "metastatic_unknown_primary_flag": "false",
            "unknown_unmapped_code_flag": "true",
            "taxonomy_clean_flag": "false",
        },
        {
            "subject_id": "s3",
            "hadm_id": "h3",
            "landmark_id": "l4",
            "original_split": "validation",
            "benchmark_cancer_type": "lymphoma",
            "days_since_first_cancer_evidence_at_t": 5,
            "num_input_events_before_t": 6,
            "history_days_before_t": 2,
            "num_prior_medication_events_before_t": 0,
            "num_prior_procedure_events_before_t": 0,
            "num_prior_diagnostic_events_before_t": 1,
            "history_length_bin": "medium",
            "metastatic_flag_global": "false",
            "metastatic_known_by_t": "false",
            "icu_exposed_global": "true",
            "icu_status_at_or_before_t": "false",
            "hematologic_flag": "true",
            "solid_tumor_flag": "false",
            "multiple_primary_flag": "false",
            "metastatic_unknown_primary_flag": "false",
            "unknown_unmapped_code_flag": "false",
            "taxonomy_clean_flag": "true",
        },
    ]
    normalized = []
    for i, row in enumerate(rows):
        base: dict[str, object] = {field: "" for field in FIELDS}
        base.update(
            {
                "subset_name": "top5_main_all",
                "schema_version": "benchmark_top5_derived_splits_v1",
                "landmark_time": f"2200-01-0{i + 1} 00:00:00",
                "is_evaluation_landmark": "true",
                "benchmark_stratum": "inpatient_core",
                "admission_count_subject_global": 1,
                "current_admission_index_at_t": 1,
                "past_admission_count_at_t": 0,
                "days_since_first_observed_event_at_t": 1,
                "num_prior_admissions_before_t": 0,
                "assignment_basis": "fixture",
                "label_family": "all",
                "action_family_available_flag": "true",
                "future_event_exclusion_pass": "true",
                "prompt_v2_leakage_pass": "true",
                "label_v2_audit_pass": "true",
                "subject_split_leakage_pass": "true",
            }
        )
        base.update(row)
        normalized.append(base)
    write_csv(root / "derived_splits" / "top5_main_all_manifest.csv", normalized, FIELDS)
    write_csv(
        root / "derived_splits" / "audits" / "split_counts_by_cancer_and_split.csv",
        [
            {"benchmark_cancer_type": "lung", "original_split": "train", "subjects": 2, "landmarks": 3},
            {"benchmark_cancer_type": "lymphoma", "original_split": "validation", "subjects": 1, "landmarks": 1},
        ],
        ["benchmark_cancer_type", "original_split", "subjects", "landmarks"],
    )
    write_csv(
        root / "derived_splits" / "audits" / "split_counts_by_label_family.csv",
        [
            {"label_family": "diagnostic_monitoring", "original_split": "train", "label_rows": 6, "landmarks": 3, "subjects": 2},
            {"label_family": "diagnostic_monitoring", "original_split": "validation", "label_rows": 2, "landmarks": 1, "subjects": 1},
        ],
        ["label_family", "original_split", "label_rows", "landmarks", "subjects"],
    )
    (root / "top5_derived_splits_manifest.json").write_text(json.dumps({"all_passed": True}) + "\n")
    return root


def run_analyzer(root: Path, out: Path, tmp_path: Path, *extra: str) -> int:
    require_duckdb()
    return analyzer.run(
        [
            "--derived-splits-root",
            str(root),
            "--output-dir",
            str(out),
            "--duckdb-temp-dir",
            str(tmp_path / "duckdb_tmp"),
            "--threads",
            "1",
            "--overwrite",
            *extra,
        ]
    )


def test_disease_stats_outputs_tables_report_manifest_and_exact_values(tmp_path: Path):
    pytest.importorskip("matplotlib")
    root = make_fixture(tmp_path)
    out = tmp_path / "analysis"
    assert run_analyzer(root, out, tmp_path) == 0

    manifest = read_json(out / "disease_stats_manifest.json")
    assert manifest["all_passed"] is True
    assert manifest["protected_input_unchanged"] is True
    assert set(manifest["tables"]) == set(analyzer.REQUIRED_TABLES)
    assert set(manifest["figures"]) == set(analyzer.FIGURE_FILES)
    assert (out / "disease_stats_report.md").exists()

    split = read_csv(out / "tables" / "cancer_split_counts.csv")
    lung = next(row for row in split if row["benchmark_cancer_type"] == "lung" and row["original_split"] == "train")
    assert lung["subjects"] == "2"
    assert lung["admissions"] == "2"
    assert lung["landmarks"] == "3"

    severity = read_csv(out / "tables" / "severity_by_cancer.csv")
    lung_sev = next(row for row in severity if row["benchmark_cancer_type"] == "lung")
    assert float(lung_sev["metastatic_subject_rate"]) == pytest.approx(0.5)
    assert float(lung_sev["icu_exposed_subject_rate"]) == pytest.approx(0.5)
    assert float(lung_sev["metastatic_known_by_t_landmark_rate"]) == pytest.approx(1 / 3, abs=1e-6)
    assert float(lung_sev["icu_status_at_or_before_t_landmark_rate"]) == pytest.approx(2 / 3, abs=1e-6)
    assert all(not key.endswith("_rate") or key.endswith("_subject_rate") or key.endswith("_landmark_rate") for key in lung_sev)

    history = read_csv(out / "tables" / "history_by_cancer.csv")
    lung_hist = next(row for row in history if row["benchmark_cancer_type"] == "lung")
    assert float(lung_hist["history_days_median"]) == pytest.approx(3.0)
    assert float(lung_hist["history_days_q1"]) == pytest.approx(2.0)
    assert float(lung_hist["history_days_q3"]) == pytest.approx(4.0)

    burden = read_csv(out / "tables" / "input_event_burden_by_cancer.csv")
    lung_burden = next(row for row in burden if row["benchmark_cancer_type"] == "lung")
    assert float(lung_burden["input_events_median"]) == pytest.approx(8.0)
    assert float(lung_burden["input_events_q1"]) == pytest.approx(6.0)
    assert float(lung_burden["input_events_q3"]) == pytest.approx(10.0)

    cross = read_csv(out / "tables" / "audit_crosschecks.csv")
    assert {row["subjects_delta"] for row in cross} == {"0"}
    assert {row["landmarks_delta"] for row in cross} == {"0"}


def test_disease_stats_refuses_protected_output_and_temp_dirs(tmp_path: Path):
    root = make_fixture(tmp_path)
    with pytest.raises(ValueError):
        analyzer.prepare_paths(
            analyzer.parse_args(
                [
                    "--derived-splits-root",
                    str(root),
                    "--output-dir",
                    str(root / "nested"),
                    "--duckdb-temp-dir",
                    str(tmp_path / "duckdb_tmp"),
                ]
            )
        )
    with pytest.raises(ValueError):
        analyzer.prepare_paths(
            analyzer.parse_args(
                [
                    "--derived-splits-root",
                    str(root),
                    "--output-dir",
                    str(tmp_path / "out"),
                    "--duckdb-temp-dir",
                    str(root / "tmp"),
                ]
            )
        )


def test_disease_stats_missing_required_input_fails_closed(tmp_path: Path):
    root = tmp_path / "derived"
    (root / "derived_splits").mkdir(parents=True)
    with pytest.raises(FileNotFoundError):
        analyzer.prepare_paths(
            analyzer.parse_args(
                [
                    "--derived-splits-root",
                    str(root),
                    "--output-dir",
                    str(tmp_path / "out"),
                ]
            )
        )


def test_disease_stats_skip_plots_table_only(tmp_path: Path):
    root = make_fixture(tmp_path)
    out = tmp_path / "analysis"
    assert run_analyzer(root, out, tmp_path, "--skip-plots") == 0
    manifest = read_json(out / "disease_stats_manifest.json")
    assert manifest["all_passed"] is True
    assert manifest["plots_skipped"] is True
    assert manifest["figures"] == []
    assert (out / "tables" / "cancer_type_summary.csv").exists()


def test_disease_stats_metadata_fingerprint_does_not_read_file_contents(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    root = make_fixture(tmp_path)
    calls = []
    original_open = Path.open

    def tracking_open(self: Path, *args, **kwargs):
        calls.append(self.name)
        return original_open(self, *args, **kwargs)

    monkeypatch.setattr(Path, "open", tracking_open)
    fp = analyzer.metadata_tree_fingerprint(root)
    assert fp["file_count"] >= 3
    assert calls == []


def test_disease_stats_static_forbids_heavy_raw_or_model_asset_usage():
    source = SCRIPT.read_text()
    forbidden_literals = [
        "top5_label_family_manifest.csv",
        "hosp/",
        "icu/",
        "CCS",
        "ATC",
        "RxNorm",
        "landmark_medication_atc_concepts",
        "model_facing_feature",
    ]
    for literal in forbidden_literals:
        assert literal not in source


def test_disease_stats_no_raw_or_model_facing_outputs(tmp_path: Path):
    root = make_fixture(tmp_path)
    out = tmp_path / "analysis"
    assert run_analyzer(root, out, tmp_path, "--skip-plots") == 0
    outputs = [p.relative_to(out).as_posix() for p in out.rglob("*") if p.is_file()]
    assert not any("concept" in path or "model_facing" in path for path in outputs)
    manifest = read_json(out / "disease_stats_manifest.json")
    assert manifest["hard_gates"]["descriptive_only_gate"] is True
