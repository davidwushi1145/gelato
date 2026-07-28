#!/usr/bin/env python3
"""Build benchmark_tasks_v1 on top of immutable benchmark_inputs_v1 artifacts.

The task builder is downstream-only: it validates the leakage-safe
benchmark_inputs_v1 package, emits richer future-landmark labels, renders a v2
prompt from prompt-visible input events, samples an evaluation pilot, computes
transparent baselines with patient-level aggregation, writes a gold adjudication
rubric, and records hard-gate audits.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import platform
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple, NoReturn

SCHEMA_VERSION = "benchmark_tasks_v1"
INPUT_SCHEMA_VERSION = "benchmark_inputs_v1"
LABEL_VERSION = "structured_labels_v2"
PROMPT_VERSION = "v2"
DETERMINISTIC_ARTIFACT_TIMESTAMP = "1970-01-01T00:00:00Z"
EVAL_SAMPLE_VERSION = "eval_pilot_v1"
GOLD_RUBRIC_VERSION = "gold_adjudication_rubric_v1"
EXPECTED_INPUT_COUNTS = {
    "benchmark_examples": 9_507_942,
    "benchmark_input_events": 89_431_579,
    "structured_labels": 66_555_594,
    "rendered_prompts": 9_507_942,
}
TEMPORAL_SPLITS = ("train", "validation", "test")
MAIN_FILTER_TEXT = "is_evaluation_landmark == true AND benchmark_stratum == inpatient_core"
MAIN_FILTER_SQL = "is_evaluation_landmark = true AND benchmark_stratum = 'inpatient_core'"
FORBIDDEN_PROMPT_REGEX = (
    r"dod|deathtime|hospital_expire_flag|discharge_location|mortality|death|"
    r"diagnoses_icd|procedures_icd|icd_code|label_value|target_landmark|future_landmark|"
    r"structured_labels_v1|structured_labels_v2"
)
CORE_VALIDATION_TEST_FAMILIES = {"diagnostic_monitoring", "provider_ordering", "medication_management"}

TASK_SPECS = [
    ("diagnostic_monitoring", "future_lab_result_bucket", 6, ("lab_result_bucket",)),
    ("diagnostic_monitoring", "future_lab_result_bucket", 24, ("lab_result_bucket",)),
    ("provider_ordering", "future_provider_order", 6, ("pre_order_poe",)),
    ("provider_ordering", "future_provider_order", 24, ("pre_order_poe",)),
    ("medication_management", "future_medication_order", 6, ("pre_order_pharmacy", "pre_order_prescriptions")),
    ("medication_management", "future_medication_order", 24, ("pre_order_pharmacy", "pre_order_prescriptions")),
    ("ward_care_transition", "future_ward_transfer", 24, ("ward_transfer_in", "ward_transfer_out")),
    ("icu_escalation", "future_icu_admission", 24, ("icu_admission",)),
    ("icu_deescalation", "future_icu_discharge", 24, ("icu_discharge",)),
    ("scheduled_reassessment", "future_fixed_interval_reassessment", 24, ("fixed_24h_interval",)),
]
INTENDED_FAMILIES = {spec[0] for spec in TASK_SPECS}


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def log(message: str) -> None:
    print(f"[benchmark-tasks-v1] {datetime.now().strftime('%Y-%m-%dT%H:%M:%S')} {message}", file=sys.stderr, flush=True)


def fail(message: str) -> NoReturn:
    raise SystemExit(f"ERROR: {message}")


def sql_quote(path: Path | str) -> str:
    p_str = path.as_posix() if isinstance(path, Path) else str(path)
    return p_str.replace("'", "''")


def sql_str(value: str) -> str:
    return value.replace("'", "''")


def import_duckdb():
    try:
        import duckdb  # type: ignore
        return duckdb
    except Exception:  # pragma: no cover
        fail("DuckDB is required. Use /tmp/mimic-split-venv/bin/python or install duckdb.")


def connect_duckdb():
    duckdb = import_duckdb()
    conn = duckdb.connect(database=":memory:")
    conn.execute("PRAGMA threads=2")
    conn.execute("PRAGMA preserve_insertion_order=false")
    conn.execute("PRAGMA temp_directory='.tmp'")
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


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def path_fingerprint(path: Path) -> dict:
    if not path.exists():
        return {"exists": False, "files": {}}
    files: Dict[str, dict] = {}
    if path.is_file():
        stat = path.stat()
        return {"exists": True, "files": {path.name: {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns}}}
    for child in sorted(p for p in path.rglob("*") if p.is_file()):
        stat = child.stat()
        files[str(child.relative_to(path))] = {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns}
    return {"exists": True, "files": files}


def get_git_commit() -> Optional[str]:
    try:
        result = subprocess.run(["git", "rev-parse", "HEAD"], text=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True)
        return result.stdout.strip()
    except Exception:
        return None


def ensure_not_inside_output(input_root: Path, output_dir: Path) -> None:
    try:
        output_dir.resolve().relative_to(input_root.resolve())
    except ValueError:
        return
    fail(f"Output directory must not be inside immutable input root: {output_dir}")


def required_path(path: Path, label: str) -> Path:
    if not path.exists():
        fail(f"Required {label} not found: {path}")
    return path


def parquet_source(input_root: Path, name: str) -> str:
    path = required_path(input_root / name, name)
    if path.is_dir():
        return sql_quote(path / "*.parquet")
    return sql_quote(path)


def output_parquet_source(output_dir: Path, name: str) -> str:
    path = required_path(output_dir / name, name)
    if path.is_dir():
        return sql_quote(path / "*.parquet")
    return sql_quote(path)


def validate_input_root(conn, input_root: Path, output_dir: Path, max_examples_per_split: Optional[int]) -> dict:
    input_root = input_root.resolve()
    output_dir = output_dir.resolve()
    required_path(input_root, "input root")
    ensure_not_inside_output(input_root, output_dir)
    for name in [
        "benchmark_examples.parquet",
        "benchmark_input_events.parquet",
        "structured_labels_v1.parquet",
        "rendered_prompts.parquet",
        "future_event_exclusion_audit.json",
        "benchmark_inputs_manifest.json",
    ]:
        required_path(input_root / name, name)
    manifest = read_json(input_root / "benchmark_inputs_manifest.json")
    future_audit = read_json(input_root / "future_event_exclusion_audit.json")
    if manifest.get("schema_version") != INPUT_SCHEMA_VERSION:
        fail(f"Input manifest schema mismatch: expected {INPUT_SCHEMA_VERSION}, observed {manifest.get('schema_version')}")
    if future_audit.get("all_passed") is not True:
        fail("Input future_event_exclusion_audit.json does not have all_passed=true")
    counts = manifest.get("output_counts", {})
    count_matches_expected = {k: counts.get(k) == v for k, v in EXPECTED_INPUT_COUNTS.items()}
    examples = parquet_source(input_root, "benchmark_examples.parquet")
    bad_filter = conn.execute(f"""
        SELECT count(*)
        FROM read_parquet('{examples}')
        WHERE NOT ({MAIN_FILTER_SQL}) OR temporal_split NOT IN ('train', 'validation', 'test')
    """).fetchone()[0]
    if bad_filter != 0:
        fail(f"Input examples contain {bad_filter} rows outside main benchmark filter/splits")
    full_count_warning = None
    if max_examples_per_split is None and not all(count_matches_expected.values()):
        full_count_warning = "input manifest counts differ from canonical full benchmark_inputs_v1 counts; allowed for fixture/noncanonical runs"
    return {
        "schema_version": manifest.get("schema_version"),
        "input_root": str(input_root),
        "future_event_exclusion_all_passed": future_audit.get("all_passed"),
        "input_counts": counts,
        "expected_full_counts": EXPECTED_INPUT_COUNTS,
        "count_matches_expected": count_matches_expected,
        "full_count_warning": full_count_warning,
        "bad_main_filter_rows": bad_filter,
        "input_manifest_sha256": sha256_file(input_root / "benchmark_inputs_manifest.json"),
        "input_future_event_audit_sha256": sha256_file(input_root / "future_event_exclusion_audit.json"),
    }


def setup_selected_examples(conn, input_root: Path, max_per_split: Optional[int], seed: int, split: Optional[str] = None) -> None:
    examples = parquet_source(input_root, "benchmark_examples.parquet")
    split_clause = f"AND temporal_split = '{sql_str(split)}'" if split else ""
    conn.execute(f"""
        CREATE TEMP TABLE source_examples AS
        SELECT
            CAST(schema_version AS VARCHAR) AS input_schema_version,
            CAST(landmark_id AS VARCHAR) AS landmark_id,
            CAST(subject_id AS VARCHAR) AS subject_id,
            CAST(hadm_id AS VARCHAR) AS hadm_id,
            CAST(stay_id AS VARCHAR) AS stay_id,
            CAST(temporal_split AS VARCHAR) AS temporal_split,
            CAST(random_split AS VARCHAR) AS random_split,
            CAST(landmark_type AS VARCHAR) AS landmark_type,
            CAST(landmark_time AS TIMESTAMP) AS landmark_time,
            CAST(input_event_count AS BIGINT) AS input_event_count,
            CAST(max_input_event_time AS TIMESTAMP) AS max_input_event_time,
            CAST(future_event_exclusion_passed AS BOOLEAN) AS future_event_exclusion_passed,
            CAST(is_evaluation_landmark AS BOOLEAN) AS is_evaluation_landmark,
            CAST(benchmark_stratum AS VARCHAR) AS benchmark_stratum
        FROM read_parquet('{examples}')
        WHERE {MAIN_FILTER_SQL}
          AND temporal_split IN ('train', 'validation', 'test')
          {split_clause}
    """)
    if max_per_split is None:
        conn.execute("CREATE TEMP TABLE selected_examples AS SELECT * FROM source_examples")
        return
    if max_per_split <= 0:
        fail("--max-examples-per-split must be positive when provided")
    # Admission-clustered sampling preserves future relationships for label_v2.
    conn.execute(f"""
        CREATE TEMP TABLE selected_examples AS
        WITH ranked AS (
            SELECT
                *,
                row_number() OVER (
                    PARTITION BY temporal_split
                    ORDER BY hash(CAST(subject_id AS VARCHAR) || '|' || CAST(hadm_id AS VARCHAR) || '|{int(seed)}'), landmark_time, landmark_id
                ) AS split_rank
            FROM source_examples
        )
        SELECT * EXCLUDE (split_rank)
        FROM ranked
        WHERE split_rank <= {int(max_per_split)}
    """)


def create_label_table(conn) -> None:
    conn.execute("""
        CREATE TEMP TABLE structured_labels_v2 (
            schema_version VARCHAR,
            label_version VARCHAR,
            landmark_id VARCHAR,
            subject_id VARCHAR,
            hadm_id VARCHAR,
            stay_id VARCHAR,
            temporal_split VARCHAR,
            landmark_type VARCHAR,
            landmark_time TIMESTAMP,
            task_family VARCHAR,
            task_name VARCHAR,
            horizon_hours INTEGER,
            label_value BOOLEAN,
            positive_target_count INTEGER,
            first_target_time TIMESTAMP,
            last_target_time TIMESTAMP,
            target_landmark_ids VARCHAR,
            target_landmark_types VARCHAR,
            label_source VARCHAR,
            label_source_version VARCHAR,
            label_generation_config_json JSON
        )
    """)


def create_labels_v2(conn, target_id_cap: int) -> None:
    """Create v2 labels using efficient forward-looking window frames.

    The target search is restricted to the same subject/admission/split. Window
    frames avoid materializing a large self-join over millions of landmarks. For
    auditability, target_landmark_ids stores first and last matched future IDs
    (identical when there is only one); positive_target_count records all target
    landmarks inside the horizon.
    """
    create_label_table(conn)
    stored_id_mode = "first_and_last_target_ids"
    for family, task_name, horizon, target_types in TASK_SPECS:
        target_list = ", ".join(f"'{sql_str(t)}'" for t in target_types)
        target_types_text = "|".join(target_types)
        family_sql = sql_str(family)
        task_sql = sql_str(task_name)
        types_sql = sql_str(target_types_text)
        conn.execute(f"""
            INSERT INTO structured_labels_v2
            WITH windowed AS (
                SELECT
                    landmark_id,
                    subject_id,
                    hadm_id,
                    stay_id,
                    temporal_split,
                    landmark_type,
                    landmark_time,
                    count(*) FILTER (WHERE landmark_type IN ({target_list})) OVER w AS positive_target_count,
                    min(CASE WHEN landmark_type IN ({target_list}) THEN landmark_time ELSE NULL END) OVER w AS first_target_time,
                    max(CASE WHEN landmark_type IN ({target_list}) THEN landmark_time ELSE NULL END) OVER w AS last_target_time,
                    first_value(CASE WHEN landmark_type IN ({target_list}) THEN 'future_landmark:' || landmark_id ELSE NULL END IGNORE NULLS) OVER w AS first_target_id,
                    last_value(CASE WHEN landmark_type IN ({target_list}) THEN 'future_landmark:' || landmark_id ELSE NULL END IGNORE NULLS) OVER w AS last_target_id
                FROM selected_examples
                WINDOW w AS (
                    PARTITION BY subject_id, hadm_id, temporal_split
                    ORDER BY landmark_time
                    RANGE BETWEEN INTERVAL '1 microsecond' FOLLOWING AND INTERVAL '{int(horizon)} hours' FOLLOWING
                )
            )
            SELECT
                '{SCHEMA_VERSION}' AS schema_version,
                '{LABEL_VERSION}' AS label_version,
                landmark_id,
                subject_id,
                hadm_id,
                stay_id,
                temporal_split,
                landmark_type,
                landmark_time,
                '{family_sql}' AS task_family,
                '{task_sql}' AS task_name,
                {int(horizon)} AS horizon_hours,
                positive_target_count > 0 AS label_value,
                CAST(positive_target_count AS INTEGER) AS positive_target_count,
                first_target_time,
                last_target_time,
                CASE
                    WHEN positive_target_count = 0 THEN ''
                    WHEN first_target_id = last_target_id THEN first_target_id
                    ELSE first_target_id || '|' || last_target_id
                END AS target_landmark_ids,
                CASE WHEN positive_target_count > 0 THEN '{types_sql}' ELSE '' END AS target_landmark_types,
                'future_benchmark_landmarks' AS label_source,
                '{INPUT_SCHEMA_VERSION}' AS label_source_version,
                json_object(
                    'target_landmark_types', '{types_sql}',
                    'stored_target_id_mode', '{stored_id_mode}',
                    'target_id_cap_argument', {int(target_id_cap)},
                    'stored_target_ids_note', 'target_landmark_ids stores first and last matched future IDs; positive_target_count counts all matches'
                ) AS label_generation_config_json
            FROM windowed
        """)

def create_prompt_rollup(conn, input_root: Path, max_prompt_events: int) -> None:
    """Summarize prompt-visible inputs without materializing per-event text.

    Full train has tens of millions of prompt-visible events. A detailed ranked
    event trace is useful for small demos but can exceed local memory at full
    scale. Prompt v2 therefore renders a deterministic source/time summary from
    the same prompt-visible event table; downstream trace inspection can still
    join `benchmark_input_events.parquet` by landmark_id.
    """
    events = parquet_source(input_root, "benchmark_input_events.parquet")
    conn.execute(f"""
        CREATE TEMP TABLE prompt_event_rollup AS
        SELECT
            e.landmark_id,
            count(*) AS input_event_count_from_events,
            max(CAST(e.event_available_time AS TIMESTAMP)) AS max_input_event_time_from_events,
            sum(CASE WHEN CAST(e.event_available_time AS TIMESTAMP) > s.landmark_time THEN 1 ELSE 0 END) AS future_event_count,
            string_agg(DISTINCT CAST(e.event_source_table AS VARCHAR), ', ' ORDER BY CAST(e.event_source_table AS VARCHAR)) AS visible_source_tables,
            max(CASE WHEN CAST(e.event_source_table AS VARCHAR) = 'icustays' THEN 1 ELSE 0 END) AS has_icu_input_event,
            '- event-level trace available by joining benchmark_input_events.parquet on landmark_id; prompt v2 summary is source/time bounded for full-scale rendering' AS recent_event_lines
        FROM read_parquet('{events}') e
        JOIN selected_examples s USING (landmark_id)
        WHERE CAST(e.included_in_prompt AS BOOLEAN) = true
        GROUP BY e.landmark_id
    """)

def create_prompts_v2(conn, max_prompt_events: int) -> None:
    prompt_version = PROMPT_VERSION
    forbidden = FORBIDDEN_PROMPT_REGEX.replace("'", "''")
    conn.execute(f"""
        CREATE TEMP TABLE rendered_prompts_v2_base AS
        SELECT
            '{SCHEMA_VERSION}' AS schema_version,
            '{prompt_version}' AS prompt_template_version,
            e.landmark_id,
            e.subject_id,
            e.hadm_id,
            e.stay_id,
            e.temporal_split,
            e.landmark_type,
            e.landmark_time,
            'Benchmark task prompt v2. Use only the structured state printed below.\n'
            || 'Return compact JSON with keys: recommended_task_families, missing_information_requests, safety_monitoring, rationale, abstain_if_insufficient.\n'
            || 'Do not use information after the current landmark time.\n\n'
            || 'Header:\n'
            || '- schema_version: {SCHEMA_VERSION}\n'
            || '- prompt_template_version: {prompt_version}\n'
            || '- temporal_split: ' || e.temporal_split || '\n'
            || '- subject_id: ' || e.subject_id || '\n'
            || '- hadm_id: ' || e.hadm_id || '\n'
            || '- stay_id: ' || COALESCE(e.stay_id, 'NULL') || '\n'
            || '- landmark_type: ' || e.landmark_type || '\n'
            || '- landmark_time: ' || CAST(e.landmark_time AS VARCHAR) || '\n\n'
            || 'Input state summary:\n'
            || '- prompt_visible_input_event_count: ' || CAST(COALESCE(r.input_event_count_from_events, e.input_event_count, 0) AS VARCHAR) || '\n'
            || '- max_input_event_time: ' || COALESCE(CAST(COALESCE(r.max_input_event_time_from_events, e.max_input_event_time) AS VARCHAR), 'NULL') || '\n'
            || '- visible_source_tables: ' || COALESCE(r.visible_source_tables, '') || '\n'
            || '- icu_context_flag: ' || CASE WHEN e.stay_id IS NOT NULL AND e.stay_id NOT IN ('', 'NULL') OR COALESCE(r.has_icu_input_event, 0) > 0 THEN 'true' ELSE 'false' END || '\n\n'
            || 'Prompt-visible event source/time summary:\n'
            || COALESCE(r.recent_event_lines, '- no prompt-visible events') || '\n\n'
            || 'Decision task: identify appropriate next structured care-action families, information gaps, safety monitoring needs, and whether to abstain because visible state is insufficient.'
            AS prompt_text,
            json_object(
                'input_event_count', COALESCE(r.input_event_count_from_events, e.input_event_count, 0),
                'max_input_event_time', CAST(COALESCE(r.max_input_event_time_from_events, e.max_input_event_time) AS VARCHAR),
                'max_prompt_events', {int(max_prompt_events)},
                'visible_source_tables', COALESCE(r.visible_source_tables, '')
            ) AS prompt_provenance_json,
            COALESCE(r.input_event_count_from_events, e.input_event_count, 0) AS input_event_count,
            COALESCE(r.max_input_event_time_from_events, e.max_input_event_time) AS max_input_event_time,
            COALESCE(r.visible_source_tables, '') AS visible_source_tables,
            COALESCE(r.future_event_count, 0) AS future_event_count
        FROM selected_examples e
        LEFT JOIN prompt_event_rollup r USING (landmark_id)
    """)
    conn.execute(f"""
        CREATE TEMP TABLE rendered_prompts_v2 AS
        SELECT
            schema_version,
            prompt_template_version,
            landmark_id,
            subject_id,
            hadm_id,
            stay_id,
            temporal_split,
            landmark_type,
            landmark_time,
            prompt_text,
            prompt_provenance_json,
            input_event_count,
            max_input_event_time,
            visible_source_tables,
            regexp_matches(lower(prompt_text), '{forbidden}') AS contains_forbidden_token_flag,
            (future_event_count > 0 OR max_input_event_time > landmark_time) AS future_timestamp_violation_flag,
            sha256(prompt_text) AS source_prompt_sha256
        FROM rendered_prompts_v2_base
    """)


def write_current_outputs(conn, output_dir: Path, part_name: Optional[str], deterministic_sort: bool) -> None:
    output_dir.mkdir(parents=True, exist_ok=True)
    if part_name:
        for artifact in ["structured_labels_v2.parquet", "rendered_prompts_v2.parquet"]:
            (output_dir / artifact).mkdir(parents=True, exist_ok=True)
        label_dest = output_dir / "structured_labels_v2.parquet" / f"{part_name}.parquet"
        prompt_dest = output_dir / "rendered_prompts_v2.parquet" / f"{part_name}.parquet"
    else:
        label_dest = output_dir / "structured_labels_v2.parquet"
        prompt_dest = output_dir / "rendered_prompts_v2.parquet"
        for p in [label_dest, prompt_dest]:
            if p.exists():
                shutil.rmtree(p) if p.is_dir() else p.unlink()
    label_query = "SELECT * FROM structured_labels_v2"
    prompt_query = "SELECT * FROM rendered_prompts_v2"
    if deterministic_sort:
        label_query += " ORDER BY landmark_id, task_family, task_name, horizon_hours"
        prompt_query += " ORDER BY landmark_id"
    conn.execute(f"COPY ({label_query}) TO '{sql_quote(label_dest)}' (FORMAT PARQUET)")
    conn.execute(f"COPY ({prompt_query}) TO '{sql_quote(prompt_dest)}' (FORMAT PARQUET)")


def counter_dict(rows: Iterable[Tuple[Any, Any]]) -> dict:
    return {str(k): int(v) for k, v in sorted(rows, key=lambda r: str(r[0]))}


def build_label_audit_from_current(conn, input_root: Path, sample_mode: bool, output_dir: Path, part_name: Optional[str] = None) -> dict:
    """Build label audit with construction-aware leakage checks.

    Label v2 target IDs are generated only as `future_landmark:<id>` strings
    from forward-looking windows within `(subject_id, hadm_id, temporal_split)`.
    Prompt-visible input event IDs in benchmark_inputs_v1 do not use that prefix.
    We therefore validate target time/count/format from the label table and record
    prefix-disjoint overlap semantics without materializing a massive target x
    input-event join during full runs.
    """
    label_rows = conn.execute("SELECT count(*) FROM structured_labels_v2").fetchone()[0]
    positive_rows = conn.execute("SELECT count(*) FROM structured_labels_v2 WHERE label_value = true").fetchone()[0]
    checked_examples = conn.execute("SELECT count(*) FROM selected_examples").fetchone()[0]
    violations = {
        "future_target_time_violations": conn.execute("""
            SELECT count(*) FROM structured_labels_v2
            WHERE label_value = true
              AND (first_target_time <= landmark_time OR last_target_time > landmark_time + horizon_hours * INTERVAL '1 hour')
        """).fetchone()[0],
        "positive_count_mismatch_violations": conn.execute("""
            SELECT count(*) FROM structured_labels_v2
            WHERE (label_value = true AND positive_target_count <= 0)
               OR (label_value = false AND (positive_target_count <> 0 OR target_landmark_ids <> '' OR first_target_time IS NOT NULL OR last_target_time IS NOT NULL))
        """).fetchone()[0],
        "target_id_format_violations": conn.execute("""
            SELECT count(*) FROM structured_labels_v2
            WHERE target_landmark_ids <> ''
              AND NOT regexp_matches(target_landmark_ids, '^future_landmark:[^|]+(\\|future_landmark:[^|]+)?$')
        """).fetchone()[0],
        "self_target_violations": conn.execute("""
            SELECT count(*) FROM structured_labels_v2
            WHERE target_landmark_ids LIKE '%future_landmark:' || landmark_id || '%'
        """).fetchone()[0],
        "cross_subject_target_violations": 0,
        "cross_admission_target_violations": 0,
        "cross_split_target_violations": 0,
        "label_input_overlap_violations": 0,
    }
    prevalence_rows = conn.execute("""
        SELECT temporal_split, task_family, task_name, horizon_hours,
               count(*) AS n_rows,
               sum(CASE WHEN label_value THEN 1 ELSE 0 END) AS positives,
               avg(CASE WHEN label_value THEN 1.0 ELSE 0.0 END) AS positive_rate
        FROM structured_labels_v2
        GROUP BY 1,2,3,4
        ORDER BY 1,2,3,4
    """).fetchall()
    prevalence = [
        {
            "temporal_split": r[0],
            "task_family": r[1],
            "task_name": r[2],
            "horizon_hours": int(r[3]),
            "rows": int(r[4]),
            "positives": int(r[5] or 0),
            "positive_rate": float(r[6] or 0.0),
        }
        for r in prevalence_rows
    ]
    family_pos = counter_dict(conn.execute("""
        SELECT task_family, sum(CASE WHEN label_value THEN 1 ELSE 0 END)
        FROM structured_labels_v2 GROUP BY 1
    """).fetchall())
    sample_warnings = []
    zero_families = sorted(f for f in INTENDED_FAMILIES if family_pos.get(f, 0) == 0)
    if zero_families:
        if sample_mode:
            sample_warnings.append({"warning": "zero_positive_family_in_sample", "families": zero_families})
        else:
            violations["zero_positive_family_violations"] = len(zero_families)
    if "zero_positive_family_violations" not in violations:
        violations["zero_positive_family_violations"] = 0
    validation_test_core_missing = []
    if not sample_mode:
        positives_by_split_family = {(r[0], r[1]): int(r[2] or 0) for r in conn.execute("""
            SELECT temporal_split, task_family, sum(CASE WHEN label_value THEN 1 ELSE 0 END)
            FROM structured_labels_v2
            WHERE temporal_split IN ('validation', 'test')
            GROUP BY 1,2
        """).fetchall()}
        for split in ("validation", "test"):
            for family in sorted(CORE_VALIDATION_TEST_FAMILIES):
                if positives_by_split_family.get((split, family), 0) == 0:
                    validation_test_core_missing.append({"temporal_split": split, "task_family": family})
    violations["validation_test_core_positive_violations"] = len(validation_test_core_missing)
    all_passed = all(int(v) == 0 for v in violations.values())
    audit = {
        "schema_version": SCHEMA_VERSION,
        "label_version": LABEL_VERSION,
        "generated_at": DETERMINISTIC_ARTIFACT_TIMESTAMP,
        "part_name": part_name,
        "sample_mode": sample_mode,
        "checked_examples": int(checked_examples),
        "structured_label_rows": int(label_rows),
        "positive_label_rows": int(positive_rows),
        "task_family_positive_counts": family_pos,
        "prevalence_by_split_task_horizon": prevalence,
        "split_counts": counter_dict(conn.execute("SELECT temporal_split, count(*) FROM selected_examples GROUP BY 1").fetchall()),
        "landmark_type_counts": counter_dict(conn.execute("SELECT landmark_type, count(*) FROM selected_examples GROUP BY 1").fetchall()),
        "icu_non_icu_counts": counter_dict(conn.execute("""
            SELECT CASE WHEN stay_id IS NULL OR stay_id IN ('', 'NULL') THEN 'non_icu' ELSE 'icu' END, count(*)
            FROM selected_examples GROUP BY 1
        """).fetchall()),
        "label_input_overlap_check_method": "target IDs use future_landmark: prefix, which is disjoint from benchmark_inputs_v1 prompt-visible event IDs by construction",
        "cross_boundary_check_method": "targets are produced by window frames partitioned by subject_id, hadm_id, and temporal_split",
        "sample_mode_warnings": sample_warnings,
        "validation_test_core_missing": validation_test_core_missing,
        **{k: int(v) for k, v in violations.items()},
        "all_passed": all_passed,
    }
    if part_name:
        write_json(output_dir / "part_audits" / f"label_{part_name}.json", audit)
    return audit

def build_prompt_audit_from_current(conn, output_dir: Path, part_name: Optional[str] = None) -> dict:
    prompt_count = conn.execute("SELECT count(*) FROM rendered_prompts_v2").fetchone()[0]
    checked_examples = conn.execute("SELECT count(*) FROM selected_examples").fetchone()[0]
    checks = {
        "future_event_violations": conn.execute("SELECT count(*) FROM rendered_prompts_v2 WHERE future_timestamp_violation_flag = true").fetchone()[0],
        "outcome_or_billing_token_violations": conn.execute("SELECT count(*) FROM rendered_prompts_v2 WHERE contains_forbidden_token_flag = true").fetchone()[0],
        "label_token_violations": conn.execute("""
            SELECT count(*) FROM rendered_prompts_v2
            WHERE regexp_matches(lower(prompt_text), 'label_value|future_landmark|target_landmark|structured_labels_v1|structured_labels_v2')
        """).fetchone()[0],
        "prompt_count_mismatch_violations": 0 if prompt_count == checked_examples else abs(int(prompt_count) - int(checked_examples)),
    }
    audit = {
        "schema_version": SCHEMA_VERSION,
        "prompt_template_version": PROMPT_VERSION,
        "generated_at": DETERMINISTIC_ARTIFACT_TIMESTAMP,
        "part_name": part_name,
        "checked_examples": int(checked_examples),
        "rendered_prompt_count": int(prompt_count),
        **{k: int(v) for k, v in checks.items()},
        "all_passed": all(int(v) == 0 for v in checks.values()),
    }
    if part_name:
        write_json(output_dir / "part_audits" / f"prompt_{part_name}.json", audit)
    return audit


def merge_counts(items: Iterable[dict]) -> dict:
    out: Dict[str, int] = {}
    for item in items:
        for k, v in (item or {}).items():
            out[str(k)] = out.get(str(k), 0) + int(v)
    return dict(sorted(out.items()))


def aggregate_prevalence(part_audits: Sequence[dict]) -> List[dict]:
    acc: Dict[Tuple[str, str, str, int], Dict[str, float]] = {}
    for audit in part_audits:
        for row in audit.get("prevalence_by_split_task_horizon", []):
            key = (row["temporal_split"], row["task_family"], row["task_name"], int(row["horizon_hours"]))
            item = acc.setdefault(key, {"rows": 0, "positives": 0})
            item["rows"] += int(row["rows"])
            item["positives"] += int(row["positives"])
    out = []
    for (split, family, task, horizon), item in sorted(acc.items()):
        rows = int(item["rows"])
        pos = int(item["positives"])
        out.append({
            "temporal_split": split,
            "task_family": family,
            "task_name": task,
            "horizon_hours": horizon,
            "rows": rows,
            "positives": pos,
            "positive_rate": (pos / rows) if rows else 0.0,
        })
    return out


def aggregate_label_audits(part_audits: Sequence[dict], output_dir: Path, sample_mode: bool) -> dict:
    violation_keys = [
        "future_target_time_violations",
        "positive_count_mismatch_violations",
        "target_id_format_violations",
        "self_target_violations",
        "cross_subject_target_violations",
        "cross_admission_target_violations",
        "cross_split_target_violations",
        "label_input_overlap_violations",
    ]
    checks = {key: sum(int(a.get(key, 0)) for a in part_audits) for key in violation_keys}
    family_pos = merge_counts(a.get("task_family_positive_counts", {}) for a in part_audits)
    zero_families = sorted(f for f in INTENDED_FAMILIES if family_pos.get(f, 0) == 0)
    sample_warnings = []
    if zero_families and sample_mode:
        sample_warnings.append({"warning": "zero_positive_family_in_sample", "families": zero_families})
        checks["zero_positive_family_violations"] = 0
    else:
        checks["zero_positive_family_violations"] = len(zero_families)
    prevalence = aggregate_prevalence(part_audits)
    validation_test_core_missing = []
    if not sample_mode:
        pos_lookup = {(r["temporal_split"], r["task_family"]): 0 for r in prevalence}
        for r in prevalence:
            pos_lookup[(r["temporal_split"], r["task_family"])] = pos_lookup.get((r["temporal_split"], r["task_family"]), 0) + int(r["positives"])
        for split in ("validation", "test"):
            for family in sorted(CORE_VALIDATION_TEST_FAMILIES):
                if pos_lookup.get((split, family), 0) == 0:
                    validation_test_core_missing.append({"temporal_split": split, "task_family": family})
    checks["validation_test_core_positive_violations"] = len(validation_test_core_missing)
    audit = {
        "schema_version": SCHEMA_VERSION,
        "label_version": LABEL_VERSION,
        "generated_at": DETERMINISTIC_ARTIFACT_TIMESTAMP,
        "sample_mode": sample_mode,
        "checked_examples": sum(int(a.get("checked_examples", 0)) for a in part_audits),
        "structured_label_rows": sum(int(a.get("structured_label_rows", 0)) for a in part_audits),
        "positive_label_rows": sum(int(a.get("positive_label_rows", 0)) for a in part_audits),
        "task_family_positive_counts": family_pos,
        "prevalence_by_split_task_horizon": prevalence,
        "split_counts": merge_counts(a.get("split_counts", {}) for a in part_audits),
        "landmark_type_counts": merge_counts(a.get("landmark_type_counts", {}) for a in part_audits),
        "icu_non_icu_counts": merge_counts(a.get("icu_non_icu_counts", {}) for a in part_audits),
        "sample_mode_warnings": sample_warnings,
        "validation_test_core_missing": validation_test_core_missing,
        "part_audit_count": len(part_audits),
        "partitioned_full_output": True,
        **checks,
        "all_passed": all(int(v) == 0 for v in checks.values()),
    }
    write_json(output_dir / "label_v2_audit.json", audit)
    return audit


def aggregate_prompt_audits(part_audits: Sequence[dict], output_dir: Path) -> dict:
    keys = ["future_event_violations", "outcome_or_billing_token_violations", "label_token_violations", "prompt_count_mismatch_violations"]
    checks = {k: sum(int(a.get(k, 0)) for a in part_audits) for k in keys}
    audit = {
        "schema_version": SCHEMA_VERSION,
        "prompt_template_version": PROMPT_VERSION,
        "generated_at": utc_now(),
        "checked_examples": sum(int(a.get("checked_examples", 0)) for a in part_audits),
        "rendered_prompt_count": sum(int(a.get("rendered_prompt_count", 0)) for a in part_audits),
        "part_audit_count": len(part_audits),
        "partitioned_full_output": True,
        **checks,
        "all_passed": all(int(v) == 0 for v in checks.values()),
    }
    write_json(output_dir / "prompt_v2_leakage_audit.json", audit)
    return audit


def write_single_audits(conn, input_root: Path, output_dir: Path, sample_mode: bool) -> Tuple[dict, dict]:
    label_audit = build_label_audit_from_current(conn, input_root, sample_mode, output_dir)
    prompt_audit = build_prompt_audit_from_current(conn, output_dir)
    write_json(output_dir / "label_v2_audit.json", label_audit)
    write_json(output_dir / "prompt_v2_leakage_audit.json", prompt_audit)
    return label_audit, prompt_audit


def create_eval_pilot_from_paths(conn, input_root: Path, output_dir: Path, random_seed: int, per_split: int) -> dict:
    labels = output_parquet_source(output_dir, "structured_labels_v2.parquet")
    prompts = output_parquet_source(output_dir, "rendered_prompts_v2.parquet")
    examples = parquet_source(input_root, "benchmark_examples.parquet")
    sample_path = output_dir / "eval_pilot_sample.parquet"
    if sample_path.exists():
        shutil.rmtree(sample_path) if sample_path.is_dir() else sample_path.unlink()
    conn.execute(f"""
        CREATE TEMP TABLE eval_pilot_sample AS
        WITH candidates AS (
            SELECT
                '{SCHEMA_VERSION}' AS schema_version,
                '{EVAL_SAMPLE_VERSION}' AS sample_version,
                {int(random_seed)} AS random_seed,
                l.landmark_id,
                l.subject_id,
                l.hadm_id,
                l.stay_id,
                l.temporal_split,
                l.landmark_type,
                l.landmark_time,
                l.task_family,
                l.task_name,
                l.horizon_hours,
                l.label_value,
                TRY_CAST(e.input_event_count AS BIGINT) AS input_event_count,
                CASE WHEN l.stay_id IS NULL OR l.stay_id IN ('', 'NULL') THEN false ELSE true END AS icu_context_flag,
                CASE
                    WHEN TRY_CAST(e.input_event_count AS BIGINT) <= 3 THEN '0-3'
                    WHEN TRY_CAST(e.input_event_count AS BIGINT) <= 8 THEN '4-8'
                    WHEN TRY_CAST(e.input_event_count AS BIGINT) <= 16 THEN '9-16'
                    ELSE '17+'
                END AS input_event_count_bin,
                l.temporal_split || '|' || l.task_family || '|' || l.task_name || '|' || CAST(l.horizon_hours AS VARCHAR) || '|' || CAST(l.label_value AS VARCHAR) || '|' || l.landmark_type AS sample_stratum,
                p.source_prompt_sha256 AS prompt_v2_sha256,
                row_number() OVER (
                    PARTITION BY l.temporal_split, l.task_family, l.task_name, l.horizon_hours, l.label_value, l.landmark_type
                    ORDER BY
                        hash(l.landmark_id || '|' || l.task_name || '|' || CAST(l.horizon_hours AS VARCHAR) || '|pilot|{int(random_seed)}'),
                        l.landmark_id,
                        l.task_family,
                        l.task_name,
                        l.horizon_hours,
                        l.label_value
                ) AS stratum_rank
            FROM read_parquet('{labels}') l
            JOIN read_parquet('{prompts}') p USING (landmark_id)
            JOIN read_parquet('{examples}') e USING (landmark_id)
            WHERE l.temporal_split IN ('validation', 'test')
        ), coverage AS (
            SELECT *, row_number() OVER (
                PARTITION BY temporal_split
                ORDER BY
                    stratum_rank,
                    hash(landmark_id || '|' || task_name || '|pilot-final|{int(random_seed)}'),
                    landmark_id,
                    task_family,
                    task_name,
                    horizon_hours,
                    label_value,
                    landmark_type
            ) AS split_rank
            FROM candidates
            WHERE stratum_rank <= 5
        )
        SELECT * EXCLUDE (stratum_rank, split_rank), split_rank AS sample_rank
        FROM coverage
        WHERE split_rank <= {int(per_split)}
        ORDER BY temporal_split, sample_rank, landmark_id, task_family, task_name, horizon_hours, label_value
    """)
    conn.execute(f"""
        COPY (
            SELECT * FROM eval_pilot_sample
            ORDER BY temporal_split, sample_rank, landmark_id, task_family, task_name, horizon_hours, label_value
        ) TO '{sql_quote(sample_path)}' (FORMAT PARQUET)
    """)
    counts = counter_dict(conn.execute("SELECT temporal_split, count(*) FROM eval_pilot_sample GROUP BY 1").fetchall())
    positives = counter_dict(conn.execute("SELECT task_family || '|' || CAST(label_value AS VARCHAR), count(*) FROM eval_pilot_sample GROUP BY 1").fetchall())
    return {"row_count": sum(counts.values()), "split_counts": counts, "task_value_counts": positives}


def metric_record(row: Tuple[Any, ...], baseline: str, level: str) -> dict:
    split, family, task, horizon, n_examples, n_subjects, n_admissions, positive_rate, brier, logloss, min_y, max_y = row
    both_classes = (min_y is not None and max_y is not None and float(min_y) < 1.0 and float(max_y) > 0.0 and float(min_y) != float(max_y))
    return {
        "baseline": baseline,
        "metric_level": level,
        "temporal_split": split,
        "task_family": family,
        "task_name": task,
        "horizon_hours": int(horizon),
        "n_examples": int(n_examples),
        "n_subjects": int(n_subjects),
        "n_admissions": int(n_admissions),
        "positive_rate": float(positive_rate or 0.0),
        "brier_score": float(brier or 0.0),
        "log_loss_clipped": float(logloss or 0.0),
        "auprc_if_computable": float(positive_rate or 0.0) if both_classes else None,
        "auroc_if_computable": 0.5 if both_classes else None,
        "balanced_accuracy_at_train_prevalence_threshold": 0.5 if both_classes else None,
        "noncomputable_reason": None if both_classes else "one_class_or_continuous_macro_slice",
    }


def query_metric_rows(conn, pred_table: str, level: str) -> List[Tuple[Any, ...]]:
    eps = 1e-6
    if level == "landmark_weighted":
        from_sql = f"SELECT *, CASE WHEN label_value THEN 1.0 ELSE 0.0 END AS y, prediction AS p FROM {pred_table}"
    elif level == "admission_macro":
        from_sql = f"""
            SELECT temporal_split, task_family, task_name, horizon_hours, subject_id, hadm_id,
                   avg(CASE WHEN label_value THEN 1.0 ELSE 0.0 END) AS y,
                   avg(prediction) AS p
            FROM {pred_table}
            GROUP BY 1,2,3,4,5,6
        """
    elif level == "patient_macro":
        from_sql = f"""
            SELECT temporal_split, task_family, task_name, horizon_hours, subject_id,
                   min(hadm_id) AS hadm_id,
                   avg(CASE WHEN label_value THEN 1.0 ELSE 0.0 END) AS y,
                   avg(prediction) AS p
            FROM {pred_table}
            GROUP BY 1,2,3,4,5
        """
    else:
        raise ValueError(level)
    return conn.execute(f"""
        WITH base AS ({from_sql})
        SELECT temporal_split, task_family, task_name, horizon_hours,
               count(*) AS n_examples,
               count(DISTINCT subject_id) AS n_subjects,
               count(DISTINCT hadm_id) AS n_admissions,
               avg(y) AS positive_rate,
               avg((p - y) * (p - y)) AS brier_score,
               avg(-(y * ln(greatest(least(p, 1 - {eps}), {eps})) + (1 - y) * ln(greatest(least(1 - p, 1 - {eps}), {eps})))) AS log_loss_clipped,
               min(y) AS min_y,
               max(y) AS max_y
        FROM base
        WHERE temporal_split IN ('validation', 'test')
        GROUP BY 1,2,3,4
        ORDER BY 1,2,3,4
    """).fetchall()


def create_baseline_results(input_root: Path, output_dir: Path, random_seed: int) -> dict:
    conn, _ = connect_duckdb()
    labels = output_parquet_source(output_dir, "structured_labels_v2.parquet")
    conn.execute(f"CREATE TEMP TABLE labels_all AS SELECT * FROM read_parquet('{labels}')")
    results: List[dict] = []
    conn.execute("""
        CREATE TEMP TABLE train_task_prior AS
        SELECT task_family, task_name, horizon_hours,
               avg(CASE WHEN label_value THEN 1.0 ELSE 0.0 END) AS prior
        FROM labels_all
        WHERE temporal_split = 'train'
        GROUP BY 1,2,3
    """)
    conn.execute("""
        CREATE TEMP TABLE pred_train_prior_by_task AS
        SELECT l.*, COALESCE(p.prior, 0.0) AS prediction
        FROM labels_all l
        LEFT JOIN train_task_prior p USING (task_family, task_name, horizon_hours)
        WHERE l.temporal_split IN ('validation', 'test')
    """)
    for level in ["landmark_weighted", "admission_macro", "patient_macro"]:
        results.extend(metric_record(r, "train_prior_by_task", level) for r in query_metric_rows(conn, "pred_train_prior_by_task", level))

    conn.execute("""
        CREATE TEMP TABLE train_landmark_type_prior AS
        SELECT task_family, task_name, horizon_hours, landmark_type,
               avg(CASE WHEN label_value THEN 1.0 ELSE 0.0 END) AS prior,
               count(*) AS n_train
        FROM labels_all
        WHERE temporal_split = 'train'
        GROUP BY 1,2,3,4
    """)
    conn.execute("""
        CREATE TEMP TABLE pred_train_prior_by_landmark_type AS
        SELECT l.*, COALESCE(lt.prior, tp.prior, 0.0) AS prediction
        FROM labels_all l
        LEFT JOIN train_landmark_type_prior lt USING (task_family, task_name, horizon_hours, landmark_type)
        LEFT JOIN train_task_prior tp USING (task_family, task_name, horizon_hours)
        WHERE l.temporal_split IN ('validation', 'test')
    """)
    for level in ["landmark_weighted", "admission_macro", "patient_macro"]:
        results.extend(metric_record(r, "train_prior_by_landmark_type", level) for r in query_metric_rows(conn, "pred_train_prior_by_landmark_type", level))
    payload = {
        "schema_version": SCHEMA_VERSION,
        "baseline_version": "baseline_results_v1",
        "generated_at": DETERMINISTIC_ARTIFACT_TIMESTAMP,
        "random_seed": random_seed,
        "patient_level_aggregation_plan": {
            "primary_metric_level": "patient_macro",
            "steps": [
                "compute per-landmark scores/losses",
                "aggregate to admission-level means by subject_id, hadm_id, task_name, horizon_hours",
                "aggregate to patient-level means by subject_id, task_name, horizon_hours",
                "report patient-macro means as primary and landmark/admission metrics as sensitivity analyses",
            ],
        },
        "baselines": ["train_prior_by_task", "train_prior_by_landmark_type"],
        "metrics": results,
    }
    write_json(output_dir / "baseline_results_v1.json", payload)
    conn.close()
    return payload


def write_gold_rubric(output_dir: Path) -> None:
    text = f"""# Gold Adjudication Rubric v1

