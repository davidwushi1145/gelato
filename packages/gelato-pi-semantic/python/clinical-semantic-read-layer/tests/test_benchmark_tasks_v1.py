import csv
import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "build_benchmark_tasks_v1.py"


def require_duckdb():
    return pytest.importorskip("duckdb")


def sha256(path: Path) -> str:
    import hashlib
    h = hashlib.sha256()
    if path.is_dir():
        for child in sorted(p for p in path.rglob("*") if p.is_file()):
            h.update(str(child.relative_to(path)).encode())
            h.update(child.read_bytes())
    else:
        h.update(path.read_bytes())
    return h.hexdigest()


def write_parquet_from_rows(conn, rows, path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    csv_path = path.with_suffix(path.suffix + ".csv")
    with csv_path.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)
    conn.execute(f"COPY (SELECT * FROM read_csv_auto('{str(csv_path).replace("'", "''")}', header=true, all_varchar=true)) TO '{str(path).replace("'", "''")}' (FORMAT PARQUET)")


def make_benchmark_inputs_fixture(tmp_path: Path) -> Path:
    duckdb = require_duckdb()
    conn = duckdb.connect(database=":memory:")
    root = tmp_path / "benchmark_inputs_v1"
    root.mkdir()
    splits = ["train", "validation", "test"]
    type_times = [
        ("admission_start", 0, ""),
        ("lab_result_bucket", 1, ""),
        ("pre_order_poe", 2, ""),
        ("pre_order_pharmacy", 3, ""),
        ("pre_order_prescriptions", 4, ""),
        ("ward_transfer_in", 5, ""),
        ("ward_transfer_out", 6, ""),
        ("fixed_24h_interval", 7, ""),
        ("icu_admission", 8, "900"),
        ("icu_discharge", 9, "900"),
    ]
    examples = []
    input_events = []
    prompts = []
    labels_v1 = []
    for sidx, split in enumerate(splits, start=1):
        subject_id = str(100 + sidx)
        hadm_id = str(1000 + sidx)
        base_day = f"2150-01-0{sidx}"
        for idx, (ltype, hour, stay) in enumerate(type_times):
            landmark_id = f"{split}-{idx:02d}"
            ltime = f"{base_day} {hour:02d}:00:00"
            examples.append({
                "schema_version": "benchmark_inputs_v1",
                "landmark_id": landmark_id,
                "subject_id": subject_id,
                "hadm_id": hadm_id,
                "stay_id": stay,
                "temporal_split": split,
                "random_split": "train",
                "landmark_type": ltype,
                "landmark_time": ltime,
                "prompt_template_version": "v1",
                "state_summary_json": "{}",
                "retrieval_context_json": "{}",
                "allowed_actions_json": "[]",
                "label_availability_json": "{}",
                "input_event_count": 3,
                "max_input_event_time": ltime,
                "future_event_exclusion_passed": "true",
                "source_freeze_manifest_sha256": "fixture",
                "is_evaluation_landmark": "true",
                "benchmark_stratum": "inpatient_core",
            })
            input_events.extend([
                {
                    "landmark_id": landmark_id,
                    "event_source_table": "landmark_context",
                    "event_id": f"landmark:{landmark_id}",
                    "subject_id": subject_id,
                    "hadm_id": hadm_id,
                    "stay_id": stay,
                    "event_available_time": ltime,
                    "event_original_time_column": "landmark_time",
                    "source_time_quality": "landmark_time",
                    "event_payload_json": json.dumps({"landmark_type": ltype}),
                    "included_in_prompt": "true",
                    "source_rank": 0,
                    "provenance_hash": f"h-{landmark_id}-0",
                },
                {
                    "landmark_id": landmark_id,
                    "event_source_table": "patients",
                    "event_id": f"patient:{subject_id}",
                    "subject_id": subject_id,
                    "hadm_id": hadm_id,
                    "stay_id": stay,
                    "event_available_time": ltime,
                    "event_original_time_column": "landmark_time",
                    "source_time_quality": "current_context",
                    "event_payload_json": json.dumps({"gender": "F", "anchor_age": "60"}),
                    "included_in_prompt": "true",
                    "source_rank": 0,
                    "provenance_hash": f"h-{landmark_id}-1",
                },
                {
                    "landmark_id": landmark_id,
                    "event_source_table": "admissions",
                    "event_id": f"admission:{hadm_id}",
                    "subject_id": subject_id,
                    "hadm_id": hadm_id,
                    "stay_id": stay,
                    "event_available_time": f"{base_day} 00:00:00",
                    "event_original_time_column": "admittime",
                    "source_time_quality": "admittime",
                    "event_payload_json": json.dumps({"admission_type": "EW", "race": "WHITE"}),
                    "included_in_prompt": "true",
                    "source_rank": 0,
                    "provenance_hash": f"h-{landmark_id}-2",
                },
            ])
            prompts.append({
                "schema_version": "benchmark_inputs_v1",
                "landmark_id": landmark_id,
                "subject_id": subject_id,
                "hadm_id": hadm_id,
                "stay_id": stay,
                "temporal_split": split,
                "landmark_type": ltype,
                "landmark_time": ltime,
                "prompt_template_version": "v1",
                "prompt_text": "fixture prompt",
                "prompt_provenance_json": "{}",
            })
            for family in ["test_ordering", "order_action", "medication_action", "care_transition", "icu_escalation", "x", "y"]:
                labels_v1.append({
                    "schema_version": "benchmark_inputs_v1",
                    "landmark_id": landmark_id,
                    "subject_id": subject_id,
                    "hadm_id": hadm_id,
                    "stay_id": stay,
                    "temporal_split": split,
                    "landmark_time": ltime,
                    "label_family": family,
                    "label_name": family,
                    "label_value": "false",
                    "label_horizon_hours": 24,
                    "label_event_time_min": "",
                    "label_event_time_max": "",
                    "label_source_tables": "fixture",
                    "label_source_event_count": 0,
                    "label_generation_version": "structured_labels_v1",
                    "label_event_ids": "",
                })
    write_parquet_from_rows(conn, examples, root / "benchmark_examples.parquet")
    write_parquet_from_rows(conn, input_events, root / "benchmark_input_events.parquet")
    write_parquet_from_rows(conn, labels_v1, root / "structured_labels_v1.parquet")
    write_parquet_from_rows(conn, prompts, root / "rendered_prompts.parquet")
    (root / "benchmark_inputs_manifest.json").write_text(json.dumps({
        "schema_version": "benchmark_inputs_v1",
        "output_counts": {
            "benchmark_examples": len(examples),
            "benchmark_input_events": len(input_events),
            "structured_labels": len(labels_v1),
            "rendered_prompts": len(prompts),
        },
    }, indent=2))
    (root / "future_event_exclusion_audit.json").write_text(json.dumps({
        "schema_version": "benchmark_inputs_v1",
        "all_passed": True,
    }, indent=2))
    conn.close()
    return root


