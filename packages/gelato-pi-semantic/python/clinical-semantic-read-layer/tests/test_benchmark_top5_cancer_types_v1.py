import csv
import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "build_benchmark_top5_cancer_types_v1.py"
sys.path.insert(0, str(ROOT / "scripts"))
import build_benchmark_top5_cancer_types_v1 as top5  # noqa: E402


def require_duckdb():
    return pytest.importorskip("duckdb")


def write_typed_parquet(conn, rows, path: Path, schema):
    path.parent.mkdir(parents=True, exist_ok=True)
    conn.execute(f"DROP TABLE IF EXISTS tmp_{path.stem.replace('-', '_')}")
    table = f"tmp_{abs(hash(str(path))) % 10_000_000}"
    cols = ", ".join(f"{name} {typ}" for name, typ in schema)
    conn.execute(f"CREATE TABLE {table} ({cols})")
    placeholders = ", ".join(["?"] * len(schema))
    conn.executemany(f"INSERT INTO {table} VALUES ({placeholders})", [[row.get(name) for name, _ in schema] for row in rows])
    dest = str(path).replace("'", "''")
    conn.execute(f"COPY {table} TO '{dest}' (FORMAT PARQUET)")
    conn.execute(f"DROP TABLE {table}")


def write_csv(path: Path, rows, fields):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)


