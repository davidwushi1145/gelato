from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass
from typing import Any, Mapping

REPORT_ONLY_OR_DEFERRED_REASON = "Lab semantic read-layer adapter is staging-only in this research preview."


@dataclass(frozen=True)
class LabItemCandidate:
    landmark_id: str
    source_event_id: str
    source_event_table: str
    split: str
    subject_id: str | None
    concept_system: str
    concept_code: str | None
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


def normalize_lab_itemid(value: Any) -> str | None:
    text = str(value or "").strip()
    if not text:
        return None
    digits = re.sub(r"\D+", "", text)
    return digits or text.upper()


def lab_candidate_from_event(row: Mapping[str, Any]) -> LabItemCandidate:
    payload = _payload(row.get("event_payload_json"))
    itemid = normalize_lab_itemid(payload.get("itemid") or payload.get("lab_itemid"))
    mapping_status = "staging_candidate_payload_itemid" if itemid else "blocked_missing_lab_itemid"
    blocked_reason = None if itemid else "labitem_payload_missing_itemid"
    return LabItemCandidate(
        landmark_id=str(row.get("landmark_id") or ""),
        source_event_id=str(row.get("source_event_id") or ""),
        source_event_table=str(row.get("source_event_table") or ""),
        split=str(row.get("split") or ""),
        subject_id=str(row.get("subject_id")) if row.get("subject_id") is not None else None,
        concept_system="LABITEM",
        concept_code=itemid,
        concept_name=None,
        concept_level="LABITEM_PAYLOAD_ITEMID" if itemid else "LABITEM_UNKNOWN",
        mapping_status=mapping_status,
        blocked_reason=blocked_reason,
        model_facing_feature=False,
        artifact_kind="staging_candidate_only",
    )