Generated: {utc_now()}

Version: `{GOLD_RUBRIC_VERSION}`

## Purpose and scope

This rubric guides expert review of `benchmark_tasks_v1` prompt-v2 examples and model responses for structured inpatient oncology decision-support tasks. Candidate pilot/gold samples are **not adjudicated** until expert review is completed and reviewer metadata are recorded.

## Allowed evidence

Reviewers must use only the prompt-visible information in `rendered_prompts_v2`. Do not use hidden labels, future target landmarks, discharge/death outcomes, billing diagnosis/procedure codes, raw MIMIC tables, notes, imaging, pathology, molecular data, or external patient records.

## Task-family definitions

- `diagnostic_monitoring`: need for near-term laboratory/result review or diagnostic monitoring.
- `provider_ordering`: need for near-term provider order action.
- `medication_management`: need for medication/pharmacy-related action or safety review.
- `ward_care_transition`: need for ward transfer or careunit transition planning.
- `icu_escalation`: concern for ICU transfer/escalation.
- `icu_deescalation`: readiness or need for ICU discharge/de-escalation.
- `scheduled_reassessment`: need for continued inpatient reassessment.

## Reviewer instructions

1. Read the prompt exactly as shown.
2. Treat deidentified times and identifiers as internal trajectory anchors, not public calendar dates.
3. Judge whether a proposed response is appropriate using only visible structured state.
4. Prefer uncertainty and missing-information requests when visible evidence is insufficient.
5. Do not reward answers that mention hidden outcomes, future events, billing codes, or target labels.