def make_fixture(tmp_path: Path):
    duckdb = require_duckdb()
    conn = duckdb.connect(database=":memory:")
    split_root = tmp_path / "full_unbounded_strict_admission_report_only"
    inputs_root = tmp_path / "benchmark_inputs_v1"
    tasks_root = tmp_path / "benchmark_tasks_v1"
    eval_root = tmp_path / "benchmark_eval_pilot_v1"
    for root in [split_root, inputs_root, tasks_root, eval_root]:
        root.mkdir(parents=True)
    subjects = [
        ("1", "101", "train", "C34", "lung"),
        ("2", "102", "validation", "C34", "lung"),
        ("3", "103", "test", "C50", "breast"),
        ("4", "104", "train", "C50", "breast"),
        ("5", "105", "validation", "C18", "colorectal"),
        ("6", "106", "test", "C61", "prostate"),
        ("7", "107", "test", "C787", "metastatic_unknown_primary"),
        ("8", "108", "train", "C920", "leukemia"),
        ("9", "109", "train", "C26", "unknown_or_uncertain"),
    ]
    cancer_rows = []
    split_rows = []
    for sid, hadm, split, codes, _ in subjects:
        cancer_rows.append({
            "schema_version": "mimic_split_v2", "subject_id": sid, "hadm_id": hadm, "active_cancer_flag": "true",
            "cancer_group": "fixture", "metastatic_flag": str("C78" in codes).lower(), "hematologic_flag": str(codes.startswith("C9")).lower(),
            "history_only_flag": "false", "borderline_code_flag": "false", "borderline_code_group": "", "icd9_active_count": "0",
            "icd10_active_count": "1", "history_icd_count": "0", "borderline_icd_count": "0", "active_icd_codes": codes,
            "history_icd_codes": "", "borderline_icd_codes": "", "raw_icd_codes": codes, "dictionary_unmatched_count": "0",
        })
        split_rows.append({
            "schema_version": "mimic_split_v2", "subject_id": sid, "hadm_id": hadm, "admittime": f"2150-01-{int(sid):02d} 00:00:00",
            "dischtime": f"2150-01-{int(sid):02d} 12:00:00", "anchor_year": "2150", "anchor_year_group": "2017 - 2019",
            "deid_admit_year": "2150", "estimated_year_lower": "2017", "estimated_year_mid": str(2017 + (int(sid) % 3)),
            "estimated_year_upper": "2019", "estimated_era_lower": split, "estimated_era_mid": split, "estimated_era_upper": split,
            "ambiguous_era_flag": "false", "temporal_split": split, "admission_role": "scored_eval", "eligible_active_cancer_flag": "true",
        })
    # history-only control should not be selected.
    cancer_rows.append({**cancer_rows[0], "subject_id": "99", "hadm_id": "199", "active_cancer_flag": "false", "history_only_flag": "true", "active_icd_codes": ""})
    write_csv(split_root / "cancer_admissions.csv", cancer_rows, list(cancer_rows[0].keys()))
    write_csv(split_root / "admission_split_temporal.csv", split_rows, list(split_rows[0].keys()))
    (split_root / "split_freeze_manifest.json").write_text(json.dumps({"schema_version": "mimic_split_v2"}))

    example_schema = [
        ("schema_version", "VARCHAR"), ("landmark_id", "VARCHAR"), ("subject_id", "VARCHAR"), ("hadm_id", "VARCHAR"),
        ("stay_id", "VARCHAR"), ("temporal_split", "VARCHAR"), ("random_split", "VARCHAR"), ("landmark_type", "VARCHAR"),
        ("landmark_time", "TIMESTAMP"), ("prompt_template_version", "VARCHAR"), ("state_summary_json", "VARCHAR"),
        ("retrieval_context_json", "VARCHAR"), ("allowed_actions_json", "VARCHAR"), ("label_availability_json", "VARCHAR"),
        ("input_event_count", "BIGINT"), ("max_input_event_time", "TIMESTAMP"), ("future_event_exclusion_passed", "BOOLEAN"),
        ("source_freeze_manifest_sha256", "VARCHAR"), ("is_evaluation_landmark", "BOOLEAN"), ("benchmark_stratum", "VARCHAR"),
    ]
    event_schema = [
        ("landmark_id", "VARCHAR"), ("event_source_table", "VARCHAR"), ("event_id", "VARCHAR"), ("subject_id", "VARCHAR"),
        ("hadm_id", "VARCHAR"), ("stay_id", "VARCHAR"), ("event_available_time", "TIMESTAMP"), ("event_original_time_column", "VARCHAR"),
        ("source_time_quality", "VARCHAR"), ("event_payload_json", "VARCHAR"), ("included_in_prompt", "BOOLEAN"), ("source_rank", "BIGINT"),
        ("provenance_hash", "VARCHAR"),
    ]
    label_schema = [
        ("schema_version", "VARCHAR"), ("label_version", "VARCHAR"), ("landmark_id", "VARCHAR"), ("subject_id", "VARCHAR"),
        ("hadm_id", "VARCHAR"), ("stay_id", "VARCHAR"), ("temporal_split", "VARCHAR"), ("landmark_type", "VARCHAR"),
        ("landmark_time", "TIMESTAMP"), ("task_family", "VARCHAR"), ("task_name", "VARCHAR"), ("horizon_hours", "INTEGER"),
        ("label_value", "BOOLEAN"), ("positive_target_count", "INTEGER"), ("first_target_time", "TIMESTAMP"), ("last_target_time", "TIMESTAMP"),
        ("target_landmark_ids", "VARCHAR"), ("target_landmark_types", "VARCHAR"), ("label_source", "VARCHAR"), ("label_source_version", "VARCHAR"),
        ("label_generation_config_json", "VARCHAR"),
    ]
    prompt_schema = [
        ("schema_version", "VARCHAR"), ("prompt_template_version", "VARCHAR"), ("landmark_id", "VARCHAR"), ("subject_id", "VARCHAR"),
        ("hadm_id", "VARCHAR"), ("stay_id", "VARCHAR"), ("temporal_split", "VARCHAR"), ("landmark_type", "VARCHAR"),
        ("landmark_time", "TIMESTAMP"), ("prompt_text", "VARCHAR"), ("prompt_provenance_json", "VARCHAR"), ("input_event_count", "BIGINT"),
        ("max_input_event_time", "TIMESTAMP"), ("visible_source_tables", "VARCHAR"), ("contains_forbidden_token_flag", "BOOLEAN"),
        ("future_timestamp_violation_flag", "BOOLEAN"), ("source_prompt_sha256", "VARCHAR"),
    ]
    task_specs = [
        ("provider_ordering", "future_provider_order", 6), ("provider_ordering", "future_provider_order", 24),
        ("medication_management", "future_medication_order", 6), ("medication_management", "future_medication_order", 24),
        ("diagnostic_monitoring", "future_lab_result_bucket", 6), ("diagnostic_monitoring", "future_lab_result_bucket", 24),
        ("icu_escalation", "future_icu_admission", 24), ("icu_deescalation", "future_icu_discharge", 24),
        ("ward_care_transition", "future_ward_transfer", 24), ("scheduled_reassessment", "future_fixed_interval_reassessment", 24),
    ]
    by_split = {"train": [], "validation": [], "test": []}
    events_by_split = {"train": [], "validation": [], "test": []}
    labels_by_split = {"train": [], "validation": [], "test": []}
    prompts_by_split = {"train": [], "validation": [], "test": []}
    for idx, (sid, hadm, split, _codes, _typ) in enumerate(subjects, start=1):
        lid = f"L{sid}"
        ltime = f"2150-02-{idx:02d} 08:00:00"
        row = {
            "schema_version": "benchmark_inputs_v1", "landmark_id": lid, "subject_id": sid, "hadm_id": hadm, "stay_id": "" if idx % 2 else f"9{idx}",
            "temporal_split": split, "random_split": split, "landmark_type": "admission_start", "landmark_time": ltime,
            "prompt_template_version": "v1", "state_summary_json": "{}", "retrieval_context_json": "{}", "allowed_actions_json": "[]",
            "label_availability_json": "{}", "input_event_count": 1, "max_input_event_time": ltime, "future_event_exclusion_passed": True,
            "source_freeze_manifest_sha256": "fixture", "is_evaluation_landmark": True, "benchmark_stratum": "inpatient_core",
        }
        by_split[split].append(row)
        events_by_split[split].append({
            "landmark_id": lid, "event_source_table": "admissions", "event_id": f"event-{lid}", "subject_id": sid, "hadm_id": hadm, "stay_id": row["stay_id"],
            "event_available_time": ltime, "event_original_time_column": "admittime", "source_time_quality": "fixture", "event_payload_json": json.dumps({"sid": sid}),
            "included_in_prompt": True, "source_rank": 0, "provenance_hash": f"hash-{lid}",
        })
        prompts_by_split[split].append({
            "schema_version": "benchmark_tasks_v1", "prompt_template_version": "v2", "landmark_id": lid, "subject_id": sid, "hadm_id": hadm,
            "stay_id": row["stay_id"], "temporal_split": split, "landmark_type": "admission_start", "landmark_time": ltime,
            "prompt_text": f"prompt for {lid}", "prompt_provenance_json": "{}", "input_event_count": 1, "max_input_event_time": ltime,
            "visible_source_tables": "admissions", "contains_forbidden_token_flag": False, "future_timestamp_violation_flag": False, "source_prompt_sha256": f"sha-{lid}",
        })
        for j, (fam, name, horizon) in enumerate(task_specs):
            labels_by_split[split].append({
                "schema_version": "benchmark_tasks_v1", "label_version": "structured_labels_v2", "landmark_id": lid, "subject_id": sid, "hadm_id": hadm,
                "stay_id": row["stay_id"], "temporal_split": split, "landmark_type": "admission_start", "landmark_time": ltime,
                "task_family": fam, "task_name": name, "horizon_hours": horizon, "label_value": j == (idx % len(task_specs)),
                "positive_target_count": 1 if j == (idx % len(task_specs)) else 0, "first_target_time": None, "last_target_time": None,
                "target_landmark_ids": "", "target_landmark_types": "", "label_source": "fixture", "label_source_version": "fixture", "label_generation_config_json": "{}",
            })
    for split in ["train", "validation", "test"]:
        write_typed_parquet(conn, by_split[split], inputs_root / "benchmark_examples.parquet" / f"{split}.parquet", example_schema)
        write_typed_parquet(conn, events_by_split[split], inputs_root / "benchmark_input_events.parquet" / f"{split}.parquet", event_schema)
        write_typed_parquet(conn, labels_by_split[split], tasks_root / "structured_labels_v2.parquet" / f"{split}.parquet", label_schema)
        write_typed_parquet(conn, prompts_by_split[split], tasks_root / "rendered_prompts_v2.parquet" / f"{split}.parquet", prompt_schema)
    (inputs_root / "future_event_exclusion_audit.json").write_text(json.dumps({"all_passed": True}))
    (inputs_root / "benchmark_inputs_manifest.json").write_text(json.dumps({"schema_version": "benchmark_inputs_v1"}))
    (tasks_root / "label_v2_audit.json").write_text(json.dumps({"all_passed": True}))
    (tasks_root / "prompt_v2_leakage_audit.json").write_text(json.dumps({"all_passed": True}))
    (tasks_root / "task_manifest.json").write_text(json.dumps({"schema_version": "benchmark_tasks_v1"}))
    (tasks_root / "baseline_results_v1.json").write_text(json.dumps({"baseline_version": "fixture"}))
    (eval_root / "benchmark_eval_pilot_v1_report.md").write_text("fixture")
    conn.close()
    return split_root, inputs_root, tasks_root, eval_root


