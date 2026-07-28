import csv
import io
import importlib.util
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.error import HTTPError

import pytest

from test_benchmark_eval_pilot_v1 import make_tasks_fixture, run_eval_builder, tree_fingerprint
from test_benchmark_tasks_v1 import require_duckdb

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "build_benchmark_model_eval_smoke_v1.py"


def read_json(path: Path):
    return json.loads(path.read_text())


def make_eval_fixture(tmp_path: Path):
    tasks_root = make_tasks_fixture(tmp_path)
    eval_root = tmp_path / "benchmark_eval_pilot_v1"
    run_eval_builder(tasks_root, eval_root)
    return tasks_root, eval_root


def run_smoke(benchmark_root: Path, eval_root: Path, output_root: Path, *extra, check=True):
    cmd = [
        sys.executable,
        str(SCRIPT),
        "--benchmark-root",
        str(benchmark_root),
        "--eval-pilot-root",
        str(eval_root),
        "--output-root",
        str(output_root),
        "--random-seed",
        "42",
        "--validation-count",
        "6",
        "--test-count",
        "8",
        "--adjudication-validation-count",
        "3",
        "--adjudication-test-count",
        "4",
        *extra,
    ]
    return subprocess.run(cmd, cwd=ROOT, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=check)


def parquet_glob(path: Path) -> str:
    return str((path / "*.parquet") if path.is_dir() else path).replace("'", "''")


