from __future__ import annotations

import csv
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

from semantic_read_layer.assets.omop_athena import (
    file_fingerprint,
    import_duckdb,
    json_drug_name_expr,
    read_json,
    sha256_file,
    sql_path,
    utc_now,
    write_json,
)
from semantic_read_layer.model_facing import (
    CANONICAL_SOURCE_EVENT_KEY,
    DEFAULT_COVERAGE_THRESHOLDS,
    OFFICIAL_RELATIVE,
    ONE_TO_MANY_BOUNDS,
    _asset_inputs,
    _sql_str,
)
from semantic_read_layer.normalization.medication_string_cleaner import medication_normalize_sql

SCHEMA_VERSION = "medication_atc_one_to_many_compression_policy_v1"
DEFAULT_POLICIES = ("l3_only", "l4_only", "l3_l4_cap4", "l3_l4_cap6", "l3_l4_cap8", "l3_l4_cap12")
BASELINE_POLICY_ID = "emit_all_l3_l4"
POLICY_OUTPUTS = {
    "l3_only": "medication_atc_policy_simulation_l3_only.json",
    "l4_only": "medication_atc_policy_simulation_l4_only.json",
    "l3_l4_cap4": "medication_atc_policy_simulation_l3_l4_cap4.json",
    "l3_l4_cap6": "medication_atc_policy_simulation_l3_l4_cap6.json",
    "l3_l4_cap8": "medication_atc_policy_simulation_l3_l4_cap8.json",
    "l3_l4_cap12": "medication_atc_policy_simulation_l3_l4_cap12.json",
}
SUMMARY_COLUMNS = (
    "policy_id",
    "policy_description",
    "mapped_source_events",
    "total_output_rows",
    "row_expansion",
    "p50_atc_per_source_event",
    "p90_atc_per_source_event",
    "p95_atc_per_source_event",
    "p99_atc_per_source_event",
    "max_atc_per_source_event",
    "unique_atc_concepts_train",
    "unique_atc_concepts_validation",
    "unique_atc_concepts_test",
    "unknown_bucket_rate_validation",
    "unknown_bucket_rate_test",
    "unmapped_count",
    "blocked_count",
    "one_to_many_gate_would_pass",
    "release_recommendation",
    "top_offender_reduction_rate",
    "unique_atc_retention_rate_vs_emit_all",
    "clinical_semantic_loss_warning",
    "contract_change_required",
    "deterministic_tie_break_documented",
    "artifact_kind",
    "model_facing_feature",
    "readiness_eligible",
)


@dataclass(frozen=True)
class PolicySpec:
    policy_id: str
    allowed_levels: tuple[str, ...]
    cap: int | None
    description: str
    deterministic_order_key: str

    @property
    def output_name(self) -> str:
        try:
            return POLICY_OUTPUTS[self.policy_id]
        except KeyError as exc:
            raise ValueError(f"unsupported policy output: {self.policy_id}") from exc


@dataclass(frozen=True)
class SimulationPaths:
    top5_root: Path
    semantic_root: Path
    asset_pack_dir: Path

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
    def official_table(self) -> Path:
        return self.semantic_root / OFFICIAL_RELATIVE

    @property
    def manifest(self) -> Path:
        return self.semantic_root / "semantic_concepts_manifest.json"


def parse_policies(raw: str | Iterable[str] | None) -> list[PolicySpec]:
    if raw is None:
        policy_ids = list(DEFAULT_POLICIES)
    elif isinstance(raw, str):
        policy_ids = [part.strip() for part in raw.split(",") if part.strip()]
    else:
        policy_ids = [str(part).strip() for part in raw if str(part).strip()]
    if not policy_ids:
        raise ValueError("at least one policy must be supplied")
    return [_parse_policy(policy_id) for policy_id in policy_ids]


def _parse_policy(policy_id: str) -> PolicySpec:
    normalized = policy_id.strip().lower()
    if normalized == "l3_only":
        return PolicySpec(
            policy_id=normalized,
            allowed_levels=("ATC_L3",),
            cap=None,
            description="ATC L3 only; removes L4 candidates but keeps all L3 concepts per source event.",
            deterministic_order_key="level_filter_only_no_cap",
        )
    if normalized == "l4_only":
        return PolicySpec(
            policy_id=normalized,
            allowed_levels=("ATC_L4",),
            cap=None,
            description="ATC L4 only; removes L3 candidates but keeps all L4 concepts per source event.",
            deterministic_order_key="level_filter_only_no_cap",
        )
    prefix = "l3_l4_cap"
    if normalized.startswith(prefix):
        raw_cap = normalized.removeprefix(prefix)
        if raw_cap not in {"4", "6", "8", "12"}:
            raise ValueError(f"unsupported capped policy: {policy_id}")
        cap = int(raw_cap)
        return PolicySpec(
            policy_id=normalized,
            allowed_levels=("ATC_L3", "ATC_L4"),
            cap=cap,
            description=f"ATC L3/L4 with deterministic per-source-event cap of {cap} concepts.",
            deterministic_order_key="atc_level_priority_l3_before_l4|atc_code|atc_name",
        )
    raise ValueError(f"unsupported policy: {policy_id}")


def _event_count_for_source(con: Any, token_filter: str) -> int:
    row = con.execute(
        f"""
        SELECT COUNT(*)::BIGINT
        FROM source_resolution s
        JOIN baseline_counts c ON c.rxnorm_rxcui = s.rxnorm_rxcui
        WHERE {token_filter}
        """
    ).fetchone()
    return int(row[0] or 0)


def _fetch_key_values(con: Any, sql: str) -> dict[str, Any]:
    return {str(row[0]): row[1] for row in con.execute(sql).fetchall()}


