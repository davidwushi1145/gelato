from __future__ import annotations
# pyright: reportOptionalSubscript=false

import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Literal

from semantic_read_layer.registry import LICENSE_PLACEHOLDER_TOKENS, license_note_has_required_evidence

SCHEMA_VERSION = "omop_athena_medication_asset_pack_v1"
ASSET_SOURCE = "local_user_provided_omop_athena_export"
ASSET_PACK_NAME = "omop_athena_medication_asset_pack_v1"
ASSET_PACK_NAME_V2 = "omop_athena_medication_asset_pack_v2"
REQUIRED_ATHENA_FILES = (
    "CONCEPT.csv",
    "CONCEPT_ANCESTOR.csv",
    "CONCEPT_RELATIONSHIP.csv",
    "CONCEPT_SYNONYM.csv",
    "VOCABULARY.csv",
    "RELATIONSHIP.csv",
)
OPTIONAL_ATHENA_FILES = ("CONCEPT_CLASS.csv", "DOMAIN.csv", "DRUG_STRENGTH.csv")
SELECTED_VOCABULARIES = ("ATC", "NDC", "RxNorm Extension", "RxNorm")
ALLOWED_DRUG_VOCABULARIES = ("RxNorm", "RxNorm Extension", "NDC")
DEFAULT_ATC_LEVELS = ("ATC_L3", "ATC_L4")
DEFAULT_MIN_MAPPING_ELIGIBLE_COUNT = 500
DEFAULT_MIN_MAPPING_ELIGIBLE_RATE = 0.50
MODEL_FACING_TABLE_RELATIVE = "concept_tables/landmark_medication_atc_concepts.parquet"
CURATED_SEED_FIELDS = (
    "normalized_drug_name",
    "raw_drug_name_examples",
    "omop_standard_drug_concept_id",
    "omop_standard_drug_concept_code",
    "omop_standard_drug_concept_name",
    "omop_standard_drug_vocabulary_id",
    "omop_standard_drug_concept_class_id",
    "atc_candidate_count",
    "atc_codes",
    "mapping_method",
    "review_status",
    "confidence",
    "reviewer_note",
    "block_reason",
    "asset_source",
    "asset_version",
    "license_reference",
    "reproducibility_note",
)
CURATED_SEED_V2_FIELDS = (
    "normalized_drug_name",
    "raw_drug_name_examples",
    "event_count",
    "cumulative_event_coverage",
    "omop_standard_drug_concept_id",
    "omop_standard_drug_concept_code",
    "omop_standard_drug_concept_name",
    "omop_standard_drug_vocabulary_id",
    "omop_standard_drug_concept_class_id",
    "atc_candidate_count",
    "atc_codes",
    "atc_levels",
    "mapping_method",
    "review_status",
    "confidence",
    "reviewer_note",
    "block_reason",
    "asset_source",
    "asset_version",
    "license_reference",
    "reproducibility_note",
)
TOPK_COVERAGE_POINTS = (10, 25, 50, 100, 250, 500, 1000)
ATHENA_LICENSE_EVIDENCE_REQUIREMENTS = {
    "license": ("license",),
    "source": ("source",),
    "restriction": ("restriction",),
    "reviewer_or_owner": ("reviewer", "owner"),
    "reproducibility": ("reproducibility",),
    "vocabulary_versions": ("vocabulary version", "vocabulary versions"),
    "sha256_or_checksum_manifest": ("sha256", "checksum", "checksums"),
    "raw_files_not_redistributed": ("raw vocabulary files are not redistributed", "raw files are not redistributed", "not redistributed"),
    "derived_caches_local_runtime": ("derived bridge caches", "local runtime assets", "runtime assets"),
}

BuildMode = Literal["audit-only", "audit_only"]


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def import_duckdb():
    try:
        import duckdb  # type: ignore
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError("DuckDB is required. Run with `uv run --with duckdb python ...`.") from exc
    return duckdb


def sql_path(path: Path | str) -> str:
    p_str = path.as_posix() if isinstance(path, Path) else str(path)
    return p_str.replace("'", "''")


def csv_scan(path: Path) -> str:
    return f"read_csv_auto('{sql_path(path)}', delim='\t', header=true, all_varchar=true)"


def sha256_file(path: Path, chunk_size: int = 1024 * 1024) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(chunk_size), b""):
            digest.update(chunk)
    return digest.hexdigest()


def write_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, sort_keys=True, default=str) + "\n")


def read_json(path: Path | None) -> dict[str, Any]:
    if path is None or not path.exists():
        return {}
    return json.loads(path.read_text())


def gate_state(state: str, reason: str, *, evidence: dict[str, Any] | None = None) -> dict[str, Any]:
    allowed = {"pass", "fail", "blocked", "not_applicable"}
    if state not in allowed:
        raise ValueError(f"unsupported gate state: {state}")
    payload: dict[str, Any] = {"state": state, "reason": reason}
    if evidence is not None:
        payload["evidence"] = evidence
    return payload


def pass_fail_state(condition: bool, pass_reason: str, fail_reason: str, *, evidence: dict[str, Any] | None = None) -> dict[str, Any]:
    return gate_state("pass" if condition else "fail", pass_reason if condition else fail_reason, evidence=evidence)


def license_evidence_status(text: str) -> str:
    normalized = " ".join(text.casefold().replace("_", " ").split())
    if not normalized:
        return "missing"
    if "template only" in normalized or "template_only" in normalized:
        return "template"
    if license_note_has_required_evidence(text):
        return "recorded"
    return "insufficient"


def structured_license_evidence(text: str, *, checksums_gate: bool, vocabulary_versions_gate: bool) -> dict[str, Any]:
    normalized = " ".join(text.casefold().replace("_", " ").split())
    placeholder_terms = [token for token in LICENSE_PLACEHOLDER_TOKENS if token.replace("_", " ") in normalized]
    required_items = {
        name: any(marker in normalized for marker in markers)
        for name, markers in ATHENA_LICENSE_EVIDENCE_REQUIREMENTS.items()
    }
    required_items["checksum_manifest_validated"] = bool(checksums_gate)
    required_items["vocabulary_versions_validated"] = bool(vocabulary_versions_gate)
    missing = [name for name, present in required_items.items() if not present]
    status = license_evidence_status(text)
    gate = bool(status == "recorded" and not placeholder_terms and not missing)
    return {
        "status": status,
        "gate": gate,
        "required_items": required_items,
        "missing_required_items": missing,
        "placeholder_terms_detected": placeholder_terms,
    }


def atc_level_from_class(concept_class_id: Any, concept_code: Any | None = None) -> str:
    text = str(concept_class_id or "").strip().casefold()
    if text == "atc 3rd":
        return "ATC_L3"
    if text == "atc 4th":
        return "ATC_L4"
    code = str(concept_code or "").strip()
    # Audit fallback only: callers must not treat this as readiness evidence.
    code_len_to_level = {1: "ATC_L1", 3: "ATC_L2", 4: "ATC_L3", 5: "ATC_L4", 7: "ATC_L5"}
    return code_len_to_level.get(len(code), "ATC_UNKNOWN")


def normalize_drug_name(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    text = re.sub(r"\s+", " ", text)
    text = text.strip(" \t\n\r,;:.()[]{}")
    return text.upper()


def normalized_drug_name_sql(raw_expr: str) -> str:
    return (
        "UPPER(regexp_replace("
        f"trim(regexp_replace(COALESCE(CAST({raw_expr} AS VARCHAR), ''), '\\s+', ' ', 'g')), "
        "'^[ \\t\\n\\r,;:.()\\[\\]{}]+|[ \\t\\n\\r,;:.()\\[\\]{}]+$', '', 'g'))"
    )


def json_drug_name_expr(payload_expr: str = "event_payload_json") -> str:
    payload = f"CAST({payload_expr} AS VARCHAR)"
    return (
        f"COALESCE(json_extract_string({payload}, '$.drug'), "
        f"json_extract_string({payload}, '$.drug_name'), "
        f"json_extract_string({payload}, '$.medication'), "
        f"json_extract_string({payload}, '$.medication_name'), "
        f"json_extract_string({payload}, '$.name'), '')"
    )


def file_fingerprint(path: Path) -> dict[str, Any]:
    if path.is_dir():
        files = sorted(child for child in path.rglob("*") if child.is_file())
        payload = json.dumps(
            [
                {
                    "relative_path": str(child.relative_to(path)),
                    "size_bytes": child.stat().st_size,
                    "sha256": sha256_file(child),
                }
                for child in files
            ],
            sort_keys=True,
        )
        return {
            "path": str(path),
            "exists": path.exists(),
            "is_directory": True,
            "file_count": len(files),
            "size_bytes": sum(child.stat().st_size for child in files),
            "sha256": hashlib.sha256(payload.encode("utf-8")).hexdigest(),
        }
    stat = path.stat()
    return {
        "path": str(path),
        "exists": path.exists(),
        "is_directory": False,
        "size_bytes": stat.st_size,
        "mtime_ns": stat.st_mtime_ns,
        "sha256": sha256_file(path),
    }


def ensure_required_files(athena_root: Path) -> dict[str, Path]:
    files = {name: athena_root / name for name in (*REQUIRED_ATHENA_FILES, *OPTIONAL_ATHENA_FILES)}
    missing = [name for name in REQUIRED_ATHENA_FILES if not files[name].exists()]
    if missing:
        raise FileNotFoundError(f"raw Athena medication export is missing required file(s): {missing}")
    return files


def parse_atc_levels(raw_levels: str | Iterable[str] | None) -> tuple[str, ...]:
    if raw_levels is None:
        return DEFAULT_ATC_LEVELS
    if isinstance(raw_levels, str):
        parts = [part.strip() for part in raw_levels.split(",")]
    else:
        parts = [str(part).strip() for part in raw_levels]
    normalized: list[str] = []
    for part in parts:
        if not part:
            continue
        level = part.upper()
        if level in {"L3", "3", "ATC3", "ATC_3"}:
            level = "ATC_L3"
        elif level in {"L4", "4", "ATC4", "ATC_4"}:
            level = "ATC_L4"
        elif level in {"ATC_L3", "ATC_L4"}:
            pass
        elif not level.startswith("ATC_L"):
            raise ValueError(f"unsupported ATC level: {part}")
        else:
            raise ValueError(f"unsupported ATC level: {part}")
        normalized.append(level)
    if not normalized:
        raise ValueError("at least one ATC level is required")
    return tuple(dict.fromkeys(normalized))


def create_base_views(con: Any, athena_root: Path) -> None:
    files = ensure_required_files(athena_root)
    con.execute(f"CREATE OR REPLACE VIEW athena_vocabulary AS SELECT * FROM {csv_scan(files['VOCABULARY.csv'])}")
    con.execute(f"CREATE OR REPLACE VIEW athena_concept_all AS SELECT * FROM {csv_scan(files['CONCEPT.csv'])}")
    con.execute(f"CREATE OR REPLACE VIEW athena_concept_relationship AS SELECT * FROM {csv_scan(files['CONCEPT_RELATIONSHIP.csv'])}")
    con.execute(f"CREATE OR REPLACE VIEW athena_concept_ancestor AS SELECT * FROM {csv_scan(files['CONCEPT_ANCESTOR.csv'])}")
    con.execute(f"CREATE OR REPLACE VIEW athena_concept_synonym AS SELECT * FROM {csv_scan(files['CONCEPT_SYNONYM.csv'])}")
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE concept_selected AS
        SELECT
          concept_id,
          concept_name,
          domain_id,
          vocabulary_id,
          concept_class_id,
          standard_concept,
          concept_code,
          valid_start_date,
          valid_end_date,
          invalid_reason
        FROM athena_concept_all
        WHERE vocabulary_id IN ('ATC', 'NDC', 'RxNorm', 'RxNorm Extension')
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE concept_drug_valid AS
        SELECT *
        FROM concept_selected
        WHERE domain_id = 'Drug'
          AND vocabulary_id IN ('NDC', 'RxNorm', 'RxNorm Extension')
          AND COALESCE(invalid_reason, '') = ''
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE concept_atc_valid AS
        SELECT
          *,
          CASE
            WHEN concept_class_id = 'ATC 3rd' THEN 'ATC_L3'
            WHEN concept_class_id = 'ATC 4th' THEN 'ATC_L4'
            WHEN length(concept_code) = 1 THEN 'ATC_L1'
            WHEN length(concept_code) = 3 THEN 'ATC_L2'
            WHEN length(concept_code) = 4 THEN 'ATC_L3'
            WHEN length(concept_code) = 5 THEN 'ATC_L4'
            WHEN length(concept_code) = 7 THEN 'ATC_L5'
            ELSE 'ATC_UNKNOWN'
          END AS atc_level_audit_fallback,
          CASE
            WHEN concept_class_id = 'ATC 3rd' THEN 'ATC_L3'
            WHEN concept_class_id = 'ATC 4th' THEN 'ATC_L4'
            ELSE NULL
          END AS atc_level_concept_class
        FROM concept_selected
        WHERE vocabulary_id = 'ATC'
          AND COALESCE(invalid_reason, '') = ''
        """
    )


def write_default_license_notes(path: Path) -> None:
    if path.exists():
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "# OMOP Athena Medication Asset Pack v1 License Notes\n\n"
        "TEMPLATE_ONLY: local license acceptance has not been recorded.\n\n"
        "Required evidence for asset_license_gate=true:\n"
        "- license: the local Athena vocabulary license/usage basis.\n"
        "- source: who supplied the local export and from where.\n"
        "- restriction: redistribution and use restrictions.\n"
        "- reviewer: owner/reviewer acknowledgement.\n"
        "- reproducibility: how this local export can be reproduced or replaced.\n\n"
        "Athena vocabulary files are local user-provided assets; raw vocabulary files are not redistributed; "
        "derived bridge caches are local runtime assets. Replace this template with real evidence before any "
        "model-facing readiness claim.\n"
    )


def write_mapping_policy(path: Path, atc_levels: tuple[str, ...]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "schema_version: omop_athena_medication_mapping_policy_v1\n"
        "source_delimiter: tab\n"
        "csv_header: true\n"
        "csv_all_varchar: true\n"
        "name_normalization: uppercase_trim_collapse_whitespace_strip_outer_punctuation\n"
        "allowed_vocabulary_ids: [RxNorm, RxNorm Extension, NDC, ATC]\n"
        "ndc_mapping_policy: concept_relationship_maps_to_standard_drug_preserve_concept_id_and_validity\n"
        "drug_name_exact_match_candidate_policy: exact_normalized_concept_name_or_synonym_only\n"
        "ambiguity_policy: exact_ambiguous_is_review_required_not_auto_eligible\n"
        "fuzzy_match_policy: forbidden_for_readiness\n"
        "atc_bridge_policy: concept_ancestor_standard_drug_descendant_to_atc_ancestor\n"
        f"allowed_atc_levels: [{', '.join(atc_levels)}]\n"
        "atc_level_mapping_policy: concept_class_id_primary_code_length_audit_fallback_only\n"
        "no_remote_lookup_policy: true\n"
        "raw_athena_cancer_policy: excluded_report_only_future_audit\n"
        "default_model_facing_emission: false\n"
    )


def vocabulary_versions(con: Any) -> dict[str, Any]:
    rows = con.execute(
        """
        SELECT vocabulary_id, vocabulary_name, vocabulary_reference, vocabulary_version, vocabulary_concept_id
        FROM athena_vocabulary
        WHERE vocabulary_id IN ('ATC', 'NDC', 'RxNorm', 'RxNorm Extension')
        ORDER BY vocabulary_id
        """
    ).fetchall()
    versions: dict[str, Any] = {
        "schema_version": f"{SCHEMA_VERSION}.vocabulary_versions",
        "source": "VOCABULARY.csv",
        "selected_vocabularies": {},
    }
    for vocab in SELECTED_VOCABULARIES:
        versions["selected_vocabularies"][vocab] = {"present": False}
    for row in rows:
        vocab_id = str(row[0])
        versions["selected_vocabularies"][vocab_id] = {
            "present": True,
            "vocabulary_id": vocab_id,
            "vocabulary_name": row[1],
            "vocabulary_reference": row[2],
            "vocabulary_version": row[3],
            "vocabulary_concept_id": row[4],
        }
    versions["rxnorm_present"] = bool(versions["selected_vocabularies"].get("RxNorm", {}).get("present"))
    return versions


def build_manifest_and_policy(
    athena_root: Path,
    output_dir: Path,
    con: Any,
    atc_levels: tuple[str, ...],
    *,
    asset_pack_name: str = ASSET_PACK_NAME,
) -> dict[str, Path]:
    files = ensure_required_files(athena_root)
    output_dir.mkdir(parents=True, exist_ok=True)
    license_path = output_dir / "license_notes.md"
    policy_path = output_dir / "mapping_policy.yaml"
    versions_path = output_dir / "athena_vocabulary_versions.json"
    manifest_path = output_dir / "athena_asset_manifest.json"
    checksums_path = output_dir / "athena_file_checksums.json"

    write_default_license_notes(license_path)
    write_mapping_policy(policy_path, atc_levels)
    versions = vocabulary_versions(con)
    write_json(versions_path, versions)

    checksum_entries: dict[str, Any] = {}
    for name, path in files.items():
        if not path.exists():
            continue
        checksum_entries[name] = {
            "path": str(path),
            "sha256": sha256_file(path),
            "size_bytes": path.stat().st_size,
            "required": name in REQUIRED_ATHENA_FILES,
        }
    for path in (license_path, policy_path, versions_path):
        checksum_entries[str(path.relative_to(output_dir))] = {
            "path": str(path),
            "sha256": sha256_file(path),
            "size_bytes": path.stat().st_size,
            "required": True,
        }
    checksums = {
        "schema_version": f"{asset_pack_name}.file_checksums",
        "asset_pack": asset_pack_name,
        "generated_at": utc_now(),
        "files": checksum_entries,
    }
    write_json(checksums_path, checksums)

    version_by_file = {
        "VOCABULARY.csv": "VOCABULARY.csv contains per-vocabulary versions",
        "CONCEPT.csv": "derived from VOCABULARY.csv selected vocabulary versions",
        "CONCEPT_RELATIONSHIP.csv": "derived from VOCABULARY.csv selected vocabulary versions",
        "CONCEPT_ANCESTOR.csv": "derived from VOCABULARY.csv selected vocabulary versions",
        "CONCEPT_SYNONYM.csv": "derived from VOCABULARY.csv selected vocabulary versions",
        "RELATIONSHIP.csv": "derived from VOCABULARY.csv relationship metadata",
    }
    manifest_files = []
    for name in (*REQUIRED_ATHENA_FILES, *OPTIONAL_ATHENA_FILES):
        path = files[name]
        if not path.exists():
            manifest_files.append({"role": name, "path": str(path), "required": name in REQUIRED_ATHENA_FILES, "exists": False})
            continue
        manifest_files.append(
            {
                "role": name,
                "path": str(path),
                "source": ASSET_SOURCE,
                "version_from_vocabulary_when_applicable": version_by_file.get(name, "not_applicable"),
                "sha256": checksum_entries[name]["sha256"],
                "size_bytes": checksum_entries[name]["size_bytes"],
                "row_count": None,
                "required": name in REQUIRED_ATHENA_FILES,
                "license_note_ref": str(license_path),
                "reproducibility_note": "Local user-provided Athena export; regenerate by replacing raw_athena_medication with a recorded local export.",
                "artifact_kind": "raw_runtime_asset_source",
                "model_facing_feature": False,
            }
        )
    manifest = {
        "schema_version": f"{asset_pack_name}.asset_manifest",
        "asset_pack": asset_pack_name,
        "generated_at": utc_now(),
        "athena_medication_root": str(athena_root),
        "source": ASSET_SOURCE,
        "files": manifest_files,
        "vocabulary_versions_path": str(versions_path),
        "file_checksums_path": str(checksums_path),
        "license_notes_path": str(license_path),
        "mapping_policy_path": str(policy_path),
        "raw_athena_cancer_scope": "excluded_report_only_future_audit_not_read_by_medication_builder",
        "artifact_kind": "runtime_asset_manifest",
        "model_facing_feature": False,
    }
    write_json(manifest_path, manifest)
    # Add manifest checksum after manifest exists; keep self-check out of the manifest payload to avoid recursion.
    checksums["files"]["athena_asset_manifest.json"] = {
        "path": str(manifest_path),
        "sha256": sha256_file(manifest_path),
        "size_bytes": manifest_path.stat().st_size,
        "required": True,
    }
    write_json(checksums_path, checksums)
    return {
        "license": license_path,
        "policy": policy_path,
        "versions": versions_path,
        "manifest": manifest_path,
        "checksums": checksums_path,
    }


def relationship_inventory(con: Any, path: Path) -> dict[str, Any]:
    rows = con.execute(
        """
        SELECT
          c1.vocabulary_id AS vocab_1,
          cr.relationship_id,
          c2.vocabulary_id AS vocab_2,
          COUNT(*)::BIGINT AS n
        FROM athena_concept_relationship cr
        JOIN concept_selected c1 ON c1.concept_id = cr.concept_id_1
        JOIN concept_selected c2 ON c2.concept_id = cr.concept_id_2
        WHERE c1.vocabulary_id IN ('NDC', 'RxNorm', 'RxNorm Extension', 'ATC')
           OR c2.vocabulary_id IN ('NDC', 'RxNorm', 'RxNorm Extension', 'ATC')
        GROUP BY 1, 2, 3
        ORDER BY n DESC, 1, 2, 3
        LIMIT 200
        """
    ).fetchall()
    payload = {
        "schema_version": f"{SCHEMA_VERSION}.relationship_inventory",
        "artifact_kind": "runtime_asset_audit",
        "model_facing_feature": False,
        "relationships": [
            {"vocab_1": row[0], "relationship_id": row[1], "vocab_2": row[2], "n": int(row[3])}
            for row in rows
        ],
    }
    write_json(path, payload)
    return payload


def vocab_inventory(con: Any, path: Path) -> dict[str, Any]:
    concept_counts = con.execute(
        """
        SELECT vocabulary_id, domain_id, standard_concept, concept_class_id, COUNT(*)::BIGINT AS n
        FROM concept_selected
        WHERE vocabulary_id IN ('ATC', 'NDC', 'RxNorm', 'RxNorm Extension')
        GROUP BY 1, 2, 3, 4
        ORDER BY 1, 2, 3, 4
        """
    ).fetchall()
    payload = {
        "schema_version": f"{SCHEMA_VERSION}.vocab_inventory",
        "artifact_kind": "runtime_asset_audit",
        "model_facing_feature": False,
        "selected_vocabulary_versions": vocabulary_versions(con)["selected_vocabularies"],
        "concept_counts": [
            {
                "vocabulary_id": row[0],
                "domain_id": row[1],
                "standard_concept": row[2],
                "concept_class_id": row[3],
                "n": int(row[4]),
            }
            for row in concept_counts
        ],
    }
    write_json(path, payload)
    return payload


def build_source_to_standard_drug(con: Any) -> None:
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE maps_to_standard_drug AS
        SELECT
          src.concept_id AS source_concept_id,
          src.concept_code AS source_concept_code,
          src.concept_name AS source_concept_name,
          src.vocabulary_id AS source_vocabulary_id,
          src.concept_class_id AS source_concept_class_id,
          src.valid_start_date AS source_valid_start_date,
          src.valid_end_date AS source_valid_end_date,
          dst.concept_id AS standard_drug_concept_id,
          dst.concept_code AS standard_drug_concept_code,
          dst.concept_name AS standard_drug_concept_name,
          dst.vocabulary_id AS standard_drug_vocabulary_id,
          dst.concept_class_id AS standard_drug_concept_class_id,
          cr.relationship_id,
          cr.valid_start_date AS relationship_valid_start_date,
          cr.valid_end_date AS relationship_valid_end_date
        FROM athena_concept_relationship cr
        JOIN concept_drug_valid src ON src.concept_id = cr.concept_id_1
        JOIN concept_drug_valid dst ON dst.concept_id = cr.concept_id_2
        WHERE cr.relationship_id = 'Maps to'
          AND COALESCE(cr.invalid_reason, '') = ''
          AND dst.standard_concept = 'S'
          AND dst.domain_id = 'Drug'
          AND COALESCE(dst.invalid_reason, '') = ''
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE source_to_standard_drug AS
        SELECT
          concept_id AS source_concept_id,
          concept_code AS source_concept_code,
          concept_name AS source_concept_name,
          vocabulary_id AS source_vocabulary_id,
          concept_class_id AS source_concept_class_id,
          valid_start_date AS source_valid_start_date,
          valid_end_date AS source_valid_end_date,
          concept_id AS standard_drug_concept_id,
          concept_code AS standard_drug_concept_code,
          concept_name AS standard_drug_concept_name,
          vocabulary_id AS standard_drug_vocabulary_id,
          concept_class_id AS standard_drug_concept_class_id,
          'self_standard' AS relationship_id,
          valid_start_date AS relationship_valid_start_date,
          valid_end_date AS relationship_valid_end_date
        FROM concept_drug_valid
        WHERE standard_concept = 'S'
        UNION ALL
        SELECT * FROM maps_to_standard_drug
        """
    )