def load_builder_module():
    spec = importlib.util.spec_from_file_location("build_benchmark_model_eval_smoke_v1", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def make_openai_direct_fixture(tmp_path: Path, conn):
    conn.execute("""
        CREATE TEMP TABLE selected_sample AS
        SELECT *
        FROM (
          VALUES
            ('lm-1', 101::BIGINT, 1001::BIGINT, NULL::BIGINT, 'validation', 'admission_start', TIMESTAMP '2150-01-01 00:00:00', 'provider_ordering', 'next_order', 24, TRUE),
            ('lm-2', 102::BIGINT, 1002::BIGINT, NULL::BIGINT, 'test', 'fixed_24h_interval', TIMESTAMP '2150-01-02 00:00:00', 'diagnostic_monitoring', 'next_lab', 24, FALSE)
        ) AS t(landmark_id, subject_id, hadm_id, stay_id, temporal_split, landmark_type, landmark_time, task_family, task_name, horizon_hours, label_value)
    """)
    benchmark_root = tmp_path / "benchmark_tasks_v1"
    prompts_dir = benchmark_root / "rendered_prompts_v2.parquet"
    prompts_dir.mkdir(parents=True)
    conn.execute(f"""
        COPY (
          SELECT * FROM (
            VALUES
              ('lm-1', 'prompt one'),
              ('lm-2', 'prompt two')
          ) AS t(landmark_id, prompt_text)
        ) TO '{str(prompts_dir / "validation.parquet").replace("'", "''")}' (FORMAT PARQUET)
    """)
    return benchmark_root


def test_no_config_smoke_outputs_metrics_and_immutability(tmp_path):
    duckdb = require_duckdb()
    tasks_root, eval_root = make_eval_fixture(tmp_path)
    before_tasks = tree_fingerprint(tasks_root)
    before_eval = tree_fingerprint(eval_root)
    out = tmp_path / "model_eval_smoke"

    run_smoke(tasks_root, eval_root, out)

    assert tree_fingerprint(tasks_root) == before_tasks
    assert tree_fingerprint(eval_root) == before_eval
    assert not (out / "_duckdb_tmp").exists()
    for name in [
        "run_manifest.json",
        "input_artifact_checksums.json",
        "deterministic_baseline_predictions.parquet",
        "deterministic_baseline_metrics.json",
        "validation_metrics.json",
        "test_metrics.json",
        "primary_metric_summary.json",
        "failure_cases.parquet",
        "smoke_report.md",
        "model_eval_skipped.json",
        "expert_adjudication_packet/README.md",
        "expert_adjudication_packet/adjudication_cases.parquet",
        "expert_adjudication_packet/adjudication_cases.csv",
        "expert_adjudication_packet/blinded_review_sheet.csv",
        "expert_adjudication_packet/provenance.json",
        "SHA256SUMS.benchmark_model_eval_smoke_v1.txt",
        "checksum_verification_latest.json",
    ]:
        assert (out / name).exists(), name
    assert not (out / "model_eval_predictions.parquet").exists()
    assert not any(p.name.endswith(".tmp") or p.name.endswith(".partial") for p in out.rglob("*"))

    manifest = read_json(out / "run_manifest.json")
    latest = read_json(out / "checksum_verification_latest.json")
    summary = read_json(out / "primary_metric_summary.json")
    assert manifest["schema_version"] == "benchmark_model_eval_smoke_v1"
    assert manifest["model_eval_status"] == "skipped"
    assert manifest["primary_metric_level"] == "patient_macro"
    assert manifest["test_split_tuning_policy"] == "no_test_tuning"
    assert manifest["upstream_immutability_check"] == "passed"
    assert manifest["sample_summary"]["selected_counts"] == {"test": 8, "validation": 6}
    assert latest["status"] == "verified"
    assert summary["primary_metric_level"] == "patient_macro"
    assert {m["temporal_split"] for m in summary["metrics"]} == {"validation", "test"}
    assert {m["model_or_baseline"] for m in summary["metrics"]} == {"train_prior_by_task", "train_prior_by_landmark_type"}
    report_text = (out / "smoke_report.md").read_text().lower()
    assert "internal/private mimic-derived" in report_text
    assert "not public-release-ready" in report_text
    assert "not clinical decision support" in report_text
    assert "test metrics are report-only" in report_text

    con = duckdb.connect(database=":memory:")
    pred_path = parquet_glob(out / "deterministic_baseline_predictions.parquet")
    assert con.execute(f"SELECT count(*) FROM read_parquet('{pred_path}')").fetchone()[0] == 28
    assert con.execute(f"SELECT count(*) FROM read_parquet('{pred_path}') WHERE temporal_split NOT IN ('validation','test')").fetchone()[0] == 0
    assert con.execute(f"SELECT count(*) FROM read_parquet('{pred_path}') WHERE prediction < 0 OR prediction > 1 OR prediction IS NULL").fetchone()[0] == 0


def test_stub_model_config_succeeds_and_bad_config_fails(tmp_path):
    duckdb = require_duckdb()
    tasks_root, eval_root = make_eval_fixture(tmp_path)
    good_config = tmp_path / "stub_model.json"
    good_config.write_text(json.dumps({"runner_type": "stub_constant", "model_name": "fixture_stub", "prediction": 0.7}))
    out = tmp_path / "model_eval_with_stub"

    run_smoke(tasks_root, eval_root, out, "--model-runner-config", str(good_config))

    assert (out / "model_eval_predictions.parquet").exists()
    assert (out / "model_eval_metrics.json").exists()
    assert (out / "model_eval_status.json").exists()
    assert not (out / "model_eval_skipped.json").exists()
    manifest = read_json(out / "run_manifest.json")
    assert manifest["model_eval_status"] == "completed"
    assert manifest["test_split_tuning_policy"] == "no_test_tuning"
    con = duckdb.connect(database=":memory:")
    model_path = parquet_glob(out / "model_eval_predictions.parquet")
    assert con.execute(f"SELECT count(*) FROM read_parquet('{model_path}')").fetchone()[0] == 14
    assert con.execute(f"SELECT min(prediction), max(prediction) FROM read_parquet('{model_path}')").fetchone() == (0.7, 0.7)

    bad_config = tmp_path / "bad_model.json"
    bad_config.write_text(json.dumps({"runner_type": "not_supported"}))
    bad = run_smoke(tasks_root, eval_root, tmp_path / "bad_out", "--model-runner-config", str(bad_config), check=False)
    assert bad.returncode != 0
    assert "Unsupported or bad model runner config" in bad.stderr


def test_openai_chat_completions_runner_uses_env_key_and_parses_probability(tmp_path, monkeypatch):
    duckdb = require_duckdb()
    module = load_builder_module()
    conn = duckdb.connect(database=":memory:")
    benchmark_root = make_openai_direct_fixture(tmp_path, conn)
    config_path = tmp_path / "openai_config.json"
    config_path.write_text(json.dumps({
        "runner_type": "openai_chat_completions",
        "endpoint": "http://example.test/v1/chat/completions",
        "model": "fixture-model",
        "api_key_env": "FIXTURE_MODEL_EVAL_KEY",
        "timeout_seconds": 1,
        "max_tokens": 8,
    }))
    monkeypatch.setenv("FIXTURE_MODEL_EVAL_KEY", "fixture-secret")
    captured = []

    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return b'{"choices":[{"message":{"content":"{\\"probability\\":0.42}"}}]}'

    def fake_urlopen(request, timeout):
        captured.append((request.full_url, request.headers, json.loads(request.data.decode()), timeout))
        return FakeResponse()

    monkeypatch.setattr(module, "urlopen", fake_urlopen)
    output_root = tmp_path / "out"
    output_root.mkdir()

    status = module.run_model_config(conn, benchmark_root, config_path, output_root)

    assert status["runner_type"] == "openai_chat_completions"
    assert status["model_name"] == "fixture-model"
    assert status["api_key_source"] == "env"
    assert "fixture-secret" not in json.dumps(status)
    assert len(captured) == 2
    assert captured[0][0] == "http://example.test/v1/chat/completions"
    assert captured[0][1]["Authorization"] == "Bearer fixture-secret"
    assert captured[0][2]["model"] == "fixture-model"
    model_path = parquet_glob(output_root / "model_eval_predictions.parquet")
    assert conn.execute(f"SELECT count(*) FROM read_parquet('{model_path}')").fetchone()[0] == 2
    assert conn.execute(f"SELECT min(prediction), max(prediction) FROM read_parquet('{model_path}')").fetchone() == (0.42, 0.42)
    telemetry_path = parquet_glob(output_root / "endpoint_request_telemetry.parquet")
    telemetry_row = conn.execute(f"""
        SELECT count(*), min(attempt_count), max(attempt_count),
               min(final_status), min(response_parse_status),
               count(DISTINCT request_hash)
        FROM read_parquet('{telemetry_path}')
    """).fetchone()
    assert telemetry_row == (2, 1, 1, "success", "json_object_probability", 2)
    summary = read_json(output_root / "endpoint_request_telemetry_summary.json")
    assert summary["row_count"] == 2
    assert summary["prediction_row_count"] == 2
    assert summary["failed_request_count"] == 0
    assert summary["telemetry_prediction_anti_join_count"] == 0
    assert summary["prediction_telemetry_anti_join_count"] == 0
    assert summary["duplicate_telemetry_key_count"] == 0
    assert summary["structured_output_mode"] == "json_instruction_fallback_documented"

    secret_summary = module.write_secret_scan_summary(output_root, ["fixture-secret"])
    assert secret_summary["status"] == "passed"
    assert "fixture-secret" not in json.dumps(secret_summary)
    decision = module.write_stage_gate_decision(output_root, {"selected_counts": {"validation": 1, "test": 1}}, status, secret_summary)
    assert decision["next_stage_allowed"] is True
    assert decision["failed_gates"] == []
    assert (output_root / "secret_scan_summary.json").exists()
    assert (output_root / "stage_gate_decision.json").exists()


def test_openai_chat_completions_retry_and_structured_output_telemetry(tmp_path, monkeypatch):
    duckdb = require_duckdb()
    module = load_builder_module()
    conn = duckdb.connect(database=":memory:")
    benchmark_root = make_openai_direct_fixture(tmp_path, conn)
    conn.execute("DELETE FROM selected_sample WHERE landmark_id <> 'lm-1'")
    config_path = tmp_path / "openai_config.json"
    config_path.write_text(json.dumps({
        "runner_type": "openai_chat_completions",
        "endpoint": "http://example.test/v1/chat/completions",
        "model": "fixture-model",
        "api_key_env": "FIXTURE_MODEL_EVAL_KEY",
        "timeout_seconds": 1,
        "max_retries": 1,
        "max_tokens": 8,
        "response_format_json_schema": True,
    }))
    monkeypatch.setenv("FIXTURE_MODEL_EVAL_KEY", "fixture-secret")
    captured_payloads = []

    class FakeResponse:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return b'{"choices":[{"message":{"content":"{\\"probability\\":0.64}"}}]}'

    attempts = {"n": 0}

    def fake_urlopen(request, timeout):
        attempts["n"] += 1
        captured_payloads.append(json.loads(request.data.decode()))
        if attempts["n"] == 1:
            raise HTTPError(request.full_url, 500, "server error", hdrs={}, fp=io.BytesIO(b'{"error":"temporary"}'))
        return FakeResponse()

    monkeypatch.setattr(module, "urlopen", fake_urlopen)
    output_root = tmp_path / "out_retry"
    output_root.mkdir()

    status = module.run_model_config(conn, benchmark_root, config_path, output_root)

    assert attempts["n"] == 2
    assert captured_payloads[0]["response_format"]["type"] == "json_schema"
    assert status["structured_output_mode"] == "json_schema_strict_enabled"
    assert status["structured_output_requested"] is True
    assert status["structured_output_effective"] is True
    telemetry_path = parquet_glob(output_root / "endpoint_request_telemetry.parquet")
    row = conn.execute(f"""
        SELECT attempt_count, transient_error_count, final_status, response_parse_status,
               model_response_latency_ms IS NOT NULL, http_status, structured_output_effective
        FROM read_parquet('{telemetry_path}')
    """).fetchone()
    assert row == (2, 1, "success", "json_schema_probability", True, 200, True)
    summary = read_json(output_root / "endpoint_request_telemetry_summary.json")
    assert summary["retry_rows"] == 1
    assert summary["transient_error_count"] == 1


def test_openai_chat_completions_parse_failure_fails_closed(tmp_path, monkeypatch):
    duckdb = require_duckdb()
    module = load_builder_module()
    conn = duckdb.connect(database=":memory:")
    benchmark_root = make_openai_direct_fixture(tmp_path, conn)
    conn.execute("DELETE FROM selected_sample WHERE landmark_id <> 'lm-1'")
    config_path = tmp_path / "openai_config.json"
    config_path.write_text(json.dumps({
        "runner_type": "openai_chat_completions",
        "endpoint": "http://example.test/v1/chat/completions",
        "model": "fixture-model",
        "api_key_env": "FIXTURE_MODEL_EVAL_KEY",
        "timeout_seconds": 1,
        "max_retries": 0,
    }))
    monkeypatch.setenv("FIXTURE_MODEL_EVAL_KEY", "fixture-secret")

    class FakeResponse:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return b'{"choices":[{"message":{"content":"not a probability"}}]}'

    monkeypatch.setattr(module, "urlopen", lambda request, timeout: FakeResponse())
    output_root = tmp_path / "out_parse_failure"
    output_root.mkdir()

    with pytest.raises(SystemExit) as excinfo:
        module.run_model_config(conn, benchmark_root, config_path, output_root)
    assert "parse_error" in str(excinfo.value)
    assert not (output_root / "model_eval_status.json").exists()
    telemetry_path = parquet_glob(output_root / "endpoint_request_telemetry.parquet")
    row = conn.execute(f"SELECT final_status, response_parse_status FROM read_parquet('{telemetry_path}')").fetchone()
    assert row == ("parse_error", "failed")


def test_secret_scan_and_stage_gate_failures_are_redacted(tmp_path):
    module = load_builder_module()
    out = tmp_path / "scan"
    out.mkdir()
    (out / "safe.txt").write_text("no secret here")
    passed = module.write_secret_scan_summary(out, ["fixture-secret"])
    assert passed["status"] == "passed"
    (out / "unsafe.txt").write_text("Authorization: Bearer fixture-secret")
    failed = module.write_secret_scan_summary(out, ["fixture-secret"])
    assert failed["status"] == "failed"
    assert failed["finding_count"] >= 1
    dumped = json.dumps(failed)
    assert "fixture-secret" not in dumped
    assert "Authorization: Bearer fixture-secret" not in dumped

    model_status = {
        "schema_version": "benchmark_model_eval_smoke_v1",
        "model_eval_status": "completed",
        "runner_type": "openai_chat_completions",
        "model_name": "fixture-model",
        "prediction_rows": 2,
        "api_key_source": "env",
        "inline_api_key_present": False,
        "endpoint_request_telemetry_summary": {
            "row_count": 2,
            "prediction_row_count": 2,
            "failed_request_count": 0,
            "parse_failure_count": 1,
            "invalid_prediction_count": 0,
            "duplicate_telemetry_key_count": 0,
            "telemetry_prediction_anti_join_count": 0,
            "prediction_telemetry_anti_join_count": 0,
            "retry_rate": 0.0,
            "transient_error_rate": 0.0,
            "latency_ms": {"p95": 1, "max": 1},
            "structured_output_mode": "json_instruction_fallback_documented",
            "structured_output_requested": False,
            "structured_output_effective": False,
            "thresholds": module.endpoint_thresholds({}),
        },
    }
    decision = module.write_stage_gate_decision(out, {"selected_counts": {"validation": 1, "test": 1}}, model_status, failed)
    assert decision["next_stage_allowed"] is False
    assert "parse_failures" in decision["failed_gates"]
    assert "secret_scan_failed" in decision["failed_gates"]


def test_checksum_scope_and_verify_only(tmp_path):
    tasks_root, eval_root = make_eval_fixture(tmp_path)
    out = tmp_path / "model_eval_smoke"
    run_smoke(tasks_root, eval_root, out)

    rows = []
    checksum_file = out / "SHA256SUMS.benchmark_model_eval_smoke_v1.txt"
    for line in checksum_file.read_text().splitlines():
        digest, rel = line.split(None, 1)
        rel = rel.strip()
        rows.append((digest, rel))
        assert re.fullmatch(r"[0-9a-f]{64}", digest)
        assert not Path(rel).is_absolute()
        assert not rel.endswith(".tmp")
        assert not rel.endswith(".partial")
        assert Path(rel).name not in {"checksum_verification_latest.json", "SHA256SUMS.benchmark_model_eval_smoke_v1.txt"}
        assert not Path(rel).name.startswith("._")
    paths = [rel for _, rel in rows]
    assert paths == sorted(paths)
    assert any(p.endswith("run_manifest.json") for p in paths)
    assert any(p.endswith("deterministic_baseline_predictions.parquet") for p in paths)

    result = run_smoke(tasks_root, eval_root, out, "--verify-only")
    assert "verify-only passed" in result.stderr
    latest = read_json(out / "checksum_verification_latest.json")
    assert latest["status"] == "verified"
    assert latest["input_verification"]["input_artifact_checksums_match"] is True
    assert latest["output_checksum_verification"]["status"] == "verified"


def test_expert_packet_has_blinded_sheet_and_private_notice(tmp_path):
    tasks_root, eval_root = make_eval_fixture(tmp_path)
    out = tmp_path / "model_eval_smoke"
    run_smoke(tasks_root, eval_root, out)

    packet = out / "expert_adjudication_packet"
    readme = (packet / "README.md").read_text().lower()
    assert "internal/private" in readme
    assert "not clinical decision support" in readme
    provenance = read_json(packet / "provenance.json")
    assert provenance["validation_rows"] == 3
    assert provenance["test_rows"] == 4
    assert provenance["blinded_review_sheet_excludes_hidden_label"] is True
    with (packet / "blinded_review_sheet.csv").open(newline="") as f:
        header = next(csv.reader(f))
    assert "hidden_label_value" not in header
    with (packet / "adjudication_cases.csv").open(newline="") as f:
        adjudication_header = next(csv.reader(f))
    assert "hidden_label_value" in adjudication_header


def test_missing_inputs_and_output_inside_upstream_fail(tmp_path):
    tasks_root, eval_root = make_eval_fixture(tmp_path)
    missing_eval = tmp_path / "missing_eval"
    bad_missing = run_smoke(tasks_root, missing_eval, tmp_path / "missing_out", check=False)
    assert bad_missing.returncode != 0
    assert "Required benchmark_eval_pilot_v1/benchmark_eval_pilot_v1_manifest.json not found" in bad_missing.stderr

    bad_nested = run_smoke(tasks_root, eval_root, tasks_root / "nested_model_eval", check=False)
    assert bad_nested.returncode != 0
    assert "Output root must not be inside immutable upstream root" in bad_nested.stderr
