from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping

from semantic_read_layer.assets.omop_athena import (
    file_fingerprint,
    import_duckdb,
    read_json,
    sha256_file,
    sql_path,
    utc_now,
    write_json,
)

SCHEMA_VERSION = "lab_transfer_full_preflight_v1"
LABITEM_UNKNOWN_BUCKET = "UNK_LABITEM"
CAREUNIT_UNKNOWN_BUCKET = "UNK_CAREUNIT"

LABITEM_INVENTORY_COLUMNS = [
    "landmark_id",
    "subject_id",
    "hadm_id",
    "stay_id",
    "split",
    "benchmark_cancer_type",
    "source_event_table",
    "source_event_id",
    "event_available_time",
    "landmark_time",
    "included_in_prompt",
    "source_provenance_hash",
    "itemid",
    "lab_label",
    "lab_category",
    "lab_value_unit_observed",
    "concept_system",
    "concept_code",
    "concept_level",
    "candidate_status",
    "blocking_reason",
    "model_facing_feature",
    "artifact_kind",
]

CAREUNIT_INVENTORY_COLUMNS = [
    "landmark_id",
    "subject_id",
    "hadm_id",
    "stay_id",
    "split",
    "benchmark_cancer_type",
    "source_event_table",
    "source_event_id",
    "event_available_time",
    "landmark_time",
    "included_in_prompt",
    "source_provenance_hash",
    "raw_careunit",
    "normalized_careunit",
    "concept_system",
    "concept_code",
    "concept_level",
    "candidate_status",
    "blocking_reason",
    "model_facing_feature",
    "artifact_kind",
]

FORBIDDEN_INVENTORY_COLUMNS = [
    "landmark_id",
    "source_event_table",
    "source_event_id",
    "domain",
    "event_available_time",
    "landmark_time",
    "included_in_prompt",
    "report_only_reason",
    "model_facing_feature",
    "artifact_kind",
]

REQUIRED_GATES = [
    "full_preflight_only_gate",
    "frozen_source_gate",
    "prompt_temporal_audit_gate",
    "domain_decision_coverage_gate",
    "no_raw_reselection_gate",
    "report_only_forbidden_domain_gate",
    "immutability_gate",
    "asset_policy_gate",
    "artifact_schema_gate",
]

FORBIDDEN_REPORT_ONLY_DOMAINS = [
    "diagnosis_report_only",
    "procedure_report_only",
    "microbiology_report_only",
    "unsupported_report_only",
]


@dataclass(frozen=True)
class LabTransferPreflightPaths:
    semantic_root: Path
    top5_root: Path

    @property
    def events(self) -> Path:
        return self.top5_root / "benchmark_input_events_top5.parquet"

    @property
    def landmarks(self) -> Path:
        return self.top5_root / "top5_landmarks.parquet"

    @property
    def audits_dir(self) -> Path:
        return self.semantic_root / "audits"

    @property
    def decisions_dir(self) -> Path:
        return self.semantic_root / "decisions"

    @property
    def labitem_preflight(self) -> Path:
        return self.audits_dir / "labitem_payload_coverage_preflight_full_v1.json"

    @property
    def labitem_inventory(self) -> Path:
        return self.audits_dir / "labitem_inventory_full_v1.parquet"

    @property
    def labitem_vocab_feasibility(self) -> Path:
        return self.audits_dir / "labitem_vocab_feasibility_full_v1.json"

    @property
    def labitem_unknown_bucket(self) -> Path:
        return self.audits_dir / "labitem_unknown_bucket_estimate_full_v1.json"

    @property
    def careunit_preflight(self) -> Path:
        return self.audits_dir / "careunit_payload_coverage_preflight_full_v1.json"

    @property
    def careunit_inventory(self) -> Path:
        return self.audits_dir / "careunit_inventory_full_v1.parquet"

    @property
    def careunit_vocab_feasibility(self) -> Path:
        return self.audits_dir / "careunit_vocab_feasibility_full_v1.json"

    @property
    def careunit_unknown_bucket(self) -> Path:
        return self.audits_dir / "careunit_unknown_bucket_estimate_full_v1.json"

    @property
    def domain_coverage(self) -> Path:
        return self.audits_dir / "multidomain_domain_decision_coverage_full_readonly_v1.json"

    @property
    def forbidden_inventory(self) -> Path:
        return self.audits_dir / "multidomain_report_only_forbidden_domains_full_v1.parquet"

    @property
    def decision_json(self) -> Path:
        return self.decisions_dir / "lab_transfer_full_preflight_v1_decision.json"

    @property
    def decision_md(self) -> Path:
        return self.decisions_dir / "lab_transfer_full_preflight_v1_decision.md"

    @property
    def labitem_asset_pack(self) -> Path:
        return self.semantic_root / "runtime" / "assets" / "labitem_semantic_asset_pack_v1"

    @property
    def careunit_asset_pack(self) -> Path:
        return self.semantic_root / "runtime" / "assets" / "careunit_semantic_asset_pack_v1"

    @property
    def semantic_manifest(self) -> Path:
        return self.semantic_root / "semantic_concepts_manifest.json"

    @property
    def official_labitem_table(self) -> Path:
        return self.semantic_root / "concept_tables" / "landmark_labitem_concepts.parquet"

    @property
    def official_careunit_table(self) -> Path:
        return self.semantic_root / "concept_tables" / "landmark_careunit_concepts.parquet"


def _con() -> Any:
    return import_duckdb().connect(database=":memory:")


def _quote(path: Path | str) -> str:
    return sql_path(path)