def build_ndc_to_standard_drug(con: Any, path: Path, asset_version: str, asset_sha256: str) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    con.execute(
        f"""
        COPY (
          SELECT
            source_concept_id AS ndc_concept_id,
            source_concept_code AS ndc_code,
            source_concept_name AS ndc_name,
            source_concept_class_id AS ndc_concept_class_id,
            source_valid_start_date AS ndc_valid_start_date,
            source_valid_end_date AS ndc_valid_end_date,
            standard_drug_concept_id,
            standard_drug_concept_code,
            standard_drug_concept_name,
            standard_drug_vocabulary_id,
            standard_drug_concept_class_id,
            relationship_id,
            relationship_valid_start_date,
            relationship_valid_end_date,
            '{ASSET_SOURCE}' AS asset_source,
            '{asset_version}' AS asset_version,
            '{asset_sha256}' AS asset_sha256,
            'runtime_asset_bridge_cache' AS artifact_kind,
            false AS model_facing_feature
          FROM maps_to_standard_drug
          WHERE source_vocabulary_id = 'NDC'
          ORDER BY ndc_concept_id, standard_drug_concept_id
        ) TO '{sql_path(path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    return int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(path)}')").fetchone()[0] or 0)


def build_standard_drug_to_atc_bridge(con: Any, path: Path, atc_levels: tuple[str, ...], asset_sha256: str) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    levels_sql = ", ".join(f"'{level}'" for level in atc_levels)
    con.execute(
        f"""
        COPY (
          SELECT
            drug.concept_id AS standard_drug_concept_id,
            drug.concept_code AS standard_drug_concept_code,
            drug.concept_name AS standard_drug_concept_name,
            drug.vocabulary_id AS standard_drug_vocabulary_id,
            drug.concept_class_id AS standard_drug_concept_class_id,
            atc.concept_id AS atc_concept_id,
            atc.concept_code AS atc_code,
            atc.concept_name AS atc_name,
            atc.atc_level_concept_class AS atc_level,
            atc.concept_class_id AS atc_concept_class_id,
            ca.min_levels_of_separation,
            ca.max_levels_of_separation,
            'OMOP_CONCEPT_ANCESTOR' AS bridge_source,
            'emit_all_level_filtered' AS selection_policy,
            'VOCABULARY.csv_selected_versions' AS data_version,
            '{ASSET_SOURCE}' AS asset_source,
            '{asset_sha256}' AS asset_sha256,
            'runtime_asset_bridge_cache' AS artifact_kind,
            false AS model_facing_feature
          FROM athena_concept_ancestor ca
          JOIN concept_atc_valid atc ON atc.concept_id = ca.ancestor_concept_id
          JOIN concept_drug_valid drug ON drug.concept_id = ca.descendant_concept_id
          WHERE atc.atc_level_concept_class IN ({levels_sql})
            AND drug.domain_id = 'Drug'
            AND drug.standard_concept = 'S'
            AND COALESCE(drug.invalid_reason, '') = ''
          ORDER BY standard_drug_concept_id, atc_level, atc_code
        ) TO '{sql_path(path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    return int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(path)}')").fetchone()[0] or 0)


def atc_level_inventory(con: Any, bridge_path: Path, path: Path) -> dict[str, Any]:
    atc_counts = con.execute(
        """
        SELECT concept_class_id, atc_level_audit_fallback, atc_level_concept_class, COUNT(*)::BIGINT AS n
        FROM concept_atc_valid
        GROUP BY 1, 2, 3
        ORDER BY 1, 2, 3
        """
    ).fetchall()
    bridge_counts = []
    if bridge_path.exists():
        bridge_counts = con.execute(
            f"""
            SELECT atc_concept_class_id, atc_level, standard_drug_vocabulary_id, COUNT(*)::BIGINT AS n
            FROM read_parquet('{sql_path(bridge_path)}')
            GROUP BY 1, 2, 3
            ORDER BY 1, 2, 3
            """
        ).fetchall()
    payload = {
        "schema_version": f"{SCHEMA_VERSION}.atc_level_inventory",
        "artifact_kind": "runtime_asset_audit",
        "model_facing_feature": False,
        "level_mapping_policy": "concept_class_id_primary_code_length_audit_fallback_only",
        "atc_concept_counts": [
            {
                "concept_class_id": row[0],
                "atc_level_audit_fallback": row[1],
                "atc_level_concept_class": row[2],
                "n": int(row[3]),
            }
            for row in atc_counts
        ],
        "bridge_counts": [
            {
                "atc_concept_class_id": row[0],
                "atc_level": row[1],
                "standard_drug_vocabulary_id": row[2],
                "n": int(row[3]),
            }
            for row in bridge_counts
        ],
    }
    write_json(path, payload)
    return payload


def build_drug_name_candidate_index(con: Any, path: Path, atc_bridge_path: Path) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    con.execute(f"CREATE OR REPLACE TEMP TABLE standard_atc_bridge AS SELECT * FROM read_parquet('{sql_path(atc_bridge_path)}')")
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE candidate_names AS
        SELECT
          {normalized_drug_name_sql('c.concept_name')} AS normalized_name,
          c.concept_name AS source_name,
          'concept_name' AS source_name_kind,
          c.concept_id AS candidate_concept_id,
          c.concept_code AS candidate_concept_code,
          c.concept_name AS candidate_concept_name,
          c.vocabulary_id AS candidate_vocabulary_id,
          c.standard_concept AS candidate_standard_concept,
          c.domain_id AS candidate_domain_id,
          c.concept_class_id AS candidate_concept_class_id,
          c.invalid_reason AS candidate_invalid_reason
        FROM concept_drug_valid c
        WHERE c.vocabulary_id IN ('NDC', 'RxNorm', 'RxNorm Extension')
          AND c.concept_name IS NOT NULL
          AND c.concept_name <> ''
        UNION ALL
        SELECT
          {normalized_drug_name_sql('s.concept_synonym_name')} AS normalized_name,
          s.concept_synonym_name AS source_name,
          'synonym' AS source_name_kind,
          c.concept_id AS candidate_concept_id,
          c.concept_code AS candidate_concept_code,
          c.concept_name AS candidate_concept_name,
          c.vocabulary_id AS candidate_vocabulary_id,
          c.standard_concept AS candidate_standard_concept,
          c.domain_id AS candidate_domain_id,
          c.concept_class_id AS candidate_concept_class_id,
          c.invalid_reason AS candidate_invalid_reason
        FROM athena_concept_synonym s
        JOIN concept_drug_valid c ON c.concept_id = s.concept_id
        WHERE c.vocabulary_id IN ('NDC', 'RxNorm', 'RxNorm Extension')
          AND s.concept_synonym_name IS NOT NULL
          AND s.concept_synonym_name <> ''
        """
    )
    con.execute(
        f"""
        COPY (
          SELECT
            cn.normalized_name,
            cn.source_name,
            cn.source_name_kind,
            cn.candidate_concept_id,
            cn.candidate_concept_code,
            cn.candidate_concept_name,
            cn.candidate_vocabulary_id,
            cn.candidate_standard_concept,
            cn.candidate_domain_id,
            cn.candidate_concept_class_id,
            cn.candidate_invalid_reason,
            COUNT(DISTINCT std.standard_drug_concept_id) > 0 AS has_standard_drug_bridge,
            COUNT(DISTINCT br.atc_code) > 0 AS has_atc_l3_l4_bridge,
            'runtime_asset_candidate_index' AS artifact_kind,
            false AS model_facing_feature
          FROM candidate_names cn
          LEFT JOIN source_to_standard_drug std ON std.source_concept_id = cn.candidate_concept_id
          LEFT JOIN standard_atc_bridge br ON br.standard_drug_concept_id = std.standard_drug_concept_id
          WHERE cn.normalized_name <> ''
          GROUP BY ALL
          ORDER BY normalized_name, candidate_concept_id, source_name_kind, source_name
        ) TO '{sql_path(path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    return int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(path)}')").fetchone()[0] or 0)


def build_drug_name_to_standard_candidates(
    con: Any,
    *,
    inventory_path: Path,
    candidate_index_path: Path,
    atc_bridge_path: Path,
    output_path: Path,
) -> int:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    con.execute(f"CREATE OR REPLACE TEMP TABLE inventory AS SELECT * FROM read_parquet('{sql_path(inventory_path)}')")
    con.execute(f"CREATE OR REPLACE TEMP TABLE candidate_index AS SELECT * FROM read_parquet('{sql_path(candidate_index_path)}')")
    con.execute(f"CREATE OR REPLACE TEMP TABLE atc_bridge_for_candidates AS SELECT * FROM read_parquet('{sql_path(atc_bridge_path)}')")
    con.execute(
        f"""
        COPY (
          WITH matched AS (
            SELECT
              inv.normalized_drug_name,
              inv.event_count,
              inv.landmark_count,
              inv.subject_count,
              ci.candidate_concept_id,
              ci.candidate_concept_code,
              ci.candidate_concept_name,
              ci.candidate_vocabulary_id,
              ci.source_name AS matched_source_name,
              ci.source_name_kind AS matched_source_name_kind,
              ci.candidate_standard_concept,
              ci.candidate_concept_class_id,
              std.standard_drug_concept_id,
              std.standard_drug_concept_code,
              std.standard_drug_concept_name,
              std.standard_drug_vocabulary_id,
              std.standard_drug_concept_class_id,
              CASE WHEN std.standard_drug_vocabulary_id = 'RxNorm' THEN std.standard_drug_concept_code ELSE NULL END AS rxnorm_rxcui,
              br.atc_code,
              br.atc_name,
              br.atc_level,
              br.atc_concept_id
            FROM inventory inv
            LEFT JOIN candidate_index ci ON inv.normalized_drug_name = ci.normalized_name
            LEFT JOIN source_to_standard_drug std ON ci.candidate_concept_id = std.source_concept_id
            LEFT JOIN atc_bridge_for_candidates br ON br.standard_drug_concept_id = std.standard_drug_concept_id
          ), agg AS (
            SELECT
              normalized_drug_name,
              MAX(event_count)::BIGINT AS event_count,
              MAX(landmark_count)::BIGINT AS landmark_count,
              MAX(subject_count)::BIGINT AS subject_count,
              COUNT(DISTINCT candidate_concept_id)::BIGINT AS candidate_count,
              COUNT(DISTINCT standard_drug_concept_id)::BIGINT AS standard_drug_candidate_count,
              COUNT(DISTINCT atc_code)::BIGINT AS atc_bridge_candidate_count,
              string_agg(DISTINCT matched_source_name, '|' ORDER BY matched_source_name) FILTER (WHERE matched_source_name IS NOT NULL) AS matched_source_names,
              string_agg(DISTINCT matched_source_name_kind, '|' ORDER BY matched_source_name_kind) FILTER (WHERE matched_source_name_kind IS NOT NULL) AS matched_source_name_kinds,
              string_agg(DISTINCT standard_drug_concept_id, '|' ORDER BY standard_drug_concept_id) FILTER (WHERE standard_drug_concept_id IS NOT NULL) AS candidate_standard_drug_concept_ids,
              string_agg(DISTINCT standard_drug_concept_code, '|' ORDER BY standard_drug_concept_code) FILTER (WHERE standard_drug_concept_code IS NOT NULL) AS candidate_standard_drug_concept_codes,
              string_agg(DISTINCT standard_drug_concept_name, '|' ORDER BY standard_drug_concept_name) FILTER (WHERE standard_drug_concept_name IS NOT NULL) AS candidate_standard_drug_concept_names,
              string_agg(DISTINCT standard_drug_concept_class_id, '|' ORDER BY standard_drug_concept_class_id) FILTER (WHERE standard_drug_concept_class_id IS NOT NULL) AS candidate_standard_drug_concept_classes,
              string_agg(DISTINCT atc_code, '|' ORDER BY atc_code) FILTER (WHERE atc_code IS NOT NULL) AS candidate_atc_codes,
              string_agg(DISTINCT atc_name, '|' ORDER BY atc_name) FILTER (WHERE atc_name IS NOT NULL) AS candidate_atc_names,
              string_agg(DISTINCT atc_level, '|' ORDER BY atc_level) FILTER (WHERE atc_level IS NOT NULL) AS candidate_atc_levels,
              string_agg(DISTINCT rxnorm_rxcui, '|' ORDER BY rxnorm_rxcui) FILTER (WHERE rxnorm_rxcui IS NOT NULL) AS rxnorm_rxcuis,
              string_agg(DISTINCT standard_drug_vocabulary_id, '|' ORDER BY standard_drug_vocabulary_id) FILTER (WHERE standard_drug_vocabulary_id IS NOT NULL) AS standard_drug_vocabulary_ids
            FROM matched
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
            CASE
              WHEN candidate_count = 0 THEN 'no_match'
              WHEN standard_drug_candidate_count = 0 THEN 'nonstandard_only'
              WHEN atc_bridge_candidate_count = 0 THEN 'no_atc_bridge'
              WHEN standard_drug_candidate_count = 1 THEN 'exact_unique'
              ELSE 'exact_ambiguous'
            END AS candidate_status,
            CASE
              WHEN standard_drug_candidate_count = 1 AND atc_bridge_candidate_count > 0 THEN true
              ELSE false
            END AS auto_eligible,
            CASE
              WHEN standard_drug_candidate_count > 1 THEN true
              ELSE false
            END AS review_required,
            false AS model_facing_feature,
            'runtime_asset_candidate_match_audit' AS artifact_kind
          FROM agg
          ORDER BY event_count DESC, normalized_drug_name
        ) TO '{sql_path(output_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    return int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(output_path)}')").fetchone()[0] or 0)


def drug_name_match_summary(con: Any, candidates_path: Path, path: Path) -> dict[str, Any]:
    rows = con.execute(
        f"""
        SELECT candidate_status, COUNT(*)::BIGINT AS name_count, SUM(event_count)::BIGINT AS event_count
        FROM read_parquet('{sql_path(candidates_path)}')
        GROUP BY 1
        ORDER BY 1
        """
    ).fetchall()
    total_events = int(
        con.execute(f"SELECT COALESCE(SUM(event_count), 0)::BIGINT FROM read_parquet('{sql_path(candidates_path)}')").fetchone()[0] or 0
    )
    exact_unique_events = int(
        con.execute(
            f"SELECT COALESCE(SUM(event_count), 0)::BIGINT FROM read_parquet('{sql_path(candidates_path)}') WHERE candidate_status = 'exact_unique'"
        ).fetchone()[0]
        or 0
    )
    payload = {
        "schema_version": f"{SCHEMA_VERSION}.drug_name_match_summary",
        "artifact_kind": "runtime_asset_audit",
        "model_facing_feature": False,
        "status_counts": [
            {"candidate_status": row[0], "name_count": int(row[1]), "event_count": int(row[2] or 0)}
            for row in rows
        ],
        "total_inventory_events": total_events,
        "exact_unique_event_count": exact_unique_events,
        "exact_unique_event_rate": (exact_unique_events / total_events) if total_events else 0.0,
        "fuzzy_matching_used": False,
    }
    write_json(path, payload)
    return payload


def write_ambiguity_audit(con: Any, candidates_path: Path, candidate_index_path: Path, output_path: Path) -> int:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    con.execute(
        f"""
        COPY (
          SELECT
            c.normalized_drug_name,
            c.event_count,
            c.candidate_status,
            c.candidate_standard_drug_concept_ids,
            c.candidate_atc_codes,
            ci.candidate_concept_id,
            ci.candidate_concept_code,
            ci.candidate_concept_name,
            ci.candidate_vocabulary_id,
            ci.candidate_concept_class_id,
            ci.has_standard_drug_bridge,
            ci.has_atc_l3_l4_bridge,
            true AS review_required,
            false AS model_facing_feature,
            'runtime_asset_ambiguity_audit' AS artifact_kind
          FROM read_parquet('{sql_path(candidates_path)}') c
          JOIN read_parquet('{sql_path(candidate_index_path)}') ci ON c.normalized_drug_name = ci.normalized_name
          WHERE c.candidate_status = 'exact_ambiguous'
          ORDER BY c.event_count DESC, c.normalized_drug_name, ci.candidate_concept_id
        ) TO '{sql_path(output_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    return int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(output_path)}')").fetchone()[0] or 0)


