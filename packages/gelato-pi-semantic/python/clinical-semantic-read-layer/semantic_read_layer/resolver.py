from __future__ import annotations

import csv
import hashlib
import json
from pathlib import Path
from typing import Any

from semantic_read_layer.adapters.medication import MedicationIdentifierExtractor
from semantic_read_layer.gates import SemanticPolicyGate
from semantic_read_layer.models import (
    FrozenClinicalEvent,
    MedicationIdentifier,
    ResolutionResult,
    SemanticConcept,
    SemanticMode,
    UnmappedMedication,
)
from semantic_read_layer.registry import MappingAssetRegistry
from semantic_read_layer.assets.schemas import (
    ALLOWED_ATC_LEVELS,
    ALLOWED_DRUG_NAME_CONFIDENCE,
    ALLOWED_DRUG_NAME_MAPPING_METHODS,
    ALLOWED_ONE_TO_MANY_SELECTION_POLICIES,
    ELIGIBLE_REVIEW_STATUS,
)

REQUIRED_MODEL_FACING_ASSETS = ("rxcui_to_atc",)


def _sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _read_rows(path: Path) -> list[dict[str, Any]]:
    suffix = path.suffix.lower()
    if suffix == ".json":
        data = json.loads(path.read_text())
        if isinstance(data, dict):
            data = data.get("rows", data.get("data", data))
            if isinstance(data, dict):
                return [dict(v, key=k) if isinstance(v, dict) else {"key": k, "value": v} for k, v in data.items()]
        return [dict(row) for row in data]
    if suffix == ".parquet":
        import duckdb  # type: ignore

        con = duckdb.connect(database=":memory:")
        sql_path = str(path).replace("'", "''")
        columns = [desc[0] for desc in con.execute(f"SELECT * FROM read_parquet('{sql_path}') LIMIT 0").description]
        values = con.execute(f"SELECT * FROM read_parquet('{sql_path}')").fetchall()
        return [dict(zip(columns, row)) for row in values]
    with path.open(newline="") as handle:
        return [dict(row) for row in csv.DictReader(handle)]