def _copy_query(con: Any, query: str, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    con.execute(f"COPY ({query}) TO '{_quote(path)}' (FORMAT PARQUET)")


def _fetch_dicts(con: Any, query: str) -> list[dict[str, Any]]:
    cur = con.execute(query)
    columns = [desc[0] for desc in cur.description]
    return [dict(zip(columns, row)) for row in cur.fetchall()]


def _fetch_one_dict(con: Any, query: str) -> dict[str, Any]:
    rows = _fetch_dicts(con, query)
    return rows[0] if rows else {}


def _parquet_columns(con: Any, path: Path) -> list[str]:
    if not path.exists():
        return []
    rows = con.execute(f"DESCRIBE SELECT * FROM read_parquet('{_quote(path)}')").fetchall()
    return [str(row[0]) for row in rows]


def _count_rows(con: Any, path: Path) -> int:
    if not path.exists():
        return 0
    return int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{_quote(path)}')").fetchone()[0] or 0)


def _safe_file_fingerprint(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {"path": str(path), "exists": False}
    return file_fingerprint(path)


def _fingerprint_matches(recorded: Mapping[str, Any], current: Mapping[str, Any]) -> bool:
    for key in ("exists", "is_directory", "file_count", "size_bytes", "sha256"):
        if recorded.get(key) != current.get(key):
            return False
    return True


def _rate_expr(numerator: str, denominator: str) -> str:
    return f"CASE WHEN {denominator} > 0 THEN CAST({numerator} AS DOUBLE) / CAST({denominator} AS DOUBLE) ELSE 0.0 END"


def _joined_view_sql(paths: LabTransferPreflightPaths) -> str:
    return f"""
    SELECT
      CAST(e.landmark_id AS VARCHAR) AS landmark_id,
      CAST(e.event_source_table AS VARCHAR) AS source_event_table,
      CAST(e.event_id AS VARCHAR) AS source_event_id,
      CAST(e.subject_id AS VARCHAR) AS subject_id,
      CAST(e.hadm_id AS VARCHAR) AS hadm_id,
      CAST(e.stay_id AS VARCHAR) AS stay_id,
      CAST(e.event_available_time AS VARCHAR) AS event_available_time,
      CAST(e.event_original_time_column AS VARCHAR) AS event_original_time_column,
      CAST(e.source_time_quality AS VARCHAR) AS source_time_quality,
      CAST(e.event_payload_json AS VARCHAR) AS event_payload_json,
      e.included_in_prompt AS included_in_prompt,
      e.source_rank AS source_rank,
      CAST(e.provenance_hash AS VARCHAR) AS source_provenance_hash,
      CAST(l.temporal_split AS VARCHAR) AS split,
      CAST(l.benchmark_cancer_type AS VARCHAR) AS benchmark_cancer_type,
      CAST(l.landmark_time AS VARCHAR) AS landmark_time
    FROM read_parquet('{_quote(paths.events)}') e
    JOIN read_parquet('{_quote(paths.landmarks)}') l USING (landmark_id)
    """


def _source_coverage_audit(con: Any, paths: LabTransferPreflightPaths) -> dict[str, Any]:
    if not paths.events.exists() or not paths.landmarks.exists():
        return {
            "events_path_exists": paths.events.exists(),
            "landmarks_path_exists": paths.landmarks.exists(),
            "raw_frozen_event_count": 0,
            "joined_event_count": 0,
            "unmatched_frozen_event_count": 0,
            "duplicate_landmark_id_count": 0,
            "extra_joined_event_count": 0,
            "passed": False,
        }
    raw_count = int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{_quote(paths.events)}')").fetchone()[0] or 0)
    joined_count = int(
        con.execute(
            f"""
            SELECT COUNT(*) FROM read_parquet('{_quote(paths.events)}') e
            JOIN read_parquet('{_quote(paths.landmarks)}') l USING (landmark_id)
            """,
        ).fetchone()[0]
        or 0
    )
    unmatched_count = int(
        con.execute(
            f"""
            SELECT COUNT(*) FROM read_parquet('{_quote(paths.events)}') e
            LEFT JOIN read_parquet('{_quote(paths.landmarks)}') l
              ON CAST(e.landmark_id AS VARCHAR) = CAST(l.landmark_id AS VARCHAR)
            WHERE l.landmark_id IS NULL
            """,
        ).fetchone()[0]
        or 0
    )
    duplicate_landmark_id_count = int(
        con.execute(
            f"""
            SELECT COUNT(*) FROM (
              SELECT CAST(landmark_id AS VARCHAR) AS landmark_id
              FROM read_parquet('{_quote(paths.landmarks)}')
              GROUP BY 1 HAVING COUNT(*) > 1
            )
            """,
        ).fetchone()[0]
        or 0
    )
    expected_joined_without_duplicates = max(raw_count - unmatched_count, 0)
    extra_joined_count = max(joined_count - expected_joined_without_duplicates, 0)
    return {
        "events_path_exists": True,
        "landmarks_path_exists": True,
        "raw_frozen_event_count": raw_count,
        "joined_event_count": joined_count,
        "unmatched_frozen_event_count": unmatched_count,
        "duplicate_landmark_id_count": duplicate_landmark_id_count,
        "extra_joined_event_count": extra_joined_count,
        "passed": raw_count > 0 and raw_count == joined_count and unmatched_count == 0 and duplicate_landmark_id_count == 0,
    }


def _lab_itemid_expr(payload_expr: str = "event_payload_json") -> str:
    return (
        f"NULLIF(regexp_replace(COALESCE(json_extract_string({payload_expr}, '$.itemid'), "
        f"json_extract_string({payload_expr}, '$.lab_itemid'), ''), '\\\\D+', '', 'g'), '')"
    )


def _lab_like_predicate(alias: str = "") -> str:
    prefix = f"{alias}." if alias else ""
    return (
        f"{prefix}source_event_table = 'labevents' OR "
        f"({prefix}source_event_table = 'poe' AND lower(COALESCE(json_extract_string({prefix}event_payload_json, '$.order_type'), '')) = 'lab')"
    )


def _careunit_raw_expr(payload_expr: str = "event_payload_json") -> str:
    return (
        f"NULLIF(regexp_replace(COALESCE(json_extract_string({payload_expr}, '$.careunit'), "
        f"json_extract_string({payload_expr}, '$.first_careunit'), "
        f"json_extract_string({payload_expr}, '$.last_careunit'), "
        f"json_extract_string({payload_expr}, '$.curr_careunit'), ''), '\\\\s+', ' ', 'g'), '')"
    )


def _careunit_normalized_expr(raw_expr: str = "raw_careunit") -> str:
    return f"NULLIF(regexp_replace(trim({raw_expr}), '\\\\s+', ' ', 'g'), '')"


def _careunit_code_expr(normalized_expr: str = "normalized_careunit") -> str:
    compact = f"trim(BOTH '_' FROM regexp_replace(upper(COALESCE({normalized_expr}, '')), '[^A-Z0-9]+', '_', 'g'))"
    return f"CASE WHEN {normalized_expr} IS NULL OR {compact} = '' THEN NULL ELSE 'CAREUNIT_' || {compact} END"


def _careunit_level_expr(normalized_expr: str = "normalized_careunit") -> str:
    lower = f"lower(COALESCE({normalized_expr}, ''))"
    return (
        "CASE "
        f"WHEN {normalized_expr} IS NULL THEN 'unknown' "
        f"WHEN {lower} LIKE '%emergency%' OR {lower} = 'ed' THEN 'emergency' "
        f"WHEN {lower} LIKE '%icu%' OR {lower} LIKE '%intensive%' THEN 'icu' "
        f"WHEN {lower} LIKE '%intermediate%' OR {lower} LIKE '%stepdown%' OR {lower} LIKE '%step down%' THEN 'intermediate' "
        f"WHEN {lower} LIKE '%ward%' OR {lower} LIKE '%floor%' OR {lower} LIKE '%medicine%' OR {lower} LIKE '%surgery%' THEN 'ward' "
        "ELSE 'other' END"
    )


def _domain_case_sql() -> str:
    return f"""
    CASE
      WHEN source_event_table IN ('prescriptions', 'pharmacy') THEN 'medication'
      WHEN {_lab_like_predicate()} THEN 'lab'
      WHEN source_event_table IN ('transfers', 'icustays') THEN 'transfer'
      WHEN source_event_table IN ('diagnoses_icd', 'diagnosis', 'diagnoses') THEN 'diagnosis_report_only'
      WHEN source_event_table IN ('procedures_icd', 'procedureevents', 'procedures') THEN 'procedure_report_only'
      WHEN source_event_table IN ('microbiologyevents', 'microbiology') THEN 'microbiology_report_only'
      ELSE 'unsupported_report_only'
    END
    """


def _decision_case_sql(domain_expr: str = "domain") -> str:
    return f"""
    CASE
      WHEN {domain_expr} = 'lab' AND included_in_prompt IS DISTINCT FROM TRUE THEN 'blocked_prompt_visibility'
      WHEN {domain_expr} = 'lab' AND (event_available_time IS NULL OR landmark_time IS NULL OR event_available_time > landmark_time) THEN 'blocked_temporal'
      WHEN {domain_expr} = 'lab' AND lab_itemid IS NULL THEN 'blocked_missing_itemid'
      WHEN {domain_expr} = 'lab' THEN 'candidate_itemid_present'
      WHEN {domain_expr} = 'transfer' AND included_in_prompt IS DISTINCT FROM TRUE THEN 'blocked_prompt_visibility'
      WHEN {domain_expr} = 'transfer' AND (event_available_time IS NULL OR landmark_time IS NULL OR event_available_time > landmark_time) THEN 'blocked_temporal'
      WHEN {domain_expr} = 'transfer' AND raw_careunit IS NULL THEN 'blocked_missing_careunit'
      WHEN {domain_expr} = 'transfer' THEN 'candidate_careunit_present'
      WHEN {domain_expr} = 'medication' THEN 'medication_released_not_recomputed'
      ELSE 'report_only'
    END
    """


def _coverage_summary(con: Any, inventory_path: Path, concept_column: str) -> dict[str, Any]:
    total = _fetch_one_dict(
        con,
        f"""
        SELECT
          COUNT(*)::BIGINT AS total_events,
          SUM(CASE WHEN included_in_prompt THEN 1 ELSE 0 END)::BIGINT AS prompt_visible_events,
          SUM(CASE WHEN event_available_time IS NOT NULL AND landmark_time IS NOT NULL AND event_available_time <= landmark_time THEN 1 ELSE 0 END)::BIGINT AS temporal_valid_events,
          SUM(CASE WHEN {concept_column} IS NOT NULL THEN 1 ELSE 0 END)::BIGINT AS concept_present_events,
          SUM(CASE WHEN {concept_column} IS NULL THEN 1 ELSE 0 END)::BIGINT AS concept_missing_events,
          COUNT(DISTINCT {concept_column}) FILTER (WHERE {concept_column} IS NOT NULL)::BIGINT AS unique_concepts,
          COUNT(DISTINCT landmark_id)::BIGINT AS landmark_count,
          COUNT(DISTINCT subject_id)::BIGINT AS subject_count
        FROM read_parquet('{_quote(inventory_path)}')
        """,
    )
    total_events = int(total.get("total_events") or 0)
    concept_present = int(total.get("concept_present_events") or 0)
    total["prompt_visible_rate"] = float(total.get("prompt_visible_events") or 0) / total_events if total_events else 0.0
    total["temporal_valid_rate"] = float(total.get("temporal_valid_events") or 0) / total_events if total_events else 0.0
    total["concept_present_rate"] = concept_present / total_events if total_events else 0.0
    total["concept_missing_rate"] = float(total.get("concept_missing_events") or 0) / total_events if total_events else 0.0
    return {
        "overall": total,
        "by_source_table": _fetch_dicts(
            con,
            f"""
            SELECT source_event_table, COUNT(*)::BIGINT AS event_count,
                   SUM(CASE WHEN {concept_column} IS NOT NULL THEN 1 ELSE 0 END)::BIGINT AS concept_present_events
            FROM read_parquet('{_quote(inventory_path)}')
            GROUP BY 1 ORDER BY event_count DESC, source_event_table
            """,
        ),
        "by_split": _fetch_dicts(
            con,
            f"""
            SELECT split, COUNT(*)::BIGINT AS event_count,
                   COUNT(DISTINCT {concept_column}) FILTER (WHERE {concept_column} IS NOT NULL)::BIGINT AS unique_concepts,
                   SUM(CASE WHEN {concept_column} IS NULL THEN 1 ELSE 0 END)::BIGINT AS concept_missing_events
            FROM read_parquet('{_quote(inventory_path)}')
            GROUP BY 1 ORDER BY split
            """,
        ),
        "by_cancer_type": _fetch_dicts(
            con,
            f"""
            SELECT benchmark_cancer_type, COUNT(*)::BIGINT AS event_count,
                   COUNT(DISTINCT {concept_column}) FILTER (WHERE {concept_column} IS NOT NULL)::BIGINT AS unique_concepts,
                   SUM(CASE WHEN {concept_column} IS NULL THEN 1 ELSE 0 END)::BIGINT AS concept_missing_events
            FROM read_parquet('{_quote(inventory_path)}')
            GROUP BY 1 ORDER BY event_count DESC, benchmark_cancer_type
            """,
        ),
        "candidate_status_counts": _fetch_dicts(
            con,
            f"""
            SELECT candidate_status, COUNT(*)::BIGINT AS event_count
            FROM read_parquet('{_quote(inventory_path)}')
            GROUP BY 1 ORDER BY event_count DESC, candidate_status
            """,
        ),
    }


def _vocab_feasibility(con: Any, inventory_path: Path, concept_column: str, unknown_bucket: str) -> dict[str, Any]:
    rows = _fetch_dicts(
        con,
        f"""
        WITH candidate AS (
          SELECT split, {concept_column} AS concept_code
          FROM read_parquet('{_quote(inventory_path)}')
          WHERE candidate_status LIKE 'candidate_%'
            AND {concept_column} IS NOT NULL
        ), train_vocab AS (
          SELECT DISTINCT concept_code FROM candidate WHERE split = 'train'
        ), split_counts AS (
          SELECT
            split,
            COUNT(*)::BIGINT AS candidate_event_count,
            COUNT(DISTINCT concept_code)::BIGINT AS unique_concept_count,
            SUM(CASE WHEN split IN ('validation', 'test') AND concept_code NOT IN (SELECT concept_code FROM train_vocab) THEN 1 ELSE 0 END)::BIGINT AS unseen_event_count,
            COUNT(DISTINCT CASE WHEN split IN ('validation', 'test') AND concept_code NOT IN (SELECT concept_code FROM train_vocab) THEN concept_code END)::BIGINT AS unseen_unique_concept_count
          FROM candidate
          GROUP BY 1
        )
        SELECT *,
          {_rate_expr('unseen_event_count', 'candidate_event_count')} AS unseen_event_rate
        FROM split_counts
        ORDER BY split
        """,
    )
    overall = _fetch_one_dict(
        con,
        f"""
        WITH candidate AS (
          SELECT split, {concept_column} AS concept_code
          FROM read_parquet('{_quote(inventory_path)}')
          WHERE candidate_status LIKE 'candidate_%'
            AND {concept_column} IS NOT NULL
        ), train_vocab AS (
          SELECT DISTINCT concept_code FROM candidate WHERE split = 'train'
        ), vt AS (
          SELECT *
          FROM candidate
          WHERE split IN ('validation', 'test')
        )
        SELECT
          (SELECT COUNT(*) FROM train_vocab)::BIGINT AS train_unique_concept_count,
          COUNT(*)::BIGINT AS validation_test_candidate_event_count,
          SUM(CASE WHEN concept_code NOT IN (SELECT concept_code FROM train_vocab) THEN 1 ELSE 0 END)::BIGINT AS validation_test_unseen_event_count,
          COUNT(DISTINCT CASE WHEN concept_code NOT IN (SELECT concept_code FROM train_vocab) THEN concept_code END)::BIGINT AS validation_test_unseen_unique_concept_count
        FROM vt
        """,
    )
    denominator = int(overall.get("validation_test_candidate_event_count") or 0)
    unseen_events = int(overall.get("validation_test_unseen_event_count") or 0)
    overall["validation_test_unseen_event_rate"] = unseen_events / denominator if denominator else 0.0
    return {
        "schema_version": f"{SCHEMA_VERSION}.vocab_feasibility",
        "generated_at": utc_now(),
        "train_frozen_vocab_simulation_only": True,
        "official_vocab_emitted": False,
        "unknown_bucket": unknown_bucket,
        "overall": overall,
        "by_split": rows,
    }


def _top_concepts(con: Any, inventory_path: Path, concept_column: str, label_column: str) -> list[dict[str, Any]]:
    return _fetch_dicts(
        con,
        f"""
        SELECT {concept_column} AS concept_code, {label_column} AS concept_name, COUNT(*)::BIGINT AS event_count
        FROM read_parquet('{_quote(inventory_path)}')
        WHERE {concept_column} IS NOT NULL
        GROUP BY 1, 2
        ORDER BY event_count DESC, concept_code
        LIMIT 100
        """,
    )


def _ensure_local_asset_policy(paths: LabTransferPreflightPaths) -> dict[str, Any]:
    paths.labitem_asset_pack.mkdir(parents=True, exist_ok=True)
    lab_registry = paths.labitem_asset_pack / "asset_registry.json"
    lab_license = paths.labitem_asset_pack / "license_notes.md"
    lab_schema = paths.labitem_asset_pack / "d_labitems_schema_audit.json"
    if not lab_registry.exists():
        write_json(
            lab_registry,
            {
                "schema_version": "labitem_semantic_asset_pack_v1.registry",
                "preflight_mode": "degraded_frozen_payload_itemid_only",
                "model_facing_feature": False,
                "source": "frozen benchmark event_payload_json itemid/lab_itemid",
            },
        )
    if not lab_schema.exists():
        write_json(
            lab_schema,
            {
                "schema_version": "labitem_semantic_asset_pack_v1.schema_audit",
                "external_d_labitems_asset_present": False,
                "degraded_mode_allowed": True,
                "model_facing_feature": False,
            },
        )
    if not lab_license.exists():
        lab_license.write_text(
            "# Labitem Semantic Asset Pack v1\n\n"
            "Lab/Transfer Full Preflight v1 uses frozen event payload itemid values only in degraded local-policy mode. "
            "No raw labevents reselection is performed and no LABITEM model-facing feature is emitted in this phase.\n",
        )
    write_json(
        paths.labitem_asset_pack / "checksums.json",
        {
            "asset_registry.json": sha256_file(lab_registry),
            "d_labitems_schema_audit.json": sha256_file(lab_schema),
            "license_notes.md": sha256_file(lab_license),
        },
    )

    paths.careunit_asset_pack.mkdir(parents=True, exist_ok=True)
    care_policy = paths.careunit_asset_pack / "careunit_normalization_policy.yaml"
    care_map = paths.careunit_asset_pack / "normalized_careunit_map.json"
    if not care_policy.exists():
        care_policy.write_text(
            "policy: careunit_semantic_asset_pack_v1\n"
            "scope: full_preflight_audit_only\n"
            "normalization: uppercase_non_alnum_to_underscore\n"
            "direct_model_input_allowed: false\n",
        )
    if not care_map.exists():
        write_json(care_map, {"schema_version": "careunit_semantic_asset_pack_v1", "rows": []})
    write_json(
        paths.careunit_asset_pack / "checksums.json",
        {
            "careunit_normalization_policy.yaml": sha256_file(care_policy),
            "normalized_careunit_map.json": sha256_file(care_map),
        },
    )
    return {
        "labitem_asset_pack": _safe_file_fingerprint(paths.labitem_asset_pack),
        "careunit_asset_pack": _safe_file_fingerprint(paths.careunit_asset_pack),
        "mode": "local_policy_or_degraded_frozen_payload",
        "model_facing_feature": False,
    }


def _write_lab_inventory(con: Any, paths: LabTransferPreflightPaths) -> None:
    itemid = _lab_itemid_expr("event_payload_json")
    lab_like = _lab_like_predicate()
    query = f"""
    WITH joined AS ({_joined_view_sql(paths)}), lab_base AS (
      SELECT
        *,
        {itemid} AS itemid,
        json_extract_string(event_payload_json, '$.label') AS lab_label,
        json_extract_string(event_payload_json, '$.category') AS lab_category,
        json_extract_string(event_payload_json, '$.valueuom') AS lab_value_unit_observed
      FROM joined
      WHERE {lab_like}
    ), classified AS (
      SELECT
        *,
        CASE
          WHEN included_in_prompt IS DISTINCT FROM TRUE THEN 'blocked_prompt_visibility'
          WHEN event_available_time IS NULL OR landmark_time IS NULL OR event_available_time > landmark_time THEN 'blocked_temporal'
          WHEN itemid IS NULL THEN 'blocked_missing_itemid'
          ELSE 'candidate_itemid_present'
        END AS candidate_status
      FROM lab_base
    )
    SELECT
      landmark_id,
      subject_id,
      hadm_id,
      stay_id,
      split,
      benchmark_cancer_type,
      source_event_table,
      source_event_id,
      event_available_time,
      landmark_time,
      included_in_prompt,
      source_provenance_hash,
      itemid,
      lab_label,
      lab_category,
      lab_value_unit_observed,
      CASE WHEN itemid IS NOT NULL THEN 'LABITEM' ELSE NULL END AS concept_system,
      itemid AS concept_code,
      CASE WHEN itemid IS NOT NULL THEN 'LABITEM_PAYLOAD_ITEMID' ELSE 'LABITEM_UNKNOWN' END AS concept_level,
      candidate_status,
      CASE candidate_status
        WHEN 'blocked_prompt_visibility' THEN 'prompt_visibility_gate_failed'
        WHEN 'blocked_temporal' THEN 'temporal_gate_failed'
        WHEN 'blocked_missing_itemid' THEN 'labitem_payload_missing_itemid'
        ELSE NULL
      END AS blocking_reason,
      FALSE AS model_facing_feature,
      'full_preflight_audit_only' AS artifact_kind
    FROM classified
    """
    _copy_query(con, query, paths.labitem_inventory)


def _write_careunit_inventory(con: Any, paths: LabTransferPreflightPaths) -> None:
    raw = _careunit_raw_expr("event_payload_json")
    normalized = _careunit_normalized_expr("raw_careunit")
    code = _careunit_code_expr("normalized_careunit")
    level = _careunit_level_expr("normalized_careunit")
    query = f"""
    WITH joined AS ({_joined_view_sql(paths)}), care_base AS (
      SELECT
        *,
        {raw} AS raw_careunit
      FROM joined
      WHERE source_event_table IN ('transfers', 'icustays')
    ), normalized AS (
      SELECT
        *,
        {normalized} AS normalized_careunit
      FROM care_base
    ), coded AS (
      SELECT
        *,
        {code} AS concept_code,
        {level} AS concept_level
      FROM normalized
    ), classified AS (
      SELECT
        *,
        CASE
          WHEN included_in_prompt IS DISTINCT FROM TRUE THEN 'blocked_prompt_visibility'
          WHEN event_available_time IS NULL OR landmark_time IS NULL OR event_available_time > landmark_time THEN 'blocked_temporal'
          WHEN raw_careunit IS NULL THEN 'blocked_missing_careunit'
          ELSE 'candidate_careunit_present'
        END AS candidate_status
      FROM coded
    )
    SELECT
      landmark_id,
      subject_id,
      hadm_id,
      stay_id,
      split,
      benchmark_cancer_type,
      source_event_table,
      source_event_id,
      event_available_time,
      landmark_time,
      included_in_prompt,
      source_provenance_hash,
      raw_careunit,
      normalized_careunit,
      CASE WHEN raw_careunit IS NOT NULL THEN 'CAREUNIT' ELSE NULL END AS concept_system,
      concept_code,
      concept_level,
      candidate_status,
      CASE candidate_status
        WHEN 'blocked_prompt_visibility' THEN 'prompt_visibility_gate_failed'
        WHEN 'blocked_temporal' THEN 'temporal_gate_failed'
        WHEN 'blocked_missing_careunit' THEN 'careunit_payload_missing_careunit'
        ELSE NULL
      END AS blocking_reason,
      FALSE AS model_facing_feature,
      'full_preflight_audit_only' AS artifact_kind
    FROM classified
    """
    _copy_query(con, query, paths.careunit_inventory)


def _write_forbidden_inventory(con: Any, paths: LabTransferPreflightPaths) -> None:
    domain = _domain_case_sql()
    query = f"""
    WITH joined AS ({_joined_view_sql(paths)}), classified AS (
      SELECT
        *,
        {domain} AS domain
      FROM joined
    )
    SELECT
      landmark_id,
      source_event_table,
      source_event_id,
      domain,
      event_available_time,
      landmark_time,
      included_in_prompt,
      CASE domain
        WHEN 'diagnosis_report_only' THEN 'diagnosis_discharge_billing_or_posthoc_risk'
        WHEN 'procedure_report_only' THEN 'procedure_temporal_availability_policy_not_approved'
        WHEN 'microbiology_report_only' THEN 'microbiology_not_approved_model_facing_domain'
        ELSE 'unsupported_source_table'
      END AS report_only_reason,
      FALSE AS model_facing_feature,
      'report_only_audit' AS artifact_kind
    FROM classified
    WHERE domain IN ('diagnosis_report_only', 'procedure_report_only', 'microbiology_report_only', 'unsupported_report_only')
    """
    _copy_query(con, query, paths.forbidden_inventory)


def _domain_decision_counts(con: Any, paths: LabTransferPreflightPaths) -> list[dict[str, Any]]:
    itemid = _lab_itemid_expr("event_payload_json")
    raw = _careunit_raw_expr("event_payload_json")
    domain = _domain_case_sql()
    decision = _decision_case_sql("domain")
    return _fetch_dicts(
        con,
        f"""
        WITH joined AS ({_joined_view_sql(paths)}), classified AS (
          SELECT
            *,
            {itemid} AS lab_itemid,
            {raw} AS raw_careunit,
            {domain} AS domain
          FROM joined
        ), decided AS (
          SELECT *, {decision} AS decision
          FROM classified
        )
        SELECT domain, decision, COUNT(*)::BIGINT AS event_count
        FROM decided
        GROUP BY 1, 2
        ORDER BY domain, decision
        """,
    )


def _write_domain_coverage(con: Any, paths: LabTransferPreflightPaths) -> dict[str, Any]:
    rows = _domain_decision_counts(con, paths)
    source_coverage = _source_coverage_audit(con, paths)
    total_count = int(source_coverage.get("raw_frozen_event_count") or 0)
    routed = sum(int(row.get("event_count") or 0) for row in rows)
    silent_drop_count = max(total_count - routed, 0)
    extra_routed_event_count = max(routed - total_count, 0)
    audit = {
        "schema_version": f"{SCHEMA_VERSION}.domain_decision_coverage_full_readonly",
        "generated_at": utc_now(),
        "source_coverage": source_coverage,
        "raw_frozen_event_count": total_count,
        "joined_event_count": int(source_coverage.get("joined_event_count") or 0),
        "unmatched_frozen_event_count": int(source_coverage.get("unmatched_frozen_event_count") or 0),
        "duplicate_landmark_id_count": int(source_coverage.get("duplicate_landmark_id_count") or 0),
        "extra_joined_event_count": int(source_coverage.get("extra_joined_event_count") or 0),
        "total_frozen_event_count": total_count,
        "routed_event_count": routed,
        "domain_decision_coverage": routed / total_count if total_count else 0.0,
        "silent_drop_count": silent_drop_count,
        "extra_routed_event_count": extra_routed_event_count,
        "passed": bool(source_coverage.get("passed")) and total_count > 0 and routed == total_count,
        "by_domain_decision": rows,
        "artifact_kind": "full_readonly_domain_decision_audit",
    }
    write_json(paths.domain_coverage, audit)
    return audit


def _write_unknown_estimate(path: Path, feasibility: Mapping[str, Any], inventory: Mapping[str, Any], unknown_bucket: str) -> dict[str, Any]:
    overall = feasibility.get("overall", {}) if isinstance(feasibility.get("overall"), Mapping) else {}
    denominator = int(overall.get("validation_test_candidate_event_count") or 0)
    unseen = int(overall.get("validation_test_unseen_event_count") or 0)
    payload = {
        "schema_version": f"{SCHEMA_VERSION}.unknown_bucket_estimate",
        "generated_at": utc_now(),
        "unknown_bucket": unknown_bucket,
        "official_unknown_bucket_emitted": False,
        "audit_only": True,
        "validation_test_candidate_event_count": denominator,
        "validation_test_unseen_event_count": unseen,
        "validation_test_unseen_event_rate": unseen / denominator if denominator else 0.0,
        "inventory_overall": inventory.get("overall", {}),
    }
    write_json(path, payload)
    return payload


def _write_preflight_jsons(con: Any, paths: LabTransferPreflightPaths) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any], dict[str, Any]]:
    lab_summary = _coverage_summary(con, paths.labitem_inventory, "concept_code")
    lab_summary.update(
        {
            "schema_version": f"{SCHEMA_VERSION}.labitem_payload_coverage",
            "generated_at": utc_now(),
            "concept_system": "LABITEM",
            "model_facing_feature": False,
            "artifact_kind": "full_preflight_audit_only",
            "top_itemids": _top_concepts(con, paths.labitem_inventory, "concept_code", "lab_label"),
        },
    )
    write_json(paths.labitem_preflight, lab_summary)
    lab_vocab = _vocab_feasibility(con, paths.labitem_inventory, "concept_code", LABITEM_UNKNOWN_BUCKET)
    write_json(paths.labitem_vocab_feasibility, lab_vocab)
    _write_unknown_estimate(paths.labitem_unknown_bucket, lab_vocab, lab_summary, LABITEM_UNKNOWN_BUCKET)

    care_summary = _coverage_summary(con, paths.careunit_inventory, "concept_code")
    care_summary.update(
        {
            "schema_version": f"{SCHEMA_VERSION}.careunit_payload_coverage",
            "generated_at": utc_now(),
            "concept_system": "CAREUNIT",
            "model_facing_feature": False,
            "artifact_kind": "full_preflight_audit_only",
            "top_careunits": _top_concepts(con, paths.careunit_inventory, "concept_code", "normalized_careunit"),
        },
    )
    write_json(paths.careunit_preflight, care_summary)
    care_vocab = _vocab_feasibility(con, paths.careunit_inventory, "concept_code", CAREUNIT_UNKNOWN_BUCKET)
    write_json(paths.careunit_vocab_feasibility, care_vocab)
    _write_unknown_estimate(paths.careunit_unknown_bucket, care_vocab, care_summary, CAREUNIT_UNKNOWN_BUCKET)
    return lab_summary, lab_vocab, care_summary, care_vocab


