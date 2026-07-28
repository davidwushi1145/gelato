from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from semantic_read_layer.assets.schemas import (
    ALLOWED_ATC_LEVELS,
    ALLOWED_DRUG_NAME_CONFIDENCE,
    ALLOWED_DRUG_NAME_MAPPING_METHODS,
    ALLOWED_ONE_TO_MANY_SELECTION_POLICIES,
    DRUG_NAME_TO_RXCUI_COLUMNS,
    ELIGIBLE_REVIEW_STATUS,
    RXCUI_TO_ATC_COLUMNS,
)
from semantic_read_layer.registry import MappingAssetRegistry, file_sha256, license_note_has_required_evidence

REQUIRED_ASSET_PACK_ROLES = ("curated_drug_name_to_rxcui", "rxcui_to_atc")
REQUIRED_LICENSE_NOTE_MARKERS = (
    "license",
    "source",
    "restriction",
    "reviewer",
    "reproducibility",
)
REQUIRED_CHECKSUM_FILENAMES = (
    "drug_name_to_rxcui.parquet",
    "rxcui_to_atc.parquet",
    "asset_registry.json",
    "license_notes.md",
    "mapping_policy.yaml",
)
REQUIRED_MAPPING_POLICY_FIELDS = (
    "schema_version",
    "normalization",
    "allowed_mapping_methods",
    "eligible_review_status",
    "ambiguous_policy",
    "one_to_many_policy",
    "remote_lookup_policy",
    "default_model_facing_emission",
)


