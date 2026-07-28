import csv
import importlib.util
import json
import subprocess
import sys
from pathlib import Path

from test_benchmark_tasks_v1 import require_duckdb

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "build_workflow_demos_v1.py"


def read_json(path: Path):
    return json.loads(path.read_text())


def load_builder_module():
    spec = importlib.util.spec_from_file_location("build_workflow_demos_v1", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def tree_fingerprint(path: Path):
    return {
        str(p.relative_to(path)): (p.stat().st_size, p.stat().st_mtime_ns)
        for p in sorted(path.rglob("*"))
        if p.is_file()
    }


def write_parquet_from_rows(conn, rows, path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    csv_path = path.with_suffix(path.suffix + ".csv")
    with csv_path.open("w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    conn.execute(f"COPY (SELECT * FROM read_csv_auto('{str(csv_path).replace("'", "''")}', header=true, all_varchar=true)) TO '{str(path).replace("'", "''")}' (FORMAT PARQUET)")
    csv_path.unlink()


def case_specs(include_case6=True):
    rows = [
        ("case_001", "lm_case_001", "validation", "admission_start", "provider_ordering", "future_provider_order", 24, "true", 3, "2180-01-01 00:00:00"),
        ("case_002", "lm_case_002", "validation", "pre_order_poe", "provider_ordering", "future_provider_order", 6, "true", 11, "2180-01-02 05:59:59"),
        ("case_003", "lm_case_003", "test", "lab_result_bucket", "diagnostic_monitoring", "future_lab_result_bucket", 6, "true", 13, "2180-01-03 06:00:00"),
        ("case_004", "lm_case_004", "test", "pre_order_pharmacy", "medication_management", "future_medication_order", 24, "true", 9, "2180-01-04 07:59:59"),
        ("case_005", "lm_case_005", "test", "icu_discharge", "icu_escalation", "future_icu_admission", 24, "true", 12, "2180-01-05 08:00:00"),
    ]
    if include_case6:
        rows.append(("case_006", "lm_case_006", "test", "ward_transfer_in", "ward_care_transition", "future_ward_transfer", 24, "true", 8, "2180-01-06 09:00:00"))
    return rows


def make_fixture(tmp_path: Path, *, future_event=False, label_overlap=False, include_case6=True, validation_only_ward=False, omit_case6_from_pilot=False, invalid_case1_filter=False, raw_secret_in_prompt=False):
    duckdb = require_duckdb()
    conn = duckdb.connect(database=":memory:")
    split_root = tmp_path / "split"
    input_root = tmp_path / "benchmark_inputs_v1"
    tasks_root = tmp_path / "benchmark_tasks_v1"
    eval_root = tmp_path / "benchmark_eval_pilot_v1"
    model_root = tmp_path / "endpoint_20"
    for root in [split_root, input_root, tasks_root, eval_root, model_root]:
        root.mkdir(parents=True, exist_ok=True)

    specs = case_specs(include_case6=include_case6)
    if validation_only_ward:
        specs.append(("case_006_cross", "lm_case_006_cross", "validation", "ward_transfer_in", "ward_care_transition", "future_ward_transfer", 24, "true", 8, "2180-01-07 09:00:00"))

    examples = []
    events = []
    labels = []
    prompts = []
    pilot = []
    cancer_rows = []
    admission_rows = []
    baseline_metrics = []
    model_preds = []
    for idx, (case_id, lm, split, ltype, family, task_name, horizon, label_value, input_count, ltime) in enumerate(specs, start=1):
        sid = str(10000000 + idx)
        hadm = str(20000000 + idx)
        stay = str(30000000 + idx) if "icu" in ltype else ""
        examples.append({
            "schema_version": "benchmark_inputs_v1",
            "landmark_id": lm,
            "subject_id": sid,
            "hadm_id": hadm,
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
            "input_event_count": input_count,
            "max_input_event_time": ltime,
            "future_event_exclusion_passed": "true",
            "source_freeze_manifest_sha256": "fixture",
            "is_evaluation_landmark": "false" if invalid_case1_filter and case_id == "case_001" else "true",
            "benchmark_stratum": "audit_only" if invalid_case1_filter and case_id == "case_001" else "inpatient_core",
        })
        event_time = "2181-01-01 00:00:00" if future_event and case_id == "case_001" else ltime
        for eidx in range(3):
            event_id = "target-overlap" if label_overlap and case_id == "case_002" and eidx == 0 else f"event-{lm}-{eidx}"
            events.append({
                "landmark_id": lm,
                "event_source_table": ["landmark_context", "patients", "admissions"][eidx],
                "event_id": event_id,
                "subject_id": sid,
                "hadm_id": hadm,
                "stay_id": stay,
                "event_available_time": event_time,
                "event_original_time_column": "fixture_time",
                "source_time_quality": "fixture",
                "event_payload_json": json.dumps({"subject_id": sid, "hadm_id": hadm, "landmark_type": ltype}),
                "included_in_prompt": "true",
                "source_rank": eidx,
                "provenance_hash": f"prov-{lm}-{eidx}",
            })
        target_ids = "target-overlap" if label_overlap and case_id == "case_002" else f"future-{lm}"
        labels.append({
            "schema_version": "benchmark_tasks_v1",
            "label_version": "structured_labels_v2",
            "landmark_id": lm,
            "subject_id": sid,
            "hadm_id": hadm,
            "stay_id": stay,
            "temporal_split": split,
            "landmark_type": ltype,
            "landmark_time": ltime,
            "task_family": family,
            "task_name": task_name,
            "horizon_hours": horizon,
            "label_value": label_value,
            "positive_target_count": 1,
            "first_target_time": "2180-01-10 00:00:00",
            "last_target_time": "2180-01-10 00:00:00",
            "target_landmark_ids": target_ids,
            "target_landmark_types": "future_target",
            "label_source": "future_benchmark_landmarks",
            "label_source_version": "benchmark_inputs_v1",
            "label_generation_config_json": "{}",
        })
        prompts.append({
            "schema_version": "benchmark_tasks_v1",
            "prompt_template_version": "v2",
            "landmark_id": lm,
            "subject_id": sid,
            "hadm_id": hadm,
            "stay_id": stay,
            "temporal_split": split,
            "landmark_type": ltype,
            "landmark_time": ltime,
            "prompt_text": (f"Header: subject_id: {sid}; hadm_id: {hadm}; stay_id: {stay}; current time {ltime}. Use only visible state." + (" Authorization: Bearer sk-fixturesecret" if raw_secret_in_prompt and case_id == "case_001" else "")),
            "prompt_provenance_json": "{}",
            "input_event_count": input_count,
            "max_input_event_time": ltime,
            "visible_source_tables": "patients,admissions,landmark_context",
            "contains_forbidden_token_flag": "false",
            "future_timestamp_violation_flag": "false",
            "source_prompt_sha256": f"sha-{lm}",
        })
        if not (omit_case6_from_pilot and case_id == "case_006"):
            pilot.append({
                "schema_version": "benchmark_tasks_v1",
                "sample_version": "eval_pilot_v1",
                "random_seed": 42,
                "landmark_id": lm,
                "subject_id": sid,
                "hadm_id": hadm,
                "stay_id": stay,
                "temporal_split": split,
                "landmark_type": ltype,
                "landmark_time": ltime,
                "task_family": family,
                "task_name": task_name,
                "horizon_hours": horizon,
                "label_value": label_value,
                "input_event_count": input_count,
                "icu_context_flag": "true" if "icu" in ltype else "false",
                "input_event_count_bin": "fixture",
                "sample_stratum": f"{split}|{family}|{task_name}|{horizon}|{label_value}|{ltype}",
                "prompt_v2_sha256": f"sha-{lm}",
                "sample_rank": idx,
            })
        cancer_rows.append({
            "schema_version": "mimic_split_v2", "subject_id": sid, "hadm_id": hadm, "active_cancer_flag": "true", "cancer_group": "non_metastatic_solid", "metastatic_flag": "false", "hematologic_flag": "false", "history_only_flag": "false", "borderline_code_flag": "false", "borderline_code_group": "NULL", "icd9_active_count": "0", "icd10_active_count": "1", "history_icd_count": "0", "borderline_icd_count": "0", "active_icd_codes": "C000", "history_icd_codes": "", "borderline_icd_codes": "", "raw_icd_codes": "C000", "dictionary_unmatched_count": "0"
        })
        admission_rows.append({
            "schema_version": "mimic_split_v2", "subject_id": sid, "hadm_id": hadm, "admittime": "2180-01-01T00:00:00", "dischtime": "2180-01-11T00:00:00", "anchor_year": "2180", "anchor_year_group": "2017 - 2019", "deid_admit_year": "2180", "estimated_year_lower": "2017", "estimated_year_mid": "2018", "estimated_year_upper": "2019", "estimated_era_lower": "validation_2017_2019", "estimated_era_mid": "validation_2017_2019" if split == "validation" else "test_2020_2022", "estimated_era_upper": "2019", "ambiguous_era_flag": "false", "temporal_split": split, "admission_role": "scored_eval", "eligible_active_cancer_flag": "true"
        })
        for baseline in ["train_prior_by_task", "train_prior_by_landmark_type"]:
            baseline_metrics.append({"baseline": baseline, "metric_level": "patient_macro", "temporal_split": split, "task_family": family, "task_name": task_name, "horizon_hours": horizon, "positive_rate": 0.5, "brier_score": 0.25, "log_loss_clipped": 0.7, "n_examples": 1, "n_subjects": 1, "n_admissions": 1, "auroc_if_computable": 0.5, "auprc_if_computable": 0.5, "balanced_accuracy_at_train_prevalence_threshold": 0.5, "noncomputable_reason": "fixture"})
        if case_id == "case_001":
            model_preds.append({"schema_version": "benchmark_model_eval_smoke_v1", "prediction_kind": "model", "model_or_baseline": "fixture_model", "landmark_id": lm, "subject_id": sid, "hadm_id": hadm, "stay_id": stay, "temporal_split": split, "landmark_type": ltype, "landmark_time": ltime, "task_family": family, "task_name": task_name, "horizon_hours": horizon, "label_value": label_value, "prediction": 0.42, "prediction_source": "fixture", "n_train_source": 1})

    write_parquet_from_rows(conn, examples, input_root / "benchmark_examples.parquet")
    write_parquet_from_rows(conn, events, input_root / "benchmark_input_events.parquet")
    write_parquet_from_rows(conn, labels, tasks_root / "structured_labels_v2.parquet")
    write_parquet_from_rows(conn, prompts, tasks_root / "rendered_prompts_v2.parquet")
    write_parquet_from_rows(conn, pilot, tasks_root / "eval_pilot_sample.parquet")
    write_parquet_from_rows(conn, model_preds or [dict(model_preds)], model_root / "model_eval_predictions.parquet") if model_preds else None
    conn.close()

    (input_root / "future_event_exclusion_audit.json").write_text(json.dumps({"schema_version": "benchmark_inputs_v1", "all_passed": True}, indent=2))
    (tasks_root / "label_v2_audit.json").write_text(json.dumps({"all_passed": True, "label_input_overlap_violations": 0, "future_target_time_violations": 0, "zero_positive_family_violations": 0}, indent=2))
    (tasks_root / "prompt_v2_leakage_audit.json").write_text(json.dumps({"all_passed": True, "future_event_violations": 0, "outcome_or_billing_token_violations": 0}, indent=2))
    (tasks_root / "task_manifest.json").write_text(json.dumps({"schema_version": "benchmark_tasks_v1", "prompt_template_version": "v2", "immutability_checks": {"input_root_unchanged": True}}, indent=2))
    (tasks_root / "baseline_results_v1.json").write_text(json.dumps({"baseline_version": "baseline_results_v1", "baselines": ["train_prior_by_task", "train_prior_by_landmark_type"], "metrics": baseline_metrics}, indent=2))
    (tasks_root / "gold_adjudication_rubric_v1.md").write_text("Fixture rubric")
    (eval_root / "benchmark_eval_pilot_v1_manifest.json").write_text(json.dumps({"schema_version": "benchmark_eval_pilot_v1", "upstream_immutability_check": "passed", "pilot_sample_rows": len(pilot)}, indent=2))
    (eval_root / "benchmark_eval_pilot_v1_report.md").write_text("# fixture eval pilot report")
    (eval_root / "expert_adjudication_packet").mkdir()
    (eval_root / "expert_adjudication_packet" / "packet_manifest.json").write_text("{}")
    (split_root / "run_manifest.json").write_text(json.dumps({"schema_version": "mimic_split_v2", "evaluation_window_policy": "strict_admission"}, indent=2))
    (split_root / "split_audit_metrics.json").write_text(json.dumps({"window_audit": {"outside_window_evaluation_landmarks": 0}}, indent=2))
    (split_root / "benchmark_freeze_readiness_review.md").write_text("SCHEMA_VERSION == mimic_split_v2\noutside_window_evaluation_landmarks == 0\nstrict_admission")
    for path, rows in [(split_root / "cancer_admissions.csv", cancer_rows), (split_root / "admission_split_temporal.csv", admission_rows)]:
        with path.open("w", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=list(rows[0]))
            writer.writeheader()
            writer.writerows(rows)
    (model_root / "endpoint_request_telemetry_summary.json").write_text(json.dumps({"row_count": len(model_preds), "failed_request_count": 0, "parse_failure_count": 0, "retry_rate": 0, "transient_error_rate": 0, "structured_output_mode": "fixture"}, indent=2))
    (model_root / "stage_gate_decision.json").write_text(json.dumps({"stage_name": "fixture", "next_stage_allowed": True, "failed_gates": []}, indent=2))
    return split_root, input_root, tasks_root, eval_root, model_root


def run_builder(split_root, input_root, tasks_root, eval_root, output_root, model_root=None, *extra, check=True):
    cmd = [
        sys.executable, str(SCRIPT),
        "--split-root", str(split_root),
        "--input-root", str(input_root),
        "--tasks-root", str(tasks_root),
        "--eval-pilot-root", str(eval_root),
        "--output-root", str(output_root),
        "--random-seed", "42",
        "--redaction-salt", "fixture-salt",
        *extra,
    ]
    if model_root is not None:
        cmd.extend(["--optional-model-root", str(model_root)])
    return subprocess.run(cmd, cwd=ROOT, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=check)


def test_workflow_demos_success_redaction_model_and_verify_only(tmp_path):
    split_root, input_root, tasks_root, eval_root, model_root = make_fixture(tmp_path)
    before = {"split": tree_fingerprint(split_root), "input": tree_fingerprint(input_root), "tasks": tree_fingerprint(tasks_root), "eval": tree_fingerprint(eval_root)}
    out = tmp_path / "workflow_demos_v1"
    run_builder(split_root, input_root, tasks_root, eval_root, out, model_root)
    assert {"split": tree_fingerprint(split_root), "input": tree_fingerprint(input_root), "tasks": tree_fingerprint(tasks_root), "eval": tree_fingerprint(eval_root)} == before
    for name in ["workflow_demos_manifest.json", "workflow_demos_overview.md", "candidate_cases.parquet", "candidate_selection_audit.json", "workflow_demo_leakage_audit.json", "workflow_demo_redaction_check.json", "workflow_demos_completion_audit.json", "SHA256SUMS.workflow_demos_v1.txt", "checksum_verification_latest.json"]:
        assert (out / name).exists(), name
    manifest = read_json(out / "workflow_demos_manifest.json")
    assert manifest["selected_case_count"] == 6
    assert read_json(out / "workflow_demo_leakage_audit.json")["all_passed"] is True
    assert read_json(out / "workflow_demo_redaction_check.json")["passed"] is True
    assert read_json(out / "workflow_demos_completion_audit.json")["passed"] is True
    assert read_json(out / "case_001_admission_start_validation" / "model_prediction.json")["available"] is True
    prompt = (out / "case_001_admission_start_validation" / "prompt_v2.txt").read_text()
    assert "10000001" not in prompt and "subject_id" not in prompt
    subprocess.run([sys.executable, str(SCRIPT), "--output-root", str(out), "--verify-only"], cwd=ROOT, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)


def test_future_event_violation_fails(tmp_path):
    split_root, input_root, tasks_root, eval_root, model_root = make_fixture(tmp_path, future_event=True)
    bad = run_builder(split_root, input_root, tasks_root, eval_root, tmp_path / "bad", model_root, check=False)
    assert bad.returncode != 0
    assert "Workflow demo hard gates failed" in bad.stderr or "Completion audit failed" in bad.stderr


def test_label_input_overlap_fails(tmp_path):
    split_root, input_root, tasks_root, eval_root, model_root = make_fixture(tmp_path, label_overlap=True)
    bad = run_builder(split_root, input_root, tasks_root, eval_root, tmp_path / "bad_overlap", model_root, check=False)
    assert bad.returncode != 0
    assert "Workflow demo hard gates failed" in bad.stderr or "Completion audit failed" in bad.stderr


def test_verify_only_detects_corruption(tmp_path):
    split_root, input_root, tasks_root, eval_root, model_root = make_fixture(tmp_path)
    out = tmp_path / "workflow_demos_v1"
    run_builder(split_root, input_root, tasks_root, eval_root, out, model_root)
    report = out / "case_001_admission_start_validation" / "case_report.md"
    report.write_text(report.read_text() + "\ncorruption\n")
    bad = subprocess.run([sys.executable, str(SCRIPT), "--output-root", str(out), "--verify-only"], cwd=ROOT, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    assert bad.returncode != 0
    assert "Checksum verification failed" in bad.stderr


def test_missing_role_drops_without_cross_split_substitution(tmp_path):
    split_root, input_root, tasks_root, eval_root, model_root = make_fixture(tmp_path, include_case6=False, validation_only_ward=True)
    out = tmp_path / "workflow_demos_v1"
    run_builder(split_root, input_root, tasks_root, eval_root, out, model_root)
    audit = read_json(out / "candidate_selection_audit.json")
    assert audit["selected_case_count"] == 5
    dropped = [r for r in audit["role_audits"] if r["case_id"] == "case_006"]
    assert dropped and dropped[0]["status"] == "dropped_no_split_preserving_candidate"
    assert audit["split_preserving_substitution_check"] == "passed"


def test_full_fallback_when_pilot_lacks_role(tmp_path):
    split_root, input_root, tasks_root, eval_root, model_root = make_fixture(tmp_path, omit_case6_from_pilot=True)
    out = tmp_path / "workflow_demos_v1"
    run_builder(split_root, input_root, tasks_root, eval_root, out, model_root)
    audit = read_json(out / "candidate_selection_audit.json")
    case6 = [r for r in audit["role_audits"] if r["case_id"] == "case_006"][0]
    assert case6["status"] == "selected"
    assert case6["selection_source"] == "full_fallback"
    assert case6["selected_split"] == "test"


def test_rejects_non_evaluation_non_inpatient_core_rows(tmp_path):
    split_root, input_root, tasks_root, eval_root, model_root = make_fixture(tmp_path, invalid_case1_filter=True)
    out = tmp_path / "invalid_filter_substitution"
    run_builder(split_root, input_root, tasks_root, eval_root, out, model_root)
    audit = read_json(out / "candidate_selection_audit.json")
    selected_ids = {r.get("selected_landmark_id") for r in audit["role_audits"] if r.get("status") == "selected"}
    assert "lm_case_001" not in selected_ids
    assert read_json(out / "workflow_demo_leakage_audit.json")["hard_gates"]["all_cases_main_filter_ok"] is True


def test_pre_order_trigger_leakage_is_explicitly_detected(tmp_path):
    split_root, input_root, tasks_root, eval_root, model_root = make_fixture(tmp_path, label_overlap=True)
    bad = run_builder(split_root, input_root, tasks_root, eval_root, tmp_path / "bad_preorder", model_root, check=False)
    assert bad.returncode != 0
    leak = read_json(tmp_path / "bad_preorder" / "workflow_demo_leakage_audit.json")
    case2 = [r for r in leak["case_checks"] if r["case_id"] == "case_002"][0]
    assert case2["pre_order_trigger_excluded_ok"] is False
    assert leak["hard_gates"]["pre_order_trigger_excluded"] is False


def test_raw_secret_scan_failure(tmp_path):
    split_root, input_root, tasks_root, eval_root, model_root = make_fixture(tmp_path)
    out = tmp_path / "secret_scan"
    run_builder(split_root, input_root, tasks_root, eval_root, out, model_root)
    contaminated = out / "case_001_admission_start_validation" / "case_report.md"
    contaminated.write_text(contaminated.read_text() + "\nAuthorization: Bearer sk-fixturesecret\n")
    module = load_builder_module()
    redaction = module.scan_redaction(out, [])
    assert redaction["passed"] is False
    assert any(f["kind"] == "secret_like_token" for f in redaction["findings"])


def test_deterministic_same_seed_outputs_same_selection(tmp_path):
    split_root, input_root, tasks_root, eval_root, model_root = make_fixture(tmp_path)
    out1 = tmp_path / "out1"
    out2 = tmp_path / "out2"
    run_builder(split_root, input_root, tasks_root, eval_root, out1, model_root)
    run_builder(split_root, input_root, tasks_root, eval_root, out2, model_root)
    audit1 = read_json(out1 / "candidate_selection_audit.json")
    audit2 = read_json(out2 / "candidate_selection_audit.json")
    assert [(r.get("case_id"), r.get("selected_landmark_id"), r.get("selection_source")) for r in audit1["role_audits"]] == [(r.get("case_id"), r.get("selected_landmark_id"), r.get("selection_source")) for r in audit2["role_audits"]]
