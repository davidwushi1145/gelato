from __future__ import annotations

import json
from dataclasses import dataclass, asdict
from datetime import datetime, timezone
from typing import Any, Mapping

MEDICATION_TABLES = {"prescriptions", "pharmacy"}
LAB_TABLES = {"labevents"}
TRANSFER_TABLES = {"transfers", "icustays"}
DIAGNOSIS_TABLES = {"diagnoses_icd", "diagnosis", "diagnoses"}
PROCEDURE_TABLES = {"procedures_icd", "procedureevents", "procedures"}
MICROBIOLOGY_TABLES = {"microbiologyevents", "microbiology"}
REPORT_ONLY_DOMAINS = {
    "diagnosis_report_only",
    "procedure_report_only",
    "microbiology_report_only",
    "unsupported_report_only",
}
MODEL_INPUT_ALLOWED_DOMAINS = {"medication"}
MODEL_INPUT_ALLOWED_CONCEPT_SYSTEMS = {"ATC"}


@dataclass(frozen=True)
class DomainDecision:
    landmark_id: str
    source_event_id: str
    source_event_table: str
    domain: str
    adapter: str
    decision: str
    model_facing_allowed: bool
    report_only: bool
    blocked_reason: str | None
    unsupported_reason: str | None
    included_in_prompt: bool | None
    event_available_time: str | None
    landmark_time: str | None
    source_provenance_hash: str | None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _payload_dict(payload: Any) -> dict[str, Any]:
    if payload is None:
        return {}
    if isinstance(payload, Mapping):
        return dict(payload)
    text = str(payload)
    if not text:
        return {}
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        return {}
    return dict(parsed) if isinstance(parsed, Mapping) else {}


def _as_bool(value: Any) -> bool | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    text = str(value).strip().lower()
    if text in {"true", "t", "1", "yes", "y"}:
        return True
    if text in {"false", "f", "0", "no", "n"}:
        return False
    return None


def _parse_time(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        parsed = value
    else:
        if value is None:
            return None
        text = str(value).strip()
        if not text:
            return None
        normalized = text.replace("T", " ")
        if normalized.endswith("Z"):
            normalized = normalized[:-1] + "+00:00"
        try:
            parsed = datetime.fromisoformat(normalized)
        except ValueError:
            return None
    if parsed.tzinfo is not None:
        return parsed.astimezone(timezone.utc).replace(tzinfo=None)
    return parsed


def classify_domain(source_event_table: Any, event_payload_json: Any = None) -> tuple[str, str, str | None]:
    table = str(source_event_table or "").strip().lower()
    payload = _payload_dict(event_payload_json)
    if table in MEDICATION_TABLES:
        return "medication", "medication_atc_released", None
    if table in LAB_TABLES:
        return "lab", "labitem_staging", None
    if table == "poe":
        order_type = str(payload.get("order_type") or "").strip().lower()
        order_subtype = str(payload.get("order_subtype") or "").strip().lower()
        if order_type == "lab" or "lab" in order_subtype:
            return "lab", "labitem_staging", None
        return "unsupported_report_only", "unsupported_report_only", "unsupported_source_table"
    if table in TRANSFER_TABLES:
        return "transfer", "careunit_staging", None
    if table in DIAGNOSIS_TABLES:
        return "diagnosis_report_only", "diagnosis_report_only", "diagnosis_discharge_billing_or_posthoc_risk"
    if table in PROCEDURE_TABLES:
        return "procedure_report_only", "procedure_report_only", "procedure_temporal_availability_policy_not_approved"
    if table in MICROBIOLOGY_TABLES:
        return "microbiology_report_only", "microbiology_report_only", "microbiology_not_approved_model_facing_domain"
    return "unsupported_report_only", "unsupported_report_only", "unsupported_source_table"


def route_event(row: Mapping[str, Any]) -> DomainDecision:
    domain, adapter, unsupported = classify_domain(row.get("source_event_table"), row.get("event_payload_json"))
    included = _as_bool(row.get("included_in_prompt"))
    temporal_ok = True
    event_available_time = row.get("event_available_time")
    landmark_time = row.get("landmark_time")
    event_time = _parse_time(event_available_time)
    landmark_dt = _parse_time(landmark_time)
    if event_time is None or landmark_dt is None:
        temporal_ok = False
    elif event_time > landmark_dt:
        temporal_ok = False

    report_only = domain in REPORT_ONLY_DOMAINS
    blocked_reason: str | None = None
    decision = "report_only" if report_only else "staging_candidate"
    model_facing_allowed = False
    if domain == "medication":
        if included is not True:
            decision = "blocked"
            blocked_reason = "prompt_visibility_gate_failed"
        elif not temporal_ok:
            decision = "blocked"
            blocked_reason = "temporal_gate_failed"
        else:
            decision = "model_input_reuse_candidate"
            model_facing_allowed = True
    elif domain in {"lab", "transfer"}:
        if included is not True:
            decision = "blocked_staging_only"
            blocked_reason = "prompt_visibility_gate_failed"
        elif not temporal_ok:
            decision = "blocked_staging_only"
            blocked_reason = "temporal_gate_failed"
        else:
            decision = "staging_only_candidate"
            blocked_reason = "staging_only_not_direct_model_input"

    return DomainDecision(
        landmark_id=str(row.get("landmark_id") or ""),
        source_event_id=str(row.get("source_event_id") or row.get("event_id") or ""),
        source_event_table=str(row.get("source_event_table") or row.get("event_source_table") or ""),
        domain=domain,
        adapter=adapter,
        decision=decision,
        model_facing_allowed=model_facing_allowed,
        report_only=report_only,
        blocked_reason=blocked_reason,
        unsupported_reason=unsupported,
        included_in_prompt=included,
        event_available_time=str(event_available_time) if event_available_time is not None else None,
        landmark_time=str(landmark_time) if landmark_time is not None else None,
        source_provenance_hash=str(row.get("source_provenance_hash") or row.get("provenance_hash") or ""),
    )
