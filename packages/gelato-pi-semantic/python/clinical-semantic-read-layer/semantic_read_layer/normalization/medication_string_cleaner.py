from __future__ import annotations

import re
import unicodedata
from typing import Any

NORMALIZATION_POLICY_VERSION = "medication_string_normalization_v1"

_OUTER_PUNCTUATION = " \t\n\r,;:.()[]{}"
_STRENGTH_RE = re.compile(
    r"\b\d+(?:\.\d+)?\s*(?:MG/ML|MCG/ML|UNITS?/ML|IU/ML|MG/G|MG/ACTUATION|MG|MCG|G|GRAMS?|ML|L|MEQ|UNITS?|IU|MMOL|%)\b",
    re.IGNORECASE,
)
_ROUTE_RE = re.compile(
    r"\b(?:ORAL|PO|IV|IM|SUBQ|SC|SQ|TOPICAL|INHALATION|INH|INTRAVENOUS|INTRAMUSCULAR|SUBCUTANEOUS|RECTAL|NASAL|OPHTHALMIC|OTIC)\b",
    re.IGNORECASE,
)
_FORM_RE = re.compile(
    r"\b(?:TABLETS?|TABS?|CAPSULES?|CAPS?|SOLUTION|SOLN|INJECTION|INJ|SUSPENSION|SYRUP|CREAMS?|OINTMENTS?|PATCH(?:ES)?|VIALS?|AMPS?|BAGS?|DROPS?|ELIXIR|POWDERS?)\b",
    re.IGNORECASE,
)
_FREQ_RE = re.compile(
    r"\b(?:PRN|ONCE|DAILY|BID|TID|QID|Q\d+H|QHS|QAM|QPM|SLIDING SCALE|SCALE)\b",
    re.IGNORECASE,
)
_PACKAGE_RE = re.compile(r"\([^)]*\)|\[[^\]]*\]|\{[^}]*\}")
_SPACE_RE = re.compile(r"\s+")
_NOISE_RE = re.compile(r"[^A-Z0-9/%+ -]")


def normalize_medication_string(value: Any) -> str:
    """Conservative deterministic normalization for matching/audit keys."""

    if value is None:
        return ""
    text = unicodedata.normalize("NFKC", str(value)).strip()
    text = _SPACE_RE.sub(" ", text)
    text = text.strip(_OUTER_PUNCTUATION)
    text = text.replace("–", "-").replace("—", "-")
    text = text.upper()
    text = _NOISE_RE.sub(" ", text)
    return _SPACE_RE.sub(" ", text).strip(_OUTER_PUNCTUATION)


def strip_medication_string(value: Any) -> str:
    """Candidate-only drug-name stripping; never overwrites source values."""

    text = normalize_medication_string(value)
    if not text:
        return ""
    text = _PACKAGE_RE.sub(" ", text)
    text = re.sub(r"\bHCL\b", "HYDROCHLORIDE", text)
    text = _STRENGTH_RE.sub(" ", text)
    text = _ROUTE_RE.sub(" ", text)
    text = _FORM_RE.sub(" ", text)
    text = _FREQ_RE.sub(" ", text)
    text = re.sub(r"\b(?:ER|XR|SR|DR|EC)\b", " ", text)
    text = _SPACE_RE.sub(" ", text)
    return text.strip(_OUTER_PUNCTUATION)


def medication_normalize_sql(raw_expr: str) -> str:
    """DuckDB SQL expression mirroring normalize_medication_string enough for exact joins."""

    # DuckDB regex replacement is deterministic and keeps this in SQL for large assets.
    return (
        "UPPER(regexp_replace("
        "regexp_replace("
        f"trim(regexp_replace(COALESCE(CAST({raw_expr} AS VARCHAR), ''), '\\s+', ' ', 'g')), "
        "'^[ \\t\\n\\r,;:.()\\[\\]{}]+|[ \\t\\n\\r,;:.()\\[\\]{}]+$', '', 'g'), "
        "'[^A-Za-z0-9/%+ -]', ' ', 'g'))"
    )


def medication_strip_sql(raw_expr: str) -> str:
    """DuckDB SQL expression for candidate-only stripped medication names."""

    norm = medication_normalize_sql(raw_expr)
    expr = f"regexp_replace({norm}, '\\([^)]*\\)|\\[[^\\]]*\\]|\\{{[^}}]*\\}}', ' ', 'g')"
    replacements = [
        (r"\bHCL\b", "HYDROCHLORIDE"),
        (r"\b\d+(\.\d+)?\s*(MG/ML|MCG/ML|UNITS?/ML|IU/ML|MG/G|MG/ACTUATION|MG|MCG|G|GRAMS?|ML|L|MEQ|UNITS?|IU|MMOL|%)\b", " "),
        (r"\b(ORAL|PO|IV|IM|SUBQ|SC|SQ|TOPICAL|INHALATION|INH|INTRAVENOUS|INTRAMUSCULAR|SUBCUTANEOUS|RECTAL|NASAL|OPHTHALMIC|OTIC)\b", " "),
        (r"\b(TABLETS?|TABS?|CAPSULES?|CAPS?|SOLUTION|SOLN|INJECTION|INJ|SUSPENSION|SYRUP|CREAMS?|OINTMENTS?|PATCH(ES)?|VIALS?|AMPS?|BAGS?|DROPS?|ELIXIR|POWDERS?)\b", " "),
        (r"\b(PRN|ONCE|DAILY|BID|TID|QID|Q\d+H|QHS|QAM|QPM|SLIDING SCALE|SCALE)\b", " "),
        (r"\b(ER|XR|SR|DR|EC)\b", " "),
    ]
    for pattern, replacement in replacements:
        expr = f"regexp_replace({expr}, '{pattern}', '{replacement}', 'g')"
    return f"trim(regexp_replace({expr}, '\\s+', ' ', 'g'))"