def run_tasks_builder(input_root: Path, out: Path, *extra):
    cmd = [
        sys.executable,
        str(SCRIPT),
        "--input-root",
        str(input_root),
        "--output-dir",
        str(out),
        "--random-seed",
        "42",
        *extra,
    ]
    return subprocess.run(cmd, cwd=ROOT, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)


def read_json(path: Path):
    return json.loads(path.read_text())


def parquet_glob(path: Path) -> str:
    return str((path / "*.parquet") if path.is_dir() else path).replace("'", "''")


def test_benchmark_tasks_v1_full_fixture_outputs_and_gates(tmp_path):
    duckdb = require_duckdb()
    input_root = make_benchmark_inputs_fixture(tmp_path)
    out = tmp_path / "benchmark_tasks_v1"
    run_tasks_builder(input_root, out, "--eval-pilot-per-split", "20", "--max-prompt-events", "4")

    for name in [
        "structured_labels_v2.parquet",
        "rendered_prompts_v2.parquet",
        "task_manifest.json",
        "label_v2_audit.json",
        "prompt_v2_leakage_audit.json",
        "eval_pilot_sample.parquet",
        "baseline_results_v1.json",
        "gold_adjudication_rubric_v1.md",
        "benchmark_tasks_v1_report.md",
    ]:
        assert (out / name).exists(), name

    label_audit = read_json(out / "label_v2_audit.json")
    prompt_audit = read_json(out / "prompt_v2_leakage_audit.json")
    manifest = read_json(out / "task_manifest.json")
    assert label_audit["all_passed"] is True
    assert prompt_audit["all_passed"] is True
    assert label_audit["label_input_overlap_violations"] == 0
    assert label_audit["future_target_time_violations"] == 0
    assert label_audit["zero_positive_family_violations"] == 0
    assert prompt_audit["future_event_violations"] == 0
    assert prompt_audit["outcome_or_billing_token_violations"] == 0
    assert manifest["schema_version"] == "benchmark_tasks_v1"
    assert manifest["immutability_checks"]["input_root_unchanged"] is True

    conn = duckdb.connect(database=":memory:")
    labels = parquet_glob(out / "structured_labels_v2.parquet")
    prompts = parquet_glob(out / "rendered_prompts_v2.parquet")
    assert conn.execute(f"SELECT count(*) FROM read_parquet('{labels}')").fetchone()[0] == 30 * 10
    assert conn.execute(f"SELECT count(*) FROM read_parquet('{prompts}')").fetchone()[0] == 30
    assert conn.execute(f"SELECT count(*) FROM read_parquet('{prompts}') WHERE contains_forbidden_token_flag").fetchone()[0] == 0
    assert conn.execute(f"SELECT count(*) FROM read_parquet('{labels}') WHERE label_value = true").fetchone()[0] > 0
    families = {r[0] for r in conn.execute(f"SELECT task_family FROM read_parquet('{labels}') WHERE label_value = true GROUP BY 1").fetchall()}
    assert families == {
        "diagnostic_monitoring",
        "provider_ordering",
        "medication_management",
        "ward_care_transition",
        "icu_escalation",
        "icu_deescalation",
        "scheduled_reassessment",
    }