def validate_omop_athena_asset_pack(
    output_dir: Path,
    *,
    bridge_rows: int,
    candidate_rows: int,
    asset_pack_name: str = ASSET_PACK_NAME,
) -> dict[str, Any]:
    manifest_path = output_dir / "athena_asset_manifest.json"
    checksums_path = output_dir / "athena_file_checksums.json"
    versions_path = output_dir / "athena_vocabulary_versions.json"
    license_path = output_dir / "license_notes.md"
    policy_path = output_dir / "mapping_policy.yaml"
    errors: list[str] = []
    warnings: list[str] = []
    required_paths = [manifest_path, checksums_path, versions_path, license_path, policy_path]
    for path in required_paths:
        if not path.exists():
            errors.append(f"missing required asset metadata file: {path}")
    checksum_errors: list[str] = []
    if checksums_path.exists():
        checksums = json.loads(checksums_path.read_text()).get("files", {})
        for name, info in checksums.items():
            path = Path(str(info.get("path") or ""))
            expected = str(info.get("sha256") or "")
            if not path.exists():
                checksum_errors.append(f"{name}: missing file for checksum validation: {path}")
                continue
            actual = sha256_file(path)
            if actual != expected:
                checksum_errors.append(f"{name}: sha256 mismatch expected={expected} actual={actual}")
    else:
        checksum_errors.append("athena_file_checksums.json missing")
    errors.extend(checksum_errors)
    versions = read_json(versions_path)
    selected = versions.get("selected_vocabularies", {}) if isinstance(versions, dict) else {}
    vocabulary_versions_gate = bool(selected.get("ATC", {}).get("present")) and bool(selected.get("NDC", {}).get("present")) and bool(
        selected.get("RxNorm Extension", {}).get("present")
    )
    if not vocabulary_versions_gate:
        errors.append("required vocabulary version evidence missing for ATC/NDC/RxNorm Extension")
    rxnorm_present = bool(selected.get("RxNorm", {}).get("present"))
    license_text = license_path.read_text() if license_path.exists() else ""
    license_status = license_evidence_status(license_text)
    required_files_gate = manifest_path.exists() and checksums_path.exists() and versions_path.exists()
    checksums_gate = not checksum_errors and checksums_path.exists()
    license_evidence = structured_license_evidence(
        license_text,
        checksums_gate=bool(checksums_gate),
        vocabulary_versions_gate=bool(vocabulary_versions_gate),
    )
    asset_license_gate = bool(license_evidence["gate"] and license_note_has_required_evidence(license_text))
    if not asset_license_gate:
        warnings.append(
            "asset_license_gate=false: license_notes.md is missing structured non-placeholder "
            "license/source/restriction/reviewer/reproducibility/vocabulary-version/sha256/redistribution evidence"
        )
    policy_text = policy_path.read_text() if policy_path.exists() else ""
    mapping_policy_gate = all(
        token in policy_text
        for token in (
            "source_delimiter: tab",
            "drug_name_exact_match_candidate_policy",
            "ambiguity_policy",
            "allowed_atc_levels",
            "no_remote_lookup_policy: true",
            "default_model_facing_emission: false",
        )
    )
    if not mapping_policy_gate:
        errors.append("mapping_policy.yaml lacks required policy evidence")
    athena_asset_rows_available_gate = bridge_rows > 0 and candidate_rows > 0
    omop_standard_drug_to_atc_bridge_available_gate = bridge_rows > 0
    drug_name_exact_mapping_policy_valid_gate = mapping_policy_gate
    all_passed = bool(
        required_files_gate
        and checksums_gate
        and vocabulary_versions_gate
        and mapping_policy_gate
        and asset_license_gate
        and athena_asset_rows_available_gate
        and omop_standard_drug_to_atc_bridge_available_gate
        and not errors
    )
    validation = {
        "schema_version": f"{asset_pack_name}.asset_validation",
        "asset_pack": asset_pack_name,
        "asset_pack_dir": str(output_dir),
        "all_passed": all_passed,
        "required_files_gate": bool(required_files_gate),
        "checksums_gate": bool(checksums_gate),
        "vocabulary_versions_gate": bool(vocabulary_versions_gate),
        "rxnorm_present": rxnorm_present,
        "license_evidence_status": license_status,
        "structured_license_evidence": license_evidence,
        "license_evidence_required_fields": sorted(license_evidence["required_items"]),
        "asset_license_gate": bool(asset_license_gate),
        "mapping_policy_gate": bool(mapping_policy_gate),
        "athena_asset_rows_available_gate": bool(athena_asset_rows_available_gate),
        "omop_standard_drug_to_atc_bridge_available_gate": bool(omop_standard_drug_to_atc_bridge_available_gate),
        "drug_name_exact_mapping_policy_valid_gate": bool(drug_name_exact_mapping_policy_valid_gate),
        "raw_athena_cancer_exclusion_gate": True,
        "raw_athena_cancer_path_configured": None,
        "raw_athena_cancer_read": False,
        "raw_athena_cancer_exclusion_evidence": "Medication asset-pack CLI has no raw-athena-cancer argument and this module only reads the configured athena_medication_root.",
        "bridge_rows": int(bridge_rows),
        "candidate_rows": int(candidate_rows),
        "model_facing_readiness": False,
        "model_facing_readiness_reason": "audit_only asset pack; train vocab and manifest gates are not implemented in this story" if all_passed else "one or more asset gates failed",
        "artifact_kind": "runtime_asset_validation",
        "model_facing_feature": False,
        "checksum_errors": checksum_errors,
        "errors": errors,
        "warnings": warnings,
    }
    write_json(output_dir / "audits" / "omop_athena_asset_validation.json", validation)
    return validation


def curated_seed_fields_for_version(version: str = "v1") -> tuple[str, ...]:
    if version == "v1":
        return CURATED_SEED_FIELDS
    if version == "v2":
        return CURATED_SEED_V2_FIELDS
    raise ValueError(f"unsupported curated seed version: {version}")


def curated_seed_schema_sql(fields: Iterable[str] | None = None) -> str:
    selected = tuple(fields) if fields is not None else CURATED_SEED_FIELDS
    return ", ".join(f"{field} VARCHAR" for field in selected)


def curated_seed_table_sql(path: Path) -> str:
    if path.suffix.lower() == ".csv":
        return f"read_csv_auto('{sql_path(path)}', header=true, all_varchar=true)"
    return f"read_parquet('{sql_path(path)}')"


def write_empty_curated_seed(parquet_path: Path, csv_path: Path, *, fields: Iterable[str] | None = None) -> None:
    selected = tuple(fields) if fields is not None else CURATED_SEED_FIELDS
    duckdb = import_duckdb()
    con = duckdb.connect(database=":memory:")
    try:
        parquet_path.parent.mkdir(parents=True, exist_ok=True)
        con.execute(f"CREATE OR REPLACE TEMP TABLE curated_seed_template ({curated_seed_schema_sql(selected)})")
        con.execute(f"COPY curated_seed_template TO '{sql_path(parquet_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)")
        csv_path.write_text(",".join(selected) + "\n")
    finally:
        con.close()


def ensure_curated_seed_asset(asset_pack_dir: Path, *, version: str = "v1") -> dict[str, Path]:
    fields = curated_seed_fields_for_version(version)
    curated_dir = asset_pack_dir / "curated"
    curated_dir.mkdir(parents=True, exist_ok=True)
    parquet_path = curated_dir / f"curated_drug_name_to_omop_standard_drug_{version}.parquet"
    csv_path = curated_dir / f"curated_drug_name_to_omop_standard_drug_{version}.csv"
    notes_path = curated_dir / "curated_mapping_review_notes.md"
    checksums_path = curated_dir / "curated_mapping_checksums.json"
    validation_path = curated_dir / "curated_mapping_validation.json"
    if not parquet_path.exists() and not csv_path.exists():
        write_empty_curated_seed(parquet_path, csv_path, fields=fields)
    elif csv_path.exists() and not parquet_path.exists():
        duckdb = import_duckdb()
        con = duckdb.connect(database=":memory:")
        try:
            con.execute(
                f"""
                COPY (
                  SELECT {', '.join(field for field in fields)}
                  FROM read_csv_auto('{sql_path(csv_path)}', header=true, all_varchar=true)
                ) TO '{sql_path(parquet_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
                """
            )
        finally:
            con.close()
    elif parquet_path.exists() and not csv_path.exists():
        duckdb = import_duckdb()
        con = duckdb.connect(database=":memory:")
        try:
            con.execute(f"COPY (SELECT * FROM read_parquet('{sql_path(parquet_path)}')) TO '{sql_path(csv_path)}' (HEADER, DELIMITER ',')")
        finally:
            con.close()
    if not notes_path.exists():
        notes_path.write_text(
            f"# Curated Drug Name → OMOP Standard Drug Seed {version}\n\n"
            "This is a local runtime asset for schema-on-read audit remediation. It is not a database conversion and is not model-facing.\n\n"
            "Rules:\n"
            "- approved rows require reviewer evidence, license_reference, and reproducibility_note.\n"
            "- blocked / needs_review rows are audit-only and never auto-eligible.\n"
            "- ambiguous exact matches must remain blocked unless a reviewed approved row deterministically resolves the normalized name.\n"
            "- fuzzy suggestions are not readiness-eligible.\n"
        )
    return {
        "parquet": parquet_path,
        "csv": csv_path,
        "notes": notes_path,
        "checksums": checksums_path,
        "validation": validation_path,
    }


def validate_curated_seed_asset(
    asset_pack_dir: Path,
    curated_seed_path: Path | None = None,
    *,
    version: str = "v1",
    bridge_asset_pack_dir: Path | None = None,
) -> dict[str, Any]:
    fields = curated_seed_fields_for_version(version)
    paths = ensure_curated_seed_asset(asset_pack_dir, version=version)
    if curated_seed_path is not None:
        if not curated_seed_path.exists():
            raise FileNotFoundError(f"curated seed path not found: {curated_seed_path}")
        paths["parquet"] = curated_seed_path
    duckdb = import_duckdb()
    con = duckdb.connect(database=":memory:")
    seed_path = paths["parquet"]
    atc_bridge_path = (bridge_asset_pack_dir or asset_pack_dir) / "derived" / "omop_standard_drug_to_atc_bridge.parquet"
    errors: list[str] = []
    warnings: list[str] = []
    if not atc_bridge_path.exists():
        errors.append(f"ATC bridge not found for curated seed validation: {atc_bridge_path}")
        con.execute("CREATE OR REPLACE TEMP TABLE atc_bridge (standard_drug_concept_id VARCHAR, standard_drug_concept_code VARCHAR, standard_drug_concept_name VARCHAR, standard_drug_vocabulary_id VARCHAR, standard_drug_concept_class_id VARCHAR, atc_code VARCHAR, atc_level VARCHAR)")
    else:
        con.execute(f"CREATE OR REPLACE TEMP TABLE atc_bridge AS SELECT * FROM read_parquet('{sql_path(atc_bridge_path)}')")
    con.execute(f"CREATE OR REPLACE TEMP TABLE curated_seed AS SELECT * FROM {curated_seed_table_sql(seed_path)}")
    columns = {row[1] for row in con.execute("PRAGMA table_info('curated_seed')").fetchall()}
    missing_fields = [field for field in fields if field not in columns]
    if missing_fields:
        errors.append(f"curated seed missing required field(s): {missing_fields}")
    row_count = int(con.execute("SELECT COUNT(*) FROM curated_seed").fetchone()[0] or 0)
    approved_count = int(con.execute("SELECT COUNT(*) FROM curated_seed WHERE review_status = 'approved'").fetchone()[0] or 0) if "review_status" in columns else 0
    blocked_count = int(con.execute("SELECT COUNT(*) FROM curated_seed WHERE review_status = 'blocked'").fetchone()[0] or 0) if "review_status" in columns else 0
    needs_review_count = int(con.execute("SELECT COUNT(*) FROM curated_seed WHERE review_status = 'needs_review'").fetchone()[0] or 0) if "review_status" in columns else 0
    if "review_status" in columns:
        invalid_review_count = int(
            con.execute(
                "SELECT COUNT(*) FROM curated_seed WHERE COALESCE(review_status, '') <> '' AND review_status NOT IN ('approved', 'blocked', 'needs_review')"
            ).fetchone()[0]
            or 0
        )
        if invalid_review_count:
            errors.append(f"curated seed has invalid review_status rows: {invalid_review_count}")
    approved_missing_required_count = 0
    approved_placeholder_evidence_count = 0
    duplicate_approved_names = 0
    approved_with_atc_bridge_count = 0
    approved_without_atc_bridge_count = 0
    approved_canonical_metadata_mismatch_count = 0
    if not missing_fields:
        approved_required_clauses = [
            "COALESCE(normalized_drug_name, '') = ''",
            "COALESCE(omop_standard_drug_concept_id, '') = ''",
            "COALESCE(license_reference, '') = ''",
            "COALESCE(reproducibility_note, '') = ''",
            "COALESCE(reviewer_note, '') = ''",
        ]
        if version == "v2":
            approved_required_clauses.extend(["COALESCE(atc_codes, '') = ''", "COALESCE(atc_levels, '') = ''"])
        approved_missing_required_count = int(
            con.execute(
                f"""
                SELECT COUNT(*)
                FROM curated_seed
                WHERE review_status = 'approved'
                  AND ({' OR '.join(approved_required_clauses)})
                """
            ).fetchone()[0]
            or 0
        )
        if approved_missing_required_count:
            errors.append(f"approved curated rows missing required evidence: {approved_missing_required_count}")
        placeholder_predicates = []
        for column in ("license_reference", "reproducibility_note", "reviewer_note", "asset_source", "asset_version"):
            for token in LICENSE_PLACEHOLDER_TOKENS:
                placeholder_predicates.append(f"lower(coalesce({column}, '')) LIKE '%{token.replace('_', ' ')}%'")
                placeholder_predicates.append(f"lower(coalesce({column}, '')) LIKE '%{token}%'")
        approved_placeholder_evidence_count = int(
            con.execute(
                f"""
                SELECT COUNT(*)
                FROM curated_seed
                WHERE review_status = 'approved'
                  AND ({' OR '.join(placeholder_predicates)})
                """
            ).fetchone()[0]
            or 0
        )
        if approved_placeholder_evidence_count:
            errors.append(f"approved curated rows contain placeholder evidence: {approved_placeholder_evidence_count}")
        duplicate_approved_names = int(
            con.execute(
                """
                SELECT COUNT(*)
                FROM (
                  SELECT normalized_drug_name
                  FROM curated_seed
                  WHERE review_status = 'approved'
                  GROUP BY normalized_drug_name
                  HAVING COUNT(DISTINCT omop_standard_drug_concept_id) > 1
                )
                """
            ).fetchone()[0]
            or 0
        )
        if duplicate_approved_names:
            errors.append(f"approved curated seed has ambiguous normalized names: {duplicate_approved_names}")
        approved_with_atc_bridge_count = int(
            con.execute(
                """
                SELECT COUNT(DISTINCT s.normalized_drug_name)
                FROM curated_seed s
                JOIN atc_bridge b ON b.standard_drug_concept_id = s.omop_standard_drug_concept_id
                WHERE s.review_status = 'approved'
                """
            ).fetchone()[0]
            or 0
        )
        approved_without_atc_bridge_count = int(
            con.execute(
                """
                SELECT COUNT(*)
                FROM curated_seed s
                WHERE s.review_status = 'approved'
                  AND NOT EXISTS (
                    SELECT 1
                    FROM atc_bridge b
                    WHERE b.standard_drug_concept_id = s.omop_standard_drug_concept_id
                  )
                """
            ).fetchone()[0]
            or 0
        )
        if approved_without_atc_bridge_count:
            errors.append(f"approved curated rows without allowed ATC L3/L4 bridge: {approved_without_atc_bridge_count}")
        approved_canonical_metadata_mismatch_count = int(
            con.execute(
                """
                SELECT COUNT(*)
                FROM curated_seed s
                WHERE s.review_status = 'approved'
                  AND NOT EXISTS (
                    SELECT 1
                    FROM atc_bridge b
                    WHERE b.standard_drug_concept_id = s.omop_standard_drug_concept_id
                      AND b.standard_drug_concept_code = s.omop_standard_drug_concept_code
                      AND b.standard_drug_concept_name = s.omop_standard_drug_concept_name
                      AND b.standard_drug_vocabulary_id = s.omop_standard_drug_vocabulary_id
                      AND b.standard_drug_concept_class_id = s.omop_standard_drug_concept_class_id
                  )
                """
            ).fetchone()[0]
            or 0
        )
        if approved_canonical_metadata_mismatch_count:
            errors.append(f"approved curated rows mismatch canonical OMOP standard drug metadata: {approved_canonical_metadata_mismatch_count}")
    if row_count and approved_count == 0:
        warnings.append("curated seed contains no approved rows; curated preflight will be audit-only no-op")
    curated_status = "empty_or_no_approved_rows" if approved_count == 0 else ("valid_approved_rows" if not errors else "invalid")
    checksum_payload = {
        "schema_version": f"{SCHEMA_VERSION}.curated_mapping_checksums.{version}",
        "curated_seed_version": version,
        "artifact_kind": "runtime_asset_curated_mapping_checksums",
        "model_facing_feature": False,
        "files": {
            name: {
                "path": str(path),
                "sha256": sha256_file(path),
                "size_bytes": path.stat().st_size,
                "required": True,
            }
            for name, path in {
                f"curated_drug_name_to_omop_standard_drug_{version}.parquet": paths["parquet"],
                f"curated_drug_name_to_omop_standard_drug_{version}.csv": paths["csv"],
                "curated_mapping_review_notes.md": paths["notes"],
            }.items()
            if path.exists()
        },
    }
    write_json(paths["checksums"], checksum_payload)
    validation = {
        "schema_version": f"{SCHEMA_VERSION}.curated_mapping_validation.{version}",
        "curated_seed_version": version,
        "artifact_kind": "runtime_asset_curated_mapping_validation",
        "model_facing_feature": False,
        "required_fields": list(fields),
        "curated_asset_status": curated_status,
        "curated_asset_gate": bool(not errors),
        "curated_approved_rows_available_gate": bool(approved_count > 0 and not errors),
        "row_count": row_count,
        "approved_count": approved_count,
        "blocked_count": blocked_count,
        "needs_review_count": needs_review_count,
        "approved_with_atc_bridge_count": approved_with_atc_bridge_count,
        "approved_without_atc_bridge_count": approved_without_atc_bridge_count,
        "approved_placeholder_evidence_count": approved_placeholder_evidence_count,
        "approved_canonical_metadata_mismatch_count": approved_canonical_metadata_mismatch_count,
        "duplicate_approved_normalized_name_count": duplicate_approved_names,
        "errors": errors,
        "warnings": warnings,
        "paths": {key: str(path) for key, path in paths.items()},
        "curated_seed_path_source": "explicit_cli_path" if curated_seed_path is not None else "default_asset_pack_path",
        "bridge_asset_pack_dir": str(bridge_asset_pack_dir or asset_pack_dir),
        "checksums_sha256": sha256_file(paths["checksums"]),
    }
    write_json(paths["validation"], validation)
    return validation

