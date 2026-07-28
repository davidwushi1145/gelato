from __future__ import annotations

from datetime import datetime
from typing import Any

from semantic_read_layer.models import FrozenClinicalEvent, PolicyDecision, SemanticConcept

PILOT_MEDICATION_SOURCE_TABLES = ("prescriptions", "pharmacy")
REPORT_ONLY_SOURCE_TABLES = ("diagnoses_icd", "procedures_icd", "microbiologyevents")


def _parse_time(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        return value
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    try:
        return datetime.fromisoformat(text.replace("T", " ").replace("Z", ""))
    except ValueError:
        return None


class SemanticPolicyGate:
    def __init__(self, source_tables: tuple[str, ...] = PILOT_MEDICATION_SOURCE_TABLES) -> None:
        self.source_tables = tuple(source_tables)

    def allow_event(self, event: FrozenClinicalEvent) -> PolicyDecision:
        if event.source_event_table not in self.source_tables:
            if event.source_event_table in REPORT_ONLY_SOURCE_TABLES:
                return PolicyDecision(False, "report_only_domain_gate", f"{event.source_event_table} is report-only")
            return PolicyDecision(False, "source_allowlist_gate", f"{event.source_event_table} is not in medication pilot allowlist")
        if not event.included_in_prompt:
            return PolicyDecision(False, "prompt_visibility_gate", "event is not included in prompt")
        event_time = _parse_time(event.event_available_time)
        landmark_time = _parse_time(event.landmark_time)
        if event_time is None or landmark_time is None:
            return PolicyDecision(False, "temporal_gate", "event_available_time or landmark_time is not parseable")
        if event_time > landmark_time:
            return PolicyDecision(False, "temporal_gate", "event_available_time is after landmark_time")
        if not event.source_event_id or not event.source_provenance_hash:
            return PolicyDecision(False, "frozen_provenance_gate", "source_event_id and source_provenance_hash are required")
        return PolicyDecision(True, "event_policy_gate", "event passes medication source, prompt, temporal, and provenance gates")

    def allow_model_facing_concept(self, event: FrozenClinicalEvent, concept: SemanticConcept) -> PolicyDecision:
        event_decision = self.allow_event(event)
        if not event_decision.allowed:
            return event_decision
        if concept.concept_system != "ATC":
            return PolicyDecision(False, "atc_only_gate", "medication pilot model-facing concept_system must be ATC")
        if concept.source_event_table not in self.source_tables:
            return PolicyDecision(False, "source_allowlist_gate", "concept source table is not allowed")
        return PolicyDecision(True, "model_facing_policy_gate", "concept passes model-facing medication policy gates")
