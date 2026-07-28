import json
import subprocess
import sys
from pathlib import Path

import pytest

from test_mimic_split_builder import make_fixture, run_builder

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "build_benchmark_inputs_v1.py"


def require_duckdb():
    return pytest.importorskip("duckdb")


def sha256(path: Path) -> str:
    import hashlib
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def make_freeze_fixture(tmp_path: Path):
    duckdb = require_duckdb()
    data = tmp_path / "data"
    split = tmp_path / "split"
    make_fixture(data)
    run_builder(data, split)
    conn = duckdb.connect(database=":memory:")
    main = split / "main_inpatient_core_landmarks.parquet"
    conn.execute(f"""
        COPY (
            SELECT *
            FROM read_csv_auto('{str(split / 'preliminary_landmarks.csv').replace("'", "''")}', header=true, all_varchar=true)
            WHERE is_evaluation_landmark = 'true' AND benchmark_stratum = 'inpatient_core'
        ) TO '{str(main).replace("'", "''")}' (FORMAT PARQUET)
    """)
    main_count = conn.execute(f"SELECT count(*) FROM read_parquet('{str(main).replace("'", "''")}')").fetchone()[0]
    bad_filter = conn.execute(f"""
        SELECT count(*) FROM read_parquet('{str(main).replace("'", "''")}')
        WHERE NOT (CAST(is_evaluation_landmark AS BOOLEAN) = true AND benchmark_stratum = 'inpatient_core')
    """).fetchone()[0]
    assert main_count > 0
    assert bad_filter == 0
    freeze_manifest = {
        "schema_version": "split_freeze_manifest_v1",
        "split_schema_version": "mimic_split_v2",
        "freeze_directory": str(split),
        "evaluation_window_policy": "strict_admission",
        "main_benchmark_filter": "is_evaluation_landmark == true AND benchmark_stratum == inpatient_core",
        "counts": {"main_inpatient_core_landmarks": main_count, "total_landmarks": sum(1 for _ in open(split / 'preliminary_landmarks.csv')) - 1},
        "parquet_products": {"main_inpatient_core_landmarks": {"path": str(main), "row_count": main_count, "bad_filter_rows": 0}},
        "readiness_blockers": [],
        "readiness_status": "fixture_freeze_candidate",
    }
    (split / "split_freeze_manifest.json").write_text(json.dumps(freeze_manifest, indent=2))
    checksum_entries = []
    for name in ["split_freeze_manifest.json", "run_manifest.json", "split_audit_metrics.json", "main_inpatient_core_landmarks.parquet"]:
        p = split / name
        checksum_entries.append(f"{sha256(p)}  {p}\n")
    (split / "SHA256SUMS.freeze.txt").write_text("# fixture freeze checksums\n" + "".join(checksum_entries))
    return data, split, main_count


def run_inputs_builder(data: Path, split: Path, out: Path, *extra):
    cmd = [
        sys.executable,
        str(SCRIPT),
        "--data-root",
        str(data),
        "--split-root",
        str(split),
        "--output-dir",
        str(out),
        "--random-seed",
        "42",
        "--checksum-mode",
        "full",
        *extra,
    ]
    return subprocess.run(cmd, cwd=ROOT, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)


def parquet_count(path: Path) -> int:
    duckdb = require_duckdb()
    conn = duckdb.connect(database=":memory:")
    return conn.execute(f"SELECT count(*) FROM read_parquet('{str(path).replace("'", "''")}')").fetchone()[0]


def read_json(path: Path):
    return json.loads(path.read_text())


def test_frozen_package_validation_and_output_contract(tmp_path):
    data, split, main_count = make_freeze_fixture(tmp_path)
    out = tmp_path / "benchmark_inputs_v1_smoke"
    run_inputs_builder(data, split, out, "--max-examples-per-split", "3")

    expected = [
        "frozen_package_validation.json",
        "benchmark_examples.parquet",
        "benchmark_input_events.parquet",
        "structured_labels_v1.parquet",
        "rendered_prompts.parquet",
        "future_event_exclusion_audit.json",
        "benchmark_inputs_manifest.json",
        "human_readable_examples.md",
        "gold_subset_admissions.csv",
        "gold_subset_landmarks.csv",
        "gold_sampling_manifest.json",
    ]
    for name in expected:
        assert (out / name).exists(), name

    validation = read_json(out / "frozen_package_validation.json")
    assert validation["split_schema_version"] == "mimic_split_v2"
    assert validation["evaluation_window_policy"] == "strict_admission"
    assert validation["checksum_status"]["status"] == "verified"
    assert validation["main_inpatient_core_landmarks_row_count"] == main_count
    assert validation["main_inpatient_core_bad_filter_rows"] == 0

    manifest = read_json(out / "benchmark_inputs_manifest.json")
    assert manifest["schema_version"] == "benchmark_inputs_v1"
    assert manifest["main_benchmark_filter"] == "is_evaluation_landmark == true AND benchmark_stratum == inpatient_core"
    assert manifest["future_event_exclusion_all_passed"] is True
    assert manifest["split_validation"]["checksum_status"]["status"] == "verified"


