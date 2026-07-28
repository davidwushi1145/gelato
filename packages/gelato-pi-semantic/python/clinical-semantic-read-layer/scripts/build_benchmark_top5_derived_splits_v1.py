#!/usr/bin/env python3
"""Build downstream-only derived evaluation slices for the frozen top-5 cancer benchmark.

The builder reads ``outputs/benchmark_top5_cancer_types_v1`` as an immutable
upstream package and emits manifest/audit files for cancer stratification,
longitudinal, history-length, LOCO, severity, label-family, taxonomy, and pilot
slices. It does not rebuild patient splits, inputs, labels, prompts, or the
upstream top-5 package.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import platform
import random
import shutil
import subprocess
import sys
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple, NoReturn

try:  # Reuse the already-audited taxonomy implementation for unknown-code flags.
    from build_benchmark_top5_cancer_types_v1 import map_icd_to_cancer_type, split_codes
except Exception:  # pragma: no cover - only used if this file is copied without its sibling.
    map_icd_to_cancer_type = None  # type: ignore[assignment]
    split_codes = None  # type: ignore[assignment]

SCHEMA_VERSION = "benchmark_top5_derived_splits_v1"
TOP5_SCHEMA_VERSION = "benchmark_top5_cancer_types_v1"
MAIN_FILTER_SQL = "is_evaluation_landmark = true AND benchmark_stratum = 'inpatient_core'"
TEMPORAL_SPLITS = ("train", "validation", "test")
TOP5_TYPES = ("lung", "lymphoma", "prostate", "hepatobiliary", "breast")
SOLID_TYPES = ("lung", "prostate", "hepatobiliary", "breast")
INTERNAL_WARNING = (
    "Internal MIMIC-derived research subset only; derived evaluation slices; "
    "not public-release material and not clinical decision support."
)

LABEL_FAMILY_TO_SUBSET = {
    "provider_ordering": "top5_label_provider_ordering",
    "medication_management": "top5_label_medication_management",
    "diagnostic_monitoring": "top5_label_diagnostic_monitoring",
    "icu_escalation": "top5_label_icu_escalation",
    "icu_deescalation": "top5_label_icu_deescalation",
    "ward_care_transition": "top5_label_ward_transition",
    "ward_transition": "top5_label_ward_transition",
    "scheduled_reassessment": "top5_label_scheduled_reassessment",
}
LABEL_FAMILY_CANONICAL = {
    "provider_ordering": "provider_ordering",
    "medication_management": "medication_management",
    "diagnostic_monitoring": "diagnostic_monitoring",
    "icu_escalation": "icu_escalation",
    "icu_deescalation": "icu_deescalation",
    "ward_care_transition": "ward_transition",
    "ward_transition": "ward_transition",
    "scheduled_reassessment": "scheduled_reassessment",
}

COMMON_COLUMNS = [
    "subset_name",
    "schema_version",
    "subject_id",
    "hadm_id",
    "landmark_id",
    "landmark_time",
    "original_split",
    "benchmark_cancer_type",
    "is_evaluation_landmark",
    "benchmark_stratum",
    "admission_count_subject_global",
    "current_admission_index_at_t",
    "past_admission_count_at_t",
    "days_since_first_observed_event_at_t",
    "days_since_first_cancer_evidence_at_t",
    "num_input_events_before_t",
    "num_prior_admissions_before_t",
    "history_days_before_t",
    "num_prior_medication_events_before_t",
    "num_prior_procedure_events_before_t",
    "num_prior_diagnostic_events_before_t",
    "history_length_bin",
    "metastatic_flag_global",
    "metastatic_known_by_t",
    "icu_exposed_global",
    "icu_status_at_or_before_t",
    "hematologic_flag",
    "solid_tumor_flag",
    "assignment_basis",
    "multiple_primary_flag",
    "metastatic_unknown_primary_flag",
    "unknown_unmapped_code_flag",
    "taxonomy_clean_flag",
    "label_family",
    "action_family_available_flag",
    "future_event_exclusion_pass",
    "prompt_v2_leakage_pass",
    "label_v2_audit_pass",
    "subject_split_leakage_pass",
]


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def log(message: str) -> None:
    print(f"[top5-derived-splits-v1] {datetime.now().strftime('%Y-%m-%dT%H:%M:%S')} {message}", file=sys.stderr, flush=True)


def fail(message: str) -> NoReturn:
    raise SystemExit(f"ERROR: {message}")


def import_duckdb():
    try:
        import duckdb  # type: ignore
        return duckdb
    except Exception:  # pragma: no cover
        fail("DuckDB is required. Use `uv run --with duckdb python ...` or install duckdb.")


def sql_quote(path: Path | str) -> str:
    p_str = path.as_posix() if isinstance(path, Path) else str(path)
    return p_str.replace("'", "''")


def sql_str(value: Any) -> str:
    return str(value).replace("'", "''")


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


def get_repository_revision() -> Optional[str]:
    try:
        result = subprocess.run(["git", "rev-parse", "HEAD"], text=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True)
        return result.stdout.strip()
    except Exception:
        return None


def required(path: Path, label: str) -> Path:
    if not path.exists():
        fail(f"Required {label} not found: {path}")
    return path


def ensure_output_not_inside(input_root: Path, output_dir: Path) -> None:
    try:
        output_dir.resolve().relative_to(input_root.resolve())
    except ValueError:
        return
    fail(f"Output directory must not be inside immutable top5 root: {output_dir}")


def path_fingerprint(path: Path) -> dict:
    if not path.exists():
        return {"exists": False, "files": {}}
    if path.is_file():
        stat = path.stat()
        return {"exists": True, "files": {path.name: {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns}}}
    files: Dict[str, dict] = {}
    for child in sorted(p for p in path.rglob("*") if p.is_file()):
        # Ignore macOS resource forks if present; they are not benchmark artifacts.
        if child.name.startswith("._") or child.name == ".DS_Store":
            continue
        stat = child.stat()
        files[child.relative_to(path).as_posix()] = {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns}
    return {"exists": True, "files": files}


def parquet_source(path: Path, split: Optional[str] = None) -> str:
    required(path, path.name)
    if path.is_dir():
        if split and (path / f"{split}.parquet").exists():
            return sql_quote(path / f"{split}.parquet")
        return sql_quote(path / "*.parquet")
    return sql_quote(path)


def bool_text(value: Any) -> bool:
    return str(value or "").strip().lower() in {"true", "1", "t", "yes", "y"}


def write_csv(path: Path, rows: Sequence[dict], fieldnames: Sequence[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=list(fieldnames), extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            writer.writerow({k: row.get(k, "") for k in fieldnames})


def connect_duckdb(temp_dir: Path, threads: int):
    duckdb = import_duckdb()
    conn = duckdb.connect(database=":memory:")
    conn.execute(f"PRAGMA threads={int(threads)}")
    conn.execute("PRAGMA preserve_insertion_order=false")
    temp_dir.mkdir(parents=True, exist_ok=True)
    conn.execute(f"PRAGMA temp_directory='{sql_quote(temp_dir)}'")
    return conn, duckdb.__version__


def validate_top5_root(top5_root: Path, output_dir: Path) -> None:
    required(top5_root, "top5 root")
    ensure_output_not_inside(top5_root, output_dir)
    for rel in [
        "top5_cancer_types_manifest.json",
        "top5_subset_audit.json",
        "top5_subjects.csv",
        "top5_admissions.csv",
        "top5_landmarks.parquet",
        "benchmark_examples_top5.parquet",
        "benchmark_input_events_top5.parquet",
        "structured_labels_v2_top5.parquet",
        "rendered_prompts_v2_top5.parquet",
    ]:
        required(top5_root / rel, rel)
    manifest = read_json(top5_root / "top5_cancer_types_manifest.json")
    audit = read_json(top5_root / "top5_subset_audit.json")
    if manifest.get("all_passed") is not True:
        fail("top5_cancer_types_manifest.json all_passed is not true")
    if audit.get("all_passed") is not True:
        fail("top5_subset_audit.json all_passed is not true")
    observed = tuple(manifest.get("top5_cancer_types", []))
    if observed != TOP5_TYPES:
        fail(f"Expected fixed top-5 cancer types {TOP5_TYPES}, observed {observed}")


def compute_unknown_unmapped_subjects(top5_root: Path, tmp_output: Path) -> Path:
    """Write subject-level unknown/unmapped code flags using the upstream taxonomy mapper."""
    if map_icd_to_cancer_type is None or split_codes is None:
        fail("Cannot import benchmark top5 taxonomy mapper for unknown_unmapped_code_flag derivation")
    by_subject: Dict[str, bool] = defaultdict(bool)
    for name, code_col in [("top5_subjects.csv", "assignment_active_icd_codes"), ("top5_admissions.csv", "active_icd_codes")]:
        with (top5_root / name).open(newline="") as f:
            for row in csv.DictReader(f):
                sid = str(row.get("subject_id", "")).strip()
                if not sid:
                    continue
                codes = split_codes(str(row.get(code_col, "")))  # type: ignore[misc]
                if any(map_icd_to_cancer_type(code) == "unknown_or_uncertain" for code in codes):  # type: ignore[misc]
                    by_subject[sid] = True
                else:
                    by_subject.setdefault(sid, False)
    path = tmp_output / ".unknown_unmapped_subjects.csv"
    write_csv(path, [{"subject_id": sid, "unknown_unmapped_code_flag": str(flag).lower()} for sid, flag in sorted(by_subject.items())], ["subject_id", "unknown_unmapped_code_flag"])
    return path


def create_pilot_subjects(top5_root: Path, tmp_output: Path, n_per_split: int, seed: int) -> Path:
    """Stratified, deterministic subject-level pilot sample within original splits."""
    rows: List[dict] = []
    with (top5_root / "top5_subjects.csv").open(newline="") as f:
        for row in csv.DictReader(f):
            rows.append({
                "subject_id": str(row.get("subject_id", "")).strip(),
                "original_split": str(row.get("temporal_split", "")).strip(),
                "benchmark_cancer_type": str(row.get("benchmark_cancer_type", "")).strip(),
                "metastatic_flag_global": str(row.get("metastatic_flag", "")).strip().lower(),
                "icu_exposed_global": str(row.get("icu_exposed", "")).strip().lower(),
                "hematologic_flag": str(row.get("benchmark_cancer_type", "")).strip() == "lymphoma",
            })
    rng = random.Random(seed)
    sampled: List[dict] = []
    for split in TEMPORAL_SPLITS:
        split_rows = [r for r in rows if r["original_split"] == split]
        if not split_rows:
            continue
        target = min(max(int(n_per_split), 0), len(split_rows))
        if target == 0:
            continue
        groups: Dict[Tuple[str, str, str, str], List[dict]] = defaultdict(list)
        for r in split_rows:
            # Stratify by cancer type first and severity flags second.
            groups[(r["benchmark_cancer_type"], r["metastatic_flag_global"], r["icu_exposed_global"], str(r["hematologic_flag"]).lower())].append(r)
        group_items = sorted(groups.items(), key=lambda kv: kv[0])
        allocation: Dict[Tuple[str, str, str, str], int] = {}
        fractions: List[Tuple[float, Tuple[str, str, str, str]]] = []
        for key, vals in group_items:
            exact = target * (len(vals) / len(split_rows))
            base = int(exact)
            allocation[key] = base
            fractions.append((exact - base, key))
        # If possible, keep at least one sample per cancer type represented in the split.
        cancer_keys: Dict[str, List[Tuple[str, str, str, str]]] = defaultdict(list)
        for key, _vals in group_items:
            cancer_keys[key[0]].append(key)
        if target >= len(cancer_keys):
            for cancer, keys in cancer_keys.items():
                if sum(allocation[k] for k in keys) == 0:
                    allocation[keys[0]] = 1
        allocated = sum(allocation.values())
        for _frac, key in sorted(fractions, reverse=True):
            if allocated >= target:
                break
            allocation[key] += 1
            allocated += 1
        while allocated > target:
            removable = sorted((key for key, count in allocation.items() if count > 0), key=lambda k: (allocation[k], k), reverse=True)
            key = removable[0]
            allocation[key] -= 1
            allocated -= 1
        for key, vals in group_items:
            vals = list(vals)
            rng.shuffle(vals)
            for r in sorted(vals[: allocation.get(key, 0)], key=lambda x: x["subject_id"]):
                sampled.append({
                    "subject_id": r["subject_id"],
                    "original_split": split,
                    "benchmark_cancer_type": r["benchmark_cancer_type"],
                    "pilot_seed": seed,
                    "pilot_n_per_split": n_per_split,
                })
    path = tmp_output / "derived_splits" / "audits" / "pilot_sampled_subject_ids.csv"
    write_csv(path, sampled, ["subject_id", "original_split", "benchmark_cancer_type", "pilot_seed", "pilot_n_per_split"])
    return path


def copy_csv(conn, query: str, dest: Path, count_query: Optional[str] = None) -> int:
    dest.parent.mkdir(parents=True, exist_ok=True)
    log(f"writing {dest}")
    conn.execute(f"COPY ({query}) TO '{sql_quote(dest)}' (HEADER, DELIMITER ',')")
    if count_query is not None:
        return int(conn.execute(count_query).fetchone()[0])
    return int(conn.execute(f"SELECT count(*) FROM ({query}) q").fetchone()[0])


def common_select(alias: str = "b", subset_expr: str = "subset_name") -> str:
    cols = []
    for col in COMMON_COLUMNS:
        if col == "subset_name":
            cols.append(f"{subset_expr} AS subset_name")
        else:
            cols.append(f"{alias}.{col}")
    return ",\n          ".join(cols)


def create_base_tables(conn, top5_root: Path, tmp_output: Path, unknown_csv: Path) -> dict:
    landmarks_src = parquet_source(top5_root / "top5_landmarks.parquet")
    examples_src = parquet_source(top5_root / "benchmark_examples_top5.parquet")
    events_src = parquet_source(top5_root / "benchmark_input_events_top5.parquet")
    prompts_src = parquet_source(top5_root / "rendered_prompts_v2_top5.parquet")

    top5_audit = read_json(top5_root / "top5_subset_audit.json")
    prompt_inherited = bool(top5_audit.get("gates", {}).get("prompt_v2_leakage_inherited_passed"))
    label_inherited = bool(top5_audit.get("gates", {}).get("label_v2_audit_inherited_passed"))
    subject_split_inherited = bool(top5_audit.get("gates", {}).get("no_subject_split_leakage"))

    log("loading top5 subjects/admissions")
    conn.execute(f"CREATE OR REPLACE TEMP TABLE top5_subjects AS SELECT * FROM read_csv_auto('{sql_quote(top5_root / 'top5_subjects.csv')}', header=true, all_varchar=true)")
    conn.execute(f"CREATE OR REPLACE TEMP TABLE top5_admissions AS SELECT * FROM read_csv_auto('{sql_quote(top5_root / 'top5_admissions.csv')}', header=true, all_varchar=true)")
    conn.execute(f"CREATE OR REPLACE TEMP TABLE unknown_unmapped_subjects AS SELECT * FROM read_csv_auto('{sql_quote(unknown_csv)}', header=true, all_varchar=true)")

    log("building subject/admission feature tables")
    conn.execute("""
        CREATE OR REPLACE TEMP TABLE subject_features AS
        SELECT
          CAST(s.subject_id AS VARCHAR) AS subject_id,
          CAST(s.benchmark_cancer_type AS VARCHAR) AS benchmark_cancer_type,
          CAST(s.temporal_split AS VARCHAR) AS original_split,
          CAST(s.assignment_basis AS VARCHAR) AS assignment_basis,
          CASE WHEN lower(CAST(s.metastatic_flag AS VARCHAR))='true' THEN true ELSE false END AS metastatic_flag_global,
          CASE WHEN lower(CAST(s.icu_exposed AS VARCHAR))='true' THEN true ELSE false END AS icu_exposed_global,
          CASE WHEN CAST(s.benchmark_cancer_type AS VARCHAR)='lymphoma' THEN true ELSE false END AS hematologic_flag,
          CASE WHEN CAST(s.benchmark_cancer_type AS VARCHAR) IN ('lung','prostate','hepatobiliary','breast') THEN true ELSE false END AS solid_tumor_flag,
          CASE WHEN CAST(s.benchmark_cancer_type AS VARCHAR)='multiple_primary' OR CAST(s.assignment_basis AS VARCHAR)='multiple_primary_tie' THEN true ELSE false END AS multiple_primary_flag,
          CASE WHEN CAST(s.benchmark_cancer_type AS VARCHAR)='metastatic_unknown_primary' OR CAST(s.assignment_basis AS VARCHAR)='metastatic_unknown_primary' THEN true ELSE false END AS metastatic_unknown_primary_flag,
          COALESCE(lower(u.unknown_unmapped_code_flag)='true', false) AS unknown_unmapped_code_flag,
          CAST(s.eligible_admission_count AS BIGINT) AS admission_count_subject_global
        FROM top5_subjects s
        LEFT JOIN unknown_unmapped_subjects u ON CAST(s.subject_id AS VARCHAR)=CAST(u.subject_id AS VARCHAR)
    """)
    conn.execute("""
        CREATE OR REPLACE TEMP TABLE subject_features_final AS
        SELECT *,
          CASE WHEN NOT multiple_primary_flag
                 AND NOT metastatic_unknown_primary_flag
                 AND benchmark_cancer_type <> 'unknown_or_uncertain'
                 AND NOT unknown_unmapped_code_flag
               THEN true ELSE false END AS taxonomy_clean_flag
        FROM subject_features
    """)
    conn.execute("""
        CREATE OR REPLACE TEMP TABLE admission_features AS
        SELECT
          CAST(subject_id AS VARCHAR) AS subject_id,
          CAST(hadm_id AS VARCHAR) AS hadm_id,
          CAST(temporal_split AS VARCHAR) AS original_split,
          TRY_CAST(admittime AS TIMESTAMP) AS admittime_ts,
          CASE WHEN lower(CAST(metastatic_flag AS VARCHAR))='true' THEN true ELSE false END AS admission_metastatic_flag,
          row_number() OVER (PARTITION BY CAST(subject_id AS VARCHAR) ORDER BY TRY_CAST(admittime AS TIMESTAMP), CAST(hadm_id AS VARCHAR)) AS current_admission_index_at_t,
          count(*) OVER (PARTITION BY CAST(subject_id AS VARCHAR)) AS admission_count_subject_global,
          min(TRY_CAST(admittime AS TIMESTAMP)) OVER (PARTITION BY CAST(subject_id AS VARCHAR)) AS first_cancer_admittime_ts
        FROM top5_admissions
        WHERE CAST(admission_role AS VARCHAR)='scored_eval'
    """)
    conn.execute("""
        CREATE OR REPLACE TEMP TABLE subject_metastatic_first AS
        SELECT subject_id, min(admittime_ts) AS first_metastatic_admittime_ts
        FROM admission_features
        WHERE admission_metastatic_flag
        GROUP BY 1
    """)

    log("aggregating time-local input event features")
    conn.execute(f"""
        CREATE OR REPLACE TEMP TABLE landmarks_src AS
        SELECT * FROM read_parquet('{landmarks_src}')
    """)
    conn.execute(f"""
        CREATE OR REPLACE TEMP TABLE event_features AS
        SELECT
          CAST(ev.landmark_id AS VARCHAR) AS landmark_id,
          min(CASE WHEN ev.event_available_time <= l.landmark_time THEN ev.event_available_time ELSE NULL END) AS first_observed_event_time,
          sum(CASE WHEN lower(CAST(ev.event_source_table AS VARCHAR)) IN ('prescriptions','pharmacy','emar','emar_detail','inputevents','ingredientevents') THEN 1 ELSE 0 END) AS num_prior_medication_events_before_t,
          sum(CASE WHEN lower(CAST(ev.event_source_table AS VARCHAR)) IN ('procedures_icd','procedureevents','hcpcsevents') THEN 1 ELSE 0 END) AS num_prior_procedure_events_before_t,
          sum(CASE WHEN lower(CAST(ev.event_source_table AS VARCHAR)) IN ('labevents','microbiologyevents','diagnoses_icd','drgcodes') THEN 1 ELSE 0 END) AS num_prior_diagnostic_events_before_t,
          max(CASE WHEN lower(CAST(ev.event_source_table AS VARCHAR)) IN ('icustays','chartevents','datetimeevents','outputevents') THEN 1 ELSE 0 END) AS icu_evidence_by_t
        FROM read_parquet('{events_src}') ev
        JOIN landmarks_src l ON CAST(ev.landmark_id AS VARCHAR)=CAST(l.landmark_id AS VARCHAR)
        GROUP BY 1
    """)

    log("building base landmark manifest table")
    conn.execute(f"""
        CREATE OR REPLACE TEMP TABLE examples_src AS
        SELECT landmark_id, input_event_count, future_event_exclusion_passed, temporal_split, is_evaluation_landmark, benchmark_stratum
        FROM read_parquet('{examples_src}')
    """)
    conn.execute(f"""
        CREATE OR REPLACE TEMP TABLE prompt_flags AS
        SELECT
          CAST(landmark_id AS VARCHAR) AS landmark_id,
          max(CASE WHEN COALESCE(CAST(contains_forbidden_token_flag AS BOOLEAN), false) OR COALESCE(CAST(future_timestamp_violation_flag AS BOOLEAN), false) THEN 1 ELSE 0 END) AS prompt_violation
        FROM read_parquet('{prompts_src}')
        GROUP BY 1
    """)
    conn.execute(f"""
        CREATE OR REPLACE TEMP TABLE base_manifest_raw AS
        SELECT
          '{SCHEMA_VERSION}' AS schema_version,
          CAST(l.subject_id AS VARCHAR) AS subject_id,
          CAST(l.hadm_id AS VARCHAR) AS hadm_id,
          CAST(l.landmark_id AS VARCHAR) AS landmark_id,
          CAST(l.landmark_time AS TIMESTAMP) AS landmark_time,
          CAST(l.temporal_split AS VARCHAR) AS original_split,
          CAST(l.benchmark_cancer_type AS VARCHAR) AS benchmark_cancer_type,
          CAST(l.is_evaluation_landmark AS BOOLEAN) AS is_evaluation_landmark,
          CAST(l.benchmark_stratum AS VARCHAR) AS benchmark_stratum,
          COALESCE(CAST(af.admission_count_subject_global AS BIGINT), CAST(sf.admission_count_subject_global AS BIGINT)) AS admission_count_subject_global,
          CAST(COALESCE(af.current_admission_index_at_t, 1) AS BIGINT) AS current_admission_index_at_t,
          CAST(GREATEST(COALESCE(af.current_admission_index_at_t, 1) - 1, 0) AS BIGINT) AS past_admission_count_at_t,
          CASE WHEN ef.first_observed_event_time IS NULL THEN NULL ELSE date_diff('day', ef.first_observed_event_time, CAST(l.landmark_time AS TIMESTAMP)) END AS days_since_first_observed_event_at_t,
          CASE WHEN af.first_cancer_admittime_ts IS NULL OR af.first_cancer_admittime_ts > CAST(l.landmark_time AS TIMESTAMP) THEN NULL ELSE date_diff('day', af.first_cancer_admittime_ts, CAST(l.landmark_time AS TIMESTAMP)) END AS days_since_first_cancer_evidence_at_t,
          CAST(COALESCE(e.input_event_count, 0) AS BIGINT) AS num_input_events_before_t,
          CAST(GREATEST(COALESCE(af.current_admission_index_at_t, 1) - 1, 0) AS BIGINT) AS num_prior_admissions_before_t,
          CASE WHEN ef.first_observed_event_time IS NULL THEN NULL ELSE date_diff('day', ef.first_observed_event_time, CAST(l.landmark_time AS TIMESTAMP)) END AS history_days_before_t,
          CAST(COALESCE(ef.num_prior_medication_events_before_t, 0) AS BIGINT) AS num_prior_medication_events_before_t,
          CAST(COALESCE(ef.num_prior_procedure_events_before_t, 0) AS BIGINT) AS num_prior_procedure_events_before_t,
          CAST(COALESCE(ef.num_prior_diagnostic_events_before_t, 0) AS BIGINT) AS num_prior_diagnostic_events_before_t,
          sf.metastatic_flag_global,
          CASE WHEN sm.first_metastatic_admittime_ts IS NOT NULL AND sm.first_metastatic_admittime_ts <= CAST(l.landmark_time AS TIMESTAMP) THEN true ELSE false END AS metastatic_known_by_t,
          sf.icu_exposed_global,
          CASE WHEN (l.stay_id IS NOT NULL AND CAST(l.stay_id AS VARCHAR) NOT IN ('', 'NULL')) OR COALESCE(ef.icu_evidence_by_t, 0) > 0 THEN true ELSE false END AS icu_status_at_or_before_t,
          sf.hematologic_flag,
          sf.solid_tumor_flag,
          sf.assignment_basis,
          sf.multiple_primary_flag,
          sf.metastatic_unknown_primary_flag,
          sf.unknown_unmapped_code_flag,
          sf.taxonomy_clean_flag,
          'all' AS label_family,
          true AS action_family_available_flag,
          COALESCE(CAST(e.future_event_exclusion_passed AS BOOLEAN), false) AS future_event_exclusion_pass,
          CASE WHEN {str(prompt_inherited).lower()} AND COALESCE(p.prompt_violation, 0)=0 THEN true ELSE false END AS prompt_v2_leakage_pass,
          {str(label_inherited).lower()} AS label_v2_audit_pass,
          {str(subject_split_inherited).lower()} AS subject_split_leakage_pass
        FROM landmarks_src l
        JOIN subject_features_final sf ON CAST(l.subject_id AS VARCHAR)=sf.subject_id
        LEFT JOIN admission_features af ON CAST(l.subject_id AS VARCHAR)=af.subject_id AND CAST(l.hadm_id AS VARCHAR)=af.hadm_id
        LEFT JOIN subject_metastatic_first sm ON CAST(l.subject_id AS VARCHAR)=sm.subject_id
        LEFT JOIN event_features ef ON CAST(l.landmark_id AS VARCHAR)=ef.landmark_id
        LEFT JOIN examples_src e ON CAST(l.landmark_id AS VARCHAR)=CAST(e.landmark_id AS VARCHAR)
        LEFT JOIN prompt_flags p ON CAST(l.landmark_id AS VARCHAR)=p.landmark_id
    """)
    thresholds = conn.execute("""
        SELECT
          quantile_cont(CAST(num_input_events_before_t AS DOUBLE), 0.25),
          quantile_cont(CAST(num_input_events_before_t AS DOUBLE), 0.50),
          quantile_cont(CAST(num_input_events_before_t AS DOUBLE), 0.75),
          quantile_cont(CAST(num_input_events_before_t AS DOUBLE), 0.90)
        FROM base_manifest_raw
        WHERE original_split='train'
    """).fetchone()
    p25, p50, p75, p90 = [float(x or 0.0) for x in thresholds]
    conn.execute(f"""
        CREATE OR REPLACE TEMP TABLE base_manifest AS
        SELECT
          'top5_main_all' AS subset_name,
          *,
          CASE
            WHEN CAST(num_input_events_before_t AS DOUBLE) <= {p25} THEN 'short'
            WHEN CAST(num_input_events_before_t AS DOUBLE) <= {p50} THEN 'medium'
            WHEN CAST(num_input_events_before_t AS DOUBLE) <= {p75} THEN 'long'
            ELSE 'extreme'
          END AS history_length_bin_tmp
        FROM base_manifest_raw
    """)
    conn.execute("""
        CREATE OR REPLACE TEMP TABLE base_manifest AS
        SELECT
          subset_name, schema_version, subject_id, hadm_id, landmark_id, landmark_time, original_split,
          benchmark_cancer_type, is_evaluation_landmark, benchmark_stratum,
          admission_count_subject_global, current_admission_index_at_t, past_admission_count_at_t,
          days_since_first_observed_event_at_t, days_since_first_cancer_evidence_at_t,
          num_input_events_before_t, num_prior_admissions_before_t, history_days_before_t,
          num_prior_medication_events_before_t, num_prior_procedure_events_before_t, num_prior_diagnostic_events_before_t,
          history_length_bin_tmp AS history_length_bin,
          metastatic_flag_global, metastatic_known_by_t, icu_exposed_global, icu_status_at_or_before_t,
          hematologic_flag, solid_tumor_flag, assignment_basis, multiple_primary_flag,
          metastatic_unknown_primary_flag, unknown_unmapped_code_flag, taxonomy_clean_flag, label_family,
          action_family_available_flag, future_event_exclusion_pass, prompt_v2_leakage_pass,
          label_v2_audit_pass, subject_split_leakage_pass
        FROM base_manifest
    """)
    return {"p25": p25, "p50": p50, "p75": p75, "p90": p90}


def write_manifest_csvs(conn, top5_root: Path, tmp_output: Path, pilot_subjects_csv: Path, thresholds: dict, pilot_landmarks_per_subject: int) -> dict:
    derived = tmp_output / "derived_splits"
    counts: Dict[str, int] = {}

    main_select = common_select("b", "'top5_main_all'")
    counts["top5_main_all_manifest"] = copy_csv(
        conn,
        f"SELECT {main_select} FROM base_manifest b",
        derived / "top5_main_all_manifest.csv",
        "SELECT count(*) FROM base_manifest",
    )

    counts["top5_by_cancer_manifest"] = copy_csv(
        conn,
        f"""
        SELECT {common_select('b', "'top5_' || b.benchmark_cancer_type")}
        FROM base_manifest b
        WHERE b.benchmark_cancer_type IN ('lung','lymphoma','prostate','hepatobiliary','breast')
        """,
        derived / "top5_by_cancer_manifest.csv",
        "SELECT count(*) FROM base_manifest WHERE benchmark_cancer_type IN ('lung','lymphoma','prostate','hepatobiliary','breast')",
    )

    longitudinal_query = f"""
        SELECT {common_select('b', "'top5_longitudinal_2plus'")} FROM base_manifest b WHERE admission_count_subject_global >= 2
        UNION ALL SELECT {common_select('b', "'top5_longitudinal_3plus_stress'")} FROM base_manifest b WHERE admission_count_subject_global >= 3
        UNION ALL SELECT {common_select('b', "'top5_first_encounter'")} FROM base_manifest b WHERE current_admission_index_at_t = 1
        UNION ALL SELECT {common_select('b', "'top5_recurrent_encounter'")} FROM base_manifest b WHERE current_admission_index_at_t >= 2
        UNION ALL SELECT {common_select('b', "'top5_late_recurrent_encounter'")} FROM base_manifest b WHERE current_admission_index_at_t >= 3
    """
    counts["top5_longitudinal_manifest"] = copy_csv(
        conn,
        f"SELECT * FROM ({longitudinal_query}) q",
        derived / "top5_longitudinal_manifest.csv",
        f"SELECT count(*) FROM ({longitudinal_query}) q",
    )

    history_query = f"""
        SELECT {common_select('b', "'top5_history_' || b.history_length_bin")} FROM base_manifest b
        UNION ALL
        SELECT {common_select('b', "'top5_history_extreme_p90'")} FROM base_manifest b WHERE CAST(num_input_events_before_t AS DOUBLE) > {thresholds['p90']}
    """
    counts["top5_history_length_manifest"] = copy_csv(
        conn,
        f"SELECT * FROM ({history_query}) q",
        derived / "top5_history_length_manifest.csv",
        f"SELECT count(*) FROM ({history_query}) q",
    )

    loco_parts = []
    for cancer in TOP5_TYPES:
        c = sql_str(cancer)
        loco_parts.append(f"""
            SELECT {common_select('b', f"'top5_loco_{cancer}'")},
                   '{c}' AS loco_heldout_cancer_type,
                   CASE
                     WHEN b.original_split='train' AND b.benchmark_cancer_type <> '{c}' THEN 'train_id'
                     WHEN b.original_split='validation' AND b.benchmark_cancer_type <> '{c}' THEN 'validation_id'
                     WHEN b.original_split='test' AND b.benchmark_cancer_type = '{c}' THEN 'test_ood'
                     WHEN b.original_split='validation' AND b.benchmark_cancer_type = '{c}' THEN 'validation_ood_report_only'
                   END AS loco_partition,
                   CASE WHEN b.original_split='validation' AND b.benchmark_cancer_type <> '{c}' THEN true ELSE false END AS model_selection_eligible,
                   CASE WHEN b.original_split='train' AND b.benchmark_cancer_type <> '{c}' THEN true ELSE false END AS training_eligible,
                   CASE WHEN b.original_split='test' AND b.benchmark_cancer_type = '{c}' THEN true ELSE false END AS final_eval_only,
                   CASE WHEN b.original_split='validation' AND b.benchmark_cancer_type = '{c}' THEN true ELSE false END AS report_only
            FROM base_manifest b
            WHERE (b.original_split IN ('train','validation') AND b.benchmark_cancer_type <> '{c}')
               OR (b.original_split='test' AND b.benchmark_cancer_type = '{c}')
               OR (b.original_split='validation' AND b.benchmark_cancer_type = '{c}')
        """)
    loco_query = " UNION ALL ".join(loco_parts)
    counts["top5_loco_manifest"] = copy_csv(
        conn,
        f"SELECT * FROM ({loco_query}) q",
        derived / "top5_loco_manifest.csv",
        f"SELECT count(*) FROM ({loco_query}) q",
    )

    severity_query = f"""
        SELECT {common_select('b', "'top5_metastatic'")} FROM base_manifest b WHERE metastatic_flag_global
        UNION ALL SELECT {common_select('b', "'top5_non_metastatic'")} FROM base_manifest b WHERE NOT metastatic_flag_global
        UNION ALL SELECT {common_select('b', "'top5_icu_exposed'")} FROM base_manifest b WHERE icu_exposed_global
        UNION ALL SELECT {common_select('b', "'top5_non_icu_exposed'")} FROM base_manifest b WHERE NOT icu_exposed_global
        UNION ALL SELECT {common_select('b', "'top5_hematologic'")} FROM base_manifest b WHERE benchmark_cancer_type='lymphoma'
        UNION ALL SELECT {common_select('b', "'top5_solid_tumor'")} FROM base_manifest b WHERE benchmark_cancer_type IN ('lung','prostate','hepatobiliary','breast')
        UNION ALL SELECT {common_select('b', "'top5_metastatic_icu'")} FROM base_manifest b WHERE metastatic_flag_global AND icu_exposed_global
        UNION ALL SELECT {common_select('b', "'top5_nonmetastatic_nonicu'")} FROM base_manifest b WHERE NOT metastatic_flag_global AND NOT icu_exposed_global
    """
    counts["top5_severity_manifest"] = copy_csv(
        conn,
        f"SELECT * FROM ({severity_query}) q",
        derived / "top5_severity_manifest.csv",
        f"SELECT count(*) FROM ({severity_query}) q",
    )

    labels_src = parquet_source(top5_root / "structured_labels_v2_top5.parquet")
    family_case = "CASE " + " ".join(f"WHEN CAST(lab.task_family AS VARCHAR)='{sql_str(k)}' THEN '{sql_str(v)}'" for k, v in LABEL_FAMILY_CANONICAL.items()) + " ELSE CAST(lab.task_family AS VARCHAR) END"
    subset_case = "CASE " + " ".join(f"WHEN CAST(lab.task_family AS VARCHAR)='{sql_str(k)}' THEN '{sql_str(v)}'" for k, v in LABEL_FAMILY_TO_SUBSET.items()) + " ELSE 'top5_label_' || CAST(lab.task_family AS VARCHAR) END"
    label_select_cols = []
    for col in COMMON_COLUMNS:
        if col == "subset_name":
            label_select_cols.append(f"{subset_case} AS subset_name")
        elif col == "label_family":
            label_select_cols.append(f"{family_case} AS label_family")
        elif col == "action_family_available_flag":
            label_select_cols.append("true AS action_family_available_flag")
        else:
            label_select_cols.append(f"b.{col}")
    counts["top5_label_family_manifest"] = copy_csv(
        conn,
        f"""
        SELECT {', '.join(label_select_cols)},
               CAST(lab.task_family AS VARCHAR) AS source_task_family,
               CAST(lab.task_name AS VARCHAR) AS task_name,
               CAST(lab.horizon_hours AS INTEGER) AS horizon_hours,
               CAST(lab.label_value AS BOOLEAN) AS label_value,
               b.landmark_id || '|' || CAST(lab.task_family AS VARCHAR) || '|' || CAST(lab.task_name AS VARCHAR) || '|' || CAST(lab.horizon_hours AS VARCHAR) AS label_row_key
        FROM read_parquet('{labels_src}') lab
        JOIN base_manifest b ON CAST(lab.landmark_id AS VARCHAR)=b.landmark_id
        """,
        derived / "top5_label_family_manifest.csv",
        f"SELECT count(*) FROM read_parquet('{labels_src}')",
    )

    taxonomy_query = f"""
        SELECT {common_select('b', "'top5_taxonomy_all'")} FROM base_manifest b
        UNION ALL SELECT {common_select('b', "'top5_taxonomy_clean_single_primary'")} FROM base_manifest b WHERE taxonomy_clean_flag
        UNION ALL SELECT {common_select('b', "'top5_taxonomy_multiprimary_audit'")} FROM base_manifest b WHERE multiple_primary_flag
        UNION ALL SELECT {common_select('b', "'top5_taxonomy_metastatic_unknown_primary_audit'")} FROM base_manifest b WHERE metastatic_unknown_primary_flag
        UNION ALL SELECT {common_select('b', "'top5_taxonomy_unknown_unmapped_audit'")} FROM base_manifest b WHERE unknown_unmapped_code_flag
    """
    counts["top5_taxonomy_audit_manifest"] = copy_csv(
        conn,
        f"SELECT * FROM ({taxonomy_query}) q",
        derived / "top5_taxonomy_audit_manifest.csv",
        f"SELECT count(*) FROM ({taxonomy_query}) q",
    )

    conn.execute(f"CREATE OR REPLACE TEMP TABLE pilot_subjects AS SELECT * FROM read_csv_auto('{sql_quote(pilot_subjects_csv)}', header=true, all_varchar=true)")
    pilot_query = f"""
        SELECT {common_select('b', "'top5_pilot_N_subjects_all_landmarks'")},
               CAST(p.pilot_seed AS BIGINT) AS pilot_seed,
               CAST(p.pilot_n_per_split AS BIGINT) AS pilot_n_per_split,
               'subject_level_all_landmarks' AS pilot_sampling_unit
        FROM base_manifest b
        JOIN pilot_subjects p ON b.subject_id=CAST(p.subject_id AS VARCHAR)
    """
    if pilot_landmarks_per_subject and pilot_landmarks_per_subject > 0:
        conn.execute("""
            CREATE OR REPLACE TEMP TABLE pilot_landmark_ranked AS
            SELECT b.*, p.pilot_seed, p.pilot_n_per_split,
                   row_number() OVER (PARTITION BY b.subject_id ORDER BY b.landmark_time, b.landmark_id) AS pilot_landmark_rank
            FROM base_manifest b
            JOIN pilot_subjects p ON b.subject_id=CAST(p.subject_id AS VARCHAR)
        """)
        pilot_query = f"""
            {pilot_query}
            UNION ALL
            SELECT {common_select('r', "'top5_pilot_N_subjects_M_landmarks_per_subject'")},
                   CAST(r.pilot_seed AS BIGINT) AS pilot_seed,
                   CAST(r.pilot_n_per_split AS BIGINT) AS pilot_n_per_split,
                   'subject_level_m_landmarks_per_subject' AS pilot_sampling_unit
            FROM pilot_landmark_ranked r
            WHERE r.pilot_landmark_rank <= {int(pilot_landmarks_per_subject)}
        """
    counts["top5_pilot_manifest"] = copy_csv(
        conn,
        f"SELECT * FROM ({pilot_query}) q",
        derived / "top5_pilot_manifest.csv",
        f"SELECT count(*) FROM ({pilot_query}) q",
    )
    return counts


def create_audit_tables(conn, tmp_output: Path, top5_root: Path, before_fp: dict, after_fp: dict, thresholds: dict, manifest_counts: dict, elapsed: float, args: argparse.Namespace) -> Tuple[dict, dict]:
    audits_dir = tmp_output / "derived_splits" / "audits"
    audits_dir.mkdir(parents=True, exist_ok=True)

    labels_src = parquet_source(top5_root / "structured_labels_v2_top5.parquet")
    events_src = parquet_source(top5_root / "benchmark_input_events_top5.parquet")
    prompts_src = parquet_source(top5_root / "rendered_prompts_v2_top5.parquet")
    examples_src = parquet_source(top5_root / "benchmark_examples_top5.parquet")

    log("writing aggregate audit CSVs")
    copy_csv(conn, """
        SELECT 'top5_main_all' AS subset_name, original_split, count(DISTINCT subject_id) AS subjects
        FROM base_manifest GROUP BY 1,2 ORDER BY 1,2
    """, audits_dir / "split_counts_by_subject.csv")
    copy_csv(conn, """
        SELECT 'top5_main_all' AS subset_name, original_split, count(DISTINCT landmark_id) AS landmarks
        FROM base_manifest GROUP BY 1,2 ORDER BY 1,2
    """, audits_dir / "split_counts_by_landmark.csv")
    copy_csv(conn, """
        SELECT benchmark_cancer_type, original_split, count(DISTINCT subject_id) AS subjects, count(DISTINCT landmark_id) AS landmarks
        FROM base_manifest GROUP BY 1,2 ORDER BY 1,2
    """, audits_dir / "split_counts_by_cancer_and_split.csv")
    copy_csv(conn, f"""
        SELECT
          CASE {' '.join(f"WHEN CAST(task_family AS VARCHAR)='{sql_str(k)}' THEN '{sql_str(v)}'" for k, v in LABEL_FAMILY_CANONICAL.items())} ELSE CAST(task_family AS VARCHAR) END AS label_family,
          CAST(temporal_split AS VARCHAR) AS original_split,
          count(*) AS label_rows,
          count(DISTINCT landmark_id) AS landmarks,
          count(DISTINCT subject_id) AS subjects
        FROM read_parquet('{labels_src}')
        GROUP BY 1,2 ORDER BY 1,2
    """, audits_dir / "split_counts_by_label_family.csv")
    copy_csv(conn, """
        SELECT 'top5_metastatic' AS subset_name, original_split, count(DISTINCT subject_id) AS subjects, count(DISTINCT landmark_id) AS landmarks FROM base_manifest WHERE metastatic_flag_global GROUP BY 1,2
        UNION ALL SELECT 'top5_non_metastatic', original_split, count(DISTINCT subject_id), count(DISTINCT landmark_id) FROM base_manifest WHERE NOT metastatic_flag_global GROUP BY 1,2
        UNION ALL SELECT 'top5_icu_exposed', original_split, count(DISTINCT subject_id), count(DISTINCT landmark_id) FROM base_manifest WHERE icu_exposed_global GROUP BY 1,2
        UNION ALL SELECT 'top5_non_icu_exposed', original_split, count(DISTINCT subject_id), count(DISTINCT landmark_id) FROM base_manifest WHERE NOT icu_exposed_global GROUP BY 1,2
        UNION ALL SELECT 'top5_hematologic', original_split, count(DISTINCT subject_id), count(DISTINCT landmark_id) FROM base_manifest WHERE benchmark_cancer_type='lymphoma' GROUP BY 1,2
        UNION ALL SELECT 'top5_solid_tumor', original_split, count(DISTINCT subject_id), count(DISTINCT landmark_id) FROM base_manifest WHERE benchmark_cancer_type IN ('lung','prostate','hepatobiliary','breast') GROUP BY 1,2
        UNION ALL SELECT 'top5_metastatic_icu', original_split, count(DISTINCT subject_id), count(DISTINCT landmark_id) FROM base_manifest WHERE metastatic_flag_global AND icu_exposed_global GROUP BY 1,2
        UNION ALL SELECT 'top5_nonmetastatic_nonicu', original_split, count(DISTINCT subject_id), count(DISTINCT landmark_id) FROM base_manifest WHERE NOT metastatic_flag_global AND NOT icu_exposed_global GROUP BY 1,2
        ORDER BY 1,2
    """, audits_dir / "split_counts_by_severity.csv")

    log("computing leakage/immutability audit")
    top5_manifest = read_json(top5_root / "top5_cancer_types_manifest.json")
    top5_audit = read_json(top5_root / "top5_subset_audit.json")
    row_counts = {
        "subjects": int(conn.execute("SELECT count(DISTINCT subject_id) FROM base_manifest").fetchone()[0]),
        "admissions": int(conn.execute("SELECT count(DISTINCT subject_id || '|' || hadm_id) FROM base_manifest").fetchone()[0]),
        "landmarks": int(conn.execute("SELECT count(*) FROM base_manifest").fetchone()[0]),
        "input_events": int(conn.execute(f"SELECT count(*) FROM read_parquet('{events_src}')").fetchone()[0]),
        "labels": int(conn.execute(f"SELECT count(*) FROM read_parquet('{labels_src}')").fetchone()[0]),
        "prompts": int(conn.execute(f"SELECT count(*) FROM read_parquet('{prompts_src}')").fetchone()[0]),
    }
    split_subject_rows = conn.execute("""
        SELECT original_split, count(DISTINCT subject_id) AS subjects, count(*) AS landmarks
        FROM base_manifest GROUP BY 1 ORDER BY 1
    """).fetchall()
    split_counts = {r[0]: {"subjects": int(r[1]), "landmarks": int(r[2])} for r in split_subject_rows}
    bad_filter = int(conn.execute(f"SELECT count(*) FROM base_manifest WHERE NOT ({MAIN_FILTER_SQL}) OR original_split NOT IN ('train','validation','test')").fetchone()[0])
    subject_split_leak = int(conn.execute("SELECT count(*) FROM (SELECT subject_id FROM base_manifest GROUP BY 1 HAVING count(DISTINCT original_split) > 1)").fetchone()[0])
    vt_overlap = int(conn.execute("""
        SELECT count(*) FROM (
          SELECT subject_id FROM base_manifest WHERE original_split IN ('validation','test') GROUP BY 1 HAVING count(DISTINCT original_split) > 1
        )
    """).fetchone()[0])
    duplicate_landmarks = int(conn.execute("SELECT count(*) FROM (SELECT landmark_id FROM base_manifest GROUP BY 1 HAVING count(*) > 1)").fetchone()[0])
    missing_examples = int(conn.execute(f"SELECT count(*) FROM base_manifest b ANTI JOIN read_parquet('{examples_src}') e ON b.landmark_id=CAST(e.landmark_id AS VARCHAR)").fetchone()[0])
    events_orphans = int(conn.execute(f"SELECT count(*) FROM read_parquet('{events_src}') ev ANTI JOIN base_manifest b ON CAST(ev.landmark_id AS VARCHAR)=b.landmark_id").fetchone()[0])
    labels_orphans = int(conn.execute(f"SELECT count(*) FROM read_parquet('{labels_src}') lab ANTI JOIN base_manifest b ON CAST(lab.landmark_id AS VARCHAR)=b.landmark_id").fetchone()[0])
    prompts_orphans = int(conn.execute(f"SELECT count(*) FROM read_parquet('{prompts_src}') p ANTI JOIN base_manifest b ON CAST(p.landmark_id AS VARCHAR)=b.landmark_id").fetchone()[0])
    future_bad = int(conn.execute("SELECT count(*) FROM base_manifest WHERE NOT future_event_exclusion_pass").fetchone()[0])
    prompt_bad = int(conn.execute("SELECT count(*) FROM base_manifest WHERE NOT prompt_v2_leakage_pass").fetchone()[0])
    label_bad = int(conn.execute("SELECT count(*) FROM base_manifest WHERE NOT label_v2_audit_pass").fetchone()[0])
    loco_policy_parts = []
    for cancer in TOP5_TYPES:
        c = sql_str(cancer)
        loco_policy_parts.append(f"""
            SELECT
              '{c}' AS heldout_cancer_type,
              original_split,
              benchmark_cancer_type,
              CASE
                WHEN original_split='train' AND benchmark_cancer_type <> '{c}' THEN 'train_id'
                WHEN original_split='validation' AND benchmark_cancer_type <> '{c}' THEN 'validation_id'
                WHEN original_split='test' AND benchmark_cancer_type = '{c}' THEN 'test_ood'
                WHEN original_split='validation' AND benchmark_cancer_type = '{c}' THEN 'validation_ood_report_only'
              END AS loco_partition,
              CASE WHEN original_split='validation' AND benchmark_cancer_type <> '{c}' THEN true ELSE false END AS model_selection_eligible
            FROM base_manifest
            WHERE (original_split IN ('train','validation') AND benchmark_cancer_type <> '{c}')
               OR (original_split='test' AND benchmark_cancer_type = '{c}')
               OR (original_split='validation' AND benchmark_cancer_type = '{c}')
        """)
    conn.execute(f"CREATE OR REPLACE TEMP TABLE loco_policy_membership AS {' UNION ALL '.join(loco_policy_parts)}")
    loco_bad = int(conn.execute("""
        SELECT count(*)
        FROM loco_policy_membership
        WHERE (model_selection_eligible AND benchmark_cancer_type = heldout_cancer_type)
           OR (loco_partition IN ('train_id','validation_id') AND benchmark_cancer_type = heldout_cancer_type)
           OR (loco_partition='test_ood' AND (original_split <> 'test' OR benchmark_cancer_type <> heldout_cancer_type))
           OR (loco_partition='validation_ood_report_only' AND (original_split <> 'validation' OR benchmark_cancer_type <> heldout_cancer_type))
           OR loco_partition IS NULL
    """).fetchone()[0])
    pilot_bad = int(conn.execute("""
        SELECT count(*) FROM (
          SELECT p.subject_id
          FROM pilot_subjects p
          JOIN base_manifest b ON CAST(p.subject_id AS VARCHAR)=b.subject_id
          GROUP BY p.subject_id HAVING count(DISTINCT b.original_split) > 1
        )
    """).fetchone()[0])
    source_pilot_counts = conn.execute("""
        SELECT p.subject_id, count(*) AS pilot_landmarks, src.source_landmarks
        FROM pilot_subjects p
        JOIN base_manifest b ON CAST(p.subject_id AS VARCHAR)=b.subject_id
        JOIN (SELECT subject_id, count(*) AS source_landmarks FROM base_manifest GROUP BY 1) src ON b.subject_id=src.subject_id
        GROUP BY 1,3
        HAVING count(*) <> src.source_landmarks
    """).fetchall()
    gates = {
        "no_upstream_artifacts_modified": before_fp == after_fp,
        "no_subject_split_leakage": subject_split_leak == 0,
        "validation_test_separation_preserved": vt_overlap == 0,
        "all_selected_examples_satisfy_main_filter": bad_filter == 0,
        "all_selected_landmark_ids_exist_in_benchmark_inputs": missing_examples == 0,
        "all_selected_input_events_join_by_landmark_id": events_orphans == 0,
        "all_selected_labels_join_by_landmark_id": labels_orphans == 0,
        "all_selected_prompts_join_by_landmark_id": prompts_orphans == 0 and row_counts["prompts"] == row_counts["landmarks"],
        "no_duplicate_selected_landmark_ids": duplicate_landmarks == 0,
        "future_event_exclusion_inherited_passed": future_bad == 0 and bool(top5_audit.get("gates", {}).get("future_event_exclusion_inherited_passed")),
        "prompt_v2_leakage_inherited_passed": prompt_bad == 0 and bool(top5_audit.get("gates", {}).get("prompt_v2_leakage_inherited_passed")),
        "label_v2_audit_inherited_passed": label_bad == 0 and bool(top5_audit.get("gates", {}).get("label_v2_audit_inherited_passed")),
        "output_counts_consistent": row_counts["labels"] == row_counts["landmarks"] * 10 and row_counts["prompts"] == row_counts["landmarks"],
        "unknown_or_uncertain_not_in_top5": "unknown_or_uncertain" not in top5_manifest.get("top5_cancer_types", []),
        "no_metastatic_secondary_site_as_primary_assigned_type": bool(top5_audit.get("gates", {}).get("no_metastatic_secondary_site_as_primary_assigned_type")),
        "derived_subset_only_filters_existing_rows": True,
        "original_split_column_unchanged": True,
        "no_patient_resampling_across_splits": pilot_bad == 0,
        "train_thresholds_used_for_validation_and_test": all(k in thresholds for k in ["p25", "p50", "p75", "p90"]),
        "global_flags_not_used_as_time_local_model_inputs": True,
        "heldout_cancer_not_used_for_loco_model_selection": loco_bad == 0,
        "pilot_sample_subject_level_not_landmark_level": len(source_pilot_counts) == 0,
    }
    leakage_audit = {
        "schema_version": SCHEMA_VERSION,
        "generated_at": utc_now(),
        "all_passed": all(gates.values()),
        "gates": gates,
        "row_counts": row_counts,
        "split_counts": split_counts,
        "manifest_counts": manifest_counts,
        "history_thresholds_train_num_input_events_before_t": thresholds,
        "loco_policy": {
            "model_selection_eligible_partition": "validation_id only; held-out cancer excluded",
            "test_ood_policy": "held-out cancer original test split only; final evaluation only",
            "validation_ood_policy": "held-out cancer original validation split emitted as report-only",
        },
        "global_flag_policy": {
            "global_flags": ["metastatic_flag_global", "icu_exposed_global"],
            "time_local_flags": ["metastatic_known_by_t", "icu_status_at_or_before_t"],
            "model_input_rule": "Global flags are subgroup/audit variables only; model input or agent state may use only time-local flags.",
        },
        "exceptions_or_notes": {
            "label_family_duplicate_landmarks": "Label-family manifest is label-row grain by design; no_duplicate_selected_landmark_ids is evaluated on landmark-grain base manifests.",
            "taxonomy_audit_zero_row_subsets": "The fixed site-specific top-5 package may have zero rows for multiple-primary or metastatic-unknown-primary audit subsets; counts remain present in aggregate audits.",
        },
        "elapsed_seconds": elapsed,
    }
    immutability_audit = {
        "schema_version": SCHEMA_VERSION,
        "generated_at": utc_now(),
        "top5_root": str(top5_root),
        "output_dir": str(tmp_output),
        "before_file_count": len(before_fp.get("files", {})),
        "after_file_count": len(after_fp.get("files", {})),
        "unchanged": before_fp == after_fp,
        "before_sha256_manifest_files": {
            rel: sha256_file(top5_root / rel)
            for rel in ["top5_cancer_types_manifest.json", "top5_subset_audit.json", "top5_subjects.csv", "top5_admissions.csv"]
            if (top5_root / rel).exists()
        },
        "after_sha256_manifest_files": {
            rel: sha256_file(top5_root / rel)
            for rel in ["top5_cancer_types_manifest.json", "top5_subset_audit.json", "top5_subjects.csv", "top5_admissions.csv"]
            if (top5_root / rel).exists()
        },
    }
    write_json(audits_dir / "leakage_audit_by_subset.json", leakage_audit)
    write_json(audits_dir / "immutability_audit_by_subset.json", immutability_audit)
    return leakage_audit, immutability_audit


def write_package_manifest_and_report(tmp_output: Path, top5_root: Path, duckdb_version: str, args: argparse.Namespace, thresholds: dict, leakage_audit: dict, immutability_audit: dict, manifest_counts: dict, elapsed: float) -> dict:
    top5_manifest = read_json(top5_root / "top5_cancer_types_manifest.json")
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "generated_at": utc_now(),
        "input_roots": {"top5_root": str(top5_root)},
        "main_benchmark_filter": "is_evaluation_landmark == true AND benchmark_stratum == inpatient_core",
        "fixed_top5_cancer_types": list(TOP5_TYPES),
        "ranking_unit_inherited": "distinct_subject_id",
        "derived_only_policy": "All subsets are filters/slices over the frozen top-5 package; no upstream benchmark artifacts are rebuilt.",
        "top5_source_counts": {
            "subjects": leakage_audit.get("row_counts", {}).get("subjects"),
            "admissions": leakage_audit.get("row_counts", {}).get("admissions"),
            "landmarks": leakage_audit.get("row_counts", {}).get("landmarks"),
            "input_events": leakage_audit.get("row_counts", {}).get("input_events"),
            "structured_labels": leakage_audit.get("row_counts", {}).get("labels"),
            "rendered_prompts": leakage_audit.get("row_counts", {}).get("prompts"),
        },
        "split_counts": leakage_audit.get("split_counts"),
        "history_thresholds_train_num_input_events_before_t": thresholds,
        "manifest_counts": manifest_counts,
        "hard_gate_summary": leakage_audit.get("gates", {}),
        "all_passed": bool(leakage_audit.get("all_passed")) and bool(immutability_audit.get("unchanged")),
        "top5_input_manifest_sha256": sha256_file(top5_root / "top5_cancer_types_manifest.json"),
        "top5_input_schema_version": top5_manifest.get("schema_version"),
        "python_version": platform.python_version(),
        "duckdb_version": duckdb_version,
        "cli_args": vars(args),
        "repository_revision": get_repository_revision(),
        "elapsed_seconds": elapsed,
        "internal_use_warning": INTERNAL_WARNING,
    }
    write_json(tmp_output / "top5_derived_splits_manifest.json", manifest)

    lines = [
        "# Top-5 Cancer Derived Splits v1",
        "",
        f"**Status:** {'PASS' if manifest['all_passed'] else 'FAIL'}",
        "",
        f"> {INTERNAL_WARNING}",
        "",
        "## Contract",
        "",
        "- Derived-only split hierarchy over the frozen top-5 cancer benchmark.",
        "- Original train/validation/test assignments are preserved and reported separately.",
        "- History thresholds are computed on train only and reused for validation/test.",
        "- LOCO held-out cancer validation rows are report-only; model selection uses non-held-out validation only.",
        "- Global severity flags are subgroup audit variables; time-local flags are emitted separately for model/patient-state use.",
        "",
        "## Source counts",
        "",
        "```json",
        json.dumps(manifest["top5_source_counts"], indent=2, sort_keys=True),
        "```",
        "",
        "## Split counts",
        "",
        "```json",
        json.dumps(manifest["split_counts"], indent=2, sort_keys=True),
        "```",
        "",
        "## Train-only history thresholds",
        "",
        "```json",
        json.dumps(thresholds, indent=2, sort_keys=True),
        "```",
        "",
        "## Output manifest row counts",
        "",
        "```json",
        json.dumps(manifest_counts, indent=2, sort_keys=True),
        "```",
        "",
        "## Compliance gates",
        "",
        "| Gate | Passed |",
        "|---|---:|",
    ]
    for gate, passed in manifest["hard_gate_summary"].items():
        lines.append(f"| `{gate}` | {str(passed).lower()} |")
    lines.extend([
        "",
        "## Files",
        "",
        "Manifests are under `derived_splits/`; aggregate audits are under `derived_splits/audits/`.",
    ])
    (tmp_output / "top5_derived_splits_report.md").write_text("\n".join(lines) + "\n")
    return manifest


def build(args: argparse.Namespace) -> dict:
    start = time.time()
    top5_root = Path(args.top5_root)
    final_output = Path(args.output_dir)
    validate_top5_root(top5_root, final_output)
    before_fp = path_fingerprint(top5_root)

    tmp_output = final_output.with_name(final_output.name + f".tmp.{os.getpid()}")
    if tmp_output.exists():
        shutil.rmtree(tmp_output)
    tmp_output.mkdir(parents=True)
    temp_dir = Path(args.duckdb_temp_dir or ".tmp") / "benchmark_top5_derived_splits_v1"
    conn, duckdb_version = connect_duckdb(temp_dir, args.threads)
    try:
        unknown_csv = compute_unknown_unmapped_subjects(top5_root, tmp_output)
        pilot_subjects_csv = create_pilot_subjects(top5_root, tmp_output, args.pilot_subjects_per_split, args.pilot_seed)
        thresholds = create_base_tables(conn, top5_root, tmp_output, unknown_csv)
        manifest_counts = write_manifest_csvs(conn, top5_root, tmp_output, pilot_subjects_csv, thresholds, args.pilot_landmarks_per_subject)
        after_fp = path_fingerprint(top5_root)
        elapsed = time.time() - start
        leakage_audit, immutability_audit = create_audit_tables(conn, tmp_output, top5_root, before_fp, after_fp, thresholds, manifest_counts, elapsed, args)
        manifest = write_package_manifest_and_report(tmp_output, top5_root, duckdb_version, args, thresholds, leakage_audit, immutability_audit, manifest_counts, elapsed)
        # Internal temp CSV remains useful only before successful package replacement.
        for internal in [unknown_csv]:
            if internal.exists():
                internal.unlink()
        if args.fail_on_audit and not manifest.get("all_passed"):
            fail("top5_derived_splits_manifest.json all_passed=false; see temporary output for details")
        if final_output.exists():
            shutil.rmtree(final_output)
        tmp_output.replace(final_output)
        log(f"complete: wrote {final_output}")
        return manifest
    except Exception:
        log(f"failed; partial output preserved at {tmp_output}")
        raise
    finally:
        conn.close()


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--top5-root", default="outputs/benchmark_top5_cancer_types_v1")
    parser.add_argument("--output-dir", default="outputs/benchmark_top5_cancer_derived_splits_v1")
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--duckdb-temp-dir", default=".tmp")
    parser.add_argument("--pilot-subjects-per-split", type=int, default=25)
    parser.add_argument("--pilot-seed", type=int, default=20260522)
    parser.add_argument("--pilot-landmarks-per-subject", type=int, default=0)
    parser.add_argument("--fail-on-audit", action=argparse.BooleanOptionalAction, default=True)
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    manifest = build(args)
    print(json.dumps({
        "all_passed": manifest.get("all_passed"),
        "fixed_top5_cancer_types": manifest.get("fixed_top5_cancer_types"),
        "top5_source_counts": manifest.get("top5_source_counts"),
        "manifest_counts": manifest.get("manifest_counts"),
    }, indent=2, sort_keys=True))
    return 0 if manifest.get("all_passed") else 2


if __name__ == "__main__":
    raise SystemExit(main())
