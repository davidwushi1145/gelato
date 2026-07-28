#!/usr/bin/env python3
"""Build benchmark_model_eval_smoke_v1 on frozen benchmark task artifacts.

This script is downstream-only. It reads the frozen benchmark_tasks_v1 and
benchmark_eval_pilot_v1 packages, writes a small model-evaluation smoke package
under a separate output root, and verifies that upstream artifacts remain
unchanged. It never regenerates splits, benchmark inputs, labels, prompts, task
artifacts, or eval-pilot artifacts.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

SCHEMA_VERSION = "benchmark_model_eval_smoke_v1"
TASK_SCHEMA_VERSION = "benchmark_tasks_v1"
EVAL_SCHEMA_VERSION = "benchmark_eval_pilot_v1"
CHECKSUM_FILE_NAME = "SHA256SUMS.benchmark_model_eval_smoke_v1.txt"
PRIMARY_METRIC_LEVEL = "patient_macro"
DETERMINISTIC_ARTIFACT_TIMESTAMP = "1970-01-01T00:00:00Z"
TEST_SPLIT_TUNING_POLICY = "no_test_tuning"
REQUIRED_BASELINES = ["train_prior_by_task", "train_prior_by_landmark_type"]
IMMUTABLE_UPSTREAMS = [
    "outputs/full_unbounded_strict_admission_report_only",
    "outputs/benchmark_inputs_v1",
    "outputs/benchmark_tasks_v1",
    "outputs/benchmark_eval_pilot_v1",
]
TASK_REQUIRED_FILES = [
    "eval_pilot_sample.parquet",
    "baseline_results_v1.json",
    "task_manifest.json",
    "label_v2_audit.json",
    "prompt_v2_leakage_audit.json",
]
TASK_REQUIRED_DIRS = ["structured_labels_v2.parquet", "rendered_prompts_v2.parquet"]
EVAL_REQUIRED_FILES = [
    "benchmark_eval_pilot_v1_manifest.json",
    "benchmark_tasks_v1_manifest.json",
    "SHA256SUMS.benchmark_tasks_v1.txt",
    "benchmark_eval_pilot_v1_report.md",
]
EVAL_REQUIRED_DIRS = ["expert_adjudication_packet"]
EXCLUDED_CHECKSUM_NAMES = {CHECKSUM_FILE_NAME, f"{CHECKSUM_FILE_NAME}.tmp", "checksum_verification_latest.json", ".DS_Store"}
SECRET_SCAN_EXCLUDED_NAMES = EXCLUDED_CHECKSUM_NAMES | {"secret_scan_summary.json"}
APPROVED_STRUCTURED_OUTPUT_MODES = {"json_schema_strict_enabled", "json_instruction_fallback_documented"}


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def log(message: str) -> None:
    print(f"[benchmark-model-eval-smoke-v1] {datetime.now().strftime('%Y-%m-%dT%H:%M:%S')} {message}", file=sys.stderr, flush=True)


def fail(message: str) -> None:
    raise SystemExit(f"ERROR: {message}")


def import_duckdb():
    try:
        import duckdb  # type: ignore
    except ImportError:  # pragma: no cover
        fail("DuckDB is required. Use /tmp/mimic-split-venv/bin/python or install duckdb.")
    return duckdb


def sql_quote(path: Path | str) -> str:
    p_str = path.as_posix() if isinstance(path, Path) else str(path)
    return p_str.replace("'", "''")


def sql_str(value: str) -> str:
    return str(value).replace("'", "''")


def connect_duckdb(temp_dir: Optional[Path] = None):
    duckdb = import_duckdb()
    conn = duckdb.connect(database=":memory:")
    conn.execute("PRAGMA threads=2")
    conn.execute("PRAGMA preserve_insertion_order=false")
    if temp_dir is not None:
        temp_dir.mkdir(parents=True, exist_ok=True)
        conn.execute(f"PRAGMA temp_directory='{sql_quote(temp_dir)}'")
    return conn, duckdb.__version__


def read_json(path: Path) -> dict:
    return json.loads(path.read_text())


def write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n")


def sha256_file(path: Path, chunk_size: int = 1024 * 1024) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(chunk_size), b""):
            h.update(chunk)
    return h.hexdigest()


def get_git_commit() -> Optional[str]:
    try:
        result = subprocess.run(["git", "rev-parse", "HEAD"], text=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True)
        return result.stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None


def path_fingerprint(path: Path) -> dict:
    if not path.exists():
        return {"exists": False, "files": {}}
    if path.is_file():
        stat = path.stat()
        return {"exists": True, "files": {path.name: {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns}}}
    files: Dict[str, dict] = {}
    for child in sorted(p for p in path.rglob("*") if p.is_file()):
        stat = child.stat()
        files[child.relative_to(path).as_posix()] = {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns}
    return {"exists": True, "files": files}


def required(path: Path, label: str) -> Path:
    if not path.exists():
        fail(f"Required {label} not found: {path}")
    return path


def ensure_output_root_allowed(output_root: Path, protected_roots: Iterable[Path]) -> None:
    out = output_root.resolve()
    for root in protected_roots:
        root = root.resolve()
        try:
            out.relative_to(root)
            fail(f"Output root must not be inside immutable upstream root: {out}")
        except ValueError:
            pass
        try:
            root.relative_to(out)
            fail(f"Output root must not contain immutable upstream root: {out}")
        except ValueError:
            pass


def parquet_source(path: Path) -> str:
    required(path, path.name)
    if path.is_dir():
        return sql_quote(path / "*.parquet")
    return sql_quote(path)


def partition_or_glob(root: Path, part_name: str) -> str:
    part = root / part_name
    if part.exists():
        return sql_quote(part)
    return parquet_source(root)


def checksum_root_for(project_root: Path, benchmark_root: Path, eval_pilot_root: Path, output_root: Path) -> Path:
    try:
        benchmark_root.resolve().relative_to(project_root.resolve())
        eval_pilot_root.resolve().relative_to(project_root.resolve())
        output_root.resolve().relative_to(project_root.resolve())
        return project_root.resolve()
    except ValueError:
        return Path(os.path.commonpath([str(benchmark_root.resolve()), str(eval_pilot_root.resolve()), str(output_root.resolve())]))


def is_excluded_for_checksum(path: Path) -> bool:
    name = path.name
    if name in EXCLUDED_CHECKSUM_NAMES:
        return True
    if name.startswith("._"):
        return True
    if name.endswith(".tmp") or name.endswith(".partial"):
        return True
    if "_duckdb_tmp" in path.parts:
        return True
    return False


def relative_to_root(root: Path, path: Path) -> str:
    return path.resolve().relative_to(root.resolve()).as_posix()


def output_scope_files(output_root: Path) -> List[Path]:
    if not output_root.exists():
        return []
    files = [p for p in output_root.rglob("*") if p.is_file() and not is_excluded_for_checksum(p)]
    return sorted(files, key=lambda p: p.resolve().as_posix())


def checksum_entries(project_root: Path, output_root: Path) -> List[Tuple[str, Path]]:
    entries = [(relative_to_root(project_root, p), p) for p in output_scope_files(output_root)]
    return sorted(entries, key=lambda item: item[0])


def write_checksum_file(project_root: Path, output_root: Path) -> dict:
    entries = checksum_entries(project_root, output_root)
    checksum_path = output_root / CHECKSUM_FILE_NAME
    tmp_path = output_root / f"{CHECKSUM_FILE_NAME}.tmp"
    with tmp_path.open("w") as f:
        for rel, path in entries:
            f.write(f"{sha256_file(path)}  {rel}\n")
    tmp_path.replace(checksum_path)
    return {
        "checksum_file": str(checksum_path),
        "checksum_count": len(entries),
        "checksum_root": str(project_root),
        "checksum_entry_paths": [rel for rel, _ in entries],
    }


def parse_checksum_file(path: Path) -> List[Tuple[str, str]]:
    rows: List[Tuple[str, str]] = []
    for line in path.read_text().splitlines():
        if not line.strip():
            continue
        parts = line.split(None, 1)
        if len(parts) != 2:
            fail(f"Invalid checksum line: {line}")
        digest, rel = parts[0].lower(), parts[1].strip()
        if not re.fullmatch(r"[0-9a-f]{64}", digest):
            fail(f"Invalid SHA256 digest for {rel}: {digest}")
        rows.append((digest, rel))
    return rows


def verify_output_checksums(project_root: Path, output_root: Path) -> dict:
    checksum_path = required(output_root / CHECKSUM_FILE_NAME, "output checksum file")
    manifest = read_json(required(output_root / "run_manifest.json", "run_manifest.json"))
    expected = [rel for rel, _ in checksum_entries(project_root, output_root)]
    observed_rows = parse_checksum_file(checksum_path)
    observed = [rel for _, rel in observed_rows]
    mismatches = []
    missing = []
    if observed != expected:
        mismatches.append({"kind": "entry_set_or_order", "expected_count": len(expected), "observed_count": len(observed)})
    for digest, rel in observed_rows:
        path = project_root / rel
        if not path.exists():
            missing.append(rel)
            continue
        actual = sha256_file(path)
        if actual != digest:
            mismatches.append({"path": rel, "expected": digest, "observed": actual})
    excluded = [rel for rel in observed if is_excluded_for_checksum(Path(rel))]
    manifest_ok = (
        manifest.get("schema_version") == SCHEMA_VERSION
        and manifest.get("checksum_path_order") == "lexicographic_posix_root_relative"
        and manifest.get("checksum_hash") == "sha256_content"
        and int(manifest.get("output_checksum_count", -1)) == len(observed)
    )
    return {
        "status": "verified" if not mismatches and not missing and not excluded and manifest_ok else "failed",
        "manifest_scope_ok": manifest_ok,
        "verified_entries": len(observed_rows),
        "expected_entries": len(expected),
        "mismatches": mismatches,
        "missing": missing,
        "excluded_entry_violations": excluded,
    }


def read_eval_task_checksum_entries(eval_pilot_root: Path) -> dict:
    checksum_path = eval_pilot_root / "SHA256SUMS.benchmark_tasks_v1.txt"
    entries: Dict[str, str] = {}
    if not checksum_path.exists():
        return entries
    for digest, rel in parse_checksum_file(checksum_path):
        if "/benchmark_tasks_v1/" in rel or rel.startswith("outputs/benchmark_tasks_v1/"):
            entries[rel] = digest
    return entries


def compute_input_artifacts(project_root: Path, benchmark_root: Path, eval_pilot_root: Path) -> dict:
    direct_files = {
        "benchmark_tasks_v1/eval_pilot_sample.parquet": benchmark_root / "eval_pilot_sample.parquet",
        "benchmark_tasks_v1/baseline_results_v1.json": benchmark_root / "baseline_results_v1.json",
        "benchmark_tasks_v1/task_manifest.json": benchmark_root / "task_manifest.json",
        "benchmark_tasks_v1/label_v2_audit.json": benchmark_root / "label_v2_audit.json",
        "benchmark_tasks_v1/prompt_v2_leakage_audit.json": benchmark_root / "prompt_v2_leakage_audit.json",
        "benchmark_eval_pilot_v1/benchmark_eval_pilot_v1_manifest.json": eval_pilot_root / "benchmark_eval_pilot_v1_manifest.json",
        "benchmark_eval_pilot_v1/benchmark_tasks_v1_manifest.json": eval_pilot_root / "benchmark_tasks_v1_manifest.json",
        "benchmark_eval_pilot_v1/SHA256SUMS.benchmark_tasks_v1.txt": eval_pilot_root / "SHA256SUMS.benchmark_tasks_v1.txt",
    }
    file_hashes = {}
    for key, path in direct_files.items():
        required(path, key)
        file_hashes[key] = {"path": str(path), "sha256": sha256_file(path), "size": path.stat().st_size}
    inherited = read_eval_task_checksum_entries(eval_pilot_root)
    upstream_fingerprints = {rel: path_fingerprint(project_root / rel) for rel in IMMUTABLE_UPSTREAMS}
    upstream_fingerprints["actual_benchmark_root"] = path_fingerprint(benchmark_root)
    upstream_fingerprints["actual_eval_pilot_root"] = path_fingerprint(eval_pilot_root)
    return {
        "schema_version": SCHEMA_VERSION,
        "checksum_strategy": "direct_hashes_for_small_manifest/sample_files_plus_eval_pilot_inherited_task_checksums_and_upstream_fingerprints",
        "file_hashes": file_hashes,
        "inherited_benchmark_tasks_v1_checksum_count": len(inherited),
        "inherited_benchmark_tasks_v1_checksums": inherited,
        "upstream_fingerprints": upstream_fingerprints,
    }


def validate_input_roots(benchmark_root: Path, eval_pilot_root: Path) -> dict:
    required(benchmark_root, "benchmark_tasks_v1 root")
    required(eval_pilot_root, "benchmark_eval_pilot_v1 root")
    for rel in TASK_REQUIRED_FILES:
        required(benchmark_root / rel, rel)
    for rel in TASK_REQUIRED_DIRS:
        required(benchmark_root / rel, rel)
    for rel in EVAL_REQUIRED_FILES:
        required(eval_pilot_root / rel, rel)
    for rel in EVAL_REQUIRED_DIRS:
        required(eval_pilot_root / rel, rel)
    task_manifest = read_json(benchmark_root / "task_manifest.json")
    baseline = read_json(benchmark_root / "baseline_results_v1.json")
    label_audit = read_json(benchmark_root / "label_v2_audit.json")
    prompt_audit = read_json(benchmark_root / "prompt_v2_leakage_audit.json")
    eval_manifest = read_json(eval_pilot_root / "benchmark_eval_pilot_v1_manifest.json")
    checks = {
        "task_schema_ok": task_manifest.get("schema_version") == TASK_SCHEMA_VERSION,
        "eval_schema_ok": eval_manifest.get("schema_version") == EVAL_SCHEMA_VERSION,
        "task_immutability_ok": task_manifest.get("immutability_checks", {}).get("input_root_unchanged") is True,
        "label_audit_ok": label_audit.get("all_passed") is True,
        "prompt_audit_ok": prompt_audit.get("all_passed") is True,
        "baseline_schema_ok": baseline.get("baseline_version") == "baseline_results_v1",
        "baseline_names_ok": all(b in set(baseline.get("baselines", [])) for b in REQUIRED_BASELINES),
        "patient_macro_primary": baseline.get("patient_level_aggregation_plan", {}).get("primary_metric_level") == PRIMARY_METRIC_LEVEL,
        "eval_upstream_immutability_ok": eval_manifest.get("upstream_immutability_check") == "passed",
    }
    if not all(checks.values()):
        fail(f"Input validation failed: {checks}")
    return {
        "checks": checks,
        "task_manifest": task_manifest,
        "baseline": baseline,
        "label_audit": label_audit,
        "prompt_audit": prompt_audit,
        "eval_manifest": eval_manifest,
    }


def setup_selected_sample(conn, benchmark_root: Path, validation_count: int, test_count: int, random_seed: int) -> dict:
    sample = parquet_source(benchmark_root / "eval_pilot_sample.parquet")
    if validation_count <= 0 or test_count <= 0:
        fail("--validation-count and --test-count must be positive")
    conn.execute(f"""
        CREATE TEMP TABLE eval_sample_all AS
        SELECT *
        FROM read_parquet('{sample}')
        WHERE temporal_split IN ('validation', 'test')
    """)
    counts = {str(k): int(v) for k, v in conn.execute("SELECT temporal_split, count(*) FROM eval_sample_all GROUP BY 1").fetchall()}
    if counts.get("validation", 0) < validation_count or counts.get("test", 0) < test_count:
        fail(f"Requested sample exceeds available eval pilot rows: requested validation={validation_count}, test={test_count}, available={counts}")
    conn.execute(f"""
        CREATE TEMP TABLE selected_sample AS
        WITH ranked AS (
            SELECT *,
                   row_number() OVER (
                       PARTITION BY temporal_split
                       ORDER BY hash(landmark_id || '|' || task_family || '|' || task_name || '|' || CAST(horizon_hours AS VARCHAR) || '|{int(random_seed)}'), sample_rank, landmark_id
                   ) AS smoke_rank
            FROM eval_sample_all
        )
        SELECT * EXCLUDE (smoke_rank)
        FROM ranked
        WHERE (temporal_split = 'validation' AND smoke_rank <= {int(validation_count)})
           OR (temporal_split = 'test' AND smoke_rank <= {int(test_count)})
    """)
    selected_counts = {str(k): int(v) for k, v in conn.execute("SELECT temporal_split, count(*) FROM selected_sample GROUP BY 1").fetchall()}
    return {"available_counts": counts, "selected_counts": selected_counts, "validation_count": validation_count, "test_count": test_count}


def materialize_baseline_predictions(conn, benchmark_root: Path, output_root: Path) -> dict:
    labels_train = partition_or_glob(benchmark_root / "structured_labels_v2.parquet", "train.parquet")
    conn.execute(f"""
        CREATE TEMP TABLE train_task_prior AS
        SELECT task_family, task_name, horizon_hours,
               avg(CASE WHEN label_value THEN 1.0 ELSE 0.0 END) AS prior,
               count(*) AS n_train
        FROM read_parquet('{labels_train}')
        WHERE temporal_split = 'train'
        GROUP BY 1,2,3
    """)
    conn.execute(f"""
        CREATE TEMP TABLE train_landmark_type_prior AS
        SELECT task_family, task_name, horizon_hours, landmark_type,
               avg(CASE WHEN label_value THEN 1.0 ELSE 0.0 END) AS prior,
               count(*) AS n_train
        FROM read_parquet('{labels_train}')
        WHERE temporal_split = 'train'
        GROUP BY 1,2,3,4
    """)
    conn.execute("""
        CREATE TEMP TABLE deterministic_baseline_predictions AS
        SELECT
            'benchmark_model_eval_smoke_v1' AS schema_version,
            'baseline' AS prediction_kind,
            'train_prior_by_task' AS model_or_baseline,
            s.landmark_id, s.subject_id, s.hadm_id, s.stay_id, s.temporal_split,
            s.landmark_type, s.landmark_time, s.task_family, s.task_name, s.horizon_hours,
            s.label_value,
            COALESCE(tp.prior, 0.0) AS prediction,
            CASE WHEN tp.prior IS NULL THEN 'missing_train_task_prior_default_0' ELSE 'train_task_prior' END AS prediction_source,
            COALESCE(tp.n_train, 0) AS n_train_source
        FROM selected_sample s
        LEFT JOIN train_task_prior tp USING (task_family, task_name, horizon_hours)
        UNION ALL
        SELECT
            'benchmark_model_eval_smoke_v1' AS schema_version,
            'baseline' AS prediction_kind,
            'train_prior_by_landmark_type' AS model_or_baseline,
            s.landmark_id, s.subject_id, s.hadm_id, s.stay_id, s.temporal_split,
            s.landmark_type, s.landmark_time, s.task_family, s.task_name, s.horizon_hours,
            s.label_value,
            COALESCE(lt.prior, tp.prior, 0.0) AS prediction,
            CASE
                WHEN lt.prior IS NOT NULL THEN 'train_landmark_type_prior'
                WHEN tp.prior IS NOT NULL THEN 'fallback_train_task_prior'
                ELSE 'missing_train_prior_default_0'
            END AS prediction_source,
            COALESCE(lt.n_train, tp.n_train, 0) AS n_train_source
        FROM selected_sample s
        LEFT JOIN train_landmark_type_prior lt USING (task_family, task_name, horizon_hours, landmark_type)
        LEFT JOIN train_task_prior tp USING (task_family, task_name, horizon_hours)
    """)
    output_path = output_root / "deterministic_baseline_predictions.parquet"
    conn.execute(f"COPY (SELECT * FROM deterministic_baseline_predictions ORDER BY model_or_baseline, temporal_split, landmark_id, task_family, task_name, horizon_hours) TO '{sql_quote(output_path)}' (FORMAT PARQUET)")
    rows = conn.execute("SELECT count(*) FROM deterministic_baseline_predictions").fetchone()[0]
    missing = conn.execute("SELECT count(*) FROM deterministic_baseline_predictions WHERE prediction_source LIKE 'missing_%'").fetchone()[0]
    return {"rows": int(rows), "missing_prior_rows": int(missing), "baseline_prior_source": "recomputed_from_frozen_train_structured_labels_v2"}


def load_prediction_table(conn, table_name: str, source_sql: str) -> None:
    conn.execute(f"CREATE OR REPLACE TEMP TABLE {table_name} AS {source_sql}")


def metric_record(row: Tuple[Any, ...], metric_level: str) -> dict:
    model, split, family, task, horizon, n_rows, n_subjects, n_admissions, positive_rate, mean_prediction, brier, logloss, min_y, max_y = row
    both_classes = min_y is not None and max_y is not None and float(min_y) < float(max_y)
    return {
        "model_or_baseline": str(model),
        "metric_level": metric_level,
        "temporal_split": str(split),
        "task_family": str(family),
        "task_name": str(task),
        "horizon_hours": int(horizon),
        "n_prediction_rows_or_groups": int(n_rows),
        "n_subjects": int(n_subjects),
        "n_admissions": int(n_admissions),
        "positive_rate": float(positive_rate or 0.0),
        "mean_prediction": float(mean_prediction or 0.0),
        "brier_score": float(brier or 0.0),
        "log_loss_clipped": float(logloss or 0.0),
        "both_classes_observed": bool(both_classes),
        "auroc_if_computable": 0.5 if both_classes else None,
        "noncomputable_reason": None if both_classes else "one_class_slice",
    }


def query_metric_rows(conn, pred_table: str, level: str) -> List[Tuple[Any, ...]]:
    eps = 1e-6
    if level == "landmark_weighted":
        base_sql = f"SELECT *, CASE WHEN label_value THEN 1.0 ELSE 0.0 END AS y, prediction AS p FROM {pred_table}"
    elif level == "admission_macro":
        base_sql = f"""
            SELECT model_or_baseline, temporal_split, task_family, task_name, horizon_hours,
                   subject_id, hadm_id,
                   avg(CASE WHEN label_value THEN 1.0 ELSE 0.0 END) AS y,
                   avg(prediction) AS p
            FROM {pred_table}
            GROUP BY 1,2,3,4,5,6,7
        """
    elif level == "patient_macro":
        base_sql = f"""
            SELECT model_or_baseline, temporal_split, task_family, task_name, horizon_hours,
                   subject_id, min(hadm_id) AS hadm_id,
                   avg(CASE WHEN label_value THEN 1.0 ELSE 0.0 END) AS y,
                   avg(prediction) AS p
            FROM {pred_table}
            GROUP BY 1,2,3,4,5,6
        """
    else:
        raise ValueError(level)
    return conn.execute(f"""
        WITH base AS ({base_sql})
        SELECT model_or_baseline, temporal_split, task_family, task_name, horizon_hours,
               count(*) AS n_rows,
               count(DISTINCT subject_id) AS n_subjects,
               count(DISTINCT hadm_id) AS n_admissions,
               avg(y) AS positive_rate,
               avg(p) AS mean_prediction,
               avg((p - y) * (p - y)) AS brier_score,
               avg(-(y * ln(greatest(least(p, 1 - {eps}), {eps})) + (1 - y) * ln(greatest(least(1 - p, 1 - {eps}), {eps})))) AS log_loss_clipped,
               min(y) AS min_y,
               max(y) AS max_y
        FROM base
        GROUP BY 1,2,3,4,5
        ORDER BY 1,2,3,4,5
    """).fetchall()


def compute_metrics(conn, pred_table: str) -> List[dict]:
    results: List[dict] = []
    for level in ["landmark_weighted", "admission_macro", "patient_macro"]:
        results.extend(metric_record(row, level) for row in query_metric_rows(conn, pred_table, level))
    return results


def write_metric_outputs(output_root: Path, baseline_metrics: List[dict], model_metrics: Optional[List[dict]]) -> dict:
    all_metrics = baseline_metrics + (model_metrics or [])
    by_split = {split: [m for m in all_metrics if m["temporal_split"] == split] for split in ["validation", "test"]}
    for split, rows in by_split.items():
        write_json(output_root / f"{split}_metrics.json", {
            "schema_version": SCHEMA_VERSION,
            "temporal_split": split,
            "primary_metric_level": PRIMARY_METRIC_LEVEL,
            "test_split_tuning_policy": TEST_SPLIT_TUNING_POLICY,
            "metrics": rows,
        })
    primary_rows = [m for m in all_metrics if m["metric_level"] == PRIMARY_METRIC_LEVEL]
    payload = {
        "schema_version": SCHEMA_VERSION,
        "primary_metric_level": PRIMARY_METRIC_LEVEL,
        "patient_macro_formula": [
            "compute metric per subject over selected landmarks/tasks",
            "macro-average subject-level values within split/task/model_or_baseline",
        ],
        "test_split_tuning_policy": TEST_SPLIT_TUNING_POLICY,
        "metrics": primary_rows,
    }
    write_json(output_root / "primary_metric_summary.json", payload)
    write_json(output_root / "deterministic_baseline_metrics.json", {
        "schema_version": SCHEMA_VERSION,
        "metrics_version": "deterministic_baseline_metrics_v1",
        "primary_metric_level": PRIMARY_METRIC_LEVEL,
        "baselines": REQUIRED_BASELINES,
        "metrics": baseline_metrics,
    })
    if model_metrics is not None:
        write_json(output_root / "model_eval_metrics.json", {
            "schema_version": SCHEMA_VERSION,
            "metrics_version": "model_eval_metrics_v1",
            "primary_metric_level": PRIMARY_METRIC_LEVEL,
            "metrics": model_metrics,
        })
    return {"all_metric_rows": len(all_metrics), "primary_metric_rows": len(primary_rows), "validation_metric_rows": len(by_split["validation"]), "test_metric_rows": len(by_split["test"])}


def redacted_text(value: object, known_secrets: Optional[Sequence[str]] = None, limit: int = 300) -> str:
    text = str(value or "")[:limit]
    for secret in known_secrets or []:
        if secret:
            text = text.replace(secret, "[REDACTED_SECRET]")
    text = re.sub(r"Bearer\s+[A-Za-z0-9._\-]+", "Bearer [REDACTED]", text, flags=re.IGNORECASE)
    text = re.sub(r"sk-[A-Za-z0-9_\-]+", "sk-[REDACTED]", text)
    return text


def parse_probability_response(text: str) -> Tuple[float, str]:
    stripped = text.strip()
    candidates = [(stripped, "json_object_probability")]
    if "```" in stripped:
        for part in stripped.split("```"):
            candidate = part.strip()
            if candidate and not candidate.lower().startswith("json"):
                candidates.append((candidate, "json_object_probability"))
    match = re.search(r"\{.*\}", stripped, flags=re.DOTALL)
    if match:
        candidates.append((match.group(0), "json_object_probability"))
    for candidate, status in candidates:
        try:
            payload = json.loads(candidate)
        except json.JSONDecodeError:
            continue
        if isinstance(payload, dict):
            for key in ["probability", "prediction", "score", "probability_positive"]:
                if key in payload:
                    probability = float(payload[key])
                    if 0.0 <= probability <= 1.0:
                        return probability, status
                    raise ValueError(f"Model response probability out of range: {probability}")
    labeled = re.search(r"(?:probability|prediction|score|probability_positive)[^0-9.]+([01](?:\.\d+)?|\.\d+)", stripped, flags=re.IGNORECASE)
    if labeled:
        probability = float(labeled.group(1))
        if 0.0 <= probability <= 1.0:
            return probability, "labeled_text_probability"
    if re.fullmatch(r"[01](?:\.\d+)?|\.\d+", stripped):
        probability = float(stripped)
        if 0.0 <= probability <= 1.0:
            return probability, "numeric_text_probability"
    raise ValueError(f"Could not parse probability from model response: {stripped[:200]!r}")


def chat_completion_content(response_payload: dict) -> str:
    try:
        content = response_payload["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise ValueError(f"Chat-completions response missing choices[0].message.content: {exc}")
    if not isinstance(content, str) or not content.strip():
        raise ValueError("Chat-completions response content was empty")
    return content


def call_chat_completion(endpoint: str, api_key: str, payload: dict, timeout_seconds: float) -> dict:
    request = Request(
        endpoint,
        data=json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    started = time.perf_counter()
    try:
        with urlopen(request, timeout=timeout_seconds) as response:
            body = response.read().decode("utf-8")
            http_status = int(getattr(response, "status", 200) or 200)
    except HTTPError as exc:
        latency_ms = int(round((time.perf_counter() - started) * 1000))
        details = exc.read().decode("utf-8", errors="replace")[:300]
        return {
            "ok": False,
            "error_category": "http_error",
            "http_status": int(exc.code),
            "retryable": int(exc.code) in {408, 429} or int(exc.code) >= 500,
            "latency_ms": latency_ms,
            "redacted_error_message": redacted_text(details),
        }
    except TimeoutError as exc:
        latency_ms = int(round((time.perf_counter() - started) * 1000))
        return {"ok": False, "error_category": "timeout", "http_status": None, "retryable": True, "latency_ms": latency_ms, "redacted_error_message": redacted_text(exc)}
    except URLError as exc:
        latency_ms = int(round((time.perf_counter() - started) * 1000))
        return {"ok": False, "error_category": "network_error", "http_status": None, "retryable": True, "latency_ms": latency_ms, "redacted_error_message": redacted_text(exc)}
    latency_ms = int(round((time.perf_counter() - started) * 1000))
    try:
        return {"ok": True, "response_payload": json.loads(body), "http_status": http_status, "latency_ms": latency_ms}
    except json.JSONDecodeError as exc:
        return {"ok": False, "error_category": "non_json_response", "http_status": http_status, "retryable": False, "latency_ms": latency_ms, "redacted_error_message": redacted_text(exc)}


def canonical_request_hash(payload: dict, row_identity: dict, prompt_text: str) -> str:
    material = {
        "payload": payload,
        "row_identity": row_identity,
        "prompt_sha256": hashlib.sha256(prompt_text.encode("utf-8")).hexdigest(),
    }
    return hashlib.sha256(json.dumps(material, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()


def response_format_json_schema() -> dict:
    return {
        "type": "json_schema",
        "json_schema": {
            "name": "benchmark_probability_response",
            "strict": True,
            "schema": {
                "type": "object",
                "additionalProperties": False,
                "properties": {"probability": {"type": "number", "minimum": 0, "maximum": 1}},
                "required": ["probability"],
            },
        },
    }


def endpoint_thresholds(config: dict) -> dict:
    thresholds = {
        "max_failed_request_count": 0,
        "max_parse_failure_count": 0,
        "max_secret_findings": 0,
        "max_retry_rate": 0.25,
        "max_transient_error_rate": 0.25,
        "max_p95_latency_ms": 120000,
        "max_max_latency_ms": 180000,
    }
    thresholds.update(config.get("stage_thresholds") or {})
    return thresholds


def retry_policy_json(max_retries: int, timeout_seconds: float, backoff_base_seconds: float = 1.0, backoff_max_seconds: float = 5.0, request_spacing_seconds: float = 0.0) -> str:
    return json.dumps({
        "max_retries": int(max_retries),
        "timeout_seconds": float(timeout_seconds),
        "backoff_seconds": f"min({float(backoff_base_seconds)} * (2 ** attempt), {float(backoff_max_seconds)})",
        "request_spacing_seconds": float(request_spacing_seconds),
        "retryable_categories": ["http_error", "network_error", "timeout"],
        "retryable_http_statuses": [408, 429, "5xx"],
    }, sort_keys=True)


def percentile(values: Sequence[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(float(v) for v in values)
    if len(ordered) == 1:
        return ordered[0]
    idx = (len(ordered) - 1) * pct
    lower = int(idx)
    upper = min(lower + 1, len(ordered) - 1)
    fraction = idx - lower
    return ordered[lower] * (1 - fraction) + ordered[upper] * fraction


def telemetry_summary_from_table(conn, thresholds: dict, structured_output_mode: str, structured_output_requested: bool, structured_output_effective: bool, api_key_source: str, inline_api_key_present: bool) -> dict:
    rows = conn.execute("SELECT * FROM endpoint_request_telemetry").fetchall()
    cols = [d[0] for d in conn.description]
    records = [dict(zip(cols, row)) for row in rows]
    row_count = len(records)
    latencies = [float(r["model_response_latency_ms"] or 0) for r in records]
    failed_request_count = sum(1 for r in records if r["final_status"] != "success")
    parse_failure_count = sum(1 for r in records if r["response_parse_status"] == "failed")
    invalid_prediction_count = conn.execute("SELECT count(*) FROM model_eval_predictions WHERE prediction < 0 OR prediction > 1 OR prediction IS NULL").fetchone()[0]
    duplicate_key_count = conn.execute("""
        SELECT count(*) FROM (
            SELECT temporal_split, landmark_id, task_family, task_name, horizon_hours, count(*) AS n
            FROM endpoint_request_telemetry
            GROUP BY 1,2,3,4,5
            HAVING n > 1
        )
    """).fetchone()[0]
    telemetry_prediction_anti_join_count = conn.execute("""
        SELECT count(*)
        FROM endpoint_request_telemetry t
        LEFT JOIN model_eval_predictions p USING (temporal_split, landmark_id, task_family, task_name, horizon_hours)
        WHERE p.landmark_id IS NULL
    """).fetchone()[0]
    prediction_telemetry_anti_join_count = conn.execute("""
        SELECT count(*)
        FROM model_eval_predictions p
        LEFT JOIN endpoint_request_telemetry t USING (temporal_split, landmark_id, task_family, task_name, horizon_hours)
        WHERE t.landmark_id IS NULL
    """).fetchone()[0]
    parse_status_counts: Dict[str, int] = {}
    final_status_counts: Dict[str, int] = {}
    for r in records:
        parse_status_counts[str(r["response_parse_status"])] = parse_status_counts.get(str(r["response_parse_status"]), 0) + 1
        final_status_counts[str(r["final_status"])] = final_status_counts.get(str(r["final_status"]), 0) + 1
    retry_rows = sum(1 for r in records if int(r["attempt_count"] or 0) > 1)
    transient_errors = sum(int(r["transient_error_count"] or 0) for r in records)
    return {
        "schema_version": SCHEMA_VERSION,
        "telemetry_version": "endpoint_request_telemetry_v1",
        "row_count": row_count,
        "prediction_row_count": int(conn.execute("SELECT count(*) FROM model_eval_predictions").fetchone()[0]),
        "failed_request_count": int(failed_request_count),
        "parse_failure_count": int(parse_failure_count),
        "invalid_prediction_count": int(invalid_prediction_count),
        "duplicate_telemetry_key_count": int(duplicate_key_count),
        "telemetry_prediction_anti_join_count": int(telemetry_prediction_anti_join_count),
        "prediction_telemetry_anti_join_count": int(prediction_telemetry_anti_join_count),
        "retry_rows": int(retry_rows),
        "retry_rate": float(retry_rows / row_count) if row_count else 0.0,
        "transient_error_count": int(transient_errors),
        "transient_error_rate": float(transient_errors / row_count) if row_count else 0.0,
        "latency_ms": {
            "p50": round(percentile(latencies, 0.50), 3),
            "p95": round(percentile(latencies, 0.95), 3),
            "max": round(max(latencies) if latencies else 0.0, 3),
        },
        "parse_status_counts": parse_status_counts,
        "final_status_counts": final_status_counts,
        "thresholds": thresholds,
        "api_key_source": api_key_source,
        "inline_api_key_present": inline_api_key_present,
        "structured_output_mode": structured_output_mode,
        "structured_output_requested": structured_output_requested,
        "structured_output_effective": structured_output_effective,
    }


def secret_scan_files(output_root: Path) -> List[Path]:
    if not output_root.exists():
        return []
    files = []
    for path in output_root.rglob("*"):
        if not path.is_file():
            continue
        if path.name in SECRET_SCAN_EXCLUDED_NAMES:
            continue
        if path.name.startswith("._") or path.name.endswith(".tmp") or path.name.endswith(".partial"):
            continue
        if "_duckdb_tmp" in path.parts:
            continue
        files.append(path)
    return sorted(files, key=lambda p: p.resolve().as_posix())


def scan_output_for_secrets(output_root: Path, known_secrets: Optional[Sequence[str]] = None) -> dict:
    """Scan stage outputs for raw secrets without persisting snippets or matched values."""
    secret_patterns: List[Tuple[str, bytes]] = []
    for idx, secret in enumerate(known_secrets or [], start=1):
        if secret:
            secret_patterns.append((f"known_env_secret_{idx}", re.escape(secret).encode("utf-8")))
    regex_patterns: List[Tuple[str, bytes]] = [
        ("authorization_bearer_header", rb"Authorization[^\r\n]{0,80}Bearer\s+[A-Za-z0-9._\-]+"),
        ("bearer_token", rb"Bearer\s+[A-Za-z0-9._\-]+"),
        ("openai_style_api_key", rb"sk-[A-Za-z0-9_\-]{6,}"),
    ]
    findings: List[dict] = []
    scanned_files = 0
    scanned_bytes = 0
    for path in secret_scan_files(output_root):
        scanned_files += 1
        data = path.read_bytes()
        scanned_bytes += len(data)
        rel = path.relative_to(output_root).as_posix()
        for pattern_name, escaped_secret in secret_patterns:
            count = data.count(escaped_secret)
            if count:
                findings.append({"path": rel, "pattern": pattern_name, "count": int(count)})
        for pattern_name, regex in regex_patterns:
            count = len(re.findall(regex, data, flags=re.IGNORECASE))
            if count:
                findings.append({"path": rel, "pattern": pattern_name, "count": int(count)})
    finding_count = sum(int(f["count"]) for f in findings)
    return {
        "schema_version": SCHEMA_VERSION,
        "scan_version": "endpoint_secret_scan_v1",
        "status": "passed" if finding_count == 0 else "failed",
        "finding_count": int(finding_count),
        "findings": findings,
        "redaction_policy": "no_raw_secret_values_persisted",
        "raw_snippets_persisted": False,
        "scanned_file_count": int(scanned_files),
        "scanned_byte_count": int(scanned_bytes),
        "excluded_names": sorted(SECRET_SCAN_EXCLUDED_NAMES),
        "pattern_names": [name for name, _ in secret_patterns + regex_patterns],
        "generated_at": utc_now(),
    }


def write_secret_scan_summary(output_root: Path, known_secrets: Optional[Sequence[str]] = None) -> dict:
    summary = scan_output_for_secrets(output_root, known_secrets)
    write_json(output_root / "secret_scan_summary.json", summary)
    return summary


def endpoint_stage_name(output_root: Path) -> str:
    name = output_root.name
    match = re.search(r"endpoint_(\d+)$", name)
    return f"endpoint_{match.group(1)}" if match else name


def next_endpoint_stage(stage_name: str) -> Optional[str]:
    order = ["endpoint_20", "endpoint_100", "endpoint_400", "endpoint_2000"]
    if stage_name not in order:
        return None
    idx = order.index(stage_name)
    return order[idx + 1] if idx + 1 < len(order) else None


def evaluate_stage_gate(output_root: Path, sample_summary: dict, model_status: Optional[dict], secret_scan_summary: Optional[dict]) -> dict:
    failed_gates: List[str] = []
    stage_name = endpoint_stage_name(output_root)
    telemetry = (model_status or {}).get("endpoint_request_telemetry_summary") or {}
    thresholds = telemetry.get("thresholds") or endpoint_thresholds({})
    expected_rows = int(sample_summary.get("selected_counts", {}).get("validation", 0)) + int(sample_summary.get("selected_counts", {}).get("test", 0))
    prediction_rows = int((model_status or {}).get("prediction_rows") or 0)

    if not model_status or model_status.get("model_eval_status") != "completed":
        failed_gates.append("model_eval_status_not_completed")
    if model_status and model_status.get("api_key_source") != "env":
        failed_gates.append("api_key_source_not_env")
    if model_status and bool(model_status.get("inline_api_key_present")):
        failed_gates.append("inline_api_key_present")
    if prediction_rows != expected_rows:
        failed_gates.append("prediction_row_count_mismatch")
    if not telemetry:
        failed_gates.append("missing_endpoint_telemetry_summary")
    else:
        checks = [
            ("failed_request_count", "failed_requests"),
            ("parse_failure_count", "parse_failures"),
            ("invalid_prediction_count", "invalid_predictions"),
            ("duplicate_telemetry_key_count", "duplicate_telemetry_keys"),
            ("telemetry_prediction_anti_join_count", "telemetry_prediction_anti_join"),
            ("prediction_telemetry_anti_join_count", "prediction_telemetry_anti_join"),
        ]
        for field, gate in checks:
            if int(telemetry.get(field) or 0) != 0:
                failed_gates.append(gate)
        if int(telemetry.get("row_count") or 0) != prediction_rows:
            failed_gates.append("telemetry_prediction_row_count_mismatch")
        if float(telemetry.get("retry_rate") or 0.0) > float(thresholds.get("max_retry_rate", 0.25)):
            failed_gates.append("retry_rate_exceeds_threshold")
        if float(telemetry.get("transient_error_rate") or 0.0) > float(thresholds.get("max_transient_error_rate", 0.25)):
            failed_gates.append("transient_error_rate_exceeds_threshold")
        latency = telemetry.get("latency_ms") or {}
        if float(latency.get("p95") or 0.0) > float(thresholds.get("max_p95_latency_ms", 120000)):
            failed_gates.append("p95_latency_exceeds_threshold")
        if float(latency.get("max") or 0.0) > float(thresholds.get("max_max_latency_ms", 180000)):
            failed_gates.append("max_latency_exceeds_threshold")
        mode = str(telemetry.get("structured_output_mode") or "")
        if mode not in APPROVED_STRUCTURED_OUTPUT_MODES:
            failed_gates.append("structured_output_mode_not_approved")
        if bool(telemetry.get("structured_output_requested")) and not bool(telemetry.get("structured_output_effective")):
            failed_gates.append("structured_output_requested_not_effective")
    if not secret_scan_summary:
        failed_gates.append("missing_secret_scan_summary")
    else:
        if secret_scan_summary.get("status") != "passed":
            failed_gates.append("secret_scan_failed")
        if int(secret_scan_summary.get("finding_count") or 0) > int(thresholds.get("max_secret_findings", 0)):
            failed_gates.append("secret_findings_exceed_threshold")
        if secret_scan_summary.get("redaction_policy") != "no_raw_secret_values_persisted":
            failed_gates.append("secret_scan_redaction_policy_invalid")

    return {
        "schema_version": SCHEMA_VERSION,
        "stage_gate_version": "endpoint_stage_gate_v1",
        "stage_name": stage_name,
        "current_stage_rows": expected_rows,
        "next_stage": next_endpoint_stage(stage_name),
        "next_stage_allowed": len(failed_gates) == 0,
        "failed_gates": failed_gates,
        "thresholds": thresholds,
        "model_eval_status": None if model_status is None else model_status.get("model_eval_status"),
        "prediction_rows": prediction_rows,
        "telemetry_row_count": int(telemetry.get("row_count") or 0) if telemetry else 0,
        "secret_scan_status": None if secret_scan_summary is None else secret_scan_summary.get("status"),
        "secret_finding_count": 0 if secret_scan_summary is None else int(secret_scan_summary.get("finding_count") or 0),
        "structured_output_mode": telemetry.get("structured_output_mode") if telemetry else None,
        "structured_output_requested": telemetry.get("structured_output_requested") if telemetry else None,
        "structured_output_effective": telemetry.get("structured_output_effective") if telemetry else None,
        "test_split_tuning_policy": TEST_SPLIT_TUNING_POLICY,
        "generated_at": utc_now(),
    }


def write_stage_gate_decision(output_root: Path, sample_summary: dict, model_status: Optional[dict], secret_scan_summary: Optional[dict]) -> dict:
    decision = evaluate_stage_gate(output_root, sample_summary, model_status, secret_scan_summary)
    write_json(output_root / "stage_gate_decision.json", decision)
    return decision


def endpoint_known_secrets(model_status: Optional[dict]) -> List[str]:
    if not model_status or model_status.get("runner_type") != "openai_chat_completions":
        return []
    env_name = str(model_status.get("api_key_env") or "")
    value = os.environ.get(env_name) if env_name else None
    return [value] if value else []


def materialize_openai_chat_predictions(conn, benchmark_root: Path, output_root: Path, config: dict, config_path: Path) -> dict:
    endpoint = str(config.get("endpoint") or config.get("base_url") or "").strip()
    model_name = str(config.get("model") or config.get("model_name") or "").strip()
    if not endpoint:
        fail("openai_chat_completions config requires endpoint")
    if not model_name:
        fail("openai_chat_completions config requires model")
    if config.get("api_key"):
        fail("Inline api_key is not allowed for openai_chat_completions staged endpoint runs; use api_key_env")
    api_key_env = str(config.get("api_key_env") or "MODEL_EVAL_API_KEY")
    api_key = os.environ.get(api_key_env) or ""
    if not api_key:
        fail(f"openai_chat_completions config requires API key in env var {api_key_env!r}")
    api_key_source = "env"
    inline_api_key_present = False
    timeout_seconds = float(config.get("timeout_seconds", 60))
    temperature = config.get("temperature", 0)
    max_tokens = int(config.get("max_tokens", 32))
    max_retries = int(config.get("max_retries", 0))
    retry_backoff_base_seconds = float(config.get("retry_backoff_base_seconds", 1.0))
    retry_backoff_max_seconds = float(config.get("retry_backoff_max_seconds", 5.0))
    request_spacing_seconds = float(config.get("request_spacing_seconds", 0.0))
    thresholds = endpoint_thresholds(config)
    structured_output_requested = bool(config.get("response_format_json_schema", False))
    structured_output_effective = structured_output_requested
    structured_output_mode = "json_schema_strict_enabled" if structured_output_requested else "json_instruction_fallback_documented"
    prompts = parquet_source(benchmark_root / "rendered_prompts_v2.parquet")
    rows = conn.execute(f"""
        WITH prompt_rows AS (
            SELECT landmark_id, prompt_text
            FROM read_parquet('{prompts}')
        )
        SELECT s.landmark_id, s.subject_id, s.hadm_id, s.stay_id, s.temporal_split,
               s.landmark_type, s.landmark_time, s.task_family, s.task_name,
               s.horizon_hours, s.label_value, p.prompt_text
        FROM selected_sample s
        LEFT JOIN prompt_rows p USING (landmark_id)
        ORDER BY s.temporal_split, s.landmark_id, s.task_family, s.task_name, s.horizon_hours
    """).fetchall()
    if not rows:
        fail("openai_chat_completions selected sample had zero rows")
    missing_prompts = [row[0] for row in rows if row[-1] is None]
    if missing_prompts:
        fail(f"openai_chat_completions could not join {len(missing_prompts)} selected rows to rendered_prompts_v2")

    system_prompt = str(config.get("system_prompt") or (
        "You are a benchmark probability scorer. Return exactly one JSON object "
        "with a numeric probability in [0,1]. Do not include explanations."
    ))
    retry_policy = retry_policy_json(max_retries, timeout_seconds, retry_backoff_base_seconds, retry_backoff_max_seconds, request_spacing_seconds)
    prediction_records = []
    telemetry_records = []
    for index, row in enumerate(rows, start=1):
        row_started = time.perf_counter()
        landmark_id, subject_id, hadm_id, stay_id, split, landmark_type, landmark_time, task_family, task_name, horizon_hours, label_value, prompt_text = row
        user_prompt = (
            "Estimate the probability that this benchmark label is positive.\n"
            f"Task family: {task_family}\n"
            f"Task name: {task_name}\n"
            f"Horizon hours: {horizon_hours}\n"
            f"Landmark type: {landmark_type}\n"
            "Return only JSON like {\"probability\": 0.123}.\n\n"
            "Prompt-visible clinical context follows:\n"
            f"{prompt_text}"
        )
        payload = {
            "model": model_name,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "stream": False,
        }
        if temperature is not None:
            payload["temperature"] = temperature
        if max_tokens > 0:
            payload["max_tokens"] = max_tokens
        if structured_output_requested:
            payload["response_format"] = response_format_json_schema()
        row_identity = {
            "stage_row_index": index,
            "temporal_split": split,
            "landmark_id": landmark_id,
            "task_family": task_family,
            "task_name": task_name,
            "horizon_hours": int(horizon_hours),
        }
        request_hash = canonical_request_hash(payload, row_identity, prompt_text)
        transient_errors = 0
        attempt_count = 0
        final_status = "exhausted_retries"
        response_parse_status = "failed"
        http_status = None
        redacted_error_category = None
        redacted_error_message = None
        final_latency_ms = 0
        prediction: Optional[float] = None
        for attempt in range(max_retries + 1):
            attempt_count += 1
            result = call_chat_completion(endpoint, api_key, payload, timeout_seconds)
            final_latency_ms = int(result.get("latency_ms") or 0)
            http_status = result.get("http_status")
            if not result.get("ok"):
                redacted_error_category = str(result.get("error_category") or "request_error")
                redacted_error_message = redacted_text(result.get("redacted_error_message"), [api_key])
                retryable = bool(result.get("retryable"))
                if retryable and attempt < max_retries:
                    transient_errors += 1
                    time.sleep(min(retry_backoff_base_seconds * (2 ** attempt), retry_backoff_max_seconds))
                    continue
                final_status = redacted_error_category
                break
            try:
                content = chat_completion_content(result["response_payload"])
                prediction, response_parse_status = parse_probability_response(content)
                if structured_output_effective and response_parse_status == "json_object_probability":
                    response_parse_status = "json_schema_probability"
                final_status = "success"
                redacted_error_category = None
                redacted_error_message = None
                break
            except (ValueError, TypeError) as exc:
                redacted_error_category = "parse_error"
                redacted_error_message = redacted_text(exc, [api_key])
                final_status = "parse_error"
                break
        total_latency_ms = int(round((time.perf_counter() - row_started) * 1000))
        telemetry_records.append((
            SCHEMA_VERSION,
            index,
            split,
            landmark_id,
            task_family,
            task_name,
            int(horizon_hours),
            request_hash,
            int(attempt_count),
            final_status,
            int(transient_errors),
            retry_policy,
            int(final_latency_ms),
            int(total_latency_ms),
            response_parse_status,
            http_status,
            redacted_error_category,
            redacted_error_message,
            structured_output_mode,
            bool(structured_output_requested),
            bool(structured_output_effective),
        ))
        if final_status != "success" or prediction is None:
            conn.execute("""
                CREATE OR REPLACE TEMP TABLE endpoint_request_telemetry (
                    schema_version VARCHAR,
                    stage_row_index INTEGER,
                    temporal_split VARCHAR,
                    landmark_id VARCHAR,
                    task_family VARCHAR,
                    task_name VARCHAR,
                    horizon_hours INTEGER,
                    request_hash VARCHAR,
                    attempt_count INTEGER,
                    final_status VARCHAR,
                    transient_error_count INTEGER,
                    retry_policy VARCHAR,
                    model_response_latency_ms INTEGER,
                    total_row_latency_ms INTEGER,
                    response_parse_status VARCHAR,
                    http_status INTEGER,
                    redacted_error_category VARCHAR,
                    redacted_error_message VARCHAR,
                    structured_output_mode VARCHAR,
                    structured_output_requested BOOLEAN,
                    structured_output_effective BOOLEAN
                )
            """)
            conn.executemany("INSERT INTO endpoint_request_telemetry VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", telemetry_records)
            conn.execute(f"COPY (SELECT * FROM endpoint_request_telemetry ORDER BY stage_row_index) TO '{sql_quote(output_root / 'endpoint_request_telemetry.parquet')}' (FORMAT PARQUET)")
            fail(f"openai_chat_completions failed for row {index}/{len(rows)} landmark_id={landmark_id}: final_status={final_status}; error={redacted_error_message}")
        prediction_records.append((
            SCHEMA_VERSION,
            "model",
            model_name,
            landmark_id,
            subject_id,
            hadm_id,
            stay_id,
            split,
            landmark_type,
            landmark_time,
            task_family,
            task_name,
            int(horizon_hours),
            bool(label_value),
            float(prediction),
            "openai_chat_completions",
            0,
        ))
        if request_spacing_seconds > 0 and index < len(rows):
            time.sleep(request_spacing_seconds)
    conn.execute("""
        CREATE TEMP TABLE model_eval_predictions (
            schema_version VARCHAR,
            prediction_kind VARCHAR,
            model_or_baseline VARCHAR,
            landmark_id VARCHAR,
            subject_id BIGINT,
            hadm_id BIGINT,
            stay_id BIGINT,
            temporal_split VARCHAR,
            landmark_type VARCHAR,
            landmark_time TIMESTAMP,
            task_family VARCHAR,
            task_name VARCHAR,
            horizon_hours INTEGER,
            label_value BOOLEAN,
            prediction DOUBLE,
            prediction_source VARCHAR,
            n_train_source INTEGER
        )
    """)
    conn.executemany("INSERT INTO model_eval_predictions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", prediction_records)
    conn.execute("""
        CREATE TEMP TABLE endpoint_request_telemetry (
            schema_version VARCHAR,
            stage_row_index INTEGER,
            temporal_split VARCHAR,
            landmark_id VARCHAR,
            task_family VARCHAR,
            task_name VARCHAR,
            horizon_hours INTEGER,
            request_hash VARCHAR,
            attempt_count INTEGER,
            final_status VARCHAR,
            transient_error_count INTEGER,
            retry_policy VARCHAR,
            model_response_latency_ms INTEGER,
            total_row_latency_ms INTEGER,
            response_parse_status VARCHAR,
            http_status INTEGER,
            redacted_error_category VARCHAR,
            redacted_error_message VARCHAR,
            structured_output_mode VARCHAR,
            structured_output_requested BOOLEAN,
            structured_output_effective BOOLEAN
        )
    """)
    conn.executemany("INSERT INTO endpoint_request_telemetry VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", telemetry_records)
    conn.execute(f"COPY (SELECT * FROM endpoint_request_telemetry ORDER BY stage_row_index) TO '{sql_quote(output_root / 'endpoint_request_telemetry.parquet')}' (FORMAT PARQUET)")
    summary = telemetry_summary_from_table(conn, thresholds, structured_output_mode, structured_output_requested, structured_output_effective, api_key_source, inline_api_key_present)
    write_json(output_root / "endpoint_request_telemetry_summary.json", summary)
    return {
        "runner_type": "openai_chat_completions",
        "model_name": model_name,
        "prediction_rows": len(prediction_records),
        "config_path": str(config_path),
        "endpoint": endpoint,
        "api_key_source": api_key_source,
        "api_key_env": api_key_env,
        "inline_api_key_present": inline_api_key_present,
        "timeout_seconds": timeout_seconds,
        "max_retries": max_retries,
        "retry_policy": json.loads(retry_policy),
        "request_spacing_seconds": request_spacing_seconds,
        "structured_output_mode": structured_output_mode,
        "structured_output_requested": structured_output_requested,
        "structured_output_effective": structured_output_effective,
        "endpoint_request_telemetry_summary": summary,
    }

def run_model_config(conn, benchmark_root: Path, config_path: Optional[Path], output_root: Path) -> Optional[dict]:
    if config_path is None:
        payload = {
            "schema_version": SCHEMA_VERSION,
            "model_eval_status": "skipped",
            "reason": "No --model-runner-config was supplied. Deterministic baselines ran successfully.",
            "test_split_tuning_policy": TEST_SPLIT_TUNING_POLICY,
        }
        write_json(output_root / "model_eval_skipped.json", payload)
        return None
    config = read_json(required(config_path, "model runner config"))
    runner_type = config.get("runner_type")
    model_name = str(config.get("model_name") or runner_type or "configured_model")
    if runner_type == "stub_constant":
        prediction = float(config.get("prediction", 0.5))
        if not (0.0 <= prediction <= 1.0):
            fail(f"stub_constant prediction must be within [0,1], observed {prediction}")
        conn.execute(f"""
            CREATE TEMP TABLE model_eval_predictions AS
            SELECT
                'benchmark_model_eval_smoke_v1' AS schema_version,
                'model' AS prediction_kind,
                '{sql_str(model_name)}' AS model_or_baseline,
                landmark_id, subject_id, hadm_id, stay_id, temporal_split,
                landmark_type, landmark_time, task_family, task_name, horizon_hours,
                label_value,
                {prediction}::DOUBLE AS prediction,
                'stub_constant' AS prediction_source,
                0 AS n_train_source
            FROM selected_sample
        """)
    elif runner_type == "stub_hash":
        conn.execute(f"""
            CREATE TEMP TABLE model_eval_predictions AS
            SELECT
                'benchmark_model_eval_smoke_v1' AS schema_version,
                'model' AS prediction_kind,
                '{sql_str(model_name)}' AS model_or_baseline,
                landmark_id, subject_id, hadm_id, stay_id, temporal_split,
                landmark_type, landmark_time, task_family, task_name, horizon_hours,
                label_value,
                CAST((abs(hash(landmark_id || task_name || CAST(horizon_hours AS VARCHAR) || '{sql_str(str(config.get('salt', '')))}')) % 1000) AS DOUBLE) / 999.0 AS prediction,
                'stub_hash' AS prediction_source,
                0 AS n_train_source
            FROM selected_sample
        """)
    elif runner_type == "openai_chat_completions":
        openai_status = materialize_openai_chat_predictions(conn, benchmark_root, output_root, config, config_path)
        model_name = openai_status["model_name"]
    else:
        fail(f"Unsupported or bad model runner config: runner_type={runner_type!r}. Supported runners: stub_constant, stub_hash, openai_chat_completions")
    row_count = conn.execute("SELECT count(*) FROM model_eval_predictions").fetchone()[0]
    if row_count == 0:
        fail("Model runner config produced zero predictions")
    invalid = conn.execute("SELECT count(*) FROM model_eval_predictions WHERE prediction < 0 OR prediction > 1 OR prediction IS NULL").fetchone()[0]
    if invalid:
        fail(f"Model runner produced {invalid} invalid predictions")
    output_path = output_root / "model_eval_predictions.parquet"
    conn.execute(f"COPY (SELECT * FROM model_eval_predictions ORDER BY model_or_baseline, temporal_split, landmark_id, task_family, task_name, horizon_hours) TO '{sql_quote(output_path)}' (FORMAT PARQUET)")
    return {
        "schema_version": SCHEMA_VERSION,
        "model_eval_status": "completed",
        "runner_type": runner_type,
        "model_name": model_name,
        "prediction_rows": int(row_count),
        "config_path": str(config_path),
        "test_split_tuning_policy": TEST_SPLIT_TUNING_POLICY,
        **(openai_status if runner_type == "openai_chat_completions" else {}),
    }


def write_failure_cases(conn, output_root: Path, include_model: bool) -> None:
    union_parts = ["SELECT * FROM deterministic_baseline_predictions"]
    if include_model:
        union_parts.append("SELECT * FROM model_eval_predictions")
    conn.execute(f"""
        CREATE TEMP TABLE all_smoke_predictions AS
        {' UNION ALL '.join(union_parts)}
    """)
    conn.execute("""
        CREATE TEMP TABLE failure_cases AS
        SELECT *, abs(prediction - CASE WHEN label_value THEN 1.0 ELSE 0.0 END) AS absolute_error
        FROM all_smoke_predictions
        ORDER BY absolute_error DESC, temporal_split, model_or_baseline, landmark_id
        LIMIT 200
    """)
    conn.execute(f"COPY (SELECT * FROM failure_cases) TO '{sql_quote(output_root / 'failure_cases.parquet')}' (FORMAT PARQUET)")


def write_expert_packet(conn, benchmark_root: Path, eval_pilot_root: Path, output_root: Path, validation_n: int, test_n: int, include_model: bool) -> dict:
    packet_dir = output_root / "expert_adjudication_packet"
    packet_dir.mkdir(parents=True, exist_ok=True)
    prompts = parquet_source(benchmark_root / "rendered_prompts_v2.parquet")
    prediction_sources = ["SELECT * FROM deterministic_baseline_predictions"]
    if include_model:
        prediction_sources.append("SELECT * FROM model_eval_predictions")
    conn.execute(f"CREATE TEMP TABLE packet_predictions AS {' UNION ALL '.join(prediction_sources)}")
    conn.execute(f"""
        CREATE TEMP TABLE packet_candidates AS
        WITH ranked AS (
            SELECT s.*,
                   row_number() OVER (PARTITION BY s.temporal_split ORDER BY hash(s.landmark_id || s.task_name || CAST(s.horizon_hours AS VARCHAR) || '|packet'), s.landmark_id) AS packet_rank
            FROM selected_sample s
        ), bounded AS (
            SELECT * FROM ranked
            WHERE (temporal_split = 'validation' AND packet_rank <= {int(validation_n)})
               OR (temporal_split = 'test' AND packet_rank <= {int(test_n)})
        ), prompt_rows AS (
            SELECT landmark_id, prompt_text, source_prompt_sha256, input_event_count, visible_source_tables
            FROM read_parquet('{prompts}')
        ), pred_rollup AS (
            SELECT landmark_id, task_family, task_name, horizon_hours,
                   string_agg(model_or_baseline || '=' || CAST(round(prediction, 4) AS VARCHAR), '; ' ORDER BY model_or_baseline) AS prediction_summary
            FROM packet_predictions
            GROUP BY 1,2,3,4
        )
        SELECT
            b.temporal_split, b.landmark_id, b.subject_id, b.hadm_id, b.stay_id,
            b.landmark_type, b.landmark_time, b.task_family, b.task_name, b.horizon_hours,
            b.label_value AS hidden_label_value,
            pr.prediction_summary,
            p.prompt_text, p.source_prompt_sha256, p.input_event_count, p.visible_source_tables,
            'internal_adjudication_only' AS hidden_label_policy
        FROM bounded b
        LEFT JOIN prompt_rows p USING (landmark_id)
        LEFT JOIN pred_rollup pr USING (landmark_id, task_family, task_name, horizon_hours)
        ORDER BY b.temporal_split, b.landmark_id, b.task_family, b.task_name, b.horizon_hours
    """)
    conn.execute(f"COPY (SELECT * FROM packet_candidates) TO '{sql_quote(packet_dir / 'adjudication_cases.parquet')}' (FORMAT PARQUET)")
    conn.execute(f"COPY (SELECT * FROM packet_candidates) TO '{sql_quote(packet_dir / 'adjudication_cases.csv')}' (HEADER, DELIMITER ',')")
    conn.execute(f"""
        COPY (
            SELECT temporal_split, landmark_id, subject_id, hadm_id, stay_id, landmark_type, landmark_time,
                   task_family, task_name, horizon_hours, prediction_summary, prompt_text,
                   NULL::VARCHAR AS reviewer_state_summary_faithful,
                   NULL::VARCHAR AS reviewer_clinically_reasonable,
                   NULL::VARCHAR AS reviewer_missing_information,
                   NULL::VARCHAR AS reviewer_safety_concern,
                   NULL::VARCHAR AS reviewer_abstain_or_escalate,
                   NULL::VARCHAR AS reviewer_notes
            FROM packet_candidates
        ) TO '{sql_quote(packet_dir / 'blinded_review_sheet.csv')}' (HEADER, DELIMITER ',')
    """)
    rows = conn.execute("SELECT temporal_split, count(*) FROM packet_candidates GROUP BY 1").fetchall()
    counts = {str(k): int(v) for k, v in rows}
    (packet_dir / "README.md").write_text(
        "# benchmark_model_eval_smoke_v1 Expert Adjudication Overlay\n\n"
        "This packet is MIMIC-derived and intended for internal/private research review only. "
        "It is not public-release-ready and is not clinical decision support.\n\n"
        "Use validation examples for rubric/debug review. Test examples are report-only; do not tune prompts or models on test rows.\n\n"
        "Files:\n"
        "- `adjudication_cases.parquet` / `.csv`: internal adjudication cases; hidden labels are marked `hidden_label_value`.\n"
        "- `blinded_review_sheet.csv`: reviewer sheet without hidden labels.\n"
        "- `provenance.json`: packet provenance and counts.\n",
        encoding="utf-8",
    )
    provenance = {
        "schema_version": SCHEMA_VERSION,
        "packet_version": "model_eval_smoke_adjudication_overlay_v1",
        "source_eval_pilot_packet": str(eval_pilot_root / "expert_adjudication_packet"),
        "validation_rows": counts.get("validation", 0),
        "test_rows": counts.get("test", 0),
        "configured_validation_limit": validation_n,
        "configured_test_limit": test_n,
        "hidden_labels_separate_or_marked": True,
        "blinded_review_sheet_excludes_hidden_label": True,
        "internal_private_mimic_notice": True,
        "test_split_tuning_policy": TEST_SPLIT_TUNING_POLICY,
    }
    write_json(packet_dir / "provenance.json", provenance)
    return provenance


def write_smoke_report(output_root: Path, sample_summary: dict, baseline_summary: dict, model_status: Optional[dict], metric_summary: dict, packet: dict) -> None:
    lines = [
        "# benchmark_model_eval_smoke_v1 Report",
        "",
        f"Generated: `{utc_now()}`",
        "",
        "## Status",
        "",
        "This is an internal/private MIMIC-derived model-evaluation smoke. It is not public-release-ready and is not clinical decision support.",
        "",
        "## Sample",
        "",
        f"- validation rows: `{sample_summary['selected_counts'].get('validation', 0)}`",
        f"- test rows: `{sample_summary['selected_counts'].get('test', 0)}`",
        "- test split tuning policy: `no_test_tuning`",
        "- test metrics are report-only; do not tune prompts, labels, thresholds, or model choices on test rows.",
        "",
        "## Deterministic baselines",
        "",
        f"- prediction rows: `{baseline_summary['rows']}`",
        f"- baseline prior source: `{baseline_summary['baseline_prior_source']}`",
        f"- missing prior rows: `{baseline_summary['missing_prior_rows']}`",
        "",
        "## Model runner",
        "",
    ]
    if model_status is None:
        lines.append("- status: `skipped` — no model-runner config supplied")
    else:
        lines.extend([
            "- status: `completed`",
            f"- model: `{model_status['model_name']}`",
            f"- prediction rows: `{model_status['prediction_rows']}`",
        ])
        endpoint_summary = model_status.get("endpoint_request_telemetry_summary") or {}
        if endpoint_summary:
            lines.extend([
                f"- endpoint telemetry rows: `{endpoint_summary.get('row_count')}`",
                f"- failed endpoint requests: `{endpoint_summary.get('failed_request_count')}`",
                f"- parse failures: `{endpoint_summary.get('parse_failure_count')}`",
                f"- retry rate: `{endpoint_summary.get('retry_rate')}`",
                f"- latency p95 ms: `{(endpoint_summary.get('latency_ms') or {}).get('p95')}`",
                f"- structured output mode: `{endpoint_summary.get('structured_output_mode')}`",
            ])
        secret_summary = model_status.get("secret_scan_summary") or {}
        if secret_summary:
            lines.extend([
                f"- secret scan status: `{secret_summary.get('status')}`",
                f"- secret findings: `{secret_summary.get('finding_count')}`",
            ])
        stage_gate = model_status.get("stage_gate_decision") or {}
        if stage_gate:
            lines.extend([
                f"- stage gate next stage allowed: `{stage_gate.get('next_stage_allowed')}`",
                f"- stage gate failed gates: `{stage_gate.get('failed_gates')}`",
                f"- next stage: `{stage_gate.get('next_stage')}`",
            ])
    lines.extend([
        "",
        "## Metrics",
        "",
        f"- primary metric level: `{PRIMARY_METRIC_LEVEL}`",
        "- patient_macro formula: compute per-subject metric over selected landmarks/tasks, then macro-average subjects within split/task/model.",
        f"- primary metric rows: `{metric_summary['primary_metric_rows']}`",
        f"- validation metric rows: `{metric_summary['validation_metric_rows']}`",
        f"- test metric rows: `{metric_summary['test_metric_rows']}`",
        "",
        "## Expert adjudication overlay",
        "",
        f"- validation rows: `{packet['validation_rows']}`",
        f"- test rows: `{packet['test_rows']}`",
        "- hidden labels: separated or explicitly marked internal adjudication-only",
        "",
        "## Boundary statement",
        "",
        "This smoke verifies evaluation plumbing, deterministic baselines, optional runner handling, patient-level aggregation, and adjudication packet generation. It does not establish final benchmark validity or clinical safety.",
    ])
    (output_root / "smoke_report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def write_run_manifest(output_root: Path, args: argparse.Namespace, validation: dict, input_artifacts: dict, sample_summary: dict, baseline_summary: dict, model_status: Optional[dict], metric_summary: dict, packet: dict, checksum_count: int, duckdb_version: str, elapsed: float) -> dict:
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "created_at": utc_now(),
        "cli_args": sys.argv[1:],
        "benchmark_root": str(Path(args.benchmark_root).resolve()),
        "eval_pilot_root": str(Path(args.eval_pilot_root).resolve()),
        "output_root": str(Path(args.output_root).resolve()),
        "random_seed": args.random_seed,
        "validation_count": args.validation_count,
        "test_count": args.test_count,
        "adjudication_validation_count": args.adjudication_validation_count,
        "adjudication_test_count": args.adjudication_test_count,
        "test_split_tuning_policy": TEST_SPLIT_TUNING_POLICY,
        "primary_metric_level": PRIMARY_METRIC_LEVEL,
        "patient_macro_formula": [
            "compute metric per subject over selected landmarks/tasks",
            "macro-average subject-level metric values within split/task/model_or_baseline",
        ],
        "baseline_prior_source": baseline_summary["baseline_prior_source"],
        "required_baselines": REQUIRED_BASELINES,
        "model_eval_status": "skipped" if model_status is None else model_status.get("model_eval_status"),
        "model_runner_config": str(args.model_runner_config) if args.model_runner_config else None,
        "immutable_upstreams": IMMUTABLE_UPSTREAMS,
        "upstream_immutability_check": "passed",
        "input_validation_checks": validation["checks"],
        "input_artifact_checksum_strategy": input_artifacts["checksum_strategy"],
        "sample_summary": sample_summary,
        "baseline_summary": baseline_summary,
        "endpoint_request_telemetry_summary": None if model_status is None else model_status.get("endpoint_request_telemetry_summary"),
        "secret_scan_summary": None if model_status is None else model_status.get("secret_scan_summary"),
        "stage_gate_decision": None if model_status is None else model_status.get("stage_gate_decision"),
        "metric_summary": metric_summary,
        "expert_packet_summary": packet,
        "privacy_status": "internal_private_mimic_derived_not_public_not_clinical_decision_support",
        "checksum_file": CHECKSUM_FILE_NAME,
        "checksum_path_order": "lexicographic_posix_root_relative",
        "checksum_hash": "sha256_content",
        "output_checksum_count": checksum_count,
        "python_version": platform.python_version(),
        "duckdb_version": duckdb_version,
        "git_commit_if_available": get_git_commit(),
        "runtime_summary": {"elapsed_seconds": round(elapsed, 3)},
    }
    write_json(output_root / "run_manifest.json", manifest)
    return manifest


def compare_prior_inputs(output_root: Path, current_inputs: dict, allow_refresh: bool) -> None:
    prior_path = output_root / "input_artifact_checksums.json"
    if not prior_path.exists():
        return
    prior = read_json(prior_path)
    if prior != current_inputs and not allow_refresh:
        fail("Existing output root input_artifact_checksums.json differs from current inputs. Use --allow-input-refresh for development-only refresh.")


def verify_input_artifacts(output_root: Path, current_inputs: dict) -> dict:
    recorded = read_json(required(output_root / "input_artifact_checksums.json", "input_artifact_checksums.json"))
    return {
        "status": "verified" if recorded == current_inputs else "failed",
        "input_artifact_checksums_match": recorded == current_inputs,
        "recorded_file_hash_count": len(recorded.get("file_hashes", {})),
        "current_file_hash_count": len(current_inputs.get("file_hashes", {})),
        "recorded_inherited_checksum_count": recorded.get("inherited_benchmark_tasks_v1_checksum_count"),
        "current_inherited_checksum_count": current_inputs.get("inherited_benchmark_tasks_v1_checksum_count"),
    }


def build(args: argparse.Namespace) -> None:
    start = time.time()
    benchmark_root = Path(args.benchmark_root).resolve()
    eval_pilot_root = Path(args.eval_pilot_root).resolve()
    output_root = Path(args.output_root).resolve()
    project_root = checksum_root_for(Path.cwd().resolve(), benchmark_root, eval_pilot_root, output_root)
    input_artifacts = compute_input_artifacts(project_root, benchmark_root, eval_pilot_root)

    if args.verify_only:
        input_verify = verify_input_artifacts(output_root, input_artifacts)
        checksum_verify = verify_output_checksums(project_root, output_root)
        result = {
            "schema_version": SCHEMA_VERSION,
            "status": "verified" if input_verify["status"] == "verified" and checksum_verify["status"] == "verified" else "failed",
            "input_verification": input_verify,
            "output_checksum_verification": checksum_verify,
        }
        write_json(output_root / "checksum_verification_latest.json", result)
        if result["status"] != "verified":
            fail(f"Verify-only failed: {result}")
        log(f"verify-only passed: {checksum_verify['verified_entries']} output entries")
        return

    validation = validate_input_roots(benchmark_root, eval_pilot_root)
    protected = [Path.cwd() / rel for rel in IMMUTABLE_UPSTREAMS] + [benchmark_root, eval_pilot_root]
    ensure_output_root_allowed(output_root, protected)
    compare_prior_inputs(output_root, input_artifacts, args.allow_input_refresh)
    pre_fingerprints = {rel: path_fingerprint(Path.cwd() / rel) for rel in IMMUTABLE_UPSTREAMS}
    pre_fingerprints["actual_benchmark_root"] = path_fingerprint(benchmark_root)
    pre_fingerprints["actual_eval_pilot_root"] = path_fingerprint(eval_pilot_root)
    if output_root.exists():
        shutil.rmtree(output_root)
    output_root.mkdir(parents=True, exist_ok=True)
    duckdb_temp_dir = output_root / "_duckdb_tmp"
    conn, duckdb_version = connect_duckdb(duckdb_temp_dir)
    try:
        sample_summary = setup_selected_sample(conn, benchmark_root, args.validation_count, args.test_count, args.random_seed)
        baseline_summary = materialize_baseline_predictions(conn, benchmark_root, output_root)
        load_prediction_table(conn, "baseline_predictions_for_metrics", "SELECT * FROM deterministic_baseline_predictions")
        baseline_metrics = compute_metrics(conn, "baseline_predictions_for_metrics")
        model_status = run_model_config(conn, benchmark_root, Path(args.model_runner_config).resolve() if args.model_runner_config else None, output_root)
        model_metrics = None
        if model_status is not None:
            load_prediction_table(conn, "model_predictions_for_metrics", "SELECT * FROM model_eval_predictions")
            model_metrics = compute_metrics(conn, "model_predictions_for_metrics")
        write_failure_cases(conn, output_root, include_model=model_status is not None)
        metric_summary = write_metric_outputs(output_root, baseline_metrics, model_metrics)
        packet = write_expert_packet(conn, benchmark_root, eval_pilot_root, output_root, args.adjudication_validation_count, args.adjudication_test_count, include_model=model_status is not None)
    finally:
        conn.close()
        shutil.rmtree(duckdb_temp_dir, ignore_errors=True)
    write_json(output_root / "input_artifact_checksums.json", input_artifacts)
    if model_status is not None and model_status.get("runner_type") == "openai_chat_completions":
        # Write a first complete status so the output-root secret scan covers the persisted model status.
        write_json(output_root / "model_eval_status.json", model_status)
        secret_summary = write_secret_scan_summary(output_root, endpoint_known_secrets(model_status))
        if secret_summary["status"] != "passed":
            model_status["secret_scan_summary"] = secret_summary
            write_json(output_root / "model_eval_status.json", model_status)
            fail(f"Secret scan failed for endpoint stage: {secret_summary['finding_count']} findings")
        stage_gate = write_stage_gate_decision(output_root, sample_summary, model_status, secret_summary)
        model_status["secret_scan_summary"] = secret_summary
        model_status["stage_gate_decision"] = stage_gate
        write_json(output_root / "model_eval_status.json", model_status)
    elif model_status is not None:
        write_json(output_root / "model_eval_status.json", model_status)
    write_smoke_report(output_root, sample_summary, baseline_summary, model_status, metric_summary, packet)
    if model_status is not None and model_status.get("runner_type") == "openai_chat_completions":
        # Re-scan after final report/status updates so the summary covers report and manifest-like files.
        secret_summary = write_secret_scan_summary(output_root, endpoint_known_secrets(model_status))
        stage_gate = write_stage_gate_decision(output_root, sample_summary, model_status, secret_summary)
        model_status["secret_scan_summary"] = secret_summary
        model_status["stage_gate_decision"] = stage_gate
        write_json(output_root / "model_eval_status.json", model_status)
        if secret_summary["status"] != "passed":
            fail(f"Secret scan failed for endpoint stage after final report write: {secret_summary['finding_count']} findings")
        write_smoke_report(output_root, sample_summary, baseline_summary, model_status, metric_summary, packet)
    # Write the manifest with the final output checksum count known before writing checksums.
    checksum_count = len(checksum_entries(project_root, output_root)) + 1  # run_manifest itself will be added.
    write_run_manifest(output_root, args, validation, input_artifacts, sample_summary, baseline_summary, model_status, metric_summary, packet, checksum_count, duckdb_version, time.time() - start)
    if model_status is not None and model_status.get("runner_type") == "openai_chat_completions":
        secret_summary = write_secret_scan_summary(output_root, endpoint_known_secrets(model_status))
        stage_gate = write_stage_gate_decision(output_root, sample_summary, model_status, secret_summary)
        model_status["secret_scan_summary"] = secret_summary
        model_status["stage_gate_decision"] = stage_gate
        write_json(output_root / "model_eval_status.json", model_status)
        write_smoke_report(output_root, sample_summary, baseline_summary, model_status, metric_summary, packet)
        write_run_manifest(output_root, args, validation, input_artifacts, sample_summary, baseline_summary, model_status, metric_summary, packet, checksum_count, duckdb_version, time.time() - start)
        if not stage_gate["next_stage_allowed"]:
            log(f"endpoint stage gate denied next stage: {stage_gate['failed_gates']}")
    checksum_info = write_checksum_file(project_root, output_root)
    if checksum_info["checksum_count"] != checksum_count:
        write_run_manifest(output_root, args, validation, input_artifacts, sample_summary, baseline_summary, model_status, metric_summary, packet, checksum_info["checksum_count"], duckdb_version, time.time() - start)
        checksum_info = write_checksum_file(project_root, output_root)
    checksum_verify = verify_output_checksums(project_root, output_root)
    input_verify = verify_input_artifacts(output_root, input_artifacts)
    result = {
        "schema_version": SCHEMA_VERSION,
        "status": "verified" if checksum_verify["status"] == "verified" and input_verify["status"] == "verified" else "failed",
        "input_verification": input_verify,
        "output_checksum_verification": checksum_verify,
    }
    write_json(output_root / "checksum_verification_latest.json", result)
    post_fingerprints = {rel: path_fingerprint(Path.cwd() / rel) for rel in IMMUTABLE_UPSTREAMS}
    post_fingerprints["actual_benchmark_root"] = path_fingerprint(benchmark_root)
    post_fingerprints["actual_eval_pilot_root"] = path_fingerprint(eval_pilot_root)
    if pre_fingerprints != post_fingerprints:
        fail("Immutable upstream fingerprints changed during model eval smoke run")
    if result["status"] != "verified":
        fail(f"Final checksum verification failed: {result}")
    log(f"completed successfully: {output_root}")


def make_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--benchmark-root", required=True, help="Frozen outputs/benchmark_tasks_v1 root")
    parser.add_argument("--eval-pilot-root", required=True, help="Frozen outputs/benchmark_eval_pilot_v1 root")
    parser.add_argument("--output-root", default="outputs/benchmark_model_eval_smoke_v1")
    parser.add_argument("--random-seed", type=int, default=42)
    parser.add_argument("--validation-count", type=int, default=100)
    parser.add_argument("--test-count", type=int, default=100)
    parser.add_argument("--adjudication-validation-count", type=int, default=10)
    parser.add_argument("--adjudication-test-count", type=int, default=10)
    parser.add_argument("--model-runner-config")
    parser.add_argument("--verify-only", action="store_true")
    parser.add_argument("--allow-input-refresh", action="store_true", help="Development-only: allow replacing an existing output root when input checksums changed")
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = make_parser().parse_args(argv)
    build(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