def test_future_event_preorder_billing_outcome_and_prompt_guards(tmp_path):
    duckdb = require_duckdb()
    data, split, _ = make_freeze_fixture(tmp_path)
    out = tmp_path / "out"
    run_inputs_builder(data, split, out, "--max-examples-per-split", "5")
    audit = read_json(out / "future_event_exclusion_audit.json")
    assert audit["all_passed"] is True
    assert audit["input_event_max_time_violations"] == 0
    assert audit["pre_order_trigger_leakage_violations"] == 0
    assert audit["label_input_overlap_violations"] == 0
    assert audit["billing_code_prompt_visibility_violations"] == 0
    assert audit["outcome_input_leakage_violations"] == 0
    assert audit["prompt_render_forbidden_token_violations"] == 0
    assert audit["bad_main_filter_rows"] == 0

    conn = duckdb.connect(database=":memory:")
    out_sql = str(out).replace("'", "''")
    assert conn.execute(f"""
        SELECT count(*)
        FROM read_parquet('{out_sql}/benchmark_input_events.parquet') e
        JOIN read_parquet('{out_sql}/benchmark_examples.parquet') b USING (landmark_id)
        WHERE e.event_available_time > b.landmark_time
    """).fetchone()[0] == 0
    assert conn.execute(f"""
        SELECT count(*)
        FROM read_parquet('{out_sql}/benchmark_examples.parquet')
        WHERE is_evaluation_landmark IS DISTINCT FROM true OR benchmark_stratum <> 'inpatient_core'
           OR temporal_split NOT IN ('train', 'validation', 'test')
    """).fetchone()[0] == 0
    assert conn.execute(f"""
        SELECT count(*)
        FROM read_parquet('{out_sql}/benchmark_input_events.parquet')
        WHERE event_source_table IN ('diagnoses_icd', 'procedures_icd')
           OR regexp_matches(lower(event_payload_json), 'dod|deathtime|hospital_expire_flag|discharge_location|mortality')
    """).fetchone()[0] == 0
    assert conn.execute(f"""
        SELECT count(*)
        FROM read_parquet('{out_sql}/rendered_prompts.parquet')
        WHERE regexp_matches(lower(prompt_text), 'dod|deathtime|hospital_expire_flag|discharge_location|diagnoses_icd|procedures_icd|target_label|label_value')
    """).fetchone()[0] == 0


def test_deterministic_sample_outputs(tmp_path):
    data, split, _ = make_freeze_fixture(tmp_path)
    out1 = tmp_path / "out1"
    out2 = tmp_path / "out2"
    run_inputs_builder(data, split, out1, "--max-examples-per-split", "4")
    run_inputs_builder(data, split, out2, "--max-examples-per-split", "4")
    for name in [
        "benchmark_examples.parquet",
        "benchmark_input_events.parquet",
        "structured_labels_v1.parquet",
        "rendered_prompts.parquet",
        "future_event_exclusion_audit.json",
    ]:
        assert sha256(out1 / name) == sha256(out2 / name), name


def test_smoke_coverage_includes_validation_test_and_mixed_types_when_available(tmp_path):
    data, split, _ = make_freeze_fixture(tmp_path)
    out = tmp_path / "out"
    run_inputs_builder(data, split, out, "--max-examples-per-split", "20")
    audit = read_json(out / "future_event_exclusion_audit.json")
    assert audit["split_counts"].get("validation", 0) >= 1
    assert audit["split_counts"].get("test", 0) >= 1
    assert audit["icu_non_icu_counts"].get("icu", 0) >= 1
    assert audit["icu_non_icu_counts"].get("non_icu", 0) >= 1
    observed_types = set(audit["landmark_type_counts"])
    assert observed_types & {"admission_start"}
    assert observed_types & {"lab_result_bucket"}
    assert any(t.startswith("pre_order") for t in observed_types)
    assert observed_types & {"ward_transfer_in", "ward_transfer_out", "icu_admission", "icu_discharge"}
    assert observed_types & {"fixed_24h_interval"}


def test_unbounded_mode_writes_partitioned_full_outputs(tmp_path):
    duckdb = require_duckdb()
    data, split, main_count = make_freeze_fixture(tmp_path)
    out = tmp_path / "full"
    run_inputs_builder(data, split, out)
    assert (out / "benchmark_examples.parquet").is_dir()
    assert (out / "benchmark_input_events.parquet").is_dir()
    assert (out / "structured_labels_v1.parquet").is_dir()
    audit = read_json(out / "future_event_exclusion_audit.json")
    assert audit["all_passed"] is True
    assert audit["partitioned_full_output"] is True
    assert audit["checked_landmarks"] == main_count
    assert audit["expected_main_source_landmarks_ok"] is True
    conn = duckdb.connect(database=":memory:")
    assert conn.execute(f"SELECT count(*) FROM read_parquet('{str(out / 'benchmark_examples.parquet' / '*.parquet').replace("'", "''")}')").fetchone()[0] == main_count