def _schema_gate(con: Any, paths: LabTransferPreflightPaths) -> dict[str, Any]:
    comparisons = {
        "labitem_inventory": _parquet_columns(con, paths.labitem_inventory) == LABITEM_INVENTORY_COLUMNS,
        "careunit_inventory": _parquet_columns(con, paths.careunit_inventory) == CAREUNIT_INVENTORY_COLUMNS,
        "forbidden_inventory": _parquet_columns(con, paths.forbidden_inventory) == FORBIDDEN_INVENTORY_COLUMNS,
    }
    return {"passed": all(comparisons.values()), "comparisons": comparisons}


def _preflight_only_gate(paths: LabTransferPreflightPaths) -> dict[str, Any]:
    official = {
        str(paths.official_labitem_table): paths.official_labitem_table.exists(),
        str(paths.official_careunit_table): paths.official_careunit_table.exists(),
    }
    return {
        "passed": not any(official.values()),
        "official_lab_transfer_model_facing_tables_emitted": any(official.values()),
        "official_table_presence": official,
    }


def _prompt_temporal_gate(lab_summary: Mapping[str, Any], care_summary: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "passed": "overall" in lab_summary and "overall" in care_summary,
        "lab_prompt_visible_rate": (lab_summary.get("overall", {}) if isinstance(lab_summary.get("overall"), Mapping) else {}).get("prompt_visible_rate"),
        "lab_temporal_valid_rate": (lab_summary.get("overall", {}) if isinstance(lab_summary.get("overall"), Mapping) else {}).get("temporal_valid_rate"),
        "careunit_prompt_visible_rate": (care_summary.get("overall", {}) if isinstance(care_summary.get("overall"), Mapping) else {}).get("prompt_visible_rate"),
        "careunit_temporal_valid_rate": (care_summary.get("overall", {}) if isinstance(care_summary.get("overall"), Mapping) else {}).get("temporal_valid_rate"),
    }


