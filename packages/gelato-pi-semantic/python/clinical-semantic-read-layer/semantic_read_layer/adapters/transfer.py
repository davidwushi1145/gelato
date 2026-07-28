from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass
from typing import Any, Mapping

REPORT_ONLY_OR_DEFERRED_REASON = "Transfer/careunit semantic read-layer adapter is staging-only in this research preview."


@dataclass(frozen=True)
class CareunitCandidate:
    landmark_id: str
    source_event_id: str
    source_event_table: str
    split: str
    subject_id: str | None
    concept_system: str
    concept_code: str
    concept_name: str | None
    concept_level: str
    mapping_status: str
    blocked_reason: str | None
    model_facing_feature: bool
    artifact_kind: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _payload(payload: Any) -> dict[str, Any]:
    if isinstance(payload, Mapping):
        return dict(payload)
    if payload is None:
        return {}
    try:
        parsed = json.loads(str(payload))
    except json.JSONDecodeError:
        return {}
    return dict(parsed) if isinstance(parsed, Mapping) else {}


def normalize_careunit_name(value: Any) -> str:
    text = str(value or "").strip()
    text = re.sub(r"\s+", " ", text)
    return text


def careunit_code(value: Any) -> str:
    text = normalize_careunit_name(value).upper()
    if not text:
        return "CAREUNIT_UNKNOWN"
    text = re.sub(r"[^A-Z0-9]+", "_", text).strip("_")
    return f"CAREUNIT_{text}" if text else "CAREUNIT_UNKNOWN"


def careunit_level(value: Any) -> str:
    text = normalize_careunit_name(value).lower()
    if not text:
        return "unknown"
    if "emergency" in text or text == "ed":
        return "emergency"
    if "icu" in text or "intensive" in text:
        return "icu"
    if "intermediate" in text or "stepdown" in text or "step down" in text:
        return "intermediate"
    if "ward" in text or "floor" in text or "medicine" in text or "surgery" in text:
        return "ward"
    return "other"


def careunit_candidate_from_event(row: Mapping[str, Any]) -> CareunitCandidate:
    payload = _payload(row.get("event_payload_json"))
    source = (
        payload.get("careunit")
        or payload.get("first_careunit")
        or payload.get("last_careunit")
        or payload.get("curr_careunit")
    )
    name = normalize_careunit_name(source)
    code = careunit_code(name)
    missing = code == "CAREUNIT_UNKNOWN"
    return CareunitCandidate(
        landmark_id=str(row.get("landmark_id") or ""),
        source_event_id=str(row.get("source_event_id") or ""),
        source_event_table=str(row.get("source_event_table") or ""),
        split=str(row.get("split") or ""),
        subject_id=str(row.get("subject_id")) if row.get("subject_id") is not None else None,
        concept_system="CAREUNIT",
        concept_code=code,
        concept_name=name or None,
        concept_level=careunit_level(name),
        mapping_status="staging_candidate_normalized_careunit" if not missing else "blocked_missing_careunit",
        blocked_reason=None if not missing else "careunit_payload_missing_careunit",
        model_facing_feature=False,
        artifact_kind="staging_candidate_only",
    )
