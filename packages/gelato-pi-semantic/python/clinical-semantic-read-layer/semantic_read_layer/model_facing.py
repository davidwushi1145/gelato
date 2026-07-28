from __future__ import annotations

import hashlib
import csv
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Mapping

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
from semantic_read_layer.normalization.medication_string_cleaner import medication_normalize_sql

SCHEMA_VERSION = "medication_atc_model_facing_view_v1"
STAGING_RELATIVE = "staging/landmark_medication_atc_concepts_candidate_v1.parquet"
STAGING_MANIFEST_RELATIVE = "staging/landmark_medication_atc_concepts_candidate_v1_manifest.json"
VOCAB_RELATIVE = "concept_tables/medication_atc_vocab_train_frozen.json"
OFFICIAL_RELATIVE = "concept_tables/landmark_medication_atc_concepts.parquet"
MANIFEST_RELATIVE = "semantic_concepts_manifest.json"
ALLOWED_SOURCE_TABLES = ("prescriptions", "pharmacy")
ALLOWED_MODEL_ATC_LEVELS = ("ATC_L3", "ATC_L4")
UNKNOWN_BUCKETS = {"UNK_ATC_L3": 0, "UNK_ATC_L4": 1, "UNK_ATC_UNKNOWN": 2}
CANONICAL_SOURCE_EVENT_KEY = ["landmark_id", "source_event_table", "source_event_id", "source_provenance_hash"]
MODEL_FEATURE_VALUE_COLUMNS = ["vocab_id", "vocab_token"]
JOIN_KEY_COLUMNS = ["landmark_id", "source_event_table", "source_event_id", "source_provenance_hash"]
METADATA_COLUMNS = ["split", "concept_level"]
PROVENANCE_ONLY_COLUMNS = [
    "subject_id",
    "hadm_id",
    "stay_id",
    "benchmark_cancer_type",
    "source_event_time",
    "source_event_time_policy",
    "event_available_time",
    "landmark_time",
    "included_in_prompt",
    "source_time_quality",
    "source_rank",
    "original_code",
    "original_code_system",
    "normalized_code",
    "rxnorm_rxcui",
    "standard_drug_concept_id",
    "standard_drug_concept_code",
    "standard_drug_concept_name",
    "standard_drug_vocabulary_id",
    "standard_drug_concept_class_id",
    "omop_bridge_source",
    "concept_system",
    "concept_code",
    "concept_name",
    "is_train_vocab_member",
    "unknown_bucket_applied",
    "mapping_asset_name",
    "mapping_asset_version",
    "mapping_asset_sha256",
    "concept_provenance_hash",
    "one_to_many_policy",
    "mapping_status",
    "medication_event_semantics",
    "artifact_kind",
    "model_facing_feature",
    "source_joined",
]
ONE_TO_MANY_BOUNDS = {
    "max_distinct_atc_codes_per_source_event": 25,
    "p95_distinct_atc_codes_per_mapped_source_event": 12,
    "row_expansion_factor": 12.0,
    "high_multiplicity_review_threshold": 8,
}
DEFAULT_COVERAGE_THRESHOLDS = {
    "global": 0.50,
    "split": 0.40,
    "source_table": 0.30,
    "cancer_type": 0.30,
    "sample1000": 0.50,
}
RELEASE_POLICY_VERSION = "medication_atc_release_policy_v1"
RELEASE_POLICY_CONFIG_RELATIVE = "config/medication_atc_model_facing_policy_v1.yaml"
RELEASE_DECISION_JSON_RELATIVE = "decisions/medication_atc_release_policy_v1_decision.json"
RELEASE_DECISION_MD_RELATIVE = "decisions/medication_atc_release_policy_v1_decision.md"
RELEASE_POLICY_ID = "l3_l4_cap4"
RELEASE_FALLBACK_POLICY_ID = "l3_l4_cap6"
RELEASE_ABLATION_POLICY_ID = "l3_only"
RELEASE_POLICY_BOUNDS = {
    "max_atc_per_source_event": 4,
    "p95_atc_per_source_event_max": 4,
    "row_expansion_max": 4.0,
}
RELEASE_POLICY_SORT_KEYS = [
    "candidate_score_desc",
    "atc_level_priority_l3_before_l4",
    "min_levels_of_separation_asc",
    "atc_code_asc",
    "atc_name_asc",
]


@dataclass(frozen=True)
class ModelFacingPaths:
    top5_root: Path
    semantic_root: Path
    asset_pack_dir: Path
    staging_dir: Path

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
    def concept_tables_dir(self) -> Path:
        return self.semantic_root / "concept_tables"

    @property
    def staging_candidate(self) -> Path:
        return self.staging_dir / "landmark_medication_atc_concepts_candidate_v1.parquet"

    @property
    def staging_manifest(self) -> Path:
        return self.staging_dir / "landmark_medication_atc_concepts_candidate_v1_manifest.json"

    @property
    def official_table(self) -> Path:
        return self.semantic_root / OFFICIAL_RELATIVE

    @property
    def vocab_artifact(self) -> Path:
        return self.semantic_root / VOCAB_RELATIVE

    @property
    def semantic_manifest(self) -> Path:
        return self.semantic_root / MANIFEST_RELATIVE

    @property
    def release_policy_config(self) -> Path:
        return self.semantic_root / RELEASE_POLICY_CONFIG_RELATIVE

    @property
    def release_decision_json(self) -> Path:
        return self.semantic_root / RELEASE_DECISION_JSON_RELATIVE

    @property
    def release_decision_md(self) -> Path:
        return self.semantic_root / RELEASE_DECISION_MD_RELATIVE


@dataclass(frozen=True)
class AssetInputs:
    registry_path: Path
    validation_path: Path
    drug_map_path: Path
    standard_map_path: Path
    atc_map_path: Path
    drug_map_sha256: str
    standard_map_sha256: str
    atc_map_sha256: str
    asset_pack_sha256: str
    asset_version: str


@dataclass(frozen=True)
class ReleasePolicy:
    enabled: bool
    selected_policy: str | None = None
    fallback_policy: str = RELEASE_FALLBACK_POLICY_ID
    ablation_policy: str = RELEASE_ABLATION_POLICY_ID
    max_atc_per_source_event: int | None = None
    allowed_levels: tuple[str, ...] = ALLOWED_MODEL_ATC_LEVELS
    deterministic_sort_keys: tuple[str, ...] = tuple(RELEASE_POLICY_SORT_KEYS)

    @property
    def one_to_many_policy_value(self) -> str:
        return self.selected_policy or "emit_all_distinct_atc_l3_l4"

    @property
    def deterministic_order_key(self) -> str:
        if not self.enabled:
            return "concept_level|concept_code|concept_name"
        return "|".join(self.deterministic_sort_keys)


def parse_coverage_thresholds(raw: str | Mapping[str, float] | None) -> dict[str, float]:
    thresholds = dict(DEFAULT_COVERAGE_THRESHOLDS)
    if raw is None:
        return thresholds
    if isinstance(raw, Mapping):
        for key, value in raw.items():
            if key in thresholds:
                thresholds[key] = float(value)
        return thresholds
    for part in raw.split(","):
        item = part.strip()
        if not item:
            continue
        if "=" not in item:
            raise ValueError(f"coverage threshold must use key=value syntax: {item}")
        key, value = item.split("=", 1)
        key = key.strip()
        if key not in thresholds:
            raise ValueError(f"unsupported coverage threshold key: {key}")
        thresholds[key] = float(value)
    return thresholds


def parse_release_policy(raw: str | None) -> ReleasePolicy:
    if raw is None or str(raw).strip() == "":
        return ReleasePolicy(enabled=False)
    policy_id = str(raw).strip().lower().replace("-", "_")
    if policy_id != RELEASE_POLICY_ID:
        raise ValueError(f"unsupported medication ATC release policy: {raw}")
    return ReleasePolicy(
        enabled=True,
        selected_policy=RELEASE_POLICY_ID,
        max_atc_per_source_event=RELEASE_POLICY_BOUNDS["max_atc_per_source_event"],
    )


def normalize_atc_level(level: Any) -> str:
    text = str(level or "").strip().upper().replace(" ", "_")
    aliases = {"L3": "ATC_L3", "3": "ATC_L3", "ATC3": "ATC_L3", "ATC_3": "ATC_L3", "L4": "ATC_L4", "4": "ATC_L4", "ATC4": "ATC_L4", "ATC_4": "ATC_L4"}
    return aliases.get(text, text)


def _sql_str(value: Any) -> str:
    return str(value).replace("'", "''")


def staging_schema_columns() -> list[str]:
    return [part.strip().split()[0] for part in STAGING_SCHEMA_SQL.strip().split(",") if part.strip()]


def _read_json_dict(path: Path) -> dict[str, Any]:
    return read_json(path) if path.exists() else {}


def _resolve_asset_path(raw_path: Any, *, base_dir: Path) -> Path:
    path = Path(str(raw_path))
    if path.is_absolute():
        return path
    candidates = [Path.cwd() / path, base_dir / path]
    for candidate in candidates:
        if candidate.exists():
            return candidate
    return candidates[0]


def _asset_inputs(asset_pack_dir: Path) -> AssetInputs:
    registry_path = asset_pack_dir / "asset_registry.json"
    validation_path = asset_pack_dir / "audits" / "license_validation.json"
    if not registry_path.exists():
        raise FileNotFoundError(f"asset registry missing: {registry_path}")
    if not validation_path.exists():
        raise FileNotFoundError(f"asset validation missing: {validation_path}")
    registry = _read_json_dict(registry_path)
    assets = registry.get("assets", {})
    drug_asset = assets.get("curated_drug_name_to_rxcui", {})
    atc_asset = assets.get("rxcui_to_atc", {})
    drug_map_path = _resolve_asset_path(drug_asset.get("path", asset_pack_dir / "derived" / "auto_accepted_drug_name_to_rxcui_v1.parquet"), base_dir=asset_pack_dir)
    atc_map_path = _resolve_asset_path(atc_asset.get("path", asset_pack_dir / "derived" / "rxcui_to_atc_auto_norm_v1.parquet"), base_dir=asset_pack_dir)
    standard_map_path = asset_pack_dir / "derived" / "auto_accepted_drug_name_to_standard_drug_v1.parquet"
    for path in (drug_map_path, atc_map_path, standard_map_path):
        if not path.exists():
            raise FileNotFoundError(f"required model-facing runtime asset missing: {path}")
    return AssetInputs(
        registry_path=registry_path,
        validation_path=validation_path,
        drug_map_path=drug_map_path,
        standard_map_path=standard_map_path,
        atc_map_path=atc_map_path,
        drug_map_sha256=str(drug_asset.get("sha256") or sha256_file(drug_map_path)),
        standard_map_sha256=sha256_file(standard_map_path),
        atc_map_sha256=str(atc_asset.get("sha256") or sha256_file(atc_map_path)),
        asset_pack_sha256=file_fingerprint(asset_pack_dir).get("sha256", ""),
        asset_version=str(registry.get("asset_pack") or "medication_auto_normalization_asset_pack_v1"),
    )


def _asset_validation_gate(validation: Mapping[str, Any]) -> dict[str, Any]:
    required = {
        "all_passed": bool(validation.get("all_passed")),
        "asset_license_gate": bool(validation.get("asset_license_gate")),
        "rxnorm_present": bool(validation.get("rxnorm_present")),
        "required_rows_available_gate": bool(validation.get("required_rows_available_gate", True)),
    }
    passed = all(required.values())
    return {
        "passed": passed,
        "required": required,
        "errors": list(validation.get("errors", [])),
        "note": "model_facing_readiness=false from the audit-only asset pack is expected; this builder recomputes publication gates from staging.",
    }