def _expected_forbidden_domain_counts(con: Any, paths: LabTransferPreflightPaths) -> dict[str, int]:
    domain = _domain_case_sql()
    rows = _fetch_dicts(
        con,
        f"""
        WITH joined AS ({_joined_view_sql(paths)}), classified AS (
          SELECT {domain} AS domain
          FROM joined
        )
        SELECT domain, COUNT(*)::BIGINT AS event_count
        FROM classified
        WHERE domain IN ({", ".join(repr(domain_name) for domain_name in FORBIDDEN_REPORT_ONLY_DOMAINS)})
        GROUP BY 1
        """,
    )
    counts = {domain_name: 0 for domain_name in FORBIDDEN_REPORT_ONLY_DOMAINS}
    counts.update({str(row["domain"]): int(row.get("event_count") or 0) for row in rows})
    return counts


def _actual_forbidden_domain_counts(con: Any, path: Path) -> dict[str, int]:
    counts = {domain_name: 0 for domain_name in FORBIDDEN_REPORT_ONLY_DOMAINS}
    if not path.exists():
        return counts
    rows = _fetch_dicts(
        con,
        f"""
        SELECT domain, COUNT(*)::BIGINT AS event_count
        FROM read_parquet('{_quote(path)}')
        GROUP BY 1
        """,
    )
    counts.update({str(row["domain"]): int(row.get("event_count") or 0) for row in rows})
    return counts