def _read_table_rows(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    if path.suffix.lower() == ".parquet":
        import duckdb  # type: ignore

        con = duckdb.connect(database=":memory:")
        sql_path = str(path).replace("'", "''")
        cursor = con.execute(f"SELECT * FROM read_parquet('{sql_path}')")
        columns = [desc[0] for desc in cursor.description]
        return [dict(zip(columns, row)) for row in cursor.fetchall()]
    if path.suffix.lower() == ".json":
        data = json.loads(path.read_text())
        if isinstance(data, dict):
            data = data.get("rows", data.get("data", []))
        return [dict(row) for row in data]
    import csv

    with path.open(newline="") as handle:
        return [dict(row) for row in csv.DictReader(handle)]


def _table_columns(path: Path) -> list[str]:
    if not path.exists():
        return []
    if path.suffix.lower() == ".parquet":
        import duckdb  # type: ignore

        con = duckdb.connect(database=":memory:")
        sql_path = str(path).replace("'", "''")
        return [row[0] for row in con.execute(f"DESCRIBE SELECT * FROM read_parquet('{sql_path}')").fetchall()]
    rows = _read_table_rows(path)
    return list(rows[0]) if rows else []


def _license_note_has_required_evidence(text: str) -> bool:
    return license_note_has_required_evidence(text)


def _parse_simple_yaml_mapping(text: str) -> dict[str, str]:
    parsed: dict[str, str] = {}
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or ":" not in stripped:
            continue
        key, value = stripped.split(":", 1)
        parsed[key.strip()] = value.strip()
    return parsed


def validate_mapping_policy_gate(asset_pack_dir: Path) -> dict[str, Any]:
    policy_path = asset_pack_dir / "mapping_policy.yaml"
    if not policy_path.exists():
        return {
            "mapping_policy_gate": False,
            "mapping_policy_path": str(policy_path),
            "policy_present": False,
            "errors": [f"missing mapping policy: {policy_path}"],
        }
    text = policy_path.read_text()
    parsed = _parse_simple_yaml_mapping(text)
    errors: list[str] = []
    missing = [field for field in REQUIRED_MAPPING_POLICY_FIELDS if field not in parsed]
    if missing:
        errors.append(f"mapping_policy.yaml missing fields: {missing}")
    if parsed.get("schema_version") != "medication_semantic_asset_pack_policy_v1":
        errors.append("mapping_policy.yaml schema_version must be medication_semantic_asset_pack_policy_v1")
    methods_value = parsed.get("allowed_mapping_methods", "")
    for method in sorted(ALLOWED_DRUG_NAME_MAPPING_METHODS):
        if method not in methods_value:
            errors.append(f"mapping_policy.yaml allowed_mapping_methods missing {method}")
    if parsed.get("eligible_review_status") != ELIGIBLE_REVIEW_STATUS:
        errors.append("mapping_policy.yaml eligible_review_status must be approved")
    if "ambiguous_blocked" not in parsed.get("ambiguous_policy", ""):
        errors.append("mapping_policy.yaml ambiguous_policy must require ambiguous_blocked rows to be audit-only")
    if "deterministic" not in parsed.get("one_to_many_policy", "") or "audit" not in parsed.get("one_to_many_policy", ""):
        errors.append("mapping_policy.yaml one_to_many_policy must be deterministic and audited")
    if parsed.get("remote_lookup_policy") != "forbidden_in_runtime_path":
        errors.append("mapping_policy.yaml remote_lookup_policy must be forbidden_in_runtime_path")
    if parsed.get("default_model_facing_emission") != "false":
        errors.append("mapping_policy.yaml default_model_facing_emission must be false")
    return {
        "mapping_policy_gate": not errors,
        "mapping_policy_path": str(policy_path),
        "policy_present": True,
        "parsed_policy": parsed,
        "required_fields": list(REQUIRED_MAPPING_POLICY_FIELDS),
        "errors": errors,
    }


def validate_asset_pack_license_gate(asset_pack_dir: Path, registry: MappingAssetRegistry) -> dict[str, Any]:
    license_notes = asset_pack_dir / "license_notes.md"
    license_text = license_notes.read_text() if license_notes.exists() else ""
    role_checks: dict[str, Any] = {}
    for role in REQUIRED_ASSET_PACK_ROLES:
        record = registry.get(role)
        note = record.license_note if record else ""
        role_checks[role] = {
            "registry_license_note_present": bool(note.strip()),
            "registry_license_note_has_required_evidence": _license_note_has_required_evidence(note),
        }
    gate = bool(license_text.strip()) and _license_note_has_required_evidence(license_text) and all(
        item["registry_license_note_has_required_evidence"] for item in role_checks.values()
    )
    return {
        "asset_license_gate": gate,
        "license_notes_path": str(license_notes),
        "license_notes_present": license_notes.exists(),
        "license_notes_has_required_evidence": bool(license_text.strip()) and _license_note_has_required_evidence(license_text),
        "required_markers": list(REQUIRED_LICENSE_NOTE_MARKERS),
        "role_checks": role_checks,
    }


def validate_medication_asset_pack(asset_pack_dir: Path, registry_path: Path | None = None) -> dict[str, Any]:
    registry_file = registry_path or (asset_pack_dir / "asset_registry.json")
    errors: list[str] = []
    warnings: list[str] = []
    if not registry_file.exists():
        errors.append(f"missing asset registry: {registry_file}")
        registry = MappingAssetRegistry.empty()
    else:
        registry = MappingAssetRegistry.from_path(registry_file)
    registry_validation = registry.validate(REQUIRED_ASSET_PACK_ROLES)
    errors.extend(registry_validation.errors)
    warnings.extend(registry_validation.warnings)

    checksums_file = asset_pack_dir / "checksums.json"
    checksums_payload: dict[str, Any] = {}
    if checksums_file.exists():
        checksums_payload = json.loads(checksums_file.read_text())
    else:
        errors.append(f"missing checksums file: {checksums_file}")
    checksum_errors: list[str] = []
    checksum_files = checksums_payload.get("files", {}) if isinstance(checksums_payload.get("files", {}), dict) else {}
    if checksums_file.exists():
        for filename in REQUIRED_CHECKSUM_FILENAMES:
            path = asset_pack_dir / filename
            expected = checksum_files.get(filename) or checksums_payload.get(filename)
            if not expected:
                checksum_errors.append(f"checksums.json missing entry for {filename}")
                continue
            if not path.exists():
                checksum_errors.append(f"checksums.json references missing required file {filename}")
                continue
            actual = file_sha256(path)
            if expected != actual:
                checksum_errors.append(f"checksums.json mismatch for {filename}: expected={expected} actual={actual}")
    errors.extend(checksum_errors)

    table_checks: dict[str, Any] = {}
    approved_drug_name_rows = 0
    approved_atc_rows = 0
    blocked_or_review_rows = 0
    ambiguous_rows = 0
    one_to_many_by_rxcui: dict[str, int] = {}
    one_to_many_missing_policy_rows = 0
    approved_drug_name_targets: dict[str, set[str]] = {}

    for role, required_columns in (
        ("curated_drug_name_to_rxcui", DRUG_NAME_TO_RXCUI_COLUMNS),
        ("rxcui_to_atc", RXCUI_TO_ATC_COLUMNS),
    ):
        record = registry.get(role)
        if not record:
            table_checks[role] = {"exists": False, "row_count": 0, "approved_row_count": 0, "missing_columns": required_columns}
            continue
        path = Path(record.path)
        columns = _table_columns(path)
        rows = _read_table_rows(path)
        missing_columns = [column for column in required_columns if column not in columns]
        if missing_columns:
            errors.append(f"{role}: missing required columns: {missing_columns}")
        approved_count = 0
        invalid_count = 0
        for row in rows:
            if role == "curated_drug_name_to_rxcui":
                status = str(row.get("review_status") or "").strip()
                method = str(row.get("mapping_method") or "").strip()
                confidence = str(row.get("confidence") or "").strip()
                if status in {"blocked", "needs_review"}:
                    blocked_or_review_rows += 1
                if confidence == "ambiguous_blocked":
                    ambiguous_rows += 1
                rxcui = str(row.get("rxnorm_rxcui") or row.get("rxcui") or "").strip()
                normalized_name = str(row.get("normalized_drug_name") or row.get("normalized_code") or "").strip().upper()
                if (
                    status == ELIGIBLE_REVIEW_STATUS
                    and method in ALLOWED_DRUG_NAME_MAPPING_METHODS
                    and confidence in ALLOWED_DRUG_NAME_CONFIDENCE
                    and rxcui
                    and normalized_name
                ):
                    approved_count += 1
                    approved_drug_name_targets.setdefault(normalized_name, set()).add(rxcui)
                elif status == ELIGIBLE_REVIEW_STATUS:
                    invalid_count += 1
            else:
                level = str(row.get("atc_level") or row.get("concept_level") or "").strip()
                code = str(row.get("atc_code") or row.get("concept_code") or "").strip()
                rxcui = str(row.get("rxnorm_rxcui") or row.get("rxcui") or "").strip()
                system = str(row.get("concept_system") or "ATC").strip()
                selection_policy = str(row.get("selection_policy") or "").strip()
                if system != "ATC" or level not in ALLOWED_ATC_LEVELS or not code or not rxcui or selection_policy not in ALLOWED_ONE_TO_MANY_SELECTION_POLICIES:
                    invalid_count += 1
                    if system == "ATC" and level in ALLOWED_ATC_LEVELS and code and rxcui and not selection_policy:
                        one_to_many_missing_policy_rows += 1
                else:
                    approved_count += 1
                    one_to_many_by_rxcui[rxcui] = one_to_many_by_rxcui.get(rxcui, 0) + 1
        if role == "curated_drug_name_to_rxcui":
            approved_drug_name_rows = approved_count
        else:
            approved_atc_rows = approved_count
        table_checks[role] = {
            "exists": path.exists(),
            "path": str(path),
            "row_count": len(rows),
            "approved_row_count": approved_count,
            "invalid_row_count": invalid_count,
            "missing_columns": missing_columns,
        }

    ambiguous_approved_drug_names = {
        normalized_name: sorted(targets) for normalized_name, targets in approved_drug_name_targets.items() if len(targets) > 1
    }
    if ambiguous_approved_drug_names:
        errors.append(
            "curated_drug_name_to_rxcui: approved normalized_drug_name rows map to multiple RxCUIs: "
            f"{sorted(ambiguous_approved_drug_names)[:10]}"
        )
    license_gate = validate_asset_pack_license_gate(asset_pack_dir, registry)
    policy_gate = validate_mapping_policy_gate(asset_pack_dir)
    errors.extend(policy_gate["errors"])
    one_to_many_count = sum(1 for count in one_to_many_by_rxcui.values() if count > 1)
    one_to_many_gate = one_to_many_missing_policy_rows == 0 and bool(policy_gate["mapping_policy_gate"])
    required_assets_present = all(table_checks.get(role, {}).get("exists") for role in REQUIRED_ASSET_PACK_ROLES)
    asset_rows_available = approved_drug_name_rows > 0 and approved_atc_rows > 0
    checksums_gate = not checksum_errors and checksums_file.exists()
    all_passed = bool(
        registry_validation.all_passed
        and not errors
        and license_gate["asset_license_gate"]
        and policy_gate["mapping_policy_gate"]
        and checksums_gate
        and one_to_many_gate
        and required_assets_present
        and asset_rows_available
    )
    return {
        "schema_version": "medication_semantic_asset_pack_validation_v1",
        "asset_pack_dir": str(asset_pack_dir),
        "asset_registry_path": str(registry_file),
        "all_passed": all_passed,
        "required_assets_present": required_assets_present,
        "asset_rows_available": asset_rows_available,
        "asset_license_gate": license_gate["asset_license_gate"],
        "mapping_policy_gate": policy_gate["mapping_policy_gate"],
        "checksums_gate": checksums_gate,
        "one_to_many_gate": one_to_many_gate,
        "registry_validation": registry_validation.to_dict(),
        "license_gate": license_gate,
        "policy_gate": policy_gate,
        "table_checks": table_checks,
        "approved_drug_name_to_rxcui_rows": approved_drug_name_rows,
        "approved_rxcui_to_atc_rows": approved_atc_rows,
        "blocked_or_needs_review_rows": blocked_or_review_rows,
        "ambiguous_mapping_rows": ambiguous_rows,
        "ambiguous_approved_drug_name_count": len(ambiguous_approved_drug_names),
        "ambiguous_approved_drug_names": ambiguous_approved_drug_names,
        "one_to_many_rxcui_count": one_to_many_count,
        "one_to_many_missing_policy_rows": one_to_many_missing_policy_rows,
        "checksum_errors": checksum_errors,
        "errors": errors,
        "warnings": warnings,
    }


def validate_medication_model_facing_assets(asset_pack_dir: Path, registry_path: Path | None = None) -> dict[str, Any]:
    return validate_medication_asset_pack(asset_pack_dir, registry_path)