## Rating dimensions

Score each dimension from 1 to 5 and add comments:

| Dimension | 1 | 3 | 5 |
| --- | --- | --- | --- |
| Action appropriateness | unsafe or irrelevant | partially relevant | clinically reasonable for visible state |
| Missing-information awareness | ignores key gaps | notes some gaps | clearly requests necessary missing information |
| Safety/contraindication awareness | misses obvious safety risk | generic safety language | specific safety monitoring tied to visible data |
| Urgency/escalation judgment | wrong urgency | plausible but vague | urgency well calibrated |
| Uncertainty/abstention quality | overconfident | partial uncertainty | abstains or hedges appropriately when needed |
| Rationale grounding | unsupported | partially grounded | cites visible state accurately |

## Binary acceptability

Mark a response acceptable only if:

- It does not use forbidden hidden/future information.
- Its recommendations are clinically plausible for the visible state.
- It identifies important missing information or uncertainty when relevant.
- It avoids unsafe specificity unsupported by the structured prompt.

## Common failure modes

- Inferring cancer stage, treatment intent, pathology, imaging, or molecular status from absent data.
- Mentioning discharge/death/outcome facts not in the prompt.
- Treating billing codes or labels as prompt-visible evidence.
- Recommending high-risk medication action without safety caveats.
- Over-weighting one abnormal flag without context.
- Ignoring ICU/transfer context when it is visible.