class MedicationSemanticResolver:
    def __init__(
        self,
        registry: MappingAssetRegistry | None = None,
        gate: SemanticPolicyGate | None = None,
        synthetic_only: bool = False,
        asset_pack_validation: dict[str, Any] | None = None,
    ) -> None:
        self.registry = registry or MappingAssetRegistry.empty()
        self.gate = gate or SemanticPolicyGate()
        self.extractor = MedicationIdentifierExtractor()
        self.synthetic_only = synthetic_only
        self.asset_pack_validation = asset_pack_validation
        self._maps_loaded = False
        self._drug_name_to_rxcui: dict[str, str] = {}
        self._ndc_to_rxcui: dict[str, str] = {}
        self._rxcui_to_atc: dict[str, list[dict[str, str]]] = {}
        self._one_to_many_audit: list[dict[str, Any]] = []

    @property
    def one_to_many_audit(self) -> list[dict[str, Any]]:
        return list(self._one_to_many_audit)

    def _load_maps(self) -> None:
        if self._maps_loaded:
            return
        self._maps_loaded = True
        drug_asset = self.registry.get("curated_drug_name_to_rxcui")
        if drug_asset and Path(drug_asset.path).exists():
            for row in _read_rows(Path(drug_asset.path)):
                review_status = str(row.get("review_status") or "").strip()
                method = str(row.get("mapping_method") or "").strip()
                confidence = str(row.get("confidence") or "").strip()
                if review_status != ELIGIBLE_REVIEW_STATUS or method not in ALLOWED_DRUG_NAME_MAPPING_METHODS or confidence not in ALLOWED_DRUG_NAME_CONFIDENCE:
                    continue
                key = str(row.get("normalized_code") or row.get("normalized_drug_name") or row.get("drug_name") or row.get("name") or "").strip().upper()
                rxcui = str(row.get("rxnorm_rxcui") or row.get("rxcui") or row.get("rx_cui") or "").strip()
                if key and rxcui:
                    self._drug_name_to_rxcui[key] = rxcui
        ndc_asset = self.registry.get("ndc_to_rxcui")
        if ndc_asset and Path(ndc_asset.path).exists():
            for row in _read_rows(Path(ndc_asset.path)):
                key = str(row.get("normalized_code") or row.get("ndc") or row.get("ndc_code") or "").strip()
                rxcui = str(row.get("rxnorm_rxcui") or row.get("rxcui") or row.get("rx_cui") or "").strip()
                if key and rxcui:
                    self._ndc_to_rxcui[key] = rxcui
        atc_asset = self.registry.get("rxcui_to_atc")
        if atc_asset and Path(atc_asset.path).exists():
            for row in _read_rows(Path(atc_asset.path)):
                rxcui = str(row.get("rxnorm_rxcui") or row.get("rxcui") or row.get("rx_cui") or "").strip()
                code = str(row.get("concept_code") or row.get("atc_code") or "").strip()
                system = str(row.get("concept_system") or "ATC").strip()
                if not rxcui or not code:
                    continue
                if system != "ATC":
                    continue
                level = str(row.get("concept_level") or row.get("atc_level") or "").strip()
                selection_policy = str(row.get("selection_policy") or "").strip()
                if level not in ALLOWED_ATC_LEVELS or selection_policy not in ALLOWED_ONE_TO_MANY_SELECTION_POLICIES:
                    continue
                entry = {
                    "rxnorm_rxcui": rxcui,
                    "concept_system": system,
                    "concept_code": code,
                    "concept_name": str(row.get("concept_name") or row.get("atc_name") or ""),
                    "concept_level": level,
                    "mapping_asset_name": "rxcui_to_atc",
                    "mapping_asset_version": atc_asset.version,
                    "mapping_asset_sha256": atc_asset.sha256,
                    "selection_policy": selection_policy,
                }
                self._rxcui_to_atc.setdefault(rxcui, []).append(entry)
            for rxcui, entries in self._rxcui_to_atc.items():
                if len(entries) > 1:
                    self._one_to_many_audit.append(
                        {
                            "rxnorm_rxcui": rxcui,
                            "candidate_count": len(entries),
                            "deterministic_policy": "sort_by_concept_level_code_name_choose_first",
                            "candidate_codes": [entry["concept_code"] for entry in sorted(entries, key=self._atc_sort_key)],
                        }
                    )

    @staticmethod
    def _atc_sort_key(entry: dict[str, str]) -> tuple[str, str, str]:
        return (entry.get("concept_level") or "", entry.get("concept_code") or "", entry.get("concept_name") or "")

    def _unmapped(self, event: FrozenClinicalEvent, identifier: MedicationIdentifier | None, reason: str) -> UnmappedMedication:
        return UnmappedMedication(
            landmark_id=event.landmark_id,
            source_event_id=event.source_event_id,
            source_event_table=event.source_event_table,
            original_code=identifier.original_code if identifier else None,
            original_code_system=identifier.original_code_system if identifier else "UNKNOWN_SOURCE_CODE",
            normalized_code=identifier.normalized_code if identifier else None,
            unmapped_reason=reason,
            split=event.split,
        )

    def _rxcui_for_identifier(self, identifier: MedicationIdentifier) -> tuple[str | None, str]:
        self._load_maps()
        if identifier.original_code_system == "RxCUI":
            return identifier.rxnorm_rxcui or identifier.normalized_code, "rxcui_direct"
        if identifier.original_code_system == "NDC":
            rxcui = self._ndc_to_rxcui.get(str(identifier.normalized_code or ""))
            return rxcui, "ndc_to_rxcui_asset_missing_or_unmapped" if not rxcui else "ndc_to_rxcui"
        if identifier.original_code_system == "DRUG_NAME":
            rxcui = self._drug_name_to_rxcui.get(str(identifier.normalized_code or "").upper())
            return rxcui, "drug_name_mapping_asset_missing" if not self._drug_name_to_rxcui else ("drug_name_unmapped" if not rxcui else "drug_name_to_rxcui")
        if identifier.original_code_system == "GSN":
            return None, "gsn_mapping_asset_missing_or_unlicensed"
        return None, "unknown_identifier"

    def resolve_event(self, event: FrozenClinicalEvent, mode: SemanticMode = "audit_only") -> ResolutionResult:
        if mode == "off":
            return ResolutionResult(event=event, mode=mode, model_facing_allowed=False)
        event_decision = self.gate.allow_event(event)
        identifier = self.extractor.extract(event.event_payload_json)
        policy_decisions = [event_decision]
        if not event_decision.allowed:
            return ResolutionResult(
                event=event,
                mode=mode,
                identifier=identifier,
                unmapped=[self._unmapped(event, identifier, event_decision.reason)],
                policy_decisions=policy_decisions,
                model_facing_allowed=False,
            )
        if mode == "audit_only":
            rxcui, reason = self._rxcui_for_identifier(identifier)
            mapping_audit: list[dict[str, Any]] = []
            if rxcui:
                self._load_maps()
                candidates = sorted(self._rxcui_to_atc.get(rxcui, []), key=self._atc_sort_key)
                mapping_audit.append(
                    {
                        "audit_only_mapping_potential": True,
                        "rxnorm_rxcui": rxcui,
                        "rxcui_mapping_method": reason,
                        "mapped_to_atc": bool(candidates),
                        "atc_candidate_count": len(candidates),
                        "selected_atc_code": candidates[0]["concept_code"] if candidates else None,
                        "selected_atc_level": candidates[0].get("concept_level") if candidates else None,
                    }
                )
                reason = "audit_only_no_model_facing_emission" if candidates else "rxcui_to_atc_unmapped"
            if identifier.original_code_system == "DRUG_NAME" and reason == "drug_name_mapping_asset_missing":
                reason = "drug_name_mapping_asset_missing"
            elif identifier.original_code_system in {"RxCUI", "NDC"}:
                reason = "audit_only_no_model_facing_emission"
            return ResolutionResult(
                event=event,
                mode=mode,
                identifier=identifier,
                unmapped=[self._unmapped(event, identifier, reason)],
                policy_decisions=policy_decisions,
                mapping_audit=mapping_audit,
                model_facing_allowed=False,
            )
        if mode != "model_facing":
            raise ValueError(f"unsupported semantic mode: {mode}")

        rxcui, rxcui_reason = self._rxcui_for_identifier(identifier)
        required_roles: list[str] = list(REQUIRED_MODEL_FACING_ASSETS)
        if identifier.original_code_system == "NDC":
            required_roles.append("ndc_to_rxcui")
        if identifier.original_code_system == "DRUG_NAME":
            required_roles.append("curated_drug_name_to_rxcui")
        validation = self.registry.validate(required_roles)
        asset_pack_validation = self.asset_pack_validation
        model_facing_readiness = bool(asset_pack_validation.get("model_facing_readiness")) if asset_pack_validation else False
        model_facing_emission_allowed = bool(asset_pack_validation.get("model_facing_emission_allowed")) if asset_pack_validation else False
        if (
            not validation.all_passed
            or asset_pack_validation is None
            or not asset_pack_validation.get("all_passed")
            or not model_facing_readiness
            or not model_facing_emission_allowed
        ):
            validation_payload = validation.to_dict()
            unmapped_reason = "asset_license_gate_failed"
            if asset_pack_validation is None:
                validation_payload["asset_pack_validation_required"] = True
                validation_payload["asset_pack_validation_error"] = "model_facing requires validate_medication_asset_pack(...).all_passed"
            else:
                validation_payload["asset_pack_validation"] = asset_pack_validation
                validation_payload["model_facing_readiness_gate"] = model_facing_readiness
                validation_payload["model_facing_emission_allowed_gate"] = model_facing_emission_allowed
                if asset_pack_validation.get("all_passed") and (not model_facing_readiness or not model_facing_emission_allowed):
                    validation_payload["asset_pack_validation_error"] = (
                        "model_facing requires model_facing_readiness=true and "
                        "model_facing_emission_allowed=true from a separate model-facing PRD gate"
                    )
                    unmapped_reason = "model_facing_readiness_gate_failed"
            return ResolutionResult(
                event=event,
                mode=mode,
                identifier=identifier,
                unmapped=[self._unmapped(event, identifier, unmapped_reason)],
                policy_decisions=policy_decisions,
                mapping_audit=[validation_payload],
                model_facing_allowed=False,
            )
        if not rxcui:
            return ResolutionResult(
                event=event,
                mode=mode,
                identifier=identifier,
                unmapped=[self._unmapped(event, identifier, rxcui_reason)],
                policy_decisions=policy_decisions,
                model_facing_allowed=False,
            )
        self._load_maps()
        candidates = sorted(self._rxcui_to_atc.get(rxcui, []), key=self._atc_sort_key)
        if not candidates:
            return ResolutionResult(
                event=event,
                mode=mode,
                identifier=identifier,
                unmapped=[self._unmapped(event, identifier, "rxcui_to_atc_unmapped")],
                policy_decisions=policy_decisions,
                model_facing_allowed=False,
            )
        chosen = candidates[0]
        concept = SemanticConcept(
            landmark_id=event.landmark_id,
            source_event_id=event.source_event_id,
            source_event_table=event.source_event_table,
            original_code=identifier.original_code,
            original_code_system=identifier.original_code_system,
            normalized_code=identifier.normalized_code,
            rxnorm_rxcui=rxcui,
            concept_system="ATC",
            concept_code=chosen["concept_code"],
            concept_name=chosen.get("concept_name"),
            concept_level=chosen.get("concept_level") or "ATC_UNKNOWN",
            mapping_asset_name=chosen["mapping_asset_name"],
            mapping_asset_version=chosen["mapping_asset_version"],
            mapping_asset_sha256=chosen["mapping_asset_sha256"],
            source_provenance_hash=str(event.source_provenance_hash or ""),
            concept_provenance_hash=_sha256_text(
                "|".join(
                    [
                        str(event.source_provenance_hash or ""),
                        str(identifier.normalized_code or ""),
                        rxcui,
                        chosen["concept_code"],
                        chosen["mapping_asset_sha256"],
                    ]
                )
            ),
            mapping_status="mapped",
            medication_event_semantics="read_time_medication_atc_resolution",
            split=event.split,
            synthetic_only=self.synthetic_only,
        )
        concept_decision = self.gate.allow_model_facing_concept(event, concept)
        policy_decisions.append(concept_decision)
        if not concept_decision.allowed:
            return ResolutionResult(
                event=event,
                mode=mode,
                identifier=identifier,
                unmapped=[self._unmapped(event, identifier, concept_decision.reason)],
                policy_decisions=policy_decisions,
                model_facing_allowed=False,
            )
        mapping_audit: list[dict[str, Any]] = []
        if len(candidates) > 1:
            mapping_audit.append(
                {
                    "rxnorm_rxcui": rxcui,
                    "one_to_many_candidate_count": len(candidates),
                    "deterministic_policy": "sort_by_concept_level_code_name_choose_first",
                    "chosen_concept_code": chosen["concept_code"],
                    "candidate_codes": [candidate["concept_code"] for candidate in candidates],
                }
            )
        return ResolutionResult(
            event=event,
            mode=mode,
            identifier=identifier,
            concepts=[concept],
            policy_decisions=policy_decisions,
            mapping_audit=mapping_audit,
            model_facing_allowed=True,
        )
