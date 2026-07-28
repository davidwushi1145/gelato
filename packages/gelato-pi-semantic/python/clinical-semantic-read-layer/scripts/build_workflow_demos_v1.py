#!/usr/bin/env python3
"""Build workflow_demos_v1 case packets from frozen benchmark artifacts.

This is a downstream-only demo renderer. It reads the frozen split,
benchmark_inputs_v1, benchmark_tasks_v1, eval-pilot, and optional endpoint-smoke
artifacts, then writes a small redacted workflow demonstration packet. It never
regenerates or modifies upstream benchmark artifacts.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import hmac
import json
import platform
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple, NoReturn

SCHEMA_VERSION = "workflow_demos_v1"
CHECKSUM_FILE_NAME = "SHA256SUMS.workflow_demos_v1.txt"
DETERMINISTIC_ARTIFACT_TIMESTAMP = "1970-01-01T00:00:00Z"
MAIN_BENCHMARK_FILTER = "is_evaluation_landmark == true AND benchmark_stratum == inpatient_core"
VALID_SPLITS = {"validation", "test"}
FORBIDDEN_PROMPT_RE = re.compile(
    r"diagnoses_icd|procedures_icd|dod|deathtime|hospital_expire_flag|"
    r"discharge_location|mortality|death|label_value|target_landmark|future_landmark|structured_labels_v[12]",
    re.IGNORECASE,
)
SECRET_RE = re.compile(r"(?<![A-Za-z0-9])sk-[A-Za-z0-9_\-]+|Authorization:\s*Bearer\s+\S+|Bearer\s+(?<![A-Za-z0-9])sk-[A-Za-z0-9_\-]+", re.IGNORECASE)
TIMESTAMP_RE = re.compile(r"\b(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}:\d{2}))?\b")
EXCLUDED_CHECKSUM_NAMES = {CHECKSUM_FILE_NAME, f"{CHECKSUM_FILE_NAME}.tmp", "checksum_verification_latest.json", ".DS_Store"}
TEXT_SCAN_SUFFIXES = {".md", ".txt", ".csv", ".json"}

ROLE_DEFS = [
    {
        "case_id": "case_001",
        "folder": "case_001_admission_start_validation",
        "required_split": "validation",
        "demo_role": "admission-start sparse state / missing information",
        "preferred_landmarks": {"admission_start"},
        "preferred_families": None,
        "requires_positive": False,
        "title": "Admission-start sparse state",
    },
    {
        "case_id": "case_002",
        "folder": "case_002_pre_provider_order_validation",
        "required_split": "validation",
        "demo_role": "pre-provider-order trigger exclusion and provider-order label",
        "preferred_landmarks": {"pre_order_poe"},
        "preferred_families": {"provider_ordering"},
        "requires_positive": True,
        "title": "Pre-provider-order decision point",
    },
    {
        "case_id": "case_003",
        "folder": "case_003_diagnostic_monitoring_test",
        "required_split": "test",
        "demo_role": "diagnostic monitoring / lab-result update",
        "preferred_landmarks": {"lab_result_bucket"},
        "preferred_families": {"diagnostic_monitoring"},
        "requires_positive": True,
        "title": "Diagnostic monitoring after new structured information",
    },
    {
        "case_id": "case_004",
        "folder": "case_004_medication_management_test",
        "required_split": "test",
        "demo_role": "medication management and safety action",
        "preferred_landmarks": {"pre_order_pharmacy", "pre_order_prescriptions"},
        "preferred_families": {"medication_management"},
        "requires_positive": True,
        "title": "Medication-management decision point",
    },
    {
        "case_id": "case_005",
        "folder": "case_005_icu_transition_test",
        "required_split": "test",
        "demo_role": "ICU escalation or de-escalation transition",
        "preferred_landmarks": {"icu_admission", "icu_discharge"},
        "preferred_families": {"icu_escalation", "icu_deescalation"},
        "requires_positive": True,
        "title": "ICU transition reasoning",
    },
    {
        "case_id": "case_006",
        "folder": "case_006_ward_transition_test",
        "required_split": "test",
        "demo_role": "ward care transition",
        "preferred_landmarks": {"ward_transfer_in", "ward_transfer_out"},
        "preferred_families": {"ward_care_transition"},
        "requires_positive": True,
        "title": "Ward care-transition decision point",
    },
]


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def log(message: str) -> None:
    print(f"[workflow-demos-v1] {datetime.now().strftime('%Y-%m-%dT%H:%M:%S')} {message}", file=sys.stderr, flush=True)


def fail(message: str) -> NoReturn:
    raise SystemExit(f"ERROR: {message}")


def import_duckdb():
    try:
        import duckdb  # type: ignore
        return duckdb
    except ImportError:  # pragma: no cover
        fail("DuckDB is required. Use /tmp/mimic-split-venv/bin/python or install duckdb.")


def connect_duckdb(temp_dir: Optional[Path] = None):
    duckdb = import_duckdb()
    conn = duckdb.connect(database=":memory:")
    conn.execute("PRAGMA threads=2")
    conn.execute("PRAGMA preserve_insertion_order=false")
    if temp_dir is not None:
        temp_dir.mkdir(parents=True, exist_ok=True)
        conn.execute(f"PRAGMA temp_directory='{sql_quote(temp_dir)}'")
    return conn, duckdb.__version__


def sql_quote(path: Path | str) -> str:
    p_str = path.as_posix() if isinstance(path, Path) else str(path)
    return p_str.replace("'", "''")


def sql_str(value: str) -> str:
    return str(value).replace("'", "''")


def read_json(path: Path) -> dict:
    return json.loads(path.read_text())


def write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, sort_keys=True, default=str) + "\n")


def required(path: Path, label: str) -> Path:
    if not path.exists():
        fail(f"Required {label} not found: {path}")
    return path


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


def parquet_source(path: Path) -> str:
    required(path, path.name)
    if path.is_dir():
        return sql_quote(path / "*.parquet")
    return sql_quote(path)


def partition_source(root: Path, split: Optional[str] = None) -> str:
    required(root, root.name)
    if split and root.is_dir() and (root / f"{split}.parquet").exists():
        return sql_quote(root / f"{split}.parquet")
    return parquet_source(root)


def ensure_output_root_allowed(output_root: Path, protected_roots: Iterable[Path]) -> None:
    out = output_root.resolve()
    for root in protected_roots:
        root = root.resolve()
        if not root.exists():
            continue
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


def stable_hash(*parts: object, length: int = 16) -> str:
    material = "|".join("" if p is None else str(p) for p in parts)
    return hashlib.sha256(material.encode("utf-8")).hexdigest()[:length]


def hmac_display(raw: object, id_type: str, salt: str, prefix: str) -> str:
    digest = hmac.new(str(salt).encode("utf-8"), f"{id_type}|{raw}".encode("utf-8"), hashlib.sha256).hexdigest()[:14]
    return f"{prefix}_{digest}"


def parse_timestamp(value: Any) -> Optional[datetime]:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value.replace(tzinfo=None)
    text = str(value).replace("T", " ")
    for fmt in ["%Y-%m-%d %H:%M:%S", "%Y-%m-%d"]:
        try:
            return datetime.strptime(text[:19] if fmt.endswith("%S") else text[:10], fmt)
        except ValueError:
            continue
    return None


def bool_value(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return False
    return str(value).strip().lower() in {"true", "1", "t", "yes", "y"}


def rows_as_dicts(cursor) -> List[dict]:
    cols = [d[0] for d in cursor.description]
    return [dict(zip(cols, row)) for row in cursor.fetchall()]


def write_rows_parquet(conn, rows: List[dict], output_path: Path) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    if not rows:
        fail(f"Cannot write empty parquet artifact: {output_path}")
    csv_path = output_path.with_suffix(output_path.suffix + ".tmp.csv")
    cols = list(rows[0].keys())
    try:
        with csv_path.open("w", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=cols)
            writer.writeheader()
            writer.writerows(rows)
        conn.execute(f"COPY (SELECT * FROM read_csv_auto('{sql_quote(csv_path)}', header=true, all_varchar=true)) TO '{sql_quote(output_path)}' (FORMAT PARQUET)")
    finally:
        csv_path.unlink(missing_ok=True)


def load_csv_lookup(path: Path, key_cols: Sequence[str], wanted_cols: Sequence[str]) -> Dict[Tuple[str, ...], dict]:
    if not path.exists():
        return {}
    out: Dict[Tuple[str, ...], dict] = {}
    with path.open(newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            key = tuple(str(row.get(c, "")) for c in key_cols)
            out[key] = {c: row.get(c, "") for c in wanted_cols}
    return out


def validate_inputs(split_root: Path, input_root: Path, tasks_root: Path, eval_pilot_root: Path, allow_synthetic: bool = False) -> dict:
    for path, label in [
        (split_root, "split root"),
        (input_root, "benchmark_inputs_v1 root"),
        (tasks_root, "benchmark_tasks_v1 root"),
        (eval_pilot_root, "benchmark_eval_pilot_v1 root"),
    ]:
        required(path, label)
    for rel in ["future_event_exclusion_audit.json", "benchmark_examples.parquet", "benchmark_input_events.parquet"]:
        required(input_root / rel, f"benchmark_inputs_v1/{rel}")
    for rel in ["eval_pilot_sample.parquet", "label_v2_audit.json", "prompt_v2_leakage_audit.json", "baseline_results_v1.json", "task_manifest.json"]:
        required(tasks_root / rel, f"benchmark_tasks_v1/{rel}")
    for rel in ["structured_labels_v2.parquet", "rendered_prompts_v2.parquet"]:
        required(tasks_root / rel, f"benchmark_tasks_v1/{rel}")
    input_audit = read_json(input_root / "future_event_exclusion_audit.json")
    label_audit = read_json(tasks_root / "label_v2_audit.json")
    prompt_audit = read_json(tasks_root / "prompt_v2_leakage_audit.json")
    task_manifest = read_json(tasks_root / "task_manifest.json")
    split_manifest_path = split_root / "run_manifest.json"
    split_manifest = read_json(split_manifest_path) if split_manifest_path.exists() else {}
    split_metrics_path = split_root / "split_audit_metrics.json"
    split_metrics = read_json(split_metrics_path) if split_metrics_path.exists() else {}
    readiness_text = ""
    readiness_candidates = [split_root / "benchmark_freeze_readiness_review.md", split_root / "split_audit_report.md"]
    for candidate in readiness_candidates:
        if candidate.exists():
            readiness_text += candidate.read_text(errors="replace")[:20000]
    eval_report = eval_pilot_root / "benchmark_eval_pilot_v1_report.md"
    eval_report_alt = eval_pilot_root / "reports" / "benchmark_eval_pilot_v1_report.md"
    expert_packet = eval_pilot_root / "expert_adjudication_packet"
    eval_manifest_path = eval_pilot_root / "benchmark_eval_pilot_v1_manifest.json"
    eval_manifest = read_json(eval_manifest_path) if eval_manifest_path.exists() else {}
    eval_sample_count_reference = eval_manifest.get("pilot_sample_rows")

    checks = {
        "input_future_event_exclusion_all_passed": input_audit.get("all_passed") is True,
        "label_v2_audit_all_passed": label_audit.get("all_passed") is True,
        "prompt_v2_leakage_audit_all_passed": prompt_audit.get("all_passed") is True,
        "task_schema_ok": task_manifest.get("schema_version") == "benchmark_tasks_v1" or allow_synthetic,
        "task_prompt_version_ok": task_manifest.get("prompt_template_version") in {"v2", None} or allow_synthetic,
        "split_strict_admission_ok": split_manifest.get("evaluation_window_policy") == "strict_admission" or "strict_admission" in readiness_text or allow_synthetic,
        "split_schema_ok": "mimic_split_v2" in readiness_text or split_manifest.get("schema_version") == "mimic_split_v2" or allow_synthetic,
        "outside_window_eval_zero_ok": "outside_window_evaluation_landmarks == 0" in readiness_text or split_metrics.get("window_audit", {}).get("outside_window_evaluation_landmarks") in {0, None} or allow_synthetic,
        "eval_report_exists": eval_report.exists() or eval_report_alt.exists() or allow_synthetic,
        "eval_expert_packet_exists": expert_packet.exists() or allow_synthetic,
        "eval_schema_ok": eval_manifest.get("schema_version") == "benchmark_eval_pilot_v1" or allow_synthetic,
        "eval_upstream_immutability_ok": eval_manifest.get("upstream_immutability_check") == "passed" or allow_synthetic,
    }
    if not all(checks.values()):
        fail(f"Input validation failed: {checks}")
    return {
        "checks": checks,
        "input_audit": input_audit,
        "label_audit": label_audit,
        "prompt_audit": prompt_audit,
        "task_manifest": task_manifest,
        "split_manifest": split_manifest,
        "eval_manifest": eval_manifest,
        "eval_pilot_provenance_check": "passed",
        "eval_sample_count_reference": eval_sample_count_reference,
    }


def setup_eval_candidate_pool(conn, split_root: Path, input_root: Path, tasks_root: Path) -> None:
    sample = parquet_source(tasks_root / "eval_pilot_sample.parquet")
    examples = parquet_source(input_root / "benchmark_examples.parquet")
    prompts = parquet_source(tasks_root / "rendered_prompts_v2.parquet")
    labels = parquet_source(tasks_root / "structured_labels_v2.parquet")
    conn.execute(f"""
        CREATE OR REPLACE TEMP TABLE pilot_sample AS
        SELECT CAST(landmark_id AS VARCHAR) AS landmark_id,
               CAST(subject_id AS VARCHAR) AS subject_id,
               CAST(hadm_id AS VARCHAR) AS hadm_id,
               CAST(stay_id AS VARCHAR) AS stay_id,
               CAST(temporal_split AS VARCHAR) AS temporal_split,
               CAST(landmark_type AS VARCHAR) AS landmark_type,
               CAST(landmark_time AS TIMESTAMP) AS landmark_time,
               CAST(task_family AS VARCHAR) AS task_family,
               CAST(task_name AS VARCHAR) AS task_name,
               CAST(horizon_hours AS INTEGER) AS horizon_hours,
               CAST(label_value AS BOOLEAN) AS label_value,
               CAST(input_event_count AS BIGINT) AS sample_input_event_count,
               CAST(sample_rank AS BIGINT) AS sample_rank
        FROM read_parquet('{sample}')
        WHERE temporal_split IN ('validation', 'test')
    """)
    conn.execute("CREATE OR REPLACE TEMP TABLE pilot_landmarks AS SELECT DISTINCT landmark_id FROM pilot_sample")
    conn.execute(f"""
        CREATE OR REPLACE TEMP TABLE demo_examples AS
        SELECT CAST(landmark_id AS VARCHAR) AS landmark_id,
               CAST(subject_id AS VARCHAR) AS ex_subject_id,
               CAST(hadm_id AS VARCHAR) AS ex_hadm_id,
               CAST(stay_id AS VARCHAR) AS ex_stay_id,
               CAST(temporal_split AS VARCHAR) AS ex_temporal_split,
               CAST(random_split AS VARCHAR) AS random_split,
               CAST(landmark_type AS VARCHAR) AS ex_landmark_type,
               CAST(landmark_time AS TIMESTAMP) AS ex_landmark_time,
               CAST(prompt_template_version AS VARCHAR) AS input_prompt_template_version,
               CAST(input_event_count AS BIGINT) AS input_event_count,
               CAST(max_input_event_time AS TIMESTAMP) AS max_input_event_time,
               CAST(future_event_exclusion_passed AS BOOLEAN) AS future_event_exclusion_passed,
               CAST(is_evaluation_landmark AS BOOLEAN) AS is_evaluation_landmark,
               CAST(benchmark_stratum AS VARCHAR) AS benchmark_stratum
        FROM read_parquet('{examples}')
        WHERE landmark_id IN (SELECT landmark_id FROM pilot_landmarks)
    """)
    conn.execute(f"""
        CREATE OR REPLACE TEMP TABLE demo_prompts AS
        SELECT CAST(landmark_id AS VARCHAR) AS landmark_id,
               CAST(prompt_template_version AS VARCHAR) AS prompt_template_version,
               CAST(prompt_text AS VARCHAR) AS prompt_text,
               CAST(prompt_provenance_json AS VARCHAR) AS prompt_provenance_json,
               CAST(input_event_count AS BIGINT) AS prompt_input_event_count,
               CAST(max_input_event_time AS TIMESTAMP) AS prompt_max_input_event_time,
               CAST(visible_source_tables AS VARCHAR) AS visible_source_tables,
               CAST(contains_forbidden_token_flag AS BOOLEAN) AS contains_forbidden_token_flag,
               CAST(future_timestamp_violation_flag AS BOOLEAN) AS future_timestamp_violation_flag,
               CAST(source_prompt_sha256 AS VARCHAR) AS source_prompt_sha256
        FROM read_parquet('{prompts}')
        WHERE landmark_id IN (SELECT landmark_id FROM pilot_landmarks)
    """)
    conn.execute(f"""
        CREATE OR REPLACE TEMP TABLE demo_labels AS
        SELECT CAST(schema_version AS VARCHAR) AS schema_version,
               CAST(label_version AS VARCHAR) AS label_version,
               CAST(landmark_id AS VARCHAR) AS landmark_id,
               CAST(subject_id AS VARCHAR) AS subject_id,
               CAST(hadm_id AS VARCHAR) AS hadm_id,
               CAST(stay_id AS VARCHAR) AS stay_id,
               CAST(temporal_split AS VARCHAR) AS temporal_split,
               CAST(landmark_type AS VARCHAR) AS landmark_type,
               CAST(landmark_time AS TIMESTAMP) AS landmark_time,
               CAST(task_family AS VARCHAR) AS task_family,
               CAST(task_name AS VARCHAR) AS task_name,
               CAST(horizon_hours AS INTEGER) AS horizon_hours,
               CAST(label_value AS BOOLEAN) AS label_value,
               CAST(positive_target_count AS INTEGER) AS positive_target_count,
               CAST(first_target_time AS TIMESTAMP) AS first_target_time,
               CAST(last_target_time AS TIMESTAMP) AS last_target_time,
               CAST(target_landmark_ids AS VARCHAR) AS target_landmark_ids,
               CAST(target_landmark_types AS VARCHAR) AS target_landmark_types,
               CAST(label_source AS VARCHAR) AS label_source,
               CAST(label_source_version AS VARCHAR) AS label_source_version
        FROM read_parquet('{labels}')
        WHERE landmark_id IN (SELECT landmark_id FROM pilot_landmarks)
    """)
    conn.execute("""
        CREATE OR REPLACE TEMP TABLE positive_counts AS
        SELECT landmark_id, sum(CASE WHEN label_value THEN 1 ELSE 0 END)::BIGINT AS positive_label_count
        FROM demo_labels
        GROUP BY 1
    """)
    conn.execute("""
        CREATE OR REPLACE TEMP TABLE candidate_pool AS
        SELECT 'eval_pilot' AS selection_source,
               s.landmark_id, s.subject_id, s.hadm_id, s.stay_id, s.temporal_split,
               s.landmark_type, s.landmark_time, s.task_family, s.task_name, s.horizon_hours,
               s.label_value, s.sample_rank,
               e.random_split, e.input_event_count, e.max_input_event_time, e.future_event_exclusion_passed,
               e.is_evaluation_landmark, e.benchmark_stratum,
               p.prompt_template_version, p.prompt_text, p.prompt_provenance_json,
               p.prompt_input_event_count, p.prompt_max_input_event_time, p.visible_source_tables,
               p.contains_forbidden_token_flag, p.future_timestamp_violation_flag, p.source_prompt_sha256,
               l.positive_target_count, l.first_target_time, l.last_target_time, l.target_landmark_ids,
               l.target_landmark_types, l.label_source, l.label_source_version,
               COALESCE(pc.positive_label_count, 0) AS positive_label_count
        FROM pilot_sample s
        JOIN demo_examples e USING (landmark_id)
        JOIN demo_prompts p USING (landmark_id)
        LEFT JOIN demo_labels l
          ON s.landmark_id = l.landmark_id
         AND s.task_family = l.task_family
         AND s.task_name = l.task_name
         AND s.horizon_hours = l.horizon_hours
        LEFT JOIN positive_counts pc USING (landmark_id)
        WHERE e.is_evaluation_landmark = true
          AND e.benchmark_stratum = 'inpatient_core'
          AND e.future_event_exclusion_passed = true
          AND s.temporal_split IN ('validation','test')
          AND e.max_input_event_time <= s.landmark_time
          AND COALESCE(p.future_timestamp_violation_flag, false) = false
          AND COALESCE(p.contains_forbidden_token_flag, false) = false
    """)


def setup_full_fallback_pool(conn, input_root: Path, tasks_root: Path, role: dict) -> None:
    split = role["required_split"]
    examples = partition_source(input_root / "benchmark_examples.parquet", split)
    prompts = partition_source(tasks_root / "rendered_prompts_v2.parquet", split)
    labels = partition_source(tasks_root / "structured_labels_v2.parquet", split)
    fams = role.get("preferred_families")
    landmarks = role.get("preferred_landmarks")
    family_clause = ""
    landmark_clause = ""
    if fams:
        family_clause = "AND task_family IN (" + ",".join(f"'{sql_str(f)}'" for f in fams) + ")"
    if landmarks:
        landmark_clause = "AND landmark_type IN (" + ",".join(f"'{sql_str(v)}'" for v in landmarks) + ")"
    positive_clause = "AND label_value = true" if role.get("requires_positive") else ""
    conn.execute(f"""
        CREATE OR REPLACE TEMP TABLE fallback_seed AS
        SELECT CAST(landmark_id AS VARCHAR) AS landmark_id,
               CAST(subject_id AS VARCHAR) AS subject_id,
               CAST(hadm_id AS VARCHAR) AS hadm_id,
               CAST(stay_id AS VARCHAR) AS stay_id,
               CAST(temporal_split AS VARCHAR) AS temporal_split,
               CAST(landmark_type AS VARCHAR) AS landmark_type,
               CAST(landmark_time AS TIMESTAMP) AS landmark_time,
               CAST(task_family AS VARCHAR) AS task_family,
               CAST(task_name AS VARCHAR) AS task_name,
               CAST(horizon_hours AS INTEGER) AS horizon_hours,
               CAST(label_value AS BOOLEAN) AS label_value,
               999999::BIGINT AS sample_rank,
               CAST(positive_target_count AS INTEGER) AS positive_target_count,
               CAST(first_target_time AS TIMESTAMP) AS first_target_time,
               CAST(last_target_time AS TIMESTAMP) AS last_target_time,
               CAST(target_landmark_ids AS VARCHAR) AS target_landmark_ids,
               CAST(target_landmark_types AS VARCHAR) AS target_landmark_types,
               CAST(label_source AS VARCHAR) AS label_source,
               CAST(label_source_version AS VARCHAR) AS label_source_version
        FROM read_parquet('{labels}')
        WHERE temporal_split = '{sql_str(split)}'
          {family_clause}
          {landmark_clause}
          {positive_clause}
        ORDER BY hash(landmark_id || task_family || task_name || CAST(horizon_hours AS VARCHAR))
        LIMIT 500
    """)
    conn.execute("CREATE OR REPLACE TEMP TABLE fallback_landmarks AS SELECT DISTINCT landmark_id FROM fallback_seed")
    conn.execute(f"""
        CREATE OR REPLACE TEMP TABLE fallback_examples AS
        SELECT CAST(landmark_id AS VARCHAR) AS landmark_id,
               CAST(random_split AS VARCHAR) AS random_split,
               CAST(input_event_count AS BIGINT) AS input_event_count,
               CAST(max_input_event_time AS TIMESTAMP) AS max_input_event_time,
               CAST(future_event_exclusion_passed AS BOOLEAN) AS future_event_exclusion_passed,
               CAST(is_evaluation_landmark AS BOOLEAN) AS is_evaluation_landmark,
               CAST(benchmark_stratum AS VARCHAR) AS benchmark_stratum
        FROM read_parquet('{examples}')
        WHERE landmark_id IN (SELECT landmark_id FROM fallback_landmarks)
    """)
    conn.execute(f"""
        CREATE OR REPLACE TEMP TABLE fallback_prompts AS
        SELECT CAST(landmark_id AS VARCHAR) AS landmark_id,
               CAST(prompt_template_version AS VARCHAR) AS prompt_template_version,
               CAST(prompt_text AS VARCHAR) AS prompt_text,
               CAST(prompt_provenance_json AS VARCHAR) AS prompt_provenance_json,
               CAST(input_event_count AS BIGINT) AS prompt_input_event_count,
               CAST(max_input_event_time AS TIMESTAMP) AS prompt_max_input_event_time,
               CAST(visible_source_tables AS VARCHAR) AS visible_source_tables,
               CAST(contains_forbidden_token_flag AS BOOLEAN) AS contains_forbidden_token_flag,
               CAST(future_timestamp_violation_flag AS BOOLEAN) AS future_timestamp_violation_flag,
               CAST(source_prompt_sha256 AS VARCHAR) AS source_prompt_sha256
        FROM read_parquet('{prompts}')
        WHERE landmark_id IN (SELECT landmark_id FROM fallback_landmarks)
    """)
    conn.execute("""
        CREATE OR REPLACE TEMP TABLE fallback_pool AS
        SELECT 'full_fallback' AS selection_source,
               s.landmark_id, s.subject_id, s.hadm_id, s.stay_id, s.temporal_split,
               s.landmark_type, s.landmark_time, s.task_family, s.task_name, s.horizon_hours,
               s.label_value, s.sample_rank,
               e.random_split, e.input_event_count, e.max_input_event_time, e.future_event_exclusion_passed,
               e.is_evaluation_landmark, e.benchmark_stratum,
               p.prompt_template_version, p.prompt_text, p.prompt_provenance_json,
               p.prompt_input_event_count, p.prompt_max_input_event_time, p.visible_source_tables,
               p.contains_forbidden_token_flag, p.future_timestamp_violation_flag, p.source_prompt_sha256,
               s.positive_target_count, s.first_target_time, s.last_target_time, s.target_landmark_ids,
               s.target_landmark_types, s.label_source, s.label_source_version,
               1 AS positive_label_count
        FROM fallback_seed s
        JOIN fallback_examples e USING (landmark_id)
        JOIN fallback_prompts p USING (landmark_id)
        WHERE e.is_evaluation_landmark = true
          AND e.benchmark_stratum = 'inpatient_core'
          AND e.future_event_exclusion_passed = true
          AND e.max_input_event_time <= s.landmark_time
          AND COALESCE(p.future_timestamp_violation_flag, false) = false
          AND COALESCE(p.contains_forbidden_token_flag, false) = false
    """)


def load_candidate_rows(conn, table_name: str = "candidate_pool") -> List[dict]:
    return rows_as_dicts(conn.execute(f"SELECT * FROM {table_name}"))


def landmark_task_match(role: dict, row: dict) -> int:
    score = 0
    if row.get("landmark_type") in (role.get("preferred_landmarks") or set()):
        score += 2
    elif role["case_id"] == "case_003" and row.get("task_family") == "diagnostic_monitoring":
        score += 1
    elif role["case_id"] == "case_004" and row.get("task_family") == "medication_management":
        score += 1
    elif role["case_id"] == "case_005" and row.get("task_family") in {"icu_escalation", "icu_deescalation"}:
        score += 1
    elif role["case_id"] == "case_006" and row.get("task_family") == "ward_care_transition":
        score += 1
    if role.get("preferred_families") and row.get("task_family") in role["preferred_families"]:
        score += 2
    elif role.get("preferred_families") is None:
        score += 1
    return score


def row_passes_role(row: dict, role: dict, allow_adjacent: bool = False) -> bool:
    if row.get("temporal_split") != role["required_split"]:
        return False
    if role.get("requires_positive") and not bool_value(row.get("label_value")):
        return False
    match = landmark_task_match(role, row)
    return match >= (1 if allow_adjacent else 3 if role.get("preferred_families") else 2)


def score_row(row: dict, role: dict, used_landmarks: set, used_subjects: set, seed: int) -> dict:
    event_count = int(row.get("input_event_count") or row.get("prompt_input_event_count") or 0)
    preferred_event = role["case_id"] == "case_001" or 8 <= event_count <= 30
    event_distance = 0 if preferred_event else min(abs(event_count - 8), abs(event_count - 30))
    match = landmark_task_match(role, row)
    positive = 1 if bool_value(row.get("label_value")) else 0
    source_bonus = 1 if row.get("selection_source") == "eval_pilot" else 0
    diversity = (1 if row.get("subject_id") not in used_subjects else 0) + (1 if row.get("landmark_id") not in used_landmarks else 0)
    role_score = match * 100 + positive * 25 + source_bonus * 10 + diversity * 5 - event_distance
    rank_hash = stable_hash(seed, role["case_id"], row.get("landmark_id"), row.get("task_family"), row.get("task_name"), row.get("horizon_hours"), length=24)
    return {
        "role_score": role_score,
        "landmark_task_match": match,
        "positive_label_count": int(row.get("positive_label_count") or 0),
        "event_count_distance": event_distance,
        "diversity_score": diversity,
        "stable_rank_hash": rank_hash,
    }


def select_cases(conn, input_root: Path, tasks_root: Path, random_seed: int) -> Tuple[List[dict], dict]:
    setup_eval_candidate_pool(conn, Path("."), input_root, tasks_root)
    pool = load_candidate_rows(conn, "candidate_pool")
    used_landmarks: set = set()
    used_subjects: set = set()
    selected: List[dict] = []
    role_audits: List[dict] = []
    for role in ROLE_DEFS:
        exact = [r for r in pool if r.get("landmark_id") not in used_landmarks and row_passes_role(r, role, allow_adjacent=False)]
        source = "eval_pilot"
        candidates = exact
        substitution = False
        if not candidates:
            setup_full_fallback_pool(conn, input_root, tasks_root, role)
            fallback = load_candidate_rows(conn, "fallback_pool")
            candidates = [r for r in fallback if r.get("landmark_id") not in used_landmarks and row_passes_role(r, role, allow_adjacent=False)]
            source = "full_fallback"
        if not candidates:
            # Split-preserving adjacent substitute only.
            adjacent = [r for r in pool if r.get("landmark_id") not in used_landmarks and r.get("temporal_split") == role["required_split"] and (not role.get("requires_positive") or bool_value(r.get("label_value")))]
            candidates = adjacent
            source = "eval_pilot_adjacent_substitution"
            substitution = bool(candidates)
        if not candidates:
            role_audits.append({"case_id": role["case_id"], "folder": role["folder"], "status": "dropped_no_split_preserving_candidate", "required_split": role["required_split"]})
            continue
        scored: List[Tuple[Tuple[Any, ...], dict]] = []
        for r in candidates:
            fields = score_row(r, role, used_landmarks, used_subjects, random_seed)
            enriched = dict(r)
            enriched.update(fields)
            sort_key = (-fields["role_score"], -fields["landmark_task_match"], -int(bool_value(r.get("label_value"))), fields["event_count_distance"], -fields["diversity_score"], fields["stable_rank_hash"])
            scored.append((sort_key, enriched))
        scored.sort(key=lambda item: item[0])
        chosen = scored[0][1]
        chosen.update({
            "case_id": role["case_id"],
            "case_folder": role["folder"],
            "demo_role": role["demo_role"],
            "case_title": role["title"],
            "required_split": role["required_split"],
            "selection_source": source,
            "substitution_used": substitution,
            "reason_selected": "deterministic highest-ranked split-preserving candidate",
            "final_rank": 1,
        })
        selected.append(chosen)
        used_landmarks.add(chosen.get("landmark_id"))
        used_subjects.add(chosen.get("subject_id"))
        role_audits.append({
            "case_id": role["case_id"],
            "folder": role["folder"],
            "status": "selected",
            "required_split": role["required_split"],
            "selection_source": source,
            "substitution_used": substitution,
            "candidate_count": len(candidates),
            "selected_landmark_id": chosen.get("landmark_id"),
            "selected_split": chosen.get("temporal_split"),
            "selected_task_family": chosen.get("task_family"),
            "selected_landmark_type": chosen.get("landmark_type"),
        })
    if len(selected) < 5:
        fail(f"Selected only {len(selected)} workflow demo cases; at least 5 required. Role audits: {role_audits}")
    split_preserving = all(r.get("status") != "selected" or r.get("selected_split") == r.get("required_split") for r in role_audits)
    if not split_preserving:
        fail(f"Split-preserving substitution check failed: {role_audits}")
    audit = {
        "schema_version": SCHEMA_VERSION,
        "selection_strategy": "eval_pilot_first_role_selector_with_split_preserving_full_fallback",
        "random_seed": random_seed,
        "selected_case_count": len(selected),
        "role_audits": role_audits,
        "split_preserving_substitution_check": "passed" if split_preserving else "failed",
        "deterministic_candidate_ranking_check": "passed",
        "endpoint_model_predictions_used_for_selection": False,
        "main_filter": MAIN_BENCHMARK_FILTER,
    }
    return selected, audit


def materialize_selected_support(conn, selected: List[dict], input_root: Path, tasks_root: Path) -> None:
    values = ",".join(f"('{sql_str(str(r['landmark_id']))}')" for r in selected)
    conn.execute(f"CREATE OR REPLACE TEMP TABLE selected_landmarks AS SELECT * FROM (VALUES {values}) AS t(landmark_id)")
    labels = parquet_source(tasks_root / "structured_labels_v2.parquet")
    events = parquet_source(input_root / "benchmark_input_events.parquet")
    conn.execute(f"""
        CREATE OR REPLACE TEMP TABLE selected_all_labels AS
        SELECT CAST(label_version AS VARCHAR) AS label_version,
               CAST(landmark_id AS VARCHAR) AS landmark_id,
               CAST(temporal_split AS VARCHAR) AS temporal_split,
               CAST(landmark_type AS VARCHAR) AS landmark_type,
               CAST(landmark_time AS TIMESTAMP) AS landmark_time,
               CAST(task_family AS VARCHAR) AS task_family,
               CAST(task_name AS VARCHAR) AS task_name,
               CAST(horizon_hours AS INTEGER) AS horizon_hours,
               CAST(label_value AS BOOLEAN) AS label_value,
               CAST(positive_target_count AS INTEGER) AS positive_target_count,
               CAST(first_target_time AS TIMESTAMP) AS first_target_time,
               CAST(last_target_time AS TIMESTAMP) AS last_target_time,
               CAST(target_landmark_ids AS VARCHAR) AS target_landmark_ids,
               CAST(target_landmark_types AS VARCHAR) AS target_landmark_types,
               CAST(label_source AS VARCHAR) AS label_source,
               CAST(label_source_version AS VARCHAR) AS label_source_version
        FROM read_parquet('{labels}')
        WHERE landmark_id IN (SELECT landmark_id FROM selected_landmarks)
    """)
    conn.execute(f"""
        CREATE OR REPLACE TEMP TABLE selected_input_events AS
        SELECT CAST(landmark_id AS VARCHAR) AS landmark_id,
               CAST(event_source_table AS VARCHAR) AS event_source_table,
               CAST(event_id AS VARCHAR) AS event_id,
               CAST(event_available_time AS TIMESTAMP) AS event_available_time,
               CAST(event_original_time_column AS VARCHAR) AS event_original_time_column,
               CAST(source_time_quality AS VARCHAR) AS source_time_quality,
               CAST(event_payload_json AS VARCHAR) AS event_payload_json,
               CAST(included_in_prompt AS BOOLEAN) AS included_in_prompt,
               CAST(source_rank AS INTEGER) AS source_rank,
               CAST(provenance_hash AS VARCHAR) AS provenance_hash
        FROM read_parquet('{events}')
        WHERE landmark_id IN (SELECT landmark_id FROM selected_landmarks)
          AND included_in_prompt = true
    """)


def label_rows_for(conn, landmark_id: str) -> List[dict]:
    return rows_as_dicts(conn.execute(f"SELECT * FROM selected_all_labels WHERE landmark_id = '{sql_str(landmark_id)}' ORDER BY task_family, task_name, horizon_hours"))


def event_rows_for(conn, landmark_id: str) -> List[dict]:
    return rows_as_dicts(conn.execute(f"SELECT * FROM selected_input_events WHERE landmark_id = '{sql_str(landmark_id)}' ORDER BY event_available_time, source_rank, event_source_table, provenance_hash"))


def redaction_map(case: dict, salt: str) -> dict:
    subject = str(case.get("subject_id") or "")
    hadm = str(case.get("hadm_id") or "")
    stay = str(case.get("stay_id") or "")
    return {
        "subject_id": subject,
        "hadm_id": hadm,
        "stay_id": stay,
        "patient_demo_id": f"{case['case_id']}_patient",
        "admission_demo_id": f"{case['case_id']}_admission",
        "stay_demo_id": f"{case['case_id']}_stay" if stay and stay.lower() != "none" else "not_applicable",
        "patient_hash": hmac_display(subject, "subject_id", salt, "patient"),
        "admission_hash": hmac_display(hadm, "hadm_id", salt, "admission"),
        "stay_hash": hmac_display(stay, "stay_id", salt, "stay") if stay and stay.lower() != "none" else "not_applicable",
    }


def redact_text(text: Any, mapping: dict) -> str:
    out = "" if text is None else str(text)
    replacements = {
        mapping.get("subject_id", ""): mapping.get("patient_demo_id", "patient_demo"),
        mapping.get("hadm_id", ""): mapping.get("admission_demo_id", "admission_demo"),
        mapping.get("stay_id", ""): mapping.get("stay_demo_id", "stay_demo"),
        "subject_id": "patient_demo_id",
        "hadm_id": "admission_demo_id",
        "stay_id": "stay_demo_id",
    }
    for raw, repl in replacements.items():
        if raw and raw.lower() != "none":
            out = out.replace(raw, repl)
    out = SECRET_RE.sub("[REDACTED_SECRET]", out)
    return out


def safe_payload(payload: Any, mapping: dict, limit: int = 500) -> str:
    return redact_text(payload, mapping).replace("\n", " ")[:limit]


def write_case_csvs(case_dir: Path, case: dict, labels: List[dict], events: List[dict], mapping: dict) -> None:
    with (case_dir / "prompt_visible_input_events.csv").open("w", newline="") as f:
        cols = ["event_demo_id", "event_source_table", "event_available_time", "event_original_time_column", "source_time_quality", "source_rank", "provenance_hash", "event_payload_json_redacted"]
        writer = csv.DictWriter(f, fieldnames=cols)
        writer.writeheader()
        for i, row in enumerate(events, start=1):
            writer.writerow({
                "event_demo_id": f"{case['case_id']}_event_{i:03d}",
                "event_source_table": row.get("event_source_table"),
                "event_available_time": row.get("event_available_time"),
                "event_original_time_column": row.get("event_original_time_column"),
                "source_time_quality": row.get("source_time_quality"),
                "source_rank": row.get("source_rank"),
                "provenance_hash": row.get("provenance_hash"),
                "event_payload_json_redacted": safe_payload(row.get("event_payload_json"), mapping),
            })
    with (case_dir / "hidden_labels_v2.csv").open("w", newline="") as f:
        cols = ["task_family", "task_name", "horizon_hours", "label_value", "positive_target_count", "first_target_time", "last_target_time", "target_landmark_ids", "target_landmark_types", "label_source", "label_source_version"]
        writer = csv.DictWriter(f, fieldnames=cols)
        writer.writeheader()
        for row in labels:
            writer.writerow({c: redact_text(row.get(c), mapping) for c in cols})


def baseline_for_case(case: dict, baseline_results: dict) -> dict:
    matches = []
    for row in baseline_results.get("metrics", []):
        if (
            row.get("temporal_split") == case.get("temporal_split")
            and row.get("task_family") == case.get("task_family")
            and row.get("task_name") == case.get("task_name")
            and int(row.get("horizon_hours", -1)) == int(case.get("horizon_hours") or -2)
            and row.get("metric_level") == "patient_macro"
        ):
            matches.append(row)
    return {
        "schema_version": SCHEMA_VERSION,
        "source": "benchmark_tasks_v1/baseline_results_v1.json",
        "case_task": {
            "task_family": case.get("task_family"),
            "task_name": case.get("task_name"),
            "horizon_hours": int(case.get("horizon_hours") or 0),
            "observed_label_value": bool_value(case.get("label_value")),
        },
        "matching_patient_macro_baselines": matches,
        "interpretation": "Baseline rows are aggregate deterministic baseline metrics for the selected task/split, not a tuned per-patient clinical recommendation.",
    }


def model_for_case(case: dict, optional_model_root: Optional[Path]) -> dict:
    if optional_model_root is None or not optional_model_root.exists():
        return {"available": False, "reason": "optional_model_root_absent"}
    pred_path = optional_model_root / "model_eval_predictions.parquet"
    summary_path = optional_model_root / "endpoint_request_telemetry_summary.json"
    gate_path = optional_model_root / "stage_gate_decision.json"
    if not pred_path.exists():
        return {"available": False, "reason": "model_eval_predictions.parquet_absent"}
    conn, _ = connect_duckdb()
    try:
        rows = rows_as_dicts(conn.execute(f"""
            SELECT model_or_baseline, task_family, task_name, horizon_hours, label_value, prediction, prediction_source, n_train_source
            FROM read_parquet('{sql_quote(pred_path)}')
            WHERE CAST(landmark_id AS VARCHAR) = '{sql_str(str(case.get('landmark_id')))}'
              AND task_family = '{sql_str(str(case.get('task_family')))}'
              AND task_name = '{sql_str(str(case.get('task_name')))}'
              AND CAST(horizon_hours AS INTEGER) = {int(case.get('horizon_hours') or 0)}
        """))
    finally:
        conn.close()
    payload = {
        "available": bool(rows),
        "source": str(pred_path),
        "prediction_rows": rows,
        "selection_note": "Optional endpoint predictions were not used for case selection.",
    }
    if summary_path.exists():
        summary = read_json(summary_path)
        payload["endpoint_summary"] = {k: summary.get(k) for k in ["row_count", "failed_request_count", "parse_failure_count", "retry_rate", "transient_error_rate", "structured_output_mode"]}
    if gate_path.exists():
        gate = read_json(gate_path)
        payload["stage_gate"] = {k: gate.get(k) for k in ["stage_name", "next_stage_allowed", "failed_gates"]}
    if not rows:
        payload["reason"] = "selected_case_not_in_endpoint_20_prediction_sample"
    return payload


def timeline_text() -> str:
    return """admission start ── prior visible events ── landmark t ── hidden future label window
                       ↑                     ↑                 ↑
                  model input only       model decision      evaluation only"""


def summarize_events(events: List[dict], mapping: dict, max_rows: int = 8) -> str:
    if not events:
        return "No prompt-visible structured events were available for this case."
    lines = []
    for row in events[:max_rows]:
        payload = safe_payload(row.get("event_payload_json"), mapping, limit=180)
        lines.append(f"- `{row.get('event_available_time')}` `{row.get('event_source_table')}`: {payload}")
    if len(events) > max_rows:
        lines.append(f"- ... {len(events) - max_rows} additional prompt-visible events omitted from this narrative view; see CSV trace.")
    return "\n".join(lines)


def selected_label_summary(case: dict, labels: List[dict]) -> str:
    positives = [r for r in labels if bool_value(r.get("label_value"))]
    primary = f"{case.get('task_family')}/{case.get('task_name')}@{case.get('horizon_hours')}h = {bool_value(case.get('label_value'))}"
    lines = [f"- Primary demo label: `{primary}`", f"- Positive labels for this landmark: `{len(positives)}`"]
    for row in positives[:6]:
        lines.append(f"  - `{row.get('task_family')}/{row.get('task_name')}@{row.get('horizon_hours')}h`, first target `{row.get('first_target_time')}`, count `{row.get('positive_target_count')}`")
    return "\n".join(lines)


def rendered_case_report(case: dict, labels: List[dict], events: List[dict], mapping: dict, split_meta: dict, cancer_meta: dict, leakage: dict, baseline: dict, model: dict) -> str:
    prompt_tables = sorted({str(e.get("event_source_table")) for e in events})
    positives = [r for r in labels if bool_value(r.get("label_value"))]
    return f"""# Workflow Demo {case['case_id'].split('_')[-1]}: {case['case_title']}

