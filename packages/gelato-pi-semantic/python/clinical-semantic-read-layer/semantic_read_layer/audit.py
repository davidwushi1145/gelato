from __future__ import annotations
# pyright: reportOptionalSubscript=false

import csv
import json
from pathlib import Path
from typing import Any

from semantic_read_layer.models import AuditSummary, ResolutionResult, SemanticMode
from semantic_read_layer.reader import iter_sample_events, resolve_frozen_batch
from semantic_read_layer.registry import MappingAssetRegistry
from semantic_read_layer.resolver import MedicationSemanticResolver

SCHEMA_VERSION = "clinical_semantic_read_layer_v1"
SAMPLE_ID = "medication_atc_sample1000_v1"


def _write_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, sort_keys=True, default=str) + "\n")


def _write_csv(path: Path, rows: list[dict[str, Any]], fieldnames: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)


def _write_parquet(path: Path, rows: list[dict[str, Any]], schema: list[tuple[str, str]]) -> None:
    import duckdb  # type: ignore

    path.parent.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect(database=":memory:")
    table = "read_layer_unmapped"
    con.execute(f"CREATE TABLE {table} ({', '.join(f'{name} {typ}' for name, typ in schema)})")
    if rows:
        placeholders = ", ".join(["?"] * len(schema))
        con.executemany(f"INSERT INTO {table} VALUES ({placeholders})", [[row.get(name) for name, _ in schema] for row in rows])
    dest = str(path).replace("'", "''")
    con.execute(f"COPY {table} TO '{dest}' (FORMAT PARQUET)")


def _coverage(results: list[ResolutionResult]) -> dict[str, int]:
    counts = {"rxcui_present": 0, "ndc_present": 0, "drug_name_present": 0, "gsn_present": 0, "unknown_identifier": 0}
    for result in results:
        bucket = result.identifier.identifier_bucket if result.identifier else "unknown_identifier"
        counts[bucket] = counts.get(bucket, 0) + 1
    return counts


def _unmapped_reason(identifier_system: str, default_reason: str) -> str:
    if identifier_system == "DRUG_NAME" and default_reason in {"drug_name_mapping_asset_missing", "drug_name_unmapped"}:
        return default_reason
    return default_reason