def create_curated_candidates_view(con: Any, *, curated_seed_path: Path, atc_bridge_path: Path) -> None:
    con.execute(f"CREATE OR REPLACE TEMP TABLE curated_seed_raw AS SELECT * FROM {curated_seed_table_sql(curated_seed_path)}")
    con.execute(f"CREATE OR REPLACE TEMP TABLE curated_atc_bridge AS SELECT * FROM read_parquet('{sql_path(atc_bridge_path)}')")
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE curated_candidates AS
        SELECT
          s.normalized_drug_name,
          COUNT(DISTINCT s.omop_standard_drug_concept_id)::BIGINT AS standard_drug_candidate_count,
          COUNT(DISTINCT b.atc_code)::BIGINT AS atc_bridge_candidate_count,
          string_agg(DISTINCT s.raw_drug_name_examples, '|' ORDER BY s.raw_drug_name_examples) FILTER (WHERE s.raw_drug_name_examples IS NOT NULL) AS raw_drug_name_examples,
          string_agg(DISTINCT s.omop_standard_drug_concept_id, '|' ORDER BY s.omop_standard_drug_concept_id) FILTER (WHERE s.omop_standard_drug_concept_id IS NOT NULL) AS candidate_standard_drug_concept_ids,
          string_agg(DISTINCT s.omop_standard_drug_concept_code, '|' ORDER BY s.omop_standard_drug_concept_code) FILTER (WHERE s.omop_standard_drug_concept_code IS NOT NULL) AS candidate_standard_drug_concept_codes,
          string_agg(DISTINCT s.omop_standard_drug_concept_name, '|' ORDER BY s.omop_standard_drug_concept_name) FILTER (WHERE s.omop_standard_drug_concept_name IS NOT NULL) AS candidate_standard_drug_concept_names,
          string_agg(DISTINCT s.omop_standard_drug_concept_class_id, '|' ORDER BY s.omop_standard_drug_concept_class_id) FILTER (WHERE s.omop_standard_drug_concept_class_id IS NOT NULL) AS candidate_standard_drug_concept_classes,
          string_agg(DISTINCT b.atc_code, '|' ORDER BY b.atc_code) FILTER (WHERE b.atc_code IS NOT NULL) AS candidate_atc_codes,
          string_agg(DISTINCT b.atc_name, '|' ORDER BY b.atc_name) FILTER (WHERE b.atc_name IS NOT NULL) AS candidate_atc_names,
          string_agg(DISTINCT b.atc_level, '|' ORDER BY b.atc_level) FILTER (WHERE b.atc_level IS NOT NULL) AS candidate_atc_levels,
          string_agg(DISTINCT CASE WHEN s.omop_standard_drug_vocabulary_id = 'RxNorm' THEN s.omop_standard_drug_concept_code ELSE NULL END, '|' ORDER BY CASE WHEN s.omop_standard_drug_vocabulary_id = 'RxNorm' THEN s.omop_standard_drug_concept_code ELSE NULL END) FILTER (WHERE s.omop_standard_drug_vocabulary_id = 'RxNorm') AS rxnorm_rxcuis,
          string_agg(DISTINCT s.omop_standard_drug_vocabulary_id, '|' ORDER BY s.omop_standard_drug_vocabulary_id) FILTER (WHERE s.omop_standard_drug_vocabulary_id IS NOT NULL) AS standard_drug_vocabulary_ids,
          string_agg(DISTINCT s.mapping_method, '|' ORDER BY s.mapping_method) FILTER (WHERE s.mapping_method IS NOT NULL) AS matched_source_name_kinds,
          string_agg(DISTINCT s.reviewer_note, '|' ORDER BY s.reviewer_note) FILTER (WHERE s.reviewer_note IS NOT NULL) AS matched_source_names,
          'curated_approved' AS candidate_status,
          true AS auto_eligible,
          false AS review_required,
          true AS curated_override_applied
        FROM curated_seed_raw s
        JOIN curated_atc_bridge b ON b.standard_drug_concept_id = s.omop_standard_drug_concept_id
        WHERE s.review_status = 'approved'
        GROUP BY s.normalized_drug_name
        """
    )


def create_empty_curated_candidates_view(con: Any) -> None:
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE curated_candidates AS
        SELECT
          '' AS normalized_drug_name,
          0::BIGINT AS standard_drug_candidate_count,
          0::BIGINT AS atc_bridge_candidate_count,
          '' AS raw_drug_name_examples,
          '' AS candidate_standard_drug_concept_ids,
          '' AS candidate_standard_drug_concept_codes,
          '' AS candidate_standard_drug_concept_names,
          '' AS candidate_standard_drug_concept_classes,
          '' AS candidate_atc_codes,
          '' AS candidate_atc_names,
          '' AS candidate_atc_levels,
          '' AS rxnorm_rxcuis,
          '' AS standard_drug_vocabulary_ids,
          '' AS matched_source_name_kinds,
          '' AS matched_source_names,
          'no_curated_mapping' AS candidate_status,
          false AS auto_eligible,
          false AS review_required,
          false AS curated_override_applied
        WHERE false
        """
    )


def curated_seed_application_status(curated_seed_path: Path | None, curated_validation: dict[str, Any] | None) -> dict[str, Any]:
    if curated_seed_path is None:
        return {"gate": False, "status": "no_curated_seed_configured", "reason": "no curated seed path supplied"}
    if not curated_seed_path.exists():
        return {"gate": False, "status": "missing_curated_seed", "reason": f"curated seed not found: {curated_seed_path}"}
    validation = curated_validation or {}
    if not validation:
        return {"gate": False, "status": "validation_missing", "reason": "curated seed validation was not supplied"}
    if not validation.get("curated_asset_gate", False):
        return {"gate": False, "status": "blocked_by_curated_validation_errors", "reason": "curated seed validation failed"}
    if not validation.get("curated_approved_rows_available_gate", False):
        return {"gate": False, "status": "blocked_by_no_approved_curated_rows", "reason": "no approved curated rows with ATC bridge"}
    return {"gate": True, "status": "applied", "reason": "curated seed validation passed and approved rows are available"}


def build_athena_asset_pack(
    *,
    athena_medication_root: Path,
    semantic_root: Path,
    drug_name_inventory: Path,
    output_dir: Path,
    atc_levels: tuple[str, ...] = DEFAULT_ATC_LEVELS,
    asset_pack_name: str = ASSET_PACK_NAME,
    threads: int = 4,
) -> dict[str, Any]:
    duckdb = import_duckdb()
    con = duckdb.connect(database=":memory:")
    con.execute(f"PRAGMA threads={max(1, int(threads))}")
    output_dir.mkdir(parents=True, exist_ok=True)
    derived_dir = output_dir / "derived"
    audits_dir = output_dir / "audits"
    derived_dir.mkdir(parents=True, exist_ok=True)
    audits_dir.mkdir(parents=True, exist_ok=True)
    ensure_required_files(athena_medication_root)
    if not drug_name_inventory.exists():
        raise FileNotFoundError(f"drug-name inventory not found: {drug_name_inventory}")

    create_base_views(con, athena_medication_root)
    metadata_paths = build_manifest_and_policy(athena_medication_root, output_dir, con, atc_levels, asset_pack_name=asset_pack_name)
    vocab_payload = vocab_inventory(con, audits_dir / "omop_athena_vocab_inventory.json")
    relationship_inventory(con, audits_dir / "omop_athena_relationship_inventory.json")
    build_source_to_standard_drug(con)

    checksums = json.loads((output_dir / "athena_file_checksums.json").read_text())
    concept_sha = checksums["files"]["CONCEPT.csv"]["sha256"]
    concept_relationship_sha = checksums["files"]["CONCEPT_RELATIONSHIP.csv"]["sha256"]
    concept_ancestor_sha = checksums["files"]["CONCEPT_ANCESTOR.csv"]["sha256"]
    version_summary = json.dumps(read_json(output_dir / "athena_vocabulary_versions.json").get("selected_vocabularies", {}), sort_keys=True)
    data_version_digest = hashlib.sha256(version_summary.encode("utf-8")).hexdigest()

    ndc_path = derived_dir / "omop_ndc_to_standard_drug.parquet"
    atc_bridge_path = derived_dir / "omop_standard_drug_to_atc_bridge.parquet"
    candidate_index_path = derived_dir / "omop_drug_name_candidate_index.parquet"
    candidate_matches_path = derived_dir / "omop_drug_name_to_standard_drug_candidates.parquet"
    ndc_rows = build_ndc_to_standard_drug(con, ndc_path, data_version_digest, concept_relationship_sha)
    bridge_rows = build_standard_drug_to_atc_bridge(con, atc_bridge_path, atc_levels, concept_ancestor_sha)
    atc_level_inventory(con, atc_bridge_path, audits_dir / "omop_athena_atc_level_inventory.json")
    candidate_index_rows = build_drug_name_candidate_index(con, candidate_index_path, atc_bridge_path)
    candidate_match_rows = build_drug_name_to_standard_candidates(
        con,
        inventory_path=drug_name_inventory,
        candidate_index_path=candidate_index_path,
        atc_bridge_path=atc_bridge_path,
        output_path=candidate_matches_path,
    )
    summary_payload = drug_name_match_summary(con, candidate_matches_path, audits_dir / "omop_athena_drug_name_match_summary.json")
    ambiguity_rows = write_ambiguity_audit(con, candidate_matches_path, candidate_index_path, audits_dir / "omop_athena_ambiguity_audit.parquet")

    # Generated bridge cache checksums are local runtime assets, not model-facing patient features.
    generated = {
        "derived/omop_ndc_to_standard_drug.parquet": ndc_path,
        "derived/omop_standard_drug_to_atc_bridge.parquet": atc_bridge_path,
        "derived/omop_drug_name_candidate_index.parquet": candidate_index_path,
        "derived/omop_drug_name_to_standard_drug_candidates.parquet": candidate_matches_path,
    }
    checksums = json.loads((output_dir / "athena_file_checksums.json").read_text())
    for name, path in generated.items():
        checksums["files"][name] = {"path": str(path), "sha256": sha256_file(path), "size_bytes": path.stat().st_size, "required": True}
    write_json(output_dir / "athena_file_checksums.json", checksums)

    validation = validate_omop_athena_asset_pack(
        output_dir,
        bridge_rows=bridge_rows,
        candidate_rows=candidate_index_rows,
        asset_pack_name=asset_pack_name,
    )
    result = {
        "schema_version": asset_pack_name,
        "asset_pack": asset_pack_name,
        "artifact_kind": "runtime_asset_pack_build_result",
        "model_facing_feature": False,
        "semantic_root": str(semantic_root),
        "athena_medication_root": str(athena_medication_root),
        "drug_name_inventory": str(drug_name_inventory),
        "output_dir": str(output_dir),
        "atc_levels": list(atc_levels),
        "metadata_paths": {key: str(path) for key, path in metadata_paths.items()},
        "derived_paths": {
            "omop_ndc_to_standard_drug": str(ndc_path),
            "omop_standard_drug_to_atc_bridge": str(atc_bridge_path),
            "omop_drug_name_candidate_index": str(candidate_index_path),
            "omop_drug_name_to_standard_drug_candidates": str(candidate_matches_path),
        },
        "audit_paths": {
            "omop_athena_vocab_inventory": str(audits_dir / "omop_athena_vocab_inventory.json"),
            "omop_athena_relationship_inventory": str(audits_dir / "omop_athena_relationship_inventory.json"),
            "omop_athena_atc_level_inventory": str(audits_dir / "omop_athena_atc_level_inventory.json"),
            "omop_athena_drug_name_match_summary": str(audits_dir / "omop_athena_drug_name_match_summary.json"),
            "omop_athena_ambiguity_audit": str(audits_dir / "omop_athena_ambiguity_audit.parquet"),
            "omop_athena_asset_validation": str(audits_dir / "omop_athena_asset_validation.json"),
        },
        "row_counts": {
            "ndc_to_standard_drug": ndc_rows,
            "standard_drug_to_atc_bridge": bridge_rows,
            "drug_name_candidate_index": candidate_index_rows,
            "drug_name_to_standard_drug_candidates": candidate_match_rows,
            "ambiguity_audit": ambiguity_rows,
        },
        "vocab_inventory": vocab_payload,
        "relationship_inventory_path": str(audits_dir / "omop_athena_relationship_inventory.json"),
        "atc_level_inventory_path": str(audits_dir / "omop_athena_atc_level_inventory.json"),
        "drug_name_match_summary": summary_payload,
        "asset_validation": validation,
        "raw_athena_cancer_exclusion_gate": True,
        "raw_athena_cancer_path_configured": None,
        "raw_athena_cancer_read": False,
        "raw_athena_cancer_exclusion_evidence": "Medication asset-pack builder has no cancer vocabulary input and writes cancer scope as report-only/future.",
        "concept_csv_sha256": concept_sha,
    }
    write_json(output_dir / "omop_athena_asset_pack_build_result.json", result)
    return result


def revalidate_sample1000_provenance(
    con: Any,
    *,
    sample_path: Path,
    manifest_path: Path | None,
    selection_audit_path: Path | None,
    top5_root: Path | None,
) -> dict[str, Any]:
    if not sample_path.exists():
        raise FileNotFoundError(f"sample1000 parquet not found: {sample_path}")
    manifest = read_json(manifest_path)
    selection = read_json(selection_audit_path)
    manifest_present = manifest_path is not None and manifest_path.exists()
    selection_audit_present = selection_audit_path is not None and selection_audit_path.exists()
    sample_rows = int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(sample_path)}')").fetchone()[0] or 0)
    source_counts = dict(
        con.execute(f"SELECT source_event_table, COUNT(*)::BIGINT FROM read_parquet('{sql_path(sample_path)}') GROUP BY 1").fetchall()
    )
    prompt_visible = int(
        con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(sample_path)}') WHERE included_in_prompt IS TRUE").fetchone()[0] or 0
    )
    before_landmark = int(
        con.execute(
            f"SELECT COUNT(*) FROM read_parquet('{sql_path(sample_path)}') WHERE event_available_time <= landmark_time"
        ).fetchone()[0]
        or 0
    )
    provenance_nonblank = int(
        con.execute(
            f"SELECT COUNT(*) FROM read_parquet('{sql_path(sample_path)}') WHERE COALESCE(source_provenance_hash, '') <> '' AND COALESCE(source_event_id, '') <> ''"
        ).fetchone()[0]
        or 0
    )
    manifest_count = manifest.get("sample_size_emitted")
    selection_count = selection.get("sample_size_emitted")
    manifest_root_ok = False
    if manifest_present and manifest:
        root_resolution = manifest.get("root_resolution") or {}
        manifest_root_ok = bool(root_resolution.get("all_present_fields_match", False))
        if top5_root is not None:
            expected = str(top5_root.resolve())
            seen = str(root_resolution.get("supplied_top5_root_resolved") or "")
            manifest_root_ok = manifest_root_ok and seen == expected
    selection_root_ok = False
    if selection_audit_present and selection:
        root_resolution = selection.get("root_resolution") or {}
        selection_root_ok = bool(root_resolution.get("all_present_fields_match", False))
        if top5_root is not None:
            expected = str(top5_root.resolve())
            seen = str(root_resolution.get("supplied_top5_root_resolved") or "")
            selection_root_ok = selection_root_ok and seen == expected
    frozen_revalidated_count: int | None = None
    frozen_paths: dict[str, Any] = {}
    frozen_revalidation_available = False
    if top5_root is not None:
        events = top5_root / "benchmark_input_events_top5.parquet"
        landmarks = top5_root / "top5_landmarks.parquet"
        frozen_paths = {"input_events_path": str(events), "landmarks_path": str(landmarks)}
        if events.exists() and landmarks.exists():
            frozen_revalidation_available = True
            frozen_revalidated_count = int(
                con.execute(
                    f"""
                    SELECT COUNT(*)::BIGINT
                    FROM read_parquet('{sql_path(sample_path)}') s
                    WHERE EXISTS (
                      SELECT 1
                      FROM read_parquet('{sql_path(events)}') e
                      JOIN read_parquet('{sql_path(landmarks)}') l
                        ON l.landmark_id = e.landmark_id
                      WHERE e.landmark_id = s.landmark_id
                        AND e.event_id = s.source_event_id
                        AND e.event_source_table = s.source_event_table
                        AND e.provenance_hash = s.source_provenance_hash
                        AND e.event_source_table IN ('prescriptions', 'pharmacy')
                        AND e.included_in_prompt IS TRUE
                        AND e.event_available_time <= l.landmark_time
                    )
                    """
                ).fetchone()[0]
                or 0
            )
    source_allowlist_ok = set(map(str, source_counts)) <= {"prescriptions", "pharmacy"}
    count_matches_manifest = manifest_present and manifest_count == sample_rows
    count_matches_selection = selection_audit_present and selection_count == sample_rows
    hard_gates = manifest.get("hard_gate_summary", {}) if manifest else {}
    hard_gate_ok = bool(hard_gates) and all(
        bool(hard_gates.get(key, False)) for key in ("frozen_source_gate", "prompt_visibility_gate", "provenance_gate")
    )
    manifest_selection_evidence_gate = bool(
        manifest_present
        and selection_audit_present
        and count_matches_manifest
        and count_matches_selection
        and manifest_root_ok
        and selection_root_ok
        and hard_gate_ok
    )
    frozen_revalidation_gate = bool(frozen_revalidation_available and frozen_revalidated_count == sample_rows)
    evidence_gate = manifest_selection_evidence_gate or frozen_revalidation_gate
    sample_provenance_gate = bool(
        sample_rows > 0
        and source_allowlist_ok
        and prompt_visible == sample_rows
        and before_landmark == sample_rows
        and provenance_nonblank == sample_rows
        and evidence_gate
    )
    return {
        "sample_provenance_gate": sample_provenance_gate,
        "manifest_present": manifest_present,
        "selection_audit_present": selection_audit_present,
        "sample_rows": sample_rows,
        "manifest_sample_size_emitted": manifest_count,
        "selection_audit_sample_size_emitted": selection_count,
        "count_matches_manifest": count_matches_manifest,
        "count_matches_selection": count_matches_selection,
        "source_counts": {str(k): int(v) for k, v in source_counts.items()},
        "source_allowlist_ok": source_allowlist_ok,
        "prompt_visible_count": prompt_visible,
        "before_landmark_count": before_landmark,
        "provenance_nonblank_count": provenance_nonblank,
        "manifest_root_ok": manifest_root_ok,
        "selection_root_ok": selection_root_ok,
        "manifest_hard_gate_ok": hard_gate_ok,
        "manifest_selection_evidence_gate": manifest_selection_evidence_gate,
        "frozen_revalidation_available": frozen_revalidation_available,
        "frozen_revalidation_gate": frozen_revalidation_gate,
        "evidence_gate": evidence_gate,
        "frozen_revalidated_count": frozen_revalidated_count,
        **frozen_paths,
    }


