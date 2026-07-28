import json
import re
import subprocess
import sys
from pathlib import Path

from test_benchmark_tasks_v1 import make_benchmark_inputs_fixture, require_duckdb, run_tasks_builder

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "build_benchmark_eval_pilot_v1.py"
FREEZE_SCRIPT = ROOT / "scripts" / "freeze_benchmark_tasks_v1.py"


def read_json(path: Path):
    return json.loads(path.read_text())


def tree_fingerprint(path: Path):
    return {
        str(p.relative_to(path)): (p.stat().st_size, p.stat().st_mtime_ns)
        for p in sorted(path.rglob("*"))
        if p.is_file()
    }


def run_eval_builder(input_root: Path, output_dir: Path, *extra):
    cmd = [
        sys.executable,
        str(SCRIPT),
        "--input-root",
        str(input_root),
        "--output-dir",
        str(output_dir),
        "--random-seed",
        "42",
        "--prompt-review-count",
        "14",
        "--adjudication-validation-count",
        "6",
        "--adjudication-test-count",
        "8",
        *extra,
    ]
    return subprocess.run(cmd, cwd=ROOT, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)


def make_tasks_fixture(tmp_path: Path) -> Path:
    input_root = make_benchmark_inputs_fixture(tmp_path)
    tasks_root = tmp_path / "benchmark_tasks_v1"
    run_tasks_builder(input_root, tasks_root, "--eval-pilot-per-split", "20", "--max-prompt-events", "4")
    return tasks_root


def test_eval_pilot_outputs_and_hard_gates(tmp_path):
    require_duckdb()
    tasks_root = make_tasks_fixture(tmp_path)
    before = tree_fingerprint(tasks_root)
    out = tmp_path / "benchmark_eval_pilot_v1"

    run_eval_builder(tasks_root, out)

    assert tree_fingerprint(tasks_root) == before
    assert not (out / "_duckdb_tmp").exists()
    assert not (tmp_path / ".tmp").exists()
    for name in [
        "benchmark_tasks_v1_freeze_decision.md",
        "benchmark_tasks_v1_manifest.json",
        "SHA256SUMS.benchmark_tasks_v1.txt",
        "reports/benchmark_tasks_v1_readiness_report.md",
        "eval_pilot_task_card.md",
        "eval_pilot_sample_review.md",
        "baseline_results_review.md",
        "prompt_quality_review.md",
        "label_quality_review.md",
        "patient_level_metric_table.parquet",
        "model_eval_smoke_skipped.json",
        "expert_adjudication_packet/packet_manifest.json",
        "benchmark_eval_pilot_v1_report.md",
        "benchmark_eval_pilot_v1_manifest.json",
    ]:
        assert (out / name).exists(), name

    freeze = read_json(out / "benchmark_tasks_v1_manifest.json")
    manifest = read_json(out / "benchmark_eval_pilot_v1_manifest.json")
    assert freeze["freeze_status"] == "APPROVED"
    assert freeze["primary_metric_level"] == "patient_macro"
    assert manifest["upstream_immutability_check"] == "passed"
    assert manifest["test_split_tuning_policy"] == "no_test_tuning"
    assert manifest["model_eval_status"] == "skipped"
    hard = freeze["hard_gate_summary"]
    assert hard["label_v2_audit_all_passed"] is True
    assert hard["prompt_v2_leakage_audit_all_passed"] is True
    assert hard["future_event_violations"] == 0
    assert hard["label_input_overlap_violations"] == 0


def test_checksum_scope_and_verify_only(tmp_path):
    tasks_root = make_tasks_fixture(tmp_path)
    out = tmp_path / "eval"
    run_eval_builder(tasks_root, out)

    rows = []
    for line in (out / "SHA256SUMS.benchmark_tasks_v1.txt").read_text().splitlines():
        digest, rel = line.split(None, 1)
        rows.append((digest, rel.strip()))
        assert re.fullmatch(r"[0-9a-f]{64}", digest)
        assert not Path(rel.strip()).is_absolute()
    paths = [rel for _, rel in rows]
    assert paths == sorted(paths)
    assert "SHA256SUMS.benchmark_tasks_v1.txt" not in "\n".join(paths)
    assert not any(p.endswith(".tmp") or p.endswith(".partial") or Path(p).name.startswith("._") for p in paths)
    assert any("benchmark_tasks_v1/structured_labels_v2.parquet" in p for p in paths)
    assert any("benchmark_eval_pilot_v1" in p or "/eval/" in p for p in paths)

    freeze = read_json(out / "benchmark_tasks_v1_manifest.json")
    assert freeze["checksum_scope"]["scope_a"] == "pre_existing_benchmark_tasks_v1_source_artifacts"
    assert freeze["checksum_scope"]["scope_b"] == "generated_benchmark_eval_pilot_v1_freeze_review_metadata"
    assert freeze["checksum_path_order"] == "lexicographic_posix_root_relative"
    assert freeze["checksum_hash"] == "sha256_content"
    assert freeze["checksum_count"] == len(rows)

    subprocess.run(
        [
            sys.executable,
            str(FREEZE_SCRIPT),
            "--input-root",
            str(tasks_root),
            "--output-dir",
            str(out),
            "--verify-only",
        ],
        cwd=ROOT,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True,
    )
    latest = read_json(out / "checksum_verification_latest.json")
    assert latest["status"] == "verified"


def test_expert_packet_separates_prompt_visible_and_hidden_labels(tmp_path):
    duckdb = require_duckdb()
    tasks_root = make_tasks_fixture(tmp_path)
    out = tmp_path / "eval"
    run_eval_builder(tasks_root, out)
    con = duckdb.connect(database=":memory:")
    visible_path = out / "expert_adjudication_packet" / "test_gold_starter" / "prompt_visible_examples.parquet"
    hidden_path = out / "expert_adjudication_packet" / "test_gold_starter" / "hidden_labels.parquet"
    visible_cols = [r[0] for r in con.execute(f"DESCRIBE SELECT * FROM read_parquet('{visible_path}')").fetchall()]
    hidden_cols = [r[0] for r in con.execute(f"DESCRIBE SELECT * FROM read_parquet('{hidden_path}')").fetchall()]
    assert "label_value" not in visible_cols
    assert "task_family" not in visible_cols
    assert "label_value" in hidden_cols
    assert con.execute(f"SELECT count(*) FROM read_parquet('{visible_path}') WHERE regexp_matches(lower(prompt_text), 'label_value|future_landmark|target_landmark')").fetchone()[0] == 0
