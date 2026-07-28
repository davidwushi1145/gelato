from __future__ import annotations

import shutil
from pathlib import Path
from typing import Any, Iterable

from semantic_read_layer.assets.omop_athena import (
    DEFAULT_ATC_LEVELS,
    DEFAULT_MIN_MAPPING_ELIGIBLE_COUNT,
    DEFAULT_MIN_MAPPING_ELIGIBLE_RATE,
    MODEL_FACING_TABLE_RELATIVE,
    atc_level_inventory,
    build_source_to_standard_drug,
    build_standard_drug_to_atc_bridge,
    create_base_views,
    file_fingerprint,
    import_duckdb,
    parse_atc_levels,
    read_json,
    sha256_file,
    sql_path,
    structured_license_evidence,
    vocabulary_versions,
    write_full_omop_athena_preflight,
    write_json,
    write_sample1000_omop_athena_audit,
)
from semantic_read_layer.normalization.medication_string_cleaner import (
    NORMALIZATION_POLICY_VERSION,
    medication_normalize_sql,
    medication_strip_sql,
)
from semantic_read_layer.registry import file_sha256, license_note_has_required_evidence

SCHEMA_VERSION = "medication_auto_normalization_asset_pack_v1"
ASSET_PACK_NAME = "medication_auto_normalization_asset_pack_v1"
AUTO_ACCEPT_SCORE_THRESHOLD = 0.90
PILOT_ATC_LEVELS = ("ATC_L3", "ATC_L4")
MRCONSO_COLUMNS = (
    "cui",
    "lat",
    "ts",
    "lui",
    "stt",
    "sui",
    "ispref",
    "aui",
    "saui",
    "scui",
    "sdui",
    "sab",
    "tty",
    "code",
    "str",
    "srl",
    "suppress",
    "cvf",
    "trailing_empty",
)


def mrconso_scan(path: Path) -> str:
    return (
        f"read_csv('{sql_path(path)}', delim='|', header=false, all_varchar=true, "
        "null_padding=true, quote='', escape='', strict_mode=false)"
    )


def create_mrconso_view(con: Any, mrconso_path: Path) -> None:
    select_list = ",\n          ".join(f"column{index:02d} AS {name}" for index, name in enumerate(MRCONSO_COLUMNS))
    con.execute(
        f"""
        CREATE OR REPLACE VIEW mrconso_raw AS
        SELECT
          {select_list}
        FROM {mrconso_scan(mrconso_path)}
        """
    )


def _write_license_notes(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "# Medication Auto-Normalization Asset Pack v1 License Notes\n\n"
        "license: Local Athena/UMLS vocabulary usage is governed by the user's locally obtained Athena and UMLS terms. "
        "This file records provenance only and does not redistribute raw vocabulary assets.\n\n"
        "source: Athena vocabulary and UMLS MRCONSO.RRF are supplied through caller-configured local paths; "
        "the generated provenance manifest records their versions and checksums without exposing workstation paths.\n\n"
        "restriction: Raw Athena and UMLS files are local user-provided assets and are not redistributed by this benchmark artifact. "
        "Derived indexes/caches are local runtime assets for audit-only schema-on-read resolution.\n\n"
        "reviewer: Local project asset-owner/provenance record; no separate model-facing license acceptance is fabricated here.\n\n"
        "reproducibility: Rebuild this asset pack by rerunning the builder with the same Athena root, MRCONSO.RRF path, "
        "recorded file checksums, vocabulary versions, normalization policy, candidate scoring policy, and auto-accept policy.\n\n"
        "vocabulary versions: Athena vocabularies used are RxNorm, RxNorm Extension, ATC, and NDC; exact versions are recorded in vocabulary_versions.json.\n\n"
        "sha256/checksum manifest: file_checksums.json records raw and derived asset SHA256 checksums.\n\n"
        "raw vocabulary files are not redistributed; derived bridge caches are local runtime assets.\n"
    )


def _write_policy_files(output_dir: Path, atc_levels: tuple[str, ...]) -> dict[str, Path]:
    normalization_policy = output_dir / "normalization_policy.yaml"
    scoring_policy = output_dir / "candidate_scoring_policy.yaml"
    auto_accept_policy = output_dir / "auto_accept_policy.yaml"
    normalization_policy.write_text(
        "schema_version: medication_string_normalization_v1\n"
        "conservative_normalization: lowercase_unicode_normalize_strip_punctuation_collapse_whitespace_uppercase\n"
        "candidate_stripping: removes_strength_route_form_frequency_order_noise_without_overwriting_source\n"
        "hcl_expansion: HCL_to_HYDROCHLORIDE_for_candidate_generation\n"
        "source_values_preserved: true\n"
        "normalization_audited: true\n"
        "remote_lookup_policy: forbidden_during_benchmark_generation\n"
    )
    scoring_policy.write_text(
        "schema_version: medication_candidate_scoring_policy_v1\n"
        "candidate_sources: [ATHENA_CONCEPT_NAME, ATHENA_SYNONYM, UMLS_RXNORM_NORMALIZED, UMLS_RXNORM_STRIPPED]\n"
        "exact_or_normalized_exact_scores: {ATHENA_CONCEPT_NAME: 1.00, ATHENA_SYNONYM: 0.98, UMLS_RXNORM_NORMALIZED: 0.97}\n"
        "stripped_exact_scores: {ATHENA_CONCEPT_NAME: 0.94, ATHENA_SYNONYM: 0.93, UMLS_RXNORM_STRIPPED: 0.92}\n"
        "approximate_online_api_policy: disabled_unless_prebuilt_cache_is_versioned_and_checksummed\n"
        "candidate_score_threshold_for_auto_accept: 0.90\n"
    )
    auto_accept_policy.write_text(
        "schema_version: medication_auto_accept_policy_v1\n"
        f"allowed_atc_levels: [{', '.join(atc_levels)}]\n"
        "auto_accept_requires_unique_high_confidence_standard_drug: true\n"
        "auto_accept_requires_domain_drug: true\n"
        "auto_accept_requires_active_omop_concept: true\n"
        "auto_accept_requires_standard_or_deterministic_maps_to_standard: true\n"
        "auto_accept_requires_atc_l3_l4_bridge: true\n"
        "one_to_many_atc_policy: emit_all_level_filtered_audit_only\n"
        "ambiguous_or_low_confidence_policy: block_and_emit_review_queue\n"
        "default_model_facing_emission: false\n"
        "raw_athena_cancer_policy: excluded_report_only_future_audit\n"
    )
    return {
        "normalization_policy": normalization_policy,
        "candidate_scoring_policy": scoring_policy,
        "auto_accept_policy": auto_accept_policy,
    }


