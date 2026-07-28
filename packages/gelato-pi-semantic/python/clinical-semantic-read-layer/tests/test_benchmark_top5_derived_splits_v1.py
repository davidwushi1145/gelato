import csv
import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "build_benchmark_top5_derived_splits_v1.py"
sys.path.insert(0, str(ROOT / "scripts"))


def require_duckdb():
    return pytest.importorskip("duckdb")


def write_typed_parquet(conn, rows, path: Path, schema):
    path.parent.mkdir(parents=True, exist_ok=True)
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


def read_csv_rows(path: Path):
    with path.open(newline="") as f:
        return list(csv.DictReader(f))


def make_top5_fixture(tmp_path: Path):
    duckdb = require_duckdb()
    conn = duckdb.connect(database=":memory:")
    root = tmp_path / "benchmark_top5_cancer_types_v1"
    root.mkdir()
    subjects = [
        {"subject_id": "1", "split": "train", "type": "lung", "metastatic": "true", "icu": "true", "admissions": ["101", "102"], "basis": "latest_primary_single", "codes": "C34|C787"},
        {"subject_id": "2", "split": "train", "type": "lymphoma", "metastatic": "false", "icu": "false", "admissions": ["201"], "basis": "latest_primary_single", "codes": "C819"},
        {"subject_id": "3", "split": "validation", "type": "prostate", "metastatic": "false", "icu": "false", "admissions": ["301"], "basis": "frequency_across_scored_admissions", "codes": "C61"},
        {"subject_id": "4", "split": "validation", "type": "hepatobiliary", "metastatic": "true", "icu": "true", "admissions": ["401", "402", "403"], "basis": "latest_primary_single", "codes": "C220"},
        {"subject_id": "5", "split": "test", "type": "breast", "metastatic": "false", "icu": "false", "admissions": ["501"], "basis": "latest_primary_single", "codes": "C509"},
        {"subject_id": "6", "split": "test", "type": "lung", "metastatic": "false", "icu": "false", "admissions": ["601"], "basis": "latest_primary_single", "codes": "C34|C269"},
    ]
    subject_rows = []
    admission_rows = []
    landmark_rows_by_split = {"train": [], "validation": [], "test": []}
    example_rows_by_split = {"train": [], "validation": [], "test": []}
    event_rows_by_split = {"train": [], "validation": [], "test": []}
    prompt_rows_by_split = {"train": [], "validation": [], "test": []}
    label_rows_by_split = {"train": [], "validation": [], "test": []}
    task_specs = [
        ("provider_ordering", "future_provider_order", 6),
        ("provider_ordering", "future_provider_order", 24),
        ("medication_management", "future_medication_order", 6),
        ("medication_management", "future_medication_order", 24),
        ("diagnostic_monitoring", "future_lab_result_bucket", 6),
        ("diagnostic_monitoring", "future_lab_result_bucket", 24),
        ("icu_escalation", "future_icu_admission", 24),
        ("icu_deescalation", "future_icu_discharge", 24),
        ("ward_care_transition", "future_ward_transfer", 24),
        ("scheduled_reassessment", "future_fixed_interval_reassessment", 24),
    ]
    landmark_counter = 0
    for s in subjects:
        subject_rows.append({
            "subject_id": s["subject_id"], "benchmark_cancer_type": s["type"], "temporal_split": s["split"],
            "assignment_basis": s["basis"], "assignment_hadm_id": s["admissions"][-1], "assignment_admittime": "2150-01-01T00:00:00",
            "assignment_estimated_year_mid": "2018", "priority_source": "fixture", "assignment_candidate_types": s["type"],
            "assignment_type_frequency_json": "{}", "assignment_active_icd_codes": s["codes"], "assignment_primary_types": s["type"],
            "metastatic_flag": s["metastatic"], "hematologic_flag": str(s["type"] == "lymphoma").lower(),
            "scored_eval_active_admission_count": str(len(s["admissions"])), "eligible_landmark_count": "0",
            "eligible_admission_count": str(len(s["admissions"])), "icu_exposed": s["icu"],
        })
        for adm_idx, hadm in enumerate(s["admissions"], start=1):
            admission_rows.append({
                "subject_id": s["subject_id"], "hadm_id": hadm, "temporal_split": s["split"], "admission_role": "scored_eval",
                "benchmark_cancer_type": s["type"], "assignment_basis": s["basis"], "assignment_hadm_id": s["admissions"][-1],
                "admittime": f"2150-01-{adm_idx:02d}T00:00:00", "dischtime": f"2150-01-{adm_idx:02d}T12:00:00",
                "estimated_year_mid": "2018", "estimated_era_mid": s["split"], "active_cancer_flag": "true",
                "metastatic_flag": s["metastatic"] if adm_idx == 1 else "false", "hematologic_flag": str(s["type"] == "lymphoma").lower(),
                "active_icd_codes": s["codes"], "eligible_landmark_count": "1",
            })
            landmark_counter += 1
            lid = f"L{landmark_counter}"
            ltime = f"2150-01-{adm_idx:02d} 08:00:00"
            input_count = {"1": 2, "2": 10, "3": 50, "4": 100, "5": 3, "6": 80}[s["subject_id"]]
            stay_id = f"9{hadm}" if s["icu"] == "true" and adm_idx == 1 else ""
            landmark = {
                "landmark_id": lid, "subject_id": s["subject_id"], "hadm_id": hadm, "stay_id": stay_id,
                "temporal_split": s["split"], "is_evaluation_landmark": True, "benchmark_stratum": "inpatient_core",
                "landmark_type": "admission_start", "landmark_time": ltime, "benchmark_cancer_type": s["type"],
                "assignment_basis": s["basis"], "assignment_hadm_id": s["admissions"][-1], "priority_source": "fixture",
            }
            landmark_rows_by_split[s["split"]].append(landmark)
            example_rows_by_split[s["split"]].append({
                "schema_version": "benchmark_inputs_v1", **landmark, "random_split": s["split"], "prompt_template_version": "v1",
                "state_summary_json": "{}", "retrieval_context_json": "{}", "allowed_actions_json": "[]", "label_availability_json": "{}",
                "input_event_count": input_count, "max_input_event_time": ltime, "future_event_exclusion_passed": True,
                "source_freeze_manifest_sha256": "fixture",
            })
            event_rows_by_split[s["split"]].extend([
                {"landmark_id": lid, "event_source_table": "admissions", "event_id": f"a-{lid}", "subject_id": s["subject_id"], "hadm_id": hadm, "stay_id": stay_id, "event_available_time": ltime, "event_original_time_column": "admittime", "source_time_quality": "fixture", "event_payload_json": "{}", "included_in_prompt": True, "source_rank": 0, "provenance_hash": f"h-{lid}"},
                {"landmark_id": lid, "event_source_table": "labevents", "event_id": f"l-{lid}", "subject_id": s["subject_id"], "hadm_id": hadm, "stay_id": stay_id, "event_available_time": ltime, "event_original_time_column": "charttime", "source_time_quality": "fixture", "event_payload_json": "{}", "included_in_prompt": True, "source_rank": 1, "provenance_hash": f"lh-{lid}"},
            ])
            if stay_id:
                event_rows_by_split[s["split"]].append({"landmark_id": lid, "event_source_table": "icustays", "event_id": f"i-{lid}", "subject_id": s["subject_id"], "hadm_id": hadm, "stay_id": stay_id, "event_available_time": ltime, "event_original_time_column": "intime", "source_time_quality": "fixture", "event_payload_json": "{}", "included_in_prompt": True, "source_rank": 2, "provenance_hash": f"ih-{lid}"})
            prompt_rows_by_split[s["split"]].append({
                "schema_version": "benchmark_tasks_v1", "prompt_template_version": "v2", "landmark_id": lid, "subject_id": s["subject_id"], "hadm_id": hadm,
                "stay_id": stay_id, "temporal_split": s["split"], "landmark_type": "admission_start", "landmark_time": ltime,
                "prompt_text": "fixture", "prompt_provenance_json": "{}", "input_event_count": input_count, "max_input_event_time": ltime,
                "visible_source_tables": "admissions,labevents", "contains_forbidden_token_flag": False, "future_timestamp_violation_flag": False,
                "source_prompt_sha256": f"sha-{lid}",
            })
            for j, (family, task, horizon) in enumerate(task_specs):
                label_rows_by_split[s["split"]].append({
                    "schema_version": "benchmark_tasks_v1", "label_version": "structured_labels_v2", "landmark_id": lid,
                    "subject_id": s["subject_id"], "hadm_id": hadm, "stay_id": stay_id, "temporal_split": s["split"],
                    "landmark_type": "admission_start", "landmark_time": ltime, "task_family": family, "task_name": task,
                    "horizon_hours": horizon, "label_value": j == 0, "positive_target_count": 1 if j == 0 else 0,
                    "first_target_time": None, "last_target_time": None, "target_landmark_ids": "", "target_landmark_types": "",
                    "label_source": "fixture", "label_source_version": "fixture", "label_generation_config_json": "{}",
                })
    for s in subjects:
        count = sum(1 for split_rows in landmark_rows_by_split.values() for r in split_rows if r["subject_id"] == s["subject_id"])
        for r in subject_rows:
            if r["subject_id"] == s["subject_id"]:
                r["eligible_landmark_count"] = str(count)

    subject_fields = ["subject_id", "benchmark_cancer_type", "temporal_split", "assignment_basis", "assignment_hadm_id", "assignment_admittime", "assignment_estimated_year_mid", "priority_source", "assignment_candidate_types", "assignment_type_frequency_json", "assignment_active_icd_codes", "assignment_primary_types", "metastatic_flag", "hematologic_flag", "scored_eval_active_admission_count", "eligible_landmark_count", "eligible_admission_count", "icu_exposed"]
    admission_fields = ["subject_id", "hadm_id", "temporal_split", "admission_role", "benchmark_cancer_type", "assignment_basis", "assignment_hadm_id", "admittime", "dischtime", "estimated_year_mid", "estimated_era_mid", "active_cancer_flag", "metastatic_flag", "hematologic_flag", "active_icd_codes", "eligible_landmark_count"]
    write_csv(root / "top5_subjects.csv", subject_rows, subject_fields)
    write_csv(root / "top5_admissions.csv", admission_rows, admission_fields)

    landmark_schema = [("landmark_id", "VARCHAR"), ("subject_id", "VARCHAR"), ("hadm_id", "VARCHAR"), ("stay_id", "VARCHAR"), ("temporal_split", "VARCHAR"), ("is_evaluation_landmark", "BOOLEAN"), ("benchmark_stratum", "VARCHAR"), ("landmark_type", "VARCHAR"), ("landmark_time", "TIMESTAMP"), ("benchmark_cancer_type", "VARCHAR"), ("assignment_basis", "VARCHAR"), ("assignment_hadm_id", "VARCHAR"), ("priority_source", "VARCHAR")]
    example_schema = [("schema_version", "VARCHAR")] + landmark_schema + [("random_split", "VARCHAR"), ("prompt_template_version", "VARCHAR"), ("state_summary_json", "JSON"), ("retrieval_context_json", "JSON"), ("allowed_actions_json", "JSON"), ("label_availability_json", "JSON"), ("input_event_count", "BIGINT"), ("max_input_event_time", "TIMESTAMP"), ("future_event_exclusion_passed", "BOOLEAN"), ("source_freeze_manifest_sha256", "VARCHAR")]
    # Reorder examples to match schema after **landmark insertion.
    example_schema = [("schema_version", "VARCHAR"), ("landmark_id", "VARCHAR"), ("subject_id", "VARCHAR"), ("hadm_id", "VARCHAR"), ("stay_id", "VARCHAR"), ("temporal_split", "VARCHAR"), ("random_split", "VARCHAR"), ("landmark_type", "VARCHAR"), ("landmark_time", "TIMESTAMP"), ("prompt_template_version", "VARCHAR"), ("state_summary_json", "JSON"), ("retrieval_context_json", "JSON"), ("allowed_actions_json", "JSON"), ("label_availability_json", "JSON"), ("input_event_count", "BIGINT"), ("max_input_event_time", "TIMESTAMP"), ("future_event_exclusion_passed", "BOOLEAN"), ("source_freeze_manifest_sha256", "VARCHAR"), ("is_evaluation_landmark", "BOOLEAN"), ("benchmark_stratum", "VARCHAR"), ("benchmark_cancer_type", "VARCHAR"), ("assignment_basis", "VARCHAR"), ("assignment_hadm_id", "VARCHAR"), ("priority_source", "VARCHAR")]
    event_schema = [("landmark_id", "VARCHAR"), ("event_source_table", "VARCHAR"), ("event_id", "VARCHAR"), ("subject_id", "VARCHAR"), ("hadm_id", "VARCHAR"), ("stay_id", "VARCHAR"), ("event_available_time", "TIMESTAMP"), ("event_original_time_column", "VARCHAR"), ("source_time_quality", "VARCHAR"), ("event_payload_json", "JSON"), ("included_in_prompt", "BOOLEAN"), ("source_rank", "INTEGER"), ("provenance_hash", "VARCHAR")]
    prompt_schema = [("schema_version", "VARCHAR"), ("prompt_template_version", "VARCHAR"), ("landmark_id", "VARCHAR"), ("subject_id", "VARCHAR"), ("hadm_id", "VARCHAR"), ("stay_id", "VARCHAR"), ("temporal_split", "VARCHAR"), ("landmark_type", "VARCHAR"), ("landmark_time", "TIMESTAMP"), ("prompt_text", "VARCHAR"), ("prompt_provenance_json", "JSON"), ("input_event_count", "BIGINT"), ("max_input_event_time", "TIMESTAMP"), ("visible_source_tables", "VARCHAR"), ("contains_forbidden_token_flag", "BOOLEAN"), ("future_timestamp_violation_flag", "BOOLEAN"), ("source_prompt_sha256", "VARCHAR")]
    label_schema = [("schema_version", "VARCHAR"), ("label_version", "VARCHAR"), ("landmark_id", "VARCHAR"), ("subject_id", "VARCHAR"), ("hadm_id", "VARCHAR"), ("stay_id", "VARCHAR"), ("temporal_split", "VARCHAR"), ("landmark_type", "VARCHAR"), ("landmark_time", "TIMESTAMP"), ("task_family", "VARCHAR"), ("task_name", "VARCHAR"), ("horizon_hours", "INTEGER"), ("label_value", "BOOLEAN"), ("positive_target_count", "INTEGER"), ("first_target_time", "TIMESTAMP"), ("last_target_time", "TIMESTAMP"), ("target_landmark_ids", "VARCHAR"), ("target_landmark_types", "VARCHAR"), ("label_source", "VARCHAR"), ("label_source_version", "VARCHAR"), ("label_generation_config_json", "JSON")]
    for split in ["train", "validation", "test"]:
        write_typed_parquet(conn, landmark_rows_by_split[split], root / "top5_landmarks.parquet" / f"{split}.parquet", landmark_schema)
        write_typed_parquet(conn, example_rows_by_split[split], root / "benchmark_examples_top5.parquet" / f"{split}.parquet", example_schema)
        write_typed_parquet(conn, event_rows_by_split[split], root / "benchmark_input_events_top5.parquet" / f"{split}.parquet", event_schema)
        write_typed_parquet(conn, prompt_rows_by_split[split], root / "rendered_prompts_v2_top5.parquet" / f"{split}.parquet", prompt_schema)
        write_typed_parquet(conn, label_rows_by_split[split], root / "structured_labels_v2_top5.parquet" / f"{split}.parquet", label_schema)
    manifest = {"schema_version": "benchmark_top5_cancer_types_v1", "all_passed": True, "top5_cancer_types": ["lung", "lymphoma", "prostate", "hepatobiliary", "breast"]}
    audit = {"schema_version": "benchmark_top5_cancer_types_v1", "all_passed": True, "gates": {"prompt_v2_leakage_inherited_passed": True, "label_v2_audit_inherited_passed": True, "no_subject_split_leakage": True, "future_event_exclusion_inherited_passed": True, "no_metastatic_secondary_site_as_primary_assigned_type": True}}
    (root / "top5_cancer_types_manifest.json").write_text(json.dumps(manifest))
    (root / "top5_subset_audit.json").write_text(json.dumps(audit))
    conn.close()
    return root