def _compare_domain_counts(expected: Mapping[str, int], actual: Mapping[str, int]) -> dict[str, Any]:
    domains = sorted(set(expected) | set(actual))
    mismatches = [
        {
            "domain": domain,
            "expected_event_count": int(expected.get(domain, 0)),
            "actual_event_count": int(actual.get(domain, 0)),
        }
        for domain in domains
        if int(expected.get(domain, 0)) != int(actual.get(domain, 0))
    ]
    return {
        "passed": not mismatches,
        "expected_by_domain": dict(sorted((domain, int(count)) for domain, count in expected.items())),
        "actual_by_domain": dict(sorted((domain, int(count)) for domain, count in actual.items())),
        "mismatches": mismatches,
        "expected_total": sum(int(count) for count in expected.values()),
        "actual_total": sum(int(count) for count in actual.values()),
    }


def _report_only_gate(con: Any, paths: LabTransferPreflightPaths) -> dict[str, Any]:
    if not paths.forbidden_inventory.exists():
        return {"passed": False, "reason": "forbidden_inventory_missing"}
    rows = _fetch_dicts(
        con,
        f"""
        SELECT domain, COUNT(*)::BIGINT AS event_count,
               SUM(CASE WHEN model_facing_feature THEN 1 ELSE 0 END)::BIGINT AS model_facing_rows
        FROM read_parquet('{_quote(paths.forbidden_inventory)}')
        GROUP BY 1 ORDER BY domain
        """,
    )
    count_comparison = _compare_domain_counts(
        _expected_forbidden_domain_counts(con, paths),
        _actual_forbidden_domain_counts(con, paths.forbidden_inventory),
    )
    model_facing_clear = all(int(row.get("model_facing_rows") or 0) == 0 for row in rows)
    return {
        "passed": model_facing_clear and bool(count_comparison["passed"]),
        "by_domain": rows,
        "model_facing_clear": model_facing_clear,
        "count_comparison": count_comparison,
    }