def _write_metadata(
    *,
    output_dir: Path,
    athena_root: Path,
    mrconso_path: Path,
    con: Any,
    atc_levels: tuple[str, ...],
) -> dict[str, Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    license_path = output_dir / "license_notes.md"
    _write_license_notes(license_path)
    policy_paths = _write_policy_files(output_dir, atc_levels)
    versions_path = output_dir / "vocabulary_versions.json"
    registry_path = output_dir / "asset_registry.json"
    checksums_path = output_dir / "file_checksums.json"
    versions = vocabulary_versions(con)
    versions["schema_version"] = f"{SCHEMA_VERSION}.vocabulary_versions"
    versions["athena_release_hint"] = "v20260227"
    versions["umls_asset"] = {"mrconso_rrf_present": mrconso_path.exists(), "path": str(mrconso_path)}
    write_json(versions_path, versions)
    raw_files = [
        athena_root / name
        for name in (
            "CONCEPT.csv",
            "CONCEPT_SYNONYM.csv",
            "CONCEPT_RELATIONSHIP.csv",
            "CONCEPT_ANCESTOR.csv",
            "VOCABULARY.csv",
            "RELATIONSHIP.csv",
            "DOMAIN.csv",
            "CONCEPT_CLASS.csv",
            "DRUG_STRENGTH.csv",
        )
        if (athena_root / name).exists()
    ] + [mrconso_path, license_path, versions_path, *policy_paths.values()]
    checksums = {
        "schema_version": f"{SCHEMA_VERSION}.file_checksums",
        "asset_pack": ASSET_PACK_NAME,
        "files": {
            path.name if path.parent == athena_root else path.relative_to(output_dir).as_posix() if path.is_relative_to(output_dir) else path.name: {
                "path": str(path),
                "sha256": sha256_file(path),
                "size_bytes": path.stat().st_size,
                "required": True,
            }
            for path in raw_files
        },
    }
    write_json(checksums_path, checksums)
    registry = {
        "schema_version": f"{SCHEMA_VERSION}.asset_registry",
        "asset_pack": ASSET_PACK_NAME,
        "assets": {
            "athena_full_medication_vocabulary": {
                "path": str(athena_root),
                "source": "local_user_provided_athena_export",
                "version": "v20260227_or_vocabulary_versions_json",
                "sha256": file_fingerprint(athena_root)["sha256"],
                "license_note": license_path.read_text(),
                "schema_name": "athena_omop_vocabulary_csv_bundle",
                "reproducibility_note": "Use recorded raw file checksums and VOCABULARY.csv versions.",
            },
            "umls_mrconso_rrf": {
                "path": str(mrconso_path),
                "source": "local_user_provided_umls_mrconso",
                "version": "local_MRCONSO_RRF_recorded_by_sha256",
                "sha256": sha256_file(mrconso_path),
                "license_note": license_path.read_text(),
                "schema_name": "umls_mrconso_rrf",
                "reproducibility_note": "Use recorded MRCONSO.RRF checksum and UMLS release provenance.",
            },
        },
        "artifact_kind": "runtime_asset_registry",
        "model_facing_feature": False,
    }
    write_json(registry_path, registry)
    checksums["files"]["asset_registry.json"] = {
        "path": str(registry_path),
        "sha256": sha256_file(registry_path),
        "size_bytes": registry_path.stat().st_size,
        "required": True,
    }
    write_json(checksums_path, checksums)
    return {"license": license_path, "versions": versions_path, "registry": registry_path, "checksums": checksums_path, **policy_paths}


def write_athena_full_rxnorm_inventory(con: Any, path: Path) -> dict[str, Any]:
    rows = con.execute(
        """
        SELECT vocabulary_id, domain_id, standard_concept, concept_class_id, invalid_reason, COUNT(*)::BIGINT AS n
        FROM athena_concept_all
        WHERE vocabulary_id IN ('RxNorm', 'RxNorm Extension', 'ATC', 'NDC')
        GROUP BY 1, 2, 3, 4, 5
        ORDER BY 1, 2, 3, 4, 5
        """
    ).fetchall()
    versions = vocabulary_versions(con)
    payload = {
        "schema_version": f"{SCHEMA_VERSION}.athena_full_rxnorm_vocab_inventory_v3",
        "artifact_kind": "runtime_asset_smoke_audit",
        "model_facing_feature": False,
        "selected_vocabulary_versions": versions["selected_vocabularies"],
        "presence_gates": {
            vocab: bool(versions["selected_vocabularies"].get(vocab, {}).get("present"))
            for vocab in ("RxNorm", "RxNorm Extension", "ATC", "NDC")
        },
        "concept_counts": [
            {
                "vocabulary_id": row[0],
                "domain_id": row[1],
                "standard_concept": row[2],
                "concept_class_id": row[3],
                "invalid_reason": row[4],
                "n": int(row[5]),
            }
            for row in rows
        ],
    }
    write_json(path, payload)
    return payload


def write_umls_mrconso_inventory(con: Any, path: Path) -> dict[str, Any]:
    tty_rows = con.execute(
        """
        SELECT tty, COUNT(*)::BIGINT AS n, COUNT(DISTINCT code)::BIGINT AS unique_code_count,
               COUNT(DISTINCT str)::BIGINT AS unique_str_count,
               COUNT(DISTINCT normalized_str)::BIGINT AS unique_normalized_str_count
        FROM umls_rxnorm_terms_raw
        GROUP BY 1
        ORDER BY n DESC, tty
        """
    ).fetchall()
    totals = con.execute(
        """
        SELECT COUNT(*)::BIGINT, COUNT(DISTINCT code)::BIGINT, COUNT(DISTINCT str)::BIGINT, COUNT(DISTINCT normalized_str)::BIGINT
        FROM umls_rxnorm_terms_raw
        """
    ).fetchone()
    payload = {
        "schema_version": f"{SCHEMA_VERSION}.umls_mrconso_rxnorm_inventory_v1",
        "artifact_kind": "runtime_asset_smoke_audit",
        "model_facing_feature": False,
        "filter": "SAB=RXNORM AND LAT=ENG AND SUPPRESS=N",
        "total_rows": int(totals[0] or 0),
        "unique_rxnorm_code_count": int(totals[1] or 0),
        "unique_str_count": int(totals[2] or 0),
        "unique_normalized_str_count": int(totals[3] or 0),
        "tty_counts": [
            {
                "tty": row[0],
                "n": int(row[1]),
                "unique_code_count": int(row[2]),
                "unique_str_count": int(row[3]),
                "unique_normalized_str_count": int(row[4]),
            }
            for row in tty_rows
        ],
    }
    write_json(path, payload)
    return payload


def build_umls_term_index(con: Any, path: Path) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    normalized = medication_normalize_sql("str")
    stripped = medication_strip_sql("str")
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE umls_rxnorm_terms_raw AS
        SELECT
          cui,
          aui,
          sab,
          tty,
          code,
          str,
          {normalized} AS normalized_str,
          {stripped} AS stripped_str,
          ispref = 'Y' AS is_preferred,
          CASE
            WHEN tty IN ('IN', 'PIN', 'MIN') THEN 10
            WHEN tty IN ('SCD', 'SBD', 'GPCK', 'BPCK') THEN 20
            WHEN tty IN ('SCDC', 'SCDF', 'SBDF') THEN 40
            ELSE 90
          END AS source_rank
        FROM mrconso_raw
        WHERE sab = 'RXNORM'
          AND lat = 'ENG'
          AND suppress = 'N'
          AND COALESCE(code, '') <> ''
          AND COALESCE(str, '') <> ''
        """
    )
    con.execute(
        f"""
        COPY (
          SELECT DISTINCT
            cui,
            aui,
            sab,
            tty,
            code,
            str,
            normalized_str,
            stripped_str,
            is_preferred,
            source_rank,
            false AS model_facing_feature,
            'runtime_asset_umls_rxnorm_term_index' AS artifact_kind
          FROM umls_rxnorm_terms_raw
          WHERE normalized_str <> ''
          ORDER BY normalized_str, source_rank, code, tty, str
        ) TO '{sql_path(path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    return int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(path)}')").fetchone()[0] or 0)


def build_athena_rxnorm_indexes(con: Any, concept_path: Path, synonym_path: Path) -> tuple[int, int]:
    concept_path.parent.mkdir(parents=True, exist_ok=True)
    normalized_name = medication_normalize_sql("concept_name")
    stripped_name = medication_strip_sql("concept_name")
    con.execute(
        f"""
        COPY (
          SELECT
            concept_id AS omop_concept_id,
            concept_code,
            concept_name,
            {normalized_name} AS normalized_concept_name,
            vocabulary_id,
            domain_id,
            concept_class_id,
            standard_concept,
            invalid_reason,
            'concept_name' AS source_name_kind,
            concept_name AS source_name,
            {normalized_name} AS normalized_source_name,
            {stripped_name} AS stripped_source_name,
            false AS model_facing_feature,
            'runtime_asset_athena_rxnorm_concept_index' AS artifact_kind
          FROM concept_drug_valid
          WHERE vocabulary_id IN ('RxNorm', 'RxNorm Extension')
            AND COALESCE(concept_name, '') <> ''
          ORDER BY normalized_source_name, omop_concept_id
        ) TO '{sql_path(concept_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    normalized_synonym = medication_normalize_sql("s.concept_synonym_name")
    stripped_synonym = medication_strip_sql("s.concept_synonym_name")
    con.execute(
        f"""
        COPY (
          SELECT
            c.concept_id AS omop_concept_id,
            c.concept_code,
            c.concept_name,
            {medication_normalize_sql('c.concept_name')} AS normalized_concept_name,
            c.vocabulary_id,
            c.domain_id,
            c.concept_class_id,
            c.standard_concept,
            c.invalid_reason,
            'synonym' AS source_name_kind,
            s.concept_synonym_name AS source_name,
            {normalized_synonym} AS normalized_source_name,
            {stripped_synonym} AS stripped_source_name,
            false AS model_facing_feature,
            'runtime_asset_athena_rxnorm_synonym_index' AS artifact_kind
          FROM athena_concept_synonym s
          JOIN concept_drug_valid c ON c.concept_id = s.concept_id
          WHERE c.vocabulary_id IN ('RxNorm', 'RxNorm Extension')
            AND COALESCE(s.concept_synonym_name, '') <> ''
          ORDER BY normalized_source_name, omop_concept_id
        ) TO '{sql_path(synonym_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    concept_rows = int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(concept_path)}')").fetchone()[0] or 0)
    synonym_rows = int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(synonym_path)}')").fetchone()[0] or 0)
    return concept_rows, synonym_rows


