from __future__ import annotations

import hashlib
import json
from dataclasses import asdict
from typing import Any

from semantic_read_layer.models import SemanticConcept, VocabProjection

UNKNOWN_BUCKETS = {"UNK_ATC_L3": 0, "UNK_ATC_L4": 1, "UNK_ATC_UNKNOWN": 2}
ALLOWED_MODEL_ATC_LEVELS = {"ATC_L3", "ATC_L4"}


def normalize_atc_level(level: str | None) -> str:
    text = str(level or "").strip().upper().replace(" ", "_")
    aliases = {
        "L3": "ATC_L3",
        "3": "ATC_L3",
        "ATC3": "ATC_L3",
        "ATC_3": "ATC_L3",
        "L4": "ATC_L4",
        "4": "ATC_L4",
        "ATC4": "ATC_L4",
        "ATC_4": "ATC_L4",
    }
    return aliases.get(text, text)


class TrainFrozenVocabProjector:
    def __init__(self, token_to_id: dict[str, int] | None = None, unknown_buckets: dict[str, int] | None = None) -> None:
        self.token_to_id = token_to_id or {}
        self.unknown_buckets = unknown_buckets or dict(UNKNOWN_BUCKETS)

    @staticmethod
    def _token(concept: SemanticConcept) -> str:
        return f"{normalize_atc_level(concept.concept_level)}:{concept.concept_code}"

    @classmethod
    def build(cls, concepts: list[SemanticConcept]) -> "TrainFrozenVocabProjector":
        train_tokens = sorted({cls._token(concept) for concept in concepts if concept.split == "train" and normalize_atc_level(concept.concept_level) in ALLOWED_MODEL_ATC_LEVELS})
        token_to_id = {token: idx + len(UNKNOWN_BUCKETS) for idx, token in enumerate(train_tokens)}
        return cls(token_to_id=token_to_id, unknown_buckets=dict(UNKNOWN_BUCKETS))

    def project(self, concept: SemanticConcept, split: str | None = None) -> VocabProjection:
        normalized_level = normalize_atc_level(concept.concept_level)
        token = f"{normalized_level}:{concept.concept_code}"
        effective_split = split or concept.split or "unknown"
        if token in self.token_to_id:
            return VocabProjection(
                concept_code=concept.concept_code,
                concept_level=normalized_level,
                split=effective_split,
                vocab_token=token,
                vocab_id=self.token_to_id[token],
                is_train_vocab_member=True,
                unknown_bucket_applied=None,
            )
        bucket_name = f"UNK_{normalized_level}" if normalized_level in ALLOWED_MODEL_ATC_LEVELS else "UNK_ATC_UNKNOWN"
        return VocabProjection(
            concept_code=concept.concept_code,
            concept_level=normalized_level,
            split=effective_split,
            vocab_token=bucket_name,
            vocab_id=self.unknown_buckets[bucket_name],
            is_train_vocab_member=False,
            unknown_bucket_applied=bucket_name,
        )

    def to_artifact(self, train_source_fingerprint: str) -> dict[str, Any]:
        payload = {
            "schema_version": "clinical_semantic_read_layer_vocab_v1",
            "train_source_fingerprint": train_source_fingerprint,
            "token_to_id": self.token_to_id,
            "unknown_buckets": self.unknown_buckets,
            "train_frozen": True,
            "validation_test_dynamic_vocab_expansion": False,
        }
        payload["sha256"] = hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8")).hexdigest()
        return payload

    def projections_to_dicts(self, concepts: list[SemanticConcept]) -> list[dict[str, Any]]:
        return [asdict(self.project(concept)) for concept in concepts]
