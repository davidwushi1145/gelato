#!/usr/bin/env python3
"""Build a safety-first semantic concept sidecar for the frozen top-5 cancer benchmark.

The first supported execution mode is report-only. It audits whether clinical
semantic enrichment can be safely introduced without mutating the frozen top-5
or derived-splits packages. External CCS/CCSR/RxNorm/RxClass assets are accepted
as explicit, checksummed inputs for future model-facing generation, but when
those assets are unavailable the builder emits only report-only audit artifacts
and no model-facing CCS/ATC concept tables.
"""
# ruff: noqa: E402
from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import json
import math
import os
import platform
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, NoReturn, Optional, Sequence, Tuple, cast

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from semantic_read_layer.adapters.medication import (
    extract_frozen_payload_source_time as read_layer_extract_frozen_payload_source_time,
    extract_medication_identifier_dict as read_layer_extract_medication_identifier,
    normalize_drug_name as read_layer_normalize_drug_name,
    normalize_ndc as read_layer_normalize_ndc,
    parse_payload_json as read_layer_parse_payload_json,
    parse_payload_timestamp_value as read_layer_parse_payload_timestamp_value,
    payload_value as read_layer_payload_value,
)
from semantic_read_layer.audit import (
    ensure_medication_asset_pack,
    run_full_medication_with_assets_preflight,
    run_medication_drug_name_inventory,
    run_medication_sample_read_layer_audit,
    run_medication_sample_with_assets_audit,
)
from semantic_read_layer.models import SemanticMode

SCHEMA_VERSION = "top5_semantic_concepts_v1"
SAMPLE1000_SCHEMA_VERSION = "medication_atc_sample1000_v1"
TOP5_SCHEMA_VERSION = "benchmark_top5_cancer_types_v1"
DERIVED_SCHEMA_VERSION = "benchmark_top5_derived_splits_v1"
TEMPORAL_SPLITS = ("train", "validation", "test")
PILOT_MEDICATION_SOURCE_TABLES = ("prescriptions", "pharmacy")
PILOT_SAMPLE_ARTIFACTS = (
    "frozen_medication_events_sample1000.parquet",
    "frozen_medication_events_sample1000_preview.csv",
    "sample1000_manifest.json",
    "sample1000_selection_audit.json",
    "sample1000_payload_coverage_preflight.json",
)
DEFAULT_PILOT_SAMPLE_RELATIVE_DIR = Path("pilot_samples") / "medication_atc_sample1000_v1"
MODEL_FACING_CCS_ATC_TABLES = (
    "concept_tables/landmark_medication_atc_concepts.parquet",
    "concept_tables/admission_diagnosis_ccs_concepts.parquet",
    "concept_tables/admission_procedure_ccs_concepts.parquet",
)
REPORT_ONLY_DOMAINS = ("diagnoses_icd", "procedures_icd", "microbiologyevents")
MODEL_FACING_SOURCE_TABLES = ("prescriptions", "pharmacy", "labevents", "transfers", "icustays")
BILLING_CODE_SOURCE_TABLES = ("diagnoses_icd", "procedures_icd")
INTERNAL_WARNING = (
    "Internal MIMIC-derived research sidecar only; report-only semantic audit by default; "
    "not public-release material and not clinical decision support."
)
RXCUI_PAYLOAD_KEYS = ("rxcui", "rx_cui", "rxnorm_rxcui", "rxnorm_cui")
NDC_PAYLOAD_KEYS = ("ndc", "ndc_code", "prod_strength_ndc", "product_ndc")
GSN_PAYLOAD_KEYS = ("gsn", "gsn_code")
DRUG_NAME_PAYLOAD_KEYS = ("drug", "drug_name", "medication", "medication_name", "name")
FROZEN_PAYLOAD_SOURCE_TIME_KEYS = (
    "starttime",
    "start_time",
    "charttime",
    "chart_time",
    "storetime",
    "event_time",
)
SELECTION_ALGORITHM_VERSION = "medication_atc_sample1000_hash_stratified_caps_v1"
REPORT_ONLY_OUTPUT_REPLACE_PATHS = (
    "semantic_concepts_manifest.json",
    "semantic_concepts_report.md",
    "audits",
    "concept_tables",
    "runtime",
)


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def log(message: str) -> None:
    print(f"[top5-semantic-concepts-v1] {datetime.now().strftime('%Y-%m-%dT%H:%M:%S')} {message}", file=sys.stderr, flush=True)


def fail(message: str) -> NoReturn:
    raise SystemExit(f"ERROR: {message}")


def import_duckdb():
    try:
        import duckdb  # type: ignore
    except ImportError:  # pragma: no cover
        fail("DuckDB is required. Use `uv run --with duckdb python ...` or install duckdb.")
    return duckdb


def sql_quote(path: Path | str) -> str:
    p_str = path.as_posix() if isinstance(path, Path) else str(path)
    return p_str.replace("'", "''")


def sql_str(value: Any) -> str:
    return str(value).replace("'", "''")


def write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, sort_keys=True, default=str) + "\n")


def read_json(path: Path) -> dict:
    return json.loads(path.read_text())