def run_builder(top5_root: Path, output_dir: Path, extra=None):
    cmd = [
        sys.executable, str(SCRIPT),
        "--top5-root", str(top5_root),
        "--output-dir", str(output_dir),
        "--threads", "1",
        "--pilot-subjects-per-split", "2",
        "--pilot-seed", "7",
    ]
    if extra:
        cmd.extend(extra)
    return subprocess.run(cmd, cwd=ROOT, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)


def test_derived_split_builder_fixture_outputs_and_audits(tmp_path):
    top5_root = make_top5_fixture(tmp_path)
    out = tmp_path / "derived"
    result = run_builder(top5_root, out)
    assert '"all_passed": true' in result.stdout
    required = [
        "top5_derived_splits_manifest.json",
        "top5_derived_splits_report.md",
        "derived_splits/top5_main_all_manifest.csv",
        "derived_splits/top5_by_cancer_manifest.csv",
        "derived_splits/top5_longitudinal_manifest.csv",
        "derived_splits/top5_history_length_manifest.csv",
        "derived_splits/top5_loco_manifest.csv",
        "derived_splits/top5_severity_manifest.csv",
        "derived_splits/top5_label_family_manifest.csv",
        "derived_splits/top5_taxonomy_audit_manifest.csv",
        "derived_splits/top5_pilot_manifest.csv",
        "derived_splits/audits/split_counts_by_subject.csv",
        "derived_splits/audits/split_counts_by_landmark.csv",
        "derived_splits/audits/split_counts_by_cancer_and_split.csv",
        "derived_splits/audits/split_counts_by_label_family.csv",
        "derived_splits/audits/split_counts_by_severity.csv",
        "derived_splits/audits/leakage_audit_by_subset.json",
        "derived_splits/audits/immutability_audit_by_subset.json",
        "derived_splits/audits/pilot_sampled_subject_ids.csv",
    ]
    for rel in required:
        assert (out / rel).exists(), rel
    manifest = json.loads((out / "top5_derived_splits_manifest.json").read_text())
    assert manifest["all_passed"] is True
    assert manifest["fixed_top5_cancer_types"] == ["lung", "lymphoma", "prostate", "hepatobiliary", "breast"]
    assert manifest["hard_gate_summary"]["train_thresholds_used_for_validation_and_test"] is True
    assert manifest["top5_source_counts"]["structured_labels"] == manifest["top5_source_counts"]["landmarks"] * 10

    loco_rows = read_csv_rows(out / "derived_splits/top5_loco_manifest.csv")
    assert any(r["subset_name"] == "top5_loco_lung" and r["loco_partition"] == "test_ood" and r["benchmark_cancer_type"] == "lung" for r in loco_rows)
    assert all(not (r["subset_name"] == "top5_loco_lung" and r["loco_partition"] == "validation_id" and r["benchmark_cancer_type"] == "lung") for r in loco_rows)
    assert all(r["model_selection_eligible"] != "true" or r["loco_partition"] == "validation_id" for r in loco_rows)

    label_rows = read_csv_rows(out / "derived_splits/top5_label_family_manifest.csv")
    assert any(r["subset_name"] == "top5_label_ward_transition" and r["label_family"] == "ward_transition" for r in label_rows)
    assert {"task_name", "horizon_hours", "label_value", "label_row_key"}.issubset(label_rows[0])

    long_rows = read_csv_rows(out / "derived_splits/top5_longitudinal_manifest.csv")
    assert any(r["subset_name"] == "top5_longitudinal_2plus" and r["subject_id"] == "1" for r in long_rows)
    assert any(r["subset_name"] == "top5_late_recurrent_encounter" and r["subject_id"] == "4" for r in long_rows)

    history_rows = read_csv_rows(out / "derived_splits/top5_history_length_manifest.csv")
    assert any(r["subset_name"] == "top5_history_extreme_p90" for r in history_rows)

    taxonomy_rows = read_csv_rows(out / "derived_splits/top5_taxonomy_audit_manifest.csv")
    assert any(r["subset_name"] == "top5_taxonomy_unknown_unmapped_audit" and r["subject_id"] == "6" for r in taxonomy_rows)

    pilot_subjects = read_csv_rows(out / "derived_splits/audits/pilot_sampled_subject_ids.csv")
    pilot_rows = read_csv_rows(out / "derived_splits/top5_pilot_manifest.csv")
    for sampled in pilot_subjects:
        source_landmarks = [r for r in read_csv_rows(out / "derived_splits/top5_main_all_manifest.csv") if r["subject_id"] == sampled["subject_id"]]
        selected_landmarks = [r for r in pilot_rows if r["subject_id"] == sampled["subject_id"] and r["subset_name"] == "top5_pilot_N_subjects_all_landmarks"]
        assert len(selected_landmarks) == len(source_landmarks)