def run_builder(split_root, inputs_root, tasks_root, eval_root, output_dir):
    cmd = [
        sys.executable, str(SCRIPT),
        "--split-root", str(split_root),
        "--inputs-root", str(inputs_root),
        "--tasks-root", str(tasks_root),
        "--eval-pilot-root", str(eval_root),
        "--output-dir", str(output_dir),
        "--threads", "1",
    ]
    return subprocess.run(cmd, cwd=ROOT, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)


def test_icd_mapping_boundaries_and_omitted_ranges():
    assert top5.map_icd_to_cancer_type("C34.31") == "lung"
    assert top5.map_icd_to_cancer_type(" c50.9 ") == "breast"
    assert top5.map_icd_to_cancer_type("C77") == "metastatic_secondary_site"
    assert top5.map_icd_to_cancer_type("C7B") == "metastatic_secondary_site"
    assert top5.map_icd_to_cancer_type("1539") == "colorectal"
    assert top5.map_icd_to_cancer_type("1970") == "metastatic_secondary_site"
    assert top5.map_icd_to_cancer_type("C26") == "unknown_or_uncertain"
    assert top5.map_icd_to_cancer_type("158") == "unknown_or_uncertain"
    assert top5.map_icd_to_cancer_type("") == "unknown_or_uncertain"


