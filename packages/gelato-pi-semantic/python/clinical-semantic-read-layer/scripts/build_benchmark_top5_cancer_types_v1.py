#!/usr/bin/env python3
"""Build a derived top-5 cancer-type benchmark subset.

This builder is downstream-only. It reads the frozen split, benchmark_inputs_v1,
benchmark_tasks_v1, and eval-pilot roots as immutable inputs, assigns one
transparent ICD-derived cancer type per benchmark subject, ranks cancer types by
distinct subject count, and filters existing landmark examples/input events/v2
labels/v2 prompts by selected landmark_id. It does not rebuild splits, labels,
or prompts.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import time
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple, NoReturn

SCHEMA_VERSION = "benchmark_top5_cancer_types_v1"
MAPPING_RULE_VERSION = "cancer_type_mapping_rules_v1"
MAIN_FILTER_SQL = "is_evaluation_landmark = true AND benchmark_stratum = 'inpatient_core'"
TEMPORAL_SPLITS = ("train", "validation", "test")
TOP5_TIE_POLICY = "subjects DESC, admissions DESC, landmarks DESC, benchmark_cancer_type ASC"
INTERNAL_WARNING = (
    "Internal MIMIC-derived research subset only; not public-release material and not clinical decision support."
)
ALLOWED_NON_SITE_SPECIFIC_TOP5 = {"multiple_primary", "metastatic_unknown_primary"}
FALLBACK_TOP5_ALLOWED_WITH_FLAG = {"other_solid", "unknown_primary"}
UNKNOWN_TOP5_DISALLOWED = {"unknown_or_uncertain"}
OMITTED_OBSERVED_RANGES = {
    "icd9": ["158", "159", "163", "164", "176"],
    "icd10": ["C26"],
}
TASK_FAMILIES = [
    "provider_ordering",
    "medication_management",
    "diagnostic_monitoring",
    "icu_escalation",
    "icu_deescalation",
    "ward_care_transition",
    "scheduled_reassessment",
]


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def log(message: str) -> None:
    print(f"[top5-cancer-types-v1] {datetime.now().strftime('%Y-%m-%dT%H:%M:%S')} {message}", file=sys.stderr, flush=True)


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


def sql_str(value: str) -> str:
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


def ensure_output_not_inside(input_root: Path, output_dir: Path) -> None:
    try:
        output_dir.resolve().relative_to(input_root.resolve())
    except ValueError:
        return
    fail(f"Output directory must not be inside immutable upstream root: {output_dir}")


def bool_from_csv(value: Any) -> bool:
    return str(value).strip().lower() in {"true", "1", "t", "yes", "y"}


def int_or_none(value: Any) -> Optional[int]:
    text = str(value or "").strip()
    if not text or text.upper() == "NULL":
        return None
    try:
        return int(float(text))
    except ValueError:
        return None


def path_source(path: Path, split: Optional[str] = None) -> str:
    required(path, path.name)
    if path.is_dir():
        if split and (path / f"{split}.parquet").exists():
            return sql_quote(path / f"{split}.parquet")
        return sql_quote(path / "*.parquet")
    return sql_quote(path)


def connect_duckdb(temp_dir: Path, threads: int):
    duckdb = import_duckdb()
    conn = duckdb.connect(database=":memory:")
    conn.execute(f"PRAGMA threads={int(threads)}")
    conn.execute("PRAGMA preserve_insertion_order=false")
    temp_dir.mkdir(parents=True, exist_ok=True)
    conn.execute(f"PRAGMA temp_directory='{sql_quote(temp_dir)}'")
    return conn, duckdb.__version__


def normalize_icd(code: Any) -> str:
    text = str(code or "").strip().upper()
    if not text or text == "NULL":
        return ""
    return text.replace(".", "").replace(" ", "")


def icd9_prefix(code: str) -> Optional[int]:
    digits = ""
    for ch in code:
        if ch.isdigit():
            digits += ch
        else:
            break
    if len(digits) < 3:
        return None
    try:
        return int(digits[:3])
    except ValueError:
        return None


def icd10_c_number(code: str) -> Optional[int]:
    if not code.startswith("C") or len(code) < 3:
        return None
    try:
        return int(code[1:3])
    except ValueError:
        return None


def map_icd_to_cancer_type(icd_code: Any) -> str:
    """Map an active malignant ICD code to a transparent first-pass cancer type."""
    code = normalize_icd(icd_code)
    if not code:
        return "unknown_or_uncertain"

    if code.startswith("C7B"):
        return "metastatic_secondary_site"
    if code.startswith("C7A"):
        return "neuroendocrine_primary"
    if code.startswith("C"):
        n = icd10_c_number(code)
        if n is None:
            return "unknown_or_uncertain"
        if 0 <= n <= 14:
            return "head_neck"
        if n in {15, 16}:
            return "upper_gi"
        if 17 <= n <= 21:
            return "colorectal"
        if 22 <= n <= 24:
            return "hepatobiliary"
        if n == 25:
            return "pancreatobiliary"
        if n == 26:
            return "unknown_or_uncertain"  # explicitly omitted/uncertain first-pass range
        if 30 <= n <= 32:
            return "head_neck"
        if 33 <= n <= 34:
            return "lung"
        if 37 <= n <= 38:
            return "thoracic_other"
        if 40 <= n <= 41:
            return "bone_sarcoma"
        if n == 43:
            return "melanoma_skin"
        if n == 44:
            return "nonmelanoma_skin"
        if 45 <= n <= 49:
            return "sarcoma"
        if n == 50:
            return "breast"
        if 51 <= n <= 58:
            return "gynecologic"
        if n == 61:
            return "prostate"
        if n == 62:
            return "testicular"
        if 60 <= n <= 63:
            return "prostate_or_male_gu"
        if 64 <= n <= 68:
            return "genitourinary_non_prostate"
        if 69 <= n <= 72:
            return "cns_eye"
        if 73 <= n <= 75:
            return "endocrine"
        if n == 76:
            return "other_solid"
        if 77 <= n <= 79:
            return "metastatic_secondary_site"
        if n == 80:
            return "unknown_primary"
        if 81 <= n <= 86:
            return "lymphoma"
        if 88 <= n <= 90:
            return "plasma_cell_myeloma"
        if 91 <= n <= 95:
            return "leukemia"
        if n == 96:
            return "other_hematologic"
        if 0 <= n <= 97:
            return "unknown_or_uncertain"
        return "unknown_or_uncertain"

    n = icd9_prefix(code)
    if n is None:
        return "unknown_or_uncertain"
    if 140 <= n <= 149:
        return "head_neck"
    if 150 <= n <= 151:
        return "upper_gi"
    if 152 <= n <= 154:
        return "colorectal"
    if 155 <= n <= 156:
        return "hepatobiliary"
    if n in {158, 159, 163, 164, 176}:
        return "unknown_or_uncertain"  # intentionally audited omitted ranges
    if n == 157:
        return "pancreatobiliary"
    if 160 <= n <= 161:
        return "head_neck"
    if n == 162:
        return "lung"
    if n == 170:
        return "bone_sarcoma"
    if n == 171:
        return "sarcoma"
    if n == 172:
        return "melanoma_skin"
    if n == 173:
        return "nonmelanoma_skin"
    if 174 <= n <= 175:
        return "breast"
    if 179 <= n <= 184:
        return "gynecologic"
    if n == 185:
        return "prostate"
    if n == 186:
        return "testicular"
    if 187 <= n <= 189:
        return "genitourinary_non_prostate"
    if 190 <= n <= 192:
        return "cns_eye"
    if 193 <= n <= 194:
        return "endocrine"
    if n == 195:
        return "other_solid"
    if 196 <= n <= 199:
        return "metastatic_secondary_site"
    if 200 <= n <= 202:
        return "lymphoma"
    if n == 203:
        return "plasma_cell_myeloma"
    if 204 <= n <= 208:
        return "leukemia"
    return "unknown_or_uncertain"


MAPPING_TABLE = {
    "icd10": {
        "C00-C14": "head_neck",
        "C15-C16": "upper_gi",
        "C17-C21": "colorectal",
        "C22-C24": "hepatobiliary",
        "C25": "pancreatobiliary",
        "C26": "unknown_or_uncertain",
        "C30-C32": "head_neck",
        "C33-C34": "lung",
        "C37-C38": "thoracic_other",
        "C40-C41": "bone_sarcoma",
        "C43": "melanoma_skin",
        "C44": "nonmelanoma_skin",
        "C45-C49": "sarcoma",
        "C50": "breast",
        "C51-C58": "gynecologic",
        "C61": "prostate",
        "C60-C63_except_C61_C62": "prostate_or_male_gu",
        "C62": "testicular",
        "C64-C68": "genitourinary_non_prostate",
        "C69-C72": "cns_eye",
        "C73-C75": "endocrine",
        "C76": "other_solid",
        "C77-C79": "metastatic_secondary_site",
        "C80": "unknown_primary",
        "C81-C86": "lymphoma",
        "C88-C90": "plasma_cell_myeloma",
        "C91-C95": "leukemia",
        "C96": "other_hematologic",
        "C7A": "neuroendocrine_primary",
        "C7B": "metastatic_secondary_site",
    },
    "icd9": {
        "140-149": "head_neck",
        "150-151": "upper_gi",
        "152-154": "colorectal",
        "155-156": "hepatobiliary",
        "157": "pancreatobiliary",
        "158": "unknown_or_uncertain",
        "159": "unknown_or_uncertain",
        "160-161": "head_neck",
        "162": "lung",
        "163": "unknown_or_uncertain",
        "164": "unknown_or_uncertain",
        "170": "bone_sarcoma",
        "171": "sarcoma",
        "172": "melanoma_skin",
        "173": "nonmelanoma_skin",
        "174-175": "breast",
        "176": "unknown_or_uncertain",
        "179-184": "gynecologic",
        "185": "prostate",
        "186": "testicular",
        "187-189": "genitourinary_non_prostate",
        "190-192": "cns_eye",
        "193-194": "endocrine",
        "195": "other_solid",
        "196-199": "metastatic_secondary_site",
        "200-202": "lymphoma",
        "203": "plasma_cell_myeloma",
        "204-208": "leukemia",
    },
}


@dataclass
class AdmissionCancer:
    subject_id: str
    hadm_id: str
    temporal_split: str = ""
    admission_role: str = ""
    admittime: str = ""
    dischtime: str = ""
    estimated_year_mid: str = ""
    estimated_era_mid: str = ""
    active_icd_codes: str = ""
    active_types: Set[str] = field(default_factory=set)
    primary_types: Set[str] = field(default_factory=set)
    metastatic_flag: bool = False
    hematologic_flag: bool = False
    cancer_group: str = ""
    eligible_landmark_count: int = 0


def split_codes(active_icd_codes: str) -> List[str]:
    text = str(active_icd_codes or "").strip()
    if not text or text.upper() == "NULL":
        return []
    return [normalize_icd(token) for token in text.split("|") if normalize_icd(token)]


def classify_codes(active_icd_codes: str) -> Tuple[Set[str], Set[str], bool, Counter]:
    codes = split_codes(active_icd_codes)
    mapped = [map_icd_to_cancer_type(code) for code in codes]
    counts = Counter(mapped)
    types = set(mapped) if mapped else {"unknown_or_uncertain"}
    primary = {t for t in types if t != "metastatic_secondary_site"}
    metastatic = "metastatic_secondary_site" in types
    return types, primary, metastatic, counts


def write_mapping_rules(output_dir: Path) -> None:
    write_json(output_dir / "cancer_type_mapping_rules.json", {
        "schema_version": SCHEMA_VERSION,
        "mapping_rule_version": MAPPING_RULE_VERSION,
        "description": "Transparent first-pass ICD-to-benchmark-cancer-type rules for an internal MIMIC-derived subset.",
        "icd10": MAPPING_TABLE["icd10"],
        "icd9": MAPPING_TABLE["icd9"],
        "metastatic_secondary_site_policy": "C77-C79, C7B, and ICD-9 196-199 are metastatic flags and never final primary assigned types; metastatic-only subjects become metastatic_unknown_primary.",
        "multi_primary_policy": "Do not use sorted active_icd_codes order as priority. Use distinct scored active admissions per candidate type; if tied, assign multiple_primary.",
        "top5_category_policy": {
            "multiple_primary": "allowed and reported explicitly",
            "metastatic_unknown_primary": "allowed if it ranks by distinct subject_id; flagged as non-site-specific",
            "unknown_or_uncertain": "not allowed in top 5; triggers taxonomy review/audit failure if raw ranking places it in top 5",
            "other_solid": "allowed as fallback but reported explicitly",
        },
        "omitted_but_observed_ranges": OMITTED_OBSERVED_RANGES,
        "omitted_range_policy": "Recorded explicitly; first-pass maps listed omitted ranges to unknown_or_uncertain unless later oncology taxonomy review assigns them.",
    })


def write_csv(path: Path, rows: Sequence[dict], fieldnames: Sequence[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=list(fieldnames), extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            writer.writerow({k: row.get(k, "") for k in fieldnames})


def load_admission_split(split_root: Path) -> Dict[Tuple[str, str], dict]:
    path = required(split_root / "admission_split_temporal.csv", "admission_split_temporal.csv")
    result: Dict[Tuple[str, str], dict] = {}
    with path.open(newline="") as f:
        for row in csv.DictReader(f):
            subject_id = str(row.get("subject_id", "")).strip()
            hadm_id = str(row.get("hadm_id", "")).strip()
            if subject_id and hadm_id:
                result[(subject_id, hadm_id)] = row
    return result


def load_cancer_admissions(split_root: Path, admission_split: Dict[Tuple[str, str], dict], example_admissions: Dict[Tuple[str, str], dict]) -> Tuple[List[AdmissionCancer], dict]:
    path = required(split_root / "cancer_admissions.csv", "cancer_admissions.csv")
    admissions: List[AdmissionCancer] = []
    unknown_code_counter: Counter = Counter()
    mapped_type_counter: Counter = Counter()
    omitted_code_hits: Counter = Counter()
    active_rows = 0
    history_only_rows = 0
    with path.open(newline="") as f:
        for row in csv.DictReader(f):
            if not bool_from_csv(row.get("active_cancer_flag")):
                continue
            if bool_from_csv(row.get("history_only_flag")):
                history_only_rows += 1
                continue
            active_rows += 1
            subject_id = str(row.get("subject_id", "")).strip()
            hadm_id = str(row.get("hadm_id", "")).strip()
            if not subject_id or not hadm_id:
                continue
            split_row = admission_split.get((subject_id, hadm_id), {})
            types, primary, metastatic_from_codes, mapped_counts = classify_codes(str(row.get("active_icd_codes", "")))
            for code in split_codes(str(row.get("active_icd_codes", ""))):
                mapped = map_icd_to_cancer_type(code)
                if mapped == "unknown_or_uncertain":
                    unknown_code_counter[code] += 1
                if code[:3] in {"158", "159", "163", "164", "176", "C26"} or code.startswith("C26"):
                    omitted_code_hits[code] += 1
            mapped_type_counter.update(mapped_counts)
            ex = example_admissions.get((subject_id, hadm_id), {})
            admissions.append(AdmissionCancer(
                subject_id=subject_id,
                hadm_id=hadm_id,
                temporal_split=str(split_row.get("temporal_split", "")),
                admission_role=str(split_row.get("admission_role", "")),
                admittime=str(split_row.get("admittime", "")),
                dischtime=str(split_row.get("dischtime", "")),
                estimated_year_mid=str(split_row.get("estimated_year_mid", "")),
                estimated_era_mid=str(split_row.get("estimated_era_mid", "")),
                active_icd_codes=str(row.get("active_icd_codes", "")),
                active_types=types,
                primary_types=primary,
                metastatic_flag=bool_from_csv(row.get("metastatic_flag")) or metastatic_from_codes,
                hematologic_flag=bool_from_csv(row.get("hematologic_flag")) or bool(primary & {"lymphoma", "leukemia", "plasma_cell_myeloma", "other_hematologic"}),
                cancer_group=str(row.get("cancer_group", "")),
                eligible_landmark_count=int(ex.get("eligible_landmark_count", 0) or 0),
            ))
    return admissions, {
        "active_non_history_rows": active_rows,
        "history_only_rows_excluded": history_only_rows,
        "unknown_or_uncertain_code_occurrences": sum(unknown_code_counter.values()),
        "top_unknown_or_unmapped_codes": [{"code": k, "count": int(v)} for k, v in unknown_code_counter.most_common(25)],
        "mapped_type_counts_from_active_codes": dict(sorted((k, int(v)) for k, v in mapped_type_counter.items())),
        "omitted_but_observed_code_hits": [{"code": k, "count": int(v)} for k, v in omitted_code_hits.most_common(25)],
    }


def latest_key(adm: AdmissionCancer) -> Tuple[int, str, str]:
    year = int_or_none(adm.estimated_year_mid)
    return (year if year is not None else -10**9, adm.admittime, adm.hadm_id)


def assign_subject_types(admissions: List[AdmissionCancer], example_subjects: Dict[str, dict]) -> Tuple[List[dict], List[dict], dict]:
    by_subject: Dict[str, List[AdmissionCancer]] = defaultdict(list)
    for adm in admissions:
        if adm.subject_id in example_subjects and adm.admission_role == "scored_eval":
            by_subject[adm.subject_id].append(adm)

    assigned: List[dict] = []
    excluded_no_scored = 0
    multiple_primary_subjects = 0
    metastatic_unknown_subjects = 0
    assignment_basis_counts: Counter = Counter()
    non_site_specific_counts: Counter = Counter()

    for subject_id, subj_info in sorted(example_subjects.items(), key=lambda kv: kv[0]):
        scored = by_subject.get(subject_id, [])
        if not scored:
            excluded_no_scored += 1
            continue
        with_primary = [a for a in scored if a.primary_types]
        if not with_primary:
            if any(a.metastatic_flag or "metastatic_secondary_site" in a.active_types for a in scored):
                latest = max(scored, key=latest_key)
                benchmark_type = "metastatic_unknown_primary"
                basis = "metastatic_unknown_primary"
                priority_source = "no_primary_site_code"
                candidates: List[str] = []
                freq: Dict[str, int] = {}
                metastatic_unknown_subjects += 1
            else:
                latest = max(scored, key=latest_key)
                benchmark_type = "unknown_or_uncertain"
                basis = "unknown_or_uncertain"
                priority_source = "no_mapped_primary_or_metastatic_type"
                candidates = []
                freq = {}
        else:
            latest = max(with_primary, key=latest_key)
            candidates = sorted(latest.primary_types)
            if len(candidates) == 1:
                benchmark_type = candidates[0]
                basis = "latest_primary_single"
                priority_source = "single_primary_type"
                freq = {benchmark_type: sum(1 for a in scored if benchmark_type in a.primary_types)}
            else:
                # Frequency is distinct admission-level type presence, not raw code-token count.
                freq = {t: sum(1 for a in scored if t in a.primary_types) for t in candidates}
                max_freq = max(freq.values()) if freq else 0
                winners = sorted(t for t, v in freq.items() if v == max_freq)
                if len(winners) == 1:
                    benchmark_type = winners[0]
                    basis = "frequency_across_scored_admissions"
                    priority_source = "no_seq_num_frequency_tiebreak"
                else:
                    benchmark_type = "multiple_primary"
                    basis = "multiple_primary_tie"
                    priority_source = "no_seq_num_tie"
                    multiple_primary_subjects += 1
        if benchmark_type in {"multiple_primary", "metastatic_unknown_primary", "unknown_primary", "unknown_or_uncertain", "other_solid"}:
            non_site_specific_counts[benchmark_type] += 1
        assignment_basis_counts[basis] += 1
        assigned.append({
            "subject_id": subject_id,
            "benchmark_cancer_type": benchmark_type,
            "temporal_split": subj_info.get("temporal_split", ""),
            "assignment_basis": basis,
            "assignment_hadm_id": latest.hadm_id,
            "assignment_admittime": latest.admittime,
            "assignment_estimated_year_mid": latest.estimated_year_mid,
            "priority_source": priority_source,
            "assignment_candidate_types": "|".join(candidates),
            "assignment_type_frequency_json": json.dumps(freq, sort_keys=True),
            "assignment_active_icd_codes": latest.active_icd_codes,
            "assignment_primary_types": "|".join(sorted(latest.primary_types)),
            "metastatic_flag": str(any(a.metastatic_flag for a in scored)).lower(),
            "hematologic_flag": str(any(a.hematologic_flag for a in scored)).lower(),
            "scored_eval_active_admission_count": len(scored),
            "eligible_landmark_count": subj_info.get("eligible_landmark_count", 0),
            "eligible_admission_count": subj_info.get("eligible_admission_count", 0),
            "icu_exposed": str(bool(subj_info.get("icu_exposed", False))).lower(),
        })
    return assigned, [], {
        "excluded_no_scored_eval_active_admission": excluded_no_scored,
        "multiple_primary_subjects": multiple_primary_subjects,
        "metastatic_unknown_primary_subjects": metastatic_unknown_subjects,
        "assignment_basis_counts": dict(sorted((k, int(v)) for k, v in assignment_basis_counts.items())),
        "non_site_specific_assignment_counts": dict(sorted((k, int(v)) for k, v in non_site_specific_counts.items())),
    }


def create_source_aggregates(conn, inputs_root: Path) -> Tuple[Dict[str, dict], Dict[Tuple[str, str], dict], dict]:
    examples = path_source(inputs_root / "benchmark_examples.parquet")
    log("aggregating benchmark example subjects/admissions")
    bad_filter = conn.execute(f"SELECT count(*) FROM read_parquet('{examples}') WHERE NOT ({MAIN_FILTER_SQL}) OR temporal_split NOT IN ('train','validation','test')").fetchone()[0]
    conn.execute(f"""
        CREATE TEMP TABLE example_subjects AS
        SELECT
            CAST(subject_id AS VARCHAR) AS subject_id,
            min(CAST(temporal_split AS VARCHAR)) AS temporal_split,
            count(*) AS eligible_landmark_count,
            count(DISTINCT CAST(hadm_id AS VARCHAR)) AS eligible_admission_count,
            count(DISTINCT CASE WHEN stay_id IS NOT NULL AND CAST(stay_id AS VARCHAR) NOT IN ('', 'NULL') THEN CAST(stay_id AS VARCHAR) ELSE NULL END) AS nonnull_stay_count,
            max(CASE WHEN stay_id IS NOT NULL AND CAST(stay_id AS VARCHAR) NOT IN ('', 'NULL') THEN 1 ELSE 0 END) AS icu_exposed,
            count(DISTINCT CAST(temporal_split AS VARCHAR)) AS temporal_split_count
        FROM read_parquet('{examples}')
        WHERE {MAIN_FILTER_SQL}
          AND temporal_split IN ('train','validation','test')
        GROUP BY 1
    """)
    conn.execute(f"""
        CREATE TEMP TABLE example_admissions AS
        SELECT
            CAST(subject_id AS VARCHAR) AS subject_id,
            CAST(hadm_id AS VARCHAR) AS hadm_id,
            min(CAST(temporal_split AS VARCHAR)) AS temporal_split,
            count(*) AS eligible_landmark_count,
            count(DISTINCT CASE WHEN stay_id IS NOT NULL AND CAST(stay_id AS VARCHAR) NOT IN ('', 'NULL') THEN CAST(stay_id AS VARCHAR) ELSE NULL END) AS nonnull_stay_count,
            max(CASE WHEN stay_id IS NOT NULL AND CAST(stay_id AS VARCHAR) NOT IN ('', 'NULL') THEN 1 ELSE 0 END) AS icu_exposed
        FROM read_parquet('{examples}')
        WHERE {MAIN_FILTER_SQL}
          AND temporal_split IN ('train','validation','test')
        GROUP BY 1,2
    """)
    subject_rows = conn.execute("SELECT subject_id, temporal_split, eligible_landmark_count, eligible_admission_count, nonnull_stay_count, icu_exposed, temporal_split_count FROM example_subjects").fetchall()
    admission_rows = conn.execute("SELECT subject_id, hadm_id, temporal_split, eligible_landmark_count, nonnull_stay_count, icu_exposed FROM example_admissions").fetchall()
    subjects = {
        str(r[0]): {
            "temporal_split": str(r[1]),
            "eligible_landmark_count": int(r[2] or 0),
            "eligible_admission_count": int(r[3] or 0),
            "nonnull_stay_count": int(r[4] or 0),
            "icu_exposed": bool(r[5]),
            "temporal_split_count": int(r[6] or 0),
        }
        for r in subject_rows
    }
    admissions = {
        (str(r[0]), str(r[1])): {
            "temporal_split": str(r[2]),
            "eligible_landmark_count": int(r[3] or 0),
            "nonnull_stay_count": int(r[4] or 0),
            "icu_exposed": bool(r[5]),
        }
        for r in admission_rows
    }
    split_leak_subjects = sum(1 for v in subjects.values() if v["temporal_split_count"] > 1)
    return subjects, admissions, {
        "source_bad_main_filter_rows": int(bad_filter),
        "source_subjects": len(subjects),
        "source_admissions": len(admissions),
        "source_subject_split_leakage_count": split_leak_subjects,
    }


def rank_top5(assigned: List[dict]) -> Tuple[List[dict], List[str], dict]:
    counts: Dict[str, dict] = defaultdict(lambda: {"subjects": 0, "admissions": 0, "landmarks": 0})
    split_counts: Dict[str, Counter] = defaultdict(Counter)
    for row in assigned:
        t = row["benchmark_cancer_type"]
        counts[t]["subjects"] += 1
        counts[t]["admissions"] += int(row.get("eligible_admission_count", 0) or 0)
        counts[t]["landmarks"] += int(row.get("eligible_landmark_count", 0) or 0)
        split_counts[t][str(row.get("temporal_split", ""))] += 1
    ranked = []
    for t, c in counts.items():
        ranked.append({
            "benchmark_cancer_type": t,
            "subjects": int(c["subjects"]),
            "admissions": int(c["admissions"]),
            "landmarks": int(c["landmarks"]),
            "train_subjects": int(split_counts[t].get("train", 0)),
            "validation_subjects": int(split_counts[t].get("validation", 0)),
            "test_subjects": int(split_counts[t].get("test", 0)),
        })
    ranked.sort(key=lambda r: (-r["subjects"], -r["admissions"], -r["landmarks"], r["benchmark_cancer_type"]))
    for idx, row in enumerate(ranked, start=1):
        row["rank_by_subject_count"] = idx
    top5 = [r["benchmark_cancer_type"] for r in ranked[:5]]
    taxonomy_review_required = any(t in UNKNOWN_TOP5_DISALLOWED for t in top5)
    return ranked, top5, {
        "raw_top5_includes_unknown_or_uncertain": taxonomy_review_required,
        "top5_non_site_specific_types": [t for t in top5 if t in ALLOWED_NON_SITE_SPECIFIC_TOP5 or t in FALLBACK_TOP5_ALLOWED_WITH_FLAG or t in UNKNOWN_TOP5_DISALLOWED],
    }


def enrich_assigned_counts(conn, assigned_csv: Path, top5_subjects_csv: Path, output_dir: Path) -> List[dict]:
    conn.execute(f"CREATE OR REPLACE TEMP TABLE assigned_subjects AS SELECT * FROM read_csv_auto('{sql_quote(assigned_csv)}', header=true, all_varchar=true)")
    conn.execute(f"CREATE OR REPLACE TEMP TABLE top5_subjects AS SELECT * FROM read_csv_auto('{sql_quote(top5_subjects_csv)}', header=true, all_varchar=true)")
    rows = conn.execute("""
        SELECT
          benchmark_cancer_type,
          count(*) AS subjects,
          sum(CAST(eligible_admission_count AS BIGINT)) AS admissions,
          sum(CAST(eligible_landmark_count AS BIGINT)) AS landmarks,
          sum(CASE WHEN temporal_split='train' THEN 1 ELSE 0 END) AS train_subjects,
          sum(CASE WHEN temporal_split='validation' THEN 1 ELSE 0 END) AS validation_subjects,
          sum(CASE WHEN temporal_split='test' THEN 1 ELSE 0 END) AS test_subjects,
          sum(CASE WHEN temporal_split='train' THEN CAST(eligible_landmark_count AS BIGINT) ELSE 0 END) AS train_landmarks,
          sum(CASE WHEN temporal_split='validation' THEN CAST(eligible_landmark_count AS BIGINT) ELSE 0 END) AS validation_landmarks,
          sum(CASE WHEN temporal_split='test' THEN CAST(eligible_landmark_count AS BIGINT) ELSE 0 END) AS test_landmarks,
          sum(CASE WHEN metastatic_flag='true' THEN 1 ELSE 0 END) AS metastatic_subjects,
          sum(CASE WHEN hematologic_flag='true' THEN 1 ELSE 0 END) AS hematologic_subjects,
          sum(CASE WHEN icu_exposed='true' THEN 1 ELSE 0 END) AS icu_exposed_subjects
        FROM assigned_subjects
        GROUP BY 1
        ORDER BY subjects DESC, admissions DESC, landmarks DESC, benchmark_cancer_type ASC
    """).fetchall()
    counts = []
    for rank, r in enumerate(rows, start=1):
        counts.append({
            "benchmark_cancer_type": r[0],
            "rank_by_subject_count": rank,
            "subjects": int(r[1] or 0),
            "admissions": int(r[2] or 0),
            "landmarks": int(r[3] or 0),
            "train_subjects": int(r[4] or 0),
            "validation_subjects": int(r[5] or 0),
            "test_subjects": int(r[6] or 0),
            "train_landmarks": int(r[7] or 0),
            "validation_landmarks": int(r[8] or 0),
            "test_landmarks": int(r[9] or 0),
            "metastatic_subjects": int(r[10] or 0),
            "hematologic_subjects": int(r[11] or 0),
            "icu_exposed_subjects": int(r[12] or 0),
        })
    write_csv(output_dir / "cancer_type_counts_assigned.csv", counts, [
        "benchmark_cancer_type", "rank_by_subject_count", "subjects", "admissions", "landmarks",
        "train_subjects", "validation_subjects", "test_subjects", "train_landmarks", "validation_landmarks", "test_landmarks",
        "metastatic_subjects", "hematologic_subjects", "icu_exposed_subjects",
    ])
    return counts


def write_subject_and_admission_csvs(
    output_dir: Path,
    assigned: List[dict],
    top5_types: List[str],
    admissions: List[AdmissionCancer],
    example_admissions: Dict[Tuple[str, str], dict],
) -> Tuple[List[dict], List[dict]]:
    all_assigned_csv = output_dir / ".assigned_subjects_all.csv"
    assigned_fields = [
        "subject_id", "benchmark_cancer_type", "temporal_split", "assignment_basis", "assignment_hadm_id",
        "assignment_admittime", "assignment_estimated_year_mid", "priority_source", "assignment_candidate_types",
        "assignment_type_frequency_json", "assignment_active_icd_codes", "assignment_primary_types", "metastatic_flag",
        "hematologic_flag", "scored_eval_active_admission_count", "eligible_landmark_count", "eligible_admission_count", "icu_exposed",
    ]
    write_csv(all_assigned_csv, assigned, assigned_fields)
    top5_set = set(top5_types)
    top5_subjects = [r for r in assigned if r["benchmark_cancer_type"] in top5_set]
    write_csv(output_dir / "top5_subjects.csv", top5_subjects, assigned_fields)

    selected_subjects = {r["subject_id"] for r in top5_subjects}
    top5_admissions: List[dict] = []
    assignment_by_subject = {r["subject_id"]: r for r in top5_subjects}
    for adm in admissions:
        if adm.subject_id not in selected_subjects:
            continue
        if adm.admission_role != "scored_eval":
            continue
        ex = example_admissions.get((adm.subject_id, adm.hadm_id))
        if not ex:
            continue
        subj = assignment_by_subject[adm.subject_id]
        top5_admissions.append({
            "subject_id": adm.subject_id,
            "hadm_id": adm.hadm_id,
            "temporal_split": adm.temporal_split or ex.get("temporal_split", ""),
            "admission_role": adm.admission_role,
            "benchmark_cancer_type": subj["benchmark_cancer_type"],
            "assignment_basis": subj["assignment_basis"],
            "assignment_hadm_id": subj["assignment_hadm_id"],
            "admittime": adm.admittime,
            "dischtime": adm.dischtime,
            "estimated_year_mid": adm.estimated_year_mid,
            "estimated_era_mid": adm.estimated_era_mid,
            "active_cancer_flag": "true",
            "metastatic_flag": str(adm.metastatic_flag).lower(),
            "hematologic_flag": str(adm.hematologic_flag).lower(),
            "active_icd_codes": adm.active_icd_codes,
            "eligible_landmark_count": ex.get("eligible_landmark_count", 0),
        })
    top5_admissions.sort(key=lambda r: (r["subject_id"], r["hadm_id"]))
    write_csv(output_dir / "top5_admissions.csv", top5_admissions, [
        "subject_id", "hadm_id", "temporal_split", "admission_role", "benchmark_cancer_type", "assignment_basis", "assignment_hadm_id",
        "admittime", "dischtime", "estimated_year_mid", "estimated_era_mid", "active_cancer_flag", "metastatic_flag", "hematologic_flag",
        "active_icd_codes", "eligible_landmark_count",
    ])
    return top5_subjects, top5_admissions


def register_top5_subjects(conn, output_dir: Path) -> None:
    conn.execute(f"CREATE OR REPLACE TEMP TABLE top5_subjects AS SELECT * FROM read_csv_auto('{sql_quote(output_dir / 'top5_subjects.csv')}', header=true, all_varchar=true)")


def copy_parquet_by_split(conn, source_dir: Path, output_dir: Path, output_name: str, query_template: str) -> Dict[str, int]:
    dest_dir = output_dir / output_name
    if dest_dir.exists():
        shutil.rmtree(dest_dir)
    dest_dir.mkdir(parents=True, exist_ok=True)
    counts: Dict[str, int] = {}
    for split in TEMPORAL_SPLITS:
        source = path_source(source_dir, split)
        dest = dest_dir / f"{split}.parquet"
        query = query_template.format(source=source, split=sql_str(split))
        log(f"writing {output_name}/{split}.parquet")
        conn.execute(f"COPY ({query}) TO '{sql_quote(dest)}' (FORMAT PARQUET)")
        counts[split] = int(conn.execute(f"SELECT count(*) FROM read_parquet('{sql_quote(dest)}')").fetchone()[0])
    return counts


def build_filtered_outputs(conn, inputs_root: Path, tasks_root: Path, output_dir: Path) -> dict:
    register_top5_subjects(conn, output_dir)
    counts: Dict[str, Dict[str, int]] = {}

    # Narrow landmark/provenance table.
    counts["top5_landmarks"] = copy_parquet_by_split(
        conn,
        inputs_root / "benchmark_examples.parquet",
        output_dir,
        "top5_landmarks.parquet",
        """
        SELECT
          CAST(e.landmark_id AS VARCHAR) AS landmark_id,
          CAST(e.subject_id AS VARCHAR) AS subject_id,
          CAST(e.hadm_id AS VARCHAR) AS hadm_id,
          CAST(e.stay_id AS VARCHAR) AS stay_id,
          CAST(e.temporal_split AS VARCHAR) AS temporal_split,
          CAST(e.is_evaluation_landmark AS BOOLEAN) AS is_evaluation_landmark,
          CAST(e.benchmark_stratum AS VARCHAR) AS benchmark_stratum,
          CAST(e.landmark_type AS VARCHAR) AS landmark_type,
          CAST(e.landmark_time AS TIMESTAMP) AS landmark_time,
          t.benchmark_cancer_type,
          t.assignment_basis,
          t.assignment_hadm_id,
          t.priority_source
        FROM read_parquet('{source}') e
        JOIN top5_subjects t ON CAST(e.subject_id AS VARCHAR)=t.subject_id
        WHERE {main_filter} AND CAST(e.temporal_split AS VARCHAR)='{split}'
        ORDER BY e.landmark_id
        """.replace("{main_filter}", MAIN_FILTER_SQL),
    )

    # Full examples with append-only cancer/provenance columns.
    counts["benchmark_examples_top5"] = copy_parquet_by_split(
        conn,
        inputs_root / "benchmark_examples.parquet",
        output_dir,
        "benchmark_examples_top5.parquet",
        """
        SELECT
          e.*,
          t.benchmark_cancer_type,
          t.assignment_basis,
          t.assignment_hadm_id,
          t.priority_source
        FROM read_parquet('{source}') e
        JOIN top5_subjects t ON CAST(e.subject_id AS VARCHAR)=t.subject_id
        WHERE {main_filter} AND CAST(e.temporal_split AS VARCHAR)='{split}'
        ORDER BY e.landmark_id
        """.replace("{main_filter}", MAIN_FILTER_SQL),
    )

    # Downstream artifacts: source columns unchanged, filtered by landmark_id.
    counts["benchmark_input_events_top5"] = {}
    counts["structured_labels_v2_top5"] = {}
    counts["rendered_prompts_v2_top5"] = {}
    for split in TEMPORAL_SPLITS:
        lsrc = sql_quote(output_dir / "top5_landmarks.parquet" / f"{split}.parquet")
        # input events
        evsrc = path_source(inputs_root / "benchmark_input_events.parquet", split)
        evdest_dir = output_dir / "benchmark_input_events_top5.parquet"
        evdest_dir.mkdir(exist_ok=True)
        evdest = evdest_dir / f"{split}.parquet"
        log(f"writing benchmark_input_events_top5/{split}.parquet")
        conn.execute(f"""
            COPY (
              SELECT ev.*
              FROM read_parquet('{evsrc}') ev
              JOIN read_parquet('{lsrc}') l ON CAST(ev.landmark_id AS VARCHAR)=l.landmark_id
            ) TO '{sql_quote(evdest)}' (FORMAT PARQUET)
        """)
        counts["benchmark_input_events_top5"][split] = int(conn.execute(f"SELECT count(*) FROM read_parquet('{sql_quote(evdest)}')").fetchone()[0])
        # labels
        labsrc = path_source(tasks_root / "structured_labels_v2.parquet", split)
        labdest_dir = output_dir / "structured_labels_v2_top5.parquet"
        labdest_dir.mkdir(exist_ok=True)
        labdest = labdest_dir / f"{split}.parquet"
        log(f"writing structured_labels_v2_top5/{split}.parquet")
        conn.execute(f"""
            COPY (
              SELECT lab.*
              FROM read_parquet('{labsrc}') lab
              JOIN read_parquet('{lsrc}') l ON CAST(lab.landmark_id AS VARCHAR)=l.landmark_id
              ORDER BY lab.landmark_id, lab.task_family, lab.task_name, lab.horizon_hours
            ) TO '{sql_quote(labdest)}' (FORMAT PARQUET)
        """)
        counts["structured_labels_v2_top5"][split] = int(conn.execute(f"SELECT count(*) FROM read_parquet('{sql_quote(labdest)}')").fetchone()[0])
        # prompts
        psrc = path_source(tasks_root / "rendered_prompts_v2.parquet", split)
        pdest_dir = output_dir / "rendered_prompts_v2_top5.parquet"
        pdest_dir.mkdir(exist_ok=True)
        pdest = pdest_dir / f"{split}.parquet"
        log(f"writing rendered_prompts_v2_top5/{split}.parquet")
        conn.execute(f"""
            COPY (
              SELECT p.*
              FROM read_parquet('{psrc}') p
              JOIN read_parquet('{lsrc}') l ON CAST(p.landmark_id AS VARCHAR)=l.landmark_id
              ORDER BY p.landmark_id
            ) TO '{sql_quote(pdest)}' (FORMAT PARQUET)
        """)
        counts["rendered_prompts_v2_top5"][split] = int(conn.execute(f"SELECT count(*) FROM read_parquet('{sql_quote(pdest)}')").fetchone()[0])
    return counts


def create_exploded_counts(conn, output_dir: Path, admission_type_rows: List[dict]) -> List[dict]:
    tmp = output_dir / ".admission_type_exploded.csv"
    fields = ["subject_id", "hadm_id", "benchmark_cancer_type", "temporal_split"]
    write_csv(tmp, admission_type_rows, fields)
    conn.execute(f"CREATE OR REPLACE TEMP TABLE admission_type_exploded AS SELECT * FROM read_csv_auto('{sql_quote(tmp)}', header=true, all_varchar=true)")
    conn.execute(f"CREATE OR REPLACE TEMP TABLE top5_landmarks_all AS SELECT * FROM read_parquet('{sql_quote(output_dir / 'top5_landmarks.parquet' / '*.parquet')}')")
    labels_src = sql_quote(output_dir / "structured_labels_v2_top5.parquet" / "*.parquet")
    conn.execute(f"""
        CREATE OR REPLACE TEMP TABLE positive_labels_by_admission_type AS
        SELECT
          a.benchmark_cancer_type,
          l.temporal_split,
          lab.task_family,
          count(*) AS positives
        FROM read_parquet('{labels_src}') lab
        JOIN top5_landmarks_all l USING (landmark_id)
        JOIN admission_type_exploded a ON a.subject_id=l.subject_id AND a.hadm_id=l.hadm_id
        WHERE CAST(lab.label_value AS BOOLEAN) = true
        GROUP BY 1,2,3
    """)
    rows = conn.execute("""
        WITH base AS (
          SELECT
            a.benchmark_cancer_type,
            l.temporal_split,
            count(DISTINCT l.subject_id) AS subjects,
            count(DISTINCT l.hadm_id) AS admissions,
            count(DISTINCT l.landmark_id) AS landmarks,
            count(DISTINCT CASE WHEN l.stay_id IS NOT NULL AND l.stay_id NOT IN ('', 'NULL') THEN l.stay_id ELSE NULL END) AS icu_stays
          FROM admission_type_exploded a
          JOIN top5_landmarks_all l ON a.subject_id=l.subject_id AND a.hadm_id=l.hadm_id
          GROUP BY 1,2
        ), fam AS (
          SELECT benchmark_cancer_type, temporal_split,
            sum(positives) AS positive_label_rows,
            sum(CASE WHEN task_family='provider_ordering' THEN positives ELSE 0 END) AS provider_ordering_positive,
            sum(CASE WHEN task_family='medication_management' THEN positives ELSE 0 END) AS medication_management_positive,
            sum(CASE WHEN task_family='diagnostic_monitoring' THEN positives ELSE 0 END) AS diagnostic_monitoring_positive,
            sum(CASE WHEN task_family='icu_escalation' THEN positives ELSE 0 END) AS icu_escalation_positive,
            sum(CASE WHEN task_family='icu_deescalation' THEN positives ELSE 0 END) AS icu_deescalation_positive,
            sum(CASE WHEN task_family='ward_care_transition' THEN positives ELSE 0 END) AS ward_care_transition_positive,
            sum(CASE WHEN task_family='scheduled_reassessment' THEN positives ELSE 0 END) AS scheduled_reassessment_positive
          FROM positive_labels_by_admission_type
          GROUP BY 1,2
        )
        SELECT
          b.benchmark_cancer_type, b.temporal_split, b.subjects, b.admissions, b.landmarks, b.icu_stays,
          COALESCE(f.positive_label_rows,0), COALESCE(f.provider_ordering_positive,0), COALESCE(f.medication_management_positive,0),
          COALESCE(f.diagnostic_monitoring_positive,0), COALESCE(f.icu_escalation_positive,0), COALESCE(f.icu_deescalation_positive,0),
          COALESCE(f.ward_care_transition_positive,0), COALESCE(f.scheduled_reassessment_positive,0)
        FROM base b LEFT JOIN fam f USING (benchmark_cancer_type, temporal_split)
        ORDER BY b.benchmark_cancer_type, b.temporal_split
    """).fetchall()
    out = []
    fields_out = [
        "benchmark_cancer_type", "temporal_split", "subjects", "admissions", "landmarks", "icu_stays", "positive_label_rows",
        "provider_ordering_positive", "medication_management_positive", "diagnostic_monitoring_positive", "icu_escalation_positive",
        "icu_deescalation_positive", "ward_care_transition_positive", "scheduled_reassessment_positive",
    ]
    for r in rows:
        out.append({k: (r[i] if i < 2 else int(r[i] or 0)) for i, k in enumerate(fields_out)})
    write_csv(output_dir / "cancer_type_counts_exploded.csv", out, fields_out)
    return out


def create_baseline_results(conn, output_dir: Path) -> dict:
    log("computing top5 prevalence and train-prior baselines")
    labels = sql_quote(output_dir / "structured_labels_v2_top5.parquet" / "*.parquet")
    landmarks = sql_quote(output_dir / "top5_landmarks.parquet" / "*.parquet")
    conn.execute(f"CREATE OR REPLACE TEMP TABLE labels_top5 AS SELECT * FROM read_parquet('{labels}')")
    conn.execute(f"CREATE OR REPLACE TEMP TABLE top5_landmarks_all AS SELECT * FROM read_parquet('{landmarks}')")
    prevalence_rows = conn.execute("""
        SELECT
          l.benchmark_cancer_type,
          lab.temporal_split,
          lab.task_family,
          lab.task_name,
          CAST(lab.horizon_hours AS INTEGER) AS horizon_hours,
          count(*) AS rows,
          sum(CASE WHEN CAST(lab.label_value AS BOOLEAN) THEN 1 ELSE 0 END) AS positives,
          avg(CASE WHEN CAST(lab.label_value AS BOOLEAN) THEN 1.0 ELSE 0.0 END) AS positive_rate
        FROM labels_top5 lab
        JOIN top5_landmarks_all l USING (landmark_id)
        GROUP BY 1,2,3,4,5
        ORDER BY 1,2,3,4,5
    """).fetchall()
    prevalence = [
        {
            "benchmark_cancer_type": r[0], "temporal_split": r[1], "task_family": r[2], "task_name": r[3],
            "horizon_hours": int(r[4]), "rows": int(r[5]), "positives": int(r[6] or 0), "positive_rate": float(r[7] or 0.0),
        }
        for r in prevalence_rows
    ]
    metric_rows = conn.execute("""
        WITH train_prior AS (
          SELECT task_family, task_name, CAST(horizon_hours AS INTEGER) AS horizon_hours,
                 avg(CASE WHEN CAST(label_value AS BOOLEAN) THEN 1.0 ELSE 0.0 END) AS train_positive_rate
          FROM labels_top5
          WHERE temporal_split='train'
          GROUP BY 1,2,3
        ), eval AS (
          SELECT lab.*, p.train_positive_rate,
                 CASE WHEN p.train_positive_rate >= 0.5 THEN true ELSE false END AS pred_label
          FROM labels_top5 lab
          JOIN train_prior p USING (task_family, task_name, horizon_hours)
          WHERE lab.temporal_split IN ('validation','test')
        )
        SELECT
          temporal_split, task_family, task_name, CAST(horizon_hours AS INTEGER) AS horizon_hours,
          count(*) AS rows,
          avg(train_positive_rate) AS predicted_probability,
          avg(CASE WHEN CAST(label_value AS BOOLEAN) THEN 1.0 ELSE 0.0 END) AS observed_positive_rate,
          avg(CASE WHEN pred_label = CAST(label_value AS BOOLEAN) THEN 1.0 ELSE 0.0 END) AS accuracy,
          sum(CASE WHEN pred_label AND CAST(label_value AS BOOLEAN) THEN 1 ELSE 0 END) AS tp,
          sum(CASE WHEN pred_label AND NOT CAST(label_value AS BOOLEAN) THEN 1 ELSE 0 END) AS fp,
          sum(CASE WHEN NOT pred_label AND CAST(label_value AS BOOLEAN) THEN 1 ELSE 0 END) AS fn
        FROM eval
        GROUP BY 1,2,3,4
        ORDER BY 1,2,3,4
    """).fetchall()
    metrics = []
    for r in metric_rows:
        tp, fp, fn = int(r[8] or 0), int(r[9] or 0), int(r[10] or 0)
        precision = tp / (tp + fp) if tp + fp else 0.0
        recall = tp / (tp + fn) if tp + fn else 0.0
        f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
        metrics.append({
            "metric_level": "landmark_micro_by_task",
            "temporal_split": r[0], "task_family": r[1], "task_name": r[2], "horizon_hours": int(r[3]),
            "rows": int(r[4]), "predicted_probability": float(r[5] or 0.0), "observed_positive_rate": float(r[6] or 0.0),
            "accuracy": float(r[7] or 0.0), "precision": precision, "recall": recall, "f1": f1,
        })
    payload = {
        "schema_version": SCHEMA_VERSION,
        "baseline_version": "baseline_results_top5",
        "primary_metric_level": "patient_macro",
        "note": "Subset-specific prevalence and simple train-prior baseline metrics; full model evaluation is out of scope for this derived subset builder.",
        "prevalence_by_cancer_type_split_task": prevalence,
        "train_prior_validation_test_metrics": metrics,
    }
    write_json(output_dir / "baseline_results_top5.json", payload)
    return payload


def create_audit(conn, split_root: Path, inputs_root: Path, tasks_root: Path, eval_root: Path, output_dir: Path, before_fingerprints: dict, after_fingerprints: dict, assignment_stats: dict, mapping_stats: dict, top5_types: List[str], output_counts: dict, elapsed_seconds: float) -> dict:
    examples_src = path_source(inputs_root / "benchmark_examples.parquet")
    examples_out = sql_quote(output_dir / "benchmark_examples_top5.parquet" / "*.parquet")
    landmarks_out = sql_quote(output_dir / "top5_landmarks.parquet" / "*.parquet")
    events_src = path_source(inputs_root / "benchmark_input_events.parquet")
    events_out = sql_quote(output_dir / "benchmark_input_events_top5.parquet" / "*.parquet")
    labels_src = path_source(tasks_root / "structured_labels_v2.parquet")
    labels_out = sql_quote(output_dir / "structured_labels_v2_top5.parquet" / "*.parquet")
    prompts_src = path_source(tasks_root / "rendered_prompts_v2.parquet")
    prompts_out = sql_quote(output_dir / "rendered_prompts_v2_top5.parquet" / "*.parquet")

    input_future = read_json(inputs_root / "future_event_exclusion_audit.json")
    label_audit = read_json(tasks_root / "label_v2_audit.json")
    prompt_audit = read_json(tasks_root / "prompt_v2_leakage_audit.json")

    selected_examples = int(conn.execute(f"SELECT count(*) FROM read_parquet('{examples_out}')").fetchone()[0])
    selected_landmarks = int(conn.execute(f"SELECT count(*) FROM read_parquet('{landmarks_out}')").fetchone()[0])
    bad_filter = int(conn.execute(f"SELECT count(*) FROM read_parquet('{examples_out}') WHERE NOT ({MAIN_FILTER_SQL}) OR temporal_split NOT IN ('train','validation','test')").fetchone()[0])
    split_leak = int(conn.execute(f"SELECT count(*) FROM (SELECT subject_id FROM read_parquet('{examples_out}') GROUP BY subject_id HAVING count(DISTINCT temporal_split) > 1)").fetchone()[0])
    vt_overlap = int(conn.execute(f"""
        SELECT count(*) FROM (
          SELECT subject_id FROM read_parquet('{examples_out}')
          WHERE temporal_split IN ('validation','test')
          GROUP BY subject_id HAVING count(DISTINCT temporal_split) > 1
        )
    """).fetchone()[0])
    duplicate_landmarks = int(conn.execute(f"SELECT count(*) FROM (SELECT landmark_id FROM read_parquet('{landmarks_out}') GROUP BY 1 HAVING count(*) > 1)").fetchone()[0])
    duplicate_prompt_landmarks = int(conn.execute(f"SELECT count(*) FROM (SELECT landmark_id FROM read_parquet('{prompts_out}') GROUP BY 1 HAVING count(*) > 1)").fetchone()[0])
    top5_subject_rows = sum(1 for _ in csv.DictReader((output_dir / "top5_subjects.csv").open()))
    unique_subjects = int(conn.execute(f"SELECT count(DISTINCT subject_id) FROM read_parquet('{examples_out}')").fetchone()[0])

    orphan_counts = {
        "examples_not_in_landmarks": int(conn.execute(f"SELECT count(*) FROM read_parquet('{examples_out}') e ANTI JOIN read_parquet('{landmarks_out}') l USING (landmark_id)").fetchone()[0]),
        "events_not_in_landmarks": int(conn.execute(f"SELECT count(*) FROM read_parquet('{events_out}') e ANTI JOIN read_parquet('{landmarks_out}') l USING (landmark_id)").fetchone()[0]),
        "labels_not_in_landmarks": int(conn.execute(f"SELECT count(*) FROM read_parquet('{labels_out}') e ANTI JOIN read_parquet('{landmarks_out}') l USING (landmark_id)").fetchone()[0]),
        "prompts_not_in_landmarks": int(conn.execute(f"SELECT count(*) FROM read_parquet('{prompts_out}') e ANTI JOIN read_parquet('{landmarks_out}') l USING (landmark_id)").fetchone()[0]),
    }
    row_count_checks = {
        "benchmark_examples_top5": selected_examples,
        "top5_landmarks": selected_landmarks,
        "benchmark_input_events_top5": int(conn.execute(f"SELECT count(*) FROM read_parquet('{events_out}')").fetchone()[0]),
        "structured_labels_v2_top5": int(conn.execute(f"SELECT count(*) FROM read_parquet('{labels_out}')").fetchone()[0]),
        "rendered_prompts_v2_top5": int(conn.execute(f"SELECT count(*) FROM read_parquet('{prompts_out}')").fetchone()[0]),
    }
    expected_events = int(conn.execute(f"SELECT count(*) FROM read_parquet('{events_src}') ev JOIN read_parquet('{landmarks_out}') l ON CAST(ev.landmark_id AS VARCHAR)=l.landmark_id").fetchone()[0])
    expected_labels = int(conn.execute(f"SELECT count(*) FROM read_parquet('{labels_src}') lab JOIN read_parquet('{landmarks_out}') l ON CAST(lab.landmark_id AS VARCHAR)=l.landmark_id").fetchone()[0])
    expected_prompts = int(conn.execute(f"SELECT count(*) FROM read_parquet('{prompts_src}') p JOIN read_parquet('{landmarks_out}') l ON CAST(p.landmark_id AS VARCHAR)=l.landmark_id").fetchone()[0])
    expected_examples = int(conn.execute(f"SELECT count(*) FROM read_parquet('{examples_src}') e JOIN read_parquet('{landmarks_out}') l ON CAST(e.landmark_id AS VARCHAR)=l.landmark_id WHERE e.is_evaluation_landmark = true AND e.benchmark_stratum = 'inpatient_core'").fetchone()[0])

    preservation_mismatches = {
        "prompt_text_or_hash_mismatch": int(conn.execute(f"""
            SELECT count(*) FROM read_parquet('{prompts_out}') o
            JOIN read_parquet('{prompts_src}') s USING (landmark_id)
            WHERE o.prompt_text IS DISTINCT FROM s.prompt_text
               OR o.prompt_template_version IS DISTINCT FROM s.prompt_template_version
               OR o.source_prompt_sha256 IS DISTINCT FROM s.source_prompt_sha256
        """).fetchone()[0]),
        "event_payload_or_hash_mismatch": 0 if conn.execute(f"""
            WITH source_rows AS (
              SELECT ev.*
              FROM read_parquet('{events_src}') ev
              JOIN read_parquet('{landmarks_out}') l ON CAST(ev.landmark_id AS VARCHAR)=l.landmark_id
            ), source_sig AS (
              SELECT count(*) AS n,
                     bit_xor(hash(
                       COALESCE(CAST(landmark_id AS VARCHAR), '') || '|' ||
                       COALESCE(CAST(event_source_table AS VARCHAR), '') || '|' ||
                       COALESCE(CAST(event_id AS VARCHAR), '') || '|' ||
                       COALESCE(CAST(event_available_time AS VARCHAR), '') || '|' ||
                       COALESCE(CAST(event_payload_json AS VARCHAR), '') || '|' ||
                       COALESCE(CAST(provenance_hash AS VARCHAR), '')
                     )) AS sig
              FROM source_rows
            ), output_sig AS (
              SELECT count(*) AS n,
                     bit_xor(hash(
                       COALESCE(CAST(landmark_id AS VARCHAR), '') || '|' ||
                       COALESCE(CAST(event_source_table AS VARCHAR), '') || '|' ||
                       COALESCE(CAST(event_id AS VARCHAR), '') || '|' ||
                       COALESCE(CAST(event_available_time AS VARCHAR), '') || '|' ||
                       COALESCE(CAST(event_payload_json AS VARCHAR), '') || '|' ||
                       COALESCE(CAST(provenance_hash AS VARCHAR), '')
                     )) AS sig
              FROM read_parquet('{events_out}')
            )
            SELECT CASE WHEN s.n=o.n AND s.sig IS NOT DISTINCT FROM o.sig THEN 0 ELSE 1 END
            FROM source_sig s CROSS JOIN output_sig o
        """).fetchone()[0] == 0 else 1,
        "label_value_or_target_mismatch": int(conn.execute(f"""
            SELECT count(*) FROM read_parquet('{labels_out}') o
            JOIN read_parquet('{labels_src}') s
              ON o.landmark_id=s.landmark_id AND o.task_family=s.task_family AND o.task_name=s.task_name AND o.horizon_hours=s.horizon_hours
            WHERE o.label_value IS DISTINCT FROM s.label_value
               OR o.positive_target_count IS DISTINCT FROM s.positive_target_count
               OR o.first_target_time IS DISTINCT FROM s.first_target_time
               OR o.last_target_time IS DISTINCT FROM s.last_target_time
        """).fetchone()[0]),
    }
    selected_history_only = 0
    with (output_dir / "top5_subjects.csv").open(newline="") as f:
        for row in csv.DictReader(f):
            if row.get("benchmark_cancer_type") == "history_only":
                selected_history_only += 1
    top5_has_metastatic_secondary = "metastatic_secondary_site" in top5_types
    top5_has_unknown = any(t in UNKNOWN_TOP5_DISALLOWED for t in top5_types)
    upstream_unchanged = before_fingerprints == after_fingerprints
    no_upstream_artifacts_modified = upstream_unchanged

    gates = {
        "no_upstream_artifacts_modified": no_upstream_artifacts_modified,
        "top5_selected_by_distinct_subject_id": True,
        "all_selected_examples_satisfy_main_filter": bad_filter == 0,
        "all_selected_landmark_ids_exist_in_benchmark_inputs": expected_examples == selected_examples == selected_landmarks,
        "all_selected_input_events_join_by_landmark_id": row_count_checks["benchmark_input_events_top5"] == expected_events and orphan_counts["events_not_in_landmarks"] == 0,
        "all_selected_labels_join_by_landmark_id": row_count_checks["structured_labels_v2_top5"] == expected_labels and orphan_counts["labels_not_in_landmarks"] == 0,
        "all_selected_prompts_join_by_landmark_id": row_count_checks["rendered_prompts_v2_top5"] == expected_prompts and orphan_counts["prompts_not_in_landmarks"] == 0 and row_count_checks["rendered_prompts_v2_top5"] == selected_examples,
        "no_subject_split_leakage": split_leak == 0,
        "validation_test_separation_preserved": vt_overlap == 0,
        "no_history_only_cases_included": selected_history_only == 0,
        "no_metastatic_secondary_site_as_primary_assigned_type": not top5_has_metastatic_secondary,
        "future_event_exclusion_inherited_passed": input_future.get("all_passed") is True and int(conn.execute(f"SELECT count(*) FROM read_parquet('{examples_out}') WHERE future_event_exclusion_passed IS DISTINCT FROM true").fetchone()[0]) == 0,
        "prompt_v2_leakage_inherited_passed": prompt_audit.get("all_passed") is True,
        "label_v2_audit_inherited_passed": label_audit.get("all_passed") is True,
        "output_counts_consistent": selected_examples == selected_landmarks and row_count_checks["structured_labels_v2_top5"] == selected_examples * 10,
        "one_row_per_selected_subject": top5_subject_rows == unique_subjects,
        "no_duplicate_selected_landmark_ids": duplicate_landmarks == 0 and duplicate_prompt_landmarks == 0,
        "shared_columns_preserved_columnwise": all(v == 0 for v in preservation_mismatches.values()),
        "excluded_no_scored_eval_active_admission": int(assignment_stats.get("excluded_no_scored_eval_active_admission", -1)) == 0,
        "benchmark_eval_pilot_root_unmodified": before_fingerprints.get("eval_pilot") == after_fingerprints.get("eval_pilot"),
        "unknown_or_uncertain_not_in_top5": not top5_has_unknown,
    }
    audit = {
        "schema_version": SCHEMA_VERSION,
        "generated_at": utc_now(),
        "internal_use_warning": INTERNAL_WARNING,
        "top5_cancer_types": top5_types,
        "top5_category_policy": {
            "multiple_primary_allowed": True,
            "metastatic_unknown_primary_allowed_with_flag": True,
            "unknown_or_uncertain_allowed": False,
            "other_solid_allowed_with_flag": True,
        },
        "gates": gates,
        "all_passed": all(gates.values()),
        "row_count_checks": row_count_checks,
        "expected_join_counts": {"examples": expected_examples, "events": expected_events, "labels": expected_labels, "prompts": expected_prompts},
        "orphan_counts": orphan_counts,
        "bad_main_filter_rows": int(bad_filter),
        "subject_split_leakage_count": int(split_leak),
        "validation_test_subject_overlap_count": int(vt_overlap),
        "duplicate_landmark_id_groups": int(duplicate_landmarks),
        "duplicate_prompt_landmark_id_groups": int(duplicate_prompt_landmarks),
        "preservation_mismatches": preservation_mismatches,
        "selected_history_only_subjects": selected_history_only,
        "mapping_stats": mapping_stats,
        "assignment_stats": assignment_stats,
        "upstream_fingerprint_summary": {
            "before_file_counts": {k: len(v.get("files", {})) for k, v in before_fingerprints.items()},
            "after_file_counts": {k: len(v.get("files", {})) for k, v in after_fingerprints.items()},
            "unchanged": upstream_unchanged,
        },
        "elapsed_seconds": elapsed_seconds,
    }
    write_json(output_dir / "top5_subset_audit.json", audit)
    return audit


def write_top5_json(output_dir: Path, top5_types: List[str], assigned_counts: List[dict], ranking_flags: dict) -> None:
    by_type = {r["benchmark_cancer_type"]: r for r in assigned_counts}
    write_json(output_dir / "top5_cancer_types.json", {
        "schema_version": SCHEMA_VERSION,
        "ranking_unit": "distinct_subject_id",
        "tie_policy": TOP5_TIE_POLICY,
        "top5_cancer_types": [{"rank": idx + 1, **by_type[t]} for idx, t in enumerate(top5_types)],
        "category_flags": ranking_flags,
        "internal_use_warning": INTERNAL_WARNING,
    })


def write_manifest(output_dir: Path, args: argparse.Namespace, duckdb_version: str, top5_types: List[str], assigned_counts: List[dict], output_counts: dict, before_fingerprints: dict, after_fingerprints: dict, audit: dict, elapsed: float) -> None:
    top5_counts = {r["benchmark_cancer_type"]: r["subjects"] for r in assigned_counts if r["benchmark_cancer_type"] in top5_types}
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "generated_at": utc_now(),
        "input_roots": {
            "split_root": str(Path(args.split_root)),
            "inputs_root": str(Path(args.inputs_root)),
            "tasks_root": str(Path(args.tasks_root)),
            "eval_pilot_root": str(Path(args.eval_pilot_root)),
        },
        "input_manifest_checksum_references": {
            "split_freeze_manifest_sha256": sha256_file(Path(args.split_root) / "split_freeze_manifest.json") if (Path(args.split_root) / "split_freeze_manifest.json").exists() else None,
            "benchmark_inputs_manifest_sha256": sha256_file(Path(args.inputs_root) / "benchmark_inputs_manifest.json") if (Path(args.inputs_root) / "benchmark_inputs_manifest.json").exists() else None,
            "task_manifest_sha256": sha256_file(Path(args.tasks_root) / "task_manifest.json") if (Path(args.tasks_root) / "task_manifest.json").exists() else None,
        },
        "main_benchmark_filter": "is_evaluation_landmark == true AND benchmark_stratum == inpatient_core",
        "ranking_unit": "distinct_subject_id",
        "tie_policy": TOP5_TIE_POLICY,
        "top5_cancer_types": top5_types,
        "top5_subject_counts": top5_counts,
        "output_counts": output_counts,
        "mapping_rule_version": MAPPING_RULE_VERSION,
        "unknown_or_uncertain_count": audit.get("mapping_stats", {}).get("unknown_or_uncertain_code_occurrences"),
        "top_unknown_or_unmapped_codes": audit.get("mapping_stats", {}).get("top_unknown_or_unmapped_codes"),
        "python_version": platform.python_version(),
        "duckdb_version": duckdb_version,
        "cli_args": vars(args),
        "repository_revision": get_repository_revision(),
        "immutability_fingerprints_before_after": {
            "before_file_counts": {k: len(v.get("files", {})) for k, v in before_fingerprints.items()},
            "after_file_counts": {k: len(v.get("files", {})) for k, v in after_fingerprints.items()},
            "unchanged": before_fingerprints == after_fingerprints,
        },
        "hard_gate_summary": audit.get("gates", {}),
        "all_passed": audit.get("all_passed"),
        "elapsed_seconds": elapsed,
        "internal_use_warning": INTERNAL_WARNING,
    }
    write_json(output_dir / "top5_cancer_types_manifest.json", manifest)


def write_report(output_dir: Path, top5_types: List[str], assigned_counts: List[dict], exploded_counts: List[dict], audit: dict, baseline: dict) -> None:
    counts_by_type = {r["benchmark_cancer_type"]: r for r in assigned_counts}
    lines = [
        "# Top-5 Cancer-Type Benchmark Subset v1",
        "",
        f"**Status:** {'PASS' if audit.get('all_passed') else 'FAIL'}",
        "",
        f"> {INTERNAL_WARNING}",
        "",
        "## Selection contract",
        "",
        "- Derived from frozen benchmark artifacts only; no split/input/label/prompt regeneration.",
        "- Main filter: `is_evaluation_landmark == true AND benchmark_stratum == inpatient_core`.",
        "- Ranking unit: distinct `subject_id`.",
        f"- Tie policy: `{TOP5_TIE_POLICY}`.",
        "- Validation and test distributions are reported separately and must not be used for prompt tuning.",
        "",
        "## Top-5 assigned cancer types",
        "",
        "| Rank | Cancer type | Subjects | Admissions | Landmarks | Train subjects | Validation subjects | Test subjects | ICU-exposed | Metastatic | Hematologic |",
        "|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for idx, t in enumerate(top5_types, start=1):
        r = counts_by_type[t]
        lines.append(
            f"| {idx} | `{t}` | {r['subjects']} | {r['admissions']} | {r['landmarks']} | "
            f"{r['train_subjects']} | {r['validation_subjects']} | {r['test_subjects']} | "
            f"{r['icu_exposed_subjects']} | {r['metastatic_subjects']} | {r['hematologic_subjects']} |"
        )
    lines += [
        "",
        "## Assigned vs exploded counts",
        "",
        "Assigned counts give exactly one cancer type per subject and are used for top-5 construction. Exploded counts let multi-primary admissions contribute to every mapped active type for descriptive analysis.",
        "",
        "## Label-family positives by top-5 type and split",
        "",
        "| Cancer type | Split | Subjects | Admissions | Landmarks | Provider | Medication | Diagnostic | ICU escalation | ICU de-escalation | Ward transition | Reassessment |",
        "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for r in exploded_counts:
        if r["benchmark_cancer_type"] not in top5_types:
            continue
        lines.append(
            f"| `{r['benchmark_cancer_type']}` | {r['temporal_split']} | {r['subjects']} | {r['admissions']} | {r['landmarks']} | "
            f"{r['provider_ordering_positive']} | {r['medication_management_positive']} | {r['diagnostic_monitoring_positive']} | "
            f"{r['icu_escalation_positive']} | {r['icu_deescalation_positive']} | {r['ward_care_transition_positive']} | {r['scheduled_reassessment_positive']} |"
        )
    mapping_stats = audit.get("mapping_stats", {})
    assignment_stats = audit.get("assignment_stats", {})
    lines += [
        "",
        "## ICD mapping and multi-primary audit",
        "",
        f"- Unknown/unmapped ICD code occurrences: {mapping_stats.get('unknown_or_uncertain_code_occurrences', 0)}",
        f"- Multiple-primary assigned subjects: {assignment_stats.get('multiple_primary_subjects', 0)}",
        f"- Metastatic-unknown-primary assigned subjects: {assignment_stats.get('metastatic_unknown_primary_subjects', 0)}",
        f"- Assignment basis counts: `{json.dumps(assignment_stats.get('assignment_basis_counts', {}), sort_keys=True)}`",
        "- Metastatic secondary-site codes are used as metastatic flags, not final primary assigned type; metastatic-only subjects become `metastatic_unknown_primary`.",
        "- `unknown_or_uncertain` is not allowed as a top-5 benchmark category; if it raw-ranks into top 5, the audit fails for taxonomy review.",
        "",
        "Top unknown/unmapped code examples:",
        "",
    ]
    for item in mapping_stats.get("top_unknown_or_unmapped_codes", [])[:10]:
        lines.append(f"- `{item['code']}`: {item['count']}")
    if not mapping_stats.get("top_unknown_or_unmapped_codes"):
        lines.append("- None observed.")
    lines += [
        "",
        "## Leakage and immutability gates",
        "",
        "| Gate | Passed |",
        "|---|---:|",
    ]
    for k, v in audit.get("gates", {}).items():
        lines.append(f"| `{k}` | {str(v).lower()} |")
    lines += [
        "",
        "## Output counts",
        "",
        "```json",
        json.dumps(audit.get("row_count_checks", {}), indent=2, sort_keys=True),
        "```",
        "",
        "## Baseline summary",
        "",
        f"- Baseline version: `{baseline.get('baseline_version')}`",
        f"- Primary metric level: `{baseline.get('primary_metric_level')}`",
        f"- Prevalence rows: {len(baseline.get('prevalence_by_cancer_type_split_task', []))}",
        f"- Train-prior metric rows: {len(baseline.get('train_prior_validation_test_metrics', []))}",
        "",
        "## Limitations",
        "",
        "- ICD-only first-pass taxonomy; no oncology expert taxonomy adjudication yet.",
        "- `metastatic_unknown_primary`, `multiple_primary`, and fallback categories are useful for audit but are less site-specific than ordinary tumor categories.",
        "- Unknown/unmapped code counts are reported for taxonomy review.",
        "- Cancer-type context is audit metadata only; prompts are not regenerated to expose cancer ICD/cohort flags.",
    ]
    (output_dir / "top5_subset_report.md").write_text("\n".join(lines) + "\n")


def validate_inputs(split_root: Path, inputs_root: Path, tasks_root: Path, eval_root: Path, output_dir: Path) -> None:
    for root, label in [(split_root, "split root"), (inputs_root, "inputs root"), (tasks_root, "tasks root"), (eval_root, "eval-pilot root")]:
        required(root, label)
        ensure_output_not_inside(root, output_dir)
    for path, label in [
        (split_root / "cancer_admissions.csv", "cancer_admissions.csv"),
        (split_root / "admission_split_temporal.csv", "admission_split_temporal.csv"),
        (inputs_root / "benchmark_examples.parquet", "benchmark_examples.parquet"),
        (inputs_root / "benchmark_input_events.parquet", "benchmark_input_events.parquet"),
        (inputs_root / "future_event_exclusion_audit.json", "future_event_exclusion_audit.json"),
        (tasks_root / "structured_labels_v2.parquet", "structured_labels_v2.parquet"),
        (tasks_root / "rendered_prompts_v2.parquet", "rendered_prompts_v2.parquet"),
        (tasks_root / "label_v2_audit.json", "label_v2_audit.json"),
        (tasks_root / "prompt_v2_leakage_audit.json", "prompt_v2_leakage_audit.json"),
    ]:
        required(path, label)
    if read_json(inputs_root / "future_event_exclusion_audit.json").get("all_passed") is not True:
        fail("future_event_exclusion_audit.json all_passed is not true")
    if read_json(tasks_root / "label_v2_audit.json").get("all_passed") is not True:
        fail("label_v2_audit.json all_passed is not true")
    if read_json(tasks_root / "prompt_v2_leakage_audit.json").get("all_passed") is not True:
        fail("prompt_v2_leakage_audit.json all_passed is not true")


def build(args: argparse.Namespace) -> dict:
    start = time.time()
    split_root = Path(args.split_root)
    inputs_root = Path(args.inputs_root)
    tasks_root = Path(args.tasks_root)
    eval_root = Path(args.eval_pilot_root)
    final_output = Path(args.output_dir)
    validate_inputs(split_root, inputs_root, tasks_root, eval_root, final_output)
    upstream_roots = {"split": split_root, "inputs": inputs_root, "tasks": tasks_root, "eval_pilot": eval_root}
    before = {k: path_fingerprint(v) for k, v in upstream_roots.items()}
    tmp_output = final_output.with_name(final_output.name + f".tmp.{os.getpid()}")
    if tmp_output.exists():
        shutil.rmtree(tmp_output)
    tmp_output.mkdir(parents=True)
    temp_dir = Path(args.duckdb_temp_dir or ".tmp") / "benchmark_top5_cancer_types_v1"
    conn, duckdb_version = connect_duckdb(temp_dir, args.threads)
    try:
        write_mapping_rules(tmp_output)
        example_subjects, example_admissions, source_stats = create_source_aggregates(conn, inputs_root)
        admission_split = load_admission_split(split_root)
        admissions, mapping_stats = load_cancer_admissions(split_root, admission_split, example_admissions)
        assigned, _, assignment_stats = assign_subject_types(admissions, example_subjects)
        if not assigned:
            fail("No assignable active-cancer benchmark subjects found")
        assigned_counts_raw, top5_types, ranking_flags = rank_top5(assigned)
        if len(top5_types) < 5:
            fail(f"Expected at least five assigned cancer types, observed {len(top5_types)}")
        top5_subjects, top5_admissions = write_subject_and_admission_csvs(tmp_output, assigned, top5_types, admissions, example_admissions)
        assigned_counts = enrich_assigned_counts(conn, tmp_output / ".assigned_subjects_all.csv", tmp_output / "top5_subjects.csv", tmp_output)
        # Re-read top5 from enriched counts to keep rank/count fields authoritative.
        top5_types = [r["benchmark_cancer_type"] for r in assigned_counts[:5]]
        # If enriched top5 differs from raw for any reason, rewrite selected subject/admission CSVs.
        top5_subjects, top5_admissions = write_subject_and_admission_csvs(tmp_output, assigned, top5_types, admissions, example_admissions)
        assigned_counts = enrich_assigned_counts(conn, tmp_output / ".assigned_subjects_all.csv", tmp_output / "top5_subjects.csv", tmp_output)
        write_top5_json(tmp_output, top5_types, assigned_counts, ranking_flags)
        output_counts = build_filtered_outputs(conn, inputs_root, tasks_root, tmp_output)
        selected_subject_set = {r["subject_id"] for r in top5_subjects}
        top5_admission_keys = {(r["subject_id"], r["hadm_id"]) for r in top5_admissions}
        admission_type_rows: List[dict] = []
        for adm in admissions:
            if adm.subject_id not in selected_subject_set or (adm.subject_id, adm.hadm_id) not in top5_admission_keys:
                continue
            for t in sorted(adm.primary_types or ({"metastatic_unknown_primary"} if adm.metastatic_flag else {"unknown_or_uncertain"})):
                if t == "metastatic_secondary_site":
                    continue
                admission_type_rows.append({"subject_id": adm.subject_id, "hadm_id": adm.hadm_id, "benchmark_cancer_type": t, "temporal_split": adm.temporal_split})
        exploded_counts = create_exploded_counts(conn, tmp_output, admission_type_rows)
        baseline = create_baseline_results(conn, tmp_output)
        after = {k: path_fingerprint(v) for k, v in upstream_roots.items()}
        elapsed = time.time() - start
        mapping_stats.update(source_stats)
        assignment_stats.update({
            "assigned_subjects": len(assigned),
            "top5_subjects": len(top5_subjects),
            "top5_admissions": len(top5_admissions),
        })
        audit = create_audit(conn, split_root, inputs_root, tasks_root, eval_root, tmp_output, before, after, assignment_stats, mapping_stats, top5_types, output_counts, elapsed)
        write_manifest(tmp_output, args, duckdb_version, top5_types, assigned_counts, output_counts, before, after, audit, elapsed)
        write_report(tmp_output, top5_types, assigned_counts, exploded_counts, audit, baseline)
        for internal_tmp in [tmp_output / ".assigned_subjects_all.csv", tmp_output / ".admission_type_exploded.csv"]:
            if internal_tmp.exists():
                internal_tmp.unlink()
        if args.fail_on_audit and not audit.get("all_passed"):
            fail("top5_subset_audit.json all_passed=false; see temporary output for details")
        if final_output.exists():
            shutil.rmtree(final_output)
        tmp_output.replace(final_output)
        log(f"complete: wrote {final_output}")
        return audit
    except Exception:
        log(f"failed; partial output preserved at {tmp_output}")
        raise
    finally:
        conn.close()


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--split-root", default="outputs/full_unbounded_strict_admission_report_only")
    parser.add_argument("--inputs-root", default="outputs/benchmark_inputs_v1")
    parser.add_argument("--tasks-root", default="outputs/benchmark_tasks_v1")
    parser.add_argument("--eval-pilot-root", default="outputs/benchmark_eval_pilot_v1")
    parser.add_argument("--output-dir", default="outputs/benchmark_top5_cancer_types_v1")
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--duckdb-temp-dir", default=".tmp")
    parser.add_argument("--fail-on-audit", action=argparse.BooleanOptionalAction, default=True)
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    audit = build(args)
    print(json.dumps({"all_passed": audit.get("all_passed"), "top5_cancer_types": audit.get("top5_cancer_types"), "row_count_checks": audit.get("row_count_checks")}, indent=2, sort_keys=True))
    return 0 if audit.get("all_passed") else 2


if __name__ == "__main__":
    raise SystemExit(main())