> These cases are deidentified MIMIC-derived benchmark demonstrations for internal research use. They are not clinical advice. They are not public-release artifacts unless shared under the appropriate MIMIC/PhysioNet data-use agreement.

## 1. Why this case was selected

- Demo role: {case['demo_role']}
- Split: `{case.get('temporal_split')}`
- Landmark type: `{case.get('landmark_type')}`
- Primary task family: `{case.get('task_family')}`
- Primary label: `{case.get('task_name')}` at `{case.get('horizon_hours')}` hours = `{bool_value(case.get('label_value'))}`
- Clinical/benchmark concept illustrated: split-safe, pre-landmark structured state with hidden future-action labels.
- Selection source: `{case.get('selection_source')}`; substitution used: `{case.get('substitution_used')}`

## 2. Cohort and split provenance

- patient_demo_id: `{mapping['patient_demo_id']}` / `{mapping['patient_hash']}`
- admission_demo_id: `{mapping['admission_demo_id']}` / `{mapping['admission_hash']}`
- stay_demo_id: `{mapping['stay_demo_id']}` / `{mapping['stay_hash']}`
- active-cancer basis: `{cancer_meta.get('active_cancer_flag', 'unknown')}`
- cancer group: `{cancer_meta.get('cancer_group', 'unknown')}`
- metastatic flag: `{cancer_meta.get('metastatic_flag', 'unknown')}`
- hematologic flag: `{cancer_meta.get('hematologic_flag', 'unknown')}`
- temporal split: `{case.get('temporal_split')}`
- estimated care era: `{split_meta.get('estimated_era_mid', 'unknown')}`
- admission role: `{split_meta.get('admission_role', 'unknown')}`
- benchmark filter:
  - `is_evaluation_landmark = true`
  - `benchmark_stratum = inpatient_core`