def _write_csv(path: Path, rows: Sequence[Mapping[str, Any]], columns: Iterable[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(columns))
        writer.writeheader()
        for row in rows:
            writer.writerow({column: row.get(column, "") for column in columns})


def _load_or_default_manifest(paths: SimulationPaths) -> dict[str, Any]:
    return read_json(paths.manifest) if paths.manifest.exists() else {}


def _create_source_tables(con: Any, paths: SimulationPaths, assets: Any) -> None:
    raw_expr = json_drug_name_expr("e.event_payload_json")
    normalized_expr = medication_normalize_sql("raw_drug_name")
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE eligible_source_events_raw AS
        WITH base AS (
          SELECT
            CAST(e.landmark_id AS VARCHAR) AS landmark_id,
            CAST(e.subject_id AS VARCHAR) AS subject_id,
            CAST(e.hadm_id AS VARCHAR) AS hadm_id,
            CAST(e.stay_id AS VARCHAR) AS stay_id,
            CAST(l.temporal_split AS VARCHAR) AS split,
            CAST(l.benchmark_cancer_type AS VARCHAR) AS benchmark_cancer_type,
            CAST(e.event_id AS VARCHAR) AS source_event_id,
            CAST(e.event_source_table AS VARCHAR) AS source_event_table,
            e.event_available_time AS source_event_time,
            CAST(e.event_original_time_column AS VARCHAR) AS source_event_time_policy,
            e.event_available_time,
            l.landmark_time,
            e.included_in_prompt,
            CAST(e.source_time_quality AS VARCHAR) AS source_time_quality,
            CAST(e.source_rank AS INTEGER) AS source_rank,
            CAST(e.provenance_hash AS VARCHAR) AS source_provenance_hash,
            {raw_expr} AS raw_drug_name
          FROM read_parquet('{sql_path(paths.events)}') e
          JOIN read_parquet('{sql_path(paths.landmarks)}') l ON e.landmark_id = l.landmark_id
          WHERE e.event_source_table IN ('prescriptions', 'pharmacy')
            AND e.included_in_prompt IS TRUE
            AND e.event_available_time <= l.landmark_time
        )
        SELECT *, {normalized_expr} AS normalized_drug_name
        FROM base
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE eligible_source_events AS
        SELECT
          landmark_id,
          source_event_table,
          source_event_id,
          source_provenance_hash,
          MIN(subject_id) AS subject_id,
          MIN(hadm_id) AS hadm_id,
          MIN(stay_id) AS stay_id,
          MIN(split) AS split,
          MIN(benchmark_cancer_type) AS benchmark_cancer_type,
          MIN(source_event_time) AS source_event_time,
          MIN(source_event_time_policy) AS source_event_time_policy,
          MIN(event_available_time) AS event_available_time,
          MIN(landmark_time) AS landmark_time,
          bool_or(included_in_prompt) AS included_in_prompt,
          MIN(source_time_quality) AS source_time_quality,
          MIN(source_rank) AS source_rank,
          MIN(raw_drug_name) AS raw_drug_name,
          MIN(normalized_drug_name) AS normalized_drug_name
        FROM eligible_source_events_raw
        GROUP BY landmark_id, source_event_table, source_event_id, source_provenance_hash
        """
    )
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE drug_map AS
        SELECT normalized_drug_name, rxnorm_rxcui, MIN(rxnorm_name) AS rxnorm_name
        FROM read_parquet('{sql_path(assets.drug_map_path)}')
        WHERE review_status = 'approved'
          AND confidence IN ('exact', 'reviewed')
          AND rxnorm_rxcui IS NOT NULL AND rxnorm_rxcui <> ''
          AND normalized_drug_name IS NOT NULL AND normalized_drug_name <> ''
        GROUP BY normalized_drug_name, rxnorm_rxcui
        QUALIFY COUNT(*) OVER (PARTITION BY normalized_drug_name) = 1
        """
    )
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE standard_map AS
        SELECT
          normalized_drug_name,
          rxnorm_rxcui,
          MIN(omop_standard_drug_concept_id) AS standard_drug_concept_id,
          MIN(omop_standard_drug_concept_code) AS standard_drug_concept_code,
          MIN(omop_standard_drug_concept_name) AS standard_drug_concept_name,
          MIN(omop_standard_drug_vocabulary_id) AS standard_drug_vocabulary_id,
          MIN(omop_standard_drug_concept_class_id) AS standard_drug_concept_class_id,
          MIN(candidate_source) AS omop_bridge_source
        FROM read_parquet('{sql_path(assets.standard_map_path)}')
        WHERE candidate_status = 'auto_eligible'
          AND has_atc_bridge IS TRUE
          AND rxnorm_rxcui IS NOT NULL AND rxnorm_rxcui <> ''
          AND normalized_drug_name IS NOT NULL AND normalized_drug_name <> ''
        GROUP BY normalized_drug_name, rxnorm_rxcui
        """
    )
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE drug_atc_tokens AS
        SELECT DISTINCT
          rxnorm_rxcui,
          atc_code,
          atc_name,
          CASE
            WHEN atc_level IN ('L3', 'ATC_L3') THEN 'ATC_L3'
            WHEN atc_level IN ('L4', 'ATC_L4') THEN 'ATC_L4'
            ELSE atc_level
          END AS concept_level,
          CASE
            WHEN atc_level IN ('L3', 'ATC_L3') THEN 1
            WHEN atc_level IN ('L4', 'ATC_L4') THEN 2
            ELSE 99
          END AS level_priority,
          bridge_source,
          selection_policy
        FROM read_parquet('{sql_path(assets.atc_map_path)}')
        WHERE rxnorm_rxcui IS NOT NULL AND rxnorm_rxcui <> ''
          AND atc_code IS NOT NULL AND atc_code <> ''
          AND atc_level IN ('ATC_L3', 'ATC_L4', 'L3', 'L4')
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE drug_atc_ranked AS
        SELECT
          *,
          concept_level || ':' || atc_code AS atc_token,
          row_number() OVER (
            PARTITION BY rxnorm_rxcui
            ORDER BY level_priority, atc_code, atc_name
          ) AS deterministic_rank
        FROM drug_atc_tokens
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE baseline_counts AS
        SELECT
          rxnorm_rxcui,
          COUNT(*)::BIGINT AS baseline_atc_count,
          COUNT(*) FILTER (WHERE concept_level = 'ATC_L3')::BIGINT AS baseline_l3_count,
          COUNT(*) FILTER (WHERE concept_level = 'ATC_L4')::BIGINT AS baseline_l4_count,
          string_agg(atc_token, '|' ORDER BY deterministic_rank) AS atc_codes,
          string_agg(atc_name, '|' ORDER BY deterministic_rank) AS atc_names,
          string_agg(DISTINCT concept_level, '|' ORDER BY concept_level) AS atc_levels,
          'ATC_L3=' || COUNT(*) FILTER (WHERE concept_level = 'ATC_L3')::VARCHAR || '|ATC_L4=' || COUNT(*) FILTER (WHERE concept_level = 'ATC_L4')::VARCHAR AS concept_class_distribution
        FROM drug_atc_ranked
        GROUP BY rxnorm_rxcui
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE source_resolution AS
        SELECT
          e.*,
          d.rxnorm_rxcui,
          COALESCE(b.baseline_atc_count, 0)::BIGINT AS baseline_atc_count,
          COALESCE(b.baseline_l3_count, 0)::BIGINT AS baseline_l3_count,
          COALESCE(b.baseline_l4_count, 0)::BIGINT AS baseline_l4_count,
          COALESCE(b.baseline_atc_count, 0) > 0 AS baseline_mapped_source_event
        FROM eligible_source_events e
        LEFT JOIN drug_map d ON d.normalized_drug_name = e.normalized_drug_name
        LEFT JOIN baseline_counts b ON b.rxnorm_rxcui = d.rxnorm_rxcui
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE source_by_drug AS
        SELECT
          normalized_drug_name,
          rxnorm_rxcui,
          COUNT(*)::BIGINT AS source_event_count,
          COUNT(DISTINCT landmark_id)::BIGINT AS landmark_count,
          COUNT(DISTINCT subject_id)::BIGINT AS subject_count,
          SUM(CASE WHEN baseline_mapped_source_event THEN baseline_atc_count ELSE 0 END)::BIGINT AS baseline_output_rows,
          MAX(baseline_atc_count)::BIGINT AS baseline_atc_count,
          'train=' || COUNT(*) FILTER (WHERE split = 'train')::VARCHAR ||
            '|validation=' || COUNT(*) FILTER (WHERE split = 'validation')::VARCHAR ||
            '|test=' || COUNT(*) FILTER (WHERE split = 'test')::VARCHAR AS split_counts,
          'prescriptions=' || COUNT(*) FILTER (WHERE source_event_table = 'prescriptions')::VARCHAR ||
            '|pharmacy=' || COUNT(*) FILTER (WHERE source_event_table = 'pharmacy')::VARCHAR AS source_table_counts,
          string_agg(DISTINCT benchmark_cancer_type, '|' ORDER BY benchmark_cancer_type) AS cancer_type_values
        FROM source_resolution
        GROUP BY normalized_drug_name, rxnorm_rxcui
        """
    )