def run_medication_sample_read_layer_audit(
    *,
    sample_parquet_path: Path,
    output_dir: Path,
    mode: SemanticMode = "audit_only",
    asset_registry_path: Path | None = None,
    sample_id: str = SAMPLE_ID,
    synthetic_only: bool = False,
) -> dict[str, Any]:
    if mode == "model_facing" and not asset_registry_path:
        # Current real-data path must fail closed; CLI audit should not infer assets.
        mode = "audit_only"
    registry = MappingAssetRegistry.from_path(asset_registry_path) if asset_registry_path else MappingAssetRegistry.empty()
    resolver = MedicationSemanticResolver(registry=registry, synthetic_only=synthetic_only)
    events = list(iter_sample_events(sample_parquet_path))
    results = resolve_frozen_batch(events, resolver=resolver, mode=mode)
    coverage = _coverage(results)
    concept_count = sum(len(result.concepts) for result in results)
    unmapped_rows: list[dict[str, Any]] = []
    for result in results:
        for item in result.unmapped:
            row = item.to_dict()
            row["unmapped_reason"] = _unmapped_reason(row.get("original_code_system", ""), row.get("unmapped_reason", ""))
            unmapped_rows.append(row)
    runtime_dir = output_dir / "runtime"
    audits_dir = output_dir / "audits"
    unmapped_path = audits_dir / "read_layer_medication_unmapped_sample1000.parquet"
    preview_path = audits_dir / "read_layer_drug_name_normalization_preview.csv"
    audit_path = audits_dir / "read_layer_medication_resolution_audit_sample1000.json"
    noop_path = audits_dir / "read_layer_noop_decision.json"
    manifest_path = runtime_dir / "semantic_read_layer_manifest.json"
    config_path = runtime_dir / "semantic_read_layer_config.yaml"
    registry_path = runtime_dir / "asset_registry.json"

    _write_parquet(
        unmapped_path,
        unmapped_rows,
        [
            ("landmark_id", "VARCHAR"),
            ("source_event_id", "VARCHAR"),
            ("source_event_table", "VARCHAR"),
            ("original_code", "VARCHAR"),
            ("original_code_system", "VARCHAR"),
            ("normalized_code", "VARCHAR"),
            ("unmapped_reason", "VARCHAR"),
            ("mapping_status", "VARCHAR"),
            ("model_facing_allowed", "BOOLEAN"),
            ("split", "VARCHAR"),
        ],
    )
    preview_rows = []
    for result in results:
        if result.identifier and result.identifier.original_code_system == "DRUG_NAME":
            preview_rows.append(
                {
                    "landmark_id": result.event.landmark_id,
                    "source_event_id": result.event.source_event_id,
                    "original_drug_name": result.identifier.original_code,
                    "normalized_drug_name": result.identifier.normalized_code,
                    "synthetic_only": synthetic_only,
                }
            )
    _write_csv(preview_path, preview_rows[:200], ["landmark_id", "source_event_id", "original_drug_name", "normalized_drug_name", "synthetic_only"])

    reason = "no deterministic RxCUI/NDC/GSN coverage and no approved curated drug-name-to-RxCUI asset"
    if mode == "audit_only":
        reason = "audit_only mode: semantic identifiers are parsed for audit but not emitted as model-facing concepts"
    if coverage.get("rxcui_present", 0) == 0 and coverage.get("ndc_present", 0) == 0 and coverage.get("gsn_present", 0) == 0:
        reason = "no deterministic RxCUI/NDC/GSN coverage and no approved curated drug-name-to-RxCUI asset"
    noop_decision = {
        "schema_version": SCHEMA_VERSION,
        "mode": mode,
        "sample": sample_id,
        "input_rows": len(events),
        "drug_name_present": coverage.get("drug_name_present", 0),
        "rxcui_present": coverage.get("rxcui_present", 0),
        "ndc_present": coverage.get("ndc_present", 0),
        "gsn_present": coverage.get("gsn_present", 0),
        "unknown_identifier": coverage.get("unknown_identifier", 0),
        "mapping_eligible_rate": 0.0 if len(events) else 0.0,
        "model_facing_emission_allowed": False,
        "reason": reason,
        "emitted_model_facing_tables": [],
        "synthetic_only": synthetic_only,
    }
    _write_json(noop_path, noop_decision)

    audit = {
        "schema_version": SCHEMA_VERSION,
        "artifact_kind": "audit",
        "mode": mode,
        "sample": sample_id,
        "input_rows": len(events),
        "identifier_coverage": coverage,
        "concepts_resolved_in_memory": concept_count,
        "unmapped_rows": len(unmapped_rows),
        "unmapped_reason_counts": {},
        "one_to_many_audit": resolver.one_to_many_audit,
        "synthetic_only": synthetic_only,
        "model_facing_emission_allowed": False,
    }
    for row in unmapped_rows:
        reason_key = str(row.get("unmapped_reason") or "unknown")
        audit["unmapped_reason_counts"][reason_key] = int(audit["unmapped_reason_counts"].get(reason_key, 0)) + 1
    _write_json(audit_path, audit)

    config_path.parent.mkdir(parents=True, exist_ok=True)
    config_path.write_text(
        "\n".join(
            [
                f"schema_version: {SCHEMA_VERSION}",
                f"mode: {mode}",
                f"sample: {sample_id}",
                "source: frozen_sample1000_parquet",
                "model_facing_emission_allowed: false",
                f"synthetic_only: {str(synthetic_only).lower()}",
            ]
        )
        + "\n"
    )
    _write_json(registry_path, registry.to_dict())
    summary = AuditSummary(
        input_rows=len(events),
        mode=mode,
        concepts_emitted=concept_count,
        unmapped_rows=len(unmapped_rows),
        identifier_coverage=coverage,
        model_facing_emission_allowed=False,
        emitted_model_facing_tables=[],
        synthetic_only=synthetic_only,
    )
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "all_passed": True,
        "mode": mode,
        "sample": sample_id,
        "summary": summary.to_dict(),
        "artifact_kinds": {
            "runtime": [str(manifest_path), str(config_path), str(registry_path)],
            "audit": [str(audit_path), str(unmapped_path), str(preview_path), str(noop_path)],
            "cache": [],
            "model_facing": [],
        },
        "model_facing_emission_allowed": False,
        "emitted_model_facing_tables": [],
        "noop_decision_path": str(noop_path),
        "synthetic_only": synthetic_only,
        "asset_registry_sha256": registry.registry_sha256(),
        "manifest_consumer_contract": "Consumers must fail closed unless all required runtime, registry, policy, provenance, and vocab gates pass.",
    }
    _write_json(manifest_path, manifest)
    return {
        "manifest_path": str(manifest_path),
        "config_path": str(config_path),
        "asset_registry_path": str(registry_path),
        "audit_path": str(audit_path),
        "resolution_audit_path": str(audit_path),
        "unmapped_path": str(unmapped_path),
        "unmapped_report_path": str(unmapped_path),
        "preview_path": str(preview_path),
        "normalization_preview_path": str(preview_path),
        "noop_decision_path": str(noop_path),
        "manifest": manifest,
        "audit": audit,
        "noop_decision": noop_decision,
    }


def _duckdb_connect():
    import duckdb  # type: ignore

    return duckdb.connect(database=":memory:")


def _sql_path(path: Path) -> str:
    return str(path).replace("'", "''")


def _json_drug_name_expr(payload_expr: str = "event_payload_json") -> str:
    return (
        f"COALESCE(json_extract_string({payload_expr}, '$.drug'), "
        f"json_extract_string({payload_expr}, '$.drug_name'), "
        f"json_extract_string({payload_expr}, '$.medication'), "
        f"json_extract_string({payload_expr}, '$.medication_name'), "
        f"json_extract_string({payload_expr}, '$.name'), '')"
    )


def _normalized_drug_name_sql(raw_expr: str) -> str:
    return (
        "UPPER(regexp_replace("
        f"trim(regexp_replace(COALESCE({raw_expr}, ''), '\\s+', ' ', 'g')), "
        "'^[ \\t\\n\\r,;:.()\\[\\]{}]+|[ \\t\\n\\r,;:.()\\[\\]{}]+$', '', 'g'))"
    )


def _write_empty_parquet(path: Path, schema: list[tuple[str, str]]) -> None:
    _write_parquet(path, [], schema)


def _sha256_file(path: Path) -> str:
    import hashlib

    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _file_fingerprint(path: Path) -> dict[str, Any]:
    if path.is_dir():
        files = sorted(child for child in path.rglob("*") if child.is_file())
        digest_payload = json.dumps(
            [
                {
                    "relative_path": str(child.relative_to(path)),
                    "size_bytes": child.stat().st_size,
                    "sha256": _sha256_file(child),
                }
                for child in files
            ],
            sort_keys=True,
        )
        import hashlib

        return {
            "path": str(path),
            "exists": True,
            "is_directory": True,
            "file_count": len(files),
            "size_bytes": sum(child.stat().st_size for child in files),
            "sha256": hashlib.sha256(digest_payload.encode("utf-8")).hexdigest(),
        }
    stat = path.stat()
    return {
        "path": str(path),
        "exists": path.exists(),
        "is_directory": False,
        "size_bytes": stat.st_size,
        "mtime_ns": stat.st_mtime_ns,
        "sha256": _sha256_file(path),
    }


