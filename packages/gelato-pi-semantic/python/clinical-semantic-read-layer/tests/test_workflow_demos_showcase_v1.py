import csv
import json
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "build_workflow_demos_showcase_v1.py"
REAL_DEMO_ROOT = ROOT / "outputs" / "workflow_demos_v1"


def read_json(path: Path):
    return json.loads(path.read_text())


def write_json(path: Path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n")


def write_csv(path: Path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def tree_fingerprint(path: Path, exclude: Path | None = None):
    files = {}
    excluded = exclude.resolve() if exclude else None
    for child in sorted(p for p in path.rglob("*") if p.is_file()):
        if excluded is not None:
            try:
                child.resolve().relative_to(excluded)
                continue
            except ValueError:
                pass
        stat = child.stat()
        files[child.relative_to(path).as_posix()] = (stat.st_size, stat.st_mtime_ns)
    return files


def make_fixture(tmp_path: Path, *, unsafe_payload: str | None = None):
    root = tmp_path / "workflow_demos_v1"
    root.mkdir()
    write_json(
        root / "workflow_demos_manifest.json",
        {
            "schema_version": "workflow_demos_v1",
            "selected_case_count": 2,
            "main_benchmark_filter": "is_evaluation_landmark == true AND benchmark_stratum == inpatient_core",
            "release_status": "internal_research_demo_not_public_not_clinical",
        },
    )
    write_json(root / "workflow_demo_leakage_audit.json", {"all_passed": True})
    write_json(root / "workflow_demo_redaction_check.json", {"passed": True, "finding_count": 0})
    write_json(root / "workflow_demos_completion_audit.json", {"passed": True})
    write_json(
        root / "candidate_selection_audit.json",
        {
            "split_preserving_substitution_check": "passed",
            "deterministic_candidate_ranking_check": "passed",
            "upstream_immutability_check": "passed",
        },
    )
    for idx, split in [(1, "validation"), (2, "test")]:
        case_dir = root / f"case_{idx:03d}_demo_role_{idx}"
        case_id = f"case_{idx:03d}"
        write_json(
            case_dir / "case_manifest.json",
            {
                "schema_version": "workflow_demos_v1",
                "case_id": case_id,
                "demo_role": f"fixture role {idx}",
                "temporal_split": split,
                "landmark_type": "pre_order_poe" if idx == 1 else "lab_result_bucket",
                "landmark_time": f"2180-01-0{idx} 12:00:00",
                "landmark_id": f"hash-{idx}",
                "patient_demo_id": f"case_{idx:03d}_patient",
                "patient_hash": f"patient_hash_{idx}",
                "admission_demo_id": f"case_{idx:03d}_admission",
                "admission_hash": f"admission_hash_{idx}",
                "stay_demo_id": "not_applicable",
                "stay_hash": "not_applicable",
                "primary_task_family": "provider_ordering" if idx == 1 else "diagnostic_monitoring",
                "primary_task_name": "future_provider_order" if idx == 1 else "future_lab_result_bucket",
                "primary_horizon_hours": 6,
                "primary_label_value": True,
                "selection_source": "eval_pilot",
                "substitution_used": False,
                "model_prediction_available": False,
                "leakage_all_passed": True,
            },
        )
        payload = unsafe_payload if idx == 1 and unsafe_payload is not None else '{"order_type":"Lab <b>escaped</b>"}'
        write_csv(
            case_dir / "prompt_visible_input_events.csv",
            [
                {
                    "event_demo_id": f"{case_id}_event_001",
                    "event_source_table": "poe",
                    "event_available_time": f"2180-01-0{idx} 11:00:00",
                    "event_original_time_column": "ordertime",
                    "source_time_quality": "ordertime",
                    "source_rank": "1",
                    "provenance_hash": f"prov-{idx}",
                    "event_payload_json_redacted": payload,
                }
            ],
        )
        write_csv(
            case_dir / "hidden_labels_v2.csv",
            [
                {
                    "task_family": "provider_ordering",
                    "task_name": "future_provider_order",
                    "horizon_hours": "6",
                    "label_value": "True",
                    "positive_target_count": "1",
                    "first_target_time": f"2180-01-0{idx} 13:00:00",
                    "last_target_time": f"2180-01-0{idx} 13:00:00",
                    "target_landmark_ids": "future_landmark:abc",
                    "target_landmark_types": "pre_order_poe",
                    "label_source": "future_benchmark_landmarks",
                    "label_source_version": "benchmark_inputs_v1",
                }
            ],
        )
        write_json(
            case_dir / "baseline_predictions.json",
            {
                "case_task": {"task_family": "provider_ordering", "task_name": "future_provider_order"},
                "interpretation": "fixture",
                "matching_patient_macro_baselines": [
                    {"baseline": "train_prior_by_task", "metric_level": "patient_macro", "positive_rate": 0.5, "n_examples": 10}
                ],
            },
        )
        write_json(case_dir / "model_prediction.json", {"available": False, "reason": "fixture", "prediction_rows": []})
        write_json(
            case_dir / "leakage_check.json",
            {
                "all_passed": True,
                "max_input_event_time_ok": True,
                "label_input_overlap_ok": True,
                "prompt_future_timestamp_ok": True,
                "pre_order_trigger_excluded_ok": True,
                "billing_outcome_leakage_ok": True,
                "split_inheritance_ok": True,
            },
        )
        write_json(case_dir / "workflow_trace.json", {"workflow_layers": ["prompt_visible_input", "hidden_label"]})
        (case_dir / "case_report.md").write_text("# Fixture case\n")
        (case_dir / "prompt_v2.txt").write_text("Fixture prompt\n")
        (case_dir / "expert_review_form.md").write_text("# Expert review\n")
    return root


def run_builder(demo_root: Path, output_dir: Path, *extra, check=True):
    cmd = [sys.executable, str(SCRIPT), "--demo-root", str(demo_root), "--output-dir", str(output_dir), *extra]
    return subprocess.run(cmd, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=check)


def test_showcase_generation_and_verify_only(tmp_path):
    demo_root = make_fixture(tmp_path)
    output_dir = demo_root / "web"
    result = run_builder(demo_root, output_dir)
    assert "generated" in result.stdout
    for rel in [
        "index.html",
        "styles.css",
        "showcase_data.json",
        "showcase_manifest.json",
        "showcase_audit.json",
        "SHA256SUMS.workflow_demos_showcase_v1.txt",
        "checksum_verification_latest.json",
    ]:
        assert (output_dir / rel).exists()
    audit = read_json(output_dir / "showcase_audit.json")
    assert audit["passed"] is True
    data = read_json(output_dir / "showcase_data.json")
    assert data["selected_case_count"] == 2
    assert "project_progress" in data
    assert data["project_progress"]["stages"]
    assert data["project_progress"]["metrics"]
    assert run_builder(demo_root, output_dir, "--verify-only").returncode == 0


def test_index_contains_required_sections_and_escapes_payload(tmp_path):
    demo_root = make_fixture(tmp_path)
    output_dir = demo_root / "web"
    run_builder(demo_root, output_dir)
    html = (output_dir / "index.html").read_text()
    assert "Internal research use only" in html
    assert "not clinical advice" in html
    assert 'id="language-toggle"' in html
    assert ">中文</button>" in html
    assert "仅限内部研究使用。" in html
    assert "基准项目进展仪表盘" in html
    assert "Pipeline timeline" in html
    assert "Key scale metrics" in html
    assert "Verification gates" in html
    assert "Artifact map" in html
    assert "Recommended next steps" in html
    assert "workflow_demos_showcase_language" in html
    assert "is_evaluation_landmark == true AND benchmark_stratum == inpatient_core" in html
    assert "Prompt-visible state preview" in html
    assert "Hidden labels / observed future events" in html
    assert "not prompt-visible" in html
    assert "Leakage and safety checks" in html
    assert "../case_001_demo_role_1/case_report.md" in html
    assert "<b>escaped</b>" not in html
    assert "&lt;b&gt;escaped&lt;/b&gt;" in html


def test_redaction_scan_rejects_raw_identifier_in_generated_text(tmp_path):
    demo_root = make_fixture(tmp_path, unsafe_payload='{"subject_id": 12345678}')
    output_dir = demo_root / "web"
    result = run_builder(demo_root, output_dir, check=False)
    assert result.returncode != 0
    assert "Showcase audit failed" in (result.stderr + result.stdout)
    audit = read_json(output_dir / "showcase_audit.json")
    assert audit["passed"] is False
    assert audit["generated_redaction_scan"]["finding_count"] >= 1


def test_redaction_scan_rejects_secret_in_generated_text(tmp_path):
    demo_root = make_fixture(tmp_path, unsafe_payload='{"token": "Authorization: Bearer sk-fixturesecret"}')
    output_dir = demo_root / "web"
    result = run_builder(demo_root, output_dir, check=False)
    assert result.returncode != 0
    assert "Showcase audit failed" in (result.stderr + result.stdout)


def test_verify_only_fails_after_checksum_mutation(tmp_path):
    demo_root = make_fixture(tmp_path)
    output_dir = demo_root / "web"
    run_builder(demo_root, output_dir)
    (output_dir / "index.html").write_text((output_dir / "index.html").read_text() + "\n<!-- mutated -->\n")
    result = run_builder(demo_root, output_dir, "--verify-only", check=False)
    assert result.returncode != 0
    assert "Checksum verification failed" in (result.stderr + result.stdout)


def test_verify_only_fails_when_unchecksummed_file_is_added(tmp_path):
    demo_root = make_fixture(tmp_path)
    output_dir = demo_root / "web"
    run_builder(demo_root, output_dir)
    (output_dir / "unexpected.json").write_text("{}\n")
    result = run_builder(demo_root, output_dir, "--verify-only", check=False)
    assert result.returncode != 0
    assert "entry_set_or_order_mismatch" in (result.stderr + result.stdout)


def test_refuses_to_use_demo_root_as_output_dir(tmp_path):
    demo_root = make_fixture(tmp_path)
    result = run_builder(demo_root, demo_root, check=False)
    assert result.returncode != 0
    assert "dedicated showcase directory" in (result.stderr + result.stdout)
    assert (demo_root / "workflow_demos_manifest.json").exists()


def test_real_workflow_demo_packet_smoke_if_available():
    if not (REAL_DEMO_ROOT / "workflow_demos_manifest.json").exists():
        return
    output_dir = REAL_DEMO_ROOT / "web"
    before = tree_fingerprint(REAL_DEMO_ROOT, exclude=output_dir)
    run_builder(REAL_DEMO_ROOT, output_dir)
    after = tree_fingerprint(REAL_DEMO_ROOT, exclude=output_dir)
    assert before == after
    assert run_builder(REAL_DEMO_ROOT, output_dir, "--verify-only").returncode == 0
    data = read_json(output_dir / "showcase_data.json")
    assert data["selected_case_count"] == 6
    progress = data["project_progress"]
    assert len(progress["stages"]) >= 6
    assert any(row["label"] == "Main inpatient-core landmarks" for row in progress["metrics"])
    assert any(row["label"] == "Rendered prompts" for row in progress["metrics"])
    audit = read_json(output_dir / "showcase_audit.json")
    assert audit["passed"] is True
    assert audit["generated_redaction_scan"]["finding_count"] == 0