def write_csv(path: Path, rows: Sequence[dict], fieldnames: Sequence[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=list(fieldnames), extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            writer.writerow({k: row.get(k, "") for k in fieldnames})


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
    except (OSError, subprocess.CalledProcessError):
        return None


def required(path: Path, label: str) -> Path:
    if not path.exists():
        fail(f"Required {label} not found: {path}")
    return path


def ensure_output_safe(output_dir: Path, protected_roots: Sequence[Path]) -> None:
    resolved = output_dir.resolve()
    if resolved == Path("/"):
        fail("Refusing to use filesystem root as output directory")
    for root in protected_roots:
        root_resolved = root.resolve()
        if resolved == root_resolved:
            fail(f"Output directory must not equal protected root: {root}")
        inside_protected_root = True
        try:
            resolved.relative_to(root_resolved)
        except ValueError:
            inside_protected_root = False
        if inside_protected_root:
            fail(f"Output directory must not be inside protected immutable root {root}: {output_dir}")
        try:
            root_resolved.relative_to(resolved)
        except ValueError:
            continue
        else:
            fail(f"Output directory must not contain protected immutable root {root}: {output_dir}")


def reset_report_only_output_dir(output_dir: Path, *, preserve_pilot_samples: bool) -> None:
    """Reset generated sidecar files without deleting sibling pilot sample directories."""
    if not output_dir.exists():
        output_dir.mkdir(parents=True, exist_ok=True)
        return
    if not preserve_pilot_samples:
        shutil.rmtree(output_dir)
        output_dir.mkdir(parents=True, exist_ok=True)
        return
    output_dir.mkdir(parents=True, exist_ok=True)
    for rel in REPORT_ONLY_OUTPUT_REPLACE_PATHS:
        path = output_dir / rel
        if path.is_dir():
            shutil.rmtree(path, ignore_errors=True)
        elif path.exists():
            path.unlink(missing_ok=True)


def read_required_manifest(path: Path, expected_schema_version: str, label: str) -> dict:
    manifest_path = required(path, label)
    manifest = read_json(manifest_path)
    actual_schema = manifest.get("schema_version")
    all_passed = manifest.get("all_passed")
    check = {
        "path": str(manifest_path),
        "expected_schema_version": expected_schema_version,
        "schema_version": actual_schema,
        "schema_version_ok": actual_schema == expected_schema_version,
        "all_passed": all_passed,
        "all_passed_ok": all_passed is True,
    }
    if not check["schema_version_ok"]:
        fail(f"{label} schema_version mismatch: expected {expected_schema_version}, got {actual_schema!r}")
    if not check["all_passed_ok"]:
        fail(f"{label} does not report all_passed=true: {manifest_path}")
    return check


def nested_get(data: dict, path: Sequence[str]) -> Any:
    current: Any = data
    for part in path:
        if not isinstance(current, dict) or part not in current:
            return None
        current = current[part]
    return current


def normalize_manifest_path(raw: Any, invocation_cwd: Path) -> Optional[Path]:
    if raw is None or str(raw).strip() == "":
        return None
    path = Path(str(raw))
    if not path.is_absolute():
        path = invocation_cwd / path
    return path.resolve()


def validate_derived_top5_root_reference(derived_manifest: dict, supplied_top5_root: Path, invocation_cwd: Path) -> dict:
    expected = supplied_top5_root.resolve()
    checks = []
    fields = [
        ("input_roots.top5_root", ("input_roots", "top5_root")),
        ("cli_args.top5_root", ("cli_args", "top5_root")),
    ]
    for label, parts in fields:
        raw = nested_get(derived_manifest, parts)
        normalized = normalize_manifest_path(raw, invocation_cwd)
        present = normalized is not None
        matches = bool(present and normalized == expected)
        checks.append({
            "field": label,
            "present": present,
            "raw_value": "" if raw is None else str(raw),
            "normalized_value": "" if normalized is None else str(normalized),
            "matches_supplied_top5_root": matches,
        })
    present_checks = [check for check in checks if check["present"]]
    if not present_checks:
        fail(
            "Derived manifest root resolution gate failed: neither input_roots.top5_root nor "
            "cli_args.top5_root is present; refusing sample extraction before writing artifacts."
        )
    mismatches = [check for check in present_checks if not check["matches_supplied_top5_root"]]
    if mismatches:
        details = "; ".join(f"{m['field']}={m['raw_value']!r} normalized={m['normalized_value']!r}" for m in mismatches)
        fail(
            "Derived manifest root resolution gate failed: manifest top5_root does not match supplied "
            f"--top5-root {supplied_top5_root}. Mismatches: {details}"
        )
    return {
        "supplied_top5_root": str(supplied_top5_root),
        "supplied_top5_root_resolved": str(expected),
        "checks": checks,
        "all_present_fields_match": True,
        "both_nested_fields_absent": False,
    }


def resolve_pilot_sample_output_dir(args: argparse.Namespace, output_dir: Path) -> Path:
    raw = args.pilot_sample_output_dir
    sample_dir = Path(raw) if raw is not None else output_dir / DEFAULT_PILOT_SAMPLE_RELATIVE_DIR
    sample_resolved = sample_dir.resolve()
    output_resolved = output_dir.resolve()
    try:
        sample_resolved.relative_to(output_resolved)
    except ValueError:
        fail(f"Pilot sample output dir must be inside --output-dir: {sample_dir}")
    return sample_dir


def fail_if_preexisting_model_facing_tables(*roots: Path) -> None:
    seen: set[str] = set()
    for root in roots:
        if not root.exists():
            continue
        for rel in MODEL_FACING_CCS_ATC_TABLES:
            path = root / rel
            if path.exists():
                seen.add(str(path))
        for path in root.rglob("landmark_medication_atc_concepts.parquet"):
            if path.exists():
                seen.add(str(path))
    if seen:
        fail("Sample mode refuses to delete or ignore pre-existing model-facing ATC/CCS tables: " + ", ".join(sorted(seen)))


def parquet_source(path: Path, split: Optional[str] = None) -> str:
    required(path, path.name)
    if path.is_dir():
        if split and (path / f"{split}.parquet").exists():
            return sql_quote(path / f"{split}.parquet")
        return sql_quote(path / "*.parquet")
    return sql_quote(path)


def path_fingerprint(path: Path) -> dict:
    """Stable-ish tree fingerprint for mutation detection without hashing huge parquet trees."""
    if not path.exists():
        return {"exists": False, "files": {}, "file_count": 0, "total_size": 0}
    if path.is_file():
        stat = path.stat()
        return {
            "exists": True,
            "file_count": 1,
            "total_size": stat.st_size,
            "files": {path.name: {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns}},
        }
    files: Dict[str, dict] = {}
    total_size = 0
    for child in sorted(p for p in path.rglob("*") if p.is_file()):
        if child.name.startswith("._") or child.name == ".DS_Store":
            continue
        stat = child.stat()
        total_size += stat.st_size
        files[child.relative_to(path).as_posix()] = {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns}
    return {"exists": True, "file_count": len(files), "total_size": total_size, "files": files}


def compare_fingerprints(before: dict, after: dict) -> bool:
    return before == after


def emitted_model_facing_ccs_atc_tables(output_dir: Path) -> List[str]:
    return [rel for rel in MODEL_FACING_CCS_ATC_TABLES if (output_dir / rel).exists()]


def artifact_kind(relpath: str) -> str:
    if relpath.endswith("frozen_medication_events_sample1000.parquet"):
        return "pilot_input_sample"
    if relpath.endswith("frozen_medication_events_sample1000_preview.csv"):
        return "pilot_input_sample_preview"
    if "sample1000_" in relpath or relpath.endswith("sample1000_manifest.json"):
        return "audit_only"
    if relpath in MODEL_FACING_CCS_ATC_TABLES:
        return "model_facing_feature"
    if relpath.startswith("audits/"):
        return "audit_only"
    if relpath == "semantic_concepts_report.md":
        return "human_report"
    if relpath == "semantic_concepts_manifest.json":
        return "manifest"
    if relpath.startswith("concept_tables/"):
        return "audit_only"
    return "metadata"


def artifact_catalog(output_files: Sequence[str]) -> List[dict]:
    catalog = []
    for path in sorted(output_files):
        kind = artifact_kind(path)
        catalog.append({"path": path, "artifact_kind": kind, "model_facing_feature": kind == "model_facing_feature"})
    return catalog


def normalize_icd_code(code: Any) -> str:
    """Normalize presentation-only punctuation while preserving leading zeros."""
    if code is None:
        return ""
    value = str(code).strip().upper().replace(".", "")
    return re.sub(r"\s+", "", value)


def normalize_ndc(ndc: Any) -> str:
    """Compatibility wrapper delegated to the schema-on-read medication adapter."""
    return read_layer_normalize_ndc(ndc)


def normalize_drug_name(value: Any) -> str:
    """Compatibility wrapper delegated to the schema-on-read medication adapter."""
    return read_layer_normalize_drug_name(value)


def parse_payload_json(payload: Any) -> dict:
    """Compatibility wrapper delegated to the schema-on-read medication adapter."""
    return read_layer_parse_payload_json(payload)


def payload_value(payload: dict, keys: Sequence[str]) -> str:
    """Compatibility wrapper delegated to the schema-on-read medication adapter."""
    return read_layer_payload_value(payload, keys)


def parse_payload_timestamp_value(value: Any) -> Optional[datetime]:
    """Compatibility wrapper delegated to the schema-on-read medication adapter."""
    return read_layer_parse_payload_timestamp_value(value)


def extract_frozen_payload_source_time(payload: Any) -> Tuple[Optional[datetime], str]:
    """Compatibility wrapper delegated to the schema-on-read medication adapter."""
    return read_layer_extract_frozen_payload_source_time(payload)


def extract_medication_identifier(payload: Any) -> dict:
    """Compatibility wrapper for sample1000 using the read-layer identifier extractor."""
    identifier = dict(read_layer_extract_medication_identifier(payload))
    # Keep the historical sample1000 schema stable by serializing absent RxCUI as
    # an empty string while the runtime package may use None internally.
    if identifier.get("rxnorm_rxcui") is None:
        identifier["rxnorm_rxcui"] = ""
    if identifier.get("original_code") is None:
        identifier["original_code"] = ""
    if identifier.get("normalized_code") is None:
        identifier["normalized_code"] = ""
    return identifier


def stable_slug(value: Any) -> str:
    text = str(value or "").strip().lower()
    text = re.sub(r"[^a-z0-9]+", "_", text).strip("_")
    return text or "unknown"


def file_header(path: Path) -> List[str]:
    if not path.exists() or path.is_dir():
        return []
    opener = gzip.open if path.suffix == ".gz" else open
    try:
        with opener(path, "rt", newline="") as f:  # type: ignore[arg-type]
            reader = csv.reader(f)
            return next(reader, [])
    except (OSError, EOFError, gzip.BadGzipFile, UnicodeDecodeError, csv.Error):
        return []


def csv_line_count_if_small(path: Path, max_bytes: int = 20_000_000) -> Optional[int]:
    """Count small CSV rows for fixtures; avoid expensive full scans of huge raw MIMIC files."""
    if not path.exists() or path.is_dir():
        return None
    try:
        if path.stat().st_size > max_bytes:
            return None
        opener = gzip.open if path.suffix == ".gz" else open
        with opener(path, "rt", newline="") as f:  # type: ignore[arg-type]
            # subtract header if present
            count = sum(1 for _ in f)
        return max(0, count - 1)
    except (OSError, EOFError, gzip.BadGzipFile, UnicodeDecodeError, csv.Error):
        return None


def connect_duckdb(temp_dir: Path, threads: int):
    duckdb = import_duckdb()
    conn = duckdb.connect(database=":memory:")
    conn.execute(f"PRAGMA threads={int(threads)}")
    conn.execute("PRAGMA preserve_insertion_order=false")
    temp_dir.mkdir(parents=True, exist_ok=True)
    conn.execute(f"PRAGMA temp_directory='{sql_quote(temp_dir)}'")
    return conn, duckdb


def mapping_asset_records(args: argparse.Namespace) -> List[dict]:
    specs = [
        ("ccs_icd9_dx", args.ccs_icd9_dx, True),
        ("ccs_icd9_pr", args.ccs_icd9_pr, True),
        ("ccsr_icd10_dx", args.ccsr_icd10_dx, True),
        ("ccsr_icd10_pcs", args.ccsr_icd10_pcs, True),
        ("rxnorm_dir", args.rxnorm_dir, False),
        ("rxclass_atc_cache", args.rxclass_atc_cache, False),
    ]
    records: List[dict] = []
    for name, raw_path, required_for_full in specs:
        if raw_path is None:
            records.append({
                "asset": name,
                "path": "",
                "required_for_full_model_facing": required_for_full,
                "exists": False,
                "sha256": "",
                "size_bytes": "",
                "status": "missing",
            })
            continue
        path = Path(raw_path)
        exists = path.exists()
        sha = ""
        size: Any = ""
        if exists and path.is_file():
            sha = sha256_file(path)
            size = path.stat().st_size
        elif exists and path.is_dir():
            fp = path_fingerprint(path)
            size = fp.get("total_size", "")
            sha = hashlib.sha256(json.dumps(fp, sort_keys=True).encode()).hexdigest()
        records.append({
            "asset": name,
            "path": str(path),
            "required_for_full_model_facing": required_for_full,
            "exists": exists,
            "sha256": sha,
            "size_bytes": size,
            "status": "present" if exists else "missing",
        })
    return records


def validate_mode(args: argparse.Namespace, asset_records: Sequence[dict]) -> dict:
    rx_present = any(r["asset"] in {"rxnorm_dir", "rxclass_atc_cache"} and r["exists"] for r in asset_records)
    required_missing = [r["asset"] for r in asset_records if r["required_for_full_model_facing"] and not r["exists"]]
    if args.report_only_no_external_assets:
        return {
            "mode": "report_only_no_external_assets",
            "model_facing_generation_enabled": False,
            "external_assets_ready": False,
            "missing_assets": required_missing + ([] if rx_present else ["rxnorm_dir_or_rxclass_atc_cache"]),
            "mode_gate_passed": True,
        }
    if required_missing or not rx_present:
        missing = required_missing + ([] if rx_present else ["rxnorm_dir_or_rxclass_atc_cache"])
        fail(
            "External mapping assets are required for non-report-only semantic concept generation. "
            f"Missing: {', '.join(missing)}. Use --report-only-no-external-assets to emit audit-only artifacts."
        )
    return {
        "mode": "external_assets_validated_report_only",
        "model_facing_generation_enabled": False,
        "external_assets_ready": True,
        "missing_assets": [],
        "mode_gate_passed": True,
        "note": "Assets were validated/checksummed, but this safety-first implementation emits no model-facing CCS/ATC features yet.",
    }


def raw_table_status(hosp_root: Path) -> List[dict]:
    table_files = {
        "diagnoses_icd": "diagnoses_icd.csv.gz",
        "d_icd_diagnoses": "d_icd_diagnoses.csv.gz",
        "procedures_icd": "procedures_icd.csv.gz",
        "d_icd_procedures": "d_icd_procedures.csv.gz",
        "prescriptions": "prescriptions.csv.gz",
        "pharmacy": "pharmacy.csv.gz",
        "labevents": "labevents.csv.gz",
        "d_labitems": "d_labitems.csv.gz",
        "microbiologyevents": "microbiologyevents.csv.gz",
        "transfers": "transfers.csv.gz",
    }
    rows = []
    for domain, rel in table_files.items():
        path = hosp_root / rel
        rows.append({
            "domain": domain,
            "path": str(path),
            "exists": path.exists(),
            "header": "|".join(file_header(path)),
            "small_file_row_count": csv_line_count_if_small(path),
            "report_only_default": domain in REPORT_ONLY_DOMAINS,
        })
    return rows


def setup_views(conn: Any, top5_root: Path) -> None:
    input_events = parquet_source(top5_root / "benchmark_input_events_top5.parquet")
    landmarks = parquet_source(top5_root / "top5_landmarks.parquet")
    conn.execute(
        f"""
        CREATE OR REPLACE VIEW input_events AS
        SELECT
          CAST(landmark_id AS VARCHAR) AS landmark_id,
          CAST(event_source_table AS VARCHAR) AS event_source_table,
          CAST(event_id AS VARCHAR) AS event_id,
          CAST(subject_id AS VARCHAR) AS subject_id,
          CAST(hadm_id AS VARCHAR) AS hadm_id,
          CAST(stay_id AS VARCHAR) AS stay_id,
          CAST(event_available_time AS TIMESTAMP) AS event_available_time,
          CAST(event_original_time_column AS VARCHAR) AS event_original_time_column,
          CAST(source_time_quality AS VARCHAR) AS source_time_quality,
          CAST(event_payload_json AS VARCHAR) AS event_payload_json,
          CAST(included_in_prompt AS BOOLEAN) AS included_in_prompt,
          CAST(source_rank AS INTEGER) AS source_rank,
          CAST(provenance_hash AS VARCHAR) AS provenance_hash
        FROM read_parquet('{input_events}')
        """
    )
    conn.execute(
        f"""
        CREATE OR REPLACE VIEW landmarks AS
        SELECT
          CAST(landmark_id AS VARCHAR) AS landmark_id,
          CAST(subject_id AS VARCHAR) AS landmark_subject_id,
          CAST(hadm_id AS VARCHAR) AS landmark_hadm_id,
          CAST(temporal_split AS VARCHAR) AS temporal_split,
          CAST(landmark_time AS TIMESTAMP) AS landmark_time,
          CAST(benchmark_cancer_type AS VARCHAR) AS benchmark_cancer_type
        FROM read_parquet('{landmarks}')
        """
    )
    conn.execute(
        """
        CREATE OR REPLACE VIEW input_events_with_landmarks AS
        SELECT
          e.*,
          l.temporal_split,
          l.landmark_time,
          l.benchmark_cancer_type,
          CASE
            WHEN e.included_in_prompt IS TRUE AND e.event_available_time <= l.landmark_time THEN TRUE
            ELSE FALSE
          END AS prompt_temporal_gate_pass
        FROM input_events e
        LEFT JOIN landmarks l USING (landmark_id)
        """
    )


def collect_event_coverage(conn: Any) -> Tuple[List[dict], dict]:
    rows = conn.execute(
        """
        SELECT
          COALESCE(temporal_split, 'unknown') AS split,
          COALESCE(benchmark_cancer_type, 'unknown') AS benchmark_cancer_type,
          event_source_table,
          COUNT(*) AS frozen_input_event_rows,
          SUM(CASE WHEN included_in_prompt THEN 1 ELSE 0 END) AS prompt_visible_rows,
          SUM(CASE WHEN included_in_prompt AND prompt_temporal_gate_pass THEN 1 ELSE 0 END) AS prompt_temporal_pass_rows,
          SUM(CASE WHEN included_in_prompt AND NOT prompt_temporal_gate_pass THEN 1 ELSE 0 END) AS prompt_temporal_violation_rows,
          COUNT(DISTINCT landmark_id) AS distinct_landmarks,
          COUNT(DISTINCT subject_id) AS distinct_subjects
        FROM input_events_with_landmarks
        GROUP BY 1, 2, 3
        ORDER BY 1, 2, 3
        """
    ).fetchall()
    fieldnames = [d[0] for d in conn.description]
    coverage = [dict(zip(fieldnames, row)) for row in rows]
    summary_row = conn.execute(
        """
        SELECT
          COUNT(*) AS total_input_event_rows,
          COUNT(DISTINCT landmark_id) AS distinct_event_landmarks,
          SUM(CASE WHEN included_in_prompt THEN 1 ELSE 0 END) AS prompt_visible_rows,
          SUM(CASE WHEN included_in_prompt AND NOT prompt_temporal_gate_pass THEN 1 ELSE 0 END) AS prompt_temporal_violation_rows,
          SUM(CASE WHEN event_source_table IN ('diagnoses_icd','procedures_icd') AND included_in_prompt THEN 1 ELSE 0 END) AS billing_code_prompt_visible_rows,
          SUM(CASE WHEN event_source_table IN ('diagnoses_icd','procedures_icd') THEN 1 ELSE 0 END) AS billing_code_any_rows
        FROM input_events_with_landmarks
        """
    ).fetchone()
    summary_fields = [d[0] for d in conn.description]
    return coverage, dict(zip(summary_fields, summary_row))


def write_typed_parquet(conn: Any, rows: Sequence[dict], path: Path, schema: Sequence[Tuple[str, str]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    table = f"tmp_write_{hashlib.sha256(str(path).encode()).hexdigest()[:16]}"
    conn.execute(f"DROP TABLE IF EXISTS {table}")
    cols = ", ".join(f"{name} {typ}" for name, typ in schema)
    conn.execute(f"CREATE TEMP TABLE {table} ({cols})")
    if rows:
        placeholders = ", ".join(["?"] * len(schema))
        conn.executemany(f"INSERT INTO {table} VALUES ({placeholders})", [[row.get(name) for name, _ in schema] for row in rows])
    conn.execute(f"COPY {table} TO '{sql_quote(path)}' (FORMAT PARQUET)")
    conn.execute(f"DROP TABLE {table}")


def largest_remainder_quotas(counts: Sequence[dict], target: int, count_field: str = "eligible_count") -> List[dict]:
    total_available = sum(int(row.get(count_field) or 0) for row in counts)
    target = max(0, min(int(target), total_available))
    if target == 0 or total_available == 0:
        return [{**row, "quota": 0} for row in counts]
    allocated = []
    used = 0
    for row in counts:
        available = int(row.get(count_field) or 0)
        ideal = target * available / total_available
        quota = min(available, int(math.floor(ideal)))
        used += quota
        allocated.append({**row, "quota": quota, "_remainder": ideal - quota})
    remaining = target - used
    while remaining > 0:
        progressed = False
        for row in sorted(allocated, key=lambda r: (-float(r["_remainder"]), str(r.get("split", "")), str(r.get("benchmark_cancer_type", "")), str(r.get("source_event_table", "")))):
            if remaining <= 0:
                break
            available = int(row.get(count_field) or 0)
            if int(row["quota"]) < available:
                row["quota"] = int(row["quota"]) + 1
                remaining -= 1
                progressed = True
        if not progressed:
            break
    return [{k: v for k, v in row.items() if k != "_remainder"} for row in allocated]


def split_sample_targets(split_counts: dict, requested_size: int) -> dict:
    requested_size = max(0, int(requested_size))
    available_total = sum(int(v) for v in split_counts.values())
    if requested_size == 0 or available_total == 0:
        return {split: 0 for split in split_counts}
    known_splits = set(TEMPORAL_SPLITS)
    if known_splits.issubset(set(split_counts)):
        train = min(int(split_counts.get("train", 0)), int(math.floor(requested_size * 0.8)))
        validation = min(int(split_counts.get("validation", 0)), int(math.floor(requested_size * 0.1)))
        test = min(int(split_counts.get("test", 0)), requested_size - train - validation)
        targets = {"train": train, "validation": validation, "test": test}
        remaining = min(requested_size, available_total) - sum(targets.values())
        for split in sorted(split_counts, key=lambda s: (s not in TEMPORAL_SPLITS, s)):
            if remaining <= 0:
                break
            capacity = int(split_counts[split]) - targets.get(split, 0)
            if capacity <= 0:
                continue
            add = min(capacity, remaining)
            targets[split] = targets.get(split, 0) + add
            remaining -= add
        return {split: targets.get(split, 0) for split in split_counts}
    rows = [{"split": split, "eligible_count": count} for split, count in split_counts.items()]
    return {row["split"]: int(row["quota"]) for row in largest_remainder_quotas(rows, requested_size)}


def compute_cap_violations(rows: Sequence[dict], max_per_landmark: int, max_per_subject: int) -> dict:
    landmark_counts: Dict[str, int] = {}
    subject_counts: Dict[str, int] = {}
    for row in rows:
        landmark = str(row.get("landmark_id") or "")
        subject = str(row.get("subject_id") or "")
        landmark_counts[landmark] = landmark_counts.get(landmark, 0) + 1
        subject_counts[subject] = subject_counts.get(subject, 0) + 1
    landmark_violations = {k: v for k, v in landmark_counts.items() if v > max_per_landmark}
    subject_violations = {k: v for k, v in subject_counts.items() if v > max_per_subject}
    return {
        "max_events_per_landmark": max(landmark_counts.values(), default=0),
        "max_events_per_subject": max(subject_counts.values(), default=0),
        "landmark_cap_violation_count": len(landmark_violations),
        "subject_cap_violation_count": len(subject_violations),
        "cap_violations": len(landmark_violations) + len(subject_violations),
    }


def prepare_medication_sample_views(conn: Any, args: argparse.Namespace) -> dict:
    seed = int(args.pilot_sampling_seed)
    max_landmark = int(args.pilot_max_events_per_landmark)
    max_subject = int(args.pilot_max_events_per_subject)
    conn.execute("DROP TABLE IF EXISTS medication_eligible_pre_caps")
    conn.execute("DROP TABLE IF EXISTS medication_landmark_capped")
    conn.execute("DROP TABLE IF EXISTS medication_cap_eligible")
    conn.execute(
        f"""
        CREATE TEMP TABLE medication_eligible_pre_caps AS
        SELECT
          e.landmark_id,
          e.subject_id,
          e.hadm_id,
          e.stay_id,
          l.temporal_split AS split,
          COALESCE(l.benchmark_cancer_type, 'unknown') AS benchmark_cancer_type,
          e.event_id AS source_event_id,
          e.event_source_table AS source_event_table,
          e.event_available_time AS source_event_time,
          'alias_event_available_time' AS source_event_time_policy,
          e.event_available_time,
          l.landmark_time,
          e.included_in_prompt,
          e.source_time_quality,
          e.source_rank,
          e.event_payload_json,
          e.provenance_hash AS source_provenance_hash,
          md5(
            CAST({seed} AS VARCHAR) || '|' ||
            COALESCE(e.landmark_id, '') || '|' ||
            COALESCE(e.event_source_table, '') || '|' ||
            COALESCE(e.event_id, '') || '|' ||
            COALESCE(e.provenance_hash, '') || '|' ||
            COALESCE(CAST(e.source_rank AS VARCHAR), '') || '|' ||
            md5(COALESCE(e.event_payload_json, ''))
          ) AS stable_hash,
          md5(
            COALESCE(e.landmark_id, '') || '|' ||
            COALESCE(e.event_source_table, '') || '|' ||
            COALESCE(e.event_id, '') || '|' ||
            COALESCE(e.provenance_hash, '') || '|' ||
            COALESCE(CAST(e.source_rank AS VARCHAR), '') || '|' ||
            md5(COALESCE(e.event_payload_json, ''))
          ) AS source_row_key
        FROM input_events e
        INNER JOIN landmarks l USING (landmark_id)
        WHERE e.event_source_table IN ('prescriptions', 'pharmacy')
          AND e.included_in_prompt IS TRUE
          AND e.event_available_time <= l.landmark_time
        """
    )
    conn.execute(
        """
        CREATE TEMP TABLE medication_landmark_capped AS
        SELECT *
        FROM (
          SELECT
            *,
            ROW_NUMBER() OVER (
              PARTITION BY landmark_id
              ORDER BY stable_hash, source_event_table, source_event_id, source_provenance_hash
            ) AS landmark_cap_rank
          FROM medication_eligible_pre_caps
        )
        WHERE landmark_cap_rank <= ?
        """,
        [max_landmark],
    )
    conn.execute(
        """
        CREATE TEMP TABLE medication_cap_eligible AS
        SELECT *
        FROM (
          SELECT
            *,
            ROW_NUMBER() OVER (
              PARTITION BY subject_id
              ORDER BY stable_hash, landmark_id, source_event_table, source_event_id, source_provenance_hash
            ) AS subject_cap_rank
          FROM medication_landmark_capped
        )
        WHERE subject_cap_rank <= ?
        """,
        [max_subject],
    )
    counts_row = conn.execute(
        """
        SELECT
          (SELECT COUNT(*) FROM input_events) AS total_frozen_event_rows,
          (SELECT COUNT(*) FROM input_events WHERE event_source_table IN ('prescriptions', 'pharmacy')) AS medication_source_rows,
          (SELECT COUNT(*) FROM input_events e INNER JOIN landmarks l USING (landmark_id) WHERE e.event_source_table IN ('prescriptions', 'pharmacy')) AS joinable_medication_source_rows,
          (SELECT COUNT(*) FROM input_events e INNER JOIN landmarks l USING (landmark_id) WHERE e.event_source_table IN ('prescriptions', 'pharmacy') AND e.included_in_prompt IS TRUE) AS prompt_visible_medication_rows,
          (SELECT COUNT(*) FROM medication_eligible_pre_caps) AS eligible_before_hard_caps_count,
          (SELECT COUNT(*) FROM medication_cap_eligible) AS eligible_after_hard_caps_count,
          (SELECT COUNT(*) FROM input_events e INNER JOIN landmarks l USING (landmark_id) WHERE e.event_source_table IN ('prescriptions', 'pharmacy') AND e.included_in_prompt IS TRUE AND e.event_available_time > l.landmark_time) AS temporal_ineligible_medication_rows,
          (SELECT COUNT(*) FROM input_events e INNER JOIN landmarks l USING (landmark_id) WHERE e.event_source_table IN ('prescriptions', 'pharmacy') AND COALESCE(e.included_in_prompt, FALSE) IS FALSE) AS not_prompt_visible_medication_rows
        """
    ).fetchone()
    fields = [d[0] for d in conn.description]
    counts = dict(zip(fields, counts_row))
    counts["cap_excluded_count"] = int(counts["eligible_before_hard_caps_count"] or 0) - int(counts["eligible_after_hard_caps_count"] or 0)
    return counts


def fetch_counts(conn: Any, query: str) -> List[dict]:
    rows = conn.execute(query).fetchall()
    fields = [d[0] for d in conn.description]
    return [dict(zip(fields, row)) for row in rows]


def write_quota_table(conn: Any, quota_rows: Sequence[dict]) -> None:
    conn.execute("DROP TABLE IF EXISTS pilot_stratum_quotas")
    conn.execute(
        """
        CREATE TEMP TABLE pilot_stratum_quotas (
          split VARCHAR,
          benchmark_cancer_type VARCHAR,
          source_event_table VARCHAR,
          eligible_count BIGINT,
          quota BIGINT
        )
        """
    )
    if quota_rows:
        conn.executemany(
            "INSERT INTO pilot_stratum_quotas VALUES (?, ?, ?, ?, ?)",
            [
                [
                    row.get("split"),
                    row.get("benchmark_cancer_type"),
                    row.get("source_event_table"),
                    int(row.get("eligible_count") or 0),
                    int(row.get("quota") or 0),
                ]
                for row in quota_rows
            ],
        )


def select_medication_sample(conn: Any, requested_size: int, split_targets: dict, stratum_quotas: Sequence[dict]) -> List[dict]:
    write_quota_table(conn, stratum_quotas)
    conn.execute("DROP TABLE IF EXISTS pilot_sample_first_pass")
    conn.execute("DROP TABLE IF EXISTS pilot_sample_fill")
    conn.execute("DROP TABLE IF EXISTS pilot_sample_selected")
    conn.execute(
        """
        CREATE TEMP TABLE pilot_sample_first_pass AS
        SELECT
          ranked.landmark_id,
          ranked.subject_id,
          ranked.hadm_id,
          ranked.stay_id,
          ranked.split,
          ranked.benchmark_cancer_type,
          ranked.source_event_id,
          ranked.source_event_table,
          ranked.source_event_time,
          ranked.source_event_time_policy,
          ranked.event_available_time,
          ranked.landmark_time,
          ranked.included_in_prompt,
          ranked.source_time_quality,
          ranked.source_rank,
          ranked.event_payload_json,
          ranked.source_provenance_hash,
          ranked.stable_hash,
          ranked.source_row_key,
          ranked.landmark_cap_rank,
          ranked.subject_cap_rank,
          'stratified_quota' AS sample_reason
        FROM (
          SELECT
            c.*,
            ROW_NUMBER() OVER (
              PARTITION BY c.split, c.benchmark_cancer_type, c.source_event_table
              ORDER BY c.stable_hash, c.landmark_id, c.source_event_id, c.source_provenance_hash
            ) AS stratum_rank
          FROM medication_cap_eligible c
        ) ranked
        INNER JOIN pilot_stratum_quotas q
          ON ranked.split = q.split
         AND ranked.benchmark_cancer_type = q.benchmark_cancer_type
         AND ranked.source_event_table = q.source_event_table
        WHERE ranked.stratum_rank <= q.quota
        """
    )
    first_count = int(conn.execute("SELECT COUNT(*) FROM pilot_sample_first_pass").fetchone()[0] or 0)
    fill_needed = max(0, int(requested_size) - first_count)
    conn.execute(
        """
        CREATE TEMP TABLE pilot_sample_fill AS
        SELECT
          c.*,
          'deterministic_spillover_fill' AS sample_reason
        FROM medication_cap_eligible c
        LEFT JOIN pilot_sample_first_pass s USING (source_row_key)
        WHERE s.source_row_key IS NULL
        ORDER BY c.stable_hash, c.landmark_id, c.source_event_id, c.source_provenance_hash
        LIMIT ?
        """,
        [fill_needed],
    )
    conn.execute(
        """
        CREATE TEMP TABLE pilot_sample_selected AS
        SELECT
          *,
          ROW_NUMBER() OVER (
            ORDER BY
              CASE split WHEN 'train' THEN 0 WHEN 'validation' THEN 1 WHEN 'test' THEN 2 ELSE 3 END,
              sample_reason,
              stable_hash,
              landmark_id,
              source_event_table,
              source_event_id,
              source_provenance_hash
          ) AS sample_rank
        FROM (
          SELECT * FROM pilot_sample_first_pass
          UNION ALL
          SELECT * FROM pilot_sample_fill
        )
        ORDER BY sample_rank
        """
    )
    rows = fetch_counts(
        conn,
        """
        SELECT
          landmark_id,
          subject_id,
          hadm_id,
          stay_id,
          split,
          benchmark_cancer_type,
          source_event_id,
          source_event_table,
          source_event_time,
          source_event_time_policy,
          event_available_time,
          landmark_time,
          included_in_prompt,
          source_time_quality,
          source_rank,
          event_payload_json,
          source_provenance_hash,
          sample_rank,
          sample_reason
        FROM pilot_sample_selected
        ORDER BY sample_rank
        """,
    )
    for row in rows:
        row["sampling_seed"] = None  # filled by caller after identifier extraction
    return rows


def coverage_preflight(sample_rows: Sequence[dict], requested_size: int, thresholds: dict, selection_counts: dict) -> dict:
    identifier_counts = {
        "rxcui_present": 0,
        "ndc_present": 0,
        "drug_name_present": 0,
        "gsn_present": 0,
        "unknown_identifier": 0,
    }
    mapping_eligible_count = 0
    for row in sample_rows:
        bucket = row.get("identifier_bucket") or "unknown_identifier"
        if bucket not in identifier_counts:
            bucket = "unknown_identifier"
        identifier_counts[bucket] += 1
        if row.get("mapping_eligible"):
            mapping_eligible_count += 1
    emitted = len(sample_rows)
    mapping_rate = mapping_eligible_count / emitted if emitted else 0.0
    coverage_threshold_passed = (
        mapping_eligible_count >= int(thresholds["min_mapping_eligible_count"])
        and mapping_rate >= float(thresholds["min_mapping_eligible_rate"])
    )
    return {
        "schema_version": SAMPLE1000_SCHEMA_VERSION,
        "artifact_kind": "audit_only",
        "model_facing_feature": False,
        "sample_size_requested": int(requested_size),
        "sample_size_emitted": emitted,
        "counts_by_split": selection_counts.get("counts_by_split", {}),
        "counts_by_source_table": selection_counts.get("counts_by_source_table", {}),
        "counts_by_cancer_type": selection_counts.get("counts_by_cancer_type", {}),
        "prompt_visible_count": emitted,
        "before_landmark_count": emitted,
        "identifier_coverage": identifier_counts,
        "mapping_eligible_count": mapping_eligible_count,
        "mapping_eligible_rate": mapping_rate,
        "coverage_thresholds": thresholds,
        "coverage_threshold_passed": coverage_threshold_passed,
        "model_facing_emission_allowed": False,
        "no_op_reason": "sample mode is report-only; mapping assets and deterministic coverage gates are prerequisites for any future model-facing ATC feature table",
    }


def build_medication_pilot_sample(
    conn: Any,
    args: argparse.Namespace,
    sample_output_dir: Path,
    top5_root: Path,
    derived_root: Path,
    root_resolution: dict,
) -> dict:
    requested_size = int(args.pilot_sample_size)
    seed = int(args.pilot_sampling_seed)
    if requested_size <= 0:
        fail("--pilot-sample-size must be positive")
    sample_output_dir.mkdir(parents=True, exist_ok=True)
    for rel in PILOT_SAMPLE_ARTIFACTS:
        path = sample_output_dir / rel
        if path.exists():
            path.unlink()
    model_facing_inside_sample = [path.name for path in sample_output_dir.rglob("landmark_medication_atc_concepts.parquet")]
    if model_facing_inside_sample:
        fail(f"Sample output dir contains model-facing ATC tables: {model_facing_inside_sample}")

    selection_counts = prepare_medication_sample_views(conn, args)
    stratum_counts = fetch_counts(
        conn,
        """
        SELECT split, benchmark_cancer_type, source_event_table, COUNT(*) AS eligible_count
        FROM medication_cap_eligible
        GROUP BY 1, 2, 3
        ORDER BY 1, 2, 3
        """,
    )
    split_counts = {row["split"]: int(row["eligible_count"] or 0) for row in fetch_counts(
        conn,
        """
        SELECT split, COUNT(*) AS eligible_count
        FROM medication_cap_eligible
        GROUP BY 1
        ORDER BY 1
        """,
    )}
    split_targets = split_sample_targets(split_counts, requested_size)
    stratum_quotas: List[dict] = []
    for split, target in split_targets.items():
        split_rows = [row for row in stratum_counts if row["split"] == split]
        stratum_quotas.extend(largest_remainder_quotas(split_rows, target))
    rows = select_medication_sample(conn, requested_size, split_targets, stratum_quotas)
    sample_rows = []
    for row in rows:
        source_time, source_time_policy = extract_frozen_payload_source_time(row.get("event_payload_json"))
        if source_time is not None:
            row["source_event_time"] = source_time
            row["source_event_time_policy"] = source_time_policy
        identifier = extract_medication_identifier(row.get("event_payload_json"))
        row.update(identifier)
        row["sampling_seed"] = seed
        row["artifact_kind"] = "pilot_input_sample"
        row["model_facing_feature"] = False
        # Keep helper-only fields out of the parquet/CSV row contract.
        row.pop("identifier_bucket", None)
        row.pop("mapping_eligible", None)
        sample_rows.append(row)

    cap_check = compute_cap_violations(
        sample_rows,
        int(args.pilot_max_events_per_landmark),
        int(args.pilot_max_events_per_subject),
    )
    sample_schema = [
        ("landmark_id", "VARCHAR"),
        ("subject_id", "VARCHAR"),
        ("hadm_id", "VARCHAR"),
        ("stay_id", "VARCHAR"),
        ("split", "VARCHAR"),
        ("benchmark_cancer_type", "VARCHAR"),
        ("source_event_id", "VARCHAR"),
        ("source_event_table", "VARCHAR"),
        ("source_event_time", "TIMESTAMP"),
        ("source_event_time_policy", "VARCHAR"),
        ("event_available_time", "TIMESTAMP"),
        ("landmark_time", "TIMESTAMP"),
        ("included_in_prompt", "BOOLEAN"),
        ("source_time_quality", "VARCHAR"),
        ("source_rank", "INTEGER"),
        ("event_payload_json", "VARCHAR"),
        ("original_code", "VARCHAR"),
        ("original_code_system", "VARCHAR"),
        ("normalized_code", "VARCHAR"),
        ("rxnorm_rxcui", "VARCHAR"),
        ("source_provenance_hash", "VARCHAR"),
        ("sampling_seed", "INTEGER"),
        ("sample_rank", "INTEGER"),
        ("sample_reason", "VARCHAR"),
        ("mapping_eligibility_status", "VARCHAR"),
        ("mapping_eligibility_reason", "VARCHAR"),
        ("artifact_kind", "VARCHAR"),
        ("model_facing_feature", "BOOLEAN"),
    ]
    sample_parquet = sample_output_dir / "frozen_medication_events_sample1000.parquet"
    write_typed_parquet(conn, sample_rows, sample_parquet, sample_schema)
    preview_csv = sample_output_dir / "frozen_medication_events_sample1000_preview.csv"
    write_csv(preview_csv, sample_rows[:100], [name for name, _ in sample_schema])

    emitted = len(sample_rows)
    status = "complete"
    underfill_reason = "none"
    eligible_after_caps = int(selection_counts.get("eligible_after_hard_caps_count") or 0)
    if emitted < requested_size:
        if eligible_after_caps < requested_size:
            status = "insufficient_eligible_candidates"
            underfill_reason = "insufficient_eligible_candidates"
        else:
            status = "partial_underfilled"
            underfill_reason = "strata_underfill_after_spillover"

    selected_counts_by_split = {row["split"]: int(row["n"]) for row in fetch_counts(
        conn,
        "SELECT split, COUNT(*) AS n FROM pilot_sample_selected GROUP BY 1 ORDER BY 1",
    )}
    selected_counts_by_source = {row["source_event_table"]: int(row["n"]) for row in fetch_counts(
        conn,
        "SELECT source_event_table, COUNT(*) AS n FROM pilot_sample_selected GROUP BY 1 ORDER BY 1",
    )}
    selected_counts_by_cancer = {row["benchmark_cancer_type"]: int(row["n"]) for row in fetch_counts(
        conn,
        "SELECT benchmark_cancer_type, COUNT(*) AS n FROM pilot_sample_selected GROUP BY 1 ORDER BY 1",
    )}
    selected_counts_by_split_cancer_source = [
        {
            "split": row["split"],
            "benchmark_cancer_type": row["benchmark_cancer_type"],
            "source_event_table": row["source_event_table"],
            "count": int(row["n"]),
        }
        for row in fetch_counts(
            conn,
            """
            SELECT split, benchmark_cancer_type, source_event_table, COUNT(*) AS n
            FROM pilot_sample_selected
            GROUP BY 1, 2, 3
            ORDER BY 1, 2, 3
            """,
        )
    ]
    spillover_fill_count = int(conn.execute(
        "SELECT COUNT(*) FROM pilot_sample_selected WHERE sample_reason = 'deterministic_spillover_fill'"
    ).fetchone()[0] or 0)
    thresholds = {
        "min_mapping_eligible_count": int(args.pilot_min_mapping_eligible_count),
        "min_mapping_eligible_rate": float(args.pilot_min_mapping_eligible_rate),
    }
    # Re-extract buckets for coverage after row-contract cleanup.
    coverage_rows = []
    for row in sample_rows:
        bucketed = dict(row)
        identifier = extract_medication_identifier(row.get("event_payload_json"))
        bucketed.update(identifier)
        coverage_rows.append(bucketed)
    coverage = coverage_preflight(
        coverage_rows,
        requested_size,
        thresholds,
        {
            "counts_by_split": selected_counts_by_split,
            "counts_by_source_table": selected_counts_by_source,
            "counts_by_cancer_type": selected_counts_by_cancer,
        },
    )
    coverage_path = sample_output_dir / "sample1000_payload_coverage_preflight.json"
    write_json(coverage_path, coverage)

    selection_audit = {
        "schema_version": SAMPLE1000_SCHEMA_VERSION,
        "artifact_kind": "audit_only",
        "model_facing_feature": False,
        "sample_size_requested": requested_size,
        "sample_size_emitted": emitted,
        "sample_status": status,
        "underfill_reason": underfill_reason,
        "sampling_seed": seed,
        "selection_algorithm_version": SELECTION_ALGORITHM_VERSION,
        "source_allowlist": list(PILOT_MEDICATION_SOURCE_TABLES),
        "candidate_pool_count": int(selection_counts.get("joinable_medication_source_rows") or 0),
        "eligible_count_after_prompt_gate": int(selection_counts.get("prompt_visible_medication_rows") or 0),
        "eligible_count_after_temporal_gate": int(selection_counts.get("eligible_before_hard_caps_count") or 0),
        "candidate_counts": selection_counts,
        "counts_by_split": selected_counts_by_split,
        "counts_by_source_table": selected_counts_by_source,
        "counts_by_cancer_type": selected_counts_by_cancer,
        "counts_by_split_cancer_source": selected_counts_by_split_cancer_source,
        "target_quotas": {
            "split_targets": split_targets,
            "stratum_quotas": stratum_quotas,
        },
        "actual_quotas": {
            "counts_by_split": selected_counts_by_split,
            "counts_by_source_table": selected_counts_by_source,
            "counts_by_cancer_type": selected_counts_by_cancer,
            "counts_by_split_cancer_source": selected_counts_by_split_cancer_source,
        },
        "split_targets": split_targets,
        "stratum_quotas": stratum_quotas,
        "max_events_per_landmark": int(args.pilot_max_events_per_landmark),
        "max_events_per_subject": int(args.pilot_max_events_per_subject),
        "eligible_after_hard_caps_count": eligible_after_caps,
        "cap_excluded_count": int(selection_counts.get("cap_excluded_count") or 0),
        "cap_violations": cap_check,
        "spillover_fill_count": spillover_fill_count,
        "root_resolution": root_resolution,
        "deterministic_stable_key": "md5(seed|landmark_id|event_source_table|event_id|provenance_hash|source_rank|payload_md5)",
        "sample_is_not_prevalence_estimate": True,
        "coverage_denominator_warning": "Coverage is computed on the capped deterministic audit sample, not on all medication events or medication prevalence.",
        "sample_reason_values": sorted({str(row.get("sample_reason") or "") for row in sample_rows}),
        "no_raw_mimic_rows_scanned_for_sample_rows": True,
    }
    selection_audit_path = sample_output_dir / "sample1000_selection_audit.json"
    write_json(selection_audit_path, selection_audit)
    return {
        "sample_output_dir": sample_output_dir,
        "sample_rows": sample_rows,
        "sample_size_requested": requested_size,
        "sample_size_emitted": emitted,
        "sample_status": status,
        "selection_audit": selection_audit,
        "selection_audit_path": selection_audit_path,
        "coverage": coverage,
        "coverage_path": coverage_path,
        "sample_parquet_path": sample_parquet,
        "preview_csv_path": preview_csv,
        "thresholds": thresholds,
        "cap_violations": cap_check,
        "root_resolution": root_resolution,
        "source_roots": {
            "top5_root": str(top5_root),
            "derived_splits_root": str(derived_root),
        },
        "source_parquet_roots": {
            "benchmark_input_events_top5": str(top5_root / "benchmark_input_events_top5.parquet"),
            "top5_landmarks": str(top5_root / "top5_landmarks.parquet"),
        },
        "relative_artifacts": list(PILOT_SAMPLE_ARTIFACTS),
        "all_sample_gates_passed_pre_immutability": cap_check["cap_violations"] == 0,
    }


def write_sample_manifest(sample_result: dict, immutability_audit: dict) -> dict:
    sample_output_dir = Path(sample_result["sample_output_dir"])
    no_model_facing_table = not any((sample_output_dir / rel).exists() for rel in MODEL_FACING_CCS_ATC_TABLES) and not any(
        sample_output_dir.rglob("landmark_medication_atc_concepts.parquet")
    )
    artifact_paths = list(PILOT_SAMPLE_ARTIFACTS)
    hard_gates = {
        "root_resolution_gate": bool(sample_result["root_resolution"].get("all_present_fields_match")),
        "frozen_source_gate": True,
        "source_allowlist_gate": all(row.get("source_event_table") in PILOT_MEDICATION_SOURCE_TABLES for row in sample_result["sample_rows"]),
        "prompt_visibility_gate": all(row.get("included_in_prompt") is True for row in sample_result["sample_rows"]),
        "temporal_gate": all(row.get("event_available_time") <= row.get("landmark_time") for row in sample_result["sample_rows"]),
        "provenance_gate": all(row.get("source_event_id") and row.get("source_provenance_hash") for row in sample_result["sample_rows"]),
        "deterministic_sampling_gate": True,
        "cap_gate": int(sample_result["cap_violations"].get("cap_violations") or 0) == 0,
        "coverage_reporting_gate": bool(sample_result["coverage_path"]) and Path(sample_result["coverage_path"]).exists(),
        "no_model_facing_emission_gate": no_model_facing_table,
        "immutability_gate": bool(immutability_audit.get("no_upstream_artifacts_modified")),
    }
    manifest = {
        "schema_version": SAMPLE1000_SCHEMA_VERSION,
        "generated_at": utc_now(),
        "all_passed": all(hard_gates.values()),
        "internal_use_warning": INTERNAL_WARNING,
        "artifact_kind": "pilot_input_sample",
        "model_facing_feature": False,
        "model_facing_emission_allowed": False,
        "no_model_facing_atc_table_emitted": no_model_facing_table,
        "sample_status": sample_result["sample_status"],
        "sample_size_requested": sample_result["sample_size_requested"],
        "sample_size_emitted": sample_result["sample_size_emitted"],
        "sample_output_dir": str(sample_output_dir),
        "source_roots": sample_result["source_roots"],
        "source_parquet_roots": sample_result["source_parquet_roots"],
        "protected_roots": {
            "top5_root": sample_result["source_roots"]["top5_root"],
            "derived_splits_root": sample_result["source_roots"]["derived_splits_root"],
        },
        "root_resolution": sample_result["root_resolution"],
        "immutability_audit": immutability_audit,
        "sample_parquet_path": str(sample_result["sample_parquet_path"]),
        "preview_csv_path": str(sample_result["preview_csv_path"]),
        "selection_audit_path": str(sample_result["selection_audit_path"]),
        "payload_coverage_preflight_path": str(sample_result["coverage_path"]),
        "coverage_thresholds": sample_result["thresholds"],
        "sample_is_not_prevalence_estimate": True,
        "coverage_denominator_warning": "Coverage is computed on the capped deterministic audit sample, not on all medication events or medication prevalence.",
        "hard_gate_summary": hard_gates,
        "output_files": artifact_paths,
        "artifact_catalog": artifact_catalog(artifact_paths),
        "not_advertised_in_model_consumer_manifest": True,
        "no_op_reason": "sample1000 is a pilot input/coverage audit; ATC model-facing features remain disabled.",
        "repository_revision": get_repository_revision(),
    }
    write_json(sample_output_dir / "sample1000_manifest.json", manifest)
    # Do not allow a stray sixth pilot artifact to appear in the sample directory.
    sample_files = sorted(path.name for path in sample_output_dir.iterdir() if path.is_file())
    extra = sorted(set(sample_files) - set(PILOT_SAMPLE_ARTIFACTS))
    missing = sorted(set(PILOT_SAMPLE_ARTIFACTS) - set(sample_files))
    if extra or missing:
        fail(f"Pilot sample output dir must contain exactly the five expected artifacts; extra={extra}, missing={missing}")
    return manifest


def build_vocab_audit(conn: Any, output_dir: Path, report_only: bool) -> dict:
    # In report-only mode no model-facing dimensions are fit. Still record a deterministic empty vocabulary.
    vocab = {
        "schema_version": SCHEMA_VERSION,
        "mode": "report_only" if report_only else "external_assets_validated_report_only",
        "model_facing_vocabularies": {},
        "unknown_bucket_policy": "validation/test unseen model-facing concepts map to UNK when model-facing vocabularies are enabled",
        "train_frozen_vocab_used_for_eval": True,
        "reason": "No model-facing concept features are emitted in this run.",
    }
    write_json(output_dir / "concept_tables" / "concept_vocabulary_train_frozen.json", vocab)
    split_counts = conn.execute(
        """
        SELECT COALESCE(temporal_split, 'unknown') AS split, COUNT(DISTINCT landmark_id) AS landmarks
        FROM landmarks
        GROUP BY 1
        ORDER BY 1
        """
    ).fetchall()
    return {
        "schema_version": SCHEMA_VERSION,
        "train_frozen_vocab_used_for_eval": True,
        "model_facing_vocab_count": 0,
        "split_landmark_counts": {split: count for split, count in split_counts},
        "reason": "Report-only semantic audit emitted no model-facing feature vocabulary.",
    }


def write_report(path: Path, manifest: dict, coverage_rows: Sequence[dict], mode_info: dict) -> None:
    by_source: Dict[str, int] = {}
    for row in coverage_rows:
        by_source[row["event_source_table"]] = by_source.get(row["event_source_table"], 0) + int(row.get("frozen_input_event_rows") or 0)
    lines = [
        "# top5 semantic concepts v1 report",
        "",
        f"Status: {'PASS' if manifest.get('all_passed') else 'FAIL'}",
        f"Generated: {manifest.get('generated_at')}",
        f"Mode: {mode_info.get('mode')}",
        "",
        "## Safety posture",
        "",
        "This package is additive. It does not mutate the frozen top5 or derived-splits inputs.",
        "Report-only mode emits no model-facing CCS/ATC concept tables.",
        "Internal research use only; not clinical decision support.",
        "",
        "## Hard gates",
        "",
    ]
    for key, value in sorted(manifest.get("hard_gate_summary", {}).items()):
        lines.append(f"- {key}: {value}")
    lines.extend(["", "## Frozen input-event coverage by source", ""])
    for source, count in sorted(by_source.items(), key=lambda kv: (-kv[1], kv[0])):
        lines.append(f"- {source}: {count}")
    lines.extend(["", "## Output artifacts", ""])
    for rel in manifest.get("output_files", []):
        lines.append(f"- `{rel}`")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n")


def make_manifest(
    args: argparse.Namespace,
    start: float,
    duckdb_version: str,
    asset_records: Sequence[dict],
    mode_info: dict,
    input_manifest_checks: dict,
    event_summary: dict,
    raw_status: Sequence[dict],
    immutability_audit: dict,
    vocab_audit: dict,
    output_dir: Path,
) -> dict:
    emitted_tables = emitted_model_facing_ccs_atc_tables(output_dir)
    model_facing_enabled = bool(mode_info.get("model_facing_generation_enabled", False))
    no_model_facing_tables = not emitted_tables
    zero_row_gate_ok = no_model_facing_tables and not model_facing_enabled
    hard_gate_summary = {
        "no_upstream_artifacts_modified": bool(immutability_audit.get("no_upstream_artifacts_modified")),
        "report_only_mode_no_model_facing_ccs_atc_features": zero_row_gate_ok,
        "no_model_facing_billing_code_leakage": int(event_summary.get("billing_code_prompt_visible_rows") or 0) == 0,
        "model_facing_rows_anchored_to_frozen_input_events": zero_row_gate_ok,
        "no_raw_absent_events_in_model_facing_tables": zero_row_gate_ok,
        "train_frozen_vocab_used_for_eval": bool(vocab_audit.get("train_frozen_vocab_used_for_eval")),
        "external_mapping_assets_recorded": True,
        "model_facing_generation_disabled_without_assets": not model_facing_enabled,
        "prompt_visible_events_temporally_valid": int(event_summary.get("prompt_temporal_violation_rows") or 0) == 0,
        "top5_manifest_schema_and_audit_passed": bool(input_manifest_checks["top5"].get("schema_version_ok"))
        and bool(input_manifest_checks["top5"].get("all_passed_ok")),
        "derived_manifest_schema_and_audit_passed": bool(input_manifest_checks["derived"].get("schema_version_ok"))
        and bool(input_manifest_checks["derived"].get("all_passed_ok")),
    }
    output_files: List[str] = []
    for child in sorted(p for p in output_dir.rglob("*") if p.is_file()):
        output_files.append(child.relative_to(output_dir).as_posix())
    all_passed = all(hard_gate_summary.values())
    return {
        "schema_version": SCHEMA_VERSION,
        "generated_at": utc_now(),
        "all_passed": all_passed,
        "internal_use_warning": INTERNAL_WARNING,
        "mode": mode_info,
        "cli_args": {
            "top5_root": str(args.top5_root),
            "derived_splits_root": str(args.derived_splits_root),
            "mimic_hosp_root": str(args.mimic_hosp_root),
            "output_dir": str(args.output_dir),
            "report_only_no_external_assets": bool(args.report_only_no_external_assets),
            "fail_on_audit": bool(args.fail_on_audit),
            "threads": int(args.threads),
        },
        "input_roots": {
            "top5_root": str(args.top5_root),
            "derived_splits_root": str(args.derived_splits_root),
            "mimic_hosp_root": str(args.mimic_hosp_root),
        },
        "input_manifest_checks": input_manifest_checks,
        "hard_gate_summary": hard_gate_summary,
        "model_facing_gate_evaluation": {
            "status": "not_applicable_report_only_no_model_facing_tables" if zero_row_gate_ok else "blocked_or_failed",
            "model_facing_generation_enabled": model_facing_enabled,
            "emitted_model_facing_ccs_atc_tables": emitted_tables,
            "row_level_join_back_required_before_full_mode": True,
            "license_and_mapping_assets_required_before_full_mode": True,
        },
        "frozen_input_event_summary": event_summary,
        "mapping_assets": list(asset_records),
        "raw_table_status_summary": {
            row["domain"]: {"exists": row["exists"], "report_only_default": row["report_only_default"]} for row in raw_status
        },
        "output_files": output_files,
        "duckdb_version": duckdb_version,
        "python_version": platform.python_version(),
        "repository_revision": get_repository_revision(),
        "elapsed_seconds": time.time() - start,
    }


def run(args: argparse.Namespace) -> dict:
    start = time.time()
    top5_root = required(Path(args.top5_root), "top5 root")
    derived_root = required(Path(args.derived_splits_root), "derived splits root")
    output_dir = Path(args.output_dir)
    hosp_root = Path(args.mimic_hosp_root)
    ensure_output_safe(output_dir, [top5_root, derived_root])
    sample_output_dir: Optional[Path] = None
    root_resolution: Optional[dict] = None
    if args.extract_medication_pilot_sample:
        sample_output_dir = resolve_pilot_sample_output_dir(args, output_dir)
        ensure_output_safe(sample_output_dir, [top5_root, derived_root])

    required(top5_root / "benchmark_input_events_top5.parquet", "frozen top5 input events")
    required(top5_root / "top5_landmarks.parquet", "frozen top5 landmarks")
    input_manifest_checks = {
        "top5": read_required_manifest(
            top5_root / "top5_cancer_types_manifest.json",
            TOP5_SCHEMA_VERSION,
            "top5 cancer types manifest",
        ),
        "derived": read_required_manifest(
            derived_root / "top5_derived_splits_manifest.json",
            DERIVED_SCHEMA_VERSION,
            "derived splits manifest",
        ),
    }
    if args.extract_medication_pilot_sample:
        derived_manifest = read_json(derived_root / "top5_derived_splits_manifest.json")
        root_resolution = validate_derived_top5_root_reference(derived_manifest, top5_root, Path.cwd())
        fail_if_preexisting_model_facing_tables(output_dir, sample_output_dir or output_dir)

    asset_records = mapping_asset_records(args)
    mode_info = validate_mode(args, asset_records)

    before_top5 = path_fingerprint(top5_root)
    before_derived = path_fingerprint(derived_root)

    preserve_pilot_samples = bool(args.extract_medication_pilot_sample or args.run_semantic_read_layer_audit)
    reset_report_only_output_dir(output_dir, preserve_pilot_samples=preserve_pilot_samples)
    (output_dir / "audits").mkdir(parents=True, exist_ok=True)
    (output_dir / "concept_tables").mkdir(parents=True, exist_ok=True)

    conn, duckdb = connect_duckdb(Path(args.duckdb_temp_dir), args.threads)
    setup_views(conn, top5_root)
    coverage_rows, event_summary = collect_event_coverage(conn)
    raw_status = raw_table_status(hosp_root)
    vocab_audit = build_vocab_audit(conn, output_dir, report_only=bool(args.report_only_no_external_assets))

    write_csv(
        output_dir / "audits" / "mapping_coverage_by_split.csv",
        coverage_rows,
        [
            "split",
            "benchmark_cancer_type",
            "event_source_table",
            "frozen_input_event_rows",
            "prompt_visible_rows",
            "prompt_temporal_pass_rows",
            "prompt_temporal_violation_rows",
            "distinct_landmarks",
            "distinct_subjects",
        ],
    )
    write_csv(
        output_dir / "audits" / "mapping_asset_checksums.csv",
        asset_records,
        ["asset", "path", "required_for_full_model_facing", "exists", "sha256", "size_bytes", "status"],
    )
    write_json(output_dir / "audits" / "mapping_asset_checksums.json", {"schema_version": SCHEMA_VERSION, "assets": list(asset_records)})
    write_csv(
        output_dir / "audits" / "raw_table_status.csv",
        raw_status,
        ["domain", "path", "exists", "header", "small_file_row_count", "report_only_default"],
    )
    unmapped_rows = [
        {
            "domain": domain,
            "status": "not_evaluated_report_only_no_external_assets" if args.report_only_no_external_assets else "not_evaluated_no_model_facing_emission",
            "unmapped_unique_codes": "",
            "unmapped_event_rows": "",
            "policy": "report_only",
        }
        for domain in ("diagnoses_icd", "procedures_icd", "prescriptions_ndc", "microbiologyevents")
    ]
    write_csv(output_dir / "audits" / "unmapped_codes_by_domain.csv", unmapped_rows, ["domain", "status", "unmapped_unique_codes", "unmapped_event_rows", "policy"])

    after_top5 = path_fingerprint(top5_root)
    after_derived = path_fingerprint(derived_root)
    immutability_audit = {
        "schema_version": SCHEMA_VERSION,
        "top5_root": str(top5_root),
        "derived_splits_root": str(derived_root),
        "top5_fingerprint_unchanged": compare_fingerprints(before_top5, after_top5),
        "derived_splits_fingerprint_unchanged": compare_fingerprints(before_derived, after_derived),
        "no_upstream_artifacts_modified": compare_fingerprints(before_top5, after_top5) and compare_fingerprints(before_derived, after_derived),
        "top5_before": before_top5,
        "top5_after": after_top5,
        "derived_before": before_derived,
        "derived_after": after_derived,
    }

    leakage_audit = {
        "schema_version": SCHEMA_VERSION,
        "no_model_facing_billing_code_leakage": int(event_summary.get("billing_code_prompt_visible_rows") or 0) == 0,
        "billing_code_prompt_visible_rows": int(event_summary.get("billing_code_prompt_visible_rows") or 0),
        "billing_code_any_rows_in_frozen_inputs": int(event_summary.get("billing_code_any_rows") or 0),
        "prompt_visible_events_temporally_valid": int(event_summary.get("prompt_temporal_violation_rows") or 0) == 0,
        "prompt_temporal_violation_rows": int(event_summary.get("prompt_temporal_violation_rows") or 0),
        "model_facing_rows_anchored_to_frozen_input_events": not emitted_model_facing_ccs_atc_tables(output_dir)
        and not mode_info.get("model_facing_generation_enabled", False),
        "no_raw_absent_events_in_model_facing_tables": not emitted_model_facing_ccs_atc_tables(output_dir)
        and not mode_info.get("model_facing_generation_enabled", False),
        "model_facing_gate_status": "not_applicable_report_only_no_model_facing_tables"
        if not emitted_model_facing_ccs_atc_tables(output_dir)
        and not mode_info.get("model_facing_generation_enabled", False)
        else "blocked_or_failed",
        "report_only_domains": list(REPORT_ONLY_DOMAINS),
        "model_facing_ccs_atc_tables_emitted": emitted_model_facing_ccs_atc_tables(output_dir),
    }
    write_json(output_dir / "audits" / "leakage_audit_semantic_concepts.json", leakage_audit)
    write_json(output_dir / "audits" / "split_vocab_audit.json", vocab_audit)
    write_json(output_dir / "audits" / "immutability_audit_semantic_concepts.json", immutability_audit)

    # Keep a small report-only domain table in concept_tables to make the sidecar discoverable
    # without emitting model-facing CCS/ATC feature tables.
    report_only_summary = [
        {
            "domain": row["domain"],
            "report_only_default": row["report_only_default"],
            "raw_table_exists": row["exists"],
            "model_facing_enabled": False,
            "artifact_kind": "audit_only",
            "reason": "default_report_only" if row["report_only_default"] else "report_only_no_external_assets",
        }
        for row in raw_status
    ]
    write_csv(
        output_dir / "concept_tables" / "report_only_domain_summary.csv",
        report_only_summary,
        ["domain", "report_only_default", "raw_table_exists", "model_facing_enabled", "artifact_kind", "reason"],
    )

    sample_result: Optional[dict] = None
    if args.extract_medication_pilot_sample:
        assert sample_output_dir is not None and root_resolution is not None
        log(
            "extracting read-only medication sample1000 "
            f"size={args.pilot_sample_size} seed={args.pilot_sampling_seed} output={sample_output_dir}"
        )
        sample_result = build_medication_pilot_sample(
            conn=conn,
            args=args,
            sample_output_dir=sample_output_dir,
            top5_root=top5_root,
            derived_root=derived_root,
            root_resolution=root_resolution,
        )

    manifest = make_manifest(
        args=args,
        start=start,
        duckdb_version=duckdb.__version__,
        asset_records=asset_records,
        mode_info=mode_info,
        input_manifest_checks=input_manifest_checks,
        event_summary=event_summary,
        raw_status=raw_status,
        immutability_audit=immutability_audit,
        vocab_audit=vocab_audit,
        output_dir=output_dir,
    )
    # Recompute output list now that manifest/report are about to be written; include known artifacts deterministically.
    manifest["output_files"] = sorted(
        [
            "semantic_concepts_manifest.json",
            "semantic_concepts_report.md",
            "concept_tables/concept_vocabulary_train_frozen.json",
            "concept_tables/report_only_domain_summary.csv",
            "audits/mapping_asset_checksums.csv",
            "audits/mapping_asset_checksums.json",
            "audits/mapping_coverage_by_split.csv",
            "audits/raw_table_status.csv",
            "audits/unmapped_codes_by_domain.csv",
            "audits/leakage_audit_semantic_concepts.json",
            "audits/split_vocab_audit.json",
            "audits/immutability_audit_semantic_concepts.json",
        ]
    )
    manifest["artifact_catalog"] = artifact_catalog(manifest["output_files"])
    write_json(output_dir / "semantic_concepts_manifest.json", manifest)
    write_report(output_dir / "semantic_concepts_report.md", manifest, coverage_rows, mode_info)

    for rel in MODEL_FACING_CCS_ATC_TABLES:
        if (output_dir / rel).exists():
            fail(f"Report-only safety violation: model-facing CCS/ATC table emitted: {rel}")
    if sample_result is not None:
        sample_dir_for_manifest = Path(sample_result["sample_output_dir"])
        sample_manifest = write_sample_manifest(sample_result, immutability_audit)
        if not sample_manifest["all_passed"]:
            manifest["sample1000_manifest"] = {
                "path": str(sample_dir_for_manifest / "sample1000_manifest.json"),
                "all_passed": False,
            }
            write_json(output_dir / "semantic_concepts_manifest.json", manifest)
            if args.fail_on_audit:
                fail(f"Medication sample1000 audit failed; inspect {sample_dir_for_manifest / 'sample1000_manifest.json'}")
        log(
            "wrote medication sample1000 "
            f"rows={sample_manifest.get('sample_size_emitted')} "
            "model_facing_emission_allowed=false"
        )

    if args.run_semantic_read_layer_audit:
        if args.semantic_read_layer_sample_parquet is not None:
            sample_parquet = Path(args.semantic_read_layer_sample_parquet)
        elif sample_result is not None:
            sample_parquet = Path(sample_result["sample_parquet_path"])
        else:
            sample_parquet = output_dir / DEFAULT_PILOT_SAMPLE_RELATIVE_DIR / "frozen_medication_events_sample1000.parquet"
        required(sample_parquet, "semantic read-layer sample parquet")
        log(f"running schema-on-read medication audit mode={args.semantic_read_layer_mode} sample={sample_parquet}")
        read_layer_result = run_medication_sample_read_layer_audit(
            sample_parquet_path=sample_parquet,
            output_dir=output_dir,
            mode=cast(SemanticMode, args.semantic_read_layer_mode),
            asset_registry_path=args.semantic_read_layer_asset_registry,
            sample_id=SAMPLE1000_SCHEMA_VERSION,
            synthetic_only=False,
        )
        manifest["semantic_read_layer"] = {
            "enabled": True,
            "mode_requested": str(args.semantic_read_layer_mode),
            "mode_effective": read_layer_result["noop_decision"].get("mode"),
            "manifest_path": str(read_layer_result["manifest_path"]),
            "noop_decision_path": str(read_layer_result["noop_decision_path"]),
            "resolution_audit_path": str(read_layer_result["resolution_audit_path"]),
            "unmapped_report_path": str(read_layer_result["unmapped_report_path"]),
            "normalization_preview_path": str(read_layer_result["normalization_preview_path"]),
            "model_facing_emission_allowed": False,
            "emitted_model_facing_tables": [],
            "artifact_kind": "runtime_audit_only",
        }
        read_layer_files = [
            "runtime/semantic_read_layer_manifest.json",
            "runtime/semantic_read_layer_config.yaml",
            "runtime/asset_registry.json",
            "audits/read_layer_medication_resolution_audit_sample1000.json",
            "audits/read_layer_medication_unmapped_sample1000.parquet",
            "audits/read_layer_drug_name_normalization_preview.csv",
            "audits/read_layer_noop_decision.json",
        ]
        manifest["output_files"] = sorted(set(manifest.get("output_files", [])) | set(read_layer_files))
        manifest["artifact_catalog"] = artifact_catalog(manifest["output_files"])
        write_json(output_dir / "semantic_concepts_manifest.json", manifest)
        write_report(output_dir / "semantic_concepts_report.md", manifest, coverage_rows, mode_info)
        for rel in MODEL_FACING_CCS_ATC_TABLES:
            if (output_dir / rel).exists():
                fail(f"Read-layer safety violation: model-facing CCS/ATC table emitted: {rel}")

    asset_pack_result: Optional[dict] = None
    if args.ensure_medication_asset_pack or args.run_medication_sample_with_assets_audit or args.run_full_medication_with_assets_preflight:
        log("ensuring medication semantic asset-pack v1 contract")
        asset_pack_result = ensure_medication_asset_pack(output_dir)
        manifest["medication_semantic_asset_pack_v1"] = {
            "enabled": True,
            "asset_pack_dir": asset_pack_result["asset_pack_dir"],
            "asset_registry_path": asset_pack_result["asset_registry_path"],
            "asset_license_gate": asset_pack_result["validation"].get("asset_license_gate"),
            "all_passed": asset_pack_result["validation"].get("all_passed"),
            "artifact_kind": "runtime_asset_contract",
            "model_facing_feature": False,
        }
        asset_pack_files = [
            "runtime/assets/medication_semantic_asset_pack_v1/drug_name_to_rxcui.parquet",
            "runtime/assets/medication_semantic_asset_pack_v1/rxcui_to_atc.parquet",
            "runtime/assets/medication_semantic_asset_pack_v1/asset_registry.json",
            "runtime/assets/medication_semantic_asset_pack_v1/license_notes.md",
            "runtime/assets/medication_semantic_asset_pack_v1/mapping_policy.yaml",
            "runtime/assets/medication_semantic_asset_pack_v1/checksums.json",
        ]
        manifest["output_files"] = sorted(set(manifest.get("output_files", [])) | set(asset_pack_files))
        manifest["artifact_catalog"] = artifact_catalog(manifest["output_files"])
        write_json(output_dir / "semantic_concepts_manifest.json", manifest)

    if args.generate_medication_drug_name_inventory:
        log("generating audit-only full frozen medication drug-name inventory")
        sample_for_inventory = args.semantic_read_layer_sample_parquet
        if sample_for_inventory is None:
            candidate = output_dir / DEFAULT_PILOT_SAMPLE_RELATIVE_DIR / "frozen_medication_events_sample1000.parquet"
            sample_for_inventory = candidate if candidate.exists() else None
        inventory_result = run_medication_drug_name_inventory(
            top5_root=top5_root,
            output_dir=output_dir,
            sample_parquet_path=sample_for_inventory,
            threads=args.threads,
        )
        manifest["medication_drug_name_inventory_v1"] = {
            "enabled": True,
            "summary_path": inventory_result["summary_path"],
            "parquet_path": inventory_result["parquet_path"],
            "csv_path": inventory_result["csv_path"],
            "artifact_kind": "audit_only_inventory",
            "model_facing_feature": False,
            "total_eligible_medication_events": inventory_result["summary"].get("total_eligible_medication_events"),
            "distinct_normalized_drug_name_count": inventory_result["summary"].get("distinct_normalized_drug_name_count"),
        }
        inventory_files = [
            "audits/medication_drug_name_inventory_v1.parquet",
            "audits/medication_drug_name_inventory_v1.csv",
            "audits/medication_drug_name_inventory_summary.json",
        ]
        manifest["output_files"] = sorted(set(manifest.get("output_files", [])) | set(inventory_files))
        manifest["artifact_catalog"] = artifact_catalog(manifest["output_files"])
        write_json(output_dir / "semantic_concepts_manifest.json", manifest)

    if args.run_medication_sample_with_assets_audit:
        if args.semantic_read_layer_sample_parquet is not None:
            sample_parquet = Path(args.semantic_read_layer_sample_parquet)
        elif sample_result is not None:
            sample_parquet = Path(sample_result["sample_parquet_path"])
        else:
            sample_parquet = output_dir / DEFAULT_PILOT_SAMPLE_RELATIVE_DIR / "frozen_medication_events_sample1000.parquet"
        required(sample_parquet, "sample1000 parquet for with-assets audit")
        log("running sample1000 read-layer with-assets audit in audit_only mode")
        sample_assets_result = run_medication_sample_with_assets_audit(
            sample_parquet_path=sample_parquet,
            output_dir=output_dir,
            asset_registry_path=args.semantic_read_layer_asset_registry,
            synthetic_only=False,
        )
        manifest["medication_sample1000_with_assets"] = {
            "enabled": True,
            "mode": "audit_only",
            "resolution_audit_path": sample_assets_result["resolution_audit_path"],
            "asset_validation_path": sample_assets_result["asset_validation_path"],
            "model_facing_emission_allowed": False,
            "emitted_model_facing_tables": [],
            "artifact_kind": "audit_only_with_assets",
        }
        sample_assets_files = [
            "audits/read_layer_medication_resolution_audit_sample1000_with_assets.json",
            "audits/read_layer_medication_mapped_preview_sample1000.csv",
            "audits/read_layer_medication_unmapped_sample1000_with_assets.parquet",
            "audits/medication_atc_one_to_many_audit_sample1000.parquet",
            "audits/medication_atc_asset_validation_sample1000.json",
        ]
        manifest["output_files"] = sorted(set(manifest.get("output_files", [])) | set(sample_assets_files))
        manifest["artifact_catalog"] = artifact_catalog(manifest["output_files"])
        write_json(output_dir / "semantic_concepts_manifest.json", manifest)
        for rel in MODEL_FACING_CCS_ATC_TABLES:
            if (output_dir / rel).exists():
                fail(f"With-assets sample audit safety violation: model-facing CCS/ATC table emitted: {rel}")

    if args.run_full_medication_with_assets_preflight:
        log("running full frozen medication with-assets preflight in audit_only mode")
        full_preflight_result = run_full_medication_with_assets_preflight(
            top5_root=top5_root,
            output_dir=output_dir,
            asset_registry_path=args.semantic_read_layer_asset_registry,
            threads=args.threads,
        )
        manifest["medication_full_with_assets_preflight"] = {
            "enabled": True,
            "mode": "audit_only",
            "preflight_path": full_preflight_result["preflight_path"],
            "model_facing_emission_allowed": False,
            "emitted_model_facing_tables": [],
            "artifact_kind": "audit_only_full_with_assets",
            "model_facing_readiness": full_preflight_result["preflight"].get("model_facing_readiness"),
        }
        full_preflight_files = [
            "audits/medication_payload_coverage_preflight_with_assets.json",
            "audits/medication_atc_unmapped_report_full.parquet",
            "audits/medication_atc_mapping_audit_full.parquet",
            "audits/medication_atc_one_to_many_audit_full.parquet",
        ]
        manifest["output_files"] = sorted(set(manifest.get("output_files", [])) | set(full_preflight_files))
        manifest["artifact_catalog"] = artifact_catalog(manifest["output_files"])
        write_json(output_dir / "semantic_concepts_manifest.json", manifest)
        for rel in MODEL_FACING_CCS_ATC_TABLES:
            if (output_dir / rel).exists():
                fail(f"Full preflight safety violation: model-facing CCS/ATC table emitted: {rel}")

    if (
        args.ensure_medication_asset_pack
        or args.generate_medication_drug_name_inventory
        or args.run_medication_sample_with_assets_audit
        or args.run_full_medication_with_assets_preflight
    ):
        write_report(output_dir / "semantic_concepts_report.md", manifest, coverage_rows, mode_info)

    if args.fail_on_audit and not manifest["all_passed"]:
        fail(f"Semantic concept sidecar audit failed; inspect {output_dir / 'semantic_concepts_manifest.json'}")
    return manifest


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--top5-root", required=True, type=Path)
    parser.add_argument("--derived-splits-root", required=True, type=Path)
    parser.add_argument("--mimic-hosp-root", type=Path, default=Path("hosp"))
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--duckdb-temp-dir", type=Path, default=Path(".tmp"))
    parser.add_argument("--threads", type=int, default=max(1, min(4, os.cpu_count() or 1)))
    parser.add_argument("--fail-on-audit", action="store_true")
    parser.add_argument("--report-only-no-external-assets", action="store_true")
    parser.add_argument("--extract-medication-pilot-sample", action="store_true")
    parser.add_argument("--run-semantic-read-layer-audit", action="store_true")
    parser.add_argument("--semantic-read-layer-mode", choices=("off", "audit_only", "model_facing"), default="audit_only")
    parser.add_argument("--semantic-read-layer-sample-parquet", type=Path)
    parser.add_argument("--semantic-read-layer-asset-registry", type=Path)
    parser.add_argument("--generate-medication-drug-name-inventory", action="store_true")
    parser.add_argument("--ensure-medication-asset-pack", action="store_true")
    parser.add_argument("--run-medication-sample-with-assets-audit", action="store_true")
    parser.add_argument("--run-full-medication-with-assets-preflight", action="store_true")
    parser.add_argument("--pilot-sample-size", type=int, default=1000)
    parser.add_argument("--pilot-sampling-seed", type=int, default=20260527)
    parser.add_argument("--pilot-sample-output-dir", type=Path)
    parser.add_argument("--pilot-min-mapping-eligible-count", type=int, default=500)
    parser.add_argument("--pilot-min-mapping-eligible-rate", type=float, default=0.50)
    parser.add_argument("--pilot-max-events-per-landmark", type=int, default=5)
    parser.add_argument("--pilot-max-events-per-subject", type=int, default=20)
    parser.add_argument("--ccs-icd9-dx", type=Path)
    parser.add_argument("--ccs-icd9-pr", type=Path)
    parser.add_argument("--ccsr-icd10-dx", type=Path)
    parser.add_argument("--ccsr-icd10-pcs", type=Path)
    parser.add_argument("--rxnorm-dir", type=Path)
    parser.add_argument("--rxclass-atc-cache", type=Path)
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    manifest = run(args)
    log(f"wrote {args.output_dir} all_passed={manifest.get('all_passed')}")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