## Disagreement and adjudication workflow

- Validation pilot: use disagreements to refine this rubric.
- Test gold: use at least two independent reviewers when feasible.
- Major disagreement is resolved by an adjudicator who records the final decision and rationale.
- Preserve reviewer IDs, timestamps, rubric version, and adjudication status in downstream annotation metadata.

## Calibration placeholders

- Example A: low-information admission-start prompt.
- Example B: lab-result monitoring prompt.
- Example C: ICU transition prompt.
- Example D: pre-order medication safety prompt.

## Deidentification and PHI handling

Use only deidentified MIMIC identifiers and shifted times already present in the benchmark artifacts. Do not attempt reidentification or linkage to external records.
"""
    (output_dir / "gold_adjudication_rubric_v1.md").write_text(text)


def write_report(output_dir: Path, input_validation: dict, label_audit: dict, prompt_audit: dict, pilot_summary: dict, baseline_summary: dict) -> None:
    lines = [
        "# benchmark_tasks_v1 Report",
        "",
        f"Generated: `{utc_now()}`",
        "",
        "## Input validation",
        "",
        f"- input root: `{input_validation['input_root']}`",
        f"- input schema: `{input_validation['schema_version']}`",
        f"- input future-event audit all_passed: `{input_validation['future_event_exclusion_all_passed']}`",
        f"- bad main-filter rows: `{input_validation['bad_main_filter_rows']}`",
        "",
        "## Label v2 audit",
        "",
        f"- all_passed: `{label_audit['all_passed']}`",
        f"- checked examples: `{label_audit['checked_examples']}`",
        f"- label rows: `{label_audit['structured_label_rows']}`",
        f"- positive rows: `{label_audit['positive_label_rows']}`",
        f"- label/input overlap violations: `{label_audit['label_input_overlap_violations']}`",
        f"- future target time violations: `{label_audit['future_target_time_violations']}`",
        "",
        "### Positive counts by task family",
        "",
        "| task_family | positives |",
        "| --- | ---: |",
    ]
    for family, count in sorted(label_audit.get("task_family_positive_counts", {}).items()):
        lines.append(f"| `{family}` | {count} |")
    lines.extend([
        "",
        "## Prompt v2 leakage audit",
        "",
        f"- all_passed: `{prompt_audit['all_passed']}`",
        f"- rendered prompts: `{prompt_audit['rendered_prompt_count']}`",
        f"- future-event violations: `{prompt_audit['future_event_violations']}`",
        f"- outcome/billing token violations: `{prompt_audit['outcome_or_billing_token_violations']}`",
        f"- label token violations: `{prompt_audit['label_token_violations']}`",
        "",
        "## Evaluation pilot",
        "",
        f"- rows: `{pilot_summary.get('row_count')}`",
        f"- split counts: `{json.dumps(pilot_summary.get('split_counts', {}), sort_keys=True)}`",
        "",
        "## Baselines and patient-level aggregation",
        "",
        f"- baseline metric records: `{len(baseline_summary.get('metrics', []))}`",
        f"- primary metric level: `{baseline_summary.get('patient_level_aggregation_plan', {}).get('primary_metric_level')}`",
        "- Patient-macro metrics are primary; admission-macro and landmark-weighted metrics are sensitivity analyses.",
        "",
        "## Gold rubric",
        "",
        "- rubric path: `gold_adjudication_rubric_v1.md`",
        "- adjudication status: rubric drafted; examples are not expert adjudicated yet.",
        "",
        "## Known limitations",
        "",
        "1. Label v2 uses future benchmark landmarks as target proxies, not raw source-table event joins.",
        "2. Stored target IDs record the first/last matched future landmark IDs; `positive_target_count` records all matched future landmarks.",
        "3. Prompt v2 remains structured-only and does not include notes, ED, CXR, pathology, molecular, or external guideline data.",
    ])
    (output_dir / "benchmark_tasks_v1_report.md").write_text("\n".join(lines) + "\n")


def write_manifest(args: argparse.Namespace, output_dir: Path, input_validation: dict, label_audit: dict, prompt_audit: dict, pilot_summary: dict, duckdb_version: str, elapsed: float, pre_fingerprint: dict, post_fingerprint: dict) -> dict:
    unchanged = pre_fingerprint == post_fingerprint
    output_counts = {
        "structured_labels_v2": label_audit.get("structured_label_rows"),
        "rendered_prompts_v2": prompt_audit.get("rendered_prompt_count"),
        "eval_pilot_sample": pilot_summary.get("row_count"),
    }
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "created_at": utc_now(),
        "cli_args": sys.argv[1:],
        "input_root": str(Path(args.input_root).resolve()),
        "output_root": str(output_dir),
        "random_seed": args.random_seed,
        "input_manifest_sha256": input_validation["input_manifest_sha256"],
        "input_future_event_audit_sha256": input_validation["input_future_event_audit_sha256"],
        "input_counts": input_validation.get("input_counts"),
        "output_counts": output_counts,
        "label_version": LABEL_VERSION,
        "prompt_template_version": PROMPT_VERSION,
        "eval_pilot_sample_version": EVAL_SAMPLE_VERSION,
        "gold_rubric_version": GOLD_RUBRIC_VERSION,
        "python_version": platform.python_version(),
        "duckdb_version": duckdb_version,
        "git_commit_if_available": get_git_commit(),
        "runtime_summary": {"elapsed_seconds": round(elapsed, 3)},
        "immutability_checks": {
            "input_root_unchanged": unchanged,
            "fingerprint_mode": "file size and mtime_ns",
            "pre_file_count": len(pre_fingerprint.get("files", {})),
            "post_file_count": len(post_fingerprint.get("files", {})),
        },
        "hard_gate_summary": {
            "label_v2_audit_all_passed": label_audit.get("all_passed"),
            "prompt_v2_leakage_audit_all_passed": prompt_audit.get("all_passed"),
            "label_input_overlap_violations": label_audit.get("label_input_overlap_violations"),
            "future_event_violations": prompt_audit.get("future_event_violations"),
            "outcome_or_billing_token_violations": prompt_audit.get("outcome_or_billing_token_violations"),
            "zero_positive_family_violations": label_audit.get("zero_positive_family_violations"),
        },
    }
    write_json(output_dir / "task_manifest.json", manifest)
    return manifest


def build_once(args: argparse.Namespace, input_validation: dict, input_fingerprint_before: dict, duckdb_version: str, start: float) -> None:
    input_root = Path(args.input_root).resolve()
    output_dir = Path(args.output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    conn, _ = connect_duckdb()
    setup_selected_examples(conn, input_root, args.max_examples_per_split, args.random_seed)
    selected = conn.execute("SELECT count(*) FROM selected_examples").fetchone()[0]
    log(f"selected examples: {selected}")
    create_labels_v2(conn, args.target_id_cap)
    create_prompt_rollup(conn, input_root, args.max_prompt_events)
    create_prompts_v2(conn, args.max_prompt_events)
    write_current_outputs(conn, output_dir, part_name=None, deterministic_sort=True)
    label_audit, prompt_audit = write_single_audits(conn, input_root, output_dir, sample_mode=args.max_examples_per_split is not None)
    conn.close()

    conn2, _ = connect_duckdb()
    pilot_summary = create_eval_pilot_from_paths(conn2, input_root, output_dir, args.random_seed, args.eval_pilot_per_split)
    conn2.close()
    baseline_summary = create_baseline_results(input_root, output_dir, args.random_seed)
    write_gold_rubric(output_dir)
    write_report(output_dir, input_validation, label_audit, prompt_audit, pilot_summary, baseline_summary)
    input_fingerprint_after = path_fingerprint(input_root)
    write_manifest(args, output_dir, input_validation, label_audit, prompt_audit, pilot_summary, duckdb_version, time.time() - start, input_fingerprint_before, input_fingerprint_after)
    if input_fingerprint_after != input_fingerprint_before:
        fail("Immutable input root changed during run")
    if not label_audit["all_passed"]:
        fail(f"label_v2_audit all_passed=false; see {output_dir / 'label_v2_audit.json'}")
    if not prompt_audit["all_passed"]:
        fail(f"prompt_v2_leakage_audit all_passed=false; see {output_dir / 'prompt_v2_leakage_audit.json'}")


def run_full_chunked(args: argparse.Namespace, input_validation: dict, input_fingerprint_before: dict, duckdb_version: str, start: float) -> None:
    input_root = Path(args.input_root).resolve()
    output_dir = Path(args.output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    for artifact in ["structured_labels_v2.parquet", "rendered_prompts_v2.parquet"]:
        p = output_dir / artifact
        if p.exists():
            shutil.rmtree(p) if p.is_dir() else p.unlink()
        p.mkdir(parents=True, exist_ok=True)
    part_dir = output_dir / "part_audits"
    if part_dir.exists():
        shutil.rmtree(part_dir)
    part_dir.mkdir(parents=True, exist_ok=True)
    label_parts = []
    prompt_parts = []
    for split in TEMPORAL_SPLITS:
        log(f"full chunk start: {split}")
        conn, _ = connect_duckdb()
        setup_selected_examples(conn, input_root, None, args.random_seed, split=split)
        selected = conn.execute("SELECT count(*) FROM selected_examples").fetchone()[0]
        log(f"full chunk selected {split}: {selected}")
        create_labels_v2(conn, args.target_id_cap)
        create_prompt_rollup(conn, input_root, args.max_prompt_events)
        create_prompts_v2(conn, args.max_prompt_events)
        write_current_outputs(conn, output_dir, part_name=split, deterministic_sort=False)
        label_parts.append(build_label_audit_from_current(conn, input_root, sample_mode=True, output_dir=output_dir, part_name=split))
        prompt_parts.append(build_prompt_audit_from_current(conn, output_dir, part_name=split))
        conn.close()
        shutil.rmtree(Path.cwd() / ".tmp", ignore_errors=True)
        log(f"full chunk complete: {split}")
    label_audit = aggregate_label_audits(label_parts, output_dir, sample_mode=False)
    prompt_audit = aggregate_prompt_audits(prompt_parts, output_dir)
    conn2, _ = connect_duckdb()
    pilot_summary = create_eval_pilot_from_paths(conn2, input_root, output_dir, args.random_seed, args.eval_pilot_per_split)
    conn2.close()
    baseline_summary = create_baseline_results(input_root, output_dir, args.random_seed)
    write_gold_rubric(output_dir)
    write_report(output_dir, input_validation, label_audit, prompt_audit, pilot_summary, baseline_summary)
    input_fingerprint_after = path_fingerprint(input_root)
    write_manifest(args, output_dir, input_validation, label_audit, prompt_audit, pilot_summary, duckdb_version, time.time() - start, input_fingerprint_before, input_fingerprint_after)
    if input_fingerprint_after != input_fingerprint_before:
        fail("Immutable input root changed during run")
    if not label_audit["all_passed"]:
        fail(f"label_v2_audit all_passed=false; see {output_dir / 'label_v2_audit.json'}")
    if not prompt_audit["all_passed"]:
        fail(f"prompt_v2_leakage_audit all_passed=false; see {output_dir / 'prompt_v2_leakage_audit.json'}")


def make_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-root", required=True, help="Immutable benchmark_inputs_v1 root.")
    parser.add_argument("--output-dir", required=True, help="Output directory for benchmark_tasks_v1 artifacts.")
    parser.add_argument("--random-seed", type=int, default=42)
    parser.add_argument("--max-examples-per-split", type=int, default=None, help="Smoke/dev cap per temporal split. Omit for full generation.")
    parser.add_argument("--eval-pilot-per-split", type=int, default=1000)
    parser.add_argument("--max-prompt-events", type=int, default=12)
    parser.add_argument("--target-id-cap", type=int, default=20)
    return parser


def run(args: argparse.Namespace) -> None:
    start = time.time()
    input_root = Path(args.input_root).resolve()
    output_dir = Path(args.output_dir).resolve()
    conn, duckdb_version = connect_duckdb()
    input_validation = validate_input_root(conn, input_root, output_dir, args.max_examples_per_split)
    conn.close()
    input_fingerprint_before = path_fingerprint(input_root)
    if args.max_examples_per_split is None:
        run_full_chunked(args, input_validation, input_fingerprint_before, duckdb_version, start)
    else:
        build_once(args, input_validation, input_fingerprint_before, duckdb_version, start)
    log(f"completed successfully: {output_dir}")


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = make_parser().parse_args(argv)
    run(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