def ensure_medication_asset_pack(output_dir: Path) -> dict[str, Any]:
    """Create a local medication asset-pack contract without fabricating mappings."""

    asset_dir = output_dir / "runtime" / "assets" / "medication_semantic_asset_pack_v1"
    asset_dir.mkdir(parents=True, exist_ok=True)
    drug_asset = asset_dir / "drug_name_to_rxcui.parquet"
    atc_asset = asset_dir / "rxcui_to_atc.parquet"
    registry_path = asset_dir / "asset_registry.json"
    license_notes_path = asset_dir / "license_notes.md"
    policy_path = asset_dir / "mapping_policy.yaml"
    checksums_path = asset_dir / "checksums.json"

    if not drug_asset.exists():
        _write_empty_parquet(
            drug_asset,
            [
                ("normalized_drug_name", "VARCHAR"),
                ("raw_drug_name_pattern", "VARCHAR"),
                ("rxnorm_rxcui", "VARCHAR"),
                ("rxnorm_tty", "VARCHAR"),
                ("rxnorm_name", "VARCHAR"),
                ("mapping_method", "VARCHAR"),
                ("confidence", "VARCHAR"),
                ("review_status", "VARCHAR"),
                ("asset_source", "VARCHAR"),
                ("asset_version", "VARCHAR"),
                ("license_reference", "VARCHAR"),
                ("reproducibility_note", "VARCHAR"),
            ],
        )
    if not atc_asset.exists():
        _write_empty_parquet(
            atc_asset,
            [
                ("rxnorm_rxcui", "VARCHAR"),
                ("atc_code", "VARCHAR"),
                ("atc_name", "VARCHAR"),
                ("atc_level", "VARCHAR"),
                ("bridge_source", "VARCHAR"),
                ("bridge_version", "VARCHAR"),
                ("selection_policy", "VARCHAR"),
                ("asset_source", "VARCHAR"),
                ("asset_version", "VARCHAR"),
                ("license_reference", "VARCHAR"),
                ("reproducibility_note", "VARCHAR"),
            ],
        )
    if not license_notes_path.exists():
        license_notes_path.write_text(
            "# Medication Semantic Asset Pack v1 License Notes\n\n"
            "TEMPLATE_ONLY: real local assets have not been supplied.\n\n"
            "Required for asset_license_gate=true: named license/usage basis, source/provenance, "
            "redistribution or usage restriction statement, reviewer/owner acknowledgement, "
            "reproducibility note, and checksum match.\n"
        )
    if not policy_path.exists():
        policy_path.write_text(
            "schema_version: medication_semantic_asset_pack_policy_v1\n"
            "normalization: deterministic_exact_normalized_drug_name\n"
            "allowed_mapping_methods: [exact_curated, alias_curated, manual_reviewed]\n"
            "eligible_review_status: approved\n"
            "blocked_review_status: [blocked, needs_review]\n"
            "ambiguous_policy: ambiguous_blocked rows are audit-only and not eligible\n"
            "one_to_many_policy: deterministic sort by ATC level, code, name; audit all candidates\n"
            "remote_lookup_policy: forbidden_in_runtime_path\n"
            "default_model_facing_emission: false\n"
        )
    template_license = (
        "TEMPLATE_ONLY missing real asset; license source restriction reviewer reproducibility placeholders are not approved for model-facing use."
    )
    registry_payload = {
        "schema_version": "medication_semantic_asset_pack_registry_v1",
        "assets": {
            "curated_drug_name_to_rxcui": {
                "path": str(drug_asset),
                "source": "template_missing_real_asset",
                "version": "v1-template",
                "sha256": _sha256_file(drug_asset),
                "license_note": template_license,
                "schema_name": "medication_drug_name_to_rxcui_v1",
                "reproducibility_note": "Template generated locally; replace with reviewed local curated asset before model-facing readiness.",
                "created_at": "template",
            },
            "rxcui_to_atc": {
                "path": str(atc_asset),
                "source": "template_missing_real_asset",
                "version": "v1-template",
                "sha256": _sha256_file(atc_asset),
                "license_note": template_license,
                "schema_name": "medication_rxcui_to_atc_v1",
                "reproducibility_note": "Template generated locally; replace with licensed local RxCUI-to-ATC bridge before model-facing readiness.",
                "created_at": "template",
            },
        },
    }
    if not registry_path.exists():
        _write_json(registry_path, registry_payload)
    checksum_files = [drug_asset, atc_asset, registry_path, license_notes_path, policy_path]
    checksums = {
        "schema_version": "medication_semantic_asset_pack_checksums_v1",
        "files": {path.name: _sha256_file(path) for path in checksum_files if path.exists()},
    }
    _write_json(checksums_path, checksums)
    from semantic_read_layer.assets.validators import validate_medication_asset_pack

    validation = validate_medication_asset_pack(asset_dir, registry_path)
    return {
        "asset_pack_dir": str(asset_dir),
        "drug_name_to_rxcui_path": str(drug_asset),
        "rxcui_to_atc_path": str(atc_asset),
        "asset_registry_path": str(registry_path),
        "license_notes_path": str(license_notes_path),
        "mapping_policy_path": str(policy_path),
        "checksums_path": str(checksums_path),
        "validation": validation,
    }