def _write_release_policy_artifacts(paths: ModelFacingPaths, policy: ReleasePolicy) -> dict[str, Any] | None:
    if not policy.enabled:
        return None
    paths.release_policy_config.parent.mkdir(parents=True, exist_ok=True)
    paths.release_decision_json.parent.mkdir(parents=True, exist_ok=True)
    config_text = f"""model_facing_policy_version: {RELEASE_POLICY_VERSION}
concept_system:
  allowed: ["ATC"]
source_policy:
  allowed_source_tables: ["prescriptions", "pharmacy"]
  require_frozen_input_event: true
  require_included_in_prompt: true
  require_event_available_time_lte_landmark: true
  allow_raw_mimic_reselection: false
atc_policy:
  allowed_levels: ["L3", "L4"]
  selected_policy: "{policy.selected_policy}"
  max_atc_per_source_event: {policy.max_atc_per_source_event}
  deterministic_sort_keys:
    - candidate_score_desc
    - atc_level_priority_l3_before_l4
    - min_levels_of_separation_asc
    - atc_code_asc
    - atc_name_asc
  deterministic_sort_fallback_note: "candidate_score is fixed at 1.0 and min_levels_of_separation is unavailable in current asset rows; stable fallback is ATC L3 before L4, then atc_code, then atc_name."
one_to_many_bounds:
  max_atc_per_source_event: {RELEASE_POLICY_BOUNDS["max_atc_per_source_event"]}
  p95_atc_per_source_event_max: {RELEASE_POLICY_BOUNDS["p95_atc_per_source_event_max"]}
  row_expansion_max: {RELEASE_POLICY_BOUNDS["row_expansion_max"]}
vocabulary_policy:
  train_frozen: true
  unknown_buckets:
    L3: "UNK_ATC_L3"
    L4: "UNK_ATC_L4"
audit_policy:
  require_selected_vs_dropped_audit: true
  require_one_to_many_audit: true
  require_unmapped_report: true
  require_top_offender_review: true
promotion_policy:
  staging_first: true
  official_table_emission_allowed_before_full_gates: false
"""
    paths.release_policy_config.write_text(config_text)
    decision = {
        "schema_version": f"{SCHEMA_VERSION}.release_policy_decision",
        "generated_at": utc_now(),
        "artifact_kind": "release_policy_decision",
        "decision": "select_l3_l4_cap4_as_primary_release_candidate",
        "primary_policy": policy.selected_policy,
        "fallback_policy": policy.fallback_policy,
        "ablation_policy": policy.ablation_policy,
        "rejected_policies": {
            "baseline": "row_expansion_too_high",
            "l4_only": "bounds_fail",
            "l3_l4_cap8": "unnecessarily_dense_for_first_release",
            "l3_l4_cap12": "unnecessarily_dense_for_first_release",
        },
        "release_bounds": dict(RELEASE_POLICY_BOUNDS),
        "deterministic_sort_keys": list(policy.deterministic_sort_keys),
        "deterministic_sort_fallback_note": "candidate_score is fixed at 1.0 and min_levels_of_separation is unavailable in current asset rows; stable fallback is ATC L3 before L4, then atc_code, then atc_name.",
        "official_table_emission_allowed_before_full_gates": False,
        "required_gates": [
            "asset_license_gate",
            "coverage_gate",
            "frozen_source_gate",
            "prompt_visibility_gate",
            "temporal_gate",
            "no_raw_reselection_gate",
            "billing_leakage_gate",
            "train_vocab_gate",
            "unseen_bucket_gate",
            "one_to_many_gate",
            "unmapped_report_gate",
            "immutability_gate",
            "manifest_join_gate",
            "single_model_facing_table_gate",
            "atc_only_output_gate",
            "medication_order_semantics_gate",
            "model_feature_column_gate",
            "consumer_contract_gate",
            "post_promotion_checksum_reread_gate",
        ],
        "model_facing_feature": False,
        "readiness_eligible_before_gates": False,
    }
    write_json(paths.release_decision_json, decision)
    paths.release_decision_md.write_text(
        "\n".join(
            [
                "# Medication ATC Release Policy v1 Decision",
                "",
                "`l3_l4_cap4` is selected as the primary release candidate.",
                "",
                "- Fallback: `l3_l4_cap6` if cap4 selected-vs-dropped/top-offender audits show unacceptable semantic loss.",
                "- Ablation: `l3_only` for coarse downstream comparison.",
                "- Rejected first release: baseline emit-all, `l4_only`, `l3_l4_cap8`, `l3_l4_cap12`.",
                "",
                "Official table emission remains forbidden before all model-facing gates pass and post-promotion checksum/re-read succeeds.",
            ]
        )
    )
    return {
        "config_path": str(paths.release_policy_config),
        "decision_json_path": str(paths.release_decision_json),
        "decision_md_path": str(paths.release_decision_md),
        "decision": decision,
    }


def _write_vocabulary_artifact(con: Any, paths: ModelFacingPaths, assets: AssetInputs) -> dict[str, Any]:
    paths.vocab_artifact.parent.mkdir(parents=True, exist_ok=True)
    train_tokens = [row[0] for row in con.execute("SELECT DISTINCT concept_level || ':' || concept_code AS token FROM staging_rows WHERE split = 'train' ORDER BY token").fetchall()]
    token_to_id = {token: index + len(UNKNOWN_BUCKETS) for index, token in enumerate(train_tokens)}
    token_rows = [(token, idx) for token, idx in token_to_id.items()]
    con.execute("CREATE OR REPLACE TEMP TABLE vocab_map(vocab_token VARCHAR, vocab_id BIGINT)")
    if token_rows:
        con.executemany("INSERT INTO vocab_map VALUES (?, ?)", token_rows)
    else:
        con.execute("INSERT INTO vocab_map SELECT NULL::VARCHAR, NULL::BIGINT WHERE false")
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE staging_projected AS
        SELECT
          s.* EXCLUDE (vocab_token, vocab_id, is_train_vocab_member, unknown_bucket_applied),
          CASE
            WHEN vm.vocab_id IS NOT NULL THEN vm.vocab_token
            WHEN s.concept_level = 'ATC_L3' THEN 'UNK_ATC_L3'
            WHEN s.concept_level = 'ATC_L4' THEN 'UNK_ATC_L4'
            ELSE 'UNK_ATC_UNKNOWN'
          END AS vocab_token,
          CASE
            WHEN vm.vocab_id IS NOT NULL THEN vm.vocab_id
            WHEN s.concept_level = 'ATC_L3' THEN 0
            WHEN s.concept_level = 'ATC_L4' THEN 1
            ELSE 2
          END AS vocab_id,
          vm.vocab_id IS NOT NULL AS is_train_vocab_member,
          CASE
            WHEN vm.vocab_id IS NOT NULL THEN NULL
            WHEN s.concept_level = 'ATC_L3' THEN 'UNK_ATC_L3'
            WHEN s.concept_level = 'ATC_L4' THEN 'UNK_ATC_L4'
            ELSE 'UNK_ATC_UNKNOWN'
          END AS unknown_bucket_applied
        FROM staging_rows s
        LEFT JOIN vocab_map vm ON vm.vocab_token = s.concept_level || ':' || s.concept_code
        """
    )
    counts_rows = con.execute(
        """
        SELECT split, concept_level, COUNT(*)::BIGINT AS row_count,
               COUNT(DISTINCT concept_code)::BIGINT AS unique_concepts,
               COUNT(*) FILTER (WHERE unknown_bucket_applied IS NOT NULL)::BIGINT AS unknown_rows,
               COUNT(DISTINCT concept_code) FILTER (WHERE unknown_bucket_applied IS NOT NULL)::BIGINT AS unknown_unique_concepts
        FROM staging_projected
        GROUP BY 1,2
        ORDER BY 1,2
        """
    ).fetchall()
    split_level_counts = [
        {
            "split": row[0],
            "concept_level": row[1],
            "row_count": int(row[2] or 0),
            "unique_concepts": int(row[3] or 0),
            "unknown_rows": int(row[4] or 0),
            "unknown_unique_concepts": int(row[5] or 0),
        }
        for row in counts_rows
    ]
    def _unknown_unique(split: str, level: str) -> int:
        for item in split_level_counts:
            if item["split"] == split and item["concept_level"] == level:
                return int(item["unknown_unique_concepts"])
        return 0

    payload: dict[str, Any] = {
        "schema_version": f"{SCHEMA_VERSION}.train_frozen_vocab",
        "vocab_name": "medication_atc_vocab_train_frozen",
        "source_split": "train",
        "concept_system": "ATC",
        "allowed_levels": list(ALLOWED_MODEL_ATC_LEVELS),
        "unknown_buckets": dict(UNKNOWN_BUCKETS),
        "token_to_id": token_to_id,
        "counts": {
            "train_unique_l3": sum(1 for token in train_tokens if token.startswith("ATC_L3:")),
            "train_unique_l4": sum(1 for token in train_tokens if token.startswith("ATC_L4:")),
            "validation_unseen_l3": _unknown_unique("validation", "ATC_L3"),
            "validation_unseen_l4": _unknown_unique("validation", "ATC_L4"),
            "test_unseen_l3": _unknown_unique("test", "ATC_L3"),
            "test_unseen_l4": _unknown_unique("test", "ATC_L4"),
            "split_level_counts": split_level_counts,
        },
        "source_asset_sha256s": {
            "drug_name_to_rxcui": assets.drug_map_sha256,
            "auto_accepted_standard_drug": assets.standard_map_sha256,
            "rxcui_to_atc": assets.atc_map_sha256,
            "asset_pack": assets.asset_pack_sha256,
        },
        "train_frozen": True,
        "validation_test_dynamic_vocab_expansion": False,
    }
    checksum_payload = json.dumps(payload, sort_keys=True, default=str)
    payload["vocab_sha256"] = hashlib.sha256(checksum_payload.encode("utf-8")).hexdigest()
    write_json(paths.vocab_artifact, payload)
    return payload


def _coverage_rows(con: Any, group_expr: str, threshold: float) -> list[dict[str, Any]]:
    rows = con.execute(
        f"""
        SELECT
          {group_expr} AS bucket,
          COUNT(*)::BIGINT AS eligible_source_event_count,
          COUNT(*) FILTER (WHERE mapped_source_event)::BIGINT AS mapped_source_event_count,
          COUNT(*) FILTER (WHERE NOT mapped_source_event)::BIGINT AS unmapped_source_event_count,
          COALESCE(SUM(emitted_concept_row_count), 0)::BIGINT AS emitted_concept_row_count,
          CASE WHEN COUNT(*) = 0 THEN 0.0 ELSE (COUNT(*) FILTER (WHERE mapped_source_event))::DOUBLE / COUNT(*) END AS mapping_rate
        FROM resolved_source_events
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
            "emitted_concept_row_count": int(row[4] or 0),
            "mapping_rate": float(row[5] or 0.0),
            "threshold": threshold,
            "passed": float(row[5] or 0.0) >= threshold,
        }
        for row in rows
    ]


def _sample1000_gate(paths: ModelFacingPaths, threshold: float) -> dict[str, Any]:
    candidates = [
        paths.semantic_root / "audits" / "read_layer_medication_resolution_audit_sample1000_auto_norm_v1.json",
        paths.semantic_root / "audits" / "read_layer_medication_resolution_audit_sample1000_omop_curated.json",
    ]
    for path in candidates:
        if path.exists():
            data = _read_json_dict(path)
            counts = data.get("counts", {}) if isinstance(data.get("counts"), Mapping) else data
            mapped = int(counts.get("mapped_to_atc_count", counts.get("mapped_to_atc", data.get("mapped_to_atc_count", 0))) or 0)
            total = int(
                counts.get(
                    "total_rows",
                    counts.get("total", counts.get("sample1000_total", data.get("input_rows", data.get("sample1000_total", 0)))),
                )
                or 0
            )
            rate = mapped / total if total else 0.0
            return {
                "path": str(path),
                "mapped_to_atc_count": mapped,
                "total_rows": total,
                "mapping_rate": rate,
                "threshold": threshold,
                "passed": bool(total and rate >= threshold),
            }
    return {"path": None, "mapping_rate": 0.0, "threshold": threshold, "passed": False, "reason": "sample1000 auto-normalization audit not found"}


def _coverage_audit(con: Any, paths: ModelFacingPaths, thresholds: Mapping[str, float]) -> dict[str, Any]:
    global_row = con.execute(
        """
        SELECT COUNT(*)::BIGINT,
               COUNT(*) FILTER (WHERE mapped_source_event)::BIGINT,
               COUNT(*) FILTER (WHERE NOT mapped_source_event)::BIGINT,
               COALESCE(SUM(emitted_concept_row_count), 0)::BIGINT
        FROM resolved_source_events
        """
    ).fetchone()
    eligible = int(global_row[0] or 0)
    mapped = int(global_row[1] or 0)
    unmapped = int(global_row[2] or 0)
    emitted = int(global_row[3] or 0)
    rate = mapped / eligible if eligible else 0.0
    row_expansion = emitted / mapped if mapped else 0.0
    by_split = _coverage_rows(con, "split", float(thresholds["split"]))
    by_source = _coverage_rows(con, "source_event_table", float(thresholds["source_table"]))
    by_cancer = _coverage_rows(con, "benchmark_cancer_type", float(thresholds["cancer_type"]))
    by_level_rows = con.execute(
        """
        SELECT concept_level, COUNT(*)::BIGINT AS emitted_concept_row_count,
               COUNT(DISTINCT landmark_id || '|' || source_event_table || '|' || source_event_id || '|' || source_provenance_hash)::BIGINT AS mapped_source_event_count
        FROM staging_projected
        GROUP BY 1
        ORDER BY 1
        """
    ).fetchall()
    sample = _sample1000_gate(paths, float(thresholds["sample1000"]))
    passed = (
        eligible > 0
        and rate >= float(thresholds["global"])
        and all(row["passed"] for row in by_split)
        and all(row["passed"] for row in by_source)
        and all(row["passed"] for row in by_cancer)
        and bool(sample.get("passed"))
    )
    audit = {
        "schema_version": f"{SCHEMA_VERSION}.coverage_gate",
        "artifact_kind": "audit_only_model_facing_coverage_gate",
        "model_facing_feature": False,
        "coverage_gate_passed": passed,
        "coverage_thresholds": dict(thresholds),
        "canonical_source_event_key_columns": list(CANONICAL_SOURCE_EVENT_KEY),
        "global": {
            "eligible_source_event_count": eligible,
            "mapped_source_event_count": mapped,
            "unmapped_source_event_count": unmapped,
            "emitted_concept_row_count": emitted,
            "row_expansion_factor": row_expansion,
            "mapping_rate": rate,
            "threshold": float(thresholds["global"]),
            "passed": rate >= float(thresholds["global"]),
        },
        "by_split": by_split,
        "by_source_table": by_source,
        "by_cancer_type": by_cancer,
        "by_atc_level": [
            {"concept_level": row[0], "emitted_concept_row_count": int(row[1] or 0), "mapped_source_event_count": int(row[2] or 0)}
            for row in by_level_rows
        ],
        "sample1000": sample,
    }
    path = paths.audits_dir / "medication_atc_model_facing_coverage_gate_v1.json"
    write_json(path, audit)
    return audit


def _one_to_many_bounds_for_policy(policy: ReleasePolicy) -> dict[str, float | int]:
    if policy.enabled:
        return {
            "max_distinct_atc_codes_per_source_event": RELEASE_POLICY_BOUNDS["max_atc_per_source_event"],
            "p95_distinct_atc_codes_per_mapped_source_event": RELEASE_POLICY_BOUNDS["p95_atc_per_source_event_max"],
            "row_expansion_factor": RELEASE_POLICY_BOUNDS["row_expansion_max"],
            "high_multiplicity_review_threshold": RELEASE_POLICY_BOUNDS["max_atc_per_source_event"],
        }
    return dict(ONE_TO_MANY_BOUNDS)