def write_sample1000_omop_athena_audit(
    *,
    semantic_root: Path,
    asset_pack_dir: Path,
    sample_path: Path,
    manifest_path: Path | None,
    selection_audit_path: Path | None,
    top5_root: Path | None,
    output_suffix: str = "omop_athena",
    curated_seed_path: Path | None = None,
    curated_validation: dict[str, Any] | None = None,
) -> dict[str, Any]:
    duckdb = import_duckdb()
    con = duckdb.connect(database=":memory:")
    audits_dir = semantic_root / "audits"
    audits_dir.mkdir(parents=True, exist_ok=True)
    candidate_matches_path = asset_pack_dir / "derived" / "omop_drug_name_to_standard_drug_candidates.parquet"
    atc_bridge_path = asset_pack_dir / "derived" / "omop_standard_drug_to_atc_bridge.parquet"
    asset_validation_path = asset_pack_dir / "audits" / "omop_athena_asset_validation.json"
    asset_validation = read_json(asset_validation_path)
    provenance = revalidate_sample1000_provenance(
        con,
        sample_path=sample_path,
        manifest_path=manifest_path,
        selection_audit_path=selection_audit_path,
        top5_root=top5_root,
    )
    raw_name = "COALESCE(NULLIF(normalized_code, ''), " + normalized_drug_name_sql(json_drug_name_expr("event_payload_json")) + ")"
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE sample_names AS
        SELECT
          landmark_id,
          subject_id,
          hadm_id,
          stay_id,
          split,
          benchmark_cancer_type,
          source_event_id,
          source_event_table,
          event_available_time,
          landmark_time,
          included_in_prompt,
          source_provenance_hash,
          original_code,
          original_code_system,
          {raw_name} AS normalized_drug_name,
          event_payload_json
        FROM read_parquet('{sql_path(sample_path)}')
        """
    )
    con.execute(f"CREATE OR REPLACE TEMP TABLE name_candidates AS SELECT * FROM read_parquet('{sql_path(candidate_matches_path)}')")
    con.execute(f"CREATE OR REPLACE TEMP TABLE atc_bridge AS SELECT * FROM read_parquet('{sql_path(atc_bridge_path)}')")
    if curated_seed_path is not None and curated_validation is None:
        curated_validation = validate_curated_seed_asset(asset_pack_dir, curated_seed_path=curated_seed_path)
    curated_application = curated_seed_application_status(curated_seed_path, curated_validation)
    if curated_application["gate"]:
        assert curated_seed_path is not None
        create_curated_candidates_view(con, curated_seed_path=curated_seed_path, atc_bridge_path=atc_bridge_path)
    else:
        create_empty_curated_candidates_view(con)
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE sample_joined AS
        SELECT
          s.*,
          COALESCE(cur.candidate_status, c.candidate_status, 'no_match') AS candidate_status,
          COALESCE(cur.auto_eligible, c.auto_eligible, false) AS auto_eligible,
          COALESCE(cur.review_required, c.review_required, false) AS review_required,
          COALESCE(cur.standard_drug_candidate_count, c.standard_drug_candidate_count, 0)::BIGINT AS standard_drug_candidate_count,
          COALESCE(cur.atc_bridge_candidate_count, c.atc_bridge_candidate_count, 0)::BIGINT AS atc_bridge_candidate_count,
          COALESCE(cur.matched_source_names, c.matched_source_names, '') AS matched_source_names,
          COALESCE(cur.matched_source_name_kinds, c.matched_source_name_kinds, '') AS matched_source_name_kinds,
          COALESCE(cur.candidate_standard_drug_concept_ids, c.candidate_standard_drug_concept_ids, '') AS candidate_standard_drug_concept_ids,
          COALESCE(cur.candidate_standard_drug_concept_codes, c.candidate_standard_drug_concept_codes, '') AS candidate_standard_drug_concept_codes,
          COALESCE(cur.candidate_standard_drug_concept_names, c.candidate_standard_drug_concept_names, '') AS candidate_standard_drug_concept_names,
          COALESCE(cur.candidate_standard_drug_concept_classes, c.candidate_standard_drug_concept_classes, '') AS candidate_standard_drug_concept_classes,
          COALESCE(cur.candidate_atc_codes, c.candidate_atc_codes, '') AS candidate_atc_codes,
          COALESCE(cur.candidate_atc_names, c.candidate_atc_names, '') AS candidate_atc_names,
          COALESCE(cur.candidate_atc_levels, c.candidate_atc_levels, '') AS candidate_atc_levels,
          COALESCE(cur.rxnorm_rxcuis, c.rxnorm_rxcuis, '') AS rxnorm_rxcuis,
          COALESCE(cur.standard_drug_vocabulary_ids, c.standard_drug_vocabulary_ids, '') AS standard_drug_vocabulary_ids,
          COALESCE(cur.curated_override_applied, false) AS curated_override_applied
        FROM sample_names s
        LEFT JOIN name_candidates c USING (normalized_drug_name)
        LEFT JOIN curated_candidates cur USING (normalized_drug_name)
        """
    )
    mapped_preview_path = audits_dir / f"read_layer_medication_mapped_preview_sample1000_{output_suffix}.csv"
    unmapped_path = audits_dir / f"read_layer_medication_unmapped_sample1000_{output_suffix}.parquet"
    one_to_many_path = audits_dir / f"medication_atc_one_to_many_audit_sample1000_{output_suffix}.parquet"
    audit_path = audits_dir / f"read_layer_medication_resolution_audit_sample1000_{output_suffix}.json"
    con.execute(
        f"""
        COPY (
          SELECT
            landmark_id,
            source_event_id,
            source_event_table,
            original_code,
            original_code_system,
            normalized_drug_name,
            candidate_standard_drug_concept_ids,
            candidate_atc_codes,
            rxnorm_rxcuis,
            standard_drug_vocabulary_ids,
            candidate_status,
            auto_eligible,
            review_required,
            split,
            false AS model_facing_feature,
            'audit_only_omop_athena_sample1000_mapping_preview' AS artifact_kind
          FROM sample_joined
          WHERE auto_eligible IS TRUE
          ORDER BY landmark_id, source_event_id
          LIMIT 200
        ) TO '{sql_path(mapped_preview_path)}' (HEADER, DELIMITER ',')
        """
    )
    con.execute(
        f"""
        COPY (
          SELECT
            landmark_id,
            source_event_id,
            source_event_table,
            original_code,
            original_code_system,
            normalized_drug_name,
            CASE
              WHEN candidate_status = 'exact_ambiguous' THEN 'exact_ambiguous_review_required'
              WHEN candidate_status = 'nonstandard_only' THEN 'nonstandard_only_no_standard_drug_bridge'
              WHEN candidate_status = 'no_atc_bridge' THEN 'standard_drug_without_atc_l3_l4_bridge'
              WHEN candidate_status = 'no_match' THEN 'drug_name_no_exact_omop_match'
              ELSE 'audit_only_no_model_facing_emission'
            END AS unmapped_reason,
            candidate_status,
            auto_eligible,
            review_required,
            split,
            false AS model_facing_allowed,
            false AS model_facing_feature,
            'audit_only_omop_athena_sample1000_unmapped_report' AS artifact_kind
          FROM sample_joined
          WHERE auto_eligible IS FALSE
          ORDER BY landmark_id, source_event_id
        ) TO '{sql_path(unmapped_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    con.execute(
        f"""
        COPY (
          SELECT
            landmark_id,
            source_event_id,
            source_event_table,
            normalized_drug_name,
            candidate_standard_drug_concept_ids,
            candidate_atc_codes,
            atc_bridge_candidate_count,
            candidate_status,
            true AS one_to_many_atc,
            'emit_all_level_filtered_audit_only' AS deterministic_policy,
            false AS model_facing_feature,
            'audit_only_omop_athena_sample1000_one_to_many' AS artifact_kind
          FROM sample_joined
          WHERE auto_eligible IS TRUE AND atc_bridge_candidate_count > 1
          ORDER BY atc_bridge_candidate_count DESC, normalized_drug_name
        ) TO '{sql_path(one_to_many_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    input_rows = provenance["sample_rows"]
    mapped = int(con.execute("SELECT COUNT(*) FROM sample_joined WHERE auto_eligible IS TRUE").fetchone()[0] or 0)
    atc_candidate_count = int(con.execute("SELECT COUNT(*) FROM sample_joined WHERE atc_bridge_candidate_count > 0").fetchone()[0] or 0)
    atc_count = int(con.execute("SELECT COUNT(*) FROM sample_joined WHERE auto_eligible IS TRUE AND atc_bridge_candidate_count > 0").fetchone()[0] or 0)
    status_counts = dict(con.execute("SELECT candidate_status, COUNT(*)::BIGINT FROM sample_joined GROUP BY 1").fetchall())
    one_to_many = int(con.execute("SELECT COUNT(*) FROM sample_joined WHERE auto_eligible IS TRUE AND atc_bridge_candidate_count > 1").fetchone()[0] or 0)
    unmapped_reason_counts = dict(
        con.execute(
            f"SELECT unmapped_reason, COUNT(*)::BIGINT FROM read_parquet('{sql_path(unmapped_path)}') GROUP BY 1"
        ).fetchall()
    )
    audit = {
        "schema_version": f"{SCHEMA_VERSION}.sample1000_audit",
        "artifact_kind": f"audit_only_sample1000_{output_suffix}_resolution_audit",
        "model_facing_feature": False,
        "mode": "audit_only",
        "curated_seed_path": str(curated_seed_path) if curated_seed_path is not None else None,
        "curated_seed_application_gate": bool(curated_application["gate"]),
        "curated_seed_application_status": curated_application,
        "curated_mapping_validation": curated_validation or {},
        "curated_override_count": int(con.execute("SELECT COUNT(*) FROM sample_joined WHERE curated_override_applied IS TRUE").fetchone()[0] or 0),
        "input_rows": input_rows,
        "mapped_to_omop_standard_drug_count": mapped,
        "mapped_to_atc_count": atc_count,
        "has_atc_candidate_count": atc_candidate_count,
        "mapping_eligible_rate": (mapped / input_rows) if input_rows else 0.0,
        "exact_unique_count": int(status_counts.get("exact_unique", 0)),
        "exact_ambiguous_count": int(status_counts.get("exact_ambiguous", 0)),
        "nonstandard_only_count": int(status_counts.get("nonstandard_only", 0)),
        "no_atc_bridge_count": int(status_counts.get("no_atc_bridge", 0)),
        "no_match_count": int(status_counts.get("no_match", 0)),
        "one_to_many_atc_count": one_to_many,
        "unmapped_reason_counts": {str(k): int(v) for k, v in unmapped_reason_counts.items()},
        "asset_license_gate": bool(asset_validation.get("asset_license_gate", False)),
        "athena_bridge_available_gate": bool(asset_validation.get("omop_standard_drug_to_atc_bridge_available_gate", False)),
        "sample_provenance_gate": bool(provenance["sample_provenance_gate"]),
        "sample_provenance": provenance,
        "model_facing_emission_allowed": False,
        "emitted_model_facing_tables": [],
        "paths": {
            "mapped_preview_csv": str(mapped_preview_path),
            "unmapped_report_parquet": str(unmapped_path),
            "one_to_many_audit_parquet": str(one_to_many_path),
        },
    }
    write_json(audit_path, audit)
    return audit


def audit_suffix_part(output_suffix: str) -> str:
    return "" if output_suffix == "omop_athena" else f"_{output_suffix}"


def write_mapped_row_inspection(con: Any, audits_dir: Path, *, output_suffix: str = "omop_athena") -> dict[str, Any]:
    suffix = audit_suffix_part(output_suffix)
    parquet_path = audits_dir / f"omop_athena_mapped_96_inspection{suffix}.parquet"
    csv_path = audits_dir / f"omop_athena_mapped_96_inspection{suffix}.csv"
    summary_path = audits_dir / f"omop_athena_mapped_96_summary{suffix}.json"
    con.execute(
        f"""
        COPY (
          SELECT
            landmark_id,
            subject_id,
            hadm_id,
            stay_id,
            split,
            benchmark_cancer_type,
            source_event_id,
            source_event_table,
            event_available_time,
            landmark_time,
            included_in_prompt,
            raw_drug_name,
            normalized_drug_name,
            matched_source_names AS matched_source_name,
            matched_source_name_kinds AS matched_source_name_kind,
            candidate_standard_drug_concept_ids AS standard_drug_concept_id,
            candidate_standard_drug_concept_codes AS standard_drug_concept_code,
            candidate_standard_drug_concept_names AS standard_drug_concept_name,
            standard_drug_vocabulary_ids AS standard_drug_vocabulary_id,
            candidate_standard_drug_concept_classes AS standard_drug_concept_class_id,
            rxnorm_rxcuis AS rxnorm_rxcui,
            candidate_atc_codes AS atc_code,
            candidate_atc_names AS atc_name,
            candidate_atc_levels AS atc_level,
            CASE WHEN candidate_status = 'curated_approved' THEN 'curated_approved' ELSE 'exact_match_policy' END AS mapping_method,
            candidate_status,
            standard_drug_candidate_count AS candidate_count,
            atc_bridge_candidate_count,
            CASE WHEN review_required THEN 'review_required' ELSE 'not_ambiguous' END AS ambiguity_status,
            COUNT(*) OVER (PARTITION BY normalized_drug_name)::BIGINT AS event_count_for_this_drug_name,
            source_provenance_hash,
            false AS model_facing_feature,
            'audit_only_omop_athena_mapped_row_inspection' AS artifact_kind
          FROM full_joined
          WHERE auto_eligible IS TRUE
          ORDER BY normalized_drug_name, landmark_id, source_event_id
        ) TO '{sql_path(parquet_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    con.execute(f"COPY (SELECT * FROM read_parquet('{sql_path(parquet_path)}')) TO '{sql_path(csv_path)}' (HEADER, DELIMITER ',')")
    mapped_rows = int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(parquet_path)}')").fetchone()[0] or 0)
    distinct_names = int(
        con.execute(f"SELECT COUNT(DISTINCT normalized_drug_name) FROM read_parquet('{sql_path(parquet_path)}')").fetchone()[0]
        or 0
    )
    top_names = con.execute(
        f"""
        SELECT normalized_drug_name, COUNT(*)::BIGINT AS n
        FROM read_parquet('{sql_path(parquet_path)}')
        GROUP BY 1
        ORDER BY n DESC, normalized_drug_name
        LIMIT 25
        """
    ).fetchall()
    top_atc = con.execute(
        f"""
        SELECT atc_code, atc_name, COUNT(*)::BIGINT AS n
        FROM read_parquet('{sql_path(parquet_path)}')
        GROUP BY 1, 2
        ORDER BY n DESC, atc_code
        LIMIT 25
        """
    ).fetchall()
    by_source = dict(con.execute(f"SELECT source_event_table, COUNT(*)::BIGINT FROM read_parquet('{sql_path(parquet_path)}') GROUP BY 1").fetchall())
    by_split = dict(con.execute(f"SELECT split, COUNT(*)::BIGINT FROM read_parquet('{sql_path(parquet_path)}') GROUP BY 1").fetchall())
    suspicious = []
    if mapped_rows == 0:
        suspicious.append("no mapped rows available for inspection")
    if int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{sql_path(parquet_path)}') WHERE candidate_status <> 'exact_unique' AND candidate_status <> 'curated_approved'").fetchone()[0] or 0):
        suspicious.append("mapped rows include non-exact-unique/non-curated statuses")
    summary = {
        "schema_version": f"{SCHEMA_VERSION}.mapped_row_inspection_summary",
        "artifact_kind": "audit_only_omop_athena_mapped_row_inspection_summary",
        "model_facing_feature": False,
        "mapped_row_count": mapped_rows,
        "distinct_normalized_drug_name_count": distinct_names,
        "counts_by_source_table": {str(k): int(v) for k, v in by_source.items()},
        "counts_by_split": {str(k): int(v) for k, v in by_split.items()},
        "top_mapped_normalized_drug_names": [{"normalized_drug_name": row[0], "n": int(row[1])} for row in top_names],
        "top_atc_codes": [{"atc_code": row[0], "atc_name": row[1], "n": int(row[2])} for row in top_atc],
        "suspicious_mapping_warnings": suspicious,
        "paths": {"parquet": str(parquet_path), "csv": str(csv_path), "summary": str(summary_path)},
    }
    write_json(summary_path, summary)
    return summary


def classify_failure_reason_sql() -> str:
    return (
        "CASE "
        "WHEN candidate_status = 'exact_ambiguous' THEN 'exact_match_ambiguous_standard_drug' "
        "WHEN candidate_status = 'nonstandard_only' THEN 'exact_match_nonstandard_only' "
        "WHEN candidate_status = 'no_atc_bridge' THEN 'exact_match_no_atc_bridge' "
        "WHEN regexp_matches(normalized_drug_name, '(MG|MCG|ML|UNIT|UNITS|%|/| TAB| TABLET| CAP| CAPSULE| INJ| INJECTION| SOLN| SOLUTION)') THEN 'drug_name_contains_strength_or_route' "
        "WHEN regexp_matches(normalized_drug_name, '( AND |/|\\+| WITH | COMBO | COMPOUND)') THEN 'drug_name_contains_combo_or_compound' "
        "WHEN length(normalized_drug_name) <= 3 THEN 'drug_name_too_generic' "
        "WHEN candidate_status = 'no_match' THEN 'no_exact_omop_name_match' "
        "ELSE 'drug_name_requires_manual_review' END"
    )


def write_drug_name_failure_analysis(
    con: Any,
    *,
    audits_dir: Path,
    candidate_matches_path: Path,
    output_suffix: str = "omop_athena",
) -> dict[str, Any]:
    suffix = audit_suffix_part(output_suffix)
    failure_json_path = audits_dir / f"omop_athena_drug_name_failure_analysis{suffix}.json"
    unmatched_csv_path = audits_dir / f"omop_athena_unmatched_drug_names_top500{suffix}.csv"
    unmatched_parquet_path = audits_dir / f"omop_athena_unmatched_drug_names_top500{suffix}.parquet"
    ambiguous_parquet_path = audits_dir / f"omop_athena_ambiguous_drug_names_top500{suffix}.parquet"
    topk_curve_path = audits_dir / f"omop_athena_topk_coverage_curve{suffix}.csv"
    con.execute(f"CREATE OR REPLACE TEMP TABLE remediation_candidates AS SELECT * FROM read_parquet('{sql_path(candidate_matches_path)}')")
    failure_reason = classify_failure_reason_sql()
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE failure_rows AS
        SELECT
          normalized_drug_name,
          '' AS raw_drug_name_examples,
          event_count,
          landmark_count,
          subject_count,
          '' AS split_counts,
          '' AS source_table_counts,
          0::BIGINT AS sample1000_count,
          SUM(event_count) OVER (ORDER BY event_count DESC, normalized_drug_name ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
            / NULLIF(SUM(event_count) OVER (), 0) AS cumulative_event_coverage,
          candidate_count AS exact_candidate_count,
          candidate_count AS synonym_candidate_count,
          standard_drug_candidate_count,
          atc_bridge_candidate_count AS atc_candidate_count,
          candidate_status,
          {failure_reason} AS failure_reason,
          CASE
            WHEN candidate_status = 'exact_ambiguous' THEN 'manual_review_resolve_ambiguity'
            WHEN candidate_status = 'no_atc_bridge' THEN 'verify_standard_drug_or_bridge_asset'
            WHEN candidate_status = 'nonstandard_only' THEN 'curate_to_standard_drug'
            WHEN {failure_reason} IN ('drug_name_contains_strength_or_route', 'drug_name_contains_combo_or_compound') THEN 'normalize_or_manual_curate'
            ELSE 'manual_review_or_curated_seed'
          END AS suggested_next_action,
          false AS readiness_eligible,
          false AS model_facing_feature
        FROM remediation_candidates
        WHERE candidate_status <> 'exact_unique'
        ORDER BY event_count DESC, normalized_drug_name
        """
    )
    con.execute(
        f"""
        COPY (
          SELECT *, 'audit_only_unmatched_drug_name_review_queue' AS artifact_kind
          FROM failure_rows
          WHERE candidate_status <> 'exact_ambiguous'
          LIMIT 500
        ) TO '{sql_path(unmatched_parquet_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    con.execute(f"COPY (SELECT * FROM read_parquet('{sql_path(unmatched_parquet_path)}')) TO '{sql_path(unmatched_csv_path)}' (HEADER, DELIMITER ',')")
    con.execute(
        f"""
        COPY (
          SELECT *, 'audit_only_ambiguous_drug_name_review_queue' AS artifact_kind
          FROM failure_rows
          WHERE candidate_status = 'exact_ambiguous'
          LIMIT 500
        ) TO '{sql_path(ambiguous_parquet_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    total_events = int(con.execute("SELECT COALESCE(SUM(event_count), 0)::BIGINT FROM remediation_candidates").fetchone()[0] or 0)
    total_landmarks = int(con.execute("SELECT COALESCE(SUM(landmark_count), 0)::BIGINT FROM remediation_candidates").fetchone()[0] or 0)
    total_subjects = int(con.execute("SELECT COALESCE(SUM(subject_count), 0)::BIGINT FROM remediation_candidates").fetchone()[0] or 0)
    points_sql = " UNION ALL ".join(f"SELECT '{point}' AS top_k_label, {point}::BIGINT AS top_k_value" for point in TOPK_COVERAGE_POINTS)
    points_sql += " UNION ALL SELECT 'all' AS top_k_label, COUNT(*)::BIGINT AS top_k_value FROM remediation_candidates"
    con.execute(
        f"""
        COPY (
          WITH ranked AS (
            SELECT
              *,
              row_number() OVER (ORDER BY event_count DESC, normalized_drug_name) AS rn
            FROM remediation_candidates
          ), points AS ({points_sql})
          SELECT
            p.top_k_label AS top_k,
            COALESCE(SUM(CASE WHEN r.rn <= p.top_k_value THEN r.event_count ELSE 0 END), 0) / NULLIF({total_events}, 0) AS event_coverage,
            COALESCE(SUM(CASE WHEN r.rn <= p.top_k_value THEN r.landmark_count ELSE 0 END), 0) / NULLIF({total_landmarks}, 0) AS landmark_coverage,
            COALESCE(SUM(CASE WHEN r.rn <= p.top_k_value THEN r.subject_count ELSE 0 END), 0) / NULLIF({total_subjects}, 0) AS subject_coverage,
            COALESCE(SUM(CASE WHEN r.rn <= p.top_k_value AND r.candidate_status = 'exact_unique' THEN r.event_count ELSE 0 END), 0)::BIGINT AS mapped_count,
            COALESCE(SUM(CASE WHEN r.rn <= p.top_k_value AND r.candidate_status <> 'exact_unique' THEN r.event_count ELSE 0 END), 0)::BIGINT AS unmapped_count,
            COALESCE(SUM(CASE WHEN r.rn <= p.top_k_value AND r.candidate_status = 'exact_ambiguous' THEN r.event_count ELSE 0 END), 0)::BIGINT AS ambiguous_count,
            COALESCE(SUM(CASE WHEN r.rn <= p.top_k_value AND r.candidate_status = 'nonstandard_only' THEN r.event_count ELSE 0 END), 0)::BIGINT AS nonstandard_only_count,
            COALESCE(SUM(CASE WHEN r.rn <= p.top_k_value AND r.candidate_status = 'no_atc_bridge' THEN r.event_count ELSE 0 END), 0)::BIGINT AS no_atc_bridge_count,
            COALESCE(SUM(CASE WHEN r.rn <= p.top_k_value AND r.candidate_status = 'no_match' THEN r.event_count ELSE 0 END), 0)::BIGINT AS no_match_count,
            false AS readiness_eligible,
            false AS model_facing_feature,
            'audit_only_topk_coverage_curve' AS artifact_kind
          FROM points p
          CROSS JOIN ranked r
          GROUP BY p.top_k_label, p.top_k_value
          ORDER BY CASE WHEN p.top_k_label = 'all' THEN 999999999 ELSE p.top_k_value END
        ) TO '{sql_path(topk_curve_path)}' (HEADER, DELIMITER ',')
        """
    )
    status_counts = con.execute(
        """
        SELECT candidate_status, COUNT(*)::BIGINT AS name_count, SUM(event_count)::BIGINT AS event_count
        FROM remediation_candidates
        GROUP BY 1
        ORDER BY 1
        """
    ).fetchall()
    reason_counts = con.execute(
        """
        SELECT failure_reason, COUNT(*)::BIGINT AS name_count, SUM(event_count)::BIGINT AS event_count
        FROM failure_rows
        GROUP BY 1
        ORDER BY event_count DESC, failure_reason
        """
    ).fetchall()
    payload = {
        "schema_version": f"{SCHEMA_VERSION}.drug_name_failure_analysis",
        "artifact_kind": "audit_only_omop_athena_drug_name_failure_analysis",
        "model_facing_feature": False,
        "readiness_eligible": False,
        "total_inventory_events": total_events,
        "status_counts": [
            {"candidate_status": row[0], "name_count": int(row[1]), "event_count": int(row[2] or 0)}
            for row in status_counts
        ],
        "failure_reason_counts": [
            {"failure_reason": row[0], "name_count": int(row[1]), "event_count": int(row[2] or 0)}
            for row in reason_counts
        ],
        "paths": {
            "json": str(failure_json_path),
            "unmatched_top500_csv": str(unmatched_csv_path),
            "unmatched_top500_parquet": str(unmatched_parquet_path),
            "ambiguous_top500_parquet": str(ambiguous_parquet_path),
            "topk_coverage_curve_csv": str(topk_curve_path),
        },
    }
    write_json(failure_json_path, payload)
    return payload


def write_full_omop_athena_preflight(
    *,
    semantic_root: Path,
    asset_pack_dir: Path,
    top5_root: Path,
    min_mapping_eligible_count: int = DEFAULT_MIN_MAPPING_ELIGIBLE_COUNT,
    min_mapping_eligible_rate: float = DEFAULT_MIN_MAPPING_ELIGIBLE_RATE,
    output_suffix: str = "omop_athena",
    curated_seed_path: Path | None = None,
    curated_validation: dict[str, Any] | None = None,
) -> dict[str, Any]:
    duckdb = import_duckdb()
    con = duckdb.connect(database=":memory:")
    audits_dir = semantic_root / "audits"
    audits_dir.mkdir(parents=True, exist_ok=True)
    events = top5_root / "benchmark_input_events_top5.parquet"
    landmarks = top5_root / "top5_landmarks.parquet"
    if not events.exists() or not landmarks.exists():
        raise FileNotFoundError(f"frozen events/landmarks missing under {top5_root}")
    candidate_matches_path = asset_pack_dir / "derived" / "omop_drug_name_to_standard_drug_candidates.parquet"
    asset_validation = read_json(asset_pack_dir / "audits" / "omop_athena_asset_validation.json")
    all_frozen_source_table_counts = dict(
        con.execute(
            f"""
            SELECT event_source_table, COUNT(*)::BIGINT
            FROM read_parquet('{sql_path(events)}')
            GROUP BY 1
            ORDER BY 1
            """
        ).fetchall()
    )
    raw_name = json_drug_name_expr("e.event_payload_json")
    normalized_name = normalized_drug_name_sql("raw_drug_name")
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE full_medication_base AS
        WITH base AS (
          SELECT
            e.landmark_id,
            CAST(e.subject_id AS VARCHAR) AS subject_id,
            CAST(e.hadm_id AS VARCHAR) AS hadm_id,
            CAST(e.stay_id AS VARCHAR) AS stay_id,
            l.temporal_split AS split,
            l.benchmark_cancer_type,
            e.event_id AS source_event_id,
            e.event_source_table AS source_event_table,
            e.event_available_time,
            l.landmark_time,
            e.included_in_prompt,
            e.provenance_hash AS source_provenance_hash,
            {raw_name} AS raw_drug_name,
            e.event_payload_json
          FROM read_parquet('{sql_path(events)}') e
          JOIN read_parquet('{sql_path(landmarks)}') l ON l.landmark_id = e.landmark_id
          WHERE e.event_source_table IN ('prescriptions', 'pharmacy')
        )
        SELECT *, {normalized_name} AS normalized_drug_name
        FROM base
        """
    )
    total_med = int(con.execute("SELECT COUNT(*) FROM full_medication_base").fetchone()[0] or 0)
    prompt_visible_count = int(con.execute("SELECT COUNT(*) FROM full_medication_base WHERE included_in_prompt IS TRUE").fetchone()[0] or 0)
    before_landmark_count = int(con.execute("SELECT COUNT(*) FROM full_medication_base WHERE event_available_time <= landmark_time").fetchone()[0] or 0)
    not_prompt_visible_count = int(con.execute("SELECT COUNT(*) FROM full_medication_base WHERE included_in_prompt IS NOT TRUE").fetchone()[0] or 0)
    temporal_ineligible_count = int(con.execute("SELECT COUNT(*) FROM full_medication_base WHERE event_available_time > landmark_time").fetchone()[0] or 0)
    missing_provenance_count = int(
        con.execute(
            """
            SELECT COUNT(*)
            FROM full_medication_base
            WHERE included_in_prompt IS TRUE
              AND event_available_time <= landmark_time
              AND (COALESCE(source_provenance_hash, '') = '' OR COALESCE(source_event_id, '') = '')
            """
        ).fetchone()[0]
        or 0
    )
    source_counts_all = dict(con.execute("SELECT source_event_table, COUNT(*)::BIGINT FROM full_medication_base GROUP BY 1").fetchall())
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE full_medication_eligible AS
        SELECT *
        FROM full_medication_base
        WHERE included_in_prompt IS TRUE
          AND event_available_time <= landmark_time
          AND source_event_table IN ('prescriptions', 'pharmacy')
          AND COALESCE(source_provenance_hash, '') <> ''
          AND COALESCE(source_event_id, '') <> ''
        """
    )
    con.execute(f"CREATE OR REPLACE TEMP TABLE name_candidates AS SELECT * FROM read_parquet('{sql_path(candidate_matches_path)}')")
    atc_bridge_path = asset_pack_dir / "derived" / "omop_standard_drug_to_atc_bridge.parquet"
    if curated_seed_path is not None and curated_validation is None:
        curated_validation = validate_curated_seed_asset(asset_pack_dir, curated_seed_path=curated_seed_path)
    curated_application = curated_seed_application_status(curated_seed_path, curated_validation)
    if curated_application["gate"]:
        assert curated_seed_path is not None
        create_curated_candidates_view(con, curated_seed_path=curated_seed_path, atc_bridge_path=atc_bridge_path)
    else:
        create_empty_curated_candidates_view(con)
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE full_joined AS
        SELECT
          f.*,
          COALESCE(cur.candidate_status, c.candidate_status, 'no_match') AS candidate_status,
          COALESCE(cur.auto_eligible, c.auto_eligible, false) AS auto_eligible,
          COALESCE(cur.review_required, c.review_required, false) AS review_required,
          COALESCE(cur.standard_drug_candidate_count, c.standard_drug_candidate_count, 0)::BIGINT AS standard_drug_candidate_count,
          COALESCE(cur.atc_bridge_candidate_count, c.atc_bridge_candidate_count, 0)::BIGINT AS atc_bridge_candidate_count,
          COALESCE(cur.matched_source_names, c.matched_source_names, '') AS matched_source_names,
          COALESCE(cur.matched_source_name_kinds, c.matched_source_name_kinds, '') AS matched_source_name_kinds,
          COALESCE(cur.candidate_standard_drug_concept_ids, c.candidate_standard_drug_concept_ids, '') AS candidate_standard_drug_concept_ids,
          COALESCE(cur.candidate_standard_drug_concept_codes, c.candidate_standard_drug_concept_codes, '') AS candidate_standard_drug_concept_codes,
          COALESCE(cur.candidate_standard_drug_concept_names, c.candidate_standard_drug_concept_names, '') AS candidate_standard_drug_concept_names,
          COALESCE(cur.candidate_standard_drug_concept_classes, c.candidate_standard_drug_concept_classes, '') AS candidate_standard_drug_concept_classes,
          COALESCE(cur.candidate_atc_codes, c.candidate_atc_codes, '') AS candidate_atc_codes,
          COALESCE(cur.candidate_atc_names, c.candidate_atc_names, '') AS candidate_atc_names,
          COALESCE(cur.candidate_atc_levels, c.candidate_atc_levels, '') AS candidate_atc_levels,
          COALESCE(cur.rxnorm_rxcuis, c.rxnorm_rxcuis, '') AS rxnorm_rxcuis,
          COALESCE(cur.standard_drug_vocabulary_ids, c.standard_drug_vocabulary_ids, '') AS standard_drug_vocabulary_ids,
          COALESCE(cur.curated_override_applied, false) AS curated_override_applied
        FROM full_medication_eligible f
        LEFT JOIN name_candidates c USING (normalized_drug_name)
        LEFT JOIN curated_candidates cur USING (normalized_drug_name)
        """
    )
    mapping_path = audits_dir / f"medication_atc_mapping_audit_full_{output_suffix}.parquet"
    unmapped_path = audits_dir / f"medication_atc_unmapped_report_full_{output_suffix}.parquet"
    one_to_many_path = audits_dir / f"medication_atc_one_to_many_audit_full_{output_suffix}.parquet"
    preflight_path = audits_dir / f"medication_payload_coverage_preflight_{output_suffix}.json"
    con.execute(
        f"""
        COPY (
          SELECT
            landmark_id,
            subject_id,
            hadm_id,
            stay_id,
            split,
            benchmark_cancer_type,
            source_event_id,
            source_event_table,
            event_available_time,
            landmark_time,
            normalized_drug_name,
            raw_drug_name,
            matched_source_names,
            matched_source_name_kinds,
            candidate_standard_drug_concept_ids,
            candidate_standard_drug_concept_codes,
            candidate_standard_drug_concept_names,
            candidate_standard_drug_concept_classes,
            candidate_atc_codes,
            candidate_atc_names,
            candidate_atc_levels,
            rxnorm_rxcuis,
            standard_drug_vocabulary_ids,
            candidate_status,
            auto_eligible,
            atc_bridge_candidate_count,
            source_provenance_hash,
            false AS model_facing_feature,
            'audit_only_full_omop_athena_mapping_audit' AS artifact_kind
          FROM full_joined
          WHERE auto_eligible IS TRUE
          ORDER BY landmark_id, source_event_id
        ) TO '{sql_path(mapping_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    con.execute(
        f"""
        COPY (
          SELECT
            landmark_id,
            subject_id,
            hadm_id,
            stay_id,
            split,
            benchmark_cancer_type,
            source_event_id,
            source_event_table,
            event_available_time,
            landmark_time,
            normalized_drug_name,
            CASE
              WHEN candidate_status = 'exact_ambiguous' THEN 'exact_ambiguous_review_required'
              WHEN candidate_status = 'nonstandard_only' THEN 'nonstandard_only_no_standard_drug_bridge'
              WHEN candidate_status = 'no_atc_bridge' THEN 'standard_drug_without_atc_l3_l4_bridge'
              WHEN candidate_status = 'no_match' THEN 'drug_name_no_exact_omop_match'
              ELSE 'audit_only_no_model_facing_emission'
            END AS unmapped_reason,
            candidate_status,
            auto_eligible,
            review_required,
            false AS model_facing_allowed,
            false AS model_facing_feature,
            'audit_only_full_omop_athena_unmapped_report' AS artifact_kind
          FROM full_joined
          WHERE auto_eligible IS FALSE
          ORDER BY landmark_id, source_event_id
        ) TO '{sql_path(unmapped_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    con.execute(
        f"""
        COPY (
          SELECT
            landmark_id,
            source_event_id,
            source_event_table,
            normalized_drug_name,
            candidate_standard_drug_concept_ids,
            candidate_atc_codes,
            atc_bridge_candidate_count,
            candidate_status,
            true AS one_to_many_atc,
            'emit_all_level_filtered_audit_only' AS deterministic_policy,
            false AS model_facing_feature,
            'audit_only_full_omop_athena_one_to_many' AS artifact_kind
          FROM full_joined
          WHERE auto_eligible IS TRUE AND atc_bridge_candidate_count > 1
          ORDER BY atc_bridge_candidate_count DESC, normalized_drug_name
        ) TO '{sql_path(one_to_many_path)}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    mapped_inspection_summary = write_mapped_row_inspection(con, audits_dir, output_suffix=output_suffix)
    failure_analysis = write_drug_name_failure_analysis(
        con,
        audits_dir=audits_dir,
        candidate_matches_path=candidate_matches_path,
        output_suffix=output_suffix,
    )
    eligible_count = int(con.execute("SELECT COUNT(*) FROM full_medication_eligible").fetchone()[0] or 0)
    mapped_count = int(con.execute("SELECT COUNT(*) FROM full_joined WHERE auto_eligible IS TRUE").fetchone()[0] or 0)
    has_atc_candidate_count = int(con.execute("SELECT COUNT(*) FROM full_joined WHERE atc_bridge_candidate_count > 0").fetchone()[0] or 0)
    mapped_to_atc_count = int(con.execute("SELECT COUNT(*) FROM full_joined WHERE auto_eligible IS TRUE AND atc_bridge_candidate_count > 0").fetchone()[0] or 0)
    source_counts_eligible = dict(con.execute("SELECT source_event_table, COUNT(*)::BIGINT FROM full_medication_eligible GROUP BY 1").fetchall())
    non_pilot_source_table_counts = {
        str(k): int(v)
        for k, v in all_frozen_source_table_counts.items()
        if str(k) not in {"prescriptions", "pharmacy"}
    }
    split_counts = dict(con.execute("SELECT split, COUNT(*)::BIGINT FROM full_medication_eligible GROUP BY 1").fetchall())
    cancer_type_counts = dict(con.execute("SELECT benchmark_cancer_type, COUNT(*)::BIGINT FROM full_medication_eligible GROUP BY 1").fetchall())
    coverage_by_split = {
        str(row[0]): {"eligible_rows": int(row[1]), "mapped_to_atc_count": int(row[2]), "mapping_rate": (int(row[2]) / int(row[1])) if row[1] else 0.0}
        for row in con.execute(
            """
            SELECT split, COUNT(*)::BIGINT, SUM(CASE WHEN auto_eligible IS TRUE AND atc_bridge_candidate_count > 0 THEN 1 ELSE 0 END)::BIGINT
            FROM full_joined
            GROUP BY 1
            ORDER BY 1
            """
        ).fetchall()
    }
    coverage_by_source_table = {
        str(row[0]): {"eligible_rows": int(row[1]), "mapped_to_atc_count": int(row[2]), "mapping_rate": (int(row[2]) / int(row[1])) if row[1] else 0.0}
        for row in con.execute(
            """
            SELECT source_event_table, COUNT(*)::BIGINT, SUM(CASE WHEN auto_eligible IS TRUE AND atc_bridge_candidate_count > 0 THEN 1 ELSE 0 END)::BIGINT
            FROM full_joined
            GROUP BY 1
            ORDER BY 1
            """
        ).fetchall()
    }
    coverage_by_cancer_type = {
        str(row[0]): {"eligible_rows": int(row[1]), "mapped_to_atc_count": int(row[2]), "mapping_rate": (int(row[2]) / int(row[1])) if row[1] else 0.0}
        for row in con.execute(
            """
            SELECT benchmark_cancer_type, COUNT(*)::BIGINT, SUM(CASE WHEN auto_eligible IS TRUE AND atc_bridge_candidate_count > 0 THEN 1 ELSE 0 END)::BIGINT
            FROM full_joined
            GROUP BY 1
            ORDER BY 1
            """
        ).fetchall()
    }
    status_counts = dict(con.execute("SELECT candidate_status, COUNT(*)::BIGINT FROM full_joined GROUP BY 1").fetchall())
    one_to_many_count = int(con.execute("SELECT COUNT(*) FROM full_joined WHERE auto_eligible IS TRUE AND atc_bridge_candidate_count > 1").fetchone()[0] or 0)
    curated_override_count = int(con.execute("SELECT COUNT(*) FROM full_joined WHERE curated_override_applied IS TRUE").fetchone()[0] or 0)
    mapping_rate = (mapped_count / eligible_count) if eligible_count else 0.0
    input_contains_non_pilot_sources = bool(non_pilot_source_table_counts)
    candidate_source_allowlist_gate = bool(eligible_count > 0 and set(map(str, source_counts_eligible)) <= {"prescriptions", "pharmacy"})
    prompt_gate = not_prompt_visible_count == 0 and prompt_visible_count == total_med
    temporal_gate = temporal_ineligible_count == 0 and before_landmark_count == total_med
    provenance_gate = missing_provenance_count == 0 and eligible_count > 0
    coverage_gate = mapped_count >= min_mapping_eligible_count and mapping_rate >= min_mapping_eligible_rate
    no_model_facing_table = not (semantic_root / MODEL_FACING_TABLE_RELATIVE).exists()
    gate_states = {
        "asset_license_gate": pass_fail_state(
            bool(asset_validation.get("asset_license_gate", False)),
            "license evidence recorded",
            f"license evidence status is {asset_validation.get('license_evidence_status', 'unknown')}",
        ),
        "athena_asset_rows_available_gate": pass_fail_state(
            bool(asset_validation.get("athena_asset_rows_available_gate", False)),
            "Athena bridge/candidate rows available",
            "Athena bridge/candidate rows unavailable",
        ),
        "omop_standard_drug_to_atc_bridge_available_gate": pass_fail_state(
            bool(asset_validation.get("omop_standard_drug_to_atc_bridge_available_gate", False)),
            "OMOP standard drug to ATC bridge available",
            "OMOP standard drug to ATC bridge unavailable",
        ),
        "drug_name_exact_mapping_policy_valid_gate": pass_fail_state(
            bool(asset_validation.get("drug_name_exact_mapping_policy_valid_gate", False)),
            "exact drug-name mapping policy valid",
            "exact drug-name mapping policy invalid",
        ),
        "frozen_medication_payload_coverage_gate": pass_fail_state(
            coverage_gate,
            "coverage thresholds passed",
            "mapping rate/count below configured thresholds",
            evidence={"mapped_count": mapped_count, "eligible_count": eligible_count, "mapping_eligible_rate": mapping_rate},
        ),
        "candidate_source_allowlist_gate": pass_fail_state(
            candidate_source_allowlist_gate,
            "candidate medication rows are restricted to prescriptions/pharmacy",
            "no eligible medication candidates or candidate rows outside prescriptions/pharmacy",
            evidence={"counts_by_source_table": {str(k): int(v) for k, v in source_counts_eligible.items()}},
        ),
        "model_facing_frozen_join_gate": gate_state("not_applicable", "not_applicable_no_model_facing_emission"),
        "prompt_visibility_gate": pass_fail_state(prompt_gate, "all medication base rows are prompt-visible", "prompt-invisible medication rows exist"),
        "temporal_gate": pass_fail_state(temporal_gate, "all medication base rows are pre-landmark", "post-landmark medication rows exist"),
        "provenance_gate": pass_fail_state(provenance_gate, "eligible rows have source event/provenance keys", "eligible rows missing source event/provenance keys or no eligible rows"),
        "no_raw_reselection_gate": gate_state("pass", "patient rows read only from frozen input events joined to landmarks"),
        "train_vocab_gate": gate_state("blocked", "blocked_by_insufficient_coverage"),
        "unseen_bucket_gate": gate_state("blocked", "blocked_by_no_model_facing_candidates"),
        "unknown_bucket_gate": gate_state("blocked", "alias_for_unseen_bucket_gate"),
        "one_to_many_gate": pass_fail_state(bool(one_to_many_path.exists()), "one-to-many audit artifact exists", "one-to-many audit artifact missing"),
        "unmapped_report_gate": pass_fail_state(bool(unmapped_path.exists()), "unmapped report artifact exists", "unmapped report artifact missing"),
        "immutability_gate": gate_state("pass", "preflight is read-only over frozen/raw roots"),
        "manifest_join_gate": gate_state("not_applicable", "no_model_facing_emission"),
        "single_model_facing_table_gate": pass_fail_state(no_model_facing_table, "no model-facing ATC parquet exists", "model-facing ATC parquet exists"),
        "atc_only_output_gate": gate_state("pass", "mapped audit rows expose ATC as final concept system only"),
        "raw_athena_cancer_exclusion_gate": gate_state("pass", "raw_athena_cancer is not configured or read"),
    }
    gates = {
        "asset_license_gate": bool(asset_validation.get("asset_license_gate", False)),
        "athena_asset_rows_available_gate": bool(asset_validation.get("athena_asset_rows_available_gate", False)),
        "omop_standard_drug_to_atc_bridge_available_gate": bool(asset_validation.get("omop_standard_drug_to_atc_bridge_available_gate", False)),
        "drug_name_exact_mapping_policy_valid_gate": bool(asset_validation.get("drug_name_exact_mapping_policy_valid_gate", False)),
        "frozen_medication_payload_coverage_gate": bool(coverage_gate),
        "frozen_source_gate": bool(candidate_source_allowlist_gate),
        "frozen_source_gate_semantics": "deprecated_compatibility_alias_for_candidate_source_allowlist_gate",
        "candidate_source_allowlist_gate": bool(candidate_source_allowlist_gate),
        "model_facing_frozen_join_gate": False,
        "prompt_visibility_gate": bool(prompt_gate),
        "temporal_gate": bool(temporal_gate),
        "provenance_gate": bool(provenance_gate),
        "no_raw_reselection_gate": True,
        "train_vocab_gate": False,
        "unseen_bucket_gate": False,
        "unknown_bucket_gate": False,
        "one_to_many_gate": bool(one_to_many_path.exists()),
        "unmapped_report_gate": bool(unmapped_path.exists()),
        "immutability_gate": True,
        "manifest_join_gate": False,
        "single_model_facing_table_gate": bool(no_model_facing_table),
        "atc_only_output_gate": True,
        "raw_athena_cancer_exclusion_gate": True,
    }
    readiness_blockers = [
        name
        for name, state in gate_states.items()
        if state["state"] != "pass" and name not in {"model_facing_frozen_join_gate", "manifest_join_gate"}
    ]
    model_facing_readiness = False
    preflight = {
        "schema_version": f"{SCHEMA_VERSION}.full_preflight",
        "artifact_kind": f"audit_only_full_frozen_medication_{output_suffix}_preflight",
        "model_facing_feature": False,
        "mode": "audit_only",
        "output_suffix": output_suffix,
        "curated_seed_path": str(curated_seed_path) if curated_seed_path is not None else None,
        "curated_asset_status": (curated_validation or {}).get("curated_asset_status"),
        "curated_seed_application_gate": bool(curated_application["gate"]),
        "curated_seed_application_status": curated_application,
        "curated_mapping_validation": curated_validation or {},
        "full_frozen_source_root": str(top5_root),
        "input_events_path": str(events),
        "landmarks_path": str(landmarks),
        "input_fingerprints": {
            "benchmark_input_events_top5": file_fingerprint(events),
            "top5_landmarks": file_fingerprint(landmarks),
        },
        "raw_mimic_rows_read": False,
        "configured_raw_athena_cancer_path": None,
        "raw_athena_cancer_read": False,
        "source_table_filter": ["prescriptions", "pharmacy"],
        "all_frozen_source_table_counts": {str(k): int(v) for k, v in all_frozen_source_table_counts.items()},
        "input_contains_non_pilot_sources": input_contains_non_pilot_sources,
        "input_non_pilot_source_table_counts": non_pilot_source_table_counts,
        "non_pilot_frozen_source_table_counts": non_pilot_source_table_counts,
        "source_allowlist_evidence": {
            "policy": "Only prescriptions/pharmacy rows are eligible for this medication ATC audit; non-pilot frozen sources are counted but not selected.",
            "input_contains_non_pilot_sources": input_contains_non_pilot_sources,
            "candidate_source_allowlist_gate": bool(candidate_source_allowlist_gate),
            "eligible_rows_source_tables_exactly_pilot_allowlist": bool(candidate_source_allowlist_gate),
            "candidate_rows_outside_allowlist": 0 if candidate_source_allowlist_gate else None,
            "non_pilot_sources_selected_as_patient_rows": False,
            "legacy_frozen_source_gate_deprecated": "hard_gates.frozen_source_gate is a compatibility alias and is not computed from whole-input non-pilot source presence",
        },
        "counts": {
            "medication_source_rows": total_med,
            "eligible_rows": eligible_count,
            "prompt_visible_count": prompt_visible_count,
            "before_landmark_count": before_landmark_count,
            "not_prompt_visible_count": not_prompt_visible_count,
            "temporal_ineligible_count": temporal_ineligible_count,
            "missing_provenance_count": missing_provenance_count,
            "mapped_to_omop_standard_drug_count": mapped_count,
            "mapped_to_atc_count": mapped_to_atc_count,
            "has_atc_candidate_count": has_atc_candidate_count,
            "one_to_many_atc_count": one_to_many_count,
            "curated_override_count": curated_override_count,
        },
        "counts_by_source_table_all_medication": {str(k): int(v) for k, v in source_counts_all.items()},
        "counts_by_source_table": {str(k): int(v) for k, v in source_counts_eligible.items()},
        "counts_by_split": {str(k): int(v) for k, v in split_counts.items()},
        "counts_by_cancer_type": {str(k): int(v) for k, v in cancer_type_counts.items()},
        "coverage_by_split": coverage_by_split,
        "coverage_by_source_table": coverage_by_source_table,
        "coverage_by_cancer_type": coverage_by_cancer_type,
        "candidate_status_counts": {str(k): int(v) for k, v in status_counts.items()},
        "coverage_thresholds": {
            "min_mapping_eligible_count": int(min_mapping_eligible_count),
            "min_mapping_eligible_rate": float(min_mapping_eligible_rate),
        },
        "mapping_eligible_rate": mapping_rate,
        "hard_gates": gates,
        "gate_states": gate_states,
        "readiness_source_gate_basis": "gate_states + candidate_source_allowlist_gate + model_facing_frozen_join_gate; not legacy whole-input hard_gates.frozen_source_gate",
        "readiness_blockers": readiness_blockers,
        "model_facing_readiness": model_facing_readiness,
        "model_facing_emission_allowed": False,
        "emitted_model_facing_tables": [],
        "no_op_reason": "audit-only OMOP Athena preflight; train vocab/manifest gates remain false and default feature emission is disabled",
        "raw_athena_cancer_exclusion_evidence": "No raw-athena-cancer CLI parameter exists; medication preflight reads only top5 frozen events/landmarks plus the medication asset pack.",
        "paths": {
            "mapping_audit_full": str(mapping_path),
            "unmapped_report_full": str(unmapped_path),
            "one_to_many_audit_full": str(one_to_many_path),
            "mapped_row_inspection_summary": str(mapped_inspection_summary["paths"]["summary"]),
            "drug_name_failure_analysis": str(failure_analysis["paths"]["json"]),
        },
        "mapped_row_inspection_summary": mapped_inspection_summary,
        "drug_name_failure_analysis_summary": failure_analysis,
    }
    write_json(preflight_path, preflight)
    return preflight


def write_empty_parquet(path: Path, schema: Iterable[tuple[str, str]]) -> None:
    duckdb = import_duckdb()
    con = duckdb.connect(database=":memory:")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        con.execute(f"CREATE OR REPLACE TEMP TABLE empty_stub ({', '.join(f'{name} {typ}' for name, typ in schema)})")
        con.execute(f"COPY empty_stub TO '{sql_path(path)}' (FORMAT PARQUET, COMPRESSION ZSTD)")
    finally:
        con.close()


def write_missing_v2_exact_artifacts(
    *,
    semantic_root: Path,
    output_dir_v2: Path,
    athena_medication_root_v2: Path | None,
) -> dict[str, Any]:
    audits_dir = semantic_root / "audits"
    audits_dir.mkdir(parents=True, exist_ok=True)
    output_dir_v2.mkdir(parents=True, exist_ok=True)
    write_default_license_notes(output_dir_v2 / "license_notes.md")
    write_mapping_policy(output_dir_v2 / "mapping_policy.yaml", DEFAULT_ATC_LEVELS)
    status = {
        "schema_version": f"{SCHEMA_VERSION}.coverage_lift_v2.missing_optional_root",
        "artifact_kind": "audit_only_full_frozen_medication_omop_athena_v2_preflight",
        "asset_pack_version": "v2",
        "athena_v2_asset_status": "missing_optional_root",
        "athena_medication_root_v2": str(athena_medication_root_v2) if athena_medication_root_v2 is not None else None,
        "model_facing_feature": False,
        "model_facing_emission_allowed": False,
        "emitted_model_facing_tables": [],
        "counts": {
            "eligible_rows": 0,
            "mapped_to_omop_standard_drug_count": 0,
            "mapped_to_atc_count": 0,
            "has_atc_candidate_count": 0,
            "one_to_many_atc_count": 0,
            "curated_override_count": 0,
        },
        "mapping_eligible_rate": 0.0,
        "gate_states": {
            "asset_license_gate": gate_state("fail", "v2 Athena root missing or license evidence not recorded"),
            "frozen_medication_payload_coverage_gate": gate_state("blocked", "blocked_by_missing_optional_v2_root"),
            "train_vocab_gate": gate_state("blocked", "blocked_by_insufficient_coverage"),
            "unseen_bucket_gate": gate_state("blocked", "blocked_by_no_model_facing_candidates"),
            "unknown_bucket_gate": gate_state("blocked", "alias_for_unseen_bucket_gate"),
            "manifest_join_gate": gate_state("not_applicable", "no_model_facing_emission"),
        },
        "no_op_reason": "optional RxNorm-inclusive v2 Athena root is missing; exact v2 preflight not run",
    }
    preflight_path = audits_dir / "medication_payload_coverage_preflight_omop_athena_v2.json"
    mapping_path = audits_dir / "medication_atc_mapping_audit_full_omop_athena_v2.parquet"
    one_to_many_path = audits_dir / "medication_atc_one_to_many_audit_full_omop_athena_v2.parquet"
    unmapped_path = audits_dir / "medication_atc_unmapped_report_full_omop_athena_v2.parquet"
    write_json(preflight_path, status)
    write_empty_parquet(
        mapping_path,
        [
            ("landmark_id", "VARCHAR"),
            ("source_event_id", "VARCHAR"),
            ("source_event_table", "VARCHAR"),
            ("normalized_drug_name", "VARCHAR"),
            ("candidate_atc_codes", "VARCHAR"),
            ("candidate_status", "VARCHAR"),
            ("auto_eligible", "BOOLEAN"),
            ("model_facing_feature", "BOOLEAN"),
            ("artifact_kind", "VARCHAR"),
        ],
    )
    write_empty_parquet(
        one_to_many_path,
        [
            ("landmark_id", "VARCHAR"),
            ("source_event_id", "VARCHAR"),
            ("source_event_table", "VARCHAR"),
            ("normalized_drug_name", "VARCHAR"),
            ("candidate_atc_codes", "VARCHAR"),
            ("atc_bridge_candidate_count", "BIGINT"),
            ("model_facing_feature", "BOOLEAN"),
            ("artifact_kind", "VARCHAR"),
        ],
    )
    write_empty_parquet(
        unmapped_path,
        [
            ("landmark_id", "VARCHAR"),
            ("source_event_id", "VARCHAR"),
            ("source_event_table", "VARCHAR"),
            ("normalized_drug_name", "VARCHAR"),
            ("unmapped_reason", "VARCHAR"),
            ("candidate_status", "VARCHAR"),
            ("auto_eligible", "BOOLEAN"),
            ("model_facing_allowed", "BOOLEAN"),
            ("model_facing_feature", "BOOLEAN"),
            ("artifact_kind", "VARCHAR"),
        ],
    )
    status["paths"] = {
        "preflight": str(preflight_path),
        "mapping_audit_full": str(mapping_path),
        "one_to_many_audit_full": str(one_to_many_path),
        "unmapped_report_full": str(unmapped_path),
    }
    write_json(preflight_path, status)
    return status


def _preflight_metric(preflight: dict[str, Any], key: str, default: int = 0) -> int:
    counts = preflight.get("counts") if isinstance(preflight, dict) else {}
    return int((counts or {}).get(key, default) or 0)


def write_v1_v2_coverage_comparison(
    *,
    semantic_root: Path,
    v1_preflight: dict[str, Any] | None,
    v2_preflight: dict[str, Any] | None,
    v1_asset_validation: dict[str, Any] | None,
    v2_asset_validation: dict[str, Any] | None,
    v2_asset_status: str,
) -> dict[str, Any]:
    audits_dir = semantic_root / "audits"
    audits_dir.mkdir(parents=True, exist_ok=True)

    def row(version: str, preflight: dict[str, Any] | None, validation: dict[str, Any] | None, status: str) -> dict[str, Any]:
        preflight = preflight or {}
        validation = validation or {}
        eligible = _preflight_metric(preflight, "eligible_rows")
        mapped = _preflight_metric(preflight, "mapped_to_atc_count")
        status_counts = preflight.get("candidate_status_counts") or {}
        return {
            "asset_pack_version": version,
            "asset_status": status,
            "rxnorm_present": bool(validation.get("rxnorm_present", False)),
            "eligible_rows": eligible,
            "mapped_to_atc_count": mapped,
            "has_atc_candidate_count": _preflight_metric(preflight, "has_atc_candidate_count"),
            "mapping_rate": (mapped / eligible) if eligible else 0.0,
            "mapped_distinct_normalized_drug_names": int((preflight.get("mapped_row_inspection_summary") or {}).get("distinct_normalized_drug_name_count", 0) or 0),
            "ambiguous_count": int(status_counts.get("exact_ambiguous", 0) or 0),
            "nonstandard_only_count": int(status_counts.get("nonstandard_only", 0) or 0),
            "no_atc_bridge_count": int(status_counts.get("no_atc_bridge", 0) or 0),
            "no_match_count": int(status_counts.get("no_match", 0) or 0),
            "coverage_by_split": preflight.get("coverage_by_split") or {},
            "coverage_by_source_table": preflight.get("coverage_by_source_table") or {},
            "coverage_by_cancer_type": preflight.get("coverage_by_cancer_type") or {},
            "asset_license_gate_state": str(((preflight.get("gate_states") or {}).get("asset_license_gate") or {}).get("state") or ("pass" if validation.get("asset_license_gate") else "fail")),
            "coverage_gate_state": str(((preflight.get("gate_states") or {}).get("frozen_medication_payload_coverage_gate") or {}).get("state") or "fail"),
            "model_facing_emission_allowed": False,
            "model_facing_feature": False,
            "artifact_kind": "audit_only_medication_mapping_coverage_v1_vs_v2_comparison_row",
        }

    rows = [
        row("v1", v1_preflight, v1_asset_validation, "baseline"),
        row("v2", v2_preflight, v2_asset_validation, v2_asset_status),
    ]
    json_path = audits_dir / "medication_mapping_coverage_v1_vs_v2_comparison.json"
    csv_path = audits_dir / "medication_mapping_coverage_v1_vs_v2_comparison.csv"
    payload = {
        "schema_version": f"{SCHEMA_VERSION}.coverage_lift_v2.comparison",
        "artifact_kind": "audit_only_medication_mapping_coverage_v1_vs_v2_comparison",
        "model_facing_feature": False,
        "model_facing_emission_allowed": False,
        "rows": rows,
        "paths": {"json": str(json_path), "csv": str(csv_path)},
    }
    write_json(json_path, payload)
    header = list(rows[0])
    with csv_path.open("w") as handle:
        handle.write(",".join(header) + "\n")
        for item in rows:
            handle.write(",".join(json.dumps(item[column], default=str) if isinstance(item[column], (dict, list)) else str(item[column]) for column in header) + "\n")
    return payload


def write_v2_curation_queues(
    *,
    asset_pack_v2_dir: Path,
    inventory_path: Path,
    v1_candidate_matches_path: Path,
    v2_candidate_matches_path: Path | None = None,
) -> dict[str, Any]:
    duckdb = import_duckdb()
    con = duckdb.connect(database=":memory:")
    curated_dir = asset_pack_v2_dir / "curated"
    curated_dir.mkdir(parents=True, exist_ok=True)
    top250_path = curated_dir / "drug_name_curation_queue_top250.csv"
    top500_path = curated_dir / "drug_name_curation_queue_top500.csv"
    summary_path = curated_dir / "drug_name_curation_queue_summary.json"
    con.execute(f"CREATE OR REPLACE TEMP TABLE inventory_raw AS SELECT * FROM read_parquet('{sql_path(inventory_path)}')")
    inventory_columns = {row[1] for row in con.execute("PRAGMA table_info('inventory_raw')").fetchall()}
    raw_examples_expr = "CAST(raw_drug_name_examples AS VARCHAR)" if "raw_drug_name_examples" in inventory_columns else "CAST(normalized_drug_name AS VARCHAR)"
    split_counts_expr = "CAST(split_counts AS VARCHAR)" if "split_counts" in inventory_columns else "''"
    source_counts_expr = "CAST(source_table_counts AS VARCHAR)" if "source_table_counts" in inventory_columns else "''"
    sample_count_expr = "CAST(sample1000_count AS BIGINT)" if "sample1000_count" in inventory_columns else "0::BIGINT"
    if "cumulative_event_coverage" in inventory_columns:
        cumulative_expr = "CAST(cumulative_event_coverage AS DOUBLE)"
    else:
        cumulative_expr = (
            "COALESCE("
            "SUM(CAST(event_count AS DOUBLE)) OVER (ORDER BY CAST(event_count AS BIGINT) DESC, "
            "CAST(landmark_count AS BIGINT) DESC, CAST(normalized_drug_name AS VARCHAR) "
            "ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) / "
            "NULLIF(SUM(CAST(event_count AS DOUBLE)) OVER (), 0), 0.0)"
        )
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE inventory AS
        SELECT
          CAST(normalized_drug_name AS VARCHAR) AS normalized_drug_name,
          {raw_examples_expr} AS raw_drug_name_examples,
          CAST(event_count AS BIGINT) AS event_count,
          CAST(landmark_count AS BIGINT) AS landmark_count,
          CAST(subject_count AS BIGINT) AS subject_count,
          {split_counts_expr} AS split_counts,
          {source_counts_expr} AS source_table_counts,
          {sample_count_expr} AS sample1000_count,
          {cumulative_expr} AS cumulative_event_coverage
        FROM inventory_raw
        """
    )
    con.execute(f"CREATE OR REPLACE TEMP TABLE v1_candidates AS SELECT * FROM read_parquet('{sql_path(v1_candidate_matches_path)}')")
    if v2_candidate_matches_path is not None and v2_candidate_matches_path.exists():
        con.execute(f"CREATE OR REPLACE TEMP TABLE v2_candidates AS SELECT * FROM read_parquet('{sql_path(v2_candidate_matches_path)}')")
        v2_status_expr = "COALESCE(v2.candidate_status, 'no_match')"
        v2_candidate_count_expr = "COALESCE(v2.candidate_count, 0)"
        v2_standard_count_expr = "COALESCE(v2.standard_drug_candidate_count, 0)"
        v2_atc_count_expr = "COALESCE(v2.atc_bridge_candidate_count, 0)"
    else:
        con.execute(
            """
            CREATE OR REPLACE TEMP TABLE v2_candidates AS
            SELECT
              '' AS normalized_drug_name,
              'missing_optional_root' AS candidate_status,
              0::BIGINT AS candidate_count,
              0::BIGINT AS standard_drug_candidate_count,
              0::BIGINT AS atc_bridge_candidate_count
            WHERE false
            """
        )
        v2_status_expr = "'missing_optional_root'"
        v2_candidate_count_expr = "0"
        v2_standard_count_expr = "0"
        v2_atc_count_expr = "0"
    failure_reason = (
        "CASE "
        "WHEN COALESCE(v2.candidate_status, v1.candidate_status, 'no_match') = 'exact_ambiguous' THEN 'exact_match_ambiguous_standard_drug' "
        "WHEN COALESCE(v2.candidate_status, v1.candidate_status, 'no_match') = 'nonstandard_only' THEN 'exact_match_nonstandard_only' "
        "WHEN COALESCE(v2.candidate_status, v1.candidate_status, 'no_match') = 'no_atc_bridge' THEN 'exact_match_no_atc_bridge' "
        "WHEN regexp_matches(inv.normalized_drug_name, '(MG|MCG|ML|UNIT|UNITS|%|/| TAB| TABLET| CAP| CAPSULE| INJ| INJECTION| SOLN| SOLUTION)') THEN 'drug_name_contains_strength_or_route' "
        "WHEN regexp_matches(inv.normalized_drug_name, '( AND |/|\\+| WITH | COMBO | COMPOUND)') THEN 'drug_name_contains_combo_or_compound' "
        "WHEN length(inv.normalized_drug_name) <= 3 THEN 'drug_name_too_generic' "
        "WHEN COALESCE(v2.candidate_status, v1.candidate_status, 'no_match') = 'no_match' THEN 'no_exact_omop_name_match' "
        "ELSE 'drug_name_requires_manual_review' END"
    )
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE curation_queue AS
        SELECT
          inv.normalized_drug_name,
          COALESCE(inv.raw_drug_name_examples, '') AS raw_drug_name_examples,
          inv.event_count,
          inv.landmark_count,
          inv.subject_count,
          COALESCE(inv.split_counts, '') AS split_counts,
          COALESCE(inv.source_table_counts, '') AS source_table_counts,
          COALESCE(inv.sample1000_count, 0)::BIGINT AS sample1000_count,
          inv.cumulative_event_coverage,
          COALESCE(v1.candidate_status, 'no_match') AS v1_candidate_status,
          {v2_status_expr} AS v2_candidate_status,
          COALESCE(v1.candidate_count, 0)::BIGINT AS exact_candidate_count,
          COALESCE(v1.candidate_count, 0)::BIGINT AS synonym_candidate_count,
          GREATEST(COALESCE(v1.standard_drug_candidate_count, 0), {v2_standard_count_expr})::BIGINT AS standard_drug_candidate_count,
          GREATEST(COALESCE(v1.atc_bridge_candidate_count, 0), {v2_atc_count_expr})::BIGINT AS atc_candidate_count,
          {v2_candidate_count_expr}::BIGINT AS v2_exact_candidate_count,
          {failure_reason} AS failure_reason,
          CASE
            WHEN {failure_reason} = 'exact_match_ambiguous_standard_drug' THEN 'manual_review_resolve_ambiguity'
            WHEN {failure_reason} = 'exact_match_no_atc_bridge' THEN 'verify_standard_drug_or_bridge_asset'
            WHEN {failure_reason} = 'exact_match_nonstandard_only' THEN 'curate_to_standard_drug'
            WHEN {failure_reason} IN ('drug_name_contains_strength_or_route', 'drug_name_contains_combo_or_compound') THEN 'normalize_or_manual_curate'
            ELSE 'manual_review_or_curated_seed'
          END AS suggested_next_action,
          false AS readiness_eligible,
          false AS model_facing_feature,
          'audit_only_drug_name_curation_queue_v2' AS artifact_kind
        FROM inventory inv
        LEFT JOIN v1_candidates v1 USING (normalized_drug_name)
        LEFT JOIN v2_candidates v2 USING (normalized_drug_name)
        WHERE COALESCE(v2.candidate_status, v1.candidate_status, 'no_match') <> 'exact_unique'
        ORDER BY inv.event_count DESC, inv.landmark_count DESC, inv.normalized_drug_name
        """
    )
    for limit, path in ((250, top250_path), (500, top500_path)):
        con.execute(f"COPY (SELECT * FROM curation_queue LIMIT {limit}) TO '{sql_path(path)}' (HEADER, DELIMITER ',')")
    total_events = int(con.execute("SELECT COALESCE(SUM(event_count), 0)::BIGINT FROM inventory").fetchone()[0] or 0)
    top_rows = con.execute(
        """
        SELECT failure_reason, COUNT(*)::BIGINT AS name_count, SUM(event_count)::BIGINT AS event_count
        FROM curation_queue
        GROUP BY 1
        ORDER BY event_count DESC, failure_reason
        """
    ).fetchall()
    payload = {
        "schema_version": f"{SCHEMA_VERSION}.coverage_lift_v2.curation_queue_summary",
        "artifact_kind": "audit_only_drug_name_curation_queue_v2_summary",
        "model_facing_feature": False,
        "readiness_eligible": False,
        "total_inventory_events": total_events,
        "queue_row_count": int(con.execute("SELECT COUNT(*) FROM curation_queue").fetchone()[0] or 0),
        "failure_reason_counts": [
            {"failure_reason": row[0], "name_count": int(row[1]), "event_count": int(row[2] or 0)}
            for row in top_rows
        ],
        "paths": {"top250_csv": str(top250_path), "top500_csv": str(top500_path)},
    }
    write_json(summary_path, payload)
    return payload