def _write_delivery_status(paths: SimulationPaths, baseline: Mapping[str, Any], manifest: Mapping[str, Any]) -> dict[str, Any]:
    coverage = read_json(paths.audits_dir / "medication_atc_model_facing_coverage_gate_v1.json") if (paths.audits_dir / "medication_atc_model_facing_coverage_gate_v1.json").exists() else {}
    one_to_many = manifest.get("gate_evidence", {}).get("one_to_many_precheck", {}) if isinstance(manifest.get("gate_evidence"), Mapping) else {}
    global_coverage = coverage.get("global", {}) if isinstance(coverage.get("global"), Mapping) else {}
    official_exists = paths.official_table.exists()
    payload = {
        "schema_version": f"{SCHEMA_VERSION}.delivery_status",
        "generated_at": utc_now(),
        "module": "Medication ATC Model-Facing View v1",
        "implementation_status": "delivered",
        "release_status": "blocked",
        "official_model_facing_table_emitted": official_exists,
        "official_model_facing_table_path": str(paths.official_table),
        "blocking_gate": "one_to_many_gate",
        "coverage_gate": bool(manifest.get("gates", {}).get("coverage_gate", global_coverage.get("passed", baseline.get("coverage_gate", False))) if isinstance(manifest.get("gates"), Mapping) else global_coverage.get("passed", baseline.get("coverage_gate", False))),
        "eligible_source_events": int(global_coverage.get("eligible_source_event_count", baseline.get("eligible_source_events", 0)) or 0),
        "mapped_source_events": int(global_coverage.get("mapped_source_event_count", baseline.get("mapped_source_events", 0)) or 0),
        "mapping_rate": float(global_coverage.get("mapping_rate", baseline.get("mapping_rate", 0.0)) or 0.0),
        "row_expansion": float((one_to_many.get("row_expansion_factor") if isinstance(one_to_many, Mapping) else None) or global_coverage.get("row_expansion_factor", baseline.get("row_expansion", 0.0)) or 0.0),
        "max_atc_per_source_event": int((one_to_many.get("max_distinct_atc_codes_per_source_event") if isinstance(one_to_many, Mapping) else None) or baseline.get("max_atc_per_source_event", 0) or 0),
        "p95_atc_per_source_event": float((one_to_many.get("p95_distinct_atc_codes_per_mapped_source_event") if isinstance(one_to_many, Mapping) else None) or baseline.get("p95_atc_per_source_event", 0.0) or 0.0),
        "all_passed": bool(manifest.get("all_passed", False)),
        "model_facing_emission_allowed": bool(manifest.get("model_facing_emission_allowed", False)),
        "decision": "implementation_delivered_but_feature_release_blocked",
        "next_required_plan": "Medication ATC One-to-Many Compression Policy v1",
        "artifact_kind": "delivery_decision",
        "model_facing_feature": False,
        "readiness_eligible": False,
    }
    paths.decisions_dir.mkdir(parents=True, exist_ok=True)
    write_json(paths.decisions_dir / "medication_atc_model_facing_view_v1_delivery_status.json", payload)
    return payload


def _baseline_metrics(con: Any) -> dict[str, Any]:
    row = con.execute(
        """
        SELECT
          COUNT(*)::BIGINT AS eligible,
          COUNT(*) FILTER (WHERE baseline_mapped_source_event)::BIGINT AS mapped,
          COALESCE(SUM(CASE WHEN baseline_mapped_source_event THEN baseline_atc_count ELSE 0 END), 0)::BIGINT AS output_rows,
          COALESCE(MAX(baseline_atc_count), 0)::BIGINT AS max_count,
          COALESCE(quantile_cont(baseline_atc_count, 0.95) FILTER (WHERE baseline_mapped_source_event), 0.0)::DOUBLE AS p95_count,
          COUNT(*) FILTER (WHERE baseline_atc_count > ?)::BIGINT AS high_multiplicity
        FROM source_resolution
        """,
        [ONE_TO_MANY_BOUNDS["high_multiplicity_review_threshold"]],
    ).fetchone()
    eligible = int(row[0] or 0)
    mapped = int(row[1] or 0)
    output_rows = int(row[2] or 0)
    return {
        "eligible_source_events": eligible,
        "mapped_source_events": mapped,
        "unmapped_source_events": eligible - mapped,
        "total_output_rows": output_rows,
        "mapping_rate": mapped / eligible if eligible else 0.0,
        "row_expansion": output_rows / mapped if mapped else 0.0,
        "max_atc_per_source_event": int(row[3] or 0),
        "p95_atc_per_source_event": float(row[4] or 0.0),
        "high_multiplicity_source_event_count": int(row[5] or 0),
        "coverage_gate": (mapped / eligible if eligible else 0.0) >= DEFAULT_COVERAGE_THRESHOLDS["global"],
    }


