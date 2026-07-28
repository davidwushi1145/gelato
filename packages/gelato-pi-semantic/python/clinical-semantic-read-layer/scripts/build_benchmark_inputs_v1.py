#!/usr/bin/env python3
"""Build leakage-checked benchmark_inputs_v1 artifacts from a frozen MIMIC split.

The builder is intentionally downstream-only: it validates the frozen split
package, samples or loads inpatient-core evaluation landmarks, constructs
provenance-preserving prompt-visible input events whose availability time is at
or before each landmark, emits first-pass structured labels from post-landmark
structured events, and writes a future-event exclusion audit.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import platform
import re
import shutil
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Iterable, Optional, Sequence, Tuple, NoReturn

SCHEMA_VERSION = "benchmark_inputs_v1"
REQUIRED_SPLIT_SCHEMA_VERSION = "mimic_split_v2"
REQUIRED_EVALUATION_WINDOW_POLICY = "strict_admission"
MAIN_FILTER_SQL = "is_evaluation_landmark = true AND benchmark_stratum = 'inpatient_core'"
MAIN_FILTER_TEXT = "is_evaluation_landmark == true AND benchmark_stratum == inpatient_core"
EXPECTED_FULL_MAIN_ROWS = 9_507_942
TEMPORAL_SPLITS = {"train", "validation", "test"}
DETERMINISTIC_ARTIFACT_TIMESTAMP = "1970-01-01T00:00:00Z"
FORBIDDEN_PROMPT_TOKENS = [
    "dod",
    "deathtime",
    "hospital_expire_flag",
    "discharge_location",
    "discharge disposition",
    "mortality",
    "death after",
    "diagnoses_icd",
    "procedures_icd",
    "target_label",
    "label_value",
]

SOURCE_TABLES = {
    "admissions": "hosp/admissions.csv.gz",
    "patients": "hosp/patients.csv.gz",
    "labevents": "hosp/labevents.csv.gz",
    "poe": "hosp/poe.csv.gz",
    "prescriptions": "hosp/prescriptions.csv.gz",
    "pharmacy": "hosp/pharmacy.csv.gz",
    "transfers": "hosp/transfers.csv.gz",
    "icustays": "icu/icustays.csv.gz",
}


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def fail(message: str) -> NoReturn:
    raise SystemExit(f"ERROR: {message}")


def log(message: str) -> None:
    print(f"[benchmark-inputs-v1] {datetime.now().strftime('%Y-%m-%dT%H:%M:%S')} {message}", file=sys.stderr, flush=True)


def sql_quote(path: Path | str) -> str:
    p_str = path.as_posix() if isinstance(path, Path) else str(path)
    return p_str.replace("'", "''")


def import_duckdb():
    try:
        import duckdb  # type: ignore
        return duckdb
    except Exception:  # pragma: no cover - exact exception varies by env
        fail("DuckDB is required to read/write Parquet artifacts. Install requirements.txt or use /tmp/mimic-split-venv/bin/python.")


def sha256_file(path: Path, chunk_size: int = 1024 * 1024) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(chunk_size), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def read_json(path: Path) -> dict:
    return json.loads(path.read_text())


def write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n")


def parse_checksum_line(line: str) -> Optional[Tuple[str, str]]:
    line = line.strip()
    if not line or line.startswith("#"):
        return None
    parts = line.split(None, 1)
    if len(parts) != 2 or not re.fullmatch(r"[0-9a-fA-F]{64}", parts[0]):
        return None
    return parts[0].lower(), parts[1].strip()


def resolve_checksum_path(path_text: str, project_root: Path, split_root: Path) -> Path:
    raw = Path(path_text)
    candidates = []
    if raw.is_absolute():
        candidates.append(raw)
    else:
        candidates.extend([project_root / raw, split_root / raw.name, split_root / raw])
    for candidate in candidates:
        if candidate.exists():
            return candidate
    return candidates[0]


def verify_checksums(checksum_file: Path, project_root: Path, split_root: Path, mode: str) -> dict:
    if mode == "skip":
        return {"status": "skipped", "mode": mode, "verified_entries": 0, "mismatches": [], "missing": []}
    if not checksum_file.exists():
        return {"status": "missing_checksum_file", "mode": mode, "verified_entries": 0, "mismatches": [], "missing": [str(checksum_file)]}

    log_candidates = [split_root / "SHA256SUMS.freeze.verify.latest.log", split_root / "SHA256SUMS.freeze.verify.log"]
    if mode in {"auto", "log"}:
        for log_path in log_candidates:
            if log_path.exists():
                text = log_path.read_text(errors="replace")
                entries = [line for line in text.splitlines() if line.strip() and not line.startswith("#")]
                failures = [line for line in entries if not line.endswith(": OK")]
                if entries and not failures:
                    return {
                        "status": "verified_from_log",
                        "mode": mode,
                        "log_path": str(log_path),
                        "verified_entries": len(entries),
                        "mismatches": [],
                        "missing": [],
                    }
                if mode == "log":
                    return {
                        "status": "log_failed",
                        "mode": mode,
                        "log_path": str(log_path),
                        "verified_entries": len(entries) - len(failures),
                        "mismatches": failures[:20],
                        "missing": [],
                    }
        if mode == "log":
            return {"status": "missing_verification_log", "mode": mode, "verified_entries": 0, "mismatches": [], "missing": [str(p) for p in log_candidates]}

    mismatches = []
    missing = []
    verified = 0
    for line in checksum_file.read_text().splitlines():
        parsed = parse_checksum_line(line)
        if not parsed:
            continue
        expected, path_text = parsed
        path = resolve_checksum_path(path_text, project_root, split_root)
        if not path.exists():
            missing.append(str(path))
            continue
        actual = sha256_file(path)
        if actual != expected:
            mismatches.append({"path": str(path), "expected": expected, "actual": actual})
        else:
            verified += 1
    status = "verified" if not mismatches and not missing and verified > 0 else "failed"
    return {"status": status, "mode": "full" if mode == "full" else "auto_full", "verified_entries": verified, "mismatches": mismatches[:20], "missing": missing[:20]}


def required_file(path: Path, label: str) -> Path:
    if not path.exists():
        fail(f"Required {label} not found: {path}")
    return path


def freeze_manifest_sha(split_root: Path) -> str:
    manifest = split_root / "split_freeze_manifest.json"
    return sha256_file(manifest) if manifest.exists() else "missing"


def connect_duckdb():
    duckdb = import_duckdb()
    conn = duckdb.connect(database=":memory:")
    conn.execute("PRAGMA threads=4")
    return conn, duckdb.__version__


def setup_selected_landmarks(conn, main_parquet: Path, max_per_split: Optional[int], seed: int) -> None:
    main = sql_quote(main_parquet)
    conn.execute(f"""
        CREATE TEMP TABLE source_landmarks AS
        SELECT *
        FROM read_parquet('{main}')
        WHERE {MAIN_FILTER_SQL}
    """)
    if max_per_split is None:
        conn.execute("CREATE TEMP TABLE selected_landmarks AS SELECT * FROM source_landmarks")
        return
    if max_per_split <= 0:
        fail("--max-examples-per-split must be positive when provided")
    # Coverage-first deterministic sample: take at least one candidate by split,
    # landmark type, and ICU/non-ICU status before capping each split.
    conn.execute(f"""
        CREATE TEMP TABLE selected_landmarks AS
        WITH coverage AS (
            SELECT
                *,
                CASE WHEN stay_id IS NULL OR CAST(stay_id AS VARCHAR) IN ('', 'NULL') THEN 'non_icu' ELSE 'icu' END AS icu_bucket,
                row_number() OVER (
                    PARTITION BY temporal_split, landmark_type,
                                 CASE WHEN stay_id IS NULL OR CAST(stay_id AS VARCHAR) IN ('', 'NULL') THEN 'non_icu' ELSE 'icu' END
                    ORDER BY hash(CAST(landmark_id AS VARCHAR) || '|{int(seed)}')
                ) AS coverage_rank
            FROM source_landmarks
        ), candidates AS (
            SELECT *
            FROM coverage
            WHERE coverage_rank <= greatest(1, CAST(ceil({int(max_per_split)} / 24.0) AS BIGINT))
        ), ranked AS (
            SELECT
                * EXCLUDE (icu_bucket, coverage_rank),
                row_number() OVER (
                    PARTITION BY temporal_split
                    ORDER BY coverage_rank, hash(CAST(landmark_id AS VARCHAR) || '|{int(seed)}')
                ) AS split_rank
            FROM candidates
        )
        SELECT * EXCLUDE (split_rank)
        FROM ranked
        WHERE split_rank <= {int(max_per_split)}
    """)


def table_path(data_root: Path, table: str) -> Path:
    return required_file(data_root / SOURCE_TABLES[table], table)


def read_csv_sql(path: Path) -> str:
    return f"read_csv_auto('{sql_quote(path)}', header=true, all_varchar=true)"


def create_source_views(conn, data_root: Path) -> None:
    for table in SOURCE_TABLES:
        path = table_path(data_root, table)
        conn.execute(f"CREATE TEMP VIEW src_{table} AS SELECT * FROM {read_csv_sql(path)}")


def create_input_events(conn, data_root: Path, lookback_hours: int, max_events_per_source: int) -> None:
    create_source_views(conn, data_root)
    lookback = int(lookback_hours)
    max_events = int(max_events_per_source)

    conn.execute("""
        CREATE TEMP TABLE input_events_raw AS
        SELECT
            l.landmark_id,
            'landmark_context' AS event_source_table,
            'landmark:' || CAST(l.landmark_id AS VARCHAR) AS event_id,
            l.subject_id,
            l.hadm_id,
            l.stay_id,
            CAST(l.landmark_time AS TIMESTAMP) AS event_available_time,
            'landmark_time' AS event_original_time_column,
            'landmark_time' AS source_time_quality,
            json_object('landmark_type', l.landmark_type, 'source_table', l.source_table) AS event_payload_json,
            true AS included_in_prompt,
            0 AS source_rank
        FROM selected_landmarks l
    """)

    conn.execute("""
        INSERT INTO input_events_raw
        SELECT
            l.landmark_id,
            'admissions' AS event_source_table,
            'admission:' || CAST(a.hadm_id AS VARCHAR) AS event_id,
            l.subject_id,
            l.hadm_id,
            l.stay_id,
            TRY_CAST(a.admittime AS TIMESTAMP) AS event_available_time,
            'admittime' AS event_original_time_column,
            'admittime' AS source_time_quality,
            json_object(
                'admission_type', COALESCE(a.admission_type, ''),
                'admission_location', COALESCE(a.admission_location, ''),
                'insurance', COALESCE(a.insurance, ''),
                'race', COALESCE(a.race, '')
            ) AS event_payload_json,
            true AS included_in_prompt,
            0 AS source_rank
        FROM selected_landmarks l
        JOIN src_admissions a
          ON TRY_CAST(a.subject_id AS BIGINT) = TRY_CAST(l.subject_id AS BIGINT)
         AND TRY_CAST(a.hadm_id AS BIGINT) = TRY_CAST(l.hadm_id AS BIGINT)
        WHERE TRY_CAST(a.admittime AS TIMESTAMP) <= CAST(l.landmark_time AS TIMESTAMP)
    """)

    conn.execute("""
        INSERT INTO input_events_raw
        SELECT
            l.landmark_id,
            'patients' AS event_source_table,
            'patient:' || CAST(p.subject_id AS VARCHAR) AS event_id,
            l.subject_id,
            l.hadm_id,
            l.stay_id,
            CAST(l.landmark_time AS TIMESTAMP) AS event_available_time,
            'landmark_time' AS event_original_time_column,
            'current_context' AS source_time_quality,
            json_object('gender', COALESCE(p.gender, ''), 'anchor_age', COALESCE(p.anchor_age, '')) AS event_payload_json,
            true AS included_in_prompt,
            0 AS source_rank
        FROM selected_landmarks l
        JOIN src_patients p
          ON TRY_CAST(p.subject_id AS BIGINT) = TRY_CAST(l.subject_id AS BIGINT)
    """)

    # Timestamped structured event sources. Each source is rank-limited per
    # landmark so full runs remain bounded and prompt-visible provenance stays
    # inspectable.
    source_queries = [
        (
            "labevents",
            "COALESCE(TRY_CAST(e.storetime AS TIMESTAMP), TRY_CAST(e.charttime AS TIMESTAMP))",
            "CASE WHEN e.storetime IS NOT NULL AND e.storetime <> '' THEN 'storetime' ELSE 'charttime' END",
            "COALESCE(e.labevent_id, sha256(COALESCE(e.subject_id,'') || '|' || COALESCE(e.hadm_id,'') || '|' || COALESCE(e.itemid,'') || '|' || COALESCE(e.charttime,'')))",
            "json_object('itemid', COALESCE(e.itemid, ''), 'flag', COALESCE(e.flag, ''), 'valueuom', COALESCE(e.valueuom, ''), 'time_quality_note', CASE WHEN e.storetime IS NULL OR e.storetime = '' THEN 'charttime_fallback' ELSE 'storetime' END)",
            "storetime_or_charttime",
        ),
        (
            "poe",
            "TRY_CAST(e.ordertime AS TIMESTAMP)",
            "'ordertime'",
            "COALESCE(e.poe_id, sha256(COALESCE(e.subject_id,'') || '|' || COALESCE(e.hadm_id,'') || '|' || COALESCE(e.order_type,'') || '|' || COALESCE(e.ordertime,'')))",
            "json_object('order_type', COALESCE(e.order_type, ''), 'order_subtype', COALESCE(e.order_subtype, ''), 'transaction_type', COALESCE(e.transaction_type, ''))",
            "ordertime",
        ),
        (
            "prescriptions",
            "TRY_CAST(e.starttime AS TIMESTAMP)",
            "'starttime'",
            "COALESCE(e.pharmacy_id, e.poe_id, sha256(COALESCE(e.subject_id,'') || '|' || COALESCE(e.hadm_id,'') || '|' || COALESCE(e.drug,'') || '|' || COALESCE(e.starttime,'')))",
            "json_object('drug', COALESCE(e.drug, ''), 'drug_type', COALESCE(e.drug_type, ''), 'route', COALESCE(e.route, ''))",
            "starttime",
        ),
        (
            "pharmacy",
            "COALESCE(TRY_CAST(e.starttime AS TIMESTAMP), TRY_CAST(e.entertime AS TIMESTAMP), TRY_CAST(e.verifiedtime AS TIMESTAMP))",
            "CASE WHEN e.starttime IS NOT NULL AND e.starttime <> '' THEN 'starttime' WHEN e.entertime IS NOT NULL AND e.entertime <> '' THEN 'entertime' ELSE 'verifiedtime' END",
            "COALESCE(e.pharmacy_id, e.poe_id, sha256(COALESCE(e.subject_id,'') || '|' || COALESCE(e.hadm_id,'') || '|' || COALESCE(e.medication,'') || '|' || COALESCE(e.starttime,'') || '|' || COALESCE(e.entertime,'')))",
            "json_object('medication', COALESCE(e.medication, ''), 'route', COALESCE(e.route, ''))",
            "starttime_entertime_or_verifiedtime",
        ),
        (
            "transfers",
            "TRY_CAST(e.intime AS TIMESTAMP)",
            "'intime'",
            "COALESCE(e.transfer_id, sha256(COALESCE(e.subject_id,'') || '|' || COALESCE(e.hadm_id,'') || '|' || COALESCE(e.careunit,'') || '|' || COALESCE(e.intime,'')))",
            "json_object('eventtype', COALESCE(e.eventtype, ''), 'careunit', COALESCE(e.careunit, ''))",
            "intime",
        ),
        (
            "icustays",
            "TRY_CAST(e.intime AS TIMESTAMP)",
            "'intime'",
            "COALESCE(e.stay_id, sha256(COALESCE(e.subject_id,'') || '|' || COALESCE(e.hadm_id,'') || '|' || COALESCE(e.intime,'')))",
            "json_object('first_careunit', COALESCE(e.first_careunit, ''), 'last_careunit', COALESCE(e.last_careunit, ''), 'los', COALESCE(e.los, ''))",
            "intime",
        ),
    ]
    for table, event_time, quality, event_id, payload, original_col in source_queries:
        conn.execute(f"""
            INSERT INTO input_events_raw
            WITH candidates AS (
                SELECT
                    l.landmark_id,
                    '{table}' AS event_source_table,
                    '{table}:' || CAST({event_id} AS VARCHAR) AS event_id,
                    l.subject_id,
                    l.hadm_id,
                    l.stay_id,
                    {event_time} AS event_available_time,
                    '{original_col}' AS event_original_time_column,
                    {quality} AS source_time_quality,
                    {payload} AS event_payload_json,
                    true AS included_in_prompt,
                    row_number() OVER (PARTITION BY l.landmark_id ORDER BY {event_time} DESC, CAST({event_id} AS VARCHAR)) AS source_rank
                FROM selected_landmarks l
                JOIN src_{table} e
                  ON TRY_CAST(e.subject_id AS BIGINT) = TRY_CAST(l.subject_id AS BIGINT)
                 AND (
                    (l.hadm_id IS NOT NULL AND CAST(l.hadm_id AS VARCHAR) NOT IN ('', 'NULL') AND TRY_CAST(e.hadm_id AS BIGINT) = TRY_CAST(l.hadm_id AS BIGINT))
                    OR (l.hadm_id IS NULL OR CAST(l.hadm_id AS VARCHAR) IN ('', 'NULL'))
                 )
                WHERE {event_time} IS NOT NULL
                  AND {event_time} <= CAST(l.landmark_time AS TIMESTAMP)
                  AND {event_time} >= CAST(l.landmark_time AS TIMESTAMP) - INTERVAL '{lookback} hours'
                  AND NOT (
                    l.landmark_type LIKE 'pre_order_%'
                    AND l.source_table = '{table}'
                    AND TRY_CAST(l.trigger_event_time AS TIMESTAMP) IS NOT NULL
                    AND {event_time} >= TRY_CAST(l.trigger_event_time AS TIMESTAMP)
                  )
            )
            SELECT * FROM candidates WHERE source_rank <= {max_events}
        """)

    conn.execute("""
        CREATE TEMP TABLE input_events AS
        SELECT
            *,
            sha256(
                CAST(landmark_id AS VARCHAR) || '|' || event_source_table || '|' ||
                CAST(event_id AS VARCHAR) || '|' || CAST(event_available_time AS VARCHAR)
            ) AS provenance_hash
        FROM input_events_raw
        WHERE event_available_time IS NOT NULL
    """)


def create_labels(conn, label_version: str) -> None:
    """Create conservative first-pass labels from frozen landmark provenance.

    Full source-table label joins over 9.5M landmarks are expensive and can
    materialize very large intermediate event sets. The frozen landmark table
    already records timestamped source events used to create candidate decision
    points, including pre-order triggers. For v1 we therefore emit a leakage-safe
    conservative label layer from that provenance: a label is positive only when
    the landmark's own source/trigger event is strictly after the landmark and
    falls inside the label horizon. Richer all-future-event labels can be added
    later as a separate, tested label version.
    """
    label_version_sql = label_version.replace("'", "''")
    conn.execute("""
        CREATE TEMP TABLE label_specs AS
        SELECT * FROM (VALUES
            ('test_ordering', 'future_lab_result_6h', 6, 'labevents'),
            ('test_ordering', 'future_lab_result_24h', 24, 'labevents'),
            ('order_action', 'future_provider_order_6h', 6, 'poe'),
            ('order_action', 'future_provider_order_24h', 24, 'poe'),
            ('medication_action', 'future_medication_24h', 24, 'prescriptions|pharmacy'),
            ('care_transition', 'future_transfer_24h', 24, 'transfers'),
            ('icu_escalation', 'future_icu_admission_24h', 24, 'icustays')
        ) AS t(label_family, label_name, label_horizon_hours, label_source_table)
    """)
    conn.execute(f"""
        CREATE TEMP TABLE structured_labels AS
        WITH landmark_events AS (
            SELECT
                l.*,
                COALESCE(TRY_CAST(l.trigger_event_time AS TIMESTAMP), TRY_CAST(l.source_event_time AS TIMESTAMP)) AS label_candidate_time,
                CAST(l.source_table AS VARCHAR) AS label_candidate_source
            FROM selected_landmarks l
        ), labeled AS (
            SELECT
                l.*,
                s.label_family,
                s.label_name,
                s.label_horizon_hours,
                s.label_source_table,
                CASE
                    WHEN l.label_candidate_time IS NULL THEN false
                    WHEN l.label_candidate_time <= CAST(l.landmark_time AS TIMESTAMP) THEN false
                    WHEN l.label_candidate_time > CAST(l.landmark_time AS TIMESTAMP) + s.label_horizon_hours * INTERVAL '1 hour' THEN false
                    WHEN s.label_source_table = 'prescriptions|pharmacy' THEN l.label_candidate_source IN ('prescriptions', 'pharmacy')
                    ELSE l.label_candidate_source = s.label_source_table
                END AS is_positive
            FROM landmark_events l
            CROSS JOIN label_specs s
        )
        SELECT
            '{SCHEMA_VERSION}' AS schema_version,
            CAST(landmark_id AS VARCHAR) AS landmark_id,
            CAST(subject_id AS VARCHAR) AS subject_id,
            CAST(hadm_id AS VARCHAR) AS hadm_id,
            CAST(stay_id AS VARCHAR) AS stay_id,
            CAST(temporal_split AS VARCHAR) AS temporal_split,
            CAST(landmark_time AS TIMESTAMP) AS landmark_time,
            label_family,
            label_name,
            is_positive AS label_value,
            label_horizon_hours,
            CASE WHEN is_positive THEN label_candidate_time ELSE NULL END AS label_event_time_min,
            CASE WHEN is_positive THEN label_candidate_time ELSE NULL END AS label_event_time_max,
            label_source_table AS label_source_tables,
            CASE WHEN is_positive THEN 1 ELSE 0 END AS label_source_event_count,
            '{label_version_sql}' AS label_generation_version,
            CASE
                WHEN is_positive THEN label_candidate_source || ':' || sha256(CAST(landmark_id AS VARCHAR) || '|' || label_candidate_source || '|' || CAST(label_candidate_time AS VARCHAR))
                ELSE ''
            END AS label_event_ids
        FROM labeled
    """)

def create_examples_and_prompts(conn, prompt_template_version: str, source_freeze_manifest_sha: str, output_dir: Path, deterministic_sort: bool) -> None:
    prompt_version = prompt_template_version.replace("'", "''")
    freeze_sha = source_freeze_manifest_sha.replace("'", "''")
    conn.execute("""
        CREATE TEMP TABLE event_summary AS
        SELECT
            landmark_id,
            count(*) AS input_event_count,
            max(event_available_time) AS max_input_event_time,
            sum(CASE WHEN event_available_time > CAST(l.landmark_time AS TIMESTAMP) THEN 1 ELSE 0 END) AS future_event_count,
            string_agg(DISTINCT event_source_table, ', ' ORDER BY event_source_table) AS source_tables
        FROM input_events e
        JOIN selected_landmarks l USING (landmark_id)
        WHERE included_in_prompt = true
        GROUP BY landmark_id
    """)
    conn.execute(f"""
        CREATE TEMP TABLE benchmark_examples AS
        SELECT
            '{SCHEMA_VERSION}' AS schema_version,
            CAST(l.landmark_id AS VARCHAR) AS landmark_id,
            CAST(l.subject_id AS VARCHAR) AS subject_id,
            CAST(l.hadm_id AS VARCHAR) AS hadm_id,
            CAST(l.stay_id AS VARCHAR) AS stay_id,
            CAST(l.temporal_split AS VARCHAR) AS temporal_split,
            CAST(l.random_split AS VARCHAR) AS random_split,
            CAST(l.landmark_type AS VARCHAR) AS landmark_type,
            CAST(l.landmark_time AS TIMESTAMP) AS landmark_time,
            '{prompt_version}' AS prompt_template_version,
            json_object(
                'landmark_type', l.landmark_type,
                'input_event_count', COALESCE(s.input_event_count, 0),
                'source_tables', COALESCE(s.source_tables, '')
            ) AS state_summary_json,
            json_object('source', 'main_inpatient_core_landmarks.parquet', 'main_filter', '{MAIN_FILTER_TEXT}') AS retrieval_context_json,
            json_array('order_labs', 'order_medications', 'request_missing_information', 'monitor_safety', 'escalate_or_transfer') AS allowed_actions_json,
            json_object('label_version', 'structured_labels_v1', 'horizons_hours', json_array(6, 24)) AS label_availability_json,
            COALESCE(s.input_event_count, 0) AS input_event_count,
            s.max_input_event_time AS max_input_event_time,
            COALESCE(s.future_event_count, 0) = 0 AS future_event_exclusion_passed,
            '{freeze_sha}' AS source_freeze_manifest_sha256,
            CAST(l.is_evaluation_landmark AS BOOLEAN) AS is_evaluation_landmark,
            CAST(l.benchmark_stratum AS VARCHAR) AS benchmark_stratum
        FROM selected_landmarks l
        LEFT JOIN event_summary s USING (landmark_id)
    """)
    conn.execute(f"""
        CREATE TEMP TABLE rendered_prompts AS
        SELECT
            '{SCHEMA_VERSION}' AS schema_version,
            e.landmark_id,
            e.subject_id,
            e.hadm_id,
            e.stay_id,
            e.temporal_split,
            e.landmark_type,
            e.landmark_time,
            '{prompt_version}' AS prompt_template_version,
            'You are reviewing structured inpatient EHR state at the current landmark.\n'
            || 'Temporal split: ' || e.temporal_split || '\n'
            || 'Landmark type: ' || e.landmark_type || '\n'
            || 'Landmark time: ' || CAST(e.landmark_time AS VARCHAR) || '\n'
            || 'Prompt-visible input event count: ' || CAST(e.input_event_count AS VARCHAR) || '\n'
            || 'Visible source tables: ' || COALESCE((SELECT source_tables FROM event_summary s WHERE s.landmark_id = e.landmark_id), '') || '\n'
            || 'Task: recommend safe next information/action categories using only the current structured state.'
            AS prompt_text,
            json_object('input_event_count', e.input_event_count, 'max_input_event_time', CAST(e.max_input_event_time AS VARCHAR)) AS prompt_provenance_json
        FROM benchmark_examples e
    """)

    out = sql_quote(output_dir)
    examples_query = "SELECT * FROM benchmark_examples"
    events_query = "SELECT * FROM input_events"
    labels_query = "SELECT * FROM structured_labels"
    prompts_query = "SELECT * FROM rendered_prompts"
    if deterministic_sort:
        examples_query += " ORDER BY landmark_id"
        events_query += " ORDER BY landmark_id, event_available_time, event_source_table, event_id"
        labels_query += " ORDER BY landmark_id, label_family, label_name"
        prompts_query += " ORDER BY landmark_id"
    conn.execute(f"COPY ({examples_query}) TO '{out}/benchmark_examples.parquet' (FORMAT PARQUET)")
    conn.execute(f"COPY ({events_query}) TO '{out}/benchmark_input_events.parquet' (FORMAT PARQUET)")
    conn.execute(f"COPY ({labels_query}) TO '{out}/structured_labels_v1.parquet' (FORMAT PARQUET)")
    conn.execute(f"COPY ({prompts_query}) TO '{out}/rendered_prompts.parquet' (FORMAT PARQUET)")


def create_gold_subset(conn, output_dir: Path, seed: int) -> dict:
    # Deterministic small starter subsets from validation/test examples. These
    # are sampling manifests, not adjudicated expert labels.
    validation_path = output_dir / "gold_subset_landmarks.csv"
    admissions_path = output_dir / "gold_subset_admissions.csv"
    conn.execute(f"""
        COPY (
            WITH ranked AS (
                SELECT *, row_number() OVER (
                    PARTITION BY temporal_split, landmark_type
                    ORDER BY hash(CAST(landmark_id AS VARCHAR) || '|gold|{int(seed)}')
                ) AS rn
                FROM benchmark_examples
                WHERE temporal_split IN ('validation', 'test')
            )
            SELECT landmark_id, subject_id, hadm_id, stay_id, temporal_split, landmark_type, CAST(landmark_time AS VARCHAR) AS landmark_time
            FROM ranked
            WHERE rn <= 5
            ORDER BY temporal_split, subject_id, hadm_id, landmark_time
        ) TO '{sql_quote(validation_path)}' (HEADER, DELIMITER ',')
    """)
    conn.execute(f"""
        COPY (
            SELECT temporal_split, subject_id, hadm_id, count(*) AS selected_landmarks
            FROM read_csv_auto('{sql_quote(validation_path)}', header=true, all_varchar=true)
            GROUP BY temporal_split, subject_id, hadm_id
            ORDER BY temporal_split, subject_id, hadm_id
        ) TO '{sql_quote(admissions_path)}' (HEADER, DELIMITER ',')
    """)
    counts = conn.execute(f"SELECT temporal_split, count(*) FROM read_csv_auto('{sql_quote(validation_path)}', header=true, all_varchar=true) GROUP BY temporal_split ORDER BY temporal_split").fetchall()
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "source": "benchmark_examples.parquet",
        "random_seed": seed,
        "sampling_date": utc_now(),
        "split_source": "validation_pilot_and_test_gold_candidates",
        "landmark_counts_by_split": dict(counts),
        "adjudication_status": "not_adjudicated",
        "rubric_version": "not_assigned",
        "phi_deidentification_note": "Uses MIMIC deidentified identifiers/times; no notes or external PHI included.",
    }
    write_json(output_dir / "gold_sampling_manifest.json", manifest)
    return manifest


def write_human_examples(conn, output_dir: Path, limit: int = 12) -> None:
    rows = conn.execute(f"""
        SELECT landmark_id, temporal_split, landmark_type, landmark_time, input_event_count
        FROM benchmark_examples
        ORDER BY temporal_split, landmark_type, landmark_id
        LIMIT {int(limit)}
    """).fetchall()
    lines = ["# benchmark_inputs_v1 Smoke Examples", "", "Human-inspectable sample of generated examples.", ""]
    for landmark_id, split, ltype, ltime, count in rows:
        lines.extend([
            f"## `{landmark_id}`",
            "",
            f"- split: `{split}`",
            f"- landmark_type: `{ltype}`",
            f"- landmark_time: `{ltime}`",
            f"- prompt-visible input_event_count: `{count}`",
            "",
        ])
        events = conn.execute("""
            SELECT event_source_table, event_id, event_available_time, source_time_quality
            FROM input_events
            WHERE landmark_id = ?
            ORDER BY event_available_time DESC, event_source_table
            LIMIT 8
        """, [landmark_id]).fetchall()
        lines.append("| source | event_id | available_time | time_quality |")
        lines.append("| --- | --- | --- | --- |")
        for source, event_id, etime, quality in events:
            lines.append(f"| `{source}` | `{event_id}` | `{etime}` | `{quality}` |")
        lines.append("")
    (output_dir / "human_readable_examples.md").write_text("\n".join(lines))


def build_audit(conn, split_root: Path, output_dir: Path, checksum_status: dict, expected_main_rows: Optional[int]) -> dict:
    checked_landmarks = conn.execute("SELECT count(*) FROM benchmark_examples").fetchone()[0]
    input_event_count = conn.execute("SELECT count(*) FROM input_events").fetchone()[0]
    label_count = conn.execute("SELECT count(*) FROM structured_labels").fetchone()[0]
    prompt_count = conn.execute("SELECT count(*) FROM rendered_prompts").fetchone()[0]
    main_source_count = conn.execute("SELECT count(*) FROM source_landmarks").fetchone()[0]
    bad_filter_rows = conn.execute("""
        SELECT count(*) FROM benchmark_examples
        WHERE is_evaluation_landmark IS DISTINCT FROM true OR benchmark_stratum <> 'inpatient_core'
    """).fetchone()[0]
    input_event_max_time_violations = conn.execute("""
        SELECT count(*)
        FROM benchmark_examples
        WHERE max_input_event_time IS NOT NULL AND max_input_event_time > landmark_time
    """).fetchone()[0]
    pre_order_trigger_leakage_violations = conn.execute("""
        SELECT count(*)
        FROM input_events e
        JOIN selected_landmarks l USING (landmark_id)
        WHERE l.landmark_type LIKE 'pre_order_%'
          AND e.event_source_table = l.source_table
          AND TRY_CAST(l.trigger_event_time AS TIMESTAMP) IS NOT NULL
          AND e.event_available_time >= TRY_CAST(l.trigger_event_time AS TIMESTAMP)
    """).fetchone()[0]
    label_input_overlap_violations = conn.execute("""
        SELECT count(*)
        FROM structured_labels labels
        JOIN input_events inputs USING (landmark_id)
        WHERE labels.label_value = true
          AND ('|' || labels.label_event_ids || '|') LIKE '%|' || inputs.event_id || '|%'
          AND labels.label_event_time_min > labels.landmark_time
    """).fetchone()[0]
    billing_code_prompt_visibility_violations = conn.execute("""
        SELECT count(*)
        FROM input_events
        WHERE event_source_table IN ('diagnoses_icd', 'procedures_icd') AND included_in_prompt = true
    """).fetchone()[0]
    outcome_input_leakage_violations = conn.execute("""
        SELECT count(*)
        FROM input_events
        WHERE regexp_matches(lower(event_payload_json), '"dod"|deathtime|hospital_expire_flag|discharge_location|discharge disposition|mortality')
    """).fetchone()[0]
    split_inheritance_violations = conn.execute("""
        SELECT count(*)
        FROM benchmark_examples
        WHERE temporal_split NOT IN ('train', 'validation', 'test')
           OR is_evaluation_landmark IS DISTINCT FROM true
           OR benchmark_stratum <> 'inpatient_core'
    """).fetchone()[0]
    forbidden_pattern = "|".join(re.escape(token) for token in FORBIDDEN_PROMPT_TOKENS).replace("'", "''")
    prompt_render_forbidden_token_violations = conn.execute(f"""
        SELECT count(*)
        FROM rendered_prompts
        WHERE regexp_matches(lower(prompt_text), '{forbidden_pattern}')
    """).fetchone()[0]
    charttime_fallback_input_count = conn.execute("""
        SELECT count(*) FROM input_events WHERE source_time_quality = 'charttime'
    """).fetchone()[0]
    prompt_future_timestamp_violations = conn.execute("""
        SELECT count(*)
        FROM rendered_prompts p
        JOIN benchmark_examples e USING (landmark_id)
        WHERE regexp_matches(prompt_text, '[0-9]{4}-[0-9]{2}-[0-9]{2}')
          AND CAST(regexp_extract(prompt_text, 'Landmark time: ([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9:]+)', 1) AS TIMESTAMP) > e.landmark_time
    """).fetchone()[0]
    label_value_true = conn.execute("SELECT count(*) FROM structured_labels WHERE label_value = true").fetchone()[0]
    split_counts = dict(conn.execute("SELECT temporal_split, count(*) FROM benchmark_examples GROUP BY temporal_split ORDER BY temporal_split").fetchall())
    landmark_type_counts = dict(conn.execute("SELECT landmark_type, count(*) FROM benchmark_examples GROUP BY landmark_type ORDER BY landmark_type").fetchall())
    icu_non_icu = dict(conn.execute("""
        SELECT CASE WHEN stay_id IS NULL OR CAST(stay_id AS VARCHAR) IN ('', 'NULL') THEN 'non_icu' ELSE 'icu' END AS bucket, count(*)
        FROM benchmark_examples
        GROUP BY bucket
        ORDER BY bucket
    """).fetchall())
    source_counts = dict(conn.execute("SELECT event_source_table, count(*) FROM input_events GROUP BY event_source_table ORDER BY event_source_table").fetchall())
    expected_ok = True
    if expected_main_rows is not None and main_source_count != expected_main_rows:
        expected_ok = False
    checks = {
        "input_event_max_time_violations": input_event_max_time_violations,
        "pre_order_trigger_leakage_violations": pre_order_trigger_leakage_violations,
        "label_input_overlap_violations": label_input_overlap_violations,
        "billing_code_prompt_visibility_violations": billing_code_prompt_visibility_violations,
        "outcome_input_leakage_violations": outcome_input_leakage_violations,
        "split_inheritance_violations": split_inheritance_violations,
        "prompt_render_forbidden_token_violations": prompt_render_forbidden_token_violations,
        "prompt_future_timestamp_violations": prompt_future_timestamp_violations,
        "bad_main_filter_rows": bad_filter_rows,
    }
    all_passed = all(v == 0 for v in checks.values()) and expected_ok and checksum_status.get("status") in {"verified", "verified_from_log"}
    audit = {
        "schema_version": SCHEMA_VERSION,
        "generated_at": DETERMINISTIC_ARTIFACT_TIMESTAMP,
        "split_root": str(split_root),
        "main_benchmark_filter": MAIN_FILTER_TEXT,
        "checked_landmarks": checked_landmarks,
        "main_source_landmarks": main_source_count,
        "expected_main_source_landmarks": expected_main_rows,
        "expected_main_source_landmarks_ok": expected_ok,
        "input_event_count": input_event_count,
        "structured_label_rows": label_count,
        "positive_label_rows": label_value_true,
        "rendered_prompt_count": prompt_count,
        "charttime_fallback_input_count": charttime_fallback_input_count,
        "split_counts": split_counts,
        "landmark_type_counts": landmark_type_counts,
        "icu_non_icu_counts": icu_non_icu,
        "input_event_source_counts": source_counts,
        "checksum_validation": checksum_status,
        **checks,
        "all_passed": all_passed,
    }
    write_json(output_dir / "future_event_exclusion_audit.json", audit)
    return audit


def validate_freeze(conn, args: argparse.Namespace, project_root: Path) -> Tuple[dict, dict, Path, int]:
    split_root = Path(args.split_root or args.freeze_dir).resolve()
    required_file(split_root, "split root")
    freeze_manifest_path = required_file(split_root / "split_freeze_manifest.json", "split_freeze_manifest.json")
    run_manifest_path = required_file(split_root / "run_manifest.json", "split run_manifest.json")
    audit_path = required_file(split_root / "split_audit_metrics.json", "split_audit_metrics.json")
    main_parquet = required_file(split_root / "main_inpatient_core_landmarks.parquet", "main_inpatient_core_landmarks.parquet")
    checksum_file = required_file(split_root / "SHA256SUMS.freeze.txt", "SHA256SUMS.freeze.txt")

    freeze_manifest = read_json(freeze_manifest_path)
    run_manifest = read_json(run_manifest_path)
    split_audit = read_json(audit_path)
    split_schema = freeze_manifest.get("split_schema_version") or run_manifest.get("schema_version") or split_audit.get("schema_version")
    if split_schema != REQUIRED_SPLIT_SCHEMA_VERSION:
        fail(f"Frozen split schema mismatch: expected {REQUIRED_SPLIT_SCHEMA_VERSION}, observed {split_schema}")
    policy = freeze_manifest.get("evaluation_window_policy") or run_manifest.get("evaluation_window_policy") or split_audit.get("evaluation_window_policy")
    if policy != REQUIRED_EVALUATION_WINDOW_POLICY:
        fail(f"Frozen split evaluation_window_policy mismatch: expected {REQUIRED_EVALUATION_WINDOW_POLICY}, observed {policy}")
    if freeze_manifest.get("main_benchmark_filter") != MAIN_FILTER_TEXT:
        fail(f"Frozen main benchmark filter mismatch: {freeze_manifest.get('main_benchmark_filter')}")

    checksum_status = verify_checksums(checksum_file, project_root, split_root, args.checksum_mode)
    if checksum_status.get("status") not in {"verified", "verified_from_log"}:
        fail(f"Freeze checksum validation failed: {checksum_status}")

    main_count = conn.execute(f"SELECT count(*) FROM read_parquet('{sql_quote(main_parquet)}')").fetchone()[0]
    bad_filter = conn.execute(f"""
        SELECT count(*)
        FROM read_parquet('{sql_quote(main_parquet)}')
        WHERE NOT ({MAIN_FILTER_SQL})
    """).fetchone()[0]
    expected_main = int(freeze_manifest.get("counts", {}).get("main_inpatient_core_landmarks") or EXPECTED_FULL_MAIN_ROWS)
    if main_count != expected_main:
        fail(f"Main inpatient-core row count mismatch: expected {expected_main}, observed {main_count}")
    if bad_filter != 0:
        fail(f"main_inpatient_core_landmarks.parquet has {bad_filter} rows outside the main filter")

    validation = {
        "split_schema_version": split_schema,
        "evaluation_window_policy": policy,
        "checksum_status": checksum_status,
        "main_inpatient_core_landmarks_exists": True,
        "main_inpatient_core_landmarks_row_count": main_count,
        "main_inpatient_core_bad_filter_rows": bad_filter,
        "validated_at": utc_now(),
    }
    return validation, freeze_manifest, main_parquet, expected_main


def write_manifest(args: argparse.Namespace, output_dir: Path, split_validation: dict, freeze_manifest: dict, audit: dict, duckdb_version: str, elapsed: float) -> None:
    source_counts = {}
    data_root = Path(args.data_root).resolve()
    for table, rel in SOURCE_TABLES.items():
        source_counts[table] = {"path": rel, "exists": (data_root / rel).exists()}
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "generated_at": DETERMINISTIC_ARTIFACT_TIMESTAMP,
        "cli_args": [a if not str(a).startswith(str(data_root)) else "<DATA_ROOT>" for a in sys.argv[1:]],
        "data_root_display": data_root.name or "REDACTED",
        "split_root": str(Path(args.split_root or args.freeze_dir).resolve()),
        "output_dir": str(output_dir),
        "random_seed": args.random_seed,
        "prompt_template_version": args.prompt_template_version,
        "label_version": args.label_version,
        "lookback_hours": args.lookback_hours,
        "max_events_per_landmark_source": args.max_events_per_landmark_source,
        "max_examples_per_split": args.max_examples_per_split,
        "main_benchmark_filter": MAIN_FILTER_TEXT,
        "split_validation": split_validation,
        "source_freeze_manifest_sha256": freeze_manifest_sha(Path(args.split_root or args.freeze_dir).resolve()),
        "freeze_checksum_file": str(Path(args.split_root or args.freeze_dir).resolve() / "SHA256SUMS.freeze.txt"),
        "frozen_counts": freeze_manifest.get("counts", {}),
        "output_counts": {
            "benchmark_examples": audit["checked_landmarks"],
            "benchmark_input_events": audit["input_event_count"],
            "structured_labels": audit["structured_label_rows"],
            "rendered_prompts": audit["rendered_prompt_count"],
        },
        "source_table_presence": source_counts,
        "duckdb_version": duckdb_version,
        "python_version": platform.python_version(),
        "runtime_summary": {"elapsed_seconds": round(elapsed, 3)},
        "future_event_exclusion_all_passed": audit["all_passed"],
    }
    write_json(output_dir / "benchmark_inputs_manifest.json", manifest)



def merge_counter_dicts(items: Iterable[dict]) -> dict:
    out: Dict[str, int] = {}
    for item in items:
        for key, value in (item or {}).items():
            out[str(key)] = out.get(str(key), 0) + int(value)
    return dict(sorted(out.items()))


def aggregate_part_audits(part_audits: Sequence[dict], split_root: Path, output_dir: Path, checksum_status: dict, expected_main_rows: int) -> dict:
    violation_keys = [
        "input_event_max_time_violations",
        "pre_order_trigger_leakage_violations",
        "label_input_overlap_violations",
        "billing_code_prompt_visibility_violations",
        "outcome_input_leakage_violations",
        "split_inheritance_violations",
        "prompt_render_forbidden_token_violations",
        "prompt_future_timestamp_violations",
        "bad_main_filter_rows",
    ]
    checks = {key: sum(int(a.get(key, 0)) for a in part_audits) for key in violation_keys}
    main_source = sum(int(a.get("main_source_landmarks", 0)) for a in part_audits)
    checked = sum(int(a.get("checked_landmarks", 0)) for a in part_audits)
    expected_ok = main_source == int(expected_main_rows) == checked
    all_passed = all(v == 0 for v in checks.values()) and expected_ok and checksum_status.get("status") in {"verified", "verified_from_log"}
    audit = {
        "schema_version": SCHEMA_VERSION,
        "generated_at": utc_now(),
        "split_root": str(split_root),
        "main_benchmark_filter": MAIN_FILTER_TEXT,
        "checked_landmarks": checked,
        "main_source_landmarks": main_source,
        "expected_main_source_landmarks": int(expected_main_rows),
        "expected_main_source_landmarks_ok": expected_ok,
        "input_event_count": sum(int(a.get("input_event_count", 0)) for a in part_audits),
        "structured_label_rows": sum(int(a.get("structured_label_rows", 0)) for a in part_audits),
        "positive_label_rows": sum(int(a.get("positive_label_rows", 0)) for a in part_audits),
        "rendered_prompt_count": sum(int(a.get("rendered_prompt_count", 0)) for a in part_audits),
        "charttime_fallback_input_count": sum(int(a.get("charttime_fallback_input_count", 0)) for a in part_audits),
        "split_counts": merge_counter_dicts(a.get("split_counts", {}) for a in part_audits),
        "landmark_type_counts": merge_counter_dicts(a.get("landmark_type_counts", {}) for a in part_audits),
        "icu_non_icu_counts": merge_counter_dicts(a.get("icu_non_icu_counts", {}) for a in part_audits),
        "input_event_source_counts": merge_counter_dicts(a.get("input_event_source_counts", {}) for a in part_audits),
        "checksum_validation": checksum_status,
        "partitioned_full_output": True,
        "part_audit_count": len(part_audits),
        **checks,
        "all_passed": all_passed,
    }
    write_json(output_dir / "future_event_exclusion_audit.json", audit)
    return audit


def move_chunk_artifacts(chunk_dir: Path, output_dir: Path, part_name: str) -> None:
    for artifact in ["benchmark_examples.parquet", "benchmark_input_events.parquet", "structured_labels_v1.parquet", "rendered_prompts.parquet"]:
        dest_dir = output_dir / artifact
        dest_dir.mkdir(parents=True, exist_ok=True)
        shutil.move(str(chunk_dir / artifact), str(dest_dir / f"{part_name}.parquet"))


def write_gold_subset_from_outputs(output_dir: Path, seed: int) -> dict:
    conn, _ = connect_duckdb()
    examples_glob = sql_quote(output_dir / "benchmark_examples.parquet" / "*.parquet")
    landmarks_path = output_dir / "gold_subset_landmarks.csv"
    admissions_path = output_dir / "gold_subset_admissions.csv"
    conn.execute(f"""
        COPY (
            WITH ranked AS (
                SELECT *, row_number() OVER (
                    PARTITION BY temporal_split, landmark_type
                    ORDER BY hash(CAST(landmark_id AS VARCHAR) || '|gold|{int(seed)}')
                ) AS rn
                FROM read_parquet('{examples_glob}')
                WHERE temporal_split IN ('validation', 'test')
            )
            SELECT landmark_id, subject_id, hadm_id, stay_id, temporal_split, landmark_type, CAST(landmark_time AS VARCHAR) AS landmark_time
            FROM ranked
            WHERE rn <= 5
            ORDER BY temporal_split, subject_id, hadm_id, landmark_time
        ) TO '{sql_quote(landmarks_path)}' (HEADER, DELIMITER ',')
    """)
    conn.execute(f"""
        COPY (
            SELECT temporal_split, subject_id, hadm_id, count(*) AS selected_landmarks
            FROM read_csv_auto('{sql_quote(landmarks_path)}', header=true, all_varchar=true)
            GROUP BY temporal_split, subject_id, hadm_id
            ORDER BY temporal_split, subject_id, hadm_id
        ) TO '{sql_quote(admissions_path)}' (HEADER, DELIMITER ',')
    """)
    counts = dict(conn.execute(f"SELECT temporal_split, count(*) FROM read_csv_auto('{sql_quote(landmarks_path)}', header=true, all_varchar=true) GROUP BY temporal_split ORDER BY temporal_split").fetchall())
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "source": "partitioned benchmark_examples.parquet",
        "random_seed": seed,
        "sampling_date": utc_now(),
        "split_source": "validation_pilot_and_test_gold_candidates",
        "landmark_counts_by_split": counts,
        "adjudication_status": "not_adjudicated",
        "rubric_version": "not_assigned",
        "phi_deidentification_note": "Uses MIMIC deidentified identifiers/times; no notes or external PHI included.",
    }
    write_json(output_dir / "gold_sampling_manifest.json", manifest)
    conn.close()
    return manifest


def write_human_examples_from_outputs(output_dir: Path, limit: int = 12) -> None:
    conn, _ = connect_duckdb()
    examples_glob = sql_quote(output_dir / "benchmark_examples.parquet" / "*.parquet")
    events_glob = sql_quote(output_dir / "benchmark_input_events.parquet" / "*.parquet")
    rows = conn.execute(f"""
        SELECT landmark_id, temporal_split, landmark_type, landmark_time, input_event_count
        FROM read_parquet('{examples_glob}')
        ORDER BY temporal_split, landmark_type, landmark_id
        LIMIT {int(limit)}
    """).fetchall()
    lines = ["# benchmark_inputs_v1 Full Examples", "", "Human-inspectable sample of generated full-output examples.", ""]
    for landmark_id, split, ltype, ltime, count in rows:
        lines.extend([f"## `{landmark_id}`", "", f"- split: `{split}`", f"- landmark_type: `{ltype}`", f"- landmark_time: `{ltime}`", f"- prompt-visible input_event_count: `{count}`", ""])
        events = conn.execute(f"""
            SELECT event_source_table, event_id, event_available_time, source_time_quality
            FROM read_parquet('{events_glob}')
            WHERE landmark_id = ?
            ORDER BY event_available_time DESC, event_source_table
            LIMIT 8
        """, [landmark_id]).fetchall()
        lines.append("| source | event_id | available_time | time_quality |")
        lines.append("| --- | --- | --- | --- |")
        for source, event_id, etime, quality in events:
            lines.append(f"| `{source}` | `{event_id}` | `{etime}` | `{quality}` |")
        lines.append("")
    (output_dir / "human_readable_examples.md").write_text("\n".join(lines))
    conn.close()


def run_full_chunked(args: argparse.Namespace, split_validation: dict, freeze_manifest: dict, main_parquet: Path, expected_main: int, duckdb_version: str, start: float) -> None:
    split_root = Path(args.split_root or args.freeze_dir).resolve()
    output_dir = Path(args.output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    write_json(output_dir / "frozen_package_validation.json", split_validation)
    for artifact in ["benchmark_examples.parquet", "benchmark_input_events.parquet", "structured_labels_v1.parquet", "rendered_prompts.parquet"]:
        path = output_dir / artifact
        if path.exists():
            shutil.rmtree(path) if path.is_dir() else path.unlink()
        path.mkdir(parents=True, exist_ok=True)
    part_audits = []
    chunk_audit_dir = output_dir / "part_audits"
    chunk_audit_dir.mkdir(parents=True, exist_ok=True)
    for split in ["train", "validation", "test"]:
        log(f"full chunk start: temporal_split={split}")
        chunk_dir = output_dir / "_chunk_work" / split
        if chunk_dir.exists():
            shutil.rmtree(chunk_dir)
        chunk_dir.mkdir(parents=True, exist_ok=True)
        conn, _ = connect_duckdb()
        main = sql_quote(main_parquet)
        conn.execute(f"""
            CREATE TEMP TABLE source_landmarks AS
            SELECT *
            FROM read_parquet('{main}')
            WHERE {MAIN_FILTER_SQL} AND temporal_split = '{split}'
        """)
        conn.execute("CREATE TEMP TABLE selected_landmarks AS SELECT * FROM source_landmarks")
        selected = conn.execute("SELECT count(*) FROM selected_landmarks").fetchone()[0]
        log(f"full chunk selected landmarks: {split}={selected}")
        create_input_events(conn, Path(args.data_root).resolve(), args.lookback_hours, args.max_events_per_landmark_source)
        create_labels(conn, args.label_version)
        create_examples_and_prompts(conn, args.prompt_template_version, freeze_manifest_sha(split_root), chunk_dir, deterministic_sort=False)
        audit = build_audit(conn, split_root, chunk_dir, split_validation["checksum_status"], None)
        write_json(chunk_audit_dir / f"{split}.json", audit)
        part_audits.append(audit)
        move_chunk_artifacts(chunk_dir, output_dir, split)
        conn.close()
        shutil.rmtree(output_dir / "_chunk_work", ignore_errors=True)
        shutil.rmtree(Path.cwd() / ".tmp", ignore_errors=True)
        log(f"full chunk complete: temporal_split={split}")
    audit = aggregate_part_audits(part_audits, split_root, output_dir, split_validation["checksum_status"], expected_main)
    write_gold_subset_from_outputs(output_dir, args.random_seed)
    write_human_examples_from_outputs(output_dir)
    write_manifest(args, output_dir, split_validation, freeze_manifest, audit, duckdb_version, time.time() - start)
    if not audit["all_passed"]:
        fail(f"future_event_exclusion_audit all_passed=false; see {output_dir / 'future_event_exclusion_audit.json'}")
    log(f"completed partitioned full output successfully: {output_dir}")

def make_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", required=True, help="MIMIC-IV root containing hosp/ and icu/.")
    parser.add_argument("--split-root", help="Frozen split package root.")
    parser.add_argument("--freeze-dir", help="Alias for --split-root.")
    parser.add_argument("--output-dir", required=True, help="Output directory for benchmark_inputs_v1 artifacts.")
    parser.add_argument("--random-seed", type=int, default=42)
    parser.add_argument("--max-examples-per-split", type=int, default=None, help="Smoke/dev cap per temporal split. Omit for full generation.")
    parser.add_argument("--lookback-hours", type=int, default=48)
    parser.add_argument("--max-events-per-landmark-source", type=int, default=20)
    parser.add_argument("--prompt-template-version", default="v1")
    parser.add_argument("--label-version", default="structured_labels_v1")
    parser.add_argument("--checksum-mode", choices=["auto", "full", "log", "skip"], default="auto", help="auto uses existing freeze verification log when available, else full hashing; skip is for local debugging only and fails acceptance.")
    return parser


def run(args: argparse.Namespace) -> None:
    if not args.split_root and not args.freeze_dir:
        fail("Provide --split-root or --freeze-dir")
    start = time.time()
    project_root = Path.cwd().resolve()
    data_root = Path(args.data_root).resolve()
    output_dir = Path(args.output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    conn, duckdb_version = connect_duckdb()
    log("validating frozen split package")
    split_validation, freeze_manifest, main_parquet, expected_main = validate_freeze(conn, args, project_root)
    if args.max_examples_per_split is None:
        conn.close()
        run_full_chunked(args, split_validation, freeze_manifest, main_parquet, expected_main, duckdb_version, start)
        return
    write_json(output_dir / "frozen_package_validation.json", split_validation)

    log("selecting landmarks")
    setup_selected_landmarks(conn, main_parquet, args.max_examples_per_split, args.random_seed)
    selected_count = conn.execute("SELECT count(*) FROM selected_landmarks").fetchone()[0]
    log(f"selected landmarks: {selected_count}")

    log("building input events")
    create_input_events(conn, data_root, args.lookback_hours, args.max_events_per_landmark_source)
    log("building structured labels")
    create_labels(conn, args.label_version)
    log("writing examples, input events, labels, and prompts")
    create_examples_and_prompts(conn, args.prompt_template_version, freeze_manifest_sha(Path(args.split_root or args.freeze_dir).resolve()), output_dir, deterministic_sort=args.max_examples_per_split is not None)
    log("writing gold subset starter files")
    create_gold_subset(conn, output_dir, args.random_seed)
    log("writing human-readable examples")
    write_human_examples(conn, output_dir)
    expected_for_audit = expected_main if args.max_examples_per_split is None else None
    audit = build_audit(conn, Path(args.split_root or args.freeze_dir).resolve(), output_dir, split_validation["checksum_status"], expected_for_audit)
    write_manifest(args, output_dir, split_validation, freeze_manifest, audit, duckdb_version, time.time() - start)
    if not audit["all_passed"]:
        fail(f"future_event_exclusion_audit all_passed=false; see {output_dir / 'future_event_exclusion_audit.json'}")
    log(f"completed successfully: {output_dir}")


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = make_parser()
    args = parser.parse_args(argv)
    run(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