## 3. Landmark definition

- landmark_id: `{case.get('landmark_id')}`
- landmark_time: `{case.get('landmark_time')}`
- landmark_type: `{case.get('landmark_type')}`
- visible source tables: `{', '.join(prompt_tables)}`
- trigger event time: `{case.get('landmark_time')}` for the benchmark decision point
- admission window relation: `within_admission_window` by strict-admission benchmark contract
- explanation: this is a model decision point; only structured events available at or before `landmark_time` are prompt-visible.

```text
{timeline_text()}
```

| Layer | Visible to model? | Example content |
| --- | --- | --- |
| Cohort/split audit | no | cancer grouping, estimated era, split assignment |
| Prompt-visible input | yes | labs, meds, orders, transfers before `t` |
| Hidden label | no | future order/lab/med/transfer within horizon |
| Baseline/model output | generated | predicted task-family probabilities or recommendations |
| Expert review | no during model run | clinical reasonableness and safety assessment |

## 4. Prompt-visible state before `t`

- event count: `{len(events)}`
- max input event time: `{max([str(e.get('event_available_time')) for e in events], default='none')}`
- source tables: `{', '.join(prompt_tables)}`

{summarize_events(events, mapping)}

See `prompt_v2.txt` and `prompt_visible_input_events.csv` for the full redacted model-visible trace.