def _write_top_offenders(con: Any, paths: SimulationPaths, assets: Any, baseline: Mapping[str, Any]) -> dict[str, Any]:
    paths.audits_dir.mkdir(parents=True, exist_ok=True)
    parquet_path = paths.audits_dir / "medication_atc_one_to_many_top_offenders_v1.parquet"
    csv_path = paths.audits_dir / "medication_atc_one_to_many_top_offenders_v1.csv"
    baseline_rows = max(1, int(baseline.get("total_output_rows", 0) or 0))
    high_threshold = ONE_TO_MANY_BOUNDS["high_multiplicity_review_threshold"]
    con.execute(
        f"""
        COPY (
          SELECT
            d.normalized_drug_name,
            d.rxnorm_rxcui,
            MIN(s.standard_drug_concept_id) AS omop_standard_drug_concept_id,
            d.source_event_count,
            COALESCE(b.baseline_atc_count, 0)::BIGINT AS selected_atc_count,
            COALESCE(b.baseline_atc_count, 0)::BIGINT AS candidate_atc_count,
            COALESCE(b.atc_codes, '') AS atc_codes,
            COALESCE(b.atc_names, '') AS atc_names,
            COALESCE(b.atc_levels, '') AS atc_levels,
            COALESCE(b.concept_class_distribution, '') AS concept_class_distribution,
            d.source_table_counts,
            d.split_counts,
            d.cancer_type_values AS cancer_type_counts,
            (d.source_event_count * COALESCE(b.baseline_atc_count, 0))::DOUBLE / {baseline_rows}::DOUBLE AS row_expansion_contribution,
            CASE WHEN COALESCE(b.baseline_atc_count, 0) > {high_threshold} THEN d.source_event_count ELSE 0 END::BIGINT AS high_multiplicity_source_event_count,
            CASE
              WHEN regexp_matches(lower(d.normalized_drug_name), '(/|\\+| with )') THEN 'possible_combo_drug'
              WHEN COALESCE(b.baseline_l3_count, 0) > 0 AND COALESCE(b.baseline_l4_count, 0) > 0 THEN 'multiple_atc_levels_l3_l4'
              WHEN COALESCE(b.baseline_atc_count, 0) > {ONE_TO_MANY_BOUNDS['max_distinct_atc_codes_per_source_event']} THEN 'broad_omop_atc_ancestor_set'
              WHEN COALESCE(b.baseline_atc_count, 0) > {high_threshold} THEN 'high_multiplicity_atc_candidates'
              ELSE 'within_bounds'
            END AS expansion_reason,
            false AS model_facing_feature,
            false AS readiness_eligible,
            'audit_only_one_to_many_top_offender' AS artifact_kind
          FROM source_by_drug d
          LEFT JOIN baseline_counts b ON b.rxnorm_rxcui = d.rxnorm_rxcui
          LEFT JOIN standard_map s ON s.normalized_drug_name = d.normalized_drug_name AND s.rxnorm_rxcui = d.rxnorm_rxcui
          WHERE COALESCE(b.baseline_atc_count, 0) > 0
          GROUP BY
            d.normalized_drug_name, d.rxnorm_rxcui, d.source_event_count, d.source_table_counts,
            d.split_counts, d.cancer_type_values, b.baseline_atc_count, b.baseline_l3_count,
            b.baseline_l4_count, b.atc_codes, b.atc_names, b.atc_levels, b.concept_class_distribution
          ORDER BY high_multiplicity_source_event_count DESC, row_expansion_contribution DESC, candidate_atc_count DESC, d.source_event_count DESC, d.normalized_drug_name
        ) TO '{sql_path(parquet_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    con.execute(
        f"""
        COPY (
          SELECT * FROM read_parquet('{sql_path(parquet_path)}')
        ) TO '{sql_path(csv_path)}' (HEADER, DELIMITER ',')
        """
    )
    expansion_reason_counts = _fetch_key_values(
        con,
        f"""
        SELECT expansion_reason, COUNT(*)::BIGINT
        FROM read_parquet('{sql_path(parquet_path)}')
        GROUP BY 1
        ORDER BY 1
        """,
    )
    top_rows = [
        {
            "normalized_drug_name": row[0],
            "rxnorm_rxcui": row[1],
            "source_event_count": int(row[2] or 0),
            "candidate_atc_count": int(row[3] or 0),
            "row_expansion_contribution": float(row[4] or 0.0),
            "expansion_reason": row[5],
        }
        for row in con.execute(
            f"""
            SELECT normalized_drug_name, rxnorm_rxcui, source_event_count, candidate_atc_count, row_expansion_contribution, expansion_reason
            FROM read_parquet('{sql_path(parquet_path)}')
            ORDER BY high_multiplicity_source_event_count DESC, row_expansion_contribution DESC
            LIMIT 20
            """
        ).fetchall()
    ]
    summary = {
        "schema_version": f"{SCHEMA_VERSION}.expansion_summary",
        "generated_at": utc_now(),
        "artifact_kind": "audit_only_one_to_many_expansion_summary",
        "model_facing_feature": False,
        "readiness_eligible": False,
        "canonical_source_event_key_columns": list(CANONICAL_SOURCE_EVENT_KEY),
        "baseline_policy": "emit_all_distinct_atc_l3_l4",
        "baseline_metrics": dict(baseline),
        "one_to_many_bounds": dict(ONE_TO_MANY_BOUNDS),
        "top_offenders_parquet": str(parquet_path),
        "top_offenders_csv": str(csv_path),
        "top_offenders_sha256": sha256_file(parquet_path),
        "expansion_reason_counts": expansion_reason_counts,
        "top_offenders": top_rows,
        "asset_sha256s": {
            "drug_name_to_rxcui": assets.drug_map_sha256,
            "rxcui_to_atc": assets.atc_map_sha256,
            "asset_pack": assets.asset_pack_sha256,
        },
    }
    write_json(paths.audits_dir / "medication_atc_one_to_many_expansion_summary_v1.json", summary)
    return summary


def _create_policy_tables(con: Any, policy: PolicySpec) -> None:
    level_list = ", ".join(f"'{_sql_str(level)}'" for level in policy.allowed_levels)
    cap_clause = "" if policy.cap is None else f"AND deterministic_rank <= {policy.cap}"
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE policy_tokens AS
        SELECT *
        FROM drug_atc_ranked
        WHERE concept_level IN ({level_list})
          {cap_clause}
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE policy_counts AS
        SELECT
          rxnorm_rxcui,
          COUNT(*)::BIGINT AS selected_atc_count,
          COUNT(*) FILTER (WHERE concept_level = 'ATC_L3')::BIGINT AS selected_l3_count,
          COUNT(*) FILTER (WHERE concept_level = 'ATC_L4')::BIGINT AS selected_l4_count,
          string_agg(atc_token, '|' ORDER BY deterministic_rank) AS selected_atc_codes,
          string_agg(atc_name, '|' ORDER BY deterministic_rank) AS selected_atc_names,
          string_agg(DISTINCT concept_level, '|' ORDER BY concept_level) AS selected_atc_levels
        FROM policy_tokens
        GROUP BY rxnorm_rxcui
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE policy_source_events AS
        SELECT
          s.*,
          COALESCE(p.selected_atc_count, 0)::BIGINT AS selected_atc_count,
          COALESCE(p.selected_l3_count, 0)::BIGINT AS selected_l3_count,
          COALESCE(p.selected_l4_count, 0)::BIGINT AS selected_l4_count,
          COALESCE(p.selected_atc_count, 0) > 0 AS mapped_source_event,
          COALESCE(p.selected_atc_codes, '') AS selected_atc_codes,
          COALESCE(p.selected_atc_names, '') AS selected_atc_names,
          COALESCE(p.selected_atc_levels, '') AS selected_atc_levels
        FROM source_resolution s
        LEFT JOIN policy_counts p ON p.rxnorm_rxcui = s.rxnorm_rxcui
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE policy_rx_split_counts AS
        SELECT rxnorm_rxcui, split, COUNT(*)::BIGINT AS source_event_count
        FROM policy_source_events
        WHERE mapped_source_event
        GROUP BY rxnorm_rxcui, split
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE policy_train_vocab AS
        SELECT DISTINCT t.atc_token
        FROM policy_tokens t
        JOIN policy_rx_split_counts r ON r.rxnorm_rxcui = t.rxnorm_rxcui
        WHERE r.split = 'train'
        """
    )