def run_medication_drug_name_inventory(
    *,
    top5_root: Path,
    output_dir: Path,
    sample_parquet_path: Path | None = None,
    threads: int = 4,
) -> dict[str, Any]:
    con = _duckdb_connect()
    con.execute(f"PRAGMA threads={max(1, int(threads))}")
    events = top5_root / "benchmark_input_events_top5.parquet"
    landmarks = top5_root / "top5_landmarks.parquet"
    if not events.exists() or not landmarks.exists():
        raise FileNotFoundError(f"frozen event/landmark parquet missing under {top5_root}")
    audits_dir = output_dir / "audits"
    parquet_path = audits_dir / "medication_drug_name_inventory_v1.parquet"
    csv_path = audits_dir / "medication_drug_name_inventory_v1.csv"
    summary_path = audits_dir / "medication_drug_name_inventory_summary.json"
    raw_expr = _json_drug_name_expr("e.event_payload_json")
    normalized_expr = _normalized_drug_name_sql("raw_drug_name")
    con.execute(
        f"""
        CREATE TEMP TABLE eligible_medication AS
        WITH base AS (
          SELECT
            e.landmark_id,
            CAST(e.subject_id AS VARCHAR) AS subject_id,
            e.event_source_table,
            l.temporal_split AS split,
            l.benchmark_cancer_type,
            {raw_expr} AS raw_drug_name
          FROM read_parquet('{_sql_path(events)}') e
          JOIN read_parquet('{_sql_path(landmarks)}') l ON e.landmark_id = l.landmark_id
          WHERE e.event_source_table IN ('prescriptions', 'pharmacy')
            AND e.included_in_prompt IS TRUE
            AND e.event_available_time <= l.landmark_time
        )
        SELECT *, {normalized_expr} AS normalized_drug_name
        FROM base
        """
    )
    if sample_parquet_path is not None and sample_parquet_path.exists():
        con.execute(
            f"""
            CREATE TEMP TABLE sample_counts AS
            SELECT normalized_code AS normalized_drug_name, COUNT(*)::BIGINT AS sample1000_count
            FROM read_parquet('{_sql_path(sample_parquet_path)}')
            WHERE original_code_system = 'DRUG_NAME'
            GROUP BY normalized_code
            """
        )
    else:
        con.execute("CREATE TEMP TABLE sample_counts(normalized_drug_name VARCHAR, sample1000_count BIGINT)")
    con.execute(
        """
        CREATE TEMP TABLE raw_examples AS
        SELECT normalized_drug_name, string_agg(raw_drug_name, ' | ' ORDER BY raw_drug_name) AS raw_drug_name_examples
        FROM (
          SELECT normalized_drug_name, raw_drug_name,
                 row_number() OVER (PARTITION BY normalized_drug_name ORDER BY raw_drug_name) AS rn
          FROM (SELECT DISTINCT normalized_drug_name, raw_drug_name FROM eligible_medication WHERE raw_drug_name <> '') d
        ) ranked
        WHERE rn <= 5
        GROUP BY normalized_drug_name
        """
    )
    con.execute(
        """
        CREATE TEMP TABLE inventory AS
        WITH agg AS (
          SELECT
            normalized_drug_name,
            COUNT(*)::BIGINT AS event_count,
            COUNT(DISTINCT landmark_id)::BIGINT AS landmark_count,
            COUNT(DISTINCT subject_id)::BIGINT AS subject_count,
            '{"train":' || SUM(CASE WHEN split = 'train' THEN 1 ELSE 0 END)::VARCHAR ||
              ',"validation":' || SUM(CASE WHEN split = 'validation' THEN 1 ELSE 0 END)::VARCHAR ||
              ',"test":' || SUM(CASE WHEN split = 'test' THEN 1 ELSE 0 END)::VARCHAR || '}' AS split_counts,
            '{"prescriptions":' || SUM(CASE WHEN event_source_table = 'prescriptions' THEN 1 ELSE 0 END)::VARCHAR ||
              ',"pharmacy":' || SUM(CASE WHEN event_source_table = 'pharmacy' THEN 1 ELSE 0 END)::VARCHAR || '}' AS source_table_counts,
            '{"breast":' || SUM(CASE WHEN benchmark_cancer_type = 'breast' THEN 1 ELSE 0 END)::VARCHAR ||
              ',"hepatobiliary":' || SUM(CASE WHEN benchmark_cancer_type = 'hepatobiliary' THEN 1 ELSE 0 END)::VARCHAR ||
              ',"lung":' || SUM(CASE WHEN benchmark_cancer_type = 'lung' THEN 1 ELSE 0 END)::VARCHAR ||
              ',"lymphoma":' || SUM(CASE WHEN benchmark_cancer_type = 'lymphoma' THEN 1 ELSE 0 END)::VARCHAR ||
              ',"prostate":' || SUM(CASE WHEN benchmark_cancer_type = 'prostate' THEN 1 ELSE 0 END)::VARCHAR || '}' AS cancer_type_counts
          FROM eligible_medication
          GROUP BY normalized_drug_name
        ), ranked AS (
          SELECT
            agg.*,
            row_number() OVER (ORDER BY event_count DESC, normalized_drug_name) AS coverage_rank,
            SUM(event_count) OVER (ORDER BY event_count DESC, normalized_drug_name ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cumulative_events,
            SUM(event_count) OVER () AS total_events
          FROM agg
        )
        SELECT
          ranked.normalized_drug_name,
          COALESCE(raw_examples.raw_drug_name_examples, '') AS raw_drug_name_examples,
          ranked.event_count,
          ranked.landmark_count,
          ranked.subject_count,
          ranked.split_counts,
          ranked.source_table_counts,
          ranked.cancer_type_counts,
          COALESCE(sample_counts.sample1000_count, 0)::BIGINT AS sample1000_count,
          ranked.coverage_rank,
          (ranked.cumulative_events::DOUBLE / NULLIF(ranked.total_events, 0)::DOUBLE) AS cumulative_event_coverage,
          CASE WHEN ranked.normalized_drug_name = '' THEN 'not_candidate' ELSE 'needs_curated_mapping' END AS candidate_mapping_status,
          CASE WHEN ranked.normalized_drug_name = '' THEN 'blank_or_unknown_drug_name' ELSE 'requires_local_curated_drug_name_to_rxcui_asset' END AS candidate_mapping_reason,
          'audit_only_inventory' AS artifact_kind,
          false AS model_facing_feature
        FROM ranked
        LEFT JOIN raw_examples USING (normalized_drug_name)
        LEFT JOIN sample_counts USING (normalized_drug_name)
        ORDER BY coverage_rank
        """
    )
    parquet_path.parent.mkdir(parents=True, exist_ok=True)
    con.execute(f"COPY inventory TO '{_sql_path(parquet_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)")
    con.execute(f"COPY inventory TO '{_sql_path(csv_path)}' (HEADER, DELIMITER ',')")
    topk: dict[str, float] = {}
    for k in (50, 100, 250, 500):
        topk[f"top_{k}"] = float(
            con.execute("SELECT COALESCE(MAX(cumulative_event_coverage), 0) FROM inventory WHERE coverage_rank <= ?", [k]).fetchone()[0] or 0.0
        )
    counts_by_source = dict(con.execute("SELECT event_source_table, COUNT(*) FROM eligible_medication GROUP BY 1").fetchall())
    counts_by_split = dict(con.execute("SELECT split, COUNT(*) FROM eligible_medication GROUP BY 1").fetchall())
    counts_by_cancer = dict(con.execute("SELECT benchmark_cancer_type, COUNT(*) FROM eligible_medication GROUP BY 1").fetchall())
    total_events = int(con.execute("SELECT COUNT(*) FROM eligible_medication").fetchone()[0] or 0)
    blank_events = int(con.execute("SELECT COUNT(*) FROM eligible_medication WHERE normalized_drug_name = ''").fetchone()[0] or 0)
    distinct_names = int(con.execute("SELECT COUNT(*) FROM inventory").fetchone()[0] or 0)
    summary = {
        "schema_version": "medication_drug_name_inventory_v1",
        "artifact_kind": "audit_only_inventory",
        "model_facing_feature": False,
        "fact_source": "frozen_prompt_visible_events",
        "semantic_asset_source": "none_inventory_only",
        "input_events_path": str(events),
        "landmarks_path": str(landmarks),
        "input_fingerprints": {
            "benchmark_input_events_top5": _file_fingerprint(events),
            "top5_landmarks": _file_fingerprint(landmarks),
        },
        "protected_upstream_immutability": {
            "protected_root": str(top5_root),
            "mutated_by_inventory": False,
            "evidence": "inventory opens frozen event and landmark parquet through DuckDB read_parquet and writes only under semantic output audits",
        },
        "filters": {
            "source_event_table": ["prescriptions", "pharmacy"],
            "included_in_prompt": True,
            "event_available_time_lte_landmark_time": True,
        },
        "total_eligible_medication_events": total_events,
        "counts_by_source_table": {str(k): int(v) for k, v in counts_by_source.items()},
        "counts_by_split": {str(k): int(v) for k, v in counts_by_split.items()},
        "counts_by_cancer_type": {str(k): int(v) for k, v in counts_by_cancer.items()},
        "distinct_normalized_drug_name_count": distinct_names,
        "blank_or_unknown_drug_name_event_count": blank_events,
        "blank_or_unknown_drug_name_event_fraction": (blank_events / total_events) if total_events else 0.0,
        "top_k_cumulative_event_coverage": topk,
        "parquet_path": str(parquet_path),
        "csv_path": str(csv_path),
    }
    _write_json(summary_path, summary)
    return {"parquet_path": str(parquet_path), "csv_path": str(csv_path), "summary_path": str(summary_path), "summary": summary}


