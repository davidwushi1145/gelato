"""Schema-on-read clinical semantic resolution layer.

The package is intentionally runtime/audit oriented: frozen clinical events are
facts, resolver outputs are interpretations, and model-facing concepts are only
returned when explicit policy and asset gates pass.
"""
from .models import (
    AssetRegistryValidationResult,
    AuditSummary,
    FrozenClinicalEvent,
    MappingAssetRecord,
    MedicationIdentifier,
    PolicyDecision,
    ResolutionResult,
    SemanticConcept,
    UnmappedMedication,
    VocabProjection,
)
from .resolver import MedicationSemanticResolver
from .gates import SemanticPolicyGate
from .registry import MappingAssetRegistry
from .vocab import TrainFrozenVocabProjector
from .config import ConfigError, SemanticReadLayerConfig, SemanticReadLayerPaths

__all__ = [
    "AssetRegistryValidationResult",
    "AuditSummary",
    "FrozenClinicalEvent",
    "MappingAssetRecord",
    "MedicationIdentifier",
    "PolicyDecision",
    "ResolutionResult",
    "SemanticConcept",
    "UnmappedMedication",
    "VocabProjection",
    "MedicationSemanticResolver",
    "SemanticPolicyGate",
    "MappingAssetRegistry",
    "TrainFrozenVocabProjector",
    "ConfigError",
    "SemanticReadLayerConfig",
    "SemanticReadLayerPaths",
]