def _inventory_model_facing_false(con: Any, path: Path) -> bool:
    if not path.exists():
        return False
    count = int(
        con.execute(
            f"SELECT COUNT(*) FROM read_parquet('{_quote(path)}') WHERE model_facing_feature IS DISTINCT FROM FALSE",
        ).fetchone()[0]
        or 0
    )
    return count == 0


def _source_fingerprints(paths: LabTransferPreflightPaths) -> dict[str, Any]:
    return {
        "events": _safe_file_fingerprint(paths.events),
        "landmarks": _safe_file_fingerprint(paths.landmarks),
        "semantic_manifest": _safe_file_fingerprint(paths.semantic_manifest),
    }


def _readiness_recommendation(summary: Mapping[str, Any], vocab: Mapping[str, Any], *, min_present_rate: float = 0.5, max_unseen_rate: float = 0.25) -> bool:
    overall = summary.get("overall", {}) if isinstance(summary.get("overall"), Mapping) else {}
    vocab_overall = vocab.get("overall", {}) if isinstance(vocab.get("overall"), Mapping) else {}
    present_rate = float(overall.get("concept_present_rate") or 0.0)
    unseen_rate = float(vocab_overall.get("validation_test_unseen_event_rate") or 0.0)
    prompt_rate = float(overall.get("prompt_visible_rate") or 0.0)
    temporal_rate = float(overall.get("temporal_valid_rate") or 0.0)
    return present_rate >= min_present_rate and unseen_rate <= max_unseen_rate and prompt_rate == 1.0 and temporal_rate == 1.0