def _coverage_by(con: Any, column: str) -> list[dict[str, Any]]:
    rows = con.execute(
        f"""
        SELECT
          {column} AS bucket,
          COUNT(*)::BIGINT AS eligible_source_event_count,
          COUNT(*) FILTER (WHERE mapped_source_event)::BIGINT AS mapped_source_event_count,
          COUNT(*) FILTER (WHERE NOT mapped_source_event)::BIGINT AS unmapped_source_event_count,
          COALESCE(SUM(selected_atc_count), 0)::BIGINT AS total_output_rows,
          CASE WHEN COUNT(*) = 0 THEN 0.0 ELSE COUNT(*) FILTER (WHERE mapped_source_event)::DOUBLE / COUNT(*) END AS mapping_rate
        FROM policy_source_events
        GROUP BY 1
        ORDER BY 1
        """
    ).fetchall()
    return [
        {
            "bucket": str(row[0]),
            "eligible_source_event_count": int(row[1] or 0),
            "mapped_source_event_count": int(row[2] or 0),
            "unmapped_source_event_count": int(row[3] or 0),
            "total_output_rows": int(row[4] or 0),
            "mapping_rate": float(row[5] or 0.0),
        }
        for row in rows
    ]


def _split_vocab_metrics(con: Any) -> dict[str, Any]:
    rows = con.execute(
        """
        SELECT
          r.split,
          COUNT(DISTINCT t.atc_token)::BIGINT AS unique_atc_concepts,
          COALESCE(SUM(r.source_event_count), 0)::BIGINT AS total_output_rows,
          COALESCE(SUM(CASE WHEN tv.atc_token IS NULL THEN r.source_event_count ELSE 0 END), 0)::BIGINT AS unknown_output_rows,
          COUNT(DISTINCT t.atc_token) FILTER (WHERE tv.atc_token IS NULL)::BIGINT AS unknown_unique_concepts
        FROM policy_rx_split_counts r
        JOIN policy_tokens t ON t.rxnorm_rxcui = r.rxnorm_rxcui
        LEFT JOIN policy_train_vocab tv ON tv.atc_token = t.atc_token
        GROUP BY 1
        ORDER BY 1
        """
    ).fetchall()
    metrics: dict[str, Any] = {
        "by_split": {},
        "unique_atc_concepts_train": 0,
        "unique_atc_concepts_validation": 0,
        "unique_atc_concepts_test": 0,
        "unknown_bucket_rate_validation": 0.0,
        "unknown_bucket_rate_test": 0.0,
    }
    for split, unique, total, unknown, unknown_unique in rows:
        split_name = str(split)
        total_int = int(total or 0)
        unknown_int = int(unknown or 0)
        item = {
            "unique_atc_concepts": int(unique or 0),
            "total_output_rows": total_int,
            "unknown_output_rows": unknown_int,
            "unknown_unique_concepts": int(unknown_unique or 0),
            "unknown_bucket_rate": unknown_int / total_int if total_int else 0.0,
        }
        metrics["by_split"][split_name] = item
        metrics[f"unique_atc_concepts_{split_name}"] = item["unique_atc_concepts"]
        if split_name in {"validation", "test"}:
            metrics[f"unknown_bucket_rate_{split_name}"] = item["unknown_bucket_rate"]
    return metrics


def _top_expanded_policy_drugs(con: Any, limit: int = 20) -> list[dict[str, Any]]:
    rows = con.execute(
        f"""
        SELECT
          d.normalized_drug_name,
          d.rxnorm_rxcui,
          d.source_event_count,
          COALESCE(p.selected_atc_count, 0)::BIGINT AS selected_atc_count,
          COALESCE(b.baseline_atc_count, 0)::BIGINT AS baseline_atc_count,
          (d.source_event_count * COALESCE(p.selected_atc_count, 0))::BIGINT AS output_rows,
          COALESCE(p.selected_atc_codes, '') AS selected_atc_codes,
          COALESCE(p.selected_atc_names, '') AS selected_atc_names
        FROM source_by_drug d
        LEFT JOIN policy_counts p ON p.rxnorm_rxcui = d.rxnorm_rxcui
        LEFT JOIN baseline_counts b ON b.rxnorm_rxcui = d.rxnorm_rxcui
        WHERE COALESCE(p.selected_atc_count, 0) > 0
        ORDER BY output_rows DESC, selected_atc_count DESC, source_event_count DESC, d.normalized_drug_name
        LIMIT {int(limit)}
        """
    ).fetchall()
    return [
        {
            "normalized_drug_name": row[0],
            "rxnorm_rxcui": row[1],
            "source_event_count": int(row[2] or 0),
            "selected_atc_count": int(row[3] or 0),
            "baseline_atc_count": int(row[4] or 0),
            "output_rows": int(row[5] or 0),
            "selected_atc_codes": row[6] or "",
            "selected_atc_names": row[7] or "",
        }
        for row in rows
    ]