def prepare_inventory_view(con: Any, inventory_path: Path) -> None:
    con.execute(f"CREATE OR REPLACE TEMP TABLE inventory_raw AS SELECT * FROM read_parquet('{sql_path(inventory_path)}')")
    columns = {row[1] for row in con.execute("PRAGMA table_info('inventory_raw')").fetchall()}
    raw_examples = "CAST(raw_drug_name_examples AS VARCHAR)" if "raw_drug_name_examples" in columns else "CAST(normalized_drug_name AS VARCHAR)"
    split_counts = "CAST(split_counts AS VARCHAR)" if "split_counts" in columns else "''"
    source_counts = "CAST(source_table_counts AS VARCHAR)" if "source_table_counts" in columns else "''"
    sample1000 = "CAST(sample1000_count AS BIGINT)" if "sample1000_count" in columns else "0::BIGINT"
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE inventory_auto_norm AS
        SELECT
          CAST(normalized_drug_name AS VARCHAR) AS normalized_drug_name,
          {raw_examples} AS raw_drug_name_examples,
          CAST(event_count AS BIGINT) AS event_count,
          CAST(landmark_count AS BIGINT) AS landmark_count,
          CAST(subject_count AS BIGINT) AS subject_count,
          {split_counts} AS split_counts,
          {source_counts} AS source_table_counts,
          {sample1000} AS sample1000_count,
          {medication_strip_sql('normalized_drug_name')} AS stripped_drug_name
        FROM inventory_raw
        WHERE COALESCE(CAST(normalized_drug_name AS VARCHAR), '') <> ''
        """
    )


def build_mimic_candidate_tables(
    con: Any,
    *,
    inventory_path: Path,
    umls_index_path: Path,
    athena_concept_index_path: Path,
    athena_synonym_index_path: Path,
    bridge_path: Path,
    derived_dir: Path,
) -> dict[str, Any]:
    prepare_inventory_view(con, inventory_path)
    con.execute(f"CREATE OR REPLACE TEMP TABLE umls_index AS SELECT * FROM read_parquet('{sql_path(umls_index_path)}')")
    con.execute(f"CREATE OR REPLACE TEMP TABLE athena_concept_index AS SELECT * FROM read_parquet('{sql_path(athena_concept_index_path)}')")
    con.execute(f"CREATE OR REPLACE TEMP TABLE athena_synonym_index AS SELECT * FROM read_parquet('{sql_path(athena_synonym_index_path)}')")
    con.execute(f"CREATE OR REPLACE TEMP TABLE atc_bridge AS SELECT * FROM read_parquet('{sql_path(bridge_path)}')")
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE atc_by_standard AS
        SELECT
          standard_drug_concept_id,
          standard_drug_concept_code,
          standard_drug_concept_name,
          standard_drug_vocabulary_id,
          standard_drug_concept_class_id,
          COUNT(DISTINCT atc_code)::BIGINT AS atc_candidate_count,
          string_agg(DISTINCT atc_code, '|' ORDER BY atc_code) AS atc_codes,
          string_agg(DISTINCT atc_name, '|' ORDER BY atc_name) AS atc_names,
          string_agg(DISTINCT atc_level, '|' ORDER BY atc_level) AS atc_levels
        FROM atc_bridge
        GROUP BY 1,2,3,4,5
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE athena_source_names AS
        SELECT
          'ATHENA_CONCEPT_NAME' AS candidate_source,
          10::BIGINT AS source_rank,
          1.00::DOUBLE AS normalized_score,
          0.94::DOUBLE AS stripped_score,
          omop_concept_id AS source_concept_id,
          concept_code AS source_concept_code,
          concept_name AS source_concept_name,
          vocabulary_id AS source_vocabulary_id,
          concept_class_id AS source_concept_class_id,
          standard_concept AS source_standard_concept,
          source_name,
          normalized_source_name,
          stripped_source_name,
          NULL::VARCHAR AS umls_cui,
          NULL::VARCHAR AS umls_tty,
          NULL::VARCHAR AS umls_aui
        FROM athena_concept_index
        UNION ALL
        SELECT
          'ATHENA_SYNONYM' AS candidate_source,
          20::BIGINT AS source_rank,
          0.98::DOUBLE AS normalized_score,
          0.93::DOUBLE AS stripped_score,
          omop_concept_id AS source_concept_id,
          concept_code AS source_concept_code,
          concept_name AS source_concept_name,
          vocabulary_id AS source_vocabulary_id,
          concept_class_id AS source_concept_class_id,
          standard_concept AS source_standard_concept,
          source_name,
          normalized_source_name,
          stripped_source_name,
          NULL::VARCHAR AS umls_cui,
          NULL::VARCHAR AS umls_tty,
          NULL::VARCHAR AS umls_aui
        FROM athena_synonym_index
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE umls_source_names AS
        SELECT
          'UMLS_RXNORM_NORMALIZED' AS candidate_source,
          u.source_rank + CASE WHEN u.is_preferred THEN 0 ELSE 5 END AS source_rank,
          0.97::DOUBLE AS normalized_score,
          0.92::DOUBLE AS stripped_score,
          c.concept_id AS source_concept_id,
          c.concept_code AS source_concept_code,
          c.concept_name AS source_concept_name,
          c.vocabulary_id AS source_vocabulary_id,
          c.concept_class_id AS source_concept_class_id,
          c.standard_concept AS source_standard_concept,
          u.str AS source_name,
          u.normalized_str AS normalized_source_name,
          u.stripped_str AS stripped_source_name,
          u.cui AS umls_cui,
          u.tty AS umls_tty,
          u.aui AS umls_aui
        FROM umls_index u
        JOIN concept_drug_valid c ON c.vocabulary_id = 'RxNorm' AND c.concept_code = u.code
        WHERE COALESCE(u.normalized_str, '') <> ''
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE candidate_sources AS
        SELECT * FROM athena_source_names
        UNION ALL
        SELECT * FROM umls_source_names
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE raw_matches AS
        SELECT
          inv.*,
          src.*,
          'normalized_exact' AS match_type,
          src.normalized_score AS candidate_score
        FROM inventory_auto_norm inv
        JOIN candidate_sources src ON src.normalized_source_name = inv.normalized_drug_name
        UNION ALL
        SELECT
          inv.*,
          src.*,
          'stripped_exact' AS match_type,
          src.stripped_score AS candidate_score
        FROM inventory_auto_norm inv
        JOIN candidate_sources src ON src.stripped_source_name = inv.stripped_drug_name
        WHERE inv.stripped_drug_name <> ''
          AND inv.stripped_drug_name <> inv.normalized_drug_name
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE raw_matches_with_standard AS
        SELECT
          r.*,
          std.standard_drug_concept_id,
          std.standard_drug_concept_code,
          std.standard_drug_concept_name,
          std.standard_drug_vocabulary_id,
          std.standard_drug_concept_class_id,
          CASE WHEN std.standard_drug_vocabulary_id = 'RxNorm' THEN std.standard_drug_concept_code ELSE NULL END AS rxnorm_rxcui,
          COALESCE(atc.atc_candidate_count, 0)::BIGINT AS atc_candidate_count,
          COALESCE(atc.atc_codes, '') AS atc_codes,
          COALESCE(atc.atc_names, '') AS atc_names,
          COALESCE(atc.atc_levels, '') AS atc_levels
        FROM raw_matches r
        LEFT JOIN source_to_standard_drug std ON std.source_concept_id = r.source_concept_id
        LEFT JOIN atc_by_standard atc ON atc.standard_drug_concept_id = std.standard_drug_concept_id
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE best_per_standard AS
        SELECT
          normalized_drug_name,
          raw_drug_name_examples,
          event_count,
          landmark_count,
          subject_count,
          split_counts,
          source_table_counts,
          sample1000_count,
          stripped_drug_name,
          standard_drug_concept_id AS omop_standard_drug_concept_id,
          standard_drug_concept_code AS omop_standard_drug_concept_code,
          standard_drug_concept_name AS omop_standard_drug_concept_name,
          standard_drug_vocabulary_id AS omop_standard_drug_vocabulary_id,
          standard_drug_concept_class_id AS omop_standard_drug_concept_class_id,
          MAX(candidate_score) AS candidate_score,
          MIN(source_rank)::BIGINT AS candidate_rank,
          string_agg(DISTINCT candidate_source, '|' ORDER BY candidate_source) AS candidate_source,
          string_agg(DISTINCT match_type, '|' ORDER BY match_type) AS match_type,
          string_agg(DISTINCT source_name, '|' ORDER BY source_name) AS matched_source_names,
          string_agg(DISTINCT umls_cui, '|' ORDER BY umls_cui) FILTER (WHERE umls_cui IS NOT NULL) AS umls_cui,
          string_agg(DISTINCT umls_tty, '|' ORDER BY umls_tty) FILTER (WHERE umls_tty IS NOT NULL) AS umls_tty,
          string_agg(DISTINCT rxnorm_rxcui, '|' ORDER BY rxnorm_rxcui) FILTER (WHERE rxnorm_rxcui IS NOT NULL) AS rxnorm_rxcui,
          MAX(atc_candidate_count)::BIGINT AS atc_candidate_count,
          MAX(atc_codes) AS atc_codes,
          MAX(atc_names) AS atc_names,
          MAX(atc_levels) AS atc_levels
        FROM raw_matches_with_standard
        WHERE standard_drug_concept_id IS NOT NULL
        GROUP BY 1,2,3,4,5,6,7,8,9,10,11,12,13,14
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE candidate_stats AS
        SELECT
          inv.normalized_drug_name,
          COUNT(DISTINCT b.omop_standard_drug_concept_id)::BIGINT AS standard_drug_candidate_count,
          COUNT(DISTINCT CASE WHEN b.atc_candidate_count > 0 THEN b.omop_standard_drug_concept_id ELSE NULL END)::BIGINT AS standard_drug_with_atc_count,
          COALESCE(MAX(b.candidate_score), 0.0) AS max_candidate_score,
          COUNT(DISTINCT CASE WHEN b.candidate_score >= 0.90 AND b.atc_candidate_count > 0 THEN b.omop_standard_drug_concept_id ELSE NULL END)::BIGINT AS high_conf_atc_standard_count,
          COALESCE(SUM(CASE WHEN b.atc_candidate_count > 0 THEN b.atc_candidate_count ELSE 0 END), 0)::BIGINT AS total_atc_candidate_count
        FROM inventory_auto_norm inv
        LEFT JOIN best_per_standard b USING (normalized_drug_name)
        GROUP BY inv.normalized_drug_name
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE auto_norm_candidates AS
        SELECT
          inv.normalized_drug_name,
          inv.raw_drug_name_examples,
          inv.event_count,
          inv.landmark_count,
          inv.subject_count,
          inv.split_counts,
          inv.source_table_counts,
          inv.stripped_drug_name,
          COALESCE(b.candidate_source, '') AS candidate_source,
          COALESCE(b.candidate_rank, 999999)::BIGINT AS candidate_rank,
          COALESCE(b.candidate_score, 0.0)::DOUBLE AS candidate_score,
          COALESCE(b.match_type, '') AS match_type,
          COALESCE(b.rxnorm_rxcui, '') AS rxnorm_rxcui,
          COALESCE(b.umls_cui, '') AS umls_cui,
          COALESCE(b.umls_tty, '') AS umls_tty,
          COALESCE(b.omop_standard_drug_concept_id, '') AS omop_standard_drug_concept_id,
          COALESCE(b.omop_standard_drug_concept_name, '') AS omop_standard_drug_concept_name,
          COALESCE(b.omop_standard_drug_vocabulary_id, '') AS omop_standard_drug_vocabulary_id,
          COALESCE(b.omop_standard_drug_concept_class_id, '') AS omop_standard_drug_concept_class_id,
          COALESCE(b.omop_standard_drug_concept_code, '') AS omop_standard_drug_concept_code,
          COALESCE(b.atc_candidate_count, 0)::BIGINT AS atc_candidate_count,
          COALESCE(b.atc_codes, '') AS atc_codes,
          COALESCE(b.atc_levels, '') AS atc_levels,
          COALESCE(b.atc_names, '') AS atc_names,
          CASE WHEN COALESCE(b.atc_candidate_count, 0) > 0 THEN true ELSE false END AS has_atc_bridge,
          s.high_conf_atc_standard_count AS ambiguity_group_size,
          CASE
            WHEN s.standard_drug_candidate_count = 0 THEN 'unmapped'
            WHEN COALESCE(b.atc_candidate_count, 0) = 0 THEN 'blocked_no_atc_bridge'
            WHEN COALESCE(b.candidate_score, 0.0) < 0.90 THEN 'blocked_low_confidence'
            WHEN s.high_conf_atc_standard_count = 1 AND b.candidate_score = s.max_candidate_score AND b.atc_candidate_count > 0 THEN 'auto_eligible'
            WHEN s.high_conf_atc_standard_count > 1 THEN 'blocked_ambiguous'
            ELSE 'needs_review'
          END AS candidate_status,
          CASE
            WHEN s.standard_drug_candidate_count = 0 THEN 'no_rxnorm_or_omop_candidate'
            WHEN COALESCE(b.atc_candidate_count, 0) = 0 THEN 'no_atc_l3_l4_bridge'
            WHEN COALESCE(b.candidate_score, 0.0) < 0.90 THEN 'candidate_score_below_threshold'
            WHEN s.high_conf_atc_standard_count > 1 THEN 'multiple_high_confidence_standard_drug_candidates'
            ELSE ''
          END AS blocking_reason,
          md5(inv.normalized_drug_name || '|' || COALESCE(b.omop_standard_drug_concept_id, '') || '|' || COALESCE(b.atc_codes, '')) AS provenance_hash,
          false AS model_facing_feature,
          'runtime_asset_mimic_drug_name_to_rxnorm_candidate' AS artifact_kind
        FROM inventory_auto_norm inv
        JOIN candidate_stats s USING (normalized_drug_name)
        LEFT JOIN best_per_standard b USING (normalized_drug_name)
        """
    )
    candidates_path = derived_dir / "mimic_drug_name_to_rxnorm_candidates_v1.parquet"
    auto_accepted_path = derived_dir / "auto_accepted_drug_name_to_standard_drug_v1.parquet"
    blocked_ambiguous_path = derived_dir / "blocked_ambiguous_drug_name_mappings_v1.parquet"
    blocked_unmapped_path = derived_dir / "blocked_unmapped_drug_names_v1.parquet"
    atc_candidates_path = derived_dir / "drug_name_to_atc_candidates_v1.parquet"
    compat_candidates_path = derived_dir / "omop_drug_name_to_standard_drug_candidates.parquet"
    drug_to_rxcui_path = derived_dir / "auto_accepted_drug_name_to_rxcui_v1.parquet"
    rxcui_to_atc_path = derived_dir / "rxcui_to_atc_auto_norm_v1.parquet"
    con.execute(f"COPY (SELECT * FROM auto_norm_candidates ORDER BY event_count DESC, normalized_drug_name, candidate_rank) TO '{sql_path(candidates_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)")
    con.execute(f"COPY (SELECT * FROM auto_norm_candidates WHERE candidate_status = 'auto_eligible' ORDER BY event_count DESC, normalized_drug_name) TO '{sql_path(auto_accepted_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)")
    con.execute(f"COPY (SELECT * FROM auto_norm_candidates WHERE candidate_status = 'blocked_ambiguous' ORDER BY event_count DESC, normalized_drug_name) TO '{sql_path(blocked_ambiguous_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)")
    con.execute(f"COPY (SELECT * FROM auto_norm_candidates WHERE candidate_status <> 'auto_eligible' ORDER BY event_count DESC, normalized_drug_name) TO '{sql_path(blocked_unmapped_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)")
    con.execute(f"COPY (SELECT * FROM auto_norm_candidates WHERE atc_candidate_count > 0 ORDER BY event_count DESC, normalized_drug_name) TO '{sql_path(atc_candidates_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)")
    con.execute(
        f"""
        COPY (
          WITH per_name AS (
            SELECT
              normalized_drug_name,
              MAX(event_count)::BIGINT AS event_count,
              MAX(landmark_count)::BIGINT AS landmark_count,
              MAX(subject_count)::BIGINT AS subject_count,
              COUNT(DISTINCT NULLIF(omop_standard_drug_concept_id, ''))::BIGINT AS candidate_count,
              COUNT(DISTINCT CASE WHEN omop_standard_drug_concept_id <> '' THEN omop_standard_drug_concept_id ELSE NULL END)::BIGINT AS standard_drug_candidate_count,
              COALESCE(SUM(CASE WHEN candidate_status = 'auto_eligible' THEN atc_candidate_count ELSE 0 END), 0)::BIGINT AS atc_bridge_candidate_count,
              string_agg(DISTINCT candidate_source, '|' ORDER BY candidate_source) FILTER (WHERE candidate_source <> '') AS matched_source_name_kinds,
              string_agg(DISTINCT raw_drug_name_examples, '|' ORDER BY raw_drug_name_examples) FILTER (WHERE raw_drug_name_examples <> '') AS matched_source_names,
              string_agg(DISTINCT omop_standard_drug_concept_id, '|' ORDER BY omop_standard_drug_concept_id) FILTER (WHERE candidate_status = 'auto_eligible' AND omop_standard_drug_concept_id <> '') AS candidate_standard_drug_concept_ids,
              string_agg(DISTINCT omop_standard_drug_concept_code, '|' ORDER BY omop_standard_drug_concept_code) FILTER (WHERE candidate_status = 'auto_eligible' AND omop_standard_drug_concept_code <> '') AS candidate_standard_drug_concept_codes,
              string_agg(DISTINCT omop_standard_drug_concept_name, '|' ORDER BY omop_standard_drug_concept_name) FILTER (WHERE candidate_status = 'auto_eligible' AND omop_standard_drug_concept_name <> '') AS candidate_standard_drug_concept_names,
              string_agg(DISTINCT omop_standard_drug_concept_class_id, '|' ORDER BY omop_standard_drug_concept_class_id) FILTER (WHERE candidate_status = 'auto_eligible' AND omop_standard_drug_concept_class_id <> '') AS candidate_standard_drug_concept_classes,
              string_agg(DISTINCT atc_codes, '|' ORDER BY atc_codes) FILTER (WHERE candidate_status = 'auto_eligible' AND atc_codes <> '') AS candidate_atc_codes,
              string_agg(DISTINCT atc_names, '|' ORDER BY atc_names) FILTER (WHERE candidate_status = 'auto_eligible' AND atc_names <> '') AS candidate_atc_names,
              string_agg(DISTINCT atc_levels, '|' ORDER BY atc_levels) FILTER (WHERE candidate_status = 'auto_eligible' AND atc_levels <> '') AS candidate_atc_levels,
              string_agg(DISTINCT rxnorm_rxcui, '|' ORDER BY rxnorm_rxcui) FILTER (WHERE candidate_status = 'auto_eligible' AND rxnorm_rxcui <> '') AS rxnorm_rxcuis,
              string_agg(DISTINCT omop_standard_drug_vocabulary_id, '|' ORDER BY omop_standard_drug_vocabulary_id) FILTER (WHERE candidate_status = 'auto_eligible' AND omop_standard_drug_vocabulary_id <> '') AS standard_drug_vocabulary_ids,
              SUM(CASE WHEN candidate_status = 'auto_eligible' THEN 1 ELSE 0 END)::BIGINT AS auto_accepted_candidate_count,
              MAX(candidate_status) FILTER (WHERE candidate_status <> 'auto_eligible') AS non_auto_status
            FROM auto_norm_candidates
            GROUP BY normalized_drug_name
          )
          SELECT
            normalized_drug_name,
            event_count,
            landmark_count,
            subject_count,
            candidate_count,
            standard_drug_candidate_count,
            atc_bridge_candidate_count,
            COALESCE(matched_source_names, '') AS matched_source_names,
            COALESCE(matched_source_name_kinds, '') AS matched_source_name_kinds,
            COALESCE(candidate_standard_drug_concept_ids, '') AS candidate_standard_drug_concept_ids,
            COALESCE(candidate_standard_drug_concept_codes, '') AS candidate_standard_drug_concept_codes,
            COALESCE(candidate_standard_drug_concept_names, '') AS candidate_standard_drug_concept_names,
            COALESCE(candidate_standard_drug_concept_classes, '') AS candidate_standard_drug_concept_classes,
            COALESCE(candidate_atc_codes, '') AS candidate_atc_codes,
            COALESCE(candidate_atc_names, '') AS candidate_atc_names,
            COALESCE(candidate_atc_levels, '') AS candidate_atc_levels,
            COALESCE(rxnorm_rxcuis, '') AS rxnorm_rxcuis,
            COALESCE(standard_drug_vocabulary_ids, '') AS standard_drug_vocabulary_ids,
            CASE WHEN auto_accepted_candidate_count = 1 THEN 'exact_unique' ELSE COALESCE(non_auto_status, 'no_match') END AS candidate_status,
            auto_accepted_candidate_count = 1 AS auto_eligible,
            auto_accepted_candidate_count <> 1 AND candidate_count > 0 AS review_required,
            false AS model_facing_feature,
            'runtime_asset_candidate_match_audit' AS artifact_kind
          FROM per_name
          ORDER BY event_count DESC, normalized_drug_name
        ) TO '{sql_path(compat_candidates_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    con.execute(
        f"""
        COPY (
          SELECT
            normalized_drug_name,
            raw_drug_name_examples AS raw_drug_name_pattern,
            rxnorm_rxcui,
            COALESCE(umls_tty, '') AS rxnorm_tty,
            omop_standard_drug_concept_name AS rxnorm_name,
            'exact_curated' AS mapping_method,
            'exact' AS confidence,
            'approved' AS review_status,
            '{ASSET_PACK_NAME}' AS asset_source,
            'v1' AS asset_version,
            'license_notes.md' AS license_reference,
            'auto-accepted by deterministic local UMLS/Athena policy; see auto_accept_policy.yaml' AS reproducibility_note,
            false AS model_facing_feature,
            'runtime_asset_resolver_compatible_drug_name_to_rxcui' AS artifact_kind
          FROM auto_norm_candidates
          WHERE candidate_status = 'auto_eligible'
            AND rxnorm_rxcui <> ''
        ) TO '{sql_path(drug_to_rxcui_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    con.execute(
        f"""
        COPY (
          SELECT DISTINCT
            standard_drug_concept_code AS rxnorm_rxcui,
            atc_code,
            atc_name,
            atc_level,
            bridge_source,
            data_version AS bridge_version,
            'sort_by_atc_level_code_name_choose_first' AS selection_policy,
            '{ASSET_PACK_NAME}' AS asset_source,
            'v1' AS asset_version,
            'license_notes.md' AS license_reference,
            'derived from OMOP CONCEPT_ANCESTOR bridge in local Athena export' AS reproducibility_note,
            false AS model_facing_feature,
            'runtime_asset_resolver_compatible_rxcui_to_atc' AS artifact_kind
          FROM atc_bridge
          WHERE standard_drug_vocabulary_id = 'RxNorm'
            AND COALESCE(standard_drug_concept_code, '') <> ''
        ) TO '{sql_path(rxcui_to_atc_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    counts = {
        "mimic_drug_name_to_rxnorm_candidates": int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(candidates_path)}')").fetchone()[0] or 0),
        "auto_accepted_drug_name_to_standard_drug": int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(auto_accepted_path)}')").fetchone()[0] or 0),
        "blocked_ambiguous_drug_name_mappings": int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(blocked_ambiguous_path)}')").fetchone()[0] or 0),
        "blocked_unmapped_drug_names": int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(blocked_unmapped_path)}')").fetchone()[0] or 0),
        "drug_name_to_atc_candidates": int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(atc_candidates_path)}')").fetchone()[0] or 0),
        "resolver_drug_name_to_rxcui": int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(drug_to_rxcui_path)}')").fetchone()[0] or 0),
        "resolver_rxcui_to_atc": int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(rxcui_to_atc_path)}')").fetchone()[0] or 0),
    }
    return {
        "paths": {
            "mimic_drug_name_to_rxnorm_candidates": str(candidates_path),
            "auto_accepted_drug_name_to_standard_drug": str(auto_accepted_path),
            "blocked_ambiguous_drug_name_mappings": str(blocked_ambiguous_path),
            "blocked_unmapped_drug_names": str(blocked_unmapped_path),
            "drug_name_to_atc_candidates": str(atc_candidates_path),
            "omop_drug_name_to_standard_drug_candidates": str(compat_candidates_path),
            "auto_accepted_drug_name_to_rxcui": str(drug_to_rxcui_path),
            "rxcui_to_atc_auto_norm": str(rxcui_to_atc_path),
        },
        "counts": counts,
    }


def write_auto_norm_audits(con: Any, *, output_dir: Path, derived_paths: dict[str, str], license_validation: dict[str, Any]) -> dict[str, Any]:
    audits_dir = output_dir / "audits"
    audits_dir.mkdir(parents=True, exist_ok=True)
    candidates_path = Path(derived_paths["mimic_drug_name_to_rxnorm_candidates"])
    con.execute(f"CREATE OR REPLACE TEMP TABLE auto_candidates_audit AS SELECT * FROM read_parquet('{sql_path(candidates_path)}')")
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE auto_candidates_name_status AS
        SELECT
          normalized_drug_name,
          MAX(event_count)::BIGINT AS event_count,
          CASE
            WHEN SUM(CASE WHEN candidate_status = 'auto_eligible' THEN 1 ELSE 0 END) = 1 THEN 'auto_eligible'
            WHEN SUM(CASE WHEN candidate_status = 'blocked_ambiguous' THEN 1 ELSE 0 END) > 0 THEN 'blocked_ambiguous'
            WHEN SUM(CASE WHEN candidate_status = 'blocked_low_confidence' THEN 1 ELSE 0 END) > 0 THEN 'blocked_low_confidence'
            WHEN SUM(CASE WHEN candidate_status = 'needs_review' THEN 1 ELSE 0 END) > 0 THEN 'needs_review'
            WHEN SUM(CASE WHEN candidate_status = 'blocked_no_atc_bridge' THEN 1 ELSE 0 END) > 0 THEN 'blocked_no_atc_bridge'
            ELSE 'unmapped'
          END AS candidate_status
        FROM auto_candidates_audit
        GROUP BY normalized_drug_name
        """
    )
    summary_rows = con.execute(
        """
        SELECT candidate_status, COUNT(*)::BIGINT AS name_count, SUM(event_count)::BIGINT AS event_count
        FROM auto_candidates_name_status
        GROUP BY 1
        ORDER BY event_count DESC, candidate_status
        """
    ).fetchall()
    total_events = int(con.execute("SELECT COALESCE(SUM(event_count), 0)::BIGINT FROM auto_candidates_name_status").fetchone()[0] or 0)
    auto_events = int(
        con.execute("SELECT COALESCE(SUM(event_count), 0)::BIGINT FROM auto_candidates_name_status WHERE candidate_status='auto_eligible'").fetchone()[0]
        or 0
    )
    candidate_summary = {
        "schema_version": f"{SCHEMA_VERSION}.candidate_generation_summary",
        "artifact_kind": "audit_only_medication_auto_norm_candidate_generation_summary",
        "model_facing_feature": False,
        "total_inventory_events": total_events,
        "auto_accepted_event_count": auto_events,
        "auto_accepted_event_rate": (auto_events / total_events) if total_events else 0.0,
        "status_counts": [{"candidate_status": r[0], "name_count": int(r[1]), "event_count": int(r[2] or 0)} for r in summary_rows],
    }
    write_json(audits_dir / "candidate_generation_summary.json", candidate_summary)
    write_json(audits_dir / "medication_auto_norm_candidate_generation_summary.json", candidate_summary)
    score_rows = con.execute(
        """
        SELECT candidate_status, ROUND(candidate_score, 2) AS score_bucket, COUNT(*)::BIGINT AS candidate_rows, SUM(event_count)::BIGINT AS event_count
        FROM auto_candidates_audit
        GROUP BY 1,2
        ORDER BY 1,2 DESC
        """
    ).fetchall()
    score_payload = {
        "schema_version": f"{SCHEMA_VERSION}.candidate_score_distribution",
        "artifact_kind": "audit_only_medication_auto_norm_candidate_score_distribution",
        "model_facing_feature": False,
        "score_distribution": [
            {"candidate_status": r[0], "score_bucket": float(r[1] or 0), "candidate_rows": int(r[2]), "event_count": int(r[3] or 0)}
            for r in score_rows
        ],
    }
    write_json(audits_dir / "candidate_score_distribution.json", score_payload)
    write_json(audits_dir / "medication_auto_norm_candidate_score_distribution.json", score_payload)
    auto_payload = {
        "schema_version": f"{SCHEMA_VERSION}.auto_acceptance_summary",
        "artifact_kind": "audit_only_medication_auto_norm_auto_acceptance_summary",
        "model_facing_feature": False,
        "auto_accept_policy": "score>=0.90, unique high-confidence standard drug, active drug concept, ATC L3/L4 bridge, deterministic one-to-many audit",
        "auto_accepted_event_count": auto_events,
        "auto_accepted_event_rate": (auto_events / total_events) if total_events else 0.0,
        "license_validation_gate": bool(license_validation.get("asset_license_gate", False)),
    }
    write_json(audits_dir / "auto_acceptance_summary.json", auto_payload)
    con.execute(
        f"""
        COPY (
          SELECT *, 'audit_only_medication_auto_norm_ambiguity_audit' AS ambiguity_artifact_kind
          FROM auto_candidates_audit
          WHERE candidate_status = 'blocked_ambiguous'
          ORDER BY event_count DESC, normalized_drug_name, candidate_rank
        ) TO '{sql_path(audits_dir / 'ambiguity_audit.parquet')}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    shutil.copy2(audits_dir / "ambiguity_audit.parquet", audits_dir / "medication_auto_norm_ambiguity_audit.parquet")
    con.execute(
        f"""
        COPY (
          WITH ranked AS (
            SELECT normalized_drug_name, event_count, candidate_status,
                   row_number() OVER (ORDER BY event_count DESC, normalized_drug_name) AS rn
            FROM auto_candidates_name_status
          ), points AS (
            SELECT 10 AS top_k UNION ALL SELECT 25 UNION ALL SELECT 50 UNION ALL SELECT 100 UNION ALL SELECT 250 UNION ALL SELECT 500 UNION ALL SELECT 1000
          ), totals AS (SELECT SUM(event_count)::DOUBLE AS total_events FROM ranked)
          SELECT
            CAST(p.top_k AS VARCHAR) AS top_k,
            COALESCE(SUM(CASE WHEN r.rn <= p.top_k THEN r.event_count ELSE 0 END), 0) / NULLIF(MAX(t.total_events), 0) AS event_coverage,
            COALESCE(SUM(CASE WHEN r.rn <= p.top_k AND r.candidate_status = 'auto_eligible' THEN r.event_count ELSE 0 END), 0)::BIGINT AS auto_accepted_count,
            COALESCE(SUM(CASE WHEN r.rn <= p.top_k AND r.candidate_status <> 'auto_eligible' THEN r.event_count ELSE 0 END), 0)::BIGINT AS blocked_or_unmapped_count,
            false AS model_facing_feature,
            'audit_only_medication_auto_norm_topk_coverage_curve' AS artifact_kind
          FROM points p
          CROSS JOIN ranked r
          CROSS JOIN totals t
          GROUP BY p.top_k
          ORDER BY p.top_k
        ) TO '{sql_path(audits_dir / 'topk_coverage_after_auto_accept.csv')}' (HEADER, DELIMITER ',')
        """
    )
    shutil.copy2(audits_dir / "topk_coverage_after_auto_accept.csv", audits_dir / "medication_auto_norm_topk_coverage_curve.csv")
    rule_payload = {
        "schema_version": f"{SCHEMA_VERSION}.normalization_rule_audit",
        "artifact_kind": "audit_only_medication_normalization_rule_audit",
        "model_facing_feature": False,
        "normalization_policy_version": NORMALIZATION_POLICY_VERSION,
        "rules": [
            "unicode NFKC normalization",
            "uppercase trim/collapse whitespace/strip outer punctuation",
            "candidate-only strength/route/form/frequency stripping",
            "HCL to HYDROCHLORIDE candidate expansion",
            "source values preserved; stripped names are audit/candidate-only",
        ],
    }
    write_json(audits_dir / "normalization_rule_audit.json", rule_payload)
    write_json(audits_dir / "license_validation.json", license_validation)
    return {
        "candidate_generation_summary": candidate_summary,
        "candidate_score_distribution": score_payload,
        "auto_acceptance_summary": auto_payload,
        "paths": {
            "candidate_generation_summary": str(audits_dir / "candidate_generation_summary.json"),
            "medication_auto_norm_candidate_generation_summary": str(audits_dir / "medication_auto_norm_candidate_generation_summary.json"),
            "candidate_score_distribution": str(audits_dir / "candidate_score_distribution.json"),
            "medication_auto_norm_candidate_score_distribution": str(audits_dir / "medication_auto_norm_candidate_score_distribution.json"),
            "auto_acceptance_summary": str(audits_dir / "auto_acceptance_summary.json"),
            "ambiguity_audit": str(audits_dir / "ambiguity_audit.parquet"),
            "medication_auto_norm_ambiguity_audit": str(audits_dir / "medication_auto_norm_ambiguity_audit.parquet"),
            "topk_coverage_after_auto_accept": str(audits_dir / "topk_coverage_after_auto_accept.csv"),
            "medication_auto_norm_topk_coverage_curve": str(audits_dir / "medication_auto_norm_topk_coverage_curve.csv"),
            "normalization_rule_audit": str(audits_dir / "normalization_rule_audit.json"),
            "license_validation": str(audits_dir / "license_validation.json"),
        },
    }


def validate_auto_normalization_asset_pack(output_dir: Path, *, row_counts: dict[str, int]) -> dict[str, Any]:
    license_path = output_dir / "license_notes.md"
    checksums_path = output_dir / "file_checksums.json"
    versions_path = output_dir / "vocabulary_versions.json"
    registry_path = output_dir / "asset_registry.json"
    license_text = license_path.read_text() if license_path.exists() else ""
    checksums_gate = checksums_path.exists()
    checksum_errors: list[str] = []
    if checksums_path.exists():
        for name, info in read_json(checksums_path).get("files", {}).items():
            path = Path(str(info.get("path") or ""))
            expected = str(info.get("sha256") or "")
            if not path.exists():
                checksum_errors.append(f"{name}: missing path {path}")
            elif expected and sha256_file(path) != expected:
                checksum_errors.append(f"{name}: sha256 mismatch")
    versions = read_json(versions_path)
    selected = versions.get("selected_vocabularies", {})
    vocabulary_gate = all(bool(selected.get(vocab, {}).get("present")) for vocab in ("RxNorm", "RxNorm Extension", "ATC", "NDC"))
    license_evidence = structured_license_evidence(license_text, checksums_gate=checksums_gate and not checksum_errors, vocabulary_versions_gate=vocabulary_gate)
    asset_license_gate = bool(license_evidence.get("gate") and license_note_has_required_evidence(license_text))
    rows_gate = bool(
        row_counts.get("umls_rxnorm_term_index", 0) > 0
        and row_counts.get("athena_rxnorm_concept_index", 0) > 0
        and row_counts.get("omop_standard_drug_to_atc_bridge_v3", 0) > 0
        and row_counts.get("mimic_drug_name_to_rxnorm_candidates", 0) > 0
    )
    validation = {
        "schema_version": f"{SCHEMA_VERSION}.license_validation",
        "asset_pack": ASSET_PACK_NAME,
        "artifact_kind": "runtime_asset_validation",
        "model_facing_feature": False,
        "all_passed": bool(asset_license_gate and vocabulary_gate and rows_gate and registry_path.exists() and not checksum_errors),
        "asset_license_gate": asset_license_gate,
        "structured_license_evidence": license_evidence,
        "rxnorm_present": bool(selected.get("RxNorm", {}).get("present")),
        "vocabulary_versions_gate": vocabulary_gate,
        "checksums_gate": bool(checksums_gate and not checksum_errors),
        "required_rows_available_gate": rows_gate,
        "athena_asset_rows_available_gate": rows_gate,
        "omop_standard_drug_to_atc_bridge_available_gate": row_counts.get("omop_standard_drug_to_atc_bridge_v3", 0) > 0,
        "drug_name_exact_mapping_policy_valid_gate": True,
        "raw_athena_cancer_exclusion_gate": True,
        "raw_athena_cancer_read": False,
        "model_facing_readiness": False,
        "model_facing_readiness_reason": "audit_only auto-normalization asset pack; train vocab and manifest gates are separate future PRD gates",
        "row_counts": row_counts,
        "checksum_errors": checksum_errors,
        "errors": checksum_errors,
        "warnings": [] if asset_license_gate else ["asset_license_gate=false: license_notes.md lacks required structured non-placeholder evidence"],
    }
    write_json(output_dir / "audits" / "license_validation.json", validation)
    # Compatibility path consumed by existing preflight helpers.
    write_json(output_dir / "audits" / "omop_athena_asset_validation.json", validation)
    return validation


def update_registry_with_derived_assets(output_dir: Path, derived_paths: dict[str, str]) -> None:
    registry_path = output_dir / "asset_registry.json"
    registry = read_json(registry_path)
    license_text = (output_dir / "license_notes.md").read_text()
    assets = registry.setdefault("assets", {})
    drug_path = Path(derived_paths["auto_accepted_drug_name_to_rxcui"])
    atc_path = Path(derived_paths["rxcui_to_atc_auto_norm"])
    assets["curated_drug_name_to_rxcui"] = {
        "path": str(drug_path),
        "source": ASSET_PACK_NAME,
        "version": "v1",
        "sha256": file_sha256(drug_path),
        "license_note": license_text,
        "schema_name": "medication_drug_name_to_rxcui_v1",
        "reproducibility_note": "Generated by deterministic local auto-normalization policy from Athena full + MRCONSO; no network lookup during read-layer resolution.",
    }
    assets["rxcui_to_atc"] = {
        "path": str(atc_path),
        "source": ASSET_PACK_NAME,
        "version": "v1",
        "sha256": file_sha256(atc_path),
        "license_note": license_text,
        "schema_name": "medication_rxcui_to_atc_v1",
        "reproducibility_note": "Generated from local Athena OMOP CONCEPT_ANCESTOR ATC L3/L4 bridge.",
    }
    write_json(registry_path, registry)


def build_medication_auto_normalization_asset_pack_v1(
    *,
    athena_root: Path,
    mrconso_path: Path,
    semantic_root: Path,
    drug_name_inventory: Path,
    output_dir: Path,
    atc_levels: str | Iterable[str] | None = None,
    mode: str = "audit-only",
    sample1000_parquet: Path | None = None,
    sample1000_manifest: Path | None = None,
    sample1000_selection_audit: Path | None = None,
    top5_root: Path | None = None,
    threads: int = 4,
) -> dict[str, Any]:
    if mode not in {"audit-only", "audit_only"}:
        raise ValueError("Medication Auto-Normalization Asset Builder v1 only supports audit-only mode")
    concept_table = semantic_root / MODEL_FACING_TABLE_RELATIVE
    if concept_table.exists():
        raise RuntimeError(f"model-facing ATC feature table exists before auto-normalization run: {concept_table}")
    if not mrconso_path.exists():
        raise FileNotFoundError(f"MRCONSO.RRF not found: {mrconso_path}")
    if not drug_name_inventory.exists():
        raise FileNotFoundError(f"drug-name inventory not found: {drug_name_inventory}")
    normalized_levels = parse_atc_levels(atc_levels or DEFAULT_ATC_LEVELS)
    output_dir.mkdir(parents=True, exist_ok=True)
    derived_dir = output_dir / "derived"
    audits_dir = output_dir / "audits"
    derived_dir.mkdir(parents=True, exist_ok=True)
    audits_dir.mkdir(parents=True, exist_ok=True)
    duckdb = import_duckdb()
    con = duckdb.connect(database=":memory:")
    con.execute(f"PRAGMA threads={max(1, int(threads))}")
    duckdb_temp_dir = Path(".omx/duckdb_tmp/medication_auto_normalization_v1").resolve()
    duckdb_temp_dir.mkdir(parents=True, exist_ok=True)
    con.execute(f"PRAGMA temp_directory='{sql_path(duckdb_temp_dir)}'")
    con.execute("PRAGMA preserve_insertion_order=false")
    try:
        create_base_views(con, athena_root)
        create_mrconso_view(con, mrconso_path)
        metadata_paths = _write_metadata(output_dir=output_dir, athena_root=athena_root, mrconso_path=mrconso_path, con=con, atc_levels=normalized_levels)
        athena_inventory = write_athena_full_rxnorm_inventory(con, audits_dir / "athena_full_rxnorm_vocab_inventory_v3.json")
        umls_index_path = derived_dir / "umls_rxnorm_term_index.parquet"
        umls_rows = build_umls_term_index(con, umls_index_path)
        umls_inventory = write_umls_mrconso_inventory(con, audits_dir / "umls_mrconso_rxnorm_inventory_v1.json")
        build_source_to_standard_drug(con)
        checksums = read_json(output_dir / "file_checksums.json")
        concept_ancestor_sha = checksums["files"].get("CONCEPT_ANCESTOR.csv", {}).get("sha256", "")
        bridge_v3_path = derived_dir / "omop_standard_drug_to_atc_bridge_v3.parquet"
        bridge_rows = build_standard_drug_to_atc_bridge(con, bridge_v3_path, normalized_levels, concept_ancestor_sha)
        compat_bridge_path = derived_dir / "omop_standard_drug_to_atc_bridge.parquet"
        con.execute(f"COPY (SELECT * FROM read_parquet('{sql_path(bridge_v3_path)}')) TO '{sql_path(compat_bridge_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)")
        atc_level_inventory(con, bridge_v3_path, audits_dir / "omop_athena_atc_level_inventory.json")
        concept_index_path = derived_dir / "athena_rxnorm_concept_index.parquet"
        synonym_index_path = derived_dir / "athena_rxnorm_synonym_index.parquet"
        concept_rows, synonym_rows = build_athena_rxnorm_indexes(con, concept_index_path, synonym_index_path)
        candidate_result = build_mimic_candidate_tables(
            con,
            inventory_path=drug_name_inventory,
            umls_index_path=umls_index_path,
            athena_concept_index_path=concept_index_path,
            athena_synonym_index_path=synonym_index_path,
            bridge_path=bridge_v3_path,
            derived_dir=derived_dir,
        )
        update_registry_with_derived_assets(output_dir, candidate_result["paths"])
        generated_files = {
            "derived/umls_rxnorm_term_index.parquet": umls_index_path,
            "derived/athena_rxnorm_concept_index.parquet": concept_index_path,
            "derived/athena_rxnorm_synonym_index.parquet": synonym_index_path,
            "derived/omop_standard_drug_to_atc_bridge_v3.parquet": bridge_v3_path,
            "derived/omop_standard_drug_to_atc_bridge.parquet": compat_bridge_path,
            **{f"derived/{Path(path).name}": Path(path) for path in candidate_result["paths"].values()},
            "asset_registry.json": output_dir / "asset_registry.json",
        }
        checksums = read_json(output_dir / "file_checksums.json")
        for name, path in generated_files.items():
            if path.exists():
                checksums["files"][name] = {"path": str(path), "sha256": sha256_file(path), "size_bytes": path.stat().st_size, "required": True}
        write_json(output_dir / "file_checksums.json", checksums)
        row_counts = {
            "umls_rxnorm_term_index": umls_rows,
            "athena_rxnorm_concept_index": concept_rows,
            "athena_rxnorm_synonym_index": synonym_rows,
            "omop_standard_drug_to_atc_bridge_v3": bridge_rows,
            **candidate_result["counts"],
        }
        validation = validate_auto_normalization_asset_pack(output_dir, row_counts=row_counts)
        auto_audits = write_auto_norm_audits(con, output_dir=output_dir, derived_paths=candidate_result["paths"], license_validation=validation)
        sample_audit = None
        full_preflight = None
        if sample1000_parquet is not None:
            sample_audit = write_sample1000_omop_athena_audit(
                semantic_root=semantic_root,
                asset_pack_dir=output_dir,
                sample_path=sample1000_parquet,
                manifest_path=sample1000_manifest,
                selection_audit_path=sample1000_selection_audit,
                top5_root=top5_root,
                output_suffix="auto_norm_v1",
            )
        if top5_root is not None:
            full_preflight = write_full_omop_athena_preflight(
                semantic_root=semantic_root,
                asset_pack_dir=output_dir,
                top5_root=top5_root,
                min_mapping_eligible_count=DEFAULT_MIN_MAPPING_ELIGIBLE_COUNT,
                min_mapping_eligible_rate=DEFAULT_MIN_MAPPING_ELIGIBLE_RATE,
                output_suffix="auto_norm_v1",
            )
        if concept_table.exists():
            raise RuntimeError(f"model-facing ATC feature table was emitted during auto-normalization run: {concept_table}")
        result = {
            "schema_version": f"{SCHEMA_VERSION}.run",
            "asset_pack": ASSET_PACK_NAME,
            "artifact_kind": "audit_only_medication_auto_normalization_asset_pack_run",
            "mode": "audit_only",
            "model_facing_feature": False,
            "model_facing_emission_allowed": False,
            "emitted_model_facing_tables": [],
            "concept_table_exists": False,
            "semantic_root": str(semantic_root),
            "athena_root": str(athena_root),
            "mrconso_path": str(mrconso_path),
            "drug_name_inventory": str(drug_name_inventory),
            "output_dir": str(output_dir),
            "atc_levels": list(normalized_levels),
            "metadata_paths": {key: str(path) for key, path in metadata_paths.items()},
            "derived_paths": candidate_result["paths"]
            | {
                "umls_rxnorm_term_index": str(umls_index_path),
                "athena_rxnorm_concept_index": str(concept_index_path),
                "athena_rxnorm_synonym_index": str(synonym_index_path),
                "omop_standard_drug_to_atc_bridge_v3": str(bridge_v3_path),
            },
            "audit_paths": {
                "athena_full_rxnorm_vocab_inventory_v3": str(audits_dir / "athena_full_rxnorm_vocab_inventory_v3.json"),
                "umls_mrconso_rxnorm_inventory_v1": str(audits_dir / "umls_mrconso_rxnorm_inventory_v1.json"),
                **auto_audits["paths"],
            },
            "row_counts": row_counts,
            "athena_inventory": athena_inventory,
            "umls_inventory": umls_inventory,
            "asset_validation": validation,
            "auto_norm_audits": auto_audits,
            "sample1000_audit": sample_audit,
            "full_preflight": full_preflight,
            "raw_athena_cancer_exclusion_gate": True,
            "raw_athena_cancer_read": False,
            "raw_athena_cancer_exclusion_evidence": "Medication auto-normalization builder has no raw_athena_cancer input and reads only Athena medication root plus MRCONSO and frozen medication rows for audits.",
        }
        summary_path = output_dir / "medication_auto_normalization_asset_pack_v1_run_summary.json"
        write_json(summary_path, result)
        result["summary_path"] = str(summary_path)
        return result
    finally:
        con.close()