def run_lab_transfer_full_preflight(
    semantic_root: Path | str,
    top5_root: Path | str,
) -> dict[str, Any]:
    paths = LabTransferPreflightPaths(Path(semantic_root), Path(top5_root))
    for directory in (paths.audits_dir, paths.decisions_dir):
        directory.mkdir(parents=True, exist_ok=True)
    con = _con()
    before = _source_fingerprints(paths)
    asset_policy = _ensure_local_asset_policy(paths)
    _write_lab_inventory(con, paths)
    _write_careunit_inventory(con, paths)
    _write_forbidden_inventory(con, paths)
    domain_coverage = _write_domain_coverage(con, paths)
    lab_summary, lab_vocab, care_summary, care_vocab = _write_preflight_jsons(con, paths)
    schema_gate = _schema_gate(con, paths)
    preflight_only = _preflight_only_gate(paths)
    report_only = _report_only_gate(con, paths)
    after = _source_fingerprints(paths)
    immutability = {
        "passed": _fingerprint_matches(before["events"], after["events"]) and _fingerprint_matches(before["landmarks"], after["landmarks"]),
        "before": before,
        "after": after,
    }
    frozen_source_coverage = domain_coverage.get("source_coverage", {})
    frozen_source_passed = bool(frozen_source_coverage.get("passed")) if isinstance(frozen_source_coverage, Mapping) else False
    gates = {
        "full_preflight_only_gate": bool(preflight_only["passed"]),
        "frozen_source_gate": frozen_source_passed,
        "prompt_temporal_audit_gate": bool(_prompt_temporal_gate(lab_summary, care_summary)["passed"]),
        "domain_decision_coverage_gate": bool(domain_coverage.get("passed")),
        "no_raw_reselection_gate": frozen_source_passed and bool(immutability["passed"]),
        "report_only_forbidden_domain_gate": bool(report_only.get("passed")),
        "immutability_gate": bool(immutability["passed"]),
        "asset_policy_gate": bool(asset_policy),
        "artifact_schema_gate": bool(schema_gate["passed"]),
    }
    lab_recommended = _readiness_recommendation(lab_summary, lab_vocab)
    care_recommended = _readiness_recommendation(care_summary, care_vocab)
    decision = {
        "schema_version": f"{SCHEMA_VERSION}.decision",
        "generated_at": utc_now(),
        "preflight_status": "passed" if all(gates.values()) else "failed",
        "release_status": "not_authorized_in_preflight",
        "full_preflight_only": True,
        "official_lab_transfer_model_facing_tables_emitted": bool(preflight_only["official_lab_transfer_model_facing_tables_emitted"]),
        "labitem_release_candidate_recommended": lab_recommended,
        "careunit_release_candidate_recommended": care_recommended,
        "next_required_plan": "Lab/Transfer Model-Facing Semantic Concepts v1" if lab_recommended or care_recommended else "Review preflight gaps before model-facing PRD",
        "gates": gates,
        "gate_evidence": {
            "preflight_only": preflight_only,
            "prompt_temporal_audit": _prompt_temporal_gate(lab_summary, care_summary),
            "domain_coverage": domain_coverage,
            "schema_gate": schema_gate,
            "report_only_forbidden_domain": report_only,
            "immutability": immutability,
            "asset_policy": asset_policy,
        },
        "artifacts": {
            "labitem_payload_coverage_preflight_full_v1": _safe_file_fingerprint(paths.labitem_preflight),
            "labitem_inventory_full_v1": _safe_file_fingerprint(paths.labitem_inventory),
            "labitem_vocab_feasibility_full_v1": _safe_file_fingerprint(paths.labitem_vocab_feasibility),
            "labitem_unknown_bucket_estimate_full_v1": _safe_file_fingerprint(paths.labitem_unknown_bucket),
            "careunit_payload_coverage_preflight_full_v1": _safe_file_fingerprint(paths.careunit_preflight),
            "careunit_inventory_full_v1": _safe_file_fingerprint(paths.careunit_inventory),
            "careunit_vocab_feasibility_full_v1": _safe_file_fingerprint(paths.careunit_vocab_feasibility),
            "careunit_unknown_bucket_estimate_full_v1": _safe_file_fingerprint(paths.careunit_unknown_bucket),
            "multidomain_domain_decision_coverage_full_readonly_v1": _safe_file_fingerprint(paths.domain_coverage),
            "multidomain_report_only_forbidden_domains_full_v1": _safe_file_fingerprint(paths.forbidden_inventory),
        },
    }
    write_json(paths.decision_json, decision)
    paths.decision_md.write_text(
        "# Lab/Transfer Full Preflight v1 Decision\n\n"
        f"- Preflight status: `{decision['preflight_status']}`\n"
        "- Release status: `not_authorized_in_preflight`\n"
        "- Official Lab/Transfer model-facing tables emitted: "
        f"`{decision['official_lab_transfer_model_facing_tables_emitted']}`\n"
        f"- Labitem release candidate recommended: `{lab_recommended}`\n"
        f"- Careunit release candidate recommended: `{care_recommended}`\n"
        "\nThis artifact is audit-only evidence. It does not authorize Lab/Transfer model-facing table emission.\n",
    )
    return decision