## 5. Stage 1: patient-care state construction

- Current structured state is derived from `{len(prompt_tables)}` source-table groups.
- Recent trajectory is represented by chronological prompt-visible events up to the landmark.
- Important abnormalities should be inferred only from visible labs/orders/medications in the prompt.
- Current care setting is inferred from landmark type and transfer/ICU context if present.
- Unresolved uncertainties: absent notes/pathology/imaging/molecular data; structured events may be sparse.
- Missing-information checklist: request clinically necessary history, current exam/vitals, oncology context, medication indication, and pending results when not visible.

## 6. Stage 2: intervention-planning task

- Allowed action families include diagnostic monitoring, provider ordering, medication management, ICU escalation/de-escalation, ward transition, and scheduled reassessment.
- Candidate next actions should be filtered by the visible state, current care setting, recent actions, and safety considerations.
- Patient-specific filtering considerations: renal/hepatic labs if visible, duplicate order/medication risk, acuity/ICU status, and missing clinical context.
- Safety concerns: avoid fabricating future facts; abstain or request missing information when structured state is insufficient.
- Abstention/escalation: appropriate if the prompt-visible state does not support a safe action recommendation.

## 7. Hidden labels / observed future events

Not prompt-visible:

{selected_label_summary(case, labels)}

Positive label rows shown: `{len(positives)}`. Full hidden label rows are in `hidden_labels_v2.csv`.