def write_coverage_lift_v2_decision(
    *,
    semantic_root: Path,
    comparison: dict[str, Any],
    curated_preflight: dict[str, Any] | None,
) -> dict[str, Any]:
    audits_dir = semantic_root / "audits"
    json_path = audits_dir / "medication_mapping_coverage_lift_v2_decision.json"
    md_path = audits_dir / "medication_mapping_coverage_lift_v2_decision.md"
    rows = comparison.get("rows", [])
    blockers: list[str] = []
    for row in rows:
        if row.get("asset_license_gate_state") != "pass":
            blockers.append(f"{row.get('asset_pack_version')}:asset_license_gate={row.get('asset_license_gate_state')}")
        if row.get("coverage_gate_state") != "pass":
            blockers.append(f"{row.get('asset_pack_version')}:coverage_gate={row.get('coverage_gate_state')}")
    curated_counts = (curated_preflight or {}).get("counts") or {}
    curated_rate = float((curated_preflight or {}).get("mapping_eligible_rate") or 0.0)
    curated_mapped = int(curated_counts.get("mapped_to_atc_count", 0) or 0)
    curated_gate_state = (((curated_preflight or {}).get("gate_states") or {}).get("frozen_medication_payload_coverage_gate") or {}).get("state")
    if any("asset_license_gate=fail" in blocker for blocker in blockers):
        decision = "continue_audit_only_license_missing"
    elif curated_preflight and curated_gate_state != "pass":
        decision = "continue_audit_only_curated_coverage_insufficient"
    elif all(row.get("coverage_gate_state") != "pass" for row in rows):
        decision = "continue_audit_only_exact_coverage_insufficient"
    else:
        decision = "ready_for_train_vocab_planning"
    payload = {
        "schema_version": f"{SCHEMA_VERSION}.coverage_lift_v2.decision",
        "artifact_kind": "audit_only_medication_mapping_coverage_lift_v2_decision",
        "model_facing_feature": False,
        "model_facing_emission_allowed": False,
        "decision": decision,
        "blockers": blockers,
        "curated_mapped_to_atc_count": curated_mapped,
        "curated_mapping_eligible_rate": curated_rate,
        "next_lane": (
            "separate_ralplan_for_model_facing_view"
            if decision in {"ready_for_train_vocab_planning", "ready_for_model_facing_view_planning"}
            else "continue_audit_only_coverage_remediation"
        ),
        "concept_table_emitted": False,
        "paths": {"json": str(json_path), "markdown": str(md_path)},
    }
    write_json(json_path, payload)
    md_path.write_text(
        "# Medication Mapping Coverage Lift v2 Decision\\n\\n"
        f"Decision: `{decision}`\\n\\n"
        f"Curated mapped_to_atc_count: `{curated_mapped}`\\n\\n"
        f"Curated mapping_eligible_rate: `{curated_rate}`\\n\\n"
        "Model-facing emission: `false` (Coverage Lift v2 does not implement or honor emission flags).\\n\\n"
        "Blockers:\\n"
        + "".join(f"- {blocker}\\n" for blocker in blockers)
    )
    return payload


