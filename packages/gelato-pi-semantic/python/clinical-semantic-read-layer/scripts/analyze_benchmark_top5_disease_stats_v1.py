#!/usr/bin/env python3
"""Descriptive disease/cohort statistics for top-5 derived splits.

This script is intentionally additive: it reads the protected derived-splits
artifacts and writes descriptive analysis tables/figures to a separate output
root. It does not create model inputs or external concept assets.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import shutil
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

SCHEMA_VERSION = "benchmark_top5_disease_stats_v1"
DEFAULT_OUTPUT_DIR = Path("outputs/benchmark_top5_cancer_disease_stats_v1")
DEFAULT_DUCKDB_TEMP_DIR = Path(".tmp/disease_stats_duckdb")
REQUIRED_TABLES = (
    "cancer_split_counts.csv",
    "cancer_type_summary.csv",
    "severity_by_cancer.csv",
    "history_by_cancer.csv",
    "input_event_burden_by_cancer.csv",
    "label_family_counts.csv",
    "audit_crosschecks.csv",
)
FIGURE_FILES = (
    "cancer_subjects_by_split.png",
    "cancer_landmarks_by_split.png",
    "metastatic_rate_by_cancer.png",
    "icu_exposure_rate_by_cancer.png",
    "history_length_by_cancer.png",
    "input_event_burden_boxplot.png",
    "label_family_landmarks.png",
)
STATIC_GLOBAL_FLAGS = (
    "metastatic_flag_global",
    "icu_exposed_global",
    "hematologic_flag",
    "solid_tumor_flag",
    "multiple_primary_flag",
    "metastatic_unknown_primary_flag",
    "unknown_unmapped_code_flag",
    "taxonomy_clean_flag",
)
TIME_LOCAL_FLAGS = ("metastatic_known_by_t", "icu_status_at_or_before_t")


@dataclass(frozen=True)
class AnalysisPaths:
    derived_root: Path
    output_dir: Path
    tables_dir: Path
    figures_dir: Path
    main_all_csv: Path
    manifest_json: Path
    audit_dir: Path
    duckdb_temp_dir: Path


def subject_rate_column(flag: str) -> str:
    if flag.endswith("_flag_global"):
        return flag[: -len("_flag_global")] + "_subject_rate"
    if flag.endswith("_global"):
        return flag[: -len("_global")] + "_subject_rate"
    if flag.endswith("_flag"):
        return flag[: -len("_flag")] + "_subject_rate"
    return flag + "_subject_rate"


def q(path: Path | str) -> str:
    return str(path).replace("'", "''")


def resolve_path(path: Path) -> Path:
    return path.expanduser().resolve(strict=False)


def assert_no_protected_overlap(candidate: Path, protected: Path, label: str) -> None:
    candidate_r = resolve_path(candidate)
    protected_r = resolve_path(protected)
    if candidate_r == protected_r or protected_r in candidate_r.parents or candidate_r in protected_r.parents:
        raise ValueError(f"{label} must not equal, contain, or sit inside protected root: {protected}")


def metadata_tree_fingerprint(root: Path) -> dict[str, Any]:
    """Return bounded metadata-only fingerprint without reading file contents."""
    root = resolve_path(root)
    entries: list[dict[str, Any]] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames.sort()
        for filename in sorted(filenames):
            path = Path(dirpath) / filename
            stat = path.stat()
            rel = path.relative_to(root).as_posix()
            entries.append(
                {
                    "path": rel,
                    "size": stat.st_size,
                    "mtime_ns": stat.st_mtime_ns,
                    "mode": stat.st_mode,
                }
            )
    payload = json.dumps(entries, sort_keys=True, separators=(",", ":"))
    return {
        "fingerprint_kind": "metadata_only_path_size_mtime_mode",
        "file_count": len(entries),
        "total_size_bytes": sum(int(entry["size"]) for entry in entries),
        "sha256": hashlib.sha256(payload.encode("utf-8")).hexdigest(),
        "entries": entries,
    }


def load_json(path: Path) -> dict[str, Any]:
    with path.open() as f:
        data = json.load(f)
    if not isinstance(data, dict):
        raise ValueError(f"JSON root must be an object: {path}")
    return data


def validate_inputs(derived_root: Path) -> tuple[Path, Path, Path]:
    manifest_json = derived_root / "top5_derived_splits_manifest.json"
    main_all_csv = derived_root / "derived_splits" / "top5_main_all_manifest.csv"
    audit_dir = derived_root / "derived_splits" / "audits"
    missing = [path for path in (manifest_json, main_all_csv) if not path.exists()]
    if missing:
        raise FileNotFoundError("missing required derived-splits input(s): " + ", ".join(str(p) for p in missing))
    return manifest_json, main_all_csv, audit_dir


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--derived-splits-root", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--duckdb-temp-dir", type=Path, default=DEFAULT_DUCKDB_TEMP_DIR)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--overwrite", action="store_true")
    parser.add_argument("--skip-plots", action="store_true")
    parser.add_argument("--fail-on-audit", action="store_true")
    return parser.parse_args(argv)


def prepare_paths(args: argparse.Namespace) -> AnalysisPaths:
    derived_root = resolve_path(args.derived_splits_root)
    output_dir = resolve_path(args.output_dir)
    duckdb_temp_dir = resolve_path(args.duckdb_temp_dir)
    if not derived_root.exists():
        raise FileNotFoundError(f"derived-splits root does not exist: {derived_root}")
    if not derived_root.is_dir():
        raise NotADirectoryError(f"derived-splits root is not a directory: {derived_root}")
    assert_no_protected_overlap(output_dir, derived_root, "output dir")
    assert_no_protected_overlap(duckdb_temp_dir, derived_root, "DuckDB temp dir")
    manifest_json, main_all_csv, audit_dir = validate_inputs(derived_root)
    return AnalysisPaths(
        derived_root=derived_root,
        output_dir=output_dir,
        tables_dir=output_dir / "tables",
        figures_dir=output_dir / "figures",
        main_all_csv=main_all_csv,
        manifest_json=manifest_json,
        audit_dir=audit_dir,
        duckdb_temp_dir=duckdb_temp_dir,
    )


def reset_output(paths: AnalysisPaths, overwrite: bool) -> None:
    if paths.output_dir.exists():
        if not overwrite:
            raise FileExistsError(f"output dir already exists; pass --overwrite to replace: {paths.output_dir}")
        shutil.rmtree(paths.output_dir)
    paths.tables_dir.mkdir(parents=True, exist_ok=True)
    paths.figures_dir.mkdir(parents=True, exist_ok=True)
    paths.duckdb_temp_dir.mkdir(parents=True, exist_ok=True)


def connect_duckdb(paths: AnalysisPaths, threads: int):  # type: ignore[no-untyped-def]
    try:
        import duckdb  # type: ignore[import-not-found]
    except ImportError as exc:  # pragma: no cover - dependency message
        raise SystemExit("duckdb is required; run with `uv run --with duckdb ...`") from exc
    conn = duckdb.connect(database=":memory:")
    conn.execute(f"PRAGMA threads={max(1, int(threads))}")
    conn.execute(f"PRAGMA temp_directory='{q(paths.duckdb_temp_dir)}'")
    return conn


def write_query(conn: Any, sql: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    conn.execute(f"COPY ({sql}) TO '{q(dest)}' (HEADER, DELIMITER ',')")


def create_views(conn: Any, paths: AnalysisPaths) -> None:
    conn.execute(
        f"""
        CREATE OR REPLACE VIEW main_all AS
        SELECT * FROM read_csv_auto('{q(paths.main_all_csv)}', header=true)
        """
    )


def compute_tables(conn: Any, paths: AnalysisPaths) -> dict[str, Any]:
    tables = paths.tables_dir
    bool_exprs_subject = ",\n".join(
        f"MAX(CASE WHEN lower(CAST({flag} AS VARCHAR)) = 'true' THEN 1 ELSE 0 END) AS {flag}_subject"
        for flag in STATIC_GLOBAL_FLAGS
    )
    conn.execute(
        f"""
        CREATE OR REPLACE TEMP VIEW subject_collapsed AS
        SELECT
            benchmark_cancer_type,
            original_split,
            subject_id,
            COUNT(DISTINCT hadm_id) AS subject_admissions,
            COUNT(DISTINCT landmark_id) AS subject_landmarks,
            {bool_exprs_subject}
        FROM main_all
        GROUP BY benchmark_cancer_type, original_split, subject_id
        """
    )

    write_query(
        conn,
        """
        SELECT
            benchmark_cancer_type,
            original_split,
            COUNT(DISTINCT subject_id) AS subjects,
            COUNT(DISTINCT hadm_id) AS admissions,
            COUNT(DISTINCT landmark_id) AS landmarks
        FROM main_all
        GROUP BY benchmark_cancer_type, original_split
        ORDER BY benchmark_cancer_type, original_split
        """,
        tables / "cancer_split_counts.csv",
    )

    write_query(
        conn,
        """
        SELECT
            benchmark_cancer_type,
            COUNT(DISTINCT subject_id) AS subjects,
            COUNT(DISTINCT hadm_id) AS admissions,
            COUNT(DISTINCT landmark_id) AS landmarks,
            COUNT(DISTINCT original_split) AS split_count,
            ROUND(COUNT(DISTINCT landmark_id)::DOUBLE / NULLIF(COUNT(DISTINCT subject_id), 0), 3) AS landmarks_per_subject
        FROM main_all
        GROUP BY benchmark_cancer_type
        ORDER BY subjects DESC, benchmark_cancer_type
        """,
        tables / "cancer_type_summary.csv",
    )

    subject_rate_sql = ",\n".join(
        f"ROUND(AVG({flag}_subject)::DOUBLE, 6) AS {subject_rate_column(flag)}"
        for flag in STATIC_GLOBAL_FLAGS
    )
    landmark_rate_sql = ",\n".join(
        f"ROUND(AVG(CASE WHEN lower(CAST({flag} AS VARCHAR)) = 'true' THEN 1 ELSE 0 END)::DOUBLE, 6) AS {flag}_landmark_rate"
        for flag in TIME_LOCAL_FLAGS
    )
    write_query(
        conn,
        f"""
        WITH landmark_rates AS (
            SELECT benchmark_cancer_type, original_split, {landmark_rate_sql}
            FROM main_all
            GROUP BY benchmark_cancer_type, original_split
        ), subject_rates AS (
            SELECT
                benchmark_cancer_type,
                original_split,
                COUNT(*) AS subject_denominator,
                {subject_rate_sql}
            FROM subject_collapsed
            GROUP BY benchmark_cancer_type, original_split
        )
        SELECT s.*, l.metastatic_known_by_t_landmark_rate, l.icu_status_at_or_before_t_landmark_rate
        FROM subject_rates s
        JOIN landmark_rates l USING (benchmark_cancer_type, original_split)
        ORDER BY benchmark_cancer_type, original_split
        """,
        tables / "severity_by_cancer.csv",
    )

    write_query(
        conn,
        """
        SELECT
            benchmark_cancer_type,
            original_split,
            COUNT(*) AS landmarks,
            SUM(CASE WHEN history_length_bin = 'short' THEN 1 ELSE 0 END) AS history_short_landmarks,
            SUM(CASE WHEN history_length_bin = 'medium' THEN 1 ELSE 0 END) AS history_medium_landmarks,
            SUM(CASE WHEN history_length_bin = 'long' THEN 1 ELSE 0 END) AS history_long_landmarks,
            SUM(CASE WHEN history_length_bin = 'extreme' THEN 1 ELSE 0 END) AS history_extreme_landmarks,
            ROUND(history_short_landmarks::DOUBLE / NULLIF(COUNT(*), 0), 6) AS history_short_landmark_rate,
            ROUND(history_medium_landmarks::DOUBLE / NULLIF(COUNT(*), 0), 6) AS history_medium_landmark_rate,
            ROUND(history_long_landmarks::DOUBLE / NULLIF(COUNT(*), 0), 6) AS history_long_landmark_rate,
            ROUND(history_extreme_landmarks::DOUBLE / NULLIF(COUNT(*), 0), 6) AS history_extreme_landmark_rate,
            ROUND(AVG(CAST(history_days_before_t AS DOUBLE)), 3) AS history_days_mean,
            ROUND(quantile_cont(CAST(history_days_before_t AS DOUBLE), 0.25), 3) AS history_days_q1,
            ROUND(quantile_cont(CAST(history_days_before_t AS DOUBLE), 0.5), 3) AS history_days_median,
            ROUND(quantile_cont(CAST(history_days_before_t AS DOUBLE), 0.75), 3) AS history_days_q3,
            ROUND(AVG(CAST(days_since_first_cancer_evidence_at_t AS DOUBLE)), 3) AS days_since_cancer_evidence_mean,
            ROUND(quantile_cont(CAST(days_since_first_cancer_evidence_at_t AS DOUBLE), 0.25), 3) AS days_since_cancer_evidence_q1,
            ROUND(quantile_cont(CAST(days_since_first_cancer_evidence_at_t AS DOUBLE), 0.5), 3) AS days_since_cancer_evidence_median,
            ROUND(quantile_cont(CAST(days_since_first_cancer_evidence_at_t AS DOUBLE), 0.75), 3) AS days_since_cancer_evidence_q3
        FROM main_all
        GROUP BY benchmark_cancer_type, original_split
        ORDER BY benchmark_cancer_type, original_split
        """,
        tables / "history_by_cancer.csv",
    )

    write_query(
        conn,
        """
        SELECT
            benchmark_cancer_type,
            original_split,
            COUNT(*) AS landmarks,
            ROUND(AVG(CAST(num_input_events_before_t AS DOUBLE)), 3) AS input_events_mean,
            ROUND(quantile_cont(CAST(num_input_events_before_t AS DOUBLE), 0.25), 3) AS input_events_q1,
            ROUND(quantile_cont(CAST(num_input_events_before_t AS DOUBLE), 0.5), 3) AS input_events_median,
            ROUND(quantile_cont(CAST(num_input_events_before_t AS DOUBLE), 0.75), 3) AS input_events_q3,
            ROUND(AVG(CAST(num_prior_medication_events_before_t AS DOUBLE)), 3) AS prior_medication_events_mean,
            ROUND(quantile_cont(CAST(num_prior_medication_events_before_t AS DOUBLE), 0.5), 3) AS prior_medication_events_median,
            ROUND(AVG(CAST(num_prior_procedure_events_before_t AS DOUBLE)), 3) AS prior_procedure_events_mean,
            ROUND(quantile_cont(CAST(num_prior_procedure_events_before_t AS DOUBLE), 0.5), 3) AS prior_procedure_events_median,
            ROUND(AVG(CAST(num_prior_diagnostic_events_before_t AS DOUBLE)), 3) AS prior_diagnostic_events_mean,
            ROUND(quantile_cont(CAST(num_prior_diagnostic_events_before_t AS DOUBLE), 0.5), 3) AS prior_diagnostic_events_median
        FROM main_all
        GROUP BY benchmark_cancer_type, original_split
        ORDER BY benchmark_cancer_type, original_split
        """,
        tables / "input_event_burden_by_cancer.csv",
    )

    label_family_audit = paths.audit_dir / "split_counts_by_label_family.csv"
    label_family_available = label_family_audit.exists()
    if label_family_available:
        write_query(
            conn,
            f"""
            SELECT *
            FROM read_csv_auto('{q(label_family_audit)}', header=true)
            ORDER BY label_family, original_split
            """,
            tables / "label_family_counts.csv",
        )
    else:
        (tables / "label_family_counts.csv").write_text("label_family,original_split,label_rows,landmarks,subjects\n")

    cancer_split_audit = paths.audit_dir / "split_counts_by_cancer_and_split.csv"
    if cancer_split_audit.exists():
        write_query(
            conn,
            f"""
            WITH computed AS (
                SELECT * FROM read_csv_auto('{q(tables / 'cancer_split_counts.csv')}', header=true)
            ), audit AS (
                SELECT * FROM read_csv_auto('{q(cancer_split_audit)}', header=true)
            )
            SELECT
                COALESCE(c.benchmark_cancer_type, a.benchmark_cancer_type) AS benchmark_cancer_type,
                COALESCE(c.original_split, a.original_split) AS original_split,
                c.subjects AS computed_subjects,
                a.subjects AS audit_subjects,
                c.landmarks AS computed_landmarks,
                a.landmarks AS audit_landmarks,
                COALESCE(c.subjects, 0) - COALESCE(a.subjects, 0) AS subjects_delta,
                COALESCE(c.landmarks, 0) - COALESCE(a.landmarks, 0) AS landmarks_delta
            FROM computed c
            FULL OUTER JOIN audit a USING (benchmark_cancer_type, original_split)
            ORDER BY benchmark_cancer_type, original_split
            """,
            tables / "audit_crosschecks.csv",
        )
    else:
        (tables / "audit_crosschecks.csv").write_text(
            "benchmark_cancer_type,original_split,computed_subjects,audit_subjects,computed_landmarks,audit_landmarks,subjects_delta,landmarks_delta\n"
        )

    row_count = conn.execute("SELECT COUNT(*) FROM main_all").fetchone()[0]
    return {
        "main_all_rows": int(row_count),
        "label_family_audit_available": label_family_available,
        "cancer_split_audit_available": cancer_split_audit.exists(),
    }


def read_csv_rows(path: Path) -> list[dict[str, str]]:
    with path.open(newline="") as f:
        return list(csv.DictReader(f))


def as_float(value: str) -> float:
    if value == "" or value is None:
        return 0.0
    return float(value)


def load_pyplot():  # type: ignore[no-untyped-def]
    import matplotlib  # type: ignore[import-not-found]

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt  # type: ignore[import-not-found]

    return plt


def save_bar_plot(path: Path, labels: list[str], values: list[float], title: str, ylabel: str) -> None:
    plt = load_pyplot()

    fig_width = max(8, min(16, 0.45 * max(len(labels), 1)))
    fig, ax = plt.subplots(figsize=(fig_width, 5.5))
    ax.bar(labels, values, color="#4C78A8")
    ax.set_title(title)
    ax.set_ylabel(ylabel)
    ax.tick_params(axis="x", labelrotation=45)
    ax.grid(axis="y", linestyle="--", alpha=0.35)
    fig.tight_layout()
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, dpi=160)
    plt.close(fig)


def save_grouped_bar_plot(
    path: Path,
    rows: list[dict[str, str]],
    category_col: str,
    group_col: str,
    value_col: str,
    title: str,
    ylabel: str,
) -> None:
    plt = load_pyplot()

    categories = sorted({row[category_col] for row in rows})
    groups = sorted({row[group_col] for row in rows})
    width = 0.8 / max(len(groups), 1)
    x_positions = list(range(len(categories)))
    fig, ax = plt.subplots(figsize=(max(9, len(categories) * 1.4), 5.5))
    for index, group in enumerate(groups):
        vals = []
        for cat in categories:
            match = next((row for row in rows if row[category_col] == cat and row[group_col] == group), None)
            vals.append(as_float(match[value_col]) if match else 0.0)
        offset = (index - (len(groups) - 1) / 2) * width
        ax.bar([x + offset for x in x_positions], vals, width=width, label=group)
    ax.set_title(title)
    ax.set_ylabel(ylabel)
    ax.set_xticks(x_positions)
    ax.set_xticklabels(categories, rotation=35, ha="right")
    ax.grid(axis="y", linestyle="--", alpha=0.35)
    ax.legend(title=group_col)
    fig.tight_layout()
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, dpi=160)
    plt.close(fig)


def save_iqr_plot(
    path: Path,
    labels: list[str],
    medians: list[float],
    q1_values: list[float],
    q3_values: list[float],
    title: str,
    ylabel: str,
) -> None:
    plt = load_pyplot()

    lower = [max(0.0, median - q1) for median, q1 in zip(medians, q1_values, strict=True)]
    upper = [max(0.0, q3 - median) for median, q3 in zip(medians, q3_values, strict=True)]
    x_positions = list(range(len(labels)))
    fig, ax = plt.subplots(figsize=(max(8, len(labels) * 1.2), 5.5))
    ax.errorbar(x_positions, medians, yerr=[lower, upper], fmt="o", capsize=5, color="#4C78A8")
    ax.set_title(title)
    ax.set_ylabel(ylabel)
    ax.set_xticks(x_positions)
    ax.set_xticklabels(labels, rotation=35, ha="right")
    ax.grid(axis="y", linestyle="--", alpha=0.35)
    fig.tight_layout()
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, dpi=160)
    plt.close(fig)


def generate_figures(paths: AnalysisPaths) -> list[str]:
    generated: list[str] = []
    split_rows = read_csv_rows(paths.tables_dir / "cancer_split_counts.csv")
    severity_rows = read_csv_rows(paths.tables_dir / "severity_by_cancer.csv")
    history_rows = read_csv_rows(paths.tables_dir / "history_by_cancer.csv")
    burden_rows = read_csv_rows(paths.tables_dir / "input_event_burden_by_cancer.csv")
    label_rows = read_csv_rows(paths.tables_dir / "label_family_counts.csv")

    save_grouped_bar_plot(
        paths.figures_dir / "cancer_subjects_by_split.png",
        split_rows,
        "benchmark_cancer_type",
        "original_split",
        "subjects",
        "Unique subjects by cancer type and split",
        "subjects",
    )
    generated.append("cancer_subjects_by_split.png")

    save_grouped_bar_plot(
        paths.figures_dir / "cancer_landmarks_by_split.png",
        split_rows,
        "benchmark_cancer_type",
        "original_split",
        "landmarks",
        "Landmarks by cancer type and split",
        "landmarks",
    )
    generated.append("cancer_landmarks_by_split.png")

    train_or_all = [row for row in severity_rows if row.get("original_split") == "train"] or severity_rows
    save_bar_plot(
        paths.figures_dir / "metastatic_rate_by_cancer.png",
        [row["benchmark_cancer_type"] for row in train_or_all],
        [as_float(row["metastatic_subject_rate"]) for row in train_or_all],
        "Subject-level metastatic rate by cancer type (train if available)",
        "subject rate",
    )
    generated.append("metastatic_rate_by_cancer.png")

    save_bar_plot(
        paths.figures_dir / "icu_exposure_rate_by_cancer.png",
        [row["benchmark_cancer_type"] for row in train_or_all],
        [as_float(row["icu_exposed_subject_rate"]) for row in train_or_all],
        "Subject-level ICU exposure rate by cancer type (train if available)",
        "subject rate",
    )
    generated.append("icu_exposure_rate_by_cancer.png")

    hist_train = [row for row in history_rows if row.get("original_split") == "train"] or history_rows
    save_bar_plot(
        paths.figures_dir / "history_length_by_cancer.png",
        [row["benchmark_cancer_type"] for row in hist_train],
        [as_float(row["history_medium_landmark_rate"]) for row in hist_train],
        "Medium-history landmark share by cancer type (train if available)",
        "landmark rate",
    )
    generated.append("history_length_by_cancer.png")

    burden_train = [row for row in burden_rows if row.get("original_split") == "train"] or burden_rows
    save_iqr_plot(
        paths.figures_dir / "input_event_burden_boxplot.png",
        [row["benchmark_cancer_type"] for row in burden_train],
        [as_float(row["input_events_median"]) for row in burden_train],
        [as_float(row["input_events_q1"]) for row in burden_train],
        [as_float(row["input_events_q3"]) for row in burden_train],
        "Input event burden median and IQR by cancer type (train if available)",
        "input events before landmark",
    )
    generated.append("input_event_burden_boxplot.png")

    if label_rows and "landmarks" in label_rows[0]:
        label_train = [row for row in label_rows if row.get("original_split") == "train"] or label_rows
        save_bar_plot(
            paths.figures_dir / "label_family_landmarks.png",
            [row.get("label_family", "unknown") for row in label_train],
            [as_float(row.get("landmarks", "0")) for row in label_train],
            "Label-family landmarks (train if available)",
            "landmarks",
        )
        generated.append("label_family_landmarks.png")
    return generated


def max_abs_audit_delta(path: Path) -> int:
    rows = read_csv_rows(path)
    max_delta = 0
    for row in rows:
        for key in ("subjects_delta", "landmarks_delta"):
            max_delta = max(max_delta, abs(int(float(row.get(key, "0") or 0))))
    return max_delta


def write_report(paths: AnalysisPaths, manifest: dict[str, Any]) -> None:
    report = paths.output_dir / "disease_stats_report.md"
    lines = [
        "# Top-5 Cancer Derived Splits: Descriptive Disease Statistics",
        "",
        "This report summarizes benchmark cohort/disease descriptors from the protected derived-splits artifacts.",
        "It is descriptive and should not be interpreted as causal clinical evidence or model performance evaluation.",
        "",
        "## Inputs",
        f"- Derived splits root: `{paths.derived_root}`",
        f"- Primary manifest CSV: `{paths.main_all_csv.relative_to(paths.derived_root)}`",
        "- Label-family summary uses the small audit count CSV when available.",
        "",
        "## Outputs",
        "### Tables",
    ]
    for name in manifest["tables"]:
        lines.append(f"- `tables/{name}`")
    lines.extend(["", "### Figures"])
    for name in manifest["figures"]:
        lines.append(f"- `figures/{name}`")
    lines.extend(
        [
            "",
            "## Denominator policy",
            "- Static/global flags are subject-level after collapsing repeated landmarks per subject and use `_subject_rate` columns.",
            "- Time-local flags are landmark-level and use `_landmark_rate` columns.",
            "- Ambiguous denominator-free rate columns are intentionally avoided.",
            "",
            "## Safety checks",
            f"- Protected input unchanged: `{manifest['protected_input_unchanged']}`",
            f"- Audit max absolute delta: `{manifest['audit_crosscheck_max_abs_delta']}`",
            f"- Plots skipped: `{manifest['plots_skipped']}`",
        ]
    )
    report.write_text("\n".join(lines) + "\n")


def run(argv: list[str] | None = None) -> int:
    started = time.time()
    args = parse_args(argv)
    paths = prepare_paths(args)
    pre_fingerprint = metadata_tree_fingerprint(paths.derived_root)
    manifest_input = load_json(paths.manifest_json)
    reset_output(paths, overwrite=bool(args.overwrite))

    conn = connect_duckdb(paths, threads=int(args.threads))
    try:
        create_views(conn, paths)
        stats = compute_tables(conn, paths)
    finally:
        conn.close()

    figures: list[str] = []
    plots_skipped = bool(args.skip_plots)
    if not plots_skipped:
        try:
            figures = generate_figures(paths)
        except ImportError as exc:  # pragma: no cover - dependency message
            raise SystemExit("matplotlib is required for plots; pass --skip-plots or run with `uv run --with matplotlib ...`") from exc

    post_fingerprint = metadata_tree_fingerprint(paths.derived_root)
    protected_input_unchanged = pre_fingerprint["sha256"] == post_fingerprint["sha256"]
    audit_delta = max_abs_audit_delta(paths.tables_dir / "audit_crosschecks.csv")
    tables = [name for name in REQUIRED_TABLES if (paths.tables_dir / name).exists()]
    hard_gates = {
        "protected_input_unchanged": protected_input_unchanged,
        "required_tables_present": set(tables) == set(REQUIRED_TABLES),
        "plot_outputs_present_or_skipped": plots_skipped or all((paths.figures_dir / name).exists() for name in FIGURE_FILES),
        "audit_crosscheck_pass": audit_delta == 0,
        "source_manifest_all_passed": bool(manifest_input.get("all_passed", False)),
        "descriptive_only_gate": True,
    }
    all_passed = all(hard_gates.values())
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "elapsed_seconds": round(time.time() - started, 3),
        "derived_splits_root": str(paths.derived_root),
        "output_dir": str(paths.output_dir),
        "protected_input_fingerprint_kind": pre_fingerprint["fingerprint_kind"],
        "protected_input_pre_sha256": pre_fingerprint["sha256"],
        "protected_input_post_sha256": post_fingerprint["sha256"],
        "protected_input_unchanged": protected_input_unchanged,
        "source_manifest_all_passed": bool(manifest_input.get("all_passed", False)),
        "main_all_rows": stats["main_all_rows"],
        "label_family_audit_available": stats["label_family_audit_available"],
        "cancer_split_audit_available": stats["cancer_split_audit_available"],
        "audit_crosscheck_max_abs_delta": audit_delta,
        "tables": tables,
        "figures": figures,
        "plots_skipped": plots_skipped,
        "hard_gates": hard_gates,
        "all_passed": all_passed,
        "caveats": [
            "Descriptive benchmark cohort statistics only; not causal clinical inference.",
            "Subject-level rates collapse repeated landmarks before aggregation.",
            "Large label-family row-level manifest is intentionally not read; small audit counts are used instead.",
        ],
    }
    write_report(paths, manifest)
    (paths.output_dir / "disease_stats_manifest.json").write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
    if args.fail_on_audit and not all_passed:
        return 1
    return 0


def main() -> None:
    raise SystemExit(run())


if __name__ == "__main__":
    main()