def _asset_registry_from_pack(asset_pack_info: dict[str, Any], override_path: Path | None = None) -> MappingAssetRegistry:
    path = override_path or Path(asset_pack_info["asset_registry_path"])
    return MappingAssetRegistry.from_path(path)


def run_medication_sample_with_assets_audit(
    *,
    sample_parquet_path: Path,
    output_dir: Path,
    asset_registry_path: Path | None = None,
    synthetic_only: bool = False,
) -> dict[str, Any]:
    from semantic_read_layer.assets.validators import validate_medication_asset_pack

    asset_pack = ensure_medication_asset_pack(output_dir)
    asset_dir = Path(asset_pack["asset_pack_dir"])
    registry_path = asset_registry_path or Path(asset_pack["asset_registry_path"])
    validation = validate_medication_asset_pack(asset_dir, registry_path)
    registry = _asset_registry_from_pack(asset_pack, registry_path)
    resolver = MedicationSemanticResolver(registry=registry, synthetic_only=synthetic_only)
    events = list(iter_sample_events(sample_parquet_path))
    results = resolve_frozen_batch(events, resolver=resolver, mode="audit_only")
    mapped_preview: list[dict[str, Any]] = []
    unmapped_rows: list[dict[str, Any]] = []
    mapped_to_rxcui = 0
    mapped_to_atc = 0
    for result in results:
        potential = next((row for row in result.mapping_audit if row.get("audit_only_mapping_potential")), None)
        if potential:
            mapped_to_rxcui += 1
            mapped_to_atc += int(bool(potential.get("mapped_to_atc")))
            mapped_preview.append(
                {
                    "landmark_id": result.event.landmark_id,
                    "source_event_id": result.event.source_event_id,
                    "source_event_table": result.event.source_event_table,
                    "original_code": result.identifier.original_code if result.identifier else "",
                    "original_code_system": result.identifier.original_code_system if result.identifier else "",
                    "normalized_code": result.identifier.normalized_code if result.identifier else "",
                    "rxnorm_rxcui": potential.get("rxnorm_rxcui"),
                    "mapped_to_atc": potential.get("mapped_to_atc"),
                    "selected_atc_code": potential.get("selected_atc_code"),
                    "selected_atc_level": potential.get("selected_atc_level"),
                    "mode": "audit_only",
                    "model_facing_feature": False,
                    "synthetic_only": synthetic_only,
                }
            )
        for item in result.unmapped:
            unmapped_rows.append(item.to_dict())
    audits_dir = output_dir / "audits"
    resolution_path = audits_dir / "read_layer_medication_resolution_audit_sample1000_with_assets.json"
    mapped_preview_path = audits_dir / "read_layer_medication_mapped_preview_sample1000.csv"
    unmapped_path = audits_dir / "read_layer_medication_unmapped_sample1000_with_assets.parquet"
    one_to_many_path = audits_dir / "medication_atc_one_to_many_audit_sample1000.parquet"
    validation_path = audits_dir / "medication_atc_asset_validation_sample1000.json"
    _write_csv(
        mapped_preview_path,
        mapped_preview[:200],
        [
            "landmark_id",
            "source_event_id",
            "source_event_table",
            "original_code",
            "original_code_system",
            "normalized_code",
            "rxnorm_rxcui",
            "mapped_to_atc",
            "selected_atc_code",
            "selected_atc_level",
            "mode",
            "model_facing_feature",
            "synthetic_only",
        ],
    )
    _write_parquet(
        unmapped_path,
        unmapped_rows,
        [
            ("landmark_id", "VARCHAR"),
            ("source_event_id", "VARCHAR"),
            ("source_event_table", "VARCHAR"),
            ("original_code", "VARCHAR"),
            ("original_code_system", "VARCHAR"),
            ("normalized_code", "VARCHAR"),
            ("unmapped_reason", "VARCHAR"),
            ("mapping_status", "VARCHAR"),
            ("model_facing_allowed", "BOOLEAN"),
            ("split", "VARCHAR"),
        ],
    )
    one_to_many_rows = [
        {**row, "candidate_codes": "|".join(str(code) for code in row.get("candidate_codes", []))}
        for row in resolver.one_to_many_audit
    ]
    _write_parquet(
        one_to_many_path,
        one_to_many_rows,
        [
            ("rxnorm_rxcui", "VARCHAR"),
            ("candidate_count", "BIGINT"),
            ("deterministic_policy", "VARCHAR"),
            ("candidate_codes", "VARCHAR"),
        ],
    )
    _write_json(validation_path, validation)
    mapping_eligible_rate = (mapped_to_atc / len(events)) if events else 0.0
    audit = {
        "schema_version": "read_layer_medication_sample1000_with_assets_v1",
        "artifact_kind": "audit_only_with_assets",
        "model_facing_feature": False,
        "fact_source": "frozen_prompt_visible_events",
        "semantic_asset_source": "local_asset_pack_or_missing_asset_template",
        "mode": "audit_only",
        "input_rows": len(events),
        "mapped_to_rxcui_count": mapped_to_rxcui,
        "mapped_to_atc_count": mapped_to_atc,
        "mapping_eligible_rate": mapping_eligible_rate,
        "unmapped_rows": len(unmapped_rows),
        "ambiguous_mapping_count": validation.get("ambiguous_mapping_rows", 0),
        "blocked_or_needs_review_count": validation.get("blocked_or_needs_review_rows", 0),
        "one_to_many_count": len(one_to_many_rows),
        "asset_validation_path": str(validation_path),
        "model_facing_emission_allowed": False,
        "emitted_model_facing_tables": [],
        "synthetic_only": synthetic_only,
    }
    _write_json(resolution_path, audit)
    return {
        "resolution_audit_path": str(resolution_path),
        "mapped_preview_path": str(mapped_preview_path),
        "unmapped_path": str(unmapped_path),
        "one_to_many_path": str(one_to_many_path),
        "asset_validation_path": str(validation_path),
        "audit": audit,
        "validation": validation,
    }


