from __future__ import annotations

from pathlib import Path
from typing import Iterable, Iterator

from semantic_read_layer.gates import PILOT_MEDICATION_SOURCE_TABLES
from semantic_read_layer.models import FrozenClinicalEvent, ResolutionResult, SemanticMode
from semantic_read_layer.resolver import MedicationSemanticResolver


def _duckdb_connect():
    import duckdb  # type: ignore

    return duckdb.connect(database=":memory:")


def _parquet_scan_path(path: Path) -> str:
    resolved = path
    if resolved.is_dir():
        return f"{str(resolved).rstrip('/')}/**/*.parquet"
    return str(resolved)


def iter_sample_events(sample_parquet: Path) -> Iterator[FrozenClinicalEvent]:
    con = _duckdb_connect()
    sql_path = str(sample_parquet).replace("'", "''")
    cursor = con.execute(f"SELECT * FROM read_parquet('{sql_path}')")
    columns = [desc[0] for desc in cursor.description]
    for row in cursor.fetchall():
        yield FrozenClinicalEvent.from_mapping(dict(zip(columns, row)))


def iter_frozen_events(
    top5_root: Path,
    landmarks_root: Path | None = None,
    source_tables: set[str] | tuple[str, ...] = PILOT_MEDICATION_SOURCE_TABLES,
) -> Iterator[FrozenClinicalEvent]:
    con = _duckdb_connect()
    events = top5_root / "benchmark_input_events_top5.parquet"
    landmarks = landmarks_root or (top5_root / "top5_landmarks.parquet")
    allowed = ", ".join(f"'{table}'" for table in sorted(source_tables))
    events_sql = _parquet_scan_path(events).replace("'", "''")
    landmarks_sql = _parquet_scan_path(landmarks).replace("'", "''")
    cursor = con.execute(
        f"""
        SELECT
          e.landmark_id,
          e.subject_id,
          e.hadm_id,
          e.stay_id,
          l.temporal_split AS split,
          l.benchmark_cancer_type,
          e.event_id AS source_event_id,
          e.event_source_table AS source_event_table,
          e.event_available_time AS source_event_time,
          'alias_event_available_time' AS source_event_time_policy,
          e.event_available_time,
          l.landmark_time,
          e.included_in_prompt,
          e.source_time_quality,
          e.source_rank,
          e.event_payload_json,
          e.provenance_hash AS source_provenance_hash
        FROM read_parquet('{events_sql}') e
        JOIN read_parquet('{landmarks_sql}') l USING (landmark_id)
        WHERE e.event_source_table IN ({allowed})
          AND e.included_in_prompt IS TRUE
          AND e.event_available_time <= l.landmark_time
        ORDER BY l.temporal_split, e.landmark_id, e.event_source_table, e.event_id
        """
    )
    columns = [desc[0] for desc in cursor.description]
    for row in cursor.fetchall():
        yield FrozenClinicalEvent.from_mapping(dict(zip(columns, row)))


def resolve_frozen_batch(
    events: Iterable[FrozenClinicalEvent],
    resolver: MedicationSemanticResolver | None = None,
    mode: SemanticMode = "audit_only",
) -> list[ResolutionResult]:
    active_resolver = resolver or MedicationSemanticResolver()
    return [active_resolver.resolve_event(event, mode=mode) for event in events]


class SemanticDatasetReader:
    """Manifest-first reader for released semantic model-input sidecars.

    The reader validates the released Medication ATC feature-view cache before
    exposing model-input artifacts. It intentionally exposes paths/rows for safe
    token/count sidecars, not provenance-rich official concept rows.
    """

    def __init__(
        self,
        semantic_root: Path,
        top5_root: Path | None = None,
        *,
        requested_direct_feature_columns: Iterable[str] = ("vocab_id", "vocab_token"),
        feature_manifest_path: Path | None = None,
    ) -> None:
        from semantic_read_layer.feature_encoder import (
            ConsumerIntegrationError,
            TOKEN_SCHEMA_COLUMNS,
            validate_feature_manifest,
            validate_medication_atc_release,
        )

        self.semantic_root = Path(semantic_root)
        if top5_root is None:
            raise ConsumerIntegrationError("top5_root is required so the reader can validate immutable frozen input fingerprints")
        self.top5_root = Path(top5_root) if top5_root is not None else None
        self.release_audit = validate_medication_atc_release(
            self.semantic_root,
            self.top5_root,
            requested_direct_feature_columns=tuple(requested_direct_feature_columns),
            write_audit=False,
            write_release_decision_artifacts=False,
        )
        if not self.release_audit.get("passed"):
            raise ConsumerIntegrationError(f"semantic release is not safe to consume: {self.release_audit.get('errors')}")
        self.feature_manifest_path = feature_manifest_path or (
            self.semantic_root / "model_inputs" / "medication_atc_cap4_features_v1" / "medication_atc_feature_manifest.json"
        )
        if not self.feature_manifest_path.exists():
            raise ConsumerIntegrationError(f"feature manifest is required before exposing model inputs: {self.feature_manifest_path}")
        self.feature_manifest_validation: dict[str, object] = validate_feature_manifest(self.feature_manifest_path)
        if not self.feature_manifest_validation.get("accepted"):
            raise ConsumerIntegrationError(f"feature manifest is not safe to consume: {self.feature_manifest_validation.get('errors')}")
        self.safe_token_columns = list(TOKEN_SCHEMA_COLUMNS)

    @property
    def token_features_path(self) -> Path:
        return self.semantic_root / "model_inputs" / "medication_atc_cap4_features_v1" / "landmark_medication_atc_feature_tokens.parquet"

    @property
    def count_features_path(self) -> Path:
        return self.semantic_root / "model_inputs" / "medication_atc_cap4_features_v1" / "landmark_medication_atc_feature_counts.parquet"

    def require_model_inputs(self) -> tuple[Path, Path]:
        if not self.token_features_path.exists() or not self.count_features_path.exists():
            raise FileNotFoundError("Medication ATC model-input artifacts have not been built yet")
        return self.token_features_path, self.count_features_path

    def iter_feature_tokens(self, *, limit: int | None = None) -> Iterator[dict[str, object]]:
        token_path, _ = self.require_model_inputs()
        con = _duckdb_connect()
        sql_path = str(token_path).replace("'", "''")
        limit_sql = f" LIMIT {int(limit)}" if limit is not None else ""
        columns_sql = ", ".join(self.safe_token_columns)
        cursor = con.execute(f"SELECT {columns_sql} FROM read_parquet('{sql_path}') ORDER BY split, landmark_id, vocab_id, vocab_token{limit_sql}")
        columns = [desc[0] for desc in cursor.description]
        for row in cursor.fetchall():
            yield dict(zip(columns, row))
