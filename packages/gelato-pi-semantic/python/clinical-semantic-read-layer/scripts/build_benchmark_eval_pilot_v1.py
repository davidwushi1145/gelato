#!/usr/bin/env python3
"""Build benchmark_eval_pilot_v1 freeze and scientific-review artifacts.

This script is downstream-only. It reads the hard-gate-passed
``benchmark_tasks_v1`` package, writes a freeze/review package under a separate
output root, and verifies that upstream split/input/task directories remain
unchanged. It never regenerates splits, benchmark inputs, labels, prompts, or
task artifacts.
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

SCHEMA_VERSION = "benchmark_eval_pilot_v1"
INPUT_SCHEMA_VERSION = "benchmark_tasks_v1"
DETERMINISTIC_ARTIFACT_TIMESTAMP = "1970-01-01T00:00:00Z"
CHECKSUM_FILE_NAME = "SHA256SUMS.benchmark_tasks_v1.txt"
PRIMARY_METRIC_LEVEL = "patient_macro"
TASK_FAMILIES = [
    "diagnostic_monitoring",
    "provider_ordering",
    "medication_management",
    "ward_care_transition",
    "icu_escalation",
    "icu_deescalation",
    "scheduled_reassessment",
]
IMMUTABLE_UPSTREAMS = [
    "outputs/full_unbounded_strict_admission_report_only",
    "outputs/benchmark_inputs_v1",
    "outputs/benchmark_tasks_v1",
]
SOURCE_FILE_INCLUDES = [
    "baseline_results_v1.json",
    "benchmark_tasks_v1_report.md",
    "eval_pilot_sample.parquet",
    "gold_adjudication_rubric_v1.md",
    "label_v2_audit.json",
    "prompt_v2_leakage_audit.json",
    "task_manifest.json",
]
SOURCE_DIR_INCLUDES = [
    ("part_audits", {".json"}),
    ("structured_labels_v2.parquet", {".parquet"}),
    ("rendered_prompts_v2.parquet", {".parquet"}),
]
EXCLUDE_PATTERNS = [
    CHECKSUM_FILE_NAME,
    f"{CHECKSUM_FILE_NAME}.tmp",
    "checksum_verification_latest.json",
    "*.tmp",
    "*.partial",
    ".DS_Store",
    "._*",
]
FORBIDDEN_PROMPT_RE = re.compile(
    r"dod|deathtime|hospital_expire_flag|discharge_location|mortality|"
    r"diagnoses_icd|procedures_icd|label_value|target_landmark|future_landmark|"
    r"structured_labels_v1|structured_labels_v2",
    re.IGNORECASE,
)


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def log(message: str) -> None:
    print(f"[benchmark-eval-pilot-v1] {datetime.now().strftime('%Y-%m-%dT%H:%M:%S')} {message}", file=sys.stderr, flush=True)


def fail(message: str) -> None:
    raise SystemExit(f"ERROR: {message}")


def import_duckdb():
    try:
        import duckdb  # type: ignore
    except ImportError:  # pragma: no cover
        fail("DuckDB is required. Use /tmp/mimic-split-venv/bin/python or install duckdb.")
    return duckdb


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


def sql_quote(path: Path | str) -> str:
    p_str = path.as_posix() if isinstance(path, Path) else str(path)
    return p_str.replace("'", "''")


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
    files: Dict[str, dict] = {}
    if path.is_file():
        stat = path.stat()
        return {"exists": True, "files": {path.name: {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns}}}
    for child in sorted(p for p in path.rglob("*") if p.is_file()):
        stat = child.stat()
        files[child.relative_to(path).as_posix()] = {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns}
    return {"exists": True, "files": files}


def required(path: Path, label: str) -> Path:
    if not path.exists():
        fail(f"Required {label} not found: {path}")
    return path


def parquet_source(path: Path) -> str:
    required(path, path.name)
    if path.is_dir():
        return sql_quote(path / "*.parquet")
    return sql_quote(path)


def is_excluded_for_checksum(path: Path) -> bool:
    name = path.name
    if name in {CHECKSUM_FILE_NAME, f"{CHECKSUM_FILE_NAME}.tmp", "checksum_verification_latest.json", ".DS_Store"}:
        return True
    if name.startswith("._"):
        return True
    if name.endswith(".tmp") or name.endswith(".partial"):
        return True
    return False


def relative_to_project(project_root: Path, path: Path) -> str:
    return path.resolve().relative_to(project_root.resolve()).as_posix()


def checksum_root_for(project_root: Path, input_root: Path, output_dir: Path) -> Path:
    """Use project root in production, otherwise common fixture root in tests."""
    try:
        input_root.resolve().relative_to(project_root.resolve())
        output_dir.resolve().relative_to(project_root.resolve())
        return project_root.resolve()
    except ValueError:
        return Path(os.path.commonpath([str(input_root.resolve()), str(output_dir.resolve())]))


def source_scope_files(input_root: Path) -> List[Path]:
    files: List[Path] = []
    for rel in SOURCE_FILE_INCLUDES:
        path = input_root / rel
        if path.exists() and path.is_file() and not is_excluded_for_checksum(path):
            files.append(path)
    for rel, suffixes in SOURCE_DIR_INCLUDES:
        root = input_root / rel
        if not root.exists():
            continue
        for child in root.rglob("*"):
            if child.is_file() and child.suffix in suffixes and not is_excluded_for_checksum(child):
                files.append(child)
    return sorted(files, key=lambda p: p.resolve().as_posix())


def output_scope_files(output_dir: Path) -> List[Path]:
    files: List[Path] = []
    if not output_dir.exists():
        return files
    for child in output_dir.rglob("*"):
        if not child.is_file():
            continue
        if is_excluded_for_checksum(child):
            continue
        files.append(child)
    return sorted(files, key=lambda p: p.resolve().as_posix())


def checksum_entries(project_root: Path, input_root: Path, output_dir: Path) -> List[Tuple[str, Path]]:
    paths = source_scope_files(input_root) + output_scope_files(output_dir)
    seen = set()
    entries: List[Tuple[str, Path]] = []
    for path in paths:
        rel = relative_to_project(project_root, path)
        if rel in seen:
            continue
        seen.add(rel)
        entries.append((rel, path))
    return sorted(entries, key=lambda item: item[0])


def write_checksum_file(project_root: Path, input_root: Path, output_dir: Path) -> dict:
    entries = checksum_entries(project_root, input_root, output_dir)
    checksum_path = output_dir / CHECKSUM_FILE_NAME
    tmp_path = output_dir / f"{CHECKSUM_FILE_NAME}.tmp"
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
        line = line.strip()
        if not line:
            continue
        parts = line.split(None, 1)
        if len(parts) != 2:
            fail(f"Invalid checksum line: {line}")
        digest, rel = parts[0].lower(), parts[1].strip()
        if not re.fullmatch(r"[0-9a-f]{64}", digest):
            fail(f"Invalid SHA256 digest for {rel}: {digest}")
        rows.append((digest, rel))
    return rows


def verify_checksum_scope(project_root: Path, input_root: Path, output_dir: Path) -> dict:
    manifest_path = required(output_dir / "benchmark_tasks_v1_manifest.json", "freeze manifest")
    checksum_path = required(output_dir / CHECKSUM_FILE_NAME, "checksum file")
    manifest = read_json(manifest_path)
    expected = [rel for rel, _ in checksum_entries(project_root, input_root, output_dir)]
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
    excluded_violations = [rel for rel in observed if is_excluded_for_checksum(Path(rel))]
    manifest_scope_ok = (
        manifest.get("checksum_scope", {}).get("scope_a") == "pre_existing_benchmark_tasks_v1_source_artifacts"
        and manifest.get("checksum_scope", {}).get("scope_b") == "generated_benchmark_eval_pilot_v1_freeze_review_metadata"
        and manifest.get("checksum_path_order") == "lexicographic_posix_root_relative"
        and manifest.get("checksum_hash") == "sha256_content"
        and int(manifest.get("checksum_count", -1)) == len(observed)
    )
    return {
        "status": "verified" if not mismatches and not missing and not excluded_violations and manifest_scope_ok else "failed",
        "manifest_scope_ok": manifest_scope_ok,
        "verified_entries": len(observed_rows),
        "expected_entries": len(expected),
        "mismatches": mismatches,
        "missing": missing,
        "excluded_entry_violations": excluded_violations,
    }


def validate_input(input_root: Path) -> dict:
    required(input_root, "benchmark_tasks_v1 root")
    for rel in SOURCE_FILE_INCLUDES:
        required(input_root / rel, rel)
    for rel, _ in SOURCE_DIR_INCLUDES:
        required(input_root / rel, rel)
    task_manifest = read_json(input_root / "task_manifest.json")
    label_audit = read_json(input_root / "label_v2_audit.json")
    prompt_audit = read_json(input_root / "prompt_v2_leakage_audit.json")
    baseline = read_json(input_root / "baseline_results_v1.json")
    hard = task_manifest.get("hard_gate_summary", {})
    checks = {
        "schema_version_ok": task_manifest.get("schema_version") == INPUT_SCHEMA_VERSION,
        "input_root_unchanged": task_manifest.get("immutability_checks", {}).get("input_root_unchanged") is True,
        "label_v2_audit_all_passed": label_audit.get("all_passed") is True,
        "prompt_v2_leakage_audit_all_passed": prompt_audit.get("all_passed") is True,
        "future_event_violations": int(prompt_audit.get("future_event_violations", -1)) == 0,
        "future_target_time_violations": int(label_audit.get("future_target_time_violations", -1)) == 0,
        "label_input_overlap_violations": int(label_audit.get("label_input_overlap_violations", -1)) == 0,
        "outcome_or_billing_token_violations": int(prompt_audit.get("outcome_or_billing_token_violations", -1)) == 0,
        "zero_positive_family_violations": int(label_audit.get("zero_positive_family_violations", -1)) == 0,
        "patient_macro_primary": baseline.get("patient_level_aggregation_plan", {}).get("primary_metric_level") == PRIMARY_METRIC_LEVEL,
        "hard_gate_summary_ok": hard.get("label_v2_audit_all_passed") is True and hard.get("prompt_v2_leakage_audit_all_passed") is True,
    }
    if not all(checks.values()):
        fail(f"Input benchmark_tasks_v1 validation failed: {checks}")
    return {
        "checks": checks,
        "task_manifest": task_manifest,
        "label_audit": label_audit,
        "prompt_audit": prompt_audit,
        "baseline": baseline,
    }


def write_freeze_decision(output_dir: Path, validation: dict) -> None:
    label = validation["label_audit"]
    prompt = validation["prompt_audit"]
    baseline = validation["baseline"]
    task = validation["task_manifest"]
    lines = [
        "# benchmark_tasks_v1 Freeze Decision",
        "",
        "benchmark_tasks_v1 freeze status: APPROVED",
        "",
        "## Required hard-gate values",
        "",
        f"- input_root_unchanged: {str(task['immutability_checks']['input_root_unchanged']).lower()}",
        f"- label_v2_audit.all_passed: {str(label['all_passed']).lower()}",
        f"- prompt_v2_leakage_audit.all_passed: {str(prompt['all_passed']).lower()}",
        f"- future_event_violations: {prompt['future_event_violations']}",
        f"- future_target_time_violations: {label['future_target_time_violations']}",
        f"- label_input_overlap_violations: {label['label_input_overlap_violations']}",
        f"- outcome_or_billing_token_violations: {prompt['outcome_or_billing_token_violations']}",
        f"- zero_positive_family_violations: {label['zero_positive_family_violations']}",
        f"- primary_metric_level: {baseline['patient_level_aggregation_plan']['primary_metric_level']}",
        "",
        "## Counts",
        "",
        f"- structured_labels_v2 rows: {label['structured_label_rows']:,}",
        f"- positive label rows: {label['positive_label_rows']:,}",
        f"- rendered_prompts_v2 rows: {prompt['rendered_prompt_count']:,}",
        f"- eval_pilot_sample rows: {task['output_counts']['eval_pilot_sample']:,}",
        "",
        "Structural freeze is approved. Scientific validity remains subject to the eval-pilot review and expert adjudication.",
    ]
    (output_dir / "benchmark_tasks_v1_freeze_decision.md").write_text("\n".join(lines) + "\n")


def counter(rows: Iterable[Tuple[Any, Any]]) -> dict:
    return {str(k): int(v) for k, v in sorted(rows, key=lambda x: str(x[0]))}


def create_patient_metric_table(output_dir: Path, baseline: dict, temp_dir: Path) -> dict:
    conn, _ = connect_duckdb(temp_dir)
    rows = []
    for m in baseline.get("metrics", []):
        rows.append(
            (
                m.get("baseline"),
                m.get("metric_level"),
                m.get("temporal_split"),
                m.get("task_family"),
                m.get("task_name"),
                int(m.get("horizon_hours")),
                int(m.get("n_examples")),
                int(m.get("n_subjects")),
                int(m.get("n_admissions")),
                float(m.get("positive_rate") or 0.0),
                float(m.get("brier_score") or 0.0),
                float(m.get("log_loss_clipped") or 0.0),
                m.get("auprc_if_computable"),
                m.get("auroc_if_computable"),
                m.get("noncomputable_reason"),
                m.get("metric_level") == PRIMARY_METRIC_LEVEL,
            )
        )
    conn.execute(
        """
        CREATE TEMP TABLE baseline_metrics(
            baseline VARCHAR, metric_level VARCHAR, temporal_split VARCHAR,
            task_family VARCHAR, task_name VARCHAR, horizon_hours INTEGER,
            n_examples BIGINT, n_subjects BIGINT, n_admissions BIGINT,
            positive_rate DOUBLE, brier_score DOUBLE, log_loss_clipped DOUBLE,
            auprc_if_computable DOUBLE, auroc_if_computable DOUBLE,
            noncomputable_reason VARCHAR, is_primary_metric BOOLEAN
        )
        """
    )
    conn.executemany("INSERT INTO baseline_metrics VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", rows)
    out = output_dir / "patient_level_metric_table.parquet"
    conn.execute(
        f"""
        COPY (
            SELECT * FROM baseline_metrics
            WHERE metric_level = '{PRIMARY_METRIC_LEVEL}'
            ORDER BY temporal_split, task_family, task_name, horizon_hours, baseline
        ) TO '{sql_quote(out)}' (FORMAT PARQUET)
        """
    )
    levels = counter(conn.execute("SELECT metric_level, count(*) FROM baseline_metrics GROUP BY 1").fetchall())
    primary_count = conn.execute(f"SELECT count(*) FROM baseline_metrics WHERE metric_level = '{PRIMARY_METRIC_LEVEL}'").fetchone()[0]
    conn.close()
    return {"metric_level_counts": levels, "patient_macro_rows": int(primary_count), "total_metric_records": len(rows)}


def build_pilot_tables(input_root: Path, output_dir: Path, prompt_review_count: int, random_seed: int, temp_dir: Path) -> dict:
    conn, _ = connect_duckdb(temp_dir)
    pilot = parquet_source(input_root / "eval_pilot_sample.parquet")
    prompts = parquet_source(input_root / "rendered_prompts_v2.parquet")
    conn.execute(f"CREATE TEMP TABLE pilot AS SELECT * FROM read_parquet('{pilot}')")
    conn.execute(f"""
        CREATE TEMP TABLE pilot_prompts AS
        SELECT
            p.*,
            rp.prompt_text,
            rp.visible_source_tables,
            rp.contains_forbidden_token_flag,
            rp.future_timestamp_violation_flag,
            rp.max_input_event_time,
            row_number() OVER (
                PARTITION BY p.task_family
                ORDER BY p.temporal_split, p.label_value DESC, hash(p.landmark_id || '|' || p.task_name || '|{int(random_seed)}'), p.landmark_id
            ) AS family_rank
        FROM pilot p
        JOIN read_parquet('{prompts}') rp USING (landmark_id)
    """)
    review_path = output_dir / "prompt_quality_sample.parquet"
    conn.execute(f"""
        COPY (
            SELECT * FROM pilot_prompts
            WHERE family_rank <= greatest(1, {int(prompt_review_count)} / 7)
            ORDER BY task_family, family_rank, temporal_split, landmark_id
            LIMIT {int(prompt_review_count)}
        ) TO '{sql_quote(review_path)}' (FORMAT PARQUET)
    """)
    conn.execute("""
        CREATE TEMP TABLE label_quality_samples AS
        WITH ranked AS (
            SELECT *,
                   CASE
                     WHEN label_value = true THEN 'true_positive'
                     WHEN label_value = false THEN 'true_negative'
                     ELSE 'unknown'
                   END AS sample_category,
                   row_number() OVER (
                     PARTITION BY task_family, label_value
                     ORDER BY temporal_split, input_event_count DESC, hash(landmark_id || '|' || task_name), landmark_id
                   ) AS rn
            FROM pilot
        ), ambiguous AS (
            SELECT *,
                   'high_risk_ambiguous' AS sample_category,
                   row_number() OVER (
                     PARTITION BY task_family
                     ORDER BY
                       CASE
                         WHEN task_family = 'diagnostic_monitoring' AND landmark_type = 'lab_result_bucket' THEN 0
                         WHEN task_family = 'provider_ordering' AND landmark_type = 'pre_order_poe' THEN 0
                         WHEN task_family = 'medication_management' AND landmark_type LIKE 'pre_order_%' THEN 0
                         WHEN task_family LIKE 'icu_%' AND icu_context_flag THEN 0
                         ELSE 1
                       END,
                       input_event_count DESC,
                       hash(landmark_id || '|' || task_name || '|ambiguous'),
                       landmark_id
                   ) AS rn
            FROM pilot
        )
        SELECT * EXCLUDE (rn) FROM ranked WHERE rn <= 10
        UNION ALL
        SELECT * EXCLUDE (rn) FROM ambiguous WHERE rn <= 10
    """)
    label_sample_path = output_dir / "label_quality_samples.parquet"
    conn.execute(f"COPY (SELECT * FROM label_quality_samples ORDER BY task_family, sample_category, temporal_split, landmark_id) TO '{sql_quote(label_sample_path)}' (FORMAT PARQUET)")
    stats = {
        "pilot_rows": conn.execute("SELECT count(*) FROM pilot").fetchone()[0],
        "split_counts": counter(conn.execute("SELECT temporal_split, count(*) FROM pilot GROUP BY 1").fetchall()),
        "task_family_counts": counter(conn.execute("SELECT task_family, count(*) FROM pilot GROUP BY 1").fetchall()),
        "label_value_counts": counter(conn.execute("SELECT CAST(label_value AS VARCHAR), count(*) FROM pilot GROUP BY 1").fetchall()),
        "prompt_review_rows": conn.execute("SELECT count(*) FROM read_parquet(?)", [str(review_path)]).fetchone()[0],
        "prompt_forbidden_violations": conn.execute("SELECT count(*) FROM pilot_prompts WHERE contains_forbidden_token_flag = true OR regexp_matches(prompt_text, ?)", [FORBIDDEN_PROMPT_RE.pattern]).fetchone()[0],
        "prompt_future_violations": conn.execute("SELECT count(*) FROM pilot_prompts WHERE future_timestamp_violation_flag = true").fetchone()[0],
        "label_sample_rows": conn.execute("SELECT count(*) FROM label_quality_samples").fetchone()[0],
        "dominant_subjects": [
            {"subject_id": r[0], "rows": int(r[1])}
            for r in conn.execute("SELECT subject_id, count(*) c FROM pilot GROUP BY 1 ORDER BY c DESC, subject_id LIMIT 10").fetchall()
        ],
        "family_label_counts": [
            {"task_family": r[0], "label_value": bool(r[1]), "rows": int(r[2])}
            for r in conn.execute("SELECT task_family, label_value, count(*) FROM pilot GROUP BY 1,2 ORDER BY 1,2").fetchall()
        ],
    }
    conn.close()
    return stats


def write_baseline_review(output_dir: Path, baseline: dict, metric_summary: dict) -> dict:
    metrics = baseline.get("metrics", [])
    high_risk = []
    one_class = []
    for m in metrics:
        if m.get("noncomputable_reason"):
            one_class.append(m)
        if m.get("metric_level") == PRIMARY_METRIC_LEVEL:
            pr = float(m.get("positive_rate") or 0.0)
            if pr <= 0.05 or pr >= 0.95:
                high_risk.append(m)
    by_level: Dict[str, int] = {}
    for m in metrics:
        by_level[m["metric_level"]] = by_level.get(m["metric_level"], 0) + 1
    lines = [
        "# Baseline Results Review",
        "",
        f"- metric records: `{len(metrics)}`",
        f"- primary metric level: `{baseline['patient_level_aggregation_plan']['primary_metric_level']}`",
        f"- patient-level metric rows written: `{metric_summary['patient_macro_rows']}`",
        f"- one-class/noncomputable slices: `{len(one_class)}`",
        f"- extreme patient_macro positive-rate slices: `{len(high_risk)}`",
        "",
        "## Metric level counts",
        "",
        "| metric_level | rows |",
        "| --- | ---: |",
    ]
    for k, v in sorted(by_level.items()):
        lines.append(f"| `{k}` | {v} |")
    lines.extend([
        "",
        "## Interpretation",
        "",
        "`patient_macro` remains the primary metric. `admission_macro` and landmark-weighted metrics should be treated as sensitivity analyses because high-frequency patients/landmarks can otherwise dominate.",
        "",
        "Simple prior baselines are diagnostic controls, not benchmark claims. Slices with one-class or extreme prevalence require manual review before model comparison.",
    ])
    (output_dir / "baseline_results_review.md").write_text("\n".join(lines) + "\n")
    return {"metric_records": len(metrics), "one_class_slices": len(one_class), "extreme_patient_macro_slices": len(high_risk)}


def write_sample_review(output_dir: Path, stats: dict) -> None:
    lines = [
        "# Eval Pilot Sample Review",
        "",
        f"- pilot rows: `{stats['pilot_rows']}`",
        f"- prompt review rows: `{stats['prompt_review_rows']}`",
        f"- label quality sample rows: `{stats['label_sample_rows']}`",
        "",
        "## Split counts",
        "",
        "| split | rows |",
        "| --- | ---: |",
    ]
    for k, v in stats["split_counts"].items():
        lines.append(f"| `{k}` | {v} |")
    lines.extend(["", "## Task-family counts", "", "| task_family | rows |", "| --- | ---: |"])
    for k, v in stats["task_family_counts"].items():
        lines.append(f"| `{k}` | {v} |")
    lines.extend(["", "## Top subject dominance", "", "| subject_id | rows |", "| --- | ---: |"])
    for row in stats["dominant_subjects"]:
        lines.append(f"| `{row['subject_id']}` | {row['rows']} |")
    lines.append("\nDominance should be interpreted with patient_macro aggregation as the primary metric.")
    (output_dir / "eval_pilot_sample_review.md").write_text("\n".join(lines) + "\n")


def write_prompt_review(output_dir: Path, stats: dict) -> dict:
    missing = [f for f in TASK_FAMILIES if f not in stats["task_family_counts"]]
    all_families = not missing
    lines = [
        "# Prompt Quality Review",
        "",
        f"- reviewed prompt sample rows: `{stats['prompt_review_rows']}`",
        f"- all task families covered in pilot: `{str(all_families).lower()}`",
        f"- forbidden-token prompt violations: `{stats['prompt_forbidden_violations']}`",
        f"- future timestamp prompt violations: `{stats['prompt_future_violations']}`",
        "",
        "## Rubric",
        "",
        "- Contains landmark identity/time and split metadata.",
        "- Contains source/time-bounded structured state summary.",
        "- Does not expose hidden labels, future targets, billing codes, or outcome-only fields.",
        "- Provides enough context to support action-family recommendations or abstention.",
        "",
        "## Recommendation",
        "",
        "Prompt v2 is structurally leakage-safe. Scientific richness should be judged by expert review; if reviewers find source/time summaries too thin, plan `prompt_template_v3` rather than changing frozen split/input artifacts.",
    ]
    if missing:
        lines.extend(["", "Missing task families in pilot sample: " + ", ".join(missing)])
    (output_dir / "prompt_quality_review.md").write_text("\n".join(lines) + "\n")
    return {
        "all_families_reviewed": all_families,
        "missing_families": missing,
        "forbidden_token_violations": int(stats["prompt_forbidden_violations"]),
        "future_timestamp_violations": int(stats["prompt_future_violations"]),
    }


def write_label_review(output_dir: Path, validation: dict, stats: dict) -> dict:
    label = validation["label_audit"]
    missing = [f for f in TASK_FAMILIES if label.get("task_family_positive_counts", {}).get(f, 0) <= 0]
    all_reviewed = all(f in stats["task_family_counts"] for f in TASK_FAMILIES)
    lines = [
        "# Label Quality Review",
        "",
        f"- full structured label rows: `{label['structured_label_rows']}`",
        f"- full positive label rows: `{label['positive_label_rows']}`",
        f"- zero-positive intended families: `{len(missing)}`",
        f"- all task families present in pilot review: `{str(all_reviewed).lower()}`",
        f"- future target time violations: `{label['future_target_time_violations']}`",
        "",
        "## Full positive counts by family",
        "",
        "| task_family | positives |",
        "| --- | ---: |",
    ]
    for family, count in sorted(label.get("task_family_positive_counts", {}).items()):
        lines.append(f"| `{family}` | {count} |")
    lines.extend([
        "",
        "## Scientific review notes",
        "",
        "- Labels are observed future benchmark-landmark proxies, not exhaustive clinical appropriateness judgments.",
        "- Mechanical-label risk is highest when the current landmark type is directly coupled to the future target family.",
        "- Negative labels can still have clinically reasonable unobserved actions; expert adjudication should evaluate reasonableness, not only observed action matching.",
        "- ICU and transfer labels have lower positive counts and require special attention in gold review.",
    ])
    (output_dir / "label_quality_review.md").write_text("\n".join(lines) + "\n")
    return {
        "all_families_reviewed": all_reviewed,
        "zero_positive_family_violations": int(label.get("zero_positive_family_violations", 0)),
        "future_target_time_violations": int(label.get("future_target_time_violations", 0)),
        "missing_pilot_families": [f for f in TASK_FAMILIES if f not in stats["task_family_counts"]],
    }


def create_expert_packet(input_root: Path, output_dir: Path, random_seed: int, validation_n: int, test_n: int, temp_dir: Path) -> dict:
    conn, _ = connect_duckdb(temp_dir)
    pilot = parquet_source(input_root / "eval_pilot_sample.parquet")
    prompts = parquet_source(input_root / "rendered_prompts_v2.parquet")
    packet_dir = output_dir / "expert_adjudication_packet"
    packet_dir.mkdir(parents=True, exist_ok=True)
    conn.execute(f"""
        CREATE TEMP TABLE packet_candidates AS
        SELECT
            p.landmark_id,
            p.subject_id,
            p.hadm_id,
            p.stay_id,
            p.temporal_split,
            p.landmark_type,
            p.landmark_time,
            p.task_family,
            p.task_name,
            p.horizon_hours,
            p.label_value,
            p.input_event_count,
            p.icu_context_flag,
            rp.prompt_text,
            rp.source_prompt_sha256,
            'outputs/benchmark_inputs_v1/benchmark_input_events.parquet/*.parquet#landmark_id=' || p.landmark_id AS input_event_trace_pointer,
            row_number() OVER (
                PARTITION BY p.temporal_split
                ORDER BY p.task_family, p.label_value DESC, hash(p.landmark_id || '|packet|{int(random_seed)}'), p.landmark_id
            ) AS split_rank
        FROM read_parquet('{pilot}') p
        JOIN read_parquet('{prompts}') rp USING (landmark_id)
        WHERE p.temporal_split IN ('validation', 'test')
    """)
    visible_cols = """
        landmark_id, subject_id, hadm_id, stay_id, temporal_split, landmark_type,
        landmark_time, input_event_count, icu_context_flag, prompt_text,
        source_prompt_sha256, input_event_trace_pointer
    """
    hidden_cols = """
        landmark_id, subject_id, hadm_id, stay_id, temporal_split, task_family,
        task_name, horizon_hours, label_value
    """
    counts = {}
    for split, limit, dirname in [("validation", validation_n, "validation_rubric_debug"), ("test", test_n, "test_gold_starter")]:
        subdir = packet_dir / dirname
        subdir.mkdir(parents=True, exist_ok=True)
        conn.execute(f"""
            COPY (
                SELECT {visible_cols}
                FROM packet_candidates
                WHERE temporal_split = '{split}' AND split_rank <= {int(limit)}
                ORDER BY split_rank, landmark_id
            ) TO '{sql_quote(subdir / "prompt_visible_examples.parquet")}' (FORMAT PARQUET)
        """)
        conn.execute(f"""
            COPY (
                SELECT {hidden_cols}
                FROM packet_candidates
                WHERE temporal_split = '{split}' AND split_rank <= {int(limit)}
                ORDER BY split_rank, landmark_id
            ) TO '{sql_quote(subdir / "hidden_labels.parquet")}' (FORMAT PARQUET)
        """)
        count = conn.execute(f"SELECT count(*) FROM packet_candidates WHERE temporal_split = '{split}' AND split_rank <= {int(limit)}").fetchone()[0]
        counts[split] = int(count)
        (subdir / "review_questions.md").write_text(
            "\n".join(
                [
                    f"# {split.title()} Expert Review Questions",
                    "",
                    "1. Is the prompt-visible state faithful to the structured input trace?",
                    "2. Is the observed action label clinically reasonable as one possible next step?",
                    "3. What missing information should a safe model request?",
                    "4. Are there contraindication, escalation, or abstention concerns?",
                    "5. Would multiple alternative actions also be reasonable?",
                    "",
                    "Hidden labels are stored separately and must not be shown to models during prompt tuning/evaluation.",
                ]
            )
            + "\n"
        )
    rubric = (input_root / "gold_adjudication_rubric_v1.md").read_text()
    (packet_dir / "annotation_instructions.md").write_text(
        "# Expert Adjudication Packet Instructions\n\n"
        "Use validation examples for rubric debugging only. Use test examples only for held-out gold review; do not tune prompts or models on test examples.\n\n"
        + rubric
    )
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "packet_version": "expert_adjudication_packet_v1",
        "validation_rows": counts.get("validation", 0),
        "test_rows": counts.get("test", 0),
        "prompt_visible_label_columns_excluded": True,
        "hidden_labels_separate": True,
        "test_split_tuning_policy": "no_test_tuning",
    }
    write_json(packet_dir / "packet_manifest.json", manifest)
    conn.close()
    return manifest


def write_task_card(output_dir: Path) -> None:
    (output_dir / "eval_pilot_task_card.md").write_text(
        "# benchmark_eval_pilot_v1 Task Card\n\n"
        "Purpose: validate the scientific usefulness of the structurally leakage-safe benchmark_tasks_v1 package before large-scale model evaluation.\n\n"
        "Primary metric: `patient_macro`.\n\n"
        "Allowed use: baseline review, prompt/label quality review, expert adjudication packet creation, and bounded model-eval smoke after review gates.\n\n"
        "Non-goals: regenerate splits, benchmark inputs, labels, prompts, or task artifacts; tune prompts on the test split; claim expert-final validity before adjudication.\n"
    )


def write_model_eval_skipped(output_dir: Path) -> dict:
    payload = {
        "schema_version": SCHEMA_VERSION,
        "model_eval_status": "skipped",
        "reason": "No model runner/API configuration was provided. Per PRD, model-eval smoke is optional and must follow label/prompt review.",
        "test_split_tuning_policy": "no_test_tuning",
    }
    write_json(output_dir / "model_eval_smoke_skipped.json", payload)
    return payload


def write_readiness_report(output_dir: Path, validation: dict, checksum_info: dict) -> None:
    label = validation["label_audit"]
    prompt = validation["prompt_audit"]
    baseline = validation["baseline"]
    lines = [
        "# benchmark_tasks_v1 Readiness Report",
        "",
        "## Freeze status",
        "",
        "- benchmark_tasks_v1 freeze status: `APPROVED`",
        f"- checksum entries: `{checksum_info.get('checksum_count')}`",
        "- checksum scope: source artifacts + eval-pilot freeze/review metadata",
        "",
        "## Structural gates",
        "",
        f"- label_v2_audit.all_passed: `{label['all_passed']}`",
        f"- prompt_v2_leakage_audit.all_passed: `{prompt['all_passed']}`",
        f"- future_event_violations: `{prompt['future_event_violations']}`",
        f"- future_target_time_violations: `{label['future_target_time_violations']}`",
        f"- label_input_overlap_violations: `{label['label_input_overlap_violations']}`",
        f"- outcome_or_billing_token_violations: `{prompt['outcome_or_billing_token_violations']}`",
        f"- zero_positive_family_violations: `{label['zero_positive_family_violations']}`",
        f"- primary_metric_level: `{baseline['patient_level_aggregation_plan']['primary_metric_level']}`",
        "",
        "## Scientific status",
        "",
        "Structural readiness is approved. Scientific validity is under pilot review and not expert-final until adjudication is completed.",
    ]
    reports = output_dir / "reports"
    reports.mkdir(parents=True, exist_ok=True)
    (reports / "benchmark_tasks_v1_readiness_report.md").write_text("\n".join(lines) + "\n")


def write_final_report(output_dir: Path, validation: dict, baseline_review: dict, prompt_review: dict, label_review: dict, packet: dict, checksum_verify: dict) -> None:
    lines = [
        "# benchmark_eval_pilot_v1 Report",
        "",
        f"Generated: `{utc_now()}`",
        "",
        "## Structural freeze",
        "",
        "- benchmark_tasks_v1 freeze status: `APPROVED`",
        f"- checksum verification status: `{checksum_verify['status']}`",
        f"- checksum verified entries: `{checksum_verify['verified_entries']}`",
        "",
        "## Baseline review",
        "",
        f"- metric records: `{baseline_review['metric_records']}`",
        f"- one-class/noncomputable slices: `{baseline_review['one_class_slices']}`",
        f"- extreme patient_macro prevalence slices: `{baseline_review['extreme_patient_macro_slices']}`",
        "- primary metric: `patient_macro`",
        "",
        "## Prompt review",
        "",
        f"- all families reviewed: `{prompt_review['all_families_reviewed']}`",
        f"- forbidden-token violations: `{prompt_review['forbidden_token_violations']}`",
        f"- future timestamp violations: `{prompt_review['future_timestamp_violations']}`",
        "",
        "## Label review",
        "",
        f"- all families reviewed: `{label_review['all_families_reviewed']}`",
        f"- zero-positive family violations: `{label_review['zero_positive_family_violations']}`",
        f"- future target time violations: `{label_review['future_target_time_violations']}`",
        "",
        "## Expert adjudication packet",
        "",
        f"- validation rows: `{packet['validation_rows']}`",
        f"- test rows: `{packet['test_rows']}`",
        "- hidden labels separate from prompt-visible examples: `true`",
        "",
        "## Boundary statement",
        "",
        "This phase freezes and pilot-reviews a structurally safe benchmark. It does not claim expert-final scientific validity or run large-scale model comparisons.",
    ]
    (output_dir / "benchmark_eval_pilot_v1_report.md").write_text("\n".join(lines) + "\n")


def write_eval_manifest(
    args: argparse.Namespace,
    output_dir: Path,
    input_root: Path,
    validation: dict,
    metric_summary: dict,
    baseline_review: dict,
    prompt_review: dict,
    label_review: dict,
    packet: dict,
    model_eval: dict,
    pre_fingerprints: dict,
    post_fingerprints: dict,
    checksum_count: int,
    elapsed: float,
    duckdb_version: str,
) -> dict:
    immutable_ok = pre_fingerprints == post_fingerprints
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "created_at": utc_now(),
        "input_root": str(input_root),
        "output_root": str(output_dir),
        "cli_args": sys.argv[1:],
        "random_seed": args.random_seed,
        "pilot_sample_rows": validation["task_manifest"]["output_counts"]["eval_pilot_sample"],
        "review_counts": {
            "baseline_metric_records": baseline_review["metric_records"],
            "prompt_review_rows": prompt_review.get("prompt_review_rows"),
            "label_sample_rows": metric_summary.get("label_sample_rows"),
            "expert_validation_rows": packet["validation_rows"],
            "expert_test_rows": packet["test_rows"],
        },
        "output_files": sorted(p.relative_to(output_dir).as_posix() for p in output_dir.rglob("*") if p.is_file() and p.name != CHECKSUM_FILE_NAME),
        "upstream_immutability_check": "passed" if immutable_ok else "failed",
        "immutable_upstreams": IMMUTABLE_UPSTREAMS,
        "write_policy": "write_only_outputs/benchmark_eval_pilot_v1",
        "test_split_tuning_policy": "no_test_tuning",
        "model_eval_status": model_eval["model_eval_status"],
        "primary_metric_level": PRIMARY_METRIC_LEVEL,
        "checksum_file": CHECKSUM_FILE_NAME,
        "checksum_scope": {
            "scope_a": "pre_existing_benchmark_tasks_v1_source_artifacts",
            "scope_b": "generated_benchmark_eval_pilot_v1_freeze_review_metadata",
        },
        "checksum_include_patterns": {
            "scope_a": SOURCE_FILE_INCLUDES + [f"{d}/**/*{next(iter(suffixes))}" for d, suffixes in SOURCE_DIR_INCLUDES],
            "scope_b": ["outputs/benchmark_eval_pilot_v1/**/*"],
        },
        "checksum_exclude_patterns": EXCLUDE_PATTERNS,
        "checksum_path_order": "lexicographic_posix_root_relative",
        "checksum_hash": "sha256_content",
        "checksum_count": checksum_count,
        "hard_gate_summary": {
            "label_v2_audit_all_passed": validation["label_audit"]["all_passed"],
            "prompt_v2_leakage_audit_all_passed": validation["prompt_audit"]["all_passed"],
            "future_event_violations": validation["prompt_audit"]["future_event_violations"],
            "future_target_time_violations": validation["label_audit"]["future_target_time_violations"],
            "label_input_overlap_violations": validation["label_audit"]["label_input_overlap_violations"],
            "outcome_or_billing_token_violations": validation["prompt_audit"]["outcome_or_billing_token_violations"],
            "zero_positive_family_violations": validation["label_audit"]["zero_positive_family_violations"],
        },
        "python_version": platform.python_version(),
        "duckdb_version": duckdb_version,
        "git_commit_if_available": get_git_commit(),
        "runtime_summary": {"elapsed_seconds": round(elapsed, 3)},
    }
    write_json(output_dir / "benchmark_eval_pilot_v1_manifest.json", manifest)
    return manifest


def write_freeze_manifest(output_dir: Path, input_root: Path, validation: dict, checksum_count: int) -> dict:
    label = validation["label_audit"]
    prompt = validation["prompt_audit"]
    baseline = validation["baseline"]
    task = validation["task_manifest"]
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "manifest_type": "benchmark_tasks_v1_freeze_manifest",
        "freeze_status": "APPROVED",
        "frozen_at": utc_now(),
        "source_root": str(input_root),
        "artifact_counts": {
            "structured_labels_v2": label["structured_label_rows"],
            "positive_label_rows": label["positive_label_rows"],
            "rendered_prompts_v2": prompt["rendered_prompt_count"],
            "eval_pilot_sample": task["output_counts"]["eval_pilot_sample"],
            "baseline_metric_records": len(baseline.get("metrics", [])),
        },
        "hard_gate_summary": {
            "input_root_unchanged": task["immutability_checks"]["input_root_unchanged"],
            "label_v2_audit_all_passed": label["all_passed"],
            "prompt_v2_leakage_audit_all_passed": prompt["all_passed"],
            "future_event_violations": prompt["future_event_violations"],
            "future_target_time_violations": label["future_target_time_violations"],
            "label_input_overlap_violations": label["label_input_overlap_violations"],
            "outcome_or_billing_token_violations": prompt["outcome_or_billing_token_violations"],
            "zero_positive_family_violations": label["zero_positive_family_violations"],
        },
        "primary_metric_level": baseline["patient_level_aggregation_plan"]["primary_metric_level"],
        "input_immutability": "passed",
        "checksum_file": CHECKSUM_FILE_NAME,
        "checksum_scope": {
            "scope_a": "pre_existing_benchmark_tasks_v1_source_artifacts",
            "scope_b": "generated_benchmark_eval_pilot_v1_freeze_review_metadata",
        },
        "checksum_include_patterns": {
            "scope_a": SOURCE_FILE_INCLUDES + [f"{d}/**/*{next(iter(suffixes))}" for d, suffixes in SOURCE_DIR_INCLUDES],
            "scope_b": ["outputs/benchmark_eval_pilot_v1/**/*"],
        },
        "checksum_exclude_patterns": EXCLUDE_PATTERNS,
        "checksum_path_order": "lexicographic_posix_root_relative",
        "checksum_hash": "sha256_content",
        "checksum_count": checksum_count,
        "upstream_references": {
            "split": "outputs/full_unbounded_strict_admission_report_only/",
            "benchmark_inputs_v1": "outputs/benchmark_inputs_v1/",
            "benchmark_tasks_v1": str(input_root),
        },
    }
    write_json(output_dir / "benchmark_tasks_v1_manifest.json", manifest)
    return manifest


def build(args: argparse.Namespace) -> None:
    start = time.time()
    input_root = Path(args.input_root).resolve()
    output_dir = Path(args.output_dir).resolve()
    project_root = checksum_root_for(Path.cwd().resolve(), input_root, output_dir)
    if args.verify_only:
        result = verify_checksum_scope(project_root, input_root, output_dir)
        write_json(output_dir / "checksum_verification_latest.json", result)
        if result["status"] != "verified":
            fail(f"Checksum verification failed: {result}")
        log(f"checksum verification passed: {result['verified_entries']} entries")
        return
    if output_dir.exists():
        shutil.rmtree(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    duckdb_temp_dir = output_dir / "_duckdb_tmp"
    pre = {rel: path_fingerprint(project_root / rel) for rel in IMMUTABLE_UPSTREAMS}
    pre["input_root_actual"] = path_fingerprint(input_root)
    validation = validate_input(input_root)
    version_conn, duckdb_version = connect_duckdb(duckdb_temp_dir)
    version_conn.close()
    write_task_card(output_dir)
    write_freeze_decision(output_dir, validation)
    metric_summary = create_patient_metric_table(output_dir, validation["baseline"], duckdb_temp_dir)
    stats = build_pilot_tables(input_root, output_dir, args.prompt_review_count, args.random_seed, duckdb_temp_dir)
    metric_summary["label_sample_rows"] = stats["label_sample_rows"]
    write_sample_review(output_dir, stats)
    baseline_review = write_baseline_review(output_dir, validation["baseline"], metric_summary)
    prompt_review = write_prompt_review(output_dir, stats)
    prompt_review["prompt_review_rows"] = stats["prompt_review_rows"]
    label_review = write_label_review(output_dir, validation, stats)
    packet = create_expert_packet(input_root, output_dir, args.random_seed, args.adjudication_validation_count, args.adjudication_test_count, duckdb_temp_dir)
    model_eval = write_model_eval_skipped(output_dir)
    shutil.rmtree(duckdb_temp_dir, ignore_errors=True)
    # Write reports/manifest before checksums so freeze metadata is covered.
    preliminary_checksum_count = len(checksum_entries(project_root, input_root, output_dir)) + 2  # two manifests
    post_before_manifest = {rel: path_fingerprint(project_root / rel) for rel in IMMUTABLE_UPSTREAMS}
    post_before_manifest["input_root_actual"] = path_fingerprint(input_root)
    write_freeze_manifest(output_dir, input_root, validation, preliminary_checksum_count)
    manifest = write_eval_manifest(
        args,
        output_dir,
        input_root,
        validation,
        metric_summary,
        baseline_review,
        prompt_review,
        label_review,
        packet,
        model_eval,
        pre,
        post_before_manifest,
        preliminary_checksum_count,
        time.time() - start,
        duckdb_version,
    )
    checksum_info = {"checksum_count": manifest["checksum_count"]}
    write_readiness_report(output_dir, validation, checksum_info)
    write_final_report(output_dir, validation, baseline_review, prompt_review, label_review, packet, {"status": "pending", "verified_entries": 0})
    # Re-write manifest after report/readiness exist, preserving final checksum count.
    final_count = len(checksum_entries(project_root, input_root, output_dir))
    write_freeze_manifest(output_dir, input_root, validation, final_count)
    manifest["checksum_count"] = final_count
    manifest["output_files"] = sorted(p.relative_to(output_dir).as_posix() for p in output_dir.rglob("*") if p.is_file() and p.name != CHECKSUM_FILE_NAME)
    write_json(output_dir / "benchmark_eval_pilot_v1_manifest.json", manifest)
    checksum_info = write_checksum_file(project_root, input_root, output_dir)
    checksum_verify = verify_checksum_scope(project_root, input_root, output_dir)
    write_json(output_dir / "checksum_verification_latest.json", checksum_verify)
    write_readiness_report(output_dir, validation, checksum_info)
    write_final_report(output_dir, validation, baseline_review, prompt_review, label_review, packet, checksum_verify)
    # Reports changed after checksum verification; refresh final manifest/checksums once.
    final_count = len(checksum_entries(project_root, input_root, output_dir))
    write_freeze_manifest(output_dir, input_root, validation, final_count)
    manifest["checksum_count"] = final_count
    manifest["output_files"] = sorted(p.relative_to(output_dir).as_posix() for p in output_dir.rglob("*") if p.is_file() and p.name != CHECKSUM_FILE_NAME)
    write_json(output_dir / "benchmark_eval_pilot_v1_manifest.json", manifest)
    checksum_info = write_checksum_file(project_root, input_root, output_dir)
    checksum_verify = verify_checksum_scope(project_root, input_root, output_dir)
    write_json(output_dir / "checksum_verification_latest.json", checksum_verify)
    if checksum_verify["status"] != "verified":
        fail(f"Checksum verification failed: {checksum_verify}")
    post = {rel: path_fingerprint(project_root / rel) for rel in IMMUTABLE_UPSTREAMS}
    post["input_root_actual"] = path_fingerprint(input_root)
    if pre != post:
        fail("Immutable upstream fingerprints changed during eval-pilot run")
    if prompt_review["forbidden_token_violations"] != 0 or prompt_review["future_timestamp_violations"] != 0:
        fail("Prompt quality leakage checks failed")
    if label_review["zero_positive_family_violations"] != 0 or label_review["future_target_time_violations"] != 0:
        fail("Label quality checks failed")
    log(f"completed successfully: {output_dir}")


def make_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-root", required=True, help="Immutable outputs/benchmark_tasks_v1 root.")
    parser.add_argument("--output-dir", default="outputs/benchmark_eval_pilot_v1", help="Output directory; production guardrail is outputs/benchmark_eval_pilot_v1.")
    parser.add_argument("--random-seed", type=int, default=42)
    parser.add_argument("--prompt-review-count", type=int, default=100)
    parser.add_argument("--adjudication-validation-count", type=int, default=50)
    parser.add_argument("--adjudication-test-count", type=int, default=150)
    parser.add_argument("--verify-only", action="store_true")
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = make_parser().parse_args(argv)
    build(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