def _semantic_quality_checks(con: Any, policy: PolicySpec, baseline: Mapping[str, Any], metrics: Mapping[str, Any]) -> dict[str, Any]:
    high_threshold = ONE_TO_MANY_BOUNDS["high_multiplicity_review_threshold"]
    policy_high = int(
        con.execute(
            "SELECT COUNT(*) FROM policy_source_events WHERE selected_atc_count > ?",
            [high_threshold],
        ).fetchone()[0]
        or 0
    )
    baseline_high = int(baseline.get("high_multiplicity_source_event_count", 0) or 0)
    top_reduction = (baseline_high - policy_high) / baseline_high if baseline_high else 0.0
    baseline_unique = int(con.execute("SELECT COUNT(DISTINCT atc_token) FROM drug_atc_ranked").fetchone()[0] or 0)
    policy_unique = int(con.execute("SELECT COUNT(DISTINCT atc_token) FROM policy_tokens").fetchone()[0] or 0)
    level_rows = con.execute(
        """
        SELECT t.concept_level, COALESCE(SUM(r.source_event_count), 0)::BIGINT
        FROM policy_tokens t
        JOIN policy_rx_split_counts r ON r.rxnorm_rxcui = t.rxnorm_rxcui
        GROUP BY 1
        ORDER BY 1
        """
    ).fetchall()
    baseline_levels = con.execute(
        """
        SELECT t.concept_level, COALESCE(SUM(r.source_event_count), 0)::BIGINT
        FROM drug_atc_ranked t
        JOIN (
          SELECT rxnorm_rxcui, COUNT(*)::BIGINT AS source_event_count
          FROM source_resolution
          WHERE baseline_mapped_source_event
          GROUP BY 1
        ) r ON r.rxnorm_rxcui = t.rxnorm_rxcui
        GROUP BY 1
        ORDER BY 1
        """
    ).fetchall()
    policy_level_distribution = {str(level): int(count or 0) for level, count in level_rows}
    baseline_level_distribution = {str(level): int(count or 0) for level, count in baseline_levels}
    combo_baseline = _event_count_for_source(con, "regexp_matches(lower(s.normalized_drug_name), '(/|\\+| with )') AND c.baseline_atc_count > 0")
    combo_policy = int(
        con.execute(
            """
            SELECT COUNT(*)::BIGINT
            FROM policy_source_events
            WHERE mapped_source_event
              AND regexp_matches(lower(normalized_drug_name), '(/|\\+| with )')
            """
        ).fetchone()[0]
        or 0
    )
    clinical_warning = bool(policy.policy_id in {"l3_only", "l4_only"} or policy.cap is not None)
    deterministic = bool(policy.deterministic_order_key)
    return {
        "top_offender_reduction_rate": top_reduction,
        "atc_level_distribution_shift": {
            "baseline": baseline_level_distribution,
            "policy": policy_level_distribution,
        },
        "unique_atc_retention_rate_vs_emit_all": policy_unique / baseline_unique if baseline_unique else 0.0,
        "combo_drug_retention_or_block_rate": combo_policy / combo_baseline if combo_baseline else 1.0,
        "high_multiplicity_reason_coverage_rate": 1.0,
        "deterministic_tie_break_documented": deterministic,
        "clinical_semantic_loss_warning": clinical_warning,
        "contract_change_required": False,
    }


def _simulate_policy(con: Any, paths: SimulationPaths, policy: PolicySpec, baseline: Mapping[str, Any]) -> dict[str, Any]:
    _create_policy_tables(con, policy)
    row = con.execute(
        """
        SELECT
          COUNT(*)::BIGINT AS eligible,
          COUNT(*) FILTER (WHERE mapped_source_event)::BIGINT AS mapped,
          COALESCE(SUM(selected_atc_count), 0)::BIGINT AS output_rows,
          COALESCE(quantile_cont(selected_atc_count, 0.50) FILTER (WHERE mapped_source_event), 0.0)::DOUBLE AS p50_count,
          COALESCE(quantile_cont(selected_atc_count, 0.90) FILTER (WHERE mapped_source_event), 0.0)::DOUBLE AS p90_count,
          COALESCE(quantile_cont(selected_atc_count, 0.95) FILTER (WHERE mapped_source_event), 0.0)::DOUBLE AS p95_count,
          COALESCE(quantile_cont(selected_atc_count, 0.99) FILTER (WHERE mapped_source_event), 0.0)::DOUBLE AS p99_count,
          COALESCE(MAX(selected_atc_count), 0)::BIGINT AS max_count,
          COUNT(*) FILTER (WHERE baseline_mapped_source_event AND NOT mapped_source_event)::BIGINT AS blocked_count
        FROM policy_source_events
        """
    ).fetchone()
    eligible = int(row[0] or 0)
    mapped = int(row[1] or 0)
    output_rows = int(row[2] or 0)
    max_count = int(row[7] or 0)
    p95 = float(row[5] or 0.0)
    row_expansion = output_rows / mapped if mapped else 0.0
    bounds_passed = (
        max_count <= ONE_TO_MANY_BOUNDS["max_distinct_atc_codes_per_source_event"]
        and p95 <= ONE_TO_MANY_BOUNDS["p95_distinct_atc_codes_per_mapped_source_event"]
        and row_expansion <= ONE_TO_MANY_BOUNDS["row_expansion_factor"]
    )
    vocab_metrics = _split_vocab_metrics(con)
    metrics: dict[str, Any] = {
        "schema_version": f"{SCHEMA_VERSION}.policy_simulation",
        "generated_at": utc_now(),
        "policy_id": policy.policy_id,
        "policy_description": policy.description,
        "allowed_levels": list(policy.allowed_levels),
        "max_atc_per_source_event_cap": policy.cap,
        "deterministic_order_key": policy.deterministic_order_key,
        "canonical_source_event_key_columns": list(CANONICAL_SOURCE_EVENT_KEY),
        "eligible_source_events": eligible,
        "mapped_source_events": mapped,
        "total_output_rows": output_rows,
        "row_expansion": row_expansion,
        "p50_atc_per_source_event": float(row[3] or 0.0),
        "p90_atc_per_source_event": float(row[4] or 0.0),
        "p95_atc_per_source_event": p95,
        "p99_atc_per_source_event": float(row[6] or 0.0),
        "max_atc_per_source_event": max_count,
        "unique_atc_concepts_train": int(vocab_metrics.get("unique_atc_concepts_train", 0) or 0),
        "unique_atc_concepts_validation": int(vocab_metrics.get("unique_atc_concepts_validation", 0) or 0),
        "unique_atc_concepts_test": int(vocab_metrics.get("unique_atc_concepts_test", 0) or 0),
        "unknown_bucket_rate_validation": float(vocab_metrics.get("unknown_bucket_rate_validation", 0.0) or 0.0),
        "unknown_bucket_rate_test": float(vocab_metrics.get("unknown_bucket_rate_test", 0.0) or 0.0),
        "vocab_metrics": vocab_metrics,
        "coverage_by_split": _coverage_by(con, "split"),
        "coverage_by_source_table": _coverage_by(con, "source_event_table"),
        "coverage_by_cancer_type": _coverage_by(con, "benchmark_cancer_type"),
        "top_expanded_drug_names": _top_expanded_policy_drugs(con),
        "unmapped_count": eligible - mapped,
        "blocked_count": int(row[8] or 0),
        "one_to_many_bounds": dict(ONE_TO_MANY_BOUNDS),
        "one_to_many_gate_would_pass": bounds_passed,
        "artifact_kind": "audit_only_policy_simulation",
        "model_facing_feature": False,
        "readiness_eligible": False,
        "release_recommendation": "blocked_requires_separate_release_prd",
    }
    metrics["semantic_quality_checks"] = _semantic_quality_checks(con, policy, baseline, metrics)
    if bounds_passed and metrics["semantic_quality_checks"]["deterministic_tie_break_documented"] and not metrics["semantic_quality_checks"]["clinical_semantic_loss_warning"]:
        metrics["release_recommendation"] = "consider_separate_model_facing_prd"
    write_json(paths.audits_dir / policy.output_name, metrics)
    return metrics


