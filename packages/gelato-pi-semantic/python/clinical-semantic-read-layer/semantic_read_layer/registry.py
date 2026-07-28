from __future__ import annotations

import hashlib
import json
from dataclasses import asdict
from pathlib import Path
from typing import Any

from semantic_read_layer.models import AssetRegistryValidationResult, MappingAssetRecord

REQUIRED_LICENSE_NOTE_MARKERS = (
    "license",
    "source",
    "restriction",
    "reviewer",
    "reproducibility",
)
LICENSE_PLACEHOLDER_TOKENS = (
    "template_only",
    "missing real asset",
    "to be supplied",
    "unknown",
    "tbd",
    "todo",
    "placeholder",
    "unspecified",
    "not provided",
)


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def license_note_has_required_evidence(text: str) -> bool:
    normalized = " ".join(text.casefold().replace("_", " ").split())
    if not normalized:
        return False
    if any(token.replace("_", " ") in normalized for token in LICENSE_PLACEHOLDER_TOKENS):
        return False
    return all(marker in normalized for marker in REQUIRED_LICENSE_NOTE_MARKERS)


class MappingAssetRegistry:
    def __init__(self, records: dict[str, MappingAssetRecord] | None = None) -> None:
        self.records = records or {}

    @classmethod
    def empty(cls) -> "MappingAssetRegistry":
        return cls({})

    @classmethod
    def from_path(cls, path: Path | str | None) -> "MappingAssetRegistry":
        if path is None:
            return cls.empty()
        registry_path = Path(path)
        if not registry_path.exists():
            raise FileNotFoundError(f"asset registry not found: {registry_path}")
        data = json.loads(registry_path.read_text())
        assets = data.get("assets", data)
        records: dict[str, MappingAssetRecord] = {}
        for role, raw in assets.items():
            if not isinstance(raw, dict):
                continue
            records[str(role)] = MappingAssetRecord(
                role=str(role),
                path=str(raw.get("path") or ""),
                source=str(raw.get("source") or ""),
                version=str(raw.get("version") or ""),
                sha256=str(raw.get("sha256") or ""),
                license_note=str(raw.get("license_note") or ""),
                schema_name=str(raw.get("schema_name") or ""),
                reproducibility_note=str(raw.get("reproducibility_note") or raw.get("local_reproducibility") or ""),
                created_at=raw.get("created_at"),
            )
        return cls(records)

    def get(self, role: str) -> MappingAssetRecord | None:
        return self.records.get(role)

    def to_dict(self) -> dict[str, Any]:
        return {"assets": {role: asdict(record) for role, record in sorted(self.records.items())}}

    def registry_sha256(self) -> str:
        payload = json.dumps(self.to_dict(), sort_keys=True).encode("utf-8")
        return hashlib.sha256(payload).hexdigest()

    def validate(self, required_roles: list[str] | tuple[str, ...] = ()) -> AssetRegistryValidationResult:
        errors: list[str] = []
        warnings: list[str] = []
        checked_roles = list(required_roles) if required_roles else sorted(self.records)
        for role in required_roles:
            if role not in self.records:
                errors.append(f"missing required asset role: {role}")
        for role in checked_roles:
            record = self.records.get(role)
            if record is None:
                continue
            if not record.path:
                errors.append(f"{role}: missing path")
                continue
            path = Path(record.path)
            if not path.exists():
                errors.append(f"{role}: asset path does not exist: {path}")
                continue
            if not record.source:
                errors.append(f"{role}: missing source")
            if not record.version:
                errors.append(f"{role}: missing version")
            if not record.sha256:
                errors.append(f"{role}: missing sha256")
            else:
                actual = file_sha256(path)
                if actual != record.sha256:
                    errors.append(f"{role}: sha256 mismatch expected={record.sha256} actual={actual}")
            if not record.license_note:
                errors.append(f"{role}: missing license_note")
            elif role in required_roles and not license_note_has_required_evidence(record.license_note):
                errors.append(
                    f"{role}: license_note lacks required non-placeholder evidence "
                    f"({', '.join(REQUIRED_LICENSE_NOTE_MARKERS)})"
                )
            if not record.schema_name:
                errors.append(f"{role}: missing schema_name")
            if not record.reproducibility_note:
                if role in required_roles:
                    errors.append(f"{role}: missing reproducibility_note")
                else:
                    warnings.append(f"{role}: missing reproducibility_note")
        return AssetRegistryValidationResult(
            all_passed=not errors,
            checked_roles=checked_roles,
            errors=errors,
            warnings=warnings,
            registry_sha256=self.registry_sha256(),
        )