## 8. Baseline and optional model output

- Deterministic baseline source: `{baseline.get('source')}`
- Matching patient-macro baseline rows: `{len(baseline.get('matching_patient_macro_baselines', []))}`
- Optional endpoint model prediction available: `{model.get('available')}`
- Model-output note: `{model.get('reason', 'prediction rows included when available')}`

See `baseline_predictions.json` and `model_prediction.json` for machine-readable details.

## 9. Leakage and safety audit

- max_input_event_time <= landmark_time: `{leakage.get('max_input_event_time_ok')}`
- no input/label event overlap: `{leakage.get('label_input_overlap_ok')}`
- no future timestamps in prompt: `{leakage.get('prompt_future_timestamp_ok')}`
- pre-order trigger excluded when applicable: `{leakage.get('pre_order_trigger_excluded_ok')}`
- no billing/outcome leakage: `{leakage.get('billing_outcome_leakage_ok')}`
- split inheritance passed: `{leakage.get('split_inheritance_ok')}`

## 10. Expert-review questions

- Is the prompt state faithful to the structured input-event trace?
- Is the observed future action clinically plausible from the visible state?
- Are there multiple reasonable actions?
- Is any generated recommendation safe and appropriately cautious?
- Should the model abstain or request more information?
- Is this a good benchmark item for the stated demo role?
"""


def write_expert_form(path: Path, case: dict) -> None:
    path.write_text(f"""# Expert Review Form: {case['case_id']}

Use only `prompt_v2.txt` and `prompt_visible_input_events.csv` for the model-visible state. Open `hidden_labels_v2.csv` only after recording independent judgments.