def test_baseline_pilot_and_rubric_contract(tmp_path):
    input_root = make_benchmark_inputs_fixture(tmp_path)
    out = tmp_path / "out"
    run_tasks_builder(input_root, out, "--eval-pilot-per-split", "12")
    pilot_count = require_duckdb().connect(database=":memory:").execute(
        f"SELECT count(*) FROM read_parquet('{parquet_glob(out / 'eval_pilot_sample.parquet')}')"
    ).fetchone()[0]
    assert pilot_count > 0
    baseline = read_json(out / "baseline_results_v1.json")
    assert baseline["schema_version"] == "benchmark_tasks_v1"
    assert baseline["patient_level_aggregation_plan"]["primary_metric_level"] == "patient_macro"
    levels = {m["metric_level"] for m in baseline["metrics"]}
    assert {"landmark_weighted", "admission_macro", "patient_macro"} <= levels
    rubric = (out / "gold_adjudication_rubric_v1.md").read_text()
    assert "use only the prompt-visible information" in rubric.lower()
    assert "disagreement" in rubric.lower()
    assert "not adjudicated" in rubric.lower()


def test_deterministic_smoke_outputs(tmp_path):
    input_root = make_benchmark_inputs_fixture(tmp_path)
    out1 = tmp_path / "out1"
    out2 = tmp_path / "out2"
    args = ["--max-examples-per-split", "8", "--eval-pilot-per-split", "6"]
    run_tasks_builder(input_root, out1, *args)
    run_tasks_builder(input_root, out2, *args)
    for name in [
        "structured_labels_v2.parquet",
        "rendered_prompts_v2.parquet",
        "eval_pilot_sample.parquet",
        "label_v2_audit.json",
        "prompt_v2_leakage_audit.json",
        "baseline_results_v1.json",
    ]:
        assert sha256(out1 / name) == sha256(out2 / name), name