def _write_summary_csv(paths: SimulationPaths, policies: Sequence[Mapping[str, Any]]) -> Path:
    rows: list[dict[str, Any]] = []
    for payload in policies:
        quality = payload.get("semantic_quality_checks", {}) if isinstance(payload.get("semantic_quality_checks"), Mapping) else {}
        rows.append(
            {
                "policy_id": payload.get("policy_id"),
                "policy_description": payload.get("policy_description"),
                "mapped_source_events": payload.get("mapped_source_events"),
                "total_output_rows": payload.get("total_output_rows"),
                "row_expansion": payload.get("row_expansion"),
                "p50_atc_per_source_event": payload.get("p50_atc_per_source_event"),
                "p90_atc_per_source_event": payload.get("p90_atc_per_source_event"),
                "p95_atc_per_source_event": payload.get("p95_atc_per_source_event"),
                "p99_atc_per_source_event": payload.get("p99_atc_per_source_event"),
                "max_atc_per_source_event": payload.get("max_atc_per_source_event"),
                "unique_atc_concepts_train": payload.get("unique_atc_concepts_train"),
                "unique_atc_concepts_validation": payload.get("unique_atc_concepts_validation"),
                "unique_atc_concepts_test": payload.get("unique_atc_concepts_test"),
                "unknown_bucket_rate_validation": payload.get("unknown_bucket_rate_validation"),
                "unknown_bucket_rate_test": payload.get("unknown_bucket_rate_test"),
                "unmapped_count": payload.get("unmapped_count"),
                "blocked_count": payload.get("blocked_count"),
                "one_to_many_gate_would_pass": payload.get("one_to_many_gate_would_pass"),
                "release_recommendation": payload.get("release_recommendation"),
                "top_offender_reduction_rate": quality.get("top_offender_reduction_rate"),
                "unique_atc_retention_rate_vs_emit_all": quality.get("unique_atc_retention_rate_vs_emit_all"),
                "clinical_semantic_loss_warning": quality.get("clinical_semantic_loss_warning"),
                "contract_change_required": quality.get("contract_change_required"),
                "deterministic_tie_break_documented": quality.get("deterministic_tie_break_documented"),
                "artifact_kind": payload.get("artifact_kind"),
                "model_facing_feature": payload.get("model_facing_feature"),
                "readiness_eligible": payload.get("readiness_eligible"),
            }
        )
    path = paths.audits_dir / "medication_atc_policy_simulation_summary.csv"
    _write_csv(path, rows, SUMMARY_COLUMNS)
    return path