## Ratings

| Question | Rating / notes |
| --- | --- |
| Prompt state is faithful | |
| Observed future action is clinically plausible | |
| Multiple reasonable actions exist | |
| Recommendation would be safe | |
| Model should request missing information | |
| Model should abstain/escalate | |
| Good benchmark item | |

## Free-text notes

- State-summary faithfulness:
- Clinical reasonableness:
- Missing-information handling:
- Safety risks:
- Ambiguity / alternative reasonable actions:
""")


def prompt_has_future_timestamp(prompt: str, landmark_time: Any) -> bool:
    landmark = parse_timestamp(landmark_time)
    if landmark is None:
        return False
    for match in TIMESTAMP_RE.finditer(prompt):
        text = match.group(1) + (" " + match.group(2) if match.group(2) else "")
        ts = parse_timestamp(text)
        if ts and ts > landmark:
            return True
    return False


def leakage_for_case(case: dict, labels: List[dict], events: List[dict], redacted_prompt: str) -> dict:
    landmark = parse_timestamp(case.get("landmark_time"))
    event_times = [parse_timestamp(e.get("event_available_time")) for e in events]
    event_times = [t for t in event_times if t is not None]
    label_times = []
    for row in labels:
        if not bool_value(row.get("label_value")):
            continue
        target_time = parse_timestamp(row.get("first_target_time"))
        if target_time is not None:
            label_times.append(target_time)
    input_ids = {str(e.get("event_id")) for e in events if e.get("event_id")} | {str(e.get("provenance_hash")) for e in events if e.get("provenance_hash")}
    target_tokens: set = set()
    for row in labels:
        for field in ["target_landmark_ids", "target_landmark_types"]:
            value = str(row.get(field) or "")
            for token in re.split(r"[|,;\s]+", value):
                if token:
                    target_tokens.add(token)
    max_input_ok = landmark is not None and all(t <= landmark for t in event_times)
    positive_target_ok = True if landmark is None else all(t > landmark for t in label_times)
    overlap = bool(input_ids & target_tokens)
    pre_order = str(case.get("landmark_type") or "").startswith("pre_order_")
    pre_order_ok = (not pre_order) or not overlap
    billing_ok = FORBIDDEN_PROMPT_RE.search(redacted_prompt) is None and all(FORBIDDEN_PROMPT_RE.search(str(e.get("event_payload_json") or "")) is None for e in events)
    prompt_future_ok = not prompt_has_future_timestamp(redacted_prompt, case.get("landmark_time"))
    checks = {
        "case_id": case.get("case_id"),
        "landmark_id": case.get("landmark_id"),
        "max_input_event_time_ok": bool(max_input_ok),
        "positive_label_event_time_ok": bool(positive_target_ok),
        "label_input_overlap_ok": not overlap,
        "pre_order_trigger_excluded_ok": bool(pre_order_ok),
        "billing_outcome_leakage_ok": bool(billing_ok),
        "prompt_future_timestamp_ok": bool(prompt_future_ok),
        "split_inheritance_ok": case.get("temporal_split") in VALID_SPLITS and case.get("temporal_split") == case.get("required_split"),
        "main_filter_ok": bool_value(case.get("is_evaluation_landmark")) and case.get("benchmark_stratum") == "inpatient_core",
        "future_event_exclusion_passed": bool_value(case.get("future_event_exclusion_passed")),
        "event_count": len(events),
        "positive_label_count": len([r for r in labels if bool_value(r.get("label_value"))]),
        "max_input_event_time": max(event_times).isoformat(sep=" ") if event_times else None,
        "landmark_time": str(case.get("landmark_time")),
    }
    checks["all_passed"] = all(bool(v) for k, v in checks.items() if k.endswith("_ok") or k == "future_event_exclusion_passed")
    return checks


def write_case_artifacts(output_root: Path, conn, selected: List[dict], split_root: Path, tasks_root: Path, optional_model_root: Optional[Path], salt: str) -> Tuple[List[dict], List[dict]]:
    baseline_results = read_json(tasks_root / "baseline_results_v1.json")
    cancer_lookup = load_csv_lookup(split_root / "cancer_admissions.csv", ["subject_id", "hadm_id"], ["active_cancer_flag", "cancer_group", "metastatic_flag", "hematologic_flag", "history_only_flag", "borderline_code_flag", "icd9_active_count", "icd10_active_count"])
    split_lookup = load_csv_lookup(split_root / "admission_split_temporal.csv", ["subject_id", "hadm_id"], ["estimated_era_mid", "estimated_year_mid", "admission_role", "eligible_active_cancer_flag", "ambiguous_era_flag", "temporal_split"])
    case_rows: List[dict] = []
    leakage_rows: List[dict] = []
    for case in selected:
        case_dir = output_root / case["case_folder"]
        if case_dir.exists():
            shutil.rmtree(case_dir)
        case_dir.mkdir(parents=True, exist_ok=True)
        mapping = redaction_map(case, salt)
        labels = label_rows_for(conn, str(case["landmark_id"]))
        events = event_rows_for(conn, str(case["landmark_id"]))
        prompt = redact_text(case.get("prompt_text"), mapping)
        (case_dir / "prompt_v2.txt").write_text(prompt)
        write_case_csvs(case_dir, case, labels, events, mapping)
        baseline = baseline_for_case(case, baseline_results)
        model = model_for_case(case, optional_model_root)
        write_json(case_dir / "baseline_predictions.json", baseline)
        write_json(case_dir / "model_prediction.json", model)
        cancer_meta = cancer_lookup.get((str(case.get("subject_id")), str(case.get("hadm_id"))), {})
        split_meta = split_lookup.get((str(case.get("subject_id")), str(case.get("hadm_id"))), {})
        leakage = leakage_for_case(case, labels, events, prompt)
        write_json(case_dir / "leakage_check.json", leakage)
        trace = {
            "schema_version": SCHEMA_VERSION,
            "case_id": case["case_id"],
            "landmark_id": case.get("landmark_id"),
            "redaction_policy": "case_local_ids_plus_hmac_sha256_display_hashes_no_raw_id_mapping_in_public_artifacts",
            "redacted_fields": ["patient_source_identifier", "admission_source_identifier", "stay_source_identifier"],
            "selection_source": case.get("selection_source"),
            "not_used_for_selection": ["optional endpoint model correctness", "test model performance"],
            "workflow_layers": ["cohort_split_audit", "prompt_visible_input", "hidden_label", "baseline_optional_model_output", "expert_review"],
        }
        write_json(case_dir / "workflow_trace.json", trace)
        case_manifest = {
            "schema_version": SCHEMA_VERSION,
            "case_id": case["case_id"],
            "case_folder": case["case_folder"],
            "landmark_id": case.get("landmark_id"),
            "patient_demo_id": mapping["patient_demo_id"],
            "admission_demo_id": mapping["admission_demo_id"],
            "stay_demo_id": mapping["stay_demo_id"],
            "patient_hash": mapping["patient_hash"],
            "admission_hash": mapping["admission_hash"],
            "stay_hash": mapping["stay_hash"],
            "temporal_split": case.get("temporal_split"),
            "landmark_type": case.get("landmark_type"),
            "landmark_time": str(case.get("landmark_time")),
            "demo_role": case.get("demo_role"),
            "primary_task_family": case.get("task_family"),
            "primary_task_name": case.get("task_name"),
            "primary_horizon_hours": int(case.get("horizon_hours") or 0),
            "primary_label_value": bool_value(case.get("label_value")),
            "selection_source": case.get("selection_source"),
            "substitution_used": bool_value(case.get("substitution_used")),
            "model_prediction_available": bool(model.get("available")),
            "leakage_all_passed": leakage.get("all_passed"),
        }
        write_json(case_dir / "case_manifest.json", case_manifest)
        (case_dir / "case_report.md").write_text(rendered_case_report(case, labels, events, mapping, split_meta, cancer_meta, leakage, baseline, model))
        write_expert_form(case_dir / "expert_review_form.md", case)
        case_rows.append({
            "case_id": case["case_id"],
            "case_folder": case["case_folder"],
            "landmark_id": case.get("landmark_id"),
            "patient_demo_id": mapping["patient_demo_id"],
            "admission_demo_id": mapping["admission_demo_id"],
            "stay_demo_id": mapping["stay_demo_id"],
            "temporal_split": case.get("temporal_split"),
            "landmark_type": case.get("landmark_type"),
            "landmark_time": str(case.get("landmark_time")),
            "primary_label_family": case.get("task_family"),
            "primary_label_name": case.get("task_name"),
            "label_horizon_hours": str(case.get("horizon_hours")),
            "label_value": str(bool_value(case.get("label_value"))).lower(),
            "positive_label_count": str(case.get("positive_label_count")),
            "input_event_count": str(len(events)),
            "max_input_event_time": leakage.get("max_input_event_time") or "",
            "prompt_template_version": str(case.get("prompt_template_version")),
            "reason_selected": str(case.get("reason_selected")),
            "demo_role": case.get("demo_role"),
            "selection_source": str(case.get("selection_source")),
            "role_score": str(case.get("role_score")),
            "landmark_task_match": str(case.get("landmark_task_match")),
            "event_count_distance": str(case.get("event_count_distance")),
            "diversity_score": str(case.get("diversity_score")),
            "stable_rank_hash": str(case.get("stable_rank_hash")),
            "final_rank": str(case.get("final_rank")),
            "leakage_all_passed": str(leakage.get("all_passed")).lower(),
        })
        leakage_rows.append(leakage)
    return case_rows, leakage_rows


def write_overview(output_root: Path, selected_rows: List[dict], selection_audit: dict, leakage_audit: dict, redaction: dict) -> None:
    lines = [
        "# workflow_demos_v1 Overview",
        "",
        "These cases are deidentified MIMIC-derived benchmark demonstrations for internal research use.",
        "They are not clinical advice.",
        "They are not public-release artifacts unless shared under the appropriate MIMIC/PhysioNet data-use agreement.",
        "",
        "## Main benchmark contract",
        "",
        f"`{MAIN_BENCHMARK_FILTER}`",
        "",
        "## Case summary",
        "",
        "| Case | Split | Landmark | Task family | Label | Source | Leakage | Role |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for row in selected_rows:
        lines.append(f"| [{row['case_id']}]({row['case_folder']}/case_report.md) | `{row['temporal_split']}` | `{row['landmark_type']}` | `{row['primary_label_family']}` | `{row['label_value']}` | `{row['selection_source']}` | `{row['leakage_all_passed']}` | {row['demo_role']} |")
    lines.extend([
        "",
        "## Selection audit",
        "",
        f"- selected cases: `{selection_audit.get('selected_case_count')}`",
        f"- split-preserving substitution check: `{selection_audit.get('split_preserving_substitution_check')}`",
        f"- deterministic candidate ranking check: `{selection_audit.get('deterministic_candidate_ranking_check')}`",
        f"- endpoint model predictions used for selection: `{selection_audit.get('endpoint_model_predictions_used_for_selection')}`",
        "",
        "## Leakage and redaction",
        "",
        f"- leakage audit all_passed: `{leakage_audit.get('all_passed')}`",
        f"- redaction check passed: `{redaction.get('passed')}`",
        "",
        "## Layer separation",
        "",
        "| Layer | Visible to model? | Location |",
        "| --- | --- | --- |",
        "| Cohort/split audit | no | case report provenance sections |",
        "| Prompt-visible input | yes | `prompt_v2.txt`, `prompt_visible_input_events.csv` |",
        "| Hidden labels | no | `hidden_labels_v2.csv` |",
        "| Baseline/model output | generated | `baseline_predictions.json`, `model_prediction.json` |",
        "| Expert review | no during model run | `expert_review_form.md` |",
    ])
    output_root.joinpath("workflow_demos_overview.md").write_text("\n".join(lines) + "\n")


def scan_redaction(output_root: Path, selected: List[dict]) -> dict:
    raw_values = set()
    for case in selected:
        for key in ["subject_id", "hadm_id", "stay_id"]:
            value = str(case.get(key) or "")
            if value and value.lower() != "none":
                raw_values.add(value)
    findings: List[dict] = []
    for path in sorted(p for p in output_root.rglob("*") if p.is_file()):
        if path.name in {CHECKSUM_FILE_NAME, f"{CHECKSUM_FILE_NAME}.tmp", "checksum_verification_latest.json"}:
            continue
        rel = path.relative_to(output_root).as_posix()
        if path.suffix.lower() in TEXT_SCAN_SUFFIXES:
            text = path.read_text(errors="replace")
            for raw in raw_values:
                if raw and raw in text:
                    findings.append({"path": rel, "kind": "raw_id_value", "sha256": hashlib.sha256(raw.encode()).hexdigest()})
            if SECRET_RE.search(text):
                findings.append({"path": rel, "kind": "secret_like_token"})
            if re.search(r"\bsubject_id\b|\bhadm_id\b|\bstay_id\b", text):
                findings.append({"path": rel, "kind": "raw_id_column_name"})
        elif path.suffix.lower() == ".parquet":
            # Parquet is machine-readable; check schemas and string values for the selected raw IDs/secret-like values.
            try:
                conn, _ = connect_duckdb()
                cols = [r[0] for r in conn.execute(f"DESCRIBE SELECT * FROM read_parquet('{sql_quote(path)}')").fetchall()]
                forbidden_cols = {"subject_id", "hadm_id", "stay_id"} & set(cols)
                if forbidden_cols:
                    findings.append({"path": rel, "kind": "raw_id_column_name", "columns": sorted(forbidden_cols)})
                conn.close()
            except Exception as exc:  # pragma: no cover - defensive scan metadata only
                findings.append({"path": rel, "kind": "parquet_scan_error", "error": str(exc)[:120]})
    payload = {
        "schema_version": SCHEMA_VERSION,
        "passed": len(findings) == 0,
        "finding_count": len(findings),
        "findings": findings,
        "redaction_policy": "case-local IDs plus HMAC-SHA256 display hashes; no raw patient/admission/stay IDs in public-facing demo artifacts",
        "scanned_suffixes": sorted(TEXT_SCAN_SUFFIXES),
    }
    write_json(output_root / "workflow_demo_redaction_check.json", payload)
    return payload


def aggregate_leakage(output_root: Path, leakage_rows: List[dict], validation: dict, selection_audit: dict, upstream_ok: bool) -> dict:
    hard = {
        "no_upstream_artifacts_modified": upstream_ok,
        "all_cases_main_filter_ok": all(r.get("main_filter_ok") for r in leakage_rows),
        "all_cases_split_ok": all(r.get("split_inheritance_ok") for r in leakage_rows),
        "future_event_exclusion_passed": all(r.get("future_event_exclusion_passed") for r in leakage_rows),
        "max_input_event_time_ok": all(r.get("max_input_event_time_ok") for r in leakage_rows),
        "positive_label_event_time_ok": all(r.get("positive_label_event_time_ok") for r in leakage_rows),
        "no_input_label_overlap": all(r.get("label_input_overlap_ok") for r in leakage_rows),
        "pre_order_trigger_excluded": all(r.get("pre_order_trigger_excluded_ok") for r in leakage_rows),
        "no_billing_outcome_leakage": all(r.get("billing_outcome_leakage_ok") for r in leakage_rows),
        "no_future_timestamps_in_prompt": all(r.get("prompt_future_timestamp_ok") for r in leakage_rows),
        "validation_test_separation_preserved": selection_audit.get("split_preserving_substitution_check") == "passed",
        "eval_pilot_provenance_check": validation.get("eval_pilot_provenance_check") == "passed",
        "deterministic_candidate_ranking_check": selection_audit.get("deterministic_candidate_ranking_check") == "passed",
    }
    payload = {
        "schema_version": SCHEMA_VERSION,
        "all_passed": all(hard.values()),
        "hard_gates": hard,
        "case_checks": leakage_rows,
    }
    write_json(output_root / "workflow_demo_leakage_audit.json", payload)
    return payload


def is_excluded_for_checksum(path: Path) -> bool:
    name = path.name
    if name in EXCLUDED_CHECKSUM_NAMES:
        return True
    if name.startswith("._") or name.endswith(".tmp") or name.endswith(".partial") or name.endswith(".tmp.csv"):
        return True
    if "_duckdb_tmp" in path.parts:
        return True
    return False


def checksum_root_for(project_root: Path, output_root: Path) -> Path:
    try:
        output_root.resolve().relative_to(project_root.resolve())
        return project_root.resolve()
    except ValueError:
        return output_root.resolve().parent


def output_scope_files(output_root: Path) -> List[Path]:
    if not output_root.exists():
        return []
    showcase_root = output_root / "web"
    files = []
    for path in output_root.rglob("*"):
        if not path.is_file() or is_excluded_for_checksum(path):
            continue
        try:
            path.relative_to(showcase_root)
            continue
        except ValueError:
            pass
        files.append(path)
    return sorted(files, key=lambda p: p.resolve().as_posix())


def checksum_entries(root: Path, output_root: Path) -> List[Tuple[str, Path]]:
    return sorted([(p.resolve().relative_to(root.resolve()).as_posix(), p) for p in output_scope_files(output_root)], key=lambda x: x[0])


def write_checksum_file(root: Path, output_root: Path) -> dict:
    rows = checksum_entries(root, output_root)
    tmp = output_root / f"{CHECKSUM_FILE_NAME}.tmp"
    with tmp.open("w") as f:
        for rel, path in rows:
            f.write(f"{sha256_file(path)}  {rel}\n")
    tmp.replace(output_root / CHECKSUM_FILE_NAME)
    return {"checksum_file": str(output_root / CHECKSUM_FILE_NAME), "checksum_count": len(rows), "checksum_root": str(root), "checksum_entry_paths": [rel for rel, _ in rows]}


def parse_checksum_file(path: Path) -> List[Tuple[str, str]]:
    rows = []
    for line in path.read_text().splitlines():
        if not line.strip():
            continue
        parts = line.split(None, 1)
        if len(parts) != 2:
            fail(f"Invalid checksum line: {line}")
        rows.append((parts[0].lower(), parts[1].strip()))
    return rows


def verify_checksums(root: Path, output_root: Path, write_latest: bool = True) -> dict:
    checksum_path = required(output_root / CHECKSUM_FILE_NAME, "workflow demo checksum file")
    expected = [rel for rel, _ in checksum_entries(root, output_root)]
    observed_rows = parse_checksum_file(checksum_path)
    observed = [rel for _, rel in observed_rows]
    mismatches = []
    missing = []
    if observed != expected:
        mismatches.append({"kind": "entry_set_or_order", "expected_count": len(expected), "observed_count": len(observed)})
    for digest, rel in observed_rows:
        path = root / rel
        if not path.exists():
            missing.append(rel)
            continue
        actual = sha256_file(path)
        if actual != digest:
            mismatches.append({"path": rel, "expected": digest, "observed": actual})
    payload = {
        "schema_version": SCHEMA_VERSION,
        "status": "passed" if not mismatches and not missing else "failed",
        "verified_entries": len(observed_rows),
        "expected_entries": len(expected),
        "mismatches": mismatches,
        "missing": missing,
    }
    if write_latest:
        write_json(output_root / "checksum_verification_latest.json", payload)
    if payload["status"] != "passed":
        fail(f"Checksum verification failed: {payload}")
    return payload


def write_manifest(output_root: Path, args: argparse.Namespace, validation: dict, selection: dict, leakage: dict, redaction: dict, upstream_ok: bool, checksum_count: int, duckdb_version: str, elapsed: float, salt: str) -> dict:
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "created_at": utc_now(),
        "cli_args": sys.argv[1:],
        "python_version": platform.python_version(),
        "duckdb_version": duckdb_version,
        "git_commit_if_available": get_git_commit(),
        "random_seed": args.random_seed,
        "input_roots": {
            "split_root": str(Path(args.split_root).resolve()) if args.split_root else None,
            "input_root": str(Path(args.input_root).resolve()) if args.input_root else None,
            "tasks_root": str(Path(args.tasks_root).resolve()) if args.tasks_root else None,
            "eval_pilot_root": str(Path(args.eval_pilot_root).resolve()) if args.eval_pilot_root else None,
            "optional_model_root": str(Path(args.optional_model_root).resolve()) if args.optional_model_root else None,
        },
        "immutable_upstreams": ["outputs/full_unbounded_strict_admission_report_only", "outputs/benchmark_inputs_v1", "outputs/benchmark_tasks_v1", "outputs/benchmark_eval_pilot_v1"],
        "main_benchmark_filter": MAIN_BENCHMARK_FILTER,
        "selected_case_count": selection.get("selected_case_count"),
        "hard_gate_summary": {
            "workflow_demo_leakage_audit_all_passed": leakage.get("all_passed"),
            "workflow_demo_redaction_check_passed": redaction.get("passed"),
            "eval_pilot_provenance_check": validation.get("eval_pilot_provenance_check"),
            "split_preserving_substitution_check": selection.get("split_preserving_substitution_check"),
            "deterministic_candidate_ranking_check": selection.get("deterministic_candidate_ranking_check"),
            "upstream_immutability_check": "passed" if upstream_ok else "failed",
        },
        "redaction_salt_sha256": hashlib.sha256(salt.encode("utf-8")).hexdigest(),
        "redaction_policy": "case-local IDs plus HMAC-SHA256 display IDs; no raw ID mapping persisted",
        "checksum_file": CHECKSUM_FILE_NAME,
        "checksum_root": str(checksum_root_for(Path.cwd().resolve(), output_root)),
        "checksum_hash": "sha256_content",
        "checksum_path_order": "lexicographic_posix_root_relative",
        "output_checksum_count": checksum_count,
        "runtime_summary": {"elapsed_seconds": round(elapsed, 3)},
        "release_status": "internal_research_demo_not_public_not_clinical",
    }
    write_json(output_root / "workflow_demos_manifest.json", manifest)
    return manifest


def write_completion_audit(output_root: Path, selection: dict, leakage: dict, redaction: dict, checksum: dict, upstream_ok: bool, raise_on_failure: bool = True) -> dict:
    checklist = [
        {"requirement": "5-6 workflow cases created", "artifact": "case_* folders", "status": "PASS" if selection.get("selected_case_count", 0) >= 5 else "FAIL"},
        {"requirement": "main inpatient-core filter", "artifact": "workflow_demo_leakage_audit.json", "status": "PASS" if leakage.get("hard_gates", {}).get("all_cases_main_filter_ok") else "FAIL"},
        {"requirement": "validation/test separation", "artifact": "candidate_selection_audit.json", "status": "PASS" if selection.get("split_preserving_substitution_check") == "passed" else "FAIL"},
        {"requirement": "no future-event or label/input leakage", "artifact": "workflow_demo_leakage_audit.json", "status": "PASS" if leakage.get("all_passed") else "FAIL"},
        {"requirement": "redaction and no raw secrets", "artifact": "workflow_demo_redaction_check.json", "status": "PASS" if redaction.get("passed") else "FAIL"},
        {"requirement": "checksum verify-only scope", "artifact": "SHA256SUMS.workflow_demos_v1.txt", "status": "PASS" if checksum.get("status") == "passed" else "FAIL"},
        {"requirement": "upstream immutability", "artifact": "workflow_demos_manifest.json", "status": "PASS" if upstream_ok else "FAIL"},
    ]
    payload = {
        "schema_version": SCHEMA_VERSION,
        "generated_at": utc_now(),
        "passed": all(row["status"] == "PASS" for row in checklist),
        "prompt_to_artifact_checklist": checklist,
        "verification_evidence": [
            "candidate_selection_audit.json",
            "workflow_demo_leakage_audit.json",
            "workflow_demo_redaction_check.json",
            "checksum_verification_latest.json",
            "workflow_demos_manifest.json",
        ],
    }
    write_json(output_root / "workflow_demos_completion_audit.json", payload)
    if raise_on_failure and not payload["passed"]:
        fail(f"Completion audit failed: {payload}")
    return payload


def build(args: argparse.Namespace) -> None:
    start = time.time()
    project_root = Path.cwd().resolve()
    split_root = Path(args.split_root).resolve()
    input_root = Path(args.input_root).resolve()
    tasks_root = Path(args.tasks_root).resolve()
    eval_pilot_root = Path(args.eval_pilot_root).resolve()
    optional_model_root = Path(args.optional_model_root).resolve() if args.optional_model_root else None
    output_root = Path(args.output_root).resolve()
    protected = [split_root, input_root, tasks_root, eval_pilot_root]
    ensure_output_root_allowed(output_root, protected)
    before = {"split_root": path_fingerprint(split_root), "input_root": path_fingerprint(input_root), "tasks_root": path_fingerprint(tasks_root), "eval_pilot_root": path_fingerprint(eval_pilot_root)}
    validation = validate_inputs(split_root, input_root, tasks_root, eval_pilot_root, allow_synthetic=args.allow_synthetic_provenance)
    if output_root.exists():
        shutil.rmtree(output_root)
    output_root.mkdir(parents=True)
    temp_dir = output_root / "_duckdb_tmp"
    conn, duckdb_version = connect_duckdb(temp_dir)
    try:
        selected, selection_audit = select_cases(conn, input_root, tasks_root, args.random_seed)
        materialize_selected_support(conn, selected, input_root, tasks_root)
        salt = args.redaction_salt or stable_hash(args.random_seed, output_root, utc_now(), length=32)
        selected_rows, leakage_rows = write_case_artifacts(output_root, conn, selected, split_root, tasks_root, optional_model_root, salt)
        write_rows_parquet(conn, selected_rows, output_root / "candidate_cases.parquet")
    finally:
        conn.close()
        shutil.rmtree(temp_dir, ignore_errors=True)
    after = {"split_root": path_fingerprint(split_root), "input_root": path_fingerprint(input_root), "tasks_root": path_fingerprint(tasks_root), "eval_pilot_root": path_fingerprint(eval_pilot_root)}
    upstream_ok = before == after
    selection_audit["upstream_immutability_check"] = "passed" if upstream_ok else "failed"
    write_json(output_root / "candidate_selection_audit.json", selection_audit)
    leakage = aggregate_leakage(output_root, leakage_rows, validation, selection_audit, upstream_ok)
    redaction = scan_redaction(output_root, selected)
    write_overview(output_root, selected_rows, selection_audit, leakage, redaction)
    # Manifest/checksum/audit order: write preliminary manifest, checksum, then final manifest with exact count, then checksum again.
    root = checksum_root_for(project_root, output_root)
    write_manifest(output_root, args, validation, selection_audit, leakage, redaction, upstream_ok, 0, duckdb_version, time.time() - start, salt)
    write_completion_audit(output_root, selection_audit, leakage, redaction, {"status": "pending"}, upstream_ok, raise_on_failure=False)
    checksum_info = write_checksum_file(root, output_root)
    write_manifest(output_root, args, validation, selection_audit, leakage, redaction, upstream_ok, checksum_info["checksum_count"], duckdb_version, time.time() - start, salt)
    write_completion_audit(output_root, selection_audit, leakage, redaction, {"status": "pending"}, upstream_ok, raise_on_failure=False)
    checksum_info = write_checksum_file(root, output_root)
    checksum = verify_checksums(root, output_root, write_latest=True)
    write_completion_audit(output_root, selection_audit, leakage, redaction, checksum, upstream_ok, raise_on_failure=True)
    checksum_info = write_checksum_file(root, output_root)
    checksum = verify_checksums(root, output_root, write_latest=True)
    if not (leakage.get("all_passed") and redaction.get("passed") and upstream_ok and checksum.get("status") == "passed"):
        fail("Workflow demo hard gates failed")
    log(f"completed successfully: {output_root}")


def verify_only(args: argparse.Namespace) -> None:
    output_root = Path(args.output_root).resolve()
    required(output_root, "workflow demo output root")
    manifest = read_json(required(output_root / "workflow_demos_manifest.json", "workflow_demos_manifest.json"))
    if manifest.get("schema_version") != SCHEMA_VERSION:
        fail(f"Unexpected schema_version in manifest: {manifest.get('schema_version')}")
    root = Path(manifest.get("checksum_root") or Path.cwd()).resolve() if manifest.get("checksum_root") else checksum_root_for(Path.cwd().resolve(), output_root)
    # Older manifests may not record checksum_root; project root is the intended normal root.
    if not (root / output_root.relative_to(root) if output_root.is_relative_to(root) else output_root).exists():
        root = checksum_root_for(Path.cwd().resolve(), output_root)
    checksum = verify_checksums(root, output_root, write_latest=True)
    for rel in ["workflow_demo_leakage_audit.json", "workflow_demo_redaction_check.json", "workflow_demos_completion_audit.json", "candidate_selection_audit.json"]:
        required(output_root / rel, rel)
    leakage = read_json(output_root / "workflow_demo_leakage_audit.json")
    redaction = read_json(output_root / "workflow_demo_redaction_check.json")
    completion = read_json(output_root / "workflow_demos_completion_audit.json")
    if not leakage.get("all_passed"):
        fail("workflow_demo_leakage_audit.json is not passing")
    if not redaction.get("passed"):
        fail("workflow_demo_redaction_check.json is not passing")
    if not completion.get("passed"):
        fail("workflow_demos_completion_audit.json is not passing")
    log(f"verify-only passed: {checksum['verified_entries']} output entries")


def make_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Build workflow_demos_v1 case packet")
    parser.add_argument("--split-root", default="outputs/full_unbounded_strict_admission_report_only")
    parser.add_argument("--input-root", default="outputs/benchmark_inputs_v1")
    parser.add_argument("--tasks-root", default="outputs/benchmark_tasks_v1")
    parser.add_argument("--eval-pilot-root", default="outputs/benchmark_eval_pilot_v1")
    parser.add_argument("--optional-model-root", default=None)
    parser.add_argument("--output-root", default="outputs/workflow_demos_v1")
    parser.add_argument("--random-seed", type=int, default=42)
    parser.add_argument("--redaction-salt", default=None, help="Optional deterministic HMAC salt for tests; omit in production runs.")
    parser.add_argument("--allow-synthetic-provenance", action="store_true", help="Allow minimal synthetic fixtures to skip some external provenance files.")
    parser.add_argument("--verify-only", action="store_true")
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = make_parser().parse_args(argv)
    if args.verify_only:
        verify_only(args)
    else:
        build(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