def build_medication_mapping_coverage_lift_v2(
    *,
    athena_medication_root: Path,
    athena_medication_root_v2: Path | None,
    semantic_root: Path,
    drug_name_inventory: Path,
    output_dir_v1: Path,
    output_dir_v2: Path,
    atc_levels: str | Iterable[str] | None = None,
    mode: BuildMode = "audit-only",
    sample1000_parquet: Path | None = None,
    sample1000_manifest: Path | None = None,
    sample1000_selection_audit: Path | None = None,
    top5_root: Path | None = None,
    curated_seed_v2_path: Path | None = None,
    threads: int = 4,
) -> dict[str, Any]:
    if mode not in {"audit-only", "audit_only"}:
        raise ValueError("Medication Mapping Coverage Lift v2 only supports audit-only mode")
    concept_table = semantic_root / MODEL_FACING_TABLE_RELATIVE
    if concept_table.exists():
        raise RuntimeError(f"model-facing ATC feature table exists before v2 run: {concept_table}")
    normalized_levels = parse_atc_levels(atc_levels)
    result: dict[str, Any] = {
        "schema_version": f"{SCHEMA_VERSION}.coverage_lift_v2.run",
        "artifact_kind": "audit_only_medication_mapping_coverage_lift_v2_run",
        "mode": "audit_only",
        "model_facing_emission_allowed": False,
        "emitted_model_facing_tables": [],
        "semantic_root": str(semantic_root),
        "output_dir_v1": str(output_dir_v1),
        "output_dir_v2": str(output_dir_v2),
    }
    # Preserve an existing v1 baseline if present; build it only when the
    # required baseline artifacts are missing. Coverage Lift v2 writes v2
    # outputs to a versioned path and must not overwrite v1 with v2 state.
    v1_required_paths = (
        output_dir_v1 / "derived" / "omop_drug_name_to_standard_drug_candidates.parquet",
        output_dir_v1 / "derived" / "omop_standard_drug_to_atc_bridge.parquet",
        output_dir_v1 / "audits" / "omop_athena_asset_validation.json",
    )
    if all(path.exists() for path in v1_required_paths):
        v1_asset = read_json(output_dir_v1 / "omop_athena_asset_pack_build_result.json")
        if not v1_asset:
            v1_asset = {
                "schema_version": SCHEMA_VERSION,
                "artifact_kind": "runtime_asset_pack_build_result",
                "model_facing_feature": False,
                "semantic_root": str(semantic_root),
                "athena_medication_root": str(athena_medication_root),
                "drug_name_inventory": str(drug_name_inventory),
                "output_dir": str(output_dir_v1),
            }
        v1_asset["asset_validation"] = read_json(output_dir_v1 / "audits" / "omop_athena_asset_validation.json")
        v1_asset["reused_existing_baseline"] = True
    else:
        v1_asset = build_athena_asset_pack(
            athena_medication_root=athena_medication_root,
            semantic_root=semantic_root,
            drug_name_inventory=drug_name_inventory,
            output_dir=output_dir_v1,
            atc_levels=normalized_levels,
            threads=threads,
        )
        v1_asset["reused_existing_baseline"] = False
    result["asset_pack_v1"] = v1_asset
    v1_preflight: dict[str, Any] | None = None
    if top5_root is not None:
        v1_preflight = write_full_omop_athena_preflight(
            semantic_root=semantic_root,
            asset_pack_dir=output_dir_v1,
            top5_root=top5_root,
            output_suffix="omop_athena",
        )
        result["full_preflight_v1"] = v1_preflight

    v2_asset_status = "missing_optional_root"
    v2_asset_validation: dict[str, Any] | None = None
    v2_preflight: dict[str, Any] | None = None
    v2_candidate_matches_path: Path | None = None
    v2_asset_root_exists = athena_medication_root_v2 is not None and athena_medication_root_v2.exists()
    if v2_asset_root_exists:
        assert athena_medication_root_v2 is not None
        v2_asset_status = "built"
        result["asset_pack_v2"] = build_athena_asset_pack(
            athena_medication_root=athena_medication_root_v2,
            semantic_root=semantic_root,
            drug_name_inventory=drug_name_inventory,
            output_dir=output_dir_v2,
            atc_levels=normalized_levels,
            asset_pack_name=ASSET_PACK_NAME_V2,
            threads=threads,
        )
        v2_asset_validation = result["asset_pack_v2"].get("asset_validation")
        v2_candidate_matches_path = output_dir_v2 / "derived" / "omop_drug_name_to_standard_drug_candidates.parquet"
        if sample1000_parquet is not None:
            result["sample1000_audit_v2"] = write_sample1000_omop_athena_audit(
                semantic_root=semantic_root,
                asset_pack_dir=output_dir_v2,
                sample_path=sample1000_parquet,
                manifest_path=sample1000_manifest,
                selection_audit_path=sample1000_selection_audit,
                top5_root=top5_root,
                output_suffix="omop_athena_v2",
            )
        if top5_root is not None:
            v2_preflight = write_full_omop_athena_preflight(
                semantic_root=semantic_root,
                asset_pack_dir=output_dir_v2,
                top5_root=top5_root,
                output_suffix="omop_athena_v2",
            )
            result["full_preflight_v2"] = v2_preflight
    else:
        v2_preflight = write_missing_v2_exact_artifacts(
            semantic_root=semantic_root,
            output_dir_v2=output_dir_v2,
            athena_medication_root_v2=athena_medication_root_v2,
        )
        result["full_preflight_v2"] = v2_preflight
    queue_summary = write_v2_curation_queues(
        asset_pack_v2_dir=output_dir_v2,
        inventory_path=drug_name_inventory,
        v1_candidate_matches_path=output_dir_v1 / "derived" / "omop_drug_name_to_standard_drug_candidates.parquet",
        v2_candidate_matches_path=v2_candidate_matches_path,
    )
    result["curation_queue_v2"] = queue_summary
    curated_paths = ensure_curated_seed_asset(output_dir_v2, version="v2")
    bridge_dir_for_curated = output_dir_v2 if v2_asset_root_exists else output_dir_v1
    curated_seed_for_run = curated_seed_v2_path or curated_paths["parquet"]
    curated_validation = validate_curated_seed_asset(
        output_dir_v2,
        curated_seed_path=curated_seed_for_run,
        version="v2",
        bridge_asset_pack_dir=bridge_dir_for_curated,
    )
    result["curated_seed_v2_validation"] = curated_validation
    curated_preflight: dict[str, Any] | None = None
    if sample1000_parquet is not None:
        result["sample1000_curated_v2_audit"] = write_sample1000_omop_athena_audit(
            semantic_root=semantic_root,
            asset_pack_dir=bridge_dir_for_curated,
            sample_path=sample1000_parquet,
            manifest_path=sample1000_manifest,
            selection_audit_path=sample1000_selection_audit,
            top5_root=top5_root,
            output_suffix="omop_curated_v2",
            curated_seed_path=curated_seed_for_run,
            curated_validation=curated_validation,
        )
    if top5_root is not None:
        curated_preflight = write_full_omop_athena_preflight(
            semantic_root=semantic_root,
            asset_pack_dir=bridge_dir_for_curated,
            top5_root=top5_root,
            output_suffix="omop_curated_v2",
            curated_seed_path=curated_seed_for_run,
            curated_validation=curated_validation,
        )
        result["full_curated_v2_preflight"] = curated_preflight
    comparison = write_v1_v2_coverage_comparison(
        semantic_root=semantic_root,
        v1_preflight=v1_preflight or read_json(semantic_root / "audits" / "medication_payload_coverage_preflight_omop_athena.json"),
        v2_preflight=v2_preflight,
        v1_asset_validation=v1_asset.get("asset_validation"),
        v2_asset_validation=v2_asset_validation,
        v2_asset_status=v2_asset_status,
    )
    result["coverage_comparison"] = comparison
    result["decision"] = write_coverage_lift_v2_decision(
        semantic_root=semantic_root,
        comparison=comparison,
        curated_preflight=curated_preflight,
    )
    if concept_table.exists():
        raise RuntimeError(f"model-facing ATC feature table was emitted during v2 run: {concept_table}")
    result["concept_table_exists"] = False
    summary_path = output_dir_v2 / "medication_mapping_coverage_lift_v2_run_summary.json"
    write_json(summary_path, result)
    result["summary_path"] = str(summary_path)
    return result