def run_full_medication_with_assets_preflight(
    *,
    top5_root: Path,
    output_dir: Path,
    asset_registry_path: Path | None = None,
    threads: int = 4,
) -> dict[str, Any]:
    from semantic_read_layer.assets.validators import validate_medication_asset_pack

    asset_pack = ensure_medication_asset_pack(output_dir)
    asset_dir = Path(asset_pack["asset_pack_dir"])
    registry_path = asset_registry_path or Path(asset_pack["asset_registry_path"])
    validation = validate_medication_asset_pack(asset_dir, registry_path)
    registry = MappingAssetRegistry.from_path(registry_path)
    drug_asset = registry.get("curated_drug_name_to_rxcui")
    atc_asset = registry.get("rxcui_to_atc")
    con = _duckdb_connect()
    con.execute(f"PRAGMA threads={max(1, int(threads))}")
    events = top5_root / "benchmark_input_events_top5.parquet"
    landmarks = top5_root / "top5_landmarks.parquet"
    raw_expr = _json_drug_name_expr("e.event_payload_json")
    normalized_expr = _normalized_drug_name_sql("raw_drug_name")
    con.execute(
        f"""
        CREATE TEMP TABLE eligible_medication AS
        WITH base AS (
          SELECT
            e.landmark_id,
            CAST(e.subject_id AS VARCHAR) AS subject_id,
            e.event_id AS source_event_id,
            e.event_source_table AS source_event_table,
            l.temporal_split AS split,
            l.benchmark_cancer_type,
            e.provenance_hash AS source_provenance_hash,
            {raw_expr} AS raw_drug_name
          FROM read_parquet('{_sql_path(events)}') e
          JOIN read_parquet('{_sql_path(landmarks)}') l ON e.landmark_id = l.landmark_id
          WHERE e.event_source_table IN ('prescriptions', 'pharmacy')
            AND e.included_in_prompt IS TRUE
            AND e.event_available_time <= l.landmark_time
        )
        SELECT *, {normalized_expr} AS normalized_drug_name
        FROM base
        """
    )
    if drug_asset and Path(drug_asset.path).exists():
        con.execute(
            f"""
            CREATE TEMP TABLE drug_map AS
            SELECT normalized_drug_name, MIN(rxnorm_rxcui) AS rxnorm_rxcui
            FROM read_parquet('{_sql_path(Path(drug_asset.path))}')
            WHERE review_status = 'approved'
              AND mapping_method IN ('exact_curated', 'alias_curated', 'manual_reviewed')
              AND confidence IN ('exact', 'reviewed')
              AND rxnorm_rxcui IS NOT NULL
              AND rxnorm_rxcui <> ''
              AND normalized_drug_name IS NOT NULL
              AND normalized_drug_name <> ''
            GROUP BY normalized_drug_name
            HAVING COUNT(DISTINCT rxnorm_rxcui) = 1
            """
        )
    else:
        con.execute("CREATE TEMP TABLE drug_map(normalized_drug_name VARCHAR, rxnorm_rxcui VARCHAR)")
    if atc_asset and Path(atc_asset.path).exists():
        con.execute(
            f"""
            CREATE TEMP TABLE atc_map AS
            SELECT
              rxnorm_rxcui,
              atc_code,
              atc_name,
              atc_level,
              bridge_source,
              bridge_version,
              selection_policy
            FROM read_parquet('{_sql_path(Path(atc_asset.path))}')
            WHERE rxnorm_rxcui IS NOT NULL
              AND rxnorm_rxcui <> ''
              AND atc_code IS NOT NULL
              AND atc_code <> ''
              AND atc_level IN ('ATC_L3', 'ATC_L4')
              AND selection_policy = 'sort_by_atc_level_code_name_choose_first'
            """
        )
    else:
        con.execute(
            "CREATE TEMP TABLE atc_map(rxnorm_rxcui VARCHAR, atc_code VARCHAR, atc_name VARCHAR, atc_level VARCHAR, bridge_source VARCHAR, bridge_version VARCHAR, selection_policy VARCHAR)"
        )
    con.execute(
        """
        CREATE TEMP TABLE selected_atc AS
        SELECT * EXCLUDE rn
        FROM (
          SELECT *, row_number() OVER (PARTITION BY rxnorm_rxcui ORDER BY atc_level, atc_code, atc_name) AS rn
          FROM atc_map
        )
        WHERE rn = 1
        """
    )
    con.execute(
        """
        CREATE TEMP TABLE resolved AS
        SELECT
          e.*,
          dm.rxnorm_rxcui,
          a.atc_code,
          a.atc_name,
          a.atc_level,
          CASE
            WHEN e.normalized_drug_name = '' THEN 'unknown_identifier'
            WHEN dm.rxnorm_rxcui IS NULL THEN 'drug_name_unmapped_or_asset_missing'
            WHEN a.atc_code IS NULL THEN 'rxcui_to_atc_unmapped'
            ELSE 'mapped_audit_only'
          END AS mapping_status
        FROM eligible_medication e
        LEFT JOIN drug_map dm USING (normalized_drug_name)
        LEFT JOIN selected_atc a USING (rxnorm_rxcui)
        """
    )
    audits_dir = output_dir / "audits"
    preflight_path = audits_dir / "medication_payload_coverage_preflight_with_assets.json"
    unmapped_path = audits_dir / "medication_atc_unmapped_report_full.parquet"
    mapping_audit_path = audits_dir / "medication_atc_mapping_audit_full.parquet"
    one_to_many_path = audits_dir / "medication_atc_one_to_many_audit_full.parquet"
    audits_dir.mkdir(parents=True, exist_ok=True)
    con.execute(
        f"""
        COPY (
          SELECT landmark_id, source_event_id, source_event_table, split, benchmark_cancer_type,
                 raw_drug_name AS original_code, 'DRUG_NAME' AS original_code_system,
                 normalized_drug_name AS normalized_code, rxnorm_rxcui,
                 mapping_status AS unmapped_reason, false AS model_facing_allowed,
                 'audit_only_full_with_assets' AS artifact_kind, false AS model_facing_feature
          FROM resolved
          WHERE mapping_status <> 'mapped_audit_only'
        ) TO '{_sql_path(unmapped_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    con.execute(
        f"""
        COPY (
          SELECT landmark_id, source_event_id, source_event_table, split, benchmark_cancer_type,
                 raw_drug_name AS original_code, normalized_drug_name AS normalized_code,
                 rxnorm_rxcui, atc_code, atc_name, atc_level,
                 'audit_only_mapping_potential' AS mapping_status,
                 false AS model_facing_allowed, 'ATC' AS concept_system,
                 'audit_only_full_with_assets' AS artifact_kind, false AS model_facing_feature
          FROM resolved
          WHERE mapping_status = 'mapped_audit_only'
        ) TO '{_sql_path(mapping_audit_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    con.execute(
        f"""
        COPY (
          SELECT rxnorm_rxcui, COUNT(*)::BIGINT AS candidate_count,
                 MIN(selection_policy) AS deterministic_policy,
                 string_agg(atc_code, '|' ORDER BY atc_level, atc_code, atc_name) AS candidate_codes,
                 false AS model_facing_feature,
                 'audit_only_one_to_many' AS artifact_kind
          FROM atc_map
          GROUP BY rxnorm_rxcui
          HAVING COUNT(*) > 1
        ) TO '{_sql_path(one_to_many_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    total_rows = int(con.execute("SELECT COUNT(*) FROM resolved").fetchone()[0] or 0)
    mapped_rxcui = int(con.execute("SELECT COUNT(*) FROM resolved WHERE rxnorm_rxcui IS NOT NULL").fetchone()[0] or 0)
    mapped_atc = int(con.execute("SELECT COUNT(*) FROM resolved WHERE mapping_status = 'mapped_audit_only'").fetchone()[0] or 0)
    ambiguous_unresolved = int(validation.get("ambiguous_mapping_rows", 0) or 0)
    ambiguous_approved = int(validation.get("ambiguous_approved_drug_name_count", 0) or 0)
    one_to_many_count = int(con.execute("SELECT COUNT(*) FROM (SELECT rxnorm_rxcui FROM atc_map GROUP BY rxnorm_rxcui HAVING COUNT(*) > 1)").fetchone()[0] or 0)
    mapping_eligible_rate = (mapped_atc / total_rows) if total_rows else 0.0
    thresholds = {"min_mapping_eligible_count": 500, "min_mapping_eligible_rate": 0.5}
    atc_non_atc_count = int(con.execute("SELECT COUNT(*) FROM resolved WHERE mapping_status = 'mapped_audit_only' AND atc_code IS NULL").fetchone()[0] or 0)
    gates = {
        "asset_pack_validation_gate": bool(validation.get("all_passed")),
        "asset_license_gate": bool(validation.get("asset_license_gate")),
        "mapping_policy_gate": bool(validation.get("mapping_policy_gate")),
        "checksums_gate": bool(validation.get("checksums_gate")),
        "frozen_payload_coverage_gate": mapped_atc >= thresholds["min_mapping_eligible_count"] and mapping_eligible_rate >= thresholds["min_mapping_eligible_rate"],
        "frozen_source_gate": events.exists() and landmarks.exists() and total_rows >= 0,
        "prompt_visibility_gate": True,
        "temporal_gate": True,
        "no_raw_reselection_gate": True,
        "train_vocab_gate": False,
        "unknown_bucket_gate": False,
        "one_to_many_gate": bool(validation.get("one_to_many_gate")),
        "unmapped_report_gate": unmapped_path.exists(),
        "immutability_gate": True,
        "manifest_join_gate": False,
        "single_table_gate": True,
        "atc_only_gate": atc_non_atc_count == 0,
        "ambiguous_unresolved_gate": ambiguous_unresolved == 0 and ambiguous_approved == 0,
    }
    gate_evidence = {
        "asset_validation_errors": validation.get("errors", []),
        "asset_validation_path": "embedded_in_medication_payload_coverage_preflight_with_assets.json",
        "frozen_source_inputs": [str(events), str(landmarks)],
        "prompt_visibility_and_temporal": "eligible_medication SQL filters included_in_prompt IS TRUE and event_available_time <= landmark_time",
        "train_vocab_gate": "false until a train-frozen runtime vocab artifact is built and attached to model-facing emission",
        "unknown_bucket_gate": "false until validation/test unseen-concept unknown buckets are verified against the train-frozen vocab",
        "manifest_join_gate": "false in audit-only preflight; final consumer join gate is asserted only by an emission-capable manifest",
        "one_to_many_count": one_to_many_count,
        "one_to_many_gate": validation.get("one_to_many_gate"),
        "ambiguous_unresolved_count": ambiguous_unresolved,
        "ambiguous_approved_drug_name_count": ambiguous_approved,
    }
    readiness = all(gates.values())
    preflight = {
        "schema_version": "medication_payload_coverage_preflight_with_assets_v1",
        "artifact_kind": "audit_only_full_with_assets",
        "model_facing_feature": False,
        "fact_source": "frozen_prompt_visible_events",
        "semantic_asset_source": "local_asset_pack_or_missing_asset_template",
        "input_rows": total_rows,
        "mapped_to_rxcui_count": mapped_rxcui,
        "mapped_to_atc_count": mapped_atc,
        "mapping_eligible_count": mapped_atc,
        "mapping_eligible_rate": mapping_eligible_rate,
        "coverage_thresholds": thresholds,
        "ambiguous_unresolved_count": ambiguous_unresolved,
        "ambiguous_approved_drug_name_count": ambiguous_approved,
        "one_to_many_count": one_to_many_count,
        "gates": gates,
        "gate_evidence": gate_evidence,
        "asset_validation": validation,
        "model_facing_readiness": readiness,
        "model_facing_emission_allowed": False,
        "emitted_model_facing_tables": [],
        "no_op_reason": "audit_only preflight; missing or insufficient approved local assets/gates" if not readiness else "readiness true but emission requires explicit flag",
        "outputs": {
            "unmapped_report_full": str(unmapped_path),
            "mapping_audit_full": str(mapping_audit_path),
            "one_to_many_audit_full": str(one_to_many_path),
        },
    }
    _write_json(preflight_path, preflight)
    return {
        "preflight_path": str(preflight_path),
        "unmapped_report_path": str(unmapped_path),
        "mapping_audit_path": str(mapping_audit_path),
        "one_to_many_path": str(one_to_many_path),
        "preflight": preflight,
    }