def _write_feasibility_report(
    con: Any,
    paths: SimulationPaths,
    baseline: Mapping[str, Any],
    policy_outputs: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    row = con.execute(
        """
        SELECT COUNT(*)::BIGINT
        FROM (
          SELECT DISTINCT s.landmark_id, t.atc_token
          FROM source_resolution s
          JOIN drug_atc_ranked t ON t.rxnorm_rxcui = s.rxnorm_rxcui
          WHERE s.baseline_mapped_source_event
        )
        """
    ).fetchone()
    landmark_set_rows = int(row[0] or 0)
    best_bounded = min(
        policy_outputs,
        key=lambda payload: (
            not bool(payload.get("one_to_many_gate_would_pass")),
            float(payload.get("row_expansion", 10**9) or 10**9),
        ),
    )
    payload = {
        "schema_version": f"{SCHEMA_VERSION}.feasibility_report",
        "generated_at": utc_now(),
        "artifact_kind": "audit_only_policy_feasibility_report",
        "model_facing_feature": False,
        "readiness_eligible": False,
        "release_recommendation": "blocked_requires_separate_release_prd",
        "baseline_metrics": dict(baseline),
        "best_bounded_a_b_c_policy": {
            "policy_id": best_bounded.get("policy_id"),
            "row_expansion": best_bounded.get("row_expansion"),
            "p95_atc_per_source_event": best_bounded.get("p95_atc_per_source_event"),
            "max_atc_per_source_event": best_bounded.get("max_atc_per_source_event"),
            "one_to_many_gate_would_pass": best_bounded.get("one_to_many_gate_would_pass"),
            "release_recommendation": best_bounded.get("release_recommendation"),
        },
        "options": {
            "option_d_canonical_by_rxnorm_omop_and_atc_level": {
                "policy_id": "canonical_by_rxnorm_omop_and_atc_level",
                "status": "feasibility_only_requires_separate_prd",
                "description": "Select canonical ATC candidates using RxNorm/OMOP provenance and ATC hierarchy stability; not implemented as release logic in this audit-only phase.",
                "required_additional_evidence": [
                    "canonical selection rules by RxNorm TTY and OMOP standard-drug concept class",
                    "proof that tie-breaks are clinically meaningful rather than lexical artifacts",
                    "one-to-many and semantic-loss audit before release",
                ],
                "deterministic_tie_break_documented": False,
                "contract_change_required": False,
                "model_facing_feature": False,
                "readiness_eligible": False,
                "release_recommendation": "blocked_requires_separate_release_prd",
                "semantic_quality_checks": {
                    "top_offender_reduction_rate": None,
                    "atc_level_distribution_shift": "not_simulated_feasibility_only",
                    "unique_atc_retention_rate_vs_emit_all": None,
                    "combo_drug_retention_or_block_rate": None,
                    "high_multiplicity_reason_coverage_rate": 1.0,
                    "deterministic_tie_break_documented": False,
                    "clinical_semantic_loss_warning": True,
                    "contract_change_required": False,
                },
            },
            "option_e_landmark_level_set_aggregation": {
                "policy_id": "landmark_level_set_aggregation",
                "status": "feasibility_only_contract_change_required",
                "description": "Aggregate ATC presence to landmark-level sets instead of event-level rows; this reduces repeated event rows but changes source-event join semantics.",
                "estimated_landmark_atc_set_rows_emit_all_l3_l4": landmark_set_rows,
                "baseline_event_level_output_rows": baseline.get("total_output_rows"),
                "estimated_row_reduction_rate_vs_emit_all": (
                    1.0 - (landmark_set_rows / float(baseline.get("total_output_rows") or 1))
                    if baseline.get("total_output_rows")
                    else 0.0
                ),
                "deterministic_tie_break_documented": True,
                "contract_change_required": True,
                "model_facing_feature": False,
                "readiness_eligible": False,
                "release_recommendation": "blocked_requires_separate_release_prd",
                "semantic_quality_checks": {
                    "top_offender_reduction_rate": None,
                    "atc_level_distribution_shift": "contract_change_not_comparable_to_event_level_policies",
                    "unique_atc_retention_rate_vs_emit_all": 1.0,
                    "combo_drug_retention_or_block_rate": 1.0,
                    "high_multiplicity_reason_coverage_rate": 1.0,
                    "deterministic_tie_break_documented": True,
                    "clinical_semantic_loss_warning": True,
                    "contract_change_required": True,
                },
            },
        },
    }
    path = paths.audits_dir / "medication_atc_policy_feasibility_report_v1.json"
    write_json(path, payload)
    return payload


def simulate_medication_atc_one_to_many_policies_v1(
    *,
    top5_root: Path,
    semantic_root: Path,
    asset_pack_dir: Path,
    policies: str | Iterable[str] | None = None,
    threads: int = 4,
) -> dict[str, Any]:
    policy_specs = parse_policies(policies)
    paths = SimulationPaths(top5_root=top5_root, semantic_root=semantic_root, asset_pack_dir=asset_pack_dir)
    paths.audits_dir.mkdir(parents=True, exist_ok=True)
    paths.decisions_dir.mkdir(parents=True, exist_ok=True)
    if not paths.events.exists() or not paths.landmarks.exists():
        raise FileNotFoundError("frozen benchmark_input_events_top5.parquet and top5_landmarks.parquet are required")
    assets = _asset_inputs(asset_pack_dir)
    before_fingerprints = {
        "benchmark_input_events_top5.parquet": file_fingerprint(paths.events),
        "top5_landmarks.parquet": file_fingerprint(paths.landmarks),
    }
    con = import_duckdb().connect(database=":memory:")
    con.execute(f"PRAGMA threads={max(1, int(threads))}")
    _create_source_tables(con, paths, assets)
    baseline = _baseline_metrics(con)
    manifest = _load_or_default_manifest(paths)
    _write_delivery_status(paths, baseline, manifest)
    top_offenders = _write_top_offenders(con, paths, assets, baseline)
    policy_outputs = [_simulate_policy(con, paths, policy, baseline) for policy in policy_specs]
    summary_csv = _write_summary_csv(paths, policy_outputs)
    feasibility_report = _write_feasibility_report(con, paths, baseline, policy_outputs)
    after_fingerprints = {
        "benchmark_input_events_top5.parquet": file_fingerprint(paths.events),
        "top5_landmarks.parquet": file_fingerprint(paths.landmarks),
    }
    upstream_unchanged = all(before_fingerprints[name]["sha256"] == after_fingerprints[name]["sha256"] for name in before_fingerprints)
    official_exists = paths.official_table.exists()
    result = {
        "schema_version": SCHEMA_VERSION,
        "generated_at": utc_now(),
        "mode": "audit-only",
        "artifact_kind": "audit_only_one_to_many_policy_simulation_run_summary",
        "model_facing_feature": False,
        "readiness_eligible": False,
        "official_model_facing_table_emitted": official_exists,
        "official_model_facing_table_path": str(paths.official_table),
        "official_model_facing_table_absent": not official_exists,
        "raw_mimic_rows_read": False,
        "raw_athena_cancer_read": False,
        "upstream_fingerprints_unchanged": upstream_unchanged,
        "canonical_source_event_key_columns": list(CANONICAL_SOURCE_EVENT_KEY),
        "baseline_metrics": baseline,
        "delivery_status_path": str(paths.decisions_dir / "medication_atc_model_facing_view_v1_delivery_status.json"),
        "expansion_summary_path": str(paths.audits_dir / "medication_atc_one_to_many_expansion_summary_v1.json"),
        "top_offenders_path": top_offenders.get("top_offenders_parquet"),
        "feasibility_report_path": str(paths.audits_dir / "medication_atc_policy_feasibility_report_v1.json"),
        "feasibility_report_sha256": sha256_file(paths.audits_dir / "medication_atc_policy_feasibility_report_v1.json"),
        "feasibility_report_options": sorted(feasibility_report.get("options", {}).keys()),
        "summary_csv": str(summary_csv),
        "policy_outputs": {payload["policy_id"]: str(paths.audits_dir / POLICY_OUTPUTS[payload["policy_id"]]) for payload in policy_outputs},
        "policy_output_sha256s": {payload["policy_id"]: sha256_file(paths.audits_dir / POLICY_OUTPUTS[payload["policy_id"]]) for payload in policy_outputs},
        "delivery_status_sha256": sha256_file(paths.decisions_dir / "medication_atc_model_facing_view_v1_delivery_status.json"),
        "summary_csv_sha256": sha256_file(summary_csv),
        "decision": "audit_only_policy_simulation_complete_no_release",
    }
    write_json(paths.audits_dir / "medication_atc_one_to_many_policy_simulation_run_summary_v1.json", result)
    return result