def build_omop_athena_medication_asset_pack_v1(
    *,
    athena_medication_root: Path,
    semantic_root: Path,
    drug_name_inventory: Path,
    output_dir: Path,
    atc_levels: str | Iterable[str] | None = None,
    mode: BuildMode = "audit-only",
    build_asset_pack: bool = True,
    sample1000_parquet: Path | None = None,
    sample1000_manifest: Path | None = None,
    sample1000_selection_audit: Path | None = None,
    top5_root: Path | None = None,
    run_sample1000_audit: bool = False,
    run_full_preflight: bool = False,
    run_coverage_remediation: bool = False,
    write_curated_seed_template: bool = False,
    curated_seed_path: Path | None = None,
    run_sample1000_curated_audit: bool = False,
    run_full_curated_preflight: bool = False,
    fail_on_model_facing_emission: bool = False,
    require_full_lanes: bool = False,
    threads: int = 4,
) -> dict[str, Any]:
    if mode not in {"audit-only", "audit_only"}:
        raise ValueError("OMOP Athena medication asset pack v1 only supports audit-only mode")
    if require_full_lanes and (not build_asset_pack or not run_sample1000_audit or not run_full_preflight):
        raise ValueError("final real smoke requires --build-asset-pack, --run-sample1000-omop-athena-audit, and --run-full-omop-athena-preflight")
    concept_table = semantic_root / MODEL_FACING_TABLE_RELATIVE
    if fail_on_model_facing_emission and concept_table.exists():
        raise RuntimeError(f"model-facing ATC feature table exists before run: {concept_table}")
    normalized_levels = parse_atc_levels(atc_levels)
    result: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "mode": "audit_only",
        "semantic_root": str(semantic_root),
        "output_dir": str(output_dir),
        "model_facing_emission_allowed": False,
        "emitted_model_facing_tables": [],
    }
    if build_asset_pack:
        result["asset_pack"] = build_athena_asset_pack(
            athena_medication_root=athena_medication_root,
            semantic_root=semantic_root,
            drug_name_inventory=drug_name_inventory,
            output_dir=output_dir,
            atc_levels=normalized_levels,
            threads=threads,
        )
    curated_validation: dict[str, Any] | None = None
    curated_seed_for_run: Path | None = curated_seed_path
    explicit_curated_seed_path = curated_seed_path is not None
    if run_coverage_remediation or write_curated_seed_template or run_sample1000_curated_audit or run_full_curated_preflight or curated_seed_path is not None:
        if curated_seed_for_run is None:
            curated_paths = ensure_curated_seed_asset(output_dir)
            curated_seed_for_run = curated_paths["parquet"]
        curated_validation = validate_curated_seed_asset(output_dir, curated_seed_path=curated_seed_for_run if explicit_curated_seed_path else None)
        result["curated_seed_validation"] = curated_validation
    if run_sample1000_audit:
        if sample1000_parquet is None:
            raise ValueError("--run-sample1000-omop-athena-audit requires --sample1000-parquet")
        result["sample1000_audit"] = write_sample1000_omop_athena_audit(
            semantic_root=semantic_root,
            asset_pack_dir=output_dir,
            sample_path=sample1000_parquet,
            manifest_path=sample1000_manifest,
            selection_audit_path=sample1000_selection_audit,
            top5_root=top5_root,
        )
    if run_full_preflight:
        if top5_root is None:
            raise ValueError("--run-full-omop-athena-preflight requires --top5-root")
        result["full_preflight"] = write_full_omop_athena_preflight(
            semantic_root=semantic_root,
            asset_pack_dir=output_dir,
            top5_root=top5_root,
        )
    if run_sample1000_curated_audit:
        if sample1000_parquet is None:
            raise ValueError("--run-sample1000-curated-audit requires --sample1000-parquet")
        result["sample1000_curated_audit"] = write_sample1000_omop_athena_audit(
            semantic_root=semantic_root,
            asset_pack_dir=output_dir,
            sample_path=sample1000_parquet,
            manifest_path=sample1000_manifest,
            selection_audit_path=sample1000_selection_audit,
            top5_root=top5_root,
            output_suffix="omop_curated",
            curated_seed_path=curated_seed_for_run,
        )
    if run_full_curated_preflight:
        if top5_root is None:
            raise ValueError("--run-full-curated-preflight requires --top5-root")
        result["full_curated_preflight"] = write_full_omop_athena_preflight(
            semantic_root=semantic_root,
            asset_pack_dir=output_dir,
            top5_root=top5_root,
            output_suffix="omop_curated",
            curated_seed_path=curated_seed_for_run,
            curated_validation=curated_validation,
        )
    if fail_on_model_facing_emission and concept_table.exists():
        raise RuntimeError(f"model-facing ATC feature table was emitted: {concept_table}")
    summary_path = output_dir / "omop_athena_medication_asset_pack_run_summary.json"
    write_json(summary_path, result)
    result["summary_path"] = str(summary_path)
    return result
