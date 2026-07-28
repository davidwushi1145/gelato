from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import datetime
from typing import Any, Literal

SemanticMode = Literal["off", "audit_only", "model_facing"]


def _is_blank(value: object) -> bool:
    return value is None or str(value).strip() == ""


def _parse_bool(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, int) and value in {0, 1}:
        return bool(value)
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in {"true", "t", "1", "yes", "y"}:
            return True
        if normalized in {"false", "f", "0", "no", "n"}:
            return False
    raise TypeError("FrozenClinicalEvent.included_in_prompt must be a boolean or strict boolean string")


@dataclass(frozen=True)
class FrozenClinicalEvent:
    landmark_id: str
    subject_id: str | int
    hadm_id: str | int | None
    stay_id: str | int | None
    split: str
    benchmark_cancer_type: str | None
    source_event_id: str
    source_event_table: str
    source_event_time: datetime | str | None
    event_available_time: datetime | str
    landmark_time: datetime | str
    included_in_prompt: bool
    source_time_quality: str | None = None
    source_rank: int | None = None
    event_payload_json: str | None = None
    source_provenance_hash: str | None = None
    source_event_time_policy: str | None = None

    def __post_init__(self) -> None:
        for field_name in ("landmark_id", "source_event_id", "source_event_table", "split"):
            if _is_blank(getattr(self, field_name)):
                raise ValueError(f"FrozenClinicalEvent.{field_name} is required")
        if _is_blank(self.event_available_time):
            raise ValueError("FrozenClinicalEvent.event_available_time is required")
        if _is_blank(self.landmark_time):
            raise ValueError("FrozenClinicalEvent.landmark_time is required")
        if not isinstance(self.included_in_prompt, bool):
            raise TypeError("FrozenClinicalEvent.included_in_prompt must be bool")

    @classmethod
    def from_mapping(cls, row: dict[str, Any]) -> "FrozenClinicalEvent":
        return cls(
            landmark_id=str(row.get("landmark_id") or ""),
            subject_id=row.get("subject_id") or "",
            hadm_id=row.get("hadm_id"),
            stay_id=row.get("stay_id"),
            split=str(row.get("split") or row.get("temporal_split") or ""),
            benchmark_cancer_type=row.get("benchmark_cancer_type"),
            source_event_id=str(row.get("source_event_id") or row.get("event_id") or ""),
            source_event_table=str(row.get("source_event_table") or row.get("event_source_table") or ""),
            source_event_time=row.get("source_event_time"),
            event_available_time=row.get("event_available_time") or "",
            landmark_time=row.get("landmark_time") or "",
            included_in_prompt=_parse_bool(row.get("included_in_prompt")),
            source_time_quality=row.get("source_time_quality"),
            source_rank=row.get("source_rank"),
            event_payload_json=row.get("event_payload_json"),
            source_provenance_hash=row.get("source_provenance_hash") or row.get("provenance_hash"),
            source_event_time_policy=row.get("source_event_time_policy"),
        )

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class MedicationIdentifier:
    original_code: str | None
    original_code_system: str
    normalized_code: str | None
    rxnorm_rxcui: str | None
    identifier_bucket: str
    mapping_eligibility_status: str
    mapping_eligible: bool
    mapping_eligibility_reason: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class MappingAssetRecord:
    role: str
    path: str
    source: str
    version: str
    sha256: str
    license_note: str
    schema_name: str
    reproducibility_note: str
    created_at: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class AssetRegistryValidationResult:
    all_passed: bool
    checked_roles: list[str]
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    registry_sha256: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class PolicyDecision:
    allowed: bool
    gate: str
    reason: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class SemanticConcept:
    landmark_id: str
    source_event_id: str
    source_event_table: str
    original_code: str | None
    original_code_system: str
    normalized_code: str | None
    rxnorm_rxcui: str | None
    concept_system: str
    concept_code: str
    concept_name: str | None
    concept_level: str
    mapping_asset_name: str
    mapping_asset_version: str
    mapping_asset_sha256: str
    source_provenance_hash: str
    concept_provenance_hash: str
    mapping_status: str
    medication_event_semantics: str
    split: str | None = None
    is_train_vocab_member: bool | None = None
    unknown_bucket_applied: str | None = None
    bridge_system: str | None = "RxNorm/RxClass"
    standard_drug_concept_id: str | None = None
    standard_drug_concept_code: str | None = None
    standard_drug_concept_name: str | None = None
    standard_drug_vocabulary_id: str | None = None
    standard_drug_concept_class_id: str | None = None
    omop_bridge_source: str | None = None
    omop_bridge_asset_sha256: str | None = None
    synthetic_only: bool = False

    def __post_init__(self) -> None:
        if self.concept_system != "ATC":
            raise ValueError("Medication pilot SemanticConcept.concept_system must be ATC")
        for field_name in ("landmark_id", "source_event_id", "source_event_table", "concept_code", "concept_level"):
            if _is_blank(getattr(self, field_name)):
                raise ValueError(f"SemanticConcept.{field_name} is required")

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class UnmappedMedication:
    landmark_id: str
    source_event_id: str
    source_event_table: str
    original_code: str | None
    original_code_system: str
    normalized_code: str | None
    unmapped_reason: str
    mapping_status: str = "unmapped"
    model_facing_allowed: bool = False
    split: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class VocabProjection:
    concept_code: str
    concept_level: str
    split: str
    vocab_token: str
    vocab_id: int
    is_train_vocab_member: bool
    unknown_bucket_applied: str | None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class ResolutionResult:
    event: FrozenClinicalEvent
    mode: SemanticMode
    identifier: MedicationIdentifier | None = None
    concepts: list[SemanticConcept] = field(default_factory=list)
    unmapped: list[UnmappedMedication] = field(default_factory=list)
    policy_decisions: list[PolicyDecision] = field(default_factory=list)
    mapping_audit: list[dict[str, Any]] = field(default_factory=list)
    model_facing_allowed: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "event": self.event.to_dict(),
            "mode": self.mode,
            "identifier": self.identifier.to_dict() if self.identifier else None,
            "concepts": [concept.to_dict() for concept in self.concepts],
            "unmapped": [item.to_dict() for item in self.unmapped],
            "policy_decisions": [decision.to_dict() for decision in self.policy_decisions],
            "mapping_audit": list(self.mapping_audit),
            "model_facing_allowed": self.model_facing_allowed,
        }


@dataclass(frozen=True)
class AuditSummary:
    input_rows: int
    mode: SemanticMode
    concepts_emitted: int
    unmapped_rows: int
    identifier_coverage: dict[str, int]
    model_facing_emission_allowed: bool
    emitted_model_facing_tables: list[str]
    synthetic_only: bool = False

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)