def _required_artifacts(paths: LabTransferPreflightPaths) -> list[Path]:
    return [
        paths.labitem_preflight,
        paths.labitem_inventory,
        paths.labitem_vocab_feasibility,
        paths.labitem_unknown_bucket,
        paths.careunit_preflight,
        paths.careunit_inventory,
        paths.careunit_vocab_feasibility,
        paths.careunit_unknown_bucket,
        paths.domain_coverage,
        paths.forbidden_inventory,
        paths.decision_json,
    ]


def _validate_fingerprints(decision: Mapping[str, Any], paths: LabTransferPreflightPaths) -> bool:
    evidence = decision.get("gate_evidence", {})
    if not isinstance(evidence, Mapping):
        return False
    immutability = evidence.get("immutability", {})
    if not isinstance(immutability, Mapping):
        return False
    before = immutability.get("before", {})
    if not isinstance(before, Mapping):
        return False
    events_before = before.get("events", {})
    landmarks_before = before.get("landmarks", {})
    return (
        isinstance(events_before, Mapping)
        and isinstance(landmarks_before, Mapping)
        and _fingerprint_matches(events_before, _safe_file_fingerprint(paths.events))
        and _fingerprint_matches(landmarks_before, _safe_file_fingerprint(paths.landmarks))
    )


def validate_lab_transfer_full_preflight(
    semantic_root: Path | str,
    top5_root: Path | str,
    *,
    write_audit: bool = True,
) -> dict[str, Any]:
    paths = LabTransferPreflightPaths(Path(semantic_root), Path(top5_root))
    con = _con()
    errors: list[str] = []
    for path in _required_artifacts(paths):
        if not path.exists():
            errors.append(f"required_artifact_missing:{path}")
    if paths.official_labitem_table.exists():
        errors.append(f"forbidden_official_table_exists:{paths.official_labitem_table}")
    if paths.official_careunit_table.exists():
        errors.append(f"forbidden_official_table_exists:{paths.official_careunit_table}")
    decision = read_json(paths.decision_json)
    if decision.get("release_status") != "not_authorized_in_preflight":
        errors.append("release_status_not_not_authorized_in_preflight")
    if decision.get("official_lab_transfer_model_facing_tables_emitted") is not False:
        errors.append("official_lab_transfer_model_facing_tables_emitted_not_false")
    gates = decision.get("gates", {}) if isinstance(decision.get("gates"), Mapping) else {}
    for gate in REQUIRED_GATES:
        if gates.get(gate) is not True:
            errors.append(f"gate_not_true:{gate}")
    if paths.labitem_inventory.exists() and _parquet_columns(con, paths.labitem_inventory) != LABITEM_INVENTORY_COLUMNS:
        errors.append("labitem_inventory_schema_mismatch")
    if paths.careunit_inventory.exists() and _parquet_columns(con, paths.careunit_inventory) != CAREUNIT_INVENTORY_COLUMNS:
        errors.append("careunit_inventory_schema_mismatch")
    if paths.forbidden_inventory.exists() and _parquet_columns(con, paths.forbidden_inventory) != FORBIDDEN_INVENTORY_COLUMNS:
        errors.append("forbidden_inventory_schema_mismatch")
    if paths.labitem_inventory.exists() and not _inventory_model_facing_false(con, paths.labitem_inventory):
        errors.append("labitem_inventory_model_facing_feature_not_false")
    if paths.careunit_inventory.exists() and not _inventory_model_facing_false(con, paths.careunit_inventory):
        errors.append("careunit_inventory_model_facing_feature_not_false")
    if paths.forbidden_inventory.exists() and not _inventory_model_facing_false(con, paths.forbidden_inventory):
        errors.append("forbidden_inventory_model_facing_feature_not_false")
    source_coverage = _source_coverage_audit(con, paths)
    if source_coverage.get("passed") is not True:
        errors.append("frozen_source_coverage_mismatch")
    if paths.domain_coverage.exists():
        domain = read_json(paths.domain_coverage)
        if domain.get("passed") is not True:
            errors.append("domain_decision_coverage_not_passed")
        if int(domain.get("silent_drop_count") or 0) != 0:
            errors.append("domain_decision_silent_drop_count_nonzero")
        recorded_counts = {
            "raw_frozen_event_count": int(domain.get("raw_frozen_event_count") or domain.get("total_frozen_event_count") or 0),
            "joined_event_count": int(domain.get("joined_event_count") or 0),
            "unmatched_frozen_event_count": int(domain.get("unmatched_frozen_event_count") or 0),
            "duplicate_landmark_id_count": int(domain.get("duplicate_landmark_id_count") or 0),
        }
        current_counts = {
            "raw_frozen_event_count": int(source_coverage.get("raw_frozen_event_count") or 0),
            "joined_event_count": int(source_coverage.get("joined_event_count") or 0),
            "unmatched_frozen_event_count": int(source_coverage.get("unmatched_frozen_event_count") or 0),
            "duplicate_landmark_id_count": int(source_coverage.get("duplicate_landmark_id_count") or 0),
        }
        if recorded_counts != current_counts:
            errors.append("domain_decision_source_counts_mismatch")
        routed_from_audit = sum(int(row.get("event_count") or 0) for row in domain.get("by_domain_decision", []) if isinstance(row, Mapping))
        if int(domain.get("routed_event_count") or 0) != routed_from_audit:
            errors.append("domain_decision_routed_count_mismatch")
    if paths.forbidden_inventory.exists():
        report_only = _report_only_gate(con, paths)
        if report_only.get("count_comparison", {}).get("passed") is not True:
            errors.append("forbidden_inventory_counts_mismatch")
        if report_only.get("model_facing_clear") is not True:
            errors.append("forbidden_inventory_model_facing_feature_not_false")
    if paths.labitem_preflight.exists():
        lab = read_json(paths.labitem_preflight)
        if int((lab.get("overall", {}) if isinstance(lab.get("overall"), Mapping) else {}).get("total_events") or 0) <= 0:
            errors.append("labitem_total_events_zero")
    if paths.careunit_preflight.exists():
        care = read_json(paths.careunit_preflight)
        if int((care.get("overall", {}) if isinstance(care.get("overall"), Mapping) else {}).get("total_events") or 0) <= 0:
            errors.append("careunit_total_events_zero")
    if not _validate_fingerprints(decision, paths):
        errors.append("frozen_source_fingerprint_mismatch")
    audit = {
        "schema_version": f"{SCHEMA_VERSION}.validation",
        "generated_at": utc_now(),
        "passed": not errors,
        "errors": errors,
        "decision_path": str(paths.decision_json),
        "decision_preflight_status": decision.get("preflight_status"),
        "decision_release_status": decision.get("release_status"),
        "required_gates": {gate: gates.get(gate) for gate in REQUIRED_GATES},
        "source_coverage": source_coverage,
        "artifact_counts": {
            "labitem_inventory_rows": _count_rows(con, paths.labitem_inventory),
            "careunit_inventory_rows": _count_rows(con, paths.careunit_inventory),
            "forbidden_inventory_rows": _count_rows(con, paths.forbidden_inventory),
        },
    }
    if write_audit:
        write_json(paths.audits_dir / "lab_transfer_full_preflight_v1_validation.json", audit)
    return audit
