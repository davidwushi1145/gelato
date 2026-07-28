from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import Any, Sequence

from semantic_read_layer.models import MedicationIdentifier

RXCUI_PAYLOAD_KEYS = ("rxcui", "rx_cui", "rxnorm_rxcui", "rxnorm_cui")
NDC_PAYLOAD_KEYS = ("ndc", "ndc_code", "prod_strength_ndc", "product_ndc")
DRUG_NAME_PAYLOAD_KEYS = ("drug", "drug_name", "medication", "medication_name", "name")
GSN_PAYLOAD_KEYS = ("gsn", "gsn_code")
FROZEN_PAYLOAD_SOURCE_TIME_KEYS = (
    "starttime",
    "start_time",
    "charttime",
    "chart_time",
    "storetime",
    "event_time",
)


def normalize_ndc(ndc: Any) -> str:
    if ndc is None:
        return ""
    raw = str(ndc).strip()
    if not raw or raw in {"0", "0.0"}:
        return ""
    digits = re.sub(r"\D", "", raw)
    if not digits or set(digits) == {"0"}:
        return ""
    if len(digits) == 11:
        return digits
    if len(digits) == 12 and digits.startswith("0"):
        return digits[1:]
    if "-" in raw:
        parts = [re.sub(r"\D", "", part) for part in raw.split("-")]
        if len(parts) == 3:
            a, b, c = parts
            if len(a) == 4 and len(b) == 4 and len(c) == 2:
                return a.zfill(5) + b + c
            if len(a) == 5 and len(b) == 3 and len(c) == 2:
                return a + b.zfill(4) + c
            if len(a) == 5 and len(b) == 4 and len(c) == 1:
                return a + b + c.zfill(2)
    if len(digits) == 10:
        return digits.zfill(11)
    return digits


def normalize_drug_name(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    text = re.sub(r"\s+", " ", text)
    text = text.strip(" \t\n\r,;:.()[]{}")
    return text.upper()


def parse_payload_json(payload: Any) -> dict[str, Any]:
    if isinstance(payload, dict):
        return payload
    if payload is None:
        return {}
    text = str(payload).strip()
    if not text:
        return {}
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def payload_value(payload: dict[str, Any], keys: Sequence[str]) -> str:
    lower = {str(k).lower(): v for k, v in payload.items()}
    for key in keys:
        value = lower.get(key.lower())
        if value is None:
            continue
        text = str(value).strip()
        if text:
            return text
    return ""


def parse_payload_timestamp_value(value: Any) -> datetime | None:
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
        parsed = parsed.astimezone(timezone.utc).replace(tzinfo=None)
    return parsed


def extract_frozen_payload_source_time(payload: Any) -> tuple[datetime | None, str]:
    parsed = parse_payload_json(payload)
    lower = {str(k).lower(): v for k, v in parsed.items()}
    for key in FROZEN_PAYLOAD_SOURCE_TIME_KEYS:
        if key.lower() not in lower:
            continue
        timestamp = parse_payload_timestamp_value(lower[key.lower()])
        if timestamp is not None:
            return timestamp, "frozen_payload_source_time"
    return None, "alias_event_available_time"


class MedicationIdentifierExtractor:
    """Extract deterministic medication identifiers from frozen event payload JSON.

    No network lookup and no fuzzy matching are performed here. Controlled drug
    name is an identifier candidate only; it requires a local curated asset to
    become model-facing.
    """

    def extract(self, payload: Any) -> MedicationIdentifier:
        parsed = parse_payload_json(payload)
        rxcui = payload_value(parsed, RXCUI_PAYLOAD_KEYS)
        if rxcui:
            normalized = re.sub(r"\D", "", rxcui) or rxcui.strip()
            return MedicationIdentifier(
                original_code=rxcui,
                original_code_system="RxCUI",
                normalized_code=normalized,
                rxnorm_rxcui=normalized,
                identifier_bucket="rxcui_present",
                mapping_eligibility_status="deterministic_identifier_present",
                mapping_eligible=True,
                mapping_eligibility_reason="RxCUI present in frozen event payload.",
            )
        ndc = payload_value(parsed, NDC_PAYLOAD_KEYS)
        if ndc:
            normalized = normalize_ndc(ndc)
            return MedicationIdentifier(
                original_code=ndc,
                original_code_system="NDC",
                normalized_code=normalized,
                rxnorm_rxcui=None,
                identifier_bucket="ndc_present",
                mapping_eligibility_status="deterministic_identifier_present" if normalized else "invalid_ndc_identifier",
                mapping_eligible=bool(normalized),
                mapping_eligibility_reason="NDC present in frozen event payload; RxNorm bridge asset required for ATC mapping.",
            )
        drug_name = payload_value(parsed, DRUG_NAME_PAYLOAD_KEYS)
        if drug_name:
            return MedicationIdentifier(
                original_code=drug_name,
                original_code_system="DRUG_NAME",
                normalized_code=normalize_drug_name(drug_name),
                rxnorm_rxcui=None,
                identifier_bucket="drug_name_present",
                mapping_eligibility_status="name_only_requires_curated_asset",
                mapping_eligible=False,
                mapping_eligibility_reason="Drug-name payload needs a curated local drug-name-to-RxNorm asset before model-facing ATC emission.",
            )
        gsn = payload_value(parsed, GSN_PAYLOAD_KEYS)
        if gsn:
            normalized = re.sub(r"\D", "", gsn) or gsn.strip()
            return MedicationIdentifier(
                original_code=gsn,
                original_code_system="GSN",
                normalized_code=normalized,
                rxnorm_rxcui=None,
                identifier_bucket="gsn_present",
                mapping_eligibility_status="gsn_requires_licensed_bridge",
                mapping_eligible=False,
                mapping_eligibility_reason="GSN requires a local licensed GSN-to-RxNorm bridge before deterministic mapping.",
            )
        return MedicationIdentifier(
            original_code="",
            original_code_system="UNKNOWN_SOURCE_CODE",
            normalized_code="",
            rxnorm_rxcui=None,
            identifier_bucket="unknown_identifier",
            mapping_eligibility_status="unknown_identifier",
            mapping_eligible=False,
            mapping_eligibility_reason="No supported RxCUI, NDC, GSN, or controlled drug-name key found in frozen event payload.",
        )


def extract_medication_identifier_dict(payload: Any) -> dict[str, Any]:
    identifier = MedicationIdentifierExtractor().extract(payload)
    return identifier.to_dict()