def test_multi_primary_assignment_uses_frequency_not_code_order():
    examples = {"1": {"temporal_split": "train", "eligible_landmark_count": 3, "eligible_admission_count": 3, "icu_exposed": False}}
    admissions = []
    for hadm, codes in [("10", "C50"), ("11", "C50"), ("12", "C34|C50")]:
        types, primary, metastatic, _ = top5.classify_codes(codes)
        admissions.append(top5.AdmissionCancer(
            subject_id="1", hadm_id=hadm, temporal_split="train", admission_role="scored_eval", admittime=f"2150-01-{hadm[-1]} 00:00:00",
            estimated_year_mid="2018", active_icd_codes=codes, active_types=types, primary_types=primary, metastatic_flag=metastatic,
        ))
    assigned, _, stats = top5.assign_subject_types(admissions, examples)
    assert stats["excluded_no_scored_eval_active_admission"] == 0
    assert assigned[0]["benchmark_cancer_type"] == "breast"
    assert assigned[0]["assignment_basis"] == "frequency_across_scored_admissions"
    assert assigned[0]["priority_source"] == "no_seq_num_frequency_tiebreak"


def test_builder_fixture_outputs_and_audit(tmp_path):
    duckdb = require_duckdb()
    split_root, inputs_root, tasks_root, eval_root = make_fixture(tmp_path)
    out = tmp_path / "benchmark_top5_cancer_types_v1"
    result = run_builder(split_root, inputs_root, tasks_root, eval_root, out)
    assert '"all_passed": true' in result.stdout
    for name in [
        "top5_cancer_types_manifest.json", "cancer_type_mapping_rules.json", "cancer_type_counts_exploded.csv",
        "cancer_type_counts_assigned.csv", "top5_cancer_types.json", "top5_subjects.csv", "top5_admissions.csv",
        "top5_landmarks.parquet", "benchmark_examples_top5.parquet", "benchmark_input_events_top5.parquet",
        "structured_labels_v2_top5.parquet", "rendered_prompts_v2_top5.parquet", "baseline_results_top5.json",
        "top5_subset_audit.json", "top5_subset_report.md",
    ]:
        assert (out / name).exists(), name
    audit = json.loads((out / "top5_subset_audit.json").read_text())
    top5_json = json.loads((out / "top5_cancer_types.json").read_text())
    assert audit["all_passed"] is True
    assert audit["gates"]["no_upstream_artifacts_modified"] is True
    assert audit["gates"]["top5_selected_by_distinct_subject_id"] is True
    assert audit["gates"]["unknown_or_uncertain_not_in_top5"] is True
    assert "unknown_or_uncertain" not in audit["top5_cancer_types"]
    assert top5_json["tie_policy"] == top5.TOP5_TIE_POLICY
    conn = duckdb.connect(database=":memory:")
    landmarks = str(out / "top5_landmarks.parquet" / "*.parquet").replace("'", "''")
    examples = str(out / "benchmark_examples_top5.parquet" / "*.parquet").replace("'", "''")
    assert conn.execute(f"SELECT count(*) FROM read_parquet('{landmarks}') WHERE NOT is_evaluation_landmark OR benchmark_stratum <> 'inpatient_core'").fetchone()[0] == 0
    assert conn.execute(f"SELECT count(*) FROM read_parquet('{landmarks}')").fetchone()[0] == conn.execute(f"SELECT count(*) FROM read_parquet('{examples}')").fetchone()[0]
    conn.close()