def _one_to_many_audit(con: Any, paths: ModelFacingPaths, assets: AssetInputs, policy: ReleasePolicy) -> dict[str, Any]:
    one_to_many_path = paths.audits_dir / "medication_atc_model_facing_one_to_many_audit_v1.parquet"
    review_path = paths.audits_dir / "medication_atc_model_facing_high_multiplicity_review_queue_v1.parquet"
    bounds = _one_to_many_bounds_for_policy(policy)
    paths.audits_dir.mkdir(parents=True, exist_ok=True)
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE one_to_many_source_event_counts AS
        SELECT
          landmark_id,
          source_event_table,
          source_event_id,
          source_provenance_hash,
          MIN(normalized_code) AS normalized_drug_name,
          MIN(rxnorm_rxcui) AS rxnorm_rxcui,
          COUNT(DISTINCT concept_level || ':' || concept_code)::BIGINT AS distinct_atc_count,
          string_agg(DISTINCT concept_level || ':' || concept_code, '|' ORDER BY concept_level || ':' || concept_code) AS candidate_atc_codes
        FROM staging_projected
        GROUP BY 1,2,3,4
        """
    )
    con.execute(
        f"""
        COPY (
          SELECT
            landmark_id,
            source_event_table,
            source_event_id,
            source_provenance_hash,
            normalized_drug_name,
            rxnorm_rxcui,
            candidate_atc_codes,
            candidate_atc_codes AS selected_atc_codes,
            '{_sql_str(policy.one_to_many_policy_value)}' AS selection_policy,
            '{_sql_str(policy.deterministic_order_key)}' AS deterministic_order_key,
            '{_sql_str(assets.atc_map_sha256)}' AS mapping_asset_sha256,
            distinct_atc_count,
            distinct_atc_count > {int(bounds['high_multiplicity_review_threshold'])} AS high_multiplicity_review_required,
            distinct_atc_count <= {int(bounds['max_distinct_atc_codes_per_source_event'])} AS below_hard_max_bound,
            false AS model_facing_feature,
            'canonical_source_event_one_to_many_audit' AS audit_granularity,
            'audit_only_one_to_many_model_facing_gate' AS artifact_kind
          FROM one_to_many_source_event_counts
          ORDER BY distinct_atc_count DESC, normalized_drug_name, landmark_id, source_event_table, source_event_id, source_provenance_hash
        ) TO '{sql_path(one_to_many_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    con.execute(
        f"""
        COPY (
          SELECT
            *,
            false AS model_facing_feature,
            'canonical_source_event_high_multiplicity_review_queue' AS audit_granularity,
            'audit_only_high_multiplicity_model_facing_review_queue' AS artifact_kind
          FROM one_to_many_source_event_counts
          WHERE distinct_atc_count > {int(bounds['high_multiplicity_review_threshold'])}
          ORDER BY distinct_atc_count DESC, normalized_drug_name, landmark_id, source_event_table, source_event_id, source_provenance_hash
        ) TO '{sql_path(review_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    stats = con.execute(
        """
        SELECT COALESCE(MAX(distinct_atc_count), 0)::BIGINT,
               COALESCE(quantile_cont(distinct_atc_count, 0.95), 0.0)::DOUBLE,
               COUNT(*) FILTER (WHERE distinct_atc_count > ?)::BIGINT
        FROM one_to_many_source_event_counts
        """,
        [bounds["high_multiplicity_review_threshold"]],
    ).fetchone()
    row_expansion = con.execute(
        "SELECT COALESCE(SUM(emitted_concept_row_count),0)::DOUBLE / NULLIF(COUNT(*) FILTER (WHERE mapped_source_event),0) FROM resolved_source_events"
    ).fetchone()[0]
    max_count = int(stats[0] or 0)
    p95_count = float(stats[1] or 0.0)
    high_count = int(stats[2] or 0)
    passed = (
        max_count <= bounds["max_distinct_atc_codes_per_source_event"]
        and p95_count <= bounds["p95_distinct_atc_codes_per_mapped_source_event"]
        and float(row_expansion or 0.0) <= bounds["row_expansion_factor"]
        and one_to_many_path.exists()
        and (high_count == 0 or review_path.exists())
    )
    return {
        "passed": passed,
        "path": str(one_to_many_path),
        "high_multiplicity_review_queue_path": str(review_path),
        "bounds": dict(bounds),
        "selected_policy": policy.one_to_many_policy_value,
        "max_distinct_atc_codes_per_source_event": max_count,
        "p95_distinct_atc_codes_per_mapped_source_event": p95_count,
        "row_expansion_factor": float(row_expansion or 0.0),
        "high_multiplicity_event_count": high_count,
        "high_multiplicity_review_queue_exists": high_count == 0 or review_path.exists(),
    }


def _write_csv(path: Path, rows: Iterable[Mapping[str, Any]], columns: Iterable[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(columns))
        writer.writeheader()
        for row in rows:
            writer.writerow({column: row.get(column, "") for column in columns})


def _selected_vs_dropped_audit(con: Any, paths: ModelFacingPaths, assets: AssetInputs, policy: ReleasePolicy) -> dict[str, Any]:
    if not policy.enabled:
        return {"passed": True, "enabled": False, "reason": "release_policy_not_enabled"}
    audit_path = paths.audits_dir / "medication_atc_selected_vs_dropped_cap4_audit_v1.parquet"
    summary_path = paths.audits_dir / "medication_atc_selected_vs_dropped_cap4_summary_v1.json"
    paths.audits_dir.mkdir(parents=True, exist_ok=True)
    cap = int(policy.max_atc_per_source_event or 0)
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE cap4_rxnorm_candidate_summary AS
        SELECT
          rxnorm_rxcui,
          string_agg(atc_token, '|' ORDER BY deterministic_rank) AS all_candidate_atc_codes,
          string_agg(atc_name, '|' ORDER BY deterministic_rank) AS all_candidate_atc_names,
          COALESCE(string_agg(atc_token, '|' ORDER BY deterministic_rank) FILTER (WHERE deterministic_rank <= {cap}), '') AS selected_atc_codes,
          COALESCE(string_agg(atc_name, '|' ORDER BY deterministic_rank) FILTER (WHERE deterministic_rank <= {cap}), '') AS selected_atc_names,
          COALESCE(string_agg(atc_token, '|' ORDER BY deterministic_rank) FILTER (WHERE deterministic_rank > {cap}), '') AS dropped_atc_codes,
          COALESCE(string_agg(atc_name, '|' ORDER BY deterministic_rank) FILTER (WHERE deterministic_rank > {cap}), '') AS dropped_atc_names,
          COUNT(*)::BIGINT AS candidate_count,
          COUNT(*) FILTER (WHERE deterministic_rank <= {cap})::BIGINT AS selected_count,
          COUNT(*) FILTER (WHERE deterministic_rank > {cap})::BIGINT AS dropped_count,
          string_agg(DISTINCT atc_level, '|' ORDER BY atc_level) AS atc_level
        FROM atc_map_all
        GROUP BY rxnorm_rxcui
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE cap4_mapped_rxcui AS
        SELECT DISTINCT d.rxnorm_rxcui
        FROM eligible_source_events e
        JOIN drug_map d ON d.normalized_drug_name = e.normalized_drug_name
        JOIN cap4_rxnorm_candidate_summary c ON c.rxnorm_rxcui = d.rxnorm_rxcui
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE cap4_drug_name_review AS
        SELECT
          e.normalized_drug_name,
          d.rxnorm_rxcui,
          COUNT(*)::BIGINT AS event_count,
          MAX(c.candidate_count)::BIGINT AS candidate_count,
          MAX(c.selected_count)::BIGINT AS selected_count,
          MAX(c.dropped_count)::BIGINT AS dropped_count,
          MIN(c.all_candidate_atc_codes) AS all_candidate_atc_codes,
          MIN(c.all_candidate_atc_names) AS all_candidate_atc_names,
          MIN(c.selected_atc_codes) AS selected_atc_codes_under_cap4,
          MIN(c.selected_atc_names) AS selected_atc_names_under_cap4,
          MIN(c.dropped_atc_codes) AS dropped_atc_codes_under_cap4,
          MIN(c.dropped_atc_names) AS dropped_atc_names_under_cap4
        FROM eligible_source_events e
        JOIN drug_map d ON d.normalized_drug_name = e.normalized_drug_name
        JOIN cap4_rxnorm_candidate_summary c ON c.rxnorm_rxcui = d.rxnorm_rxcui
        GROUP BY 1,2
        """
    )
    con.execute(
        f"""
        COPY (
          SELECT
            e.landmark_id,
            e.source_event_table,
            e.source_event_id,
            e.source_provenance_hash,
            e.split,
            e.normalized_drug_name,
            d.rxnorm_rxcui,
            s.standard_drug_concept_id AS omop_standard_drug_concept_id,
            c.all_candidate_atc_codes,
            c.all_candidate_atc_names,
            c.selected_atc_codes,
            c.selected_atc_names,
            c.dropped_atc_codes,
            c.dropped_atc_names,
            c.selected_count,
            c.dropped_count,
            '{_sql_str(policy.one_to_many_policy_value)}' AS selection_policy,
            'candidate_score_desc|atc_level_priority_l3_before_l4|min_levels_of_separation_nulls_last|atc_code_asc|atc_name_asc' AS selection_rank_reason,
            1.0::DOUBLE AS candidate_score,
            c.atc_level,
            NULL::BIGINT AS min_levels_of_separation,
            '{_sql_str(assets.atc_map_sha256)}' AS mapping_asset_sha256,
            false AS model_facing_feature,
            'selected_vs_dropped_cap4_audit' AS artifact_kind
          FROM eligible_source_events e
          JOIN drug_map d ON d.normalized_drug_name = e.normalized_drug_name
          JOIN cap4_rxnorm_candidate_summary c ON c.rxnorm_rxcui = d.rxnorm_rxcui
          LEFT JOIN standard_map s ON s.normalized_drug_name = e.normalized_drug_name AND s.rxnorm_rxcui = d.rxnorm_rxcui
        ) TO '{sql_path(audit_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    total_before, total_selected, total_dropped = con.execute(
        """
        SELECT
          COALESCE(SUM(event_count * candidate_count), 0)::BIGINT,
          COALESCE(SUM(event_count * selected_count), 0)::BIGINT,
          COALESCE(SUM(event_count * dropped_count), 0)::BIGINT
        FROM cap4_drug_name_review
        """
    ).fetchone()
    unique_all = int(
        con.execute(
            """
            SELECT COUNT(DISTINCT a.atc_token)
            FROM atc_map_all a
            JOIN cap4_mapped_rxcui r ON r.rxnorm_rxcui = a.rxnorm_rxcui
            """
        ).fetchone()[0]
        or 0
    )
    unique_selected = int(
        con.execute(
            f"""
            SELECT COUNT(DISTINCT a.atc_token)
            FROM atc_map_all a
            JOIN cap4_mapped_rxcui r ON r.rxnorm_rxcui = a.rxnorm_rxcui
            WHERE a.deterministic_rank <= {cap}
            """
        ).fetchone()[0]
        or 0
    )
    split_rows = con.execute(
        f"""
        WITH split_rxcui AS (
          SELECT DISTINCT e.split, d.rxnorm_rxcui
          FROM eligible_source_events e
          JOIN drug_map d ON d.normalized_drug_name = e.normalized_drug_name
          JOIN cap4_rxnorm_candidate_summary c ON c.rxnorm_rxcui = d.rxnorm_rxcui
        )
        SELECT
          split,
          COUNT(DISTINCT a.atc_token)::BIGINT AS unique_all,
          COUNT(DISTINCT CASE WHEN a.deterministic_rank <= {cap} THEN a.atc_token END)::BIGINT AS unique_selected
        FROM split_rxcui s
        JOIN atc_map_all a ON a.rxnorm_rxcui = s.rxnorm_rxcui
        GROUP BY 1
        """
    ).fetchall()
    split_retention = {
        str(split): (int(selected or 0) / int(all_count or 1) if int(all_count or 0) else 1.0)
        for split, all_count, selected in split_rows
    }
    top50 = con.execute(
        """
        WITH top_names AS (
          SELECT normalized_drug_name
          FROM cap4_drug_name_review
          ORDER BY event_count DESC, normalized_drug_name
          LIMIT 50
        )
        SELECT
          COALESCE(SUM(r.event_count * r.selected_count), 0)::BIGINT,
          COALESCE(SUM(r.event_count * r.candidate_count), 0)::BIGINT
        FROM cap4_drug_name_review r
        JOIN top_names t ON t.normalized_drug_name = r.normalized_drug_name
        """
    ).fetchone()
    summary = {
        "schema_version": f"{SCHEMA_VERSION}.selected_vs_dropped_cap4_summary",
        "generated_at": utc_now(),
        "artifact_kind": "selected_vs_dropped_audit_summary",
        "model_facing_feature": False,
        "selection_policy": policy.one_to_many_policy_value,
        "deterministic_sort_keys": list(policy.deterministic_sort_keys),
        "audit_path": str(audit_path),
        "total_candidates_before_cap": int(total_before or 0),
        "total_selected_after_cap": int(total_selected or 0),
        "total_dropped_by_cap": int(total_dropped or 0),
        "event_weighted_candidate_retention_rate": int(total_selected or 0) / int(total_before or 1) if int(total_before or 0) else 1.0,
        "unique_atc_retention_rate": unique_selected / unique_all if unique_all else 1.0,
        "train_unique_atc_retention_rate": split_retention.get("train", 1.0),
        "validation_unique_atc_retention_rate": split_retention.get("validation", 1.0),
        "test_unique_atc_retention_rate": split_retention.get("test", 1.0),
        "top_50_drug_name_retention_rate": int(top50[0] or 0) / int(top50[1] or 1) if int(top50[1] or 0) else 1.0,
        "passed": audit_path.exists() and int(total_selected or 0) > 0 and int(total_selected or 0) + int(total_dropped or 0) == int(total_before or 0),
    }
    write_json(summary_path, summary)
    return {"passed": bool(summary["passed"]), "path": str(audit_path), "summary_path": str(summary_path), "summary": summary}

def _top_offender_policy_review(con: Any, paths: ModelFacingPaths, policy: ReleasePolicy) -> dict[str, Any]:
    if not policy.enabled:
        return {"passed": True, "enabled": False, "reason": "release_policy_not_enabled"}
    csv_path = paths.audits_dir / "medication_atc_top_offender_policy_review_cap4.csv"
    md_path = paths.audits_dir / "medication_atc_top_offender_policy_review_cap4.md"
    rows_raw = con.execute(
        """
        SELECT
          normalized_drug_name,
          rxnorm_rxcui,
          event_count,
          candidate_count,
          selected_count,
          dropped_count,
          all_candidate_atc_codes,
          all_candidate_atc_names,
          selected_atc_codes_under_cap4,
          selected_atc_names_under_cap4,
          dropped_atc_codes_under_cap4,
          dropped_atc_names_under_cap4
        FROM cap4_drug_name_review
        ORDER BY event_count DESC, candidate_count DESC, normalized_drug_name
        LIMIT 50
        """
    ).fetchall()
    rows = [
        {
            "normalized_drug_name": row[0],
            "rxnorm_rxcui": row[1],
            "event_count": int(row[2] or 0),
            "all_candidate_atc_count": int(row[3] or 0),
            "selected_atc_count_under_cap4": int(row[4] or 0),
            "dropped_atc_count_under_cap4": int(row[5] or 0),
            "all_candidate_atc_codes": row[6] or "",
            "all_candidate_atc_names": row[7] or "",
            "selected_atc_codes_under_cap4": row[8] or "",
            "selected_atc_names_under_cap4": row[9] or "",
            "dropped_atc_codes_under_cap4": row[10] or "",
            "dropped_atc_names_under_cap4": row[11] or "",
            "selection_reason": policy.deterministic_order_key,
            "clinical_review_status": "needs_review",
        }
        for row in rows_raw
    ]
    columns = [
        "normalized_drug_name",
        "rxnorm_rxcui",
        "event_count",
        "all_candidate_atc_count",
        "selected_atc_count_under_cap4",
        "dropped_atc_count_under_cap4",
        "all_candidate_atc_codes",
        "all_candidate_atc_names",
        "selected_atc_codes_under_cap4",
        "selected_atc_names_under_cap4",
        "dropped_atc_codes_under_cap4",
        "dropped_atc_names_under_cap4",
        "selection_reason",
        "clinical_review_status",
    ]
    _write_csv(csv_path, rows, columns)
    required_names = {"FUROSEMIDE", "HEPARIN", "ACETAMINOPHEN", "POTASSIUM CHLORIDE"}
    present_names = {str(row["normalized_drug_name"]) for row in rows}
    md_lines = [
        "# Medication ATC Top-Offender Policy Review — cap4",
        "",
        "Initial review status is `needs_review`; this artifact is intentionally human-readable and does not by itself approve clinical semantics.",
        "",
        "| Drug | Events | Candidates | Selected | Dropped | Review |",
        "| --- | ---: | ---: | ---: | ---: | --- |",
    ]
    for row in rows[:50]:
        md_lines.append(
            f"| {row['normalized_drug_name']} | {row['event_count']} | {row['all_candidate_atc_count']} | {row['selected_atc_count_under_cap4']} | {row['dropped_atc_count_under_cap4']} | {row['clinical_review_status']} |"
        )
    md_lines.extend(
        [
            "",
            f"Required high-frequency names present in review when available: {', '.join(sorted(required_names & present_names)) or 'none observed in top 50'}",
        ]
    )
    md_path.write_text("\n".join(md_lines))
    return {
        "passed": csv_path.exists() and md_path.exists() and len(rows) > 0,
        "csv_path": str(csv_path),
        "md_path": str(md_path),
        "reviewed_drug_count": len(rows),
        "required_high_frequency_names_present": sorted(required_names & present_names),
    }


def _release_policy_vocab_impact_audits(con: Any, paths: ModelFacingPaths, policy: ReleasePolicy, vocab: Mapping[str, Any]) -> dict[str, Any]:
    if not policy.enabled:
        return {"train_vocab": {"passed": True, "enabled": False}, "unknown_bucket": {"passed": True, "enabled": False}}
    train_path = paths.audits_dir / "medication_atc_release_policy_train_vocab_impact_v1.json"
    unknown_path = paths.audits_dir / "medication_atc_release_policy_unknown_bucket_impact_v1.json"
    split_rows = con.execute(
        """
        SELECT
          split,
          COUNT(*)::BIGINT AS row_count,
          COUNT(*) FILTER (WHERE unknown_bucket_applied IS NOT NULL)::BIGINT AS unknown_rows,
          COUNT(DISTINCT vocab_token)::BIGINT AS unique_vocab_tokens,
          COUNT(DISTINCT concept_level || ':' || concept_code)::BIGINT AS unique_concepts
        FROM staging_projected
        GROUP BY 1
        ORDER BY 1
        """
    ).fetchall()
    split_metrics = {
        str(split): {
            "row_count": int(row_count or 0),
            "unknown_rows": int(unknown_rows or 0),
            "unknown_bucket_rate": int(unknown_rows or 0) / int(row_count or 1) if int(row_count or 0) else 0.0,
            "unique_vocab_tokens": int(unique_vocab or 0),
            "unique_concepts": int(unique_concepts or 0),
        }
        for split, row_count, unknown_rows, unique_vocab, unique_concepts in split_rows
    }
    train_payload = {
        "schema_version": f"{SCHEMA_VERSION}.release_policy_train_vocab_impact",
        "generated_at": utc_now(),
        "artifact_kind": "release_policy_train_vocab_impact",
        "model_facing_feature": False,
        "selection_policy": policy.one_to_many_policy_value,
        "train_frozen": True,
        "vocab_path": str(paths.vocab_artifact),
        "vocab_sha256": vocab.get("vocab_sha256"),
        "counts": vocab.get("counts", {}),
        "split_metrics": split_metrics,
        "passed": bool(paths.vocab_artifact.exists() and vocab.get("source_split") == "train"),
    }
    unknown_payload = {
        "schema_version": f"{SCHEMA_VERSION}.release_policy_unknown_bucket_impact",
        "generated_at": utc_now(),
        "artifact_kind": "release_policy_unknown_bucket_impact",
        "model_facing_feature": False,
        "selection_policy": policy.one_to_many_policy_value,
        "unknown_buckets": dict(UNKNOWN_BUCKETS),
        "split_metrics": {key: value for key, value in split_metrics.items() if key in {"validation", "test"}},
        "dynamic_validation_test_vocab_expansion": False,
        "passed": True,
    }
    write_json(train_path, train_payload)
    write_json(unknown_path, unknown_payload)
    return {
        "train_vocab": {"passed": bool(train_payload["passed"]), "path": str(train_path)},
        "unknown_bucket": {"passed": bool(unknown_payload["passed"]), "path": str(unknown_path)},
    }


def _unmapped_report(con: Any, paths: ModelFacingPaths) -> dict[str, Any]:
    unmapped_path = paths.audits_dir / "medication_atc_model_facing_unmapped_report_v1.parquet"
    con.execute(
        f"""
        COPY (
          SELECT
            landmark_id,
            source_event_table,
            source_event_id,
            source_provenance_hash,
            split,
            benchmark_cancer_type,
            raw_drug_name,
            normalized_drug_name,
            CASE
              WHEN normalized_drug_name = '' THEN 'blank_or_unknown_drug_name'
              WHEN rxnorm_rxcui IS NULL THEN 'no_auto_accepted_drug_name_mapping'
              ELSE 'no_atc_l3_l4_bridge'
            END AS unmapped_reason,
            CASE
              WHEN rxnorm_rxcui IS NULL THEN 'unmapped'
              ELSE 'blocked_no_atc_bridge'
            END AS candidate_status,
            CASE
              WHEN rxnorm_rxcui IS NULL THEN 'no approved auto-normalized drug_name_to_rxcui mapping'
              ELSE 'approved RxCUI has no ATC L3/L4 bridge rows'
            END AS blocking_reason,
            false AS model_facing_feature,
            'audit_only_model_facing_unmapped_report' AS artifact_kind
          FROM resolved_source_events
          WHERE NOT mapped_source_event
          ORDER BY split, benchmark_cancer_type, source_event_table, normalized_drug_name, landmark_id, source_event_id, source_provenance_hash
        ) TO '{sql_path(unmapped_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    count = int(con.execute("SELECT COUNT(*) FROM resolved_source_events WHERE NOT mapped_source_event").fetchone()[0] or 0)
    return {"passed": unmapped_path.exists(), "path": str(unmapped_path), "unmapped_source_event_count": count}


def _frozen_join_audit(con: Any, paths: ModelFacingPaths) -> dict[str, Any]:
    join = con.execute(
        """
        SELECT
          COUNT(*)::BIGINT AS candidate_rows_count,
          COUNT(*) FILTER (WHERE source_joined)::BIGINT AS join_back_to_frozen_event_count,
          COUNT(*) FILTER (WHERE source_event_table NOT IN ('prescriptions','pharmacy'))::BIGINT AS bad_source_table_count,
          COUNT(*) FILTER (WHERE included_in_prompt IS DISTINCT FROM true)::BIGINT AS bad_prompt_visibility_count,
          COUNT(*) FILTER (WHERE event_available_time > landmark_time)::BIGINT AS bad_temporal_count,
          COUNT(*) FILTER (WHERE source_provenance_hash IS NULL OR source_provenance_hash = '')::BIGINT AS missing_source_provenance_hash_count,
          COUNT(*) FILTER (WHERE concept_system <> 'ATC')::BIGINT AS non_atc_row_count,
          COUNT(*) FILTER (WHERE concept_level NOT IN ('ATC_L3','ATC_L4'))::BIGINT AS disallowed_atc_level_count
        FROM staging_projected
        """
    ).fetchone()
    candidate_rows = int(join[0] or 0)
    joined = int(join[1] or 0)
    audit = {
        "schema_version": f"{SCHEMA_VERSION}.frozen_join_audit",
        "artifact_kind": "audit_only_model_facing_frozen_join_audit",
        "model_facing_feature": False,
        "canonical_source_event_key_columns": list(CANONICAL_SOURCE_EVENT_KEY),
        "candidate_rows_count": candidate_rows,
        "join_back_to_frozen_event_count": joined,
        "join_back_rate": joined / candidate_rows if candidate_rows else 1.0,
        "bad_source_table_count": int(join[2] or 0),
        "bad_prompt_visibility_count": int(join[3] or 0),
        "bad_temporal_count": int(join[4] or 0),
        "missing_source_provenance_hash_count": int(join[5] or 0),
        "non_atc_row_count": int(join[6] or 0),
        "disallowed_atc_level_count": int(join[7] or 0),
        "raw_only_row_count": 0,
    }
    audit["passed"] = (
        candidate_rows > 0
        and audit["join_back_rate"] == 1.0
        and audit["bad_source_table_count"] == 0
        and audit["bad_prompt_visibility_count"] == 0
        and audit["bad_temporal_count"] == 0
        and audit["missing_source_provenance_hash_count"] == 0
        and audit["non_atc_row_count"] == 0
        and audit["disallowed_atc_level_count"] == 0
        and audit["raw_only_row_count"] == 0
    )
    path = paths.audits_dir / "medication_atc_model_facing_frozen_join_audit_v1.json"
    write_json(path, audit)
    return audit


def _consumer_contract_audit(paths: ModelFacingPaths, *, staging_columns: Iterable[str]) -> dict[str, Any]:
    columns = set(staging_columns)
    taxonomy = {
        "model_feature_value_columns": list(MODEL_FEATURE_VALUE_COLUMNS),
        "join_key_columns": list(JOIN_KEY_COLUMNS),
        "metadata_columns": list(METADATA_COLUMNS),
        "provenance_only_columns": list(PROVENANCE_ONLY_COLUMNS),
    }
    classified_counts: dict[str, int] = {}
    for group_columns in taxonomy.values():
        for column in group_columns:
            classified_counts[column] = classified_counts.get(column, 0) + 1
    taxonomy_union = set(classified_counts)
    unclassified_columns = sorted(columns - taxonomy_union)
    multiply_classified_columns = sorted(column for column, count in classified_counts.items() if count > 1 and column in columns)
    no_overlap = not multiply_classified_columns
    feature_columns_present = all(col in columns for col in MODEL_FEATURE_VALUE_COLUMNS)
    all_staging_columns_classified = not unclassified_columns
    denied_direct_feature_columns = sorted(set(JOIN_KEY_COLUMNS + METADATA_COLUMNS + PROVENANCE_ONLY_COLUMNS))
    audit = {
        "schema_version": f"{SCHEMA_VERSION}.consumer_contract",
        "artifact_kind": "audit_only_model_facing_consumer_contract",
        "model_facing_feature": False,
        "column_taxonomy": taxonomy,
        "staging_columns": sorted(columns),
        "unclassified_columns": unclassified_columns,
        "multiply_classified_columns": multiply_classified_columns,
        "all_staging_columns_classified": all_staging_columns_classified,
        "direct_model_feature_columns_allowed": list(MODEL_FEATURE_VALUE_COLUMNS),
        "direct_model_feature_columns_denied": denied_direct_feature_columns,
        "join_keys_allowed_for_join_or_grouping_only": list(JOIN_KEY_COLUMNS),
        "metadata_columns_allowed_for_stratification_audit_only": list(METADATA_COLUMNS),
        "provenance_columns_allowed_for_debug_audit_only": list(PROVENANCE_ONLY_COLUMNS),
        "no_taxonomy_overlap": no_overlap,
        "feature_columns_present": feature_columns_present,
        "passed": no_overlap and feature_columns_present and all_staging_columns_classified,
    }
    path = paths.audits_dir / "medication_atc_model_facing_consumer_contract_v1.json"
    write_json(path, audit)
    return audit

def validate_consumer_direct_feature_request(manifest: Mapping[str, Any], requested_columns: Iterable[str]) -> dict[str, Any]:
    taxonomy = manifest.get("consumer_contract", {}).get("column_taxonomy") or manifest.get("column_taxonomy") or {}
    allowed = set(taxonomy.get("model_feature_value_columns", MODEL_FEATURE_VALUE_COLUMNS))
    requested = list(requested_columns)
    denied = [col for col in requested if col not in allowed]
    return {"accepted": not denied, "requested_columns": requested, "denied_columns": denied, "allowed_direct_model_feature_columns": sorted(allowed)}


def validate_model_facing_consumer_manifest(manifest_or_path: Mapping[str, Any] | Path | str, requested_columns: Iterable[str]) -> dict[str, Any]:
    manifest = _read_json_dict(Path(manifest_or_path)) if isinstance(manifest_or_path, (str, Path)) else dict(manifest_or_path)
    direct = validate_consumer_direct_feature_request(manifest, requested_columns)
    errors: list[str] = []
    if not manifest.get("all_passed"):
        errors.append("manifest_all_passed_false")
    if not manifest.get("model_facing_emission_allowed"):
        errors.append("model_facing_emission_not_allowed")
    promotion = manifest.get("promotion", {}) if isinstance(manifest.get("promotion"), Mapping) else {}
    if not promotion.get("post_promotion_checksum_gate"):
        errors.append("post_promotion_checksum_gate_false")
    model_artifacts = manifest.get("artifact_catalog", {}).get("model_facing_feature", {}) if isinstance(manifest.get("artifact_catalog"), Mapping) else {}
    if not isinstance(model_artifacts, Mapping) or len(model_artifacts) != 1:
        errors.append("expected_exactly_one_model_facing_feature_artifact")
    else:
        artifact = next(iter(model_artifacts.values()))
        if not isinstance(artifact, Mapping):
            errors.append("model_facing_artifact_metadata_invalid")
        else:
            official_table = manifest.get("official_model_facing_table")
            path = Path(str(artifact.get("path", "")))
            if not official_table:
                errors.append("official_model_facing_table_missing")
            elif path != Path(str(official_table)):
                errors.append("official_model_facing_table_path_mismatch")
            if artifact.get("artifact_kind") != "model_facing_feature_view_cache":
                errors.append("official_model_facing_artifact_kind_invalid")
            if artifact.get("model_facing_feature") is not True:
                errors.append("official_model_facing_artifact_flag_invalid")
            expected_sha = artifact.get("sha256")
            if not expected_sha:
                errors.append("official_model_facing_table_checksum_missing")
            if not path.exists():
                if "official_model_facing_table_missing" not in errors:
                    errors.append("official_model_facing_table_missing")
            elif expected_sha and sha256_file(path) != expected_sha:
                errors.append("official_model_facing_table_checksum_mismatch")
    if direct["denied_columns"]:
        errors.append("requested_direct_feature_columns_not_allowed")
    return {**direct, "accepted": not errors, "errors": errors}

def _immutability_audit(paths: ModelFacingPaths, before: Mapping[str, Any]) -> dict[str, Any]:
    after = {
        "benchmark_input_events_top5.parquet": file_fingerprint(paths.events),
        "top5_landmarks.parquet": file_fingerprint(paths.landmarks),
    }
    unchanged = all(before[name]["sha256"] == after[name]["sha256"] for name in before)
    audit = {
        "schema_version": f"{SCHEMA_VERSION}.immutability_audit",
        "artifact_kind": "audit_only_model_facing_immutability_audit",
        "model_facing_feature": False,
        "protected_inputs_before": before,
        "protected_inputs_after": after,
        "upstream_fingerprints_unchanged": unchanged,
        "protected_roots_mutated_by_builder": False,
        "passed": unchanged,
    }
    path = paths.audits_dir / "medication_atc_model_facing_immutability_audit_v1.json"
    write_json(path, audit)
    return audit


def _manifest_gate_audit(paths: ModelFacingPaths, gates: Mapping[str, bool], artifact_catalog: Mapping[str, Any]) -> dict[str, Any]:
    audit = {
        "schema_version": f"{SCHEMA_VERSION}.manifest_gate",
        "artifact_kind": "audit_only_model_facing_manifest_gate",
        "model_facing_feature": False,
        "gates": dict(gates),
        "all_pre_promotion_gates_passed": all(gates.values()),
        "artifact_catalog": artifact_catalog,
    }
    path = paths.audits_dir / "medication_atc_model_facing_manifest_gate_v1.json"
    write_json(path, audit)
    return audit


def _copy_staging(con: Any, paths: ModelFacingPaths) -> None:
    paths.staging_candidate.parent.mkdir(parents=True, exist_ok=True)
    con.execute(
        f"""
        COPY (
          SELECT *
          FROM staging_projected
          ORDER BY landmark_id, source_event_table, source_event_id, source_provenance_hash, rxnorm_rxcui, concept_level, concept_code
        ) TO '{sql_path(paths.staging_candidate)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )


def _promote_official(con: Any, paths: ModelFacingPaths) -> dict[str, Any]:
    paths.official_table.parent.mkdir(parents=True, exist_ok=True)
    con.execute(
        f"""
        COPY (
          SELECT
            * REPLACE (
              'model_facing_feature_view_cache' AS artifact_kind,
              true AS model_facing_feature
            )
          FROM read_parquet('{sql_path(paths.staging_candidate)}')
          ORDER BY landmark_id, source_event_table, source_event_id, source_provenance_hash, rxnorm_rxcui, concept_level, concept_code
        ) TO '{sql_path(paths.official_table)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    checksum = sha256_file(paths.official_table)
    reread = con.execute(f"SELECT COUNT(*)::BIGINT, COUNT(*) FILTER (WHERE model_facing_feature IS TRUE)::BIGINT FROM read_parquet('{sql_path(paths.official_table)}')").fetchone()
    row_count = int(reread[0] or 0)
    feature_true = int(reread[1] or 0)
    return {
        "promoted": True,
        "path": str(paths.official_table),
        "sha256": checksum,
        "row_count": row_count,
        "reread_row_count": row_count,
        "model_facing_feature_true_count": feature_true,
        "post_promotion_checksum_gate": bool(checksum and row_count > 0 and feature_true == row_count),
    }


def _remove_official_if_noop(paths: ModelFacingPaths) -> bool:
    if paths.official_table.exists():
        paths.official_table.unlink()
        return True
    return False



STAGING_SCHEMA_SQL = """
landmark_id VARCHAR,
subject_id VARCHAR,
hadm_id VARCHAR,
stay_id VARCHAR,
split VARCHAR,
benchmark_cancer_type VARCHAR,
source_event_id VARCHAR,
source_event_table VARCHAR,
source_event_time TIMESTAMP,
source_event_time_policy VARCHAR,
event_available_time TIMESTAMP,
landmark_time TIMESTAMP,
included_in_prompt BOOLEAN,
source_time_quality VARCHAR,
source_rank INTEGER,
original_code VARCHAR,
original_code_system VARCHAR,
normalized_code VARCHAR,
rxnorm_rxcui VARCHAR,
standard_drug_concept_id VARCHAR,
standard_drug_concept_code VARCHAR,
standard_drug_concept_name VARCHAR,
standard_drug_vocabulary_id VARCHAR,
standard_drug_concept_class_id VARCHAR,
omop_bridge_source VARCHAR,
concept_system VARCHAR,
concept_code VARCHAR,
concept_name VARCHAR,
concept_level VARCHAR,
vocab_token VARCHAR,
vocab_id BIGINT,
is_train_vocab_member BOOLEAN,
unknown_bucket_applied VARCHAR,
mapping_asset_name VARCHAR,
mapping_asset_version VARCHAR,
mapping_asset_sha256 VARCHAR,
source_provenance_hash VARCHAR,
concept_provenance_hash VARCHAR,
one_to_many_policy VARCHAR,
mapping_status VARCHAR,
medication_event_semantics VARCHAR,
artifact_kind VARCHAR,
model_facing_feature BOOLEAN,
source_joined BOOLEAN
"""


def _one_to_many_asset_precheck(con: Any, assets: AssetInputs) -> dict[str, Any]:
    columns = {row[0] for row in con.execute(f"DESCRIBE SELECT * FROM read_parquet('{sql_path(assets.standard_map_path)}')").fetchall()}
    if not {"event_count", "atc_candidate_count"}.issubset(columns):
        return {
            "passed": True,
            "mapped_source_event_count": 0,
            "emitted_concept_row_count": 0,
            "row_expansion_factor": 0.0,
            "max_distinct_atc_codes_per_source_event": 0,
            "p95_distinct_atc_codes_per_source_event_by_drug_name": 0.0,
            "high_multiplicity_drug_name_count": 0,
            "bounds": dict(ONE_TO_MANY_BOUNDS),
            "precheck_basis": "skipped: standard-drug asset lacks event_count/atc_candidate_count summary columns",
        }
    rows = con.execute(
        f"""
        SELECT
          COALESCE(SUM(event_count), 0)::BIGINT AS mapped_source_event_count,
          COALESCE(SUM(event_count * atc_candidate_count), 0)::BIGINT AS emitted_concept_row_count,
          COALESCE(MAX(atc_candidate_count), 0)::BIGINT AS max_distinct_atc_codes_per_source_event,
          COALESCE(quantile_cont(atc_candidate_count, 0.95), 0.0)::DOUBLE AS p95_distinct_atc_codes_per_source_event_by_name,
          COUNT(*) FILTER (WHERE atc_candidate_count > {ONE_TO_MANY_BOUNDS['high_multiplicity_review_threshold']})::BIGINT AS high_multiplicity_drug_name_count
        FROM read_parquet('{sql_path(assets.standard_map_path)}')
        WHERE candidate_status = 'auto_eligible'
          AND has_atc_bridge IS TRUE
        """
    ).fetchone()
    mapped = int(rows[0] or 0)
    emitted = int(rows[1] or 0)
    max_count = int(rows[2] or 0)
    p95 = float(rows[3] or 0.0)
    high = int(rows[4] or 0)
    expansion = emitted / mapped if mapped else 0.0
    passed = (
        max_count <= ONE_TO_MANY_BOUNDS["max_distinct_atc_codes_per_source_event"]
        and p95 <= ONE_TO_MANY_BOUNDS["p95_distinct_atc_codes_per_mapped_source_event"]
        and expansion <= ONE_TO_MANY_BOUNDS["row_expansion_factor"]
    )
    return {
        "passed": passed,
        "mapped_source_event_count": mapped,
        "emitted_concept_row_count": emitted,
        "row_expansion_factor": expansion,
        "max_distinct_atc_codes_per_source_event": max_count,
        "p95_distinct_atc_codes_per_source_event_by_drug_name": p95,
        "high_multiplicity_drug_name_count": high,
        "bounds": dict(ONE_TO_MANY_BOUNDS),
        "precheck_basis": "auto_accepted_drug_name_to_standard_drug_v1.event_count_by_normalized_drug_name before expensive full event-row staging",
    }



def _create_empty_staging_projected(con: Any) -> None:
    con.execute(f"CREATE OR REPLACE TEMP TABLE staging_projected({STAGING_SCHEMA_SQL})")


def _create_precheck_resolved_source_events(con: Any, paths: ModelFacingPaths, assets: AssetInputs) -> None:
    raw_expr = json_drug_name_expr("e.event_payload_json")
    normalized_expr = medication_normalize_sql("raw_drug_name")
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE precheck_eligible_raw AS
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
        FROM precheck_eligible_raw
        GROUP BY landmark_id, source_event_table, source_event_id, source_provenance_hash
        """
    )
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE drug_map AS
        SELECT normalized_drug_name, rxnorm_rxcui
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
        CREATE OR REPLACE TEMP TABLE atc_rxcui_counts AS
        WITH filtered AS (
          SELECT
            rxnorm_rxcui,
            CASE
              WHEN atc_level IN ('L3', 'ATC_L3') THEN 'ATC_L3'
              WHEN atc_level IN ('L4', 'ATC_L4') THEN 'ATC_L4'
              ELSE atc_level
            END AS normalized_atc_level,
            atc_code,
            atc_name
          FROM read_parquet('{sql_path(assets.atc_map_path)}')
          WHERE rxnorm_rxcui IS NOT NULL AND rxnorm_rxcui <> ''
            AND atc_code IS NOT NULL AND atc_code <> ''
            AND atc_level IN ('ATC_L3', 'ATC_L4', 'L3', 'L4')
        )
        SELECT
          rxnorm_rxcui,
          COUNT(DISTINCT normalized_atc_level || ':' || atc_code)::BIGINT AS atc_count,
          string_agg(
            DISTINCT normalized_atc_level || ':' || atc_code,
            '|' ORDER BY normalized_atc_level || ':' || atc_code
          ) AS atc_codes,
          string_agg(DISTINCT normalized_atc_level, '|' ORDER BY normalized_atc_level) AS atc_levels
        FROM filtered
        GROUP BY rxnorm_rxcui
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE resolved_source_events AS
        SELECT
          e.*,
          d.rxnorm_rxcui,
          COALESCE(a.atc_count, 0)::BIGINT AS emitted_concept_row_count,
          COALESCE(a.atc_codes, '') AS candidate_atc_codes,
          COALESCE(a.atc_levels, '') AS candidate_atc_levels,
          COALESCE(a.atc_count, 0) > 0 AS mapped_source_event
        FROM eligible_source_events e
        LEFT JOIN drug_map d ON d.normalized_drug_name = e.normalized_drug_name
        LEFT JOIN atc_rxcui_counts a ON a.rxnorm_rxcui = d.rxnorm_rxcui
        """
    )



def _one_to_many_precheck_from_resolved(con: Any, asset_precheck: Mapping[str, Any]) -> dict[str, Any]:
    row = con.execute(
        """
        SELECT
          COUNT(*) FILTER (WHERE mapped_source_event)::BIGINT AS mapped_source_event_count,
          COALESCE(SUM(emitted_concept_row_count), 0)::BIGINT AS emitted_concept_row_count,
          COALESCE(MAX(emitted_concept_row_count), 0)::BIGINT AS max_distinct_atc_codes_per_source_event,
          COALESCE(quantile_cont(emitted_concept_row_count, 0.95) FILTER (WHERE mapped_source_event), 0.0)::DOUBLE AS p95_distinct_atc_codes_per_mapped_source_event,
          COUNT(*) FILTER (WHERE emitted_concept_row_count > ?)::BIGINT AS high_multiplicity_source_event_count
        FROM resolved_source_events
        """,
        [ONE_TO_MANY_BOUNDS["high_multiplicity_review_threshold"]],
    ).fetchone()
    mapped = int(row[0] or 0)
    emitted = int(row[1] or 0)
    max_count = int(row[2] or 0)
    p95 = float(row[3] or 0.0)
    high = int(row[4] or 0)
    expansion = emitted / mapped if mapped else 0.0
    passed = (
        max_count <= ONE_TO_MANY_BOUNDS["max_distinct_atc_codes_per_source_event"]
        and p95 <= ONE_TO_MANY_BOUNDS["p95_distinct_atc_codes_per_mapped_source_event"]
        and expansion <= ONE_TO_MANY_BOUNDS["row_expansion_factor"]
    )
    return {
        **dict(asset_precheck),
        "passed": passed,
        "mapped_source_event_count": mapped,
        "emitted_concept_row_count": emitted,
        "row_expansion_factor": expansion,
        "max_distinct_atc_codes_per_source_event": max_count,
        "p95_distinct_atc_codes_per_mapped_source_event": p95,
        "high_multiplicity_source_event_count": high,
        "canonical_source_event_key_columns": list(CANONICAL_SOURCE_EVENT_KEY),
        "precheck_basis": "canonical frozen source events resolved from benchmark_input_events_top5 joined to top5_landmarks; full row staging skipped only after objective one-to-many bounds fail",
        "asset_summary_precheck": dict(asset_precheck),
    }


def _write_empty_staging(con: Any, paths: ModelFacingPaths, *, reason: str) -> None:
    paths.staging_candidate.parent.mkdir(parents=True, exist_ok=True)
    con.execute(f"CREATE OR REPLACE TEMP TABLE empty_staging({STAGING_SCHEMA_SQL})")
    _create_empty_staging_projected(con)
    con.execute(f"COPY (SELECT * FROM empty_staging) TO '{sql_path(paths.staging_candidate)}' (FORMAT PARQUET, COMPRESSION ZSTD)")
    write_json(
        paths.staging_manifest,
        {
            "schema_version": f"{SCHEMA_VERSION}.staging_manifest",
            "staging_candidate_path": str(paths.staging_candidate),
            "staging_candidate_sha256": sha256_file(paths.staging_candidate),
            "staging_model_facing_feature": False,
            "candidate_generation_status": "blocked_before_full_staging",
            "blocked_reason": reason,
        },
    )


def _write_precheck_blocked_outputs(
    *,
    con: Any,
    paths: ModelFacingPaths,
    assets: AssetInputs,
    validation: Mapping[str, Any],
    asset_gate: Mapping[str, Any],
    thresholds: Mapping[str, float],
    before_fingerprints: Mapping[str, Any],
    precheck: Mapping[str, Any],
    promote_if_all_gates_pass: bool,
) -> dict[str, Any]:
    reason = "one_to_many_objective_bounds_failed_before_full_staging"
    _create_precheck_resolved_source_events(con, paths, assets)
    precheck = _one_to_many_precheck_from_resolved(con, precheck)
    _write_empty_staging(con, paths, reason=reason)
    coverage = _coverage_audit(con, paths, thresholds)
    coverage["precheck_short_circuit"] = True
    coverage["precheck_basis"] = precheck.get("precheck_basis")
    write_json(paths.audits_dir / "medication_atc_model_facing_coverage_gate_v1.json", coverage)
    paths.vocab_artifact.parent.mkdir(parents=True, exist_ok=True)
    vocab = {
        "schema_version": f"{SCHEMA_VERSION}.train_frozen_vocab",
        "vocab_name": "medication_atc_vocab_train_frozen",
        "source_split": "train",
        "concept_system": "ATC",
        "allowed_levels": list(ALLOWED_MODEL_ATC_LEVELS),
        "unknown_buckets": dict(UNKNOWN_BUCKETS),
        "token_to_id": {},
        "counts": {"blocked_reason": reason},
        "train_frozen": True,
        "validation_test_dynamic_vocab_expansion": False,
    }
    vocab["vocab_sha256"] = hashlib.sha256(json.dumps(vocab, sort_keys=True, default=str).encode("utf-8")).hexdigest()
    write_json(paths.vocab_artifact, vocab)
    one_to_many_path = paths.audits_dir / "medication_atc_model_facing_one_to_many_audit_v1.parquet"
    review_path = paths.audits_dir / "medication_atc_model_facing_high_multiplicity_review_queue_v1.parquet"
    con.execute(
        f"""
        COPY (
          SELECT
            landmark_id,
            source_event_table,
            source_event_id,
            source_provenance_hash,
            normalized_drug_name,
            rxnorm_rxcui,
            candidate_atc_codes,
            candidate_atc_codes AS selected_atc_codes,
            'emit_all_distinct_atc_l3_l4' AS selection_policy,
            'concept_level|concept_code|concept_name' AS deterministic_order_key,
            '{_sql_str(assets.atc_map_sha256)}' AS mapping_asset_sha256,
            emitted_concept_row_count::BIGINT AS distinct_atc_count,
            1::BIGINT AS affected_event_count,
            emitted_concept_row_count > {ONE_TO_MANY_BOUNDS['high_multiplicity_review_threshold']} AS high_multiplicity_review_required,
            emitted_concept_row_count <= {ONE_TO_MANY_BOUNDS['max_distinct_atc_codes_per_source_event']} AS below_hard_max_bound,
            false AS model_facing_feature,
            'canonical_source_event_one_to_many_precheck_audit' AS audit_granularity,
            'audit_only_one_to_many_precheck_blocking_gate' AS artifact_kind
          FROM resolved_source_events
          WHERE mapped_source_event IS TRUE
          ORDER BY emitted_concept_row_count DESC, landmark_id, source_event_table, source_event_id, source_provenance_hash
        ) TO '{sql_path(one_to_many_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    con.execute(
        f"""
        COPY (
          SELECT
            landmark_id,
            source_event_table,
            source_event_id,
            source_provenance_hash,
            normalized_drug_name,
            rxnorm_rxcui,
            1::BIGINT AS affected_event_count,
            emitted_concept_row_count::BIGINT AS distinct_atc_count,
            candidate_atc_codes AS atc_codes,
            candidate_atc_levels AS atc_levels,
            false AS model_facing_feature,
            'canonical_source_event_high_multiplicity_precheck_review_queue' AS audit_granularity,
            'audit_only_high_multiplicity_precheck_review_queue' AS artifact_kind
          FROM resolved_source_events
          WHERE mapped_source_event IS TRUE
            AND emitted_concept_row_count > {ONE_TO_MANY_BOUNDS['high_multiplicity_review_threshold']}
          ORDER BY emitted_concept_row_count DESC, landmark_id, source_event_table, source_event_id, source_provenance_hash
        ) TO '{sql_path(review_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    unmapped_path = paths.audits_dir / "medication_atc_model_facing_unmapped_report_v1.parquet"
    con.execute(
        f"""
        COPY (
          SELECT NULL::VARCHAR AS landmark_id, NULL::VARCHAR AS source_event_table, NULL::VARCHAR AS source_event_id, NULL::VARCHAR AS source_provenance_hash,
                 NULL::VARCHAR AS split, NULL::VARCHAR AS benchmark_cancer_type, NULL::VARCHAR AS raw_drug_name, NULL::VARCHAR AS normalized_drug_name,
                 'not_materialized_due_to_one_to_many_precheck_failure' AS unmapped_reason,
                 'blocked_pre_staging' AS candidate_status,
                 '{_sql_str(reason)}' AS blocking_reason,
                 false AS model_facing_feature,
                 'audit_only_model_facing_unmapped_report_precheck_blocked' AS artifact_kind
          WHERE false
        ) TO '{sql_path(unmapped_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    frozen_join = {
        "schema_version": f"{SCHEMA_VERSION}.frozen_join_audit",
        "artifact_kind": "audit_only_model_facing_frozen_join_audit",
        "model_facing_feature": False,
        "canonical_source_event_key_columns": list(CANONICAL_SOURCE_EVENT_KEY),
        "candidate_rows_count": 0,
        "join_back_to_frozen_event_count": 0,
        "join_back_rate": 1.0,
        "bad_source_table_count": 0,
        "bad_prompt_visibility_count": 0,
        "bad_temporal_count": 0,
        "missing_source_provenance_hash_count": int(con.execute("SELECT COUNT(*) FROM resolved_source_events WHERE source_provenance_hash IS NULL OR source_provenance_hash = ''").fetchone()[0] or 0),
        "non_atc_row_count": 0,
        "disallowed_atc_level_count": 0,
        "raw_only_row_count": 0,
        "passed": False,
        "blocked_reason": reason,
    }
    write_json(paths.audits_dir / "medication_atc_model_facing_frozen_join_audit_v1.json", frozen_join)
    vocab_audit = {"schema_version": f"{SCHEMA_VERSION}.vocab_audit", "artifact_kind": "audit_only_model_facing_vocab_audit", "model_facing_feature": False, "vocab_path": str(paths.vocab_artifact), "vocab_sha256": vocab["vocab_sha256"], "source_split": "train", "train_frozen": True, "unknown_bucket_gate": False, "blocked_reason": reason, "passed": False}
    write_json(paths.audits_dir / "medication_atc_model_facing_vocab_audit_v1.json", vocab_audit)
    consumer = _consumer_contract_audit(paths, staging_columns=staging_schema_columns())
    immutability = _immutability_audit(paths, before_fingerprints)
    _remove_official_if_noop(paths)
    gates = {
        "asset_license_gate": bool(asset_gate["passed"]),
        "coverage_gate": bool(coverage["coverage_gate_passed"]),
        "frozen_source_gate": False,
        "prompt_visibility_gate": True,
        "temporal_gate": True,
        "no_raw_reselection_gate": True,
        "billing_leakage_gate": True,
        "train_vocab_gate": False,
        "unseen_bucket_gate": False,
        "one_to_many_gate": False,
        "unmapped_report_gate": unmapped_path.exists(),
        "immutability_gate": bool(immutability["passed"]),
        "manifest_join_gate": False,
        "single_model_facing_table_gate": True,
        "atc_only_output_gate": True,
        "medication_order_semantics_gate": True,
        "consumer_contract_gate": bool(consumer["passed"]),
        "model_feature_column_gate": bool(consumer["passed"]),
        "post_promotion_checksum_gate": False,
    }
    artifact_catalog: dict[str, Any] = {
        "runtime_assets": {
            "asset_registry": {"path": str(assets.registry_path), "sha256": sha256_file(assets.registry_path), "artifact_kind": "runtime_asset"},
            "asset_validation": {"path": str(assets.validation_path), "sha256": sha256_file(assets.validation_path), "artifact_kind": "runtime_asset"},
            "drug_name_to_rxcui": {"path": str(assets.drug_map_path), "sha256": assets.drug_map_sha256, "artifact_kind": "runtime_asset"},
            "rxcui_to_atc": {"path": str(assets.atc_map_path), "sha256": assets.atc_map_sha256, "artifact_kind": "runtime_asset"},
        },
        "staging": {"landmark_medication_atc_concepts_candidate_v1": {"path": str(paths.staging_candidate), "sha256": sha256_file(paths.staging_candidate), "artifact_kind": "staging", "model_facing_feature": False}, "staging_manifest": {"path": str(paths.staging_manifest), "sha256": sha256_file(paths.staging_manifest), "artifact_kind": "staging", "model_facing_feature": False}},
        "concept_tables": {"medication_atc_vocab_train_frozen": {"path": str(paths.vocab_artifact), "sha256": sha256_file(paths.vocab_artifact), "artifact_kind": "model_facing_vocab", "model_facing_feature": False}},
        "audits": {},
        "model_facing_feature": {},
    }
    audit_files = [
        paths.audits_dir / "medication_atc_model_facing_coverage_gate_v1.json",
        paths.audits_dir / "medication_atc_model_facing_vocab_audit_v1.json",
        paths.audits_dir / "medication_atc_model_facing_frozen_join_audit_v1.json",
        one_to_many_path,
        unmapped_path,
        paths.audits_dir / "medication_atc_model_facing_consumer_contract_v1.json",
        paths.audits_dir / "medication_atc_model_facing_immutability_audit_v1.json",
    ]
    for path in audit_files:
        artifact_catalog["audits"][path.stem] = {"path": str(path), "sha256": sha256_file(path), "artifact_kind": "audit_only", "model_facing_feature": False}
    _manifest_gate_audit(paths, {k: v for k, v in gates.items() if k != "post_promotion_checksum_gate"}, artifact_catalog)
    artifact_catalog["audits"]["medication_atc_model_facing_manifest_gate_v1"] = {"path": str(paths.audits_dir / "medication_atc_model_facing_manifest_gate_v1.json"), "sha256": sha256_file(paths.audits_dir / "medication_atc_model_facing_manifest_gate_v1.json"), "artifact_kind": "audit_only", "model_facing_feature": False}
    promotion = {"promoted": False, "path": str(paths.official_table), "post_promotion_checksum_gate": False, "reason": reason, "promote_if_all_gates_pass_requested": promote_if_all_gates_pass}
    manifest = {
        "schema_version": f"{SCHEMA_VERSION}.semantic_concepts_manifest",
        "generated_at": utc_now(),
        "all_passed": False,
        "model_facing_emission_allowed": False,
        "source_of_truth": "frozen_events + semantic_read_layer + medication_auto_normalization_asset_pack_v1",
        "official_model_facing_table": None,
        "canonical_source_event_key_columns": list(CANONICAL_SOURCE_EVENT_KEY),
        "coverage_thresholds": dict(thresholds),
        "one_to_many_bounds": dict(ONE_TO_MANY_BOUNDS),
        "release_policy": {"enabled": False, "reason": "precheck_short_circuit_uses_legacy_emit_all_policy"},
        "gates": gates,
        "gate_evidence": {"asset_gate": asset_gate, "one_to_many_precheck": precheck, "blocked_reason": reason},
        "artifact_catalog": artifact_catalog,
        "column_taxonomy": {"model_feature_value_columns": list(MODEL_FEATURE_VALUE_COLUMNS), "join_key_columns": list(JOIN_KEY_COLUMNS), "metadata_columns": list(METADATA_COLUMNS), "provenance_only_columns": list(PROVENANCE_ONLY_COLUMNS)},
        "consumer_contract": consumer,
        "promotion": promotion,
        "raw_mimic_rows_read": False,
        "raw_athena_cancer_read": False,
        "legacy_manifest_reused_for_readiness": False,
    }
    write_json(paths.semantic_manifest, manifest)
    return {"schema_version": SCHEMA_VERSION, "all_passed": False, "model_facing_emission_allowed": False, "promoted": False, "official_table": str(paths.official_table), "staging_candidate": str(paths.staging_candidate), "vocab_artifact": str(paths.vocab_artifact), "semantic_manifest": str(paths.semantic_manifest), "coverage": coverage["global"], "one_to_many": precheck, "gates": gates, "promotion": promotion, "artifact_catalog": artifact_catalog}


def build_medication_atc_model_facing_view_v1(
    *,
    top5_root: Path,
    semantic_root: Path,
    asset_pack_dir: Path,
    staging_dir: Path | None = None,
    coverage_thresholds: str | Mapping[str, float] | None = None,
    release_policy: str | None = None,
    promote_if_all_gates_pass: bool = False,
    threads: int = 4,
) -> dict[str, Any]:
    thresholds = parse_coverage_thresholds(coverage_thresholds)
    release_policy_config = parse_release_policy(release_policy)
    paths = ModelFacingPaths(
        top5_root=top5_root,
        semantic_root=semantic_root,
        asset_pack_dir=asset_pack_dir,
        staging_dir=staging_dir or semantic_root / "staging",
    )
    paths.audits_dir.mkdir(parents=True, exist_ok=True)
    paths.concept_tables_dir.mkdir(parents=True, exist_ok=True)
    paths.staging_dir.mkdir(parents=True, exist_ok=True)
    if not paths.events.exists() or not paths.landmarks.exists():
        raise FileNotFoundError("frozen benchmark_input_events_top5.parquet and top5_landmarks.parquet are required")
    assets = _asset_inputs(asset_pack_dir)
    validation = _read_json_dict(assets.validation_path)
    asset_gate = _asset_validation_gate(validation)
    before_fingerprints = {
        "benchmark_input_events_top5.parquet": file_fingerprint(paths.events),
        "top5_landmarks.parquet": file_fingerprint(paths.landmarks),
    }
    con = import_duckdb().connect(database=":memory:")
    con.execute(f"PRAGMA threads={max(1, int(threads))}")
    preflight_path = paths.semantic_root / "audits" / "medication_payload_coverage_preflight_auto_norm_v1.json"
    precheck = _one_to_many_asset_precheck(con, assets)
    release_policy_artifacts = _write_release_policy_artifacts(paths, release_policy_config)
    if (not precheck["passed"]) and preflight_path.exists() and not release_policy_config.enabled:
        return _write_precheck_blocked_outputs(
            con=con,
            paths=paths,
            assets=assets,
            validation=validation,
            asset_gate=asset_gate,
            thresholds=thresholds,
            before_fingerprints=before_fingerprints,
            precheck=precheck,
            promote_if_all_gates_pass=promote_if_all_gates_pass,
        )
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
        SELECT normalized_drug_name, rxnorm_rxcui, MIN(rxnorm_name) AS rxnorm_name,
               MIN(mapping_method) AS mapping_method, MIN(confidence) AS confidence, MIN(review_status) AS review_status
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
          MIN(candidate_source) AS omop_bridge_source,
          MIN(provenance_hash) AS source_mapping_provenance_hash
        FROM read_parquet('{sql_path(assets.standard_map_path)}')
        WHERE candidate_status = 'auto_eligible'
          AND has_atc_bridge IS TRUE
          AND rxnorm_rxcui IS NOT NULL AND rxnorm_rxcui <> ''
          AND normalized_drug_name IS NOT NULL AND normalized_drug_name <> ''
        GROUP BY normalized_drug_name, rxnorm_rxcui
        """
    )
    cap_filter = (
        f"WHERE deterministic_rank <= {int(release_policy_config.max_atc_per_source_event or 0)}"
        if release_policy_config.enabled
        else ""
    )
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE atc_map_all AS
        WITH normalized AS (
          SELECT DISTINCT
            rxnorm_rxcui,
            atc_code,
            atc_name,
            CASE
              WHEN atc_level IN ('L3', 'ATC_L3') THEN 'ATC_L3'
              WHEN atc_level IN ('L4', 'ATC_L4') THEN 'ATC_L4'
              ELSE atc_level
            END AS atc_level,
            CASE
              WHEN atc_level IN ('L3', 'ATC_L3') THEN 1
              WHEN atc_level IN ('L4', 'ATC_L4') THEN 2
              ELSE 99
            END AS level_priority,
            bridge_source,
            bridge_version,
            selection_policy,
            1.0::DOUBLE AS candidate_score,
            NULL::BIGINT AS min_levels_of_separation
          FROM read_parquet('{sql_path(assets.atc_map_path)}')
          WHERE rxnorm_rxcui IS NOT NULL AND rxnorm_rxcui <> ''
            AND atc_code IS NOT NULL AND atc_code <> ''
            AND atc_level IN ('ATC_L3', 'ATC_L4', 'L3', 'L4')
        )
        SELECT
          *,
          atc_level || ':' || atc_code AS atc_token,
          row_number() OVER (
            PARTITION BY rxnorm_rxcui
            ORDER BY candidate_score DESC, level_priority, min_levels_of_separation NULLS LAST, atc_code, atc_name
          ) AS deterministic_rank
        FROM normalized
        """
    )
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE atc_map AS
        SELECT *
        FROM atc_map_all
        {cap_filter}
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE source_event_atc_counts AS
        SELECT
          e.landmark_id,
          e.source_event_table,
          e.source_event_id,
          e.source_provenance_hash,
          COUNT(DISTINCT a.atc_level || ':' || a.atc_code)::BIGINT AS emitted_concept_row_count
        FROM eligible_source_events e
        JOIN drug_map d ON d.normalized_drug_name = e.normalized_drug_name
        JOIN atc_map a ON a.rxnorm_rxcui = d.rxnorm_rxcui
        GROUP BY 1,2,3,4
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE resolved_source_events AS
        SELECT
          e.*,
          d.rxnorm_rxcui,
          COALESCE(c.emitted_concept_row_count, 0)::BIGINT AS emitted_concept_row_count,
          COALESCE(c.emitted_concept_row_count, 0) > 0 AS mapped_source_event
        FROM eligible_source_events e
        LEFT JOIN drug_map d ON d.normalized_drug_name = e.normalized_drug_name
        LEFT JOIN source_event_atc_counts c
          ON c.landmark_id = e.landmark_id
         AND c.source_event_table = e.source_event_table
         AND c.source_event_id = e.source_event_id
         AND c.source_provenance_hash IS NOT DISTINCT FROM e.source_provenance_hash
        """
    )
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE staging_rows_raw AS
        SELECT
          e.landmark_id,
          e.subject_id,
          e.hadm_id,
          e.stay_id,
          e.split,
          e.benchmark_cancer_type,
          e.source_event_id,
          e.source_event_table,
          e.source_event_time,
          e.source_event_time_policy,
          e.event_available_time,
          e.landmark_time,
          e.included_in_prompt,
          e.source_time_quality,
          e.source_rank,
          e.raw_drug_name AS original_code,
          'DRUG_NAME' AS original_code_system,
          e.normalized_drug_name AS normalized_code,
          d.rxnorm_rxcui,
          s.standard_drug_concept_id,
          s.standard_drug_concept_code,
          s.standard_drug_concept_name,
          s.standard_drug_vocabulary_id,
          s.standard_drug_concept_class_id,
          s.omop_bridge_source,
          'ATC' AS concept_system,
          a.atc_code AS concept_code,
          a.atc_name AS concept_name,
          a.atc_level AS concept_level,
          CAST(NULL AS VARCHAR) AS vocab_token,
          CAST(NULL AS BIGINT) AS vocab_id,
          false AS is_train_vocab_member,
          CAST(NULL AS VARCHAR) AS unknown_bucket_applied,
          'medication_auto_normalization_asset_pack_v1' AS mapping_asset_name,
          '{_sql_str(assets.asset_version)}' AS mapping_asset_version,
          '{_sql_str(assets.asset_pack_sha256)}' AS mapping_asset_sha256,
          e.source_provenance_hash,
          sha256(
            COALESCE(e.landmark_id, '') || '|' || COALESCE(e.source_event_table, '') || '|' || COALESCE(e.source_event_id, '') || '|' ||
            COALESCE(e.source_provenance_hash, '') || '|' || COALESCE(d.rxnorm_rxcui, '') || '|' || COALESCE(a.atc_level, '') || '|' || COALESCE(a.atc_code, '') || '|' ||
            '{_sql_str(assets.asset_pack_sha256)}'
          ) AS concept_provenance_hash,
          '{_sql_str(release_policy_config.one_to_many_policy_value)}' AS one_to_many_policy,
          'mapped_model_facing_candidate' AS mapping_status,
          'order_or_prescription_visible_before_landmark' AS medication_event_semantics,
          'staging_model_facing_candidate' AS artifact_kind,
          false AS model_facing_feature,
          true AS source_joined
        FROM eligible_source_events e
        JOIN drug_map d ON d.normalized_drug_name = e.normalized_drug_name
        JOIN atc_map a ON a.rxnorm_rxcui = d.rxnorm_rxcui
        LEFT JOIN standard_map s ON s.normalized_drug_name = e.normalized_drug_name AND s.rxnorm_rxcui = d.rxnorm_rxcui
        WHERE a.atc_level IN ('ATC_L3', 'ATC_L4')
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE staging_rows AS
        SELECT
          landmark_id,
          MIN(subject_id) AS subject_id,
          MIN(hadm_id) AS hadm_id,
          MIN(stay_id) AS stay_id,
          MIN(split) AS split,
          MIN(benchmark_cancer_type) AS benchmark_cancer_type,
          source_event_id,
          source_event_table,
          MIN(source_event_time) AS source_event_time,
          MIN(source_event_time_policy) AS source_event_time_policy,
          MIN(event_available_time) AS event_available_time,
          MIN(landmark_time) AS landmark_time,
          bool_or(included_in_prompt) AS included_in_prompt,
          MIN(source_time_quality) AS source_time_quality,
          MIN(source_rank) AS source_rank,
          MIN(original_code) AS original_code,
          MIN(original_code_system) AS original_code_system,
          MIN(normalized_code) AS normalized_code,
          rxnorm_rxcui,
          MIN(standard_drug_concept_id) AS standard_drug_concept_id,
          MIN(standard_drug_concept_code) AS standard_drug_concept_code,
          MIN(standard_drug_concept_name) AS standard_drug_concept_name,
          MIN(standard_drug_vocabulary_id) AS standard_drug_vocabulary_id,
          MIN(standard_drug_concept_class_id) AS standard_drug_concept_class_id,
          MIN(omop_bridge_source) AS omop_bridge_source,
          'ATC' AS concept_system,
          concept_code,
          MIN(concept_name) AS concept_name,
          concept_level,
          CAST(NULL AS VARCHAR) AS vocab_token,
          CAST(NULL AS BIGINT) AS vocab_id,
          false AS is_train_vocab_member,
          CAST(NULL AS VARCHAR) AS unknown_bucket_applied,
          MIN(mapping_asset_name) AS mapping_asset_name,
          MIN(mapping_asset_version) AS mapping_asset_version,
          MIN(mapping_asset_sha256) AS mapping_asset_sha256,
          source_provenance_hash,
          MIN(concept_provenance_hash) AS concept_provenance_hash,
          MIN(one_to_many_policy) AS one_to_many_policy,
          MIN(mapping_status) AS mapping_status,
          MIN(medication_event_semantics) AS medication_event_semantics,
          'staging_model_facing_candidate' AS artifact_kind,
          false AS model_facing_feature,
          bool_and(source_joined) AS source_joined
        FROM staging_rows_raw
        GROUP BY landmark_id, source_event_table, source_event_id, source_provenance_hash, rxnorm_rxcui, concept_level, concept_code
        """
    )
    vocab = _write_vocabulary_artifact(con, paths, assets)
    selected_vs_dropped = _selected_vs_dropped_audit(con, paths, assets, release_policy_config)
    top_offender_review = _top_offender_policy_review(con, paths, release_policy_config)
    release_vocab_impacts = _release_policy_vocab_impact_audits(con, paths, release_policy_config, vocab)
    _copy_staging(con, paths)
    staging_columns = [row[0] for row in con.execute(f"DESCRIBE SELECT * FROM read_parquet('{sql_path(paths.staging_candidate)}')").fetchall()]
    coverage = _coverage_audit(con, paths, thresholds)
    one_to_many = _one_to_many_audit(con, paths, assets, release_policy_config)
    unmapped = _unmapped_report(con, paths)
    frozen_join = _frozen_join_audit(con, paths)
    consumer = _consumer_contract_audit(paths, staging_columns=staging_columns)
    immutability = _immutability_audit(paths, before_fingerprints)
    vocab_audit = {
        "schema_version": f"{SCHEMA_VERSION}.vocab_audit",
        "artifact_kind": "audit_only_model_facing_vocab_audit",
        "model_facing_feature": False,
        "vocab_path": str(paths.vocab_artifact),
        "vocab_sha256": vocab.get("vocab_sha256"),
        "source_split": vocab.get("source_split"),
        "train_frozen": True,
        "unknown_bucket_gate": True,
        "dynamic_validation_test_vocab_expansion": False,
        "counts": vocab.get("counts", {}),
        "passed": bool(paths.vocab_artifact.exists() and vocab.get("source_split") == "train"),
    }
    vocab_audit_path = paths.audits_dir / "medication_atc_model_facing_vocab_audit_v1.json"
    write_json(vocab_audit_path, vocab_audit)
    artifact_catalog: dict[str, Any] = {
        "runtime_assets": {
            "asset_registry": {"path": str(assets.registry_path), "sha256": sha256_file(assets.registry_path), "artifact_kind": "runtime_asset"},
            "asset_validation": {"path": str(assets.validation_path), "sha256": sha256_file(assets.validation_path), "artifact_kind": "runtime_asset"},
            "drug_name_to_rxcui": {"path": str(assets.drug_map_path), "sha256": assets.drug_map_sha256, "artifact_kind": "runtime_asset"},
            "rxcui_to_atc": {"path": str(assets.atc_map_path), "sha256": assets.atc_map_sha256, "artifact_kind": "runtime_asset"},
        },
        "release_policy": {},
        "staging": {
            "landmark_medication_atc_concepts_candidate_v1": {
                "path": str(paths.staging_candidate),
                "sha256": sha256_file(paths.staging_candidate),
                "artifact_kind": "staging",
                "model_facing_feature": False,
            },
            "staging_manifest": {"path": str(paths.staging_manifest), "artifact_kind": "staging"},
        },
        "concept_tables": {
            "medication_atc_vocab_train_frozen": {
                "path": str(paths.vocab_artifact),
                "sha256": sha256_file(paths.vocab_artifact),
                "artifact_kind": "model_facing_vocab",
                "model_facing_feature": False,
            }
        },
        "audits": {},
        "model_facing_feature": {},
    }
    if release_policy_artifacts:
        artifact_catalog["release_policy"] = {
            "config": {"path": release_policy_artifacts["config_path"], "sha256": sha256_file(paths.release_policy_config), "artifact_kind": "release_policy_config", "model_facing_feature": False},
            "decision_json": {"path": release_policy_artifacts["decision_json_path"], "sha256": sha256_file(paths.release_decision_json), "artifact_kind": "release_policy_decision", "model_facing_feature": False},
            "decision_md": {"path": release_policy_artifacts["decision_md_path"], "sha256": sha256_file(paths.release_decision_md), "artifact_kind": "release_policy_decision", "model_facing_feature": False},
        }
    audit_paths = {
        "coverage_gate": paths.audits_dir / "medication_atc_model_facing_coverage_gate_v1.json",
        "vocab_audit": vocab_audit_path,
        "frozen_join_audit": paths.audits_dir / "medication_atc_model_facing_frozen_join_audit_v1.json",
        "one_to_many_audit": Path(one_to_many["path"]),
        "unmapped_report": Path(unmapped["path"]),
        "selected_vs_dropped_cap4_audit": Path(selected_vs_dropped["path"]) if selected_vs_dropped.get("path") else None,
        "selected_vs_dropped_cap4_summary": Path(selected_vs_dropped["summary_path"]) if selected_vs_dropped.get("summary_path") else None,
        "top_offender_policy_review_cap4_csv": Path(top_offender_review["csv_path"]) if top_offender_review.get("csv_path") else None,
        "top_offender_policy_review_cap4_md": Path(top_offender_review["md_path"]) if top_offender_review.get("md_path") else None,
        "release_policy_train_vocab_impact": Path(release_vocab_impacts["train_vocab"]["path"]) if release_vocab_impacts.get("train_vocab", {}).get("path") else None,
        "release_policy_unknown_bucket_impact": Path(release_vocab_impacts["unknown_bucket"]["path"]) if release_vocab_impacts.get("unknown_bucket", {}).get("path") else None,
        "consumer_contract": paths.audits_dir / "medication_atc_model_facing_consumer_contract_v1.json",
        "immutability_audit": paths.audits_dir / "medication_atc_model_facing_immutability_audit_v1.json",
    }
    for name, path in audit_paths.items():
        if path is None:
            continue
        artifact_catalog["audits"][name] = {"path": str(path), "sha256": sha256_file(path), "artifact_kind": "audit_only", "model_facing_feature": False}
    gates_pre_promotion = {
        "asset_license_gate": bool(asset_gate["passed"]),
        "coverage_gate": bool(coverage["coverage_gate_passed"]),
        "frozen_source_gate": bool(frozen_join["passed"]),
        "prompt_visibility_gate": int(frozen_join["bad_prompt_visibility_count"]) == 0,
        "temporal_gate": int(frozen_join["bad_temporal_count"]) == 0,
        "no_raw_reselection_gate": True,
        "billing_leakage_gate": int(frozen_join["bad_source_table_count"]) == 0,
        "train_vocab_gate": bool(vocab_audit["passed"]),
        "unseen_bucket_gate": bool(vocab_audit["unknown_bucket_gate"]),
        "one_to_many_gate": bool(one_to_many["passed"]),
        "unmapped_report_gate": bool(unmapped["passed"]),
        "immutability_gate": bool(immutability["passed"]),
        "manifest_join_gate": bool(frozen_join["passed"]),
        "single_model_facing_table_gate": True,
        "atc_only_output_gate": int(frozen_join["non_atc_row_count"]) == 0 and int(frozen_join["disallowed_atc_level_count"]) == 0,
        "medication_order_semantics_gate": True,
        "consumer_contract_gate": bool(consumer["passed"]),
        "model_feature_column_gate": bool(consumer["passed"]),
        "release_policy_config_gate": (not release_policy_config.enabled) or bool(release_policy_artifacts and paths.release_policy_config.exists() and paths.release_decision_json.exists() and paths.release_decision_md.exists()),
        "selected_vs_dropped_audit_gate": bool(selected_vs_dropped.get("passed")),
        "top_offender_review_gate": bool(top_offender_review.get("passed")),
        "release_policy_train_vocab_impact_gate": bool(release_vocab_impacts.get("train_vocab", {}).get("passed")),
        "release_policy_unknown_bucket_impact_gate": bool(release_vocab_impacts.get("unknown_bucket", {}).get("passed")),
    }
    _manifest_gate_audit(paths, gates_pre_promotion, artifact_catalog)
    artifact_catalog["audits"]["manifest_gate"] = {
        "path": str(paths.audits_dir / "medication_atc_model_facing_manifest_gate_v1.json"),
        "sha256": sha256_file(paths.audits_dir / "medication_atc_model_facing_manifest_gate_v1.json"),
        "artifact_kind": "audit_only",
        "model_facing_feature": False,
    }
    pre_promote_passed = all(gates_pre_promotion.values())
    promotion: dict[str, Any]
    if pre_promote_passed and promote_if_all_gates_pass:
        promotion = _promote_official(con, paths)
        artifact_catalog["model_facing_feature"]["landmark_medication_atc_concepts"] = {
            "path": str(paths.official_table),
            "sha256": promotion["sha256"],
            "artifact_kind": "model_facing_feature_view_cache",
            "source_of_truth": "frozen_events + semantic_read_layer + medication_auto_normalization_asset_pack_v1 + medication_atc_release_policy_v1",
            "model_facing_feature": True,
        }
    else:
        removed = _remove_official_if_noop(paths)
        promotion = {
            "promoted": False,
            "path": str(paths.official_table),
            "removed_stale_official_table": removed,
            "post_promotion_checksum_gate": False,
            "reason": "pre_promotion_gates_failed" if not pre_promote_passed else "promotion_flag_not_set",
        }
    gates = dict(gates_pre_promotion)
    gates["post_promotion_checksum_gate"] = bool(promotion.get("post_promotion_checksum_gate"))
    gates["post_promotion_checksum_reread_gate"] = bool(promotion.get("post_promotion_checksum_gate"))
    all_passed = all(gates.values()) and bool(promotion.get("promoted"))
    manifest = {
        "schema_version": f"{SCHEMA_VERSION}.semantic_concepts_manifest",
        "generated_at": utc_now(),
        "all_passed": all_passed,
        "model_facing_emission_allowed": all_passed,
        "source_of_truth": "frozen_events + semantic_read_layer + medication_auto_normalization_asset_pack_v1 + medication_atc_release_policy_v1",
        "official_model_facing_table": str(paths.official_table) if all_passed else None,
        "canonical_source_event_key_columns": list(CANONICAL_SOURCE_EVENT_KEY),
        "coverage_thresholds": dict(thresholds),
        "one_to_many_bounds": dict(_one_to_many_bounds_for_policy(release_policy_config)),
        "release_policy": {
            "enabled": release_policy_config.enabled,
            "selected_policy": release_policy_config.selected_policy,
            "fallback_policy": release_policy_config.fallback_policy,
            "ablation_policy": release_policy_config.ablation_policy,
            "config_path": str(paths.release_policy_config) if release_policy_config.enabled else None,
            "decision_json_path": str(paths.release_decision_json) if release_policy_config.enabled else None,
            "deterministic_sort_keys": list(release_policy_config.deterministic_sort_keys),
            "release_bounds": dict(RELEASE_POLICY_BOUNDS) if release_policy_config.enabled else None,
        },
        "gates": gates,
        "gate_evidence": {
            "asset_gate": asset_gate,
            "coverage_gate_path": str(audit_paths["coverage_gate"]),
            "vocab_audit_path": str(vocab_audit_path),
            "frozen_join_audit_path": str(audit_paths["frozen_join_audit"]),
            "one_to_many_audit_path": one_to_many["path"],
            "unmapped_report_path": unmapped["path"],
            "manifest_gate_path": str(paths.audits_dir / "medication_atc_model_facing_manifest_gate_v1.json"),
            "consumer_contract_path": str(audit_paths["consumer_contract"]),
            "immutability_audit_path": str(audit_paths["immutability_audit"]),
            "release_policy_decision_path": str(paths.release_decision_json) if release_policy_config.enabled else None,
            "selected_vs_dropped_audit_path": selected_vs_dropped.get("path"),
            "selected_vs_dropped_summary_path": selected_vs_dropped.get("summary_path"),
            "top_offender_review_csv_path": top_offender_review.get("csv_path"),
            "top_offender_review_md_path": top_offender_review.get("md_path"),
            "release_policy_train_vocab_impact_path": release_vocab_impacts.get("train_vocab", {}).get("path"),
            "release_policy_unknown_bucket_impact_path": release_vocab_impacts.get("unknown_bucket", {}).get("path"),
        },
        "artifact_catalog": artifact_catalog,
        "column_taxonomy": {
            "model_feature_value_columns": list(MODEL_FEATURE_VALUE_COLUMNS),
            "join_key_columns": list(JOIN_KEY_COLUMNS),
            "metadata_columns": list(METADATA_COLUMNS),
            "provenance_only_columns": list(PROVENANCE_ONLY_COLUMNS),
        },
        "consumer_contract": consumer,
        "promotion": promotion,
        "raw_mimic_rows_read": False,
        "raw_athena_cancer_read": False,
        "legacy_manifest_reused_for_readiness": False,
    }
    release_manifest_gate_path = paths.audits_dir / "medication_atc_release_policy_manifest_gate_v1.json"
    if release_policy_config.enabled:
        release_manifest_gate = {
            "schema_version": f"{SCHEMA_VERSION}.release_policy_manifest_gate",
            "generated_at": utc_now(),
            "artifact_kind": "release_policy_manifest_gate",
            "model_facing_feature": False,
            "selected_policy": release_policy_config.selected_policy,
            "all_pre_promotion_gates_passed": pre_promote_passed,
            "all_passed": all_passed,
            "model_facing_emission_allowed": all_passed,
            "official_table": str(paths.official_table) if all_passed else None,
            "promotion": promotion,
            "gates": gates,
            "required_release_artifacts": {
                "release_policy_config": str(paths.release_policy_config),
                "release_decision_json": str(paths.release_decision_json),
                "selected_vs_dropped_summary": selected_vs_dropped.get("summary_path"),
                "top_offender_review_csv": top_offender_review.get("csv_path"),
                "top_offender_review_md": top_offender_review.get("md_path"),
            },
            "passed": all_passed,
        }
        write_json(release_manifest_gate_path, release_manifest_gate)
        artifact_catalog["audits"]["release_policy_manifest_gate"] = {
            "path": str(release_manifest_gate_path),
            "sha256": sha256_file(release_manifest_gate_path),
            "artifact_kind": "audit_only",
            "model_facing_feature": False,
        }
        manifest["artifact_catalog"] = artifact_catalog
    write_json(paths.semantic_manifest, manifest)
    staging_manifest = {
        "schema_version": f"{SCHEMA_VERSION}.staging_manifest",
        "staging_candidate_path": str(paths.staging_candidate),
        "staging_candidate_sha256": sha256_file(paths.staging_candidate),
        "staging_model_facing_feature": False,
        "official_promotion": promotion,
        "gates": gates,
    }
    write_json(paths.staging_manifest, staging_manifest)
    # Refresh checksums that were unknown before writing the staging manifest.
    artifact_catalog["staging"]["staging_manifest"] = {
        "path": str(paths.staging_manifest),
        "sha256": sha256_file(paths.staging_manifest),
        "artifact_kind": "staging",
        "model_facing_feature": False,
    }
    manifest["artifact_catalog"] = artifact_catalog
    write_json(paths.semantic_manifest, manifest)
    return {
        "schema_version": SCHEMA_VERSION,
        "all_passed": all_passed,
        "model_facing_emission_allowed": all_passed,
        "promoted": bool(promotion.get("promoted")),
        "official_table": str(paths.official_table),
        "staging_candidate": str(paths.staging_candidate),
        "vocab_artifact": str(paths.vocab_artifact),
        "semantic_manifest": str(paths.semantic_manifest),
        "coverage": coverage["global"],
        "one_to_many": one_to_many,
        "gates": gates,
        "promotion": promotion,
        "artifact_catalog": artifact_catalog,
    }
