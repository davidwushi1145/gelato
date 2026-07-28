from __future__ import annotations

import hashlib
import json
from typing import Any

RESOLVER_CODE_VERSION = "clinical_semantic_read_layer_v1"


def semantic_cache_key(
    *,
    input_events_fingerprint: str,
    sample_preflight_fingerprint: str,
    asset_registry_sha256: str,
    semantic_policy_hash: str,
    train_vocab_sha256: str,
    resolver_code_version: str = RESOLVER_CODE_VERSION,
) -> str:
    payload: dict[str, Any] = {
        "input_events_fingerprint": input_events_fingerprint,
        "sample_preflight_fingerprint": sample_preflight_fingerprint,
        "asset_registry_sha256": asset_registry_sha256,
        "semantic_policy_hash": semantic_policy_hash,
        "resolver_code_version": resolver_code_version,
        "train_vocab_sha256": train_vocab_sha256,
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8")).hexdigest()
