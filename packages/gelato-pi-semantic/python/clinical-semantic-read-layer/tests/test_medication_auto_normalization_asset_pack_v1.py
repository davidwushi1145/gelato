from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from semantic_read_layer.assets.medication_auto_normalization import build_medication_auto_normalization_asset_pack_v1
from semantic_read_layer.models import FrozenClinicalEvent
from semantic_read_layer.normalization.medication_string_cleaner import normalize_medication_string, strip_medication_string
from semantic_read_layer.registry import MappingAssetRegistry
from semantic_read_layer.resolver import MedicationSemanticResolver

from tests.test_omop_athena_medication_asset_pack_v1 import make_frozen_inputs, make_full_preflight_inputs, read_rows, write_parquet, write_tsv


def make_full_rxnorm_athena_pack(root: Path) -> None:
    vocab_fields = ["vocabulary_id", "vocabulary_name", "vocabulary_reference", "vocabulary_version", "vocabulary_concept_id"]
    write_tsv(
        root / "VOCABULARY.csv",
        [
            {"vocabulary_id": "ATC", "vocabulary_name": "ATC", "vocabulary_reference": "fixture", "vocabulary_version": "ATC test", "vocabulary_concept_id": "1"},
            {"vocabulary_id": "NDC", "vocabulary_name": "NDC", "vocabulary_reference": "fixture", "vocabulary_version": "NDC test", "vocabulary_concept_id": "2"},
            {"vocabulary_id": "RxNorm", "vocabulary_name": "RxNorm", "vocabulary_reference": "fixture", "vocabulary_version": "RxNorm test", "vocabulary_concept_id": "3"},
            {
                "vocabulary_id": "RxNorm Extension",
                "vocabulary_name": "RxNorm Extension",
                "vocabulary_reference": "fixture",
                "vocabulary_version": "RxNorm Extension test",
                "vocabulary_concept_id": "4",
            },
        ],
        vocab_fields,
    )
    concept_fields = [
        "concept_id",
        "concept_name",
        "domain_id",
        "vocabulary_id",
        "concept_class_id",
        "standard_concept",
        "concept_code",
        "valid_start_date",
        "valid_end_date",
        "invalid_reason",
    ]
    write_tsv(
        root / "CONCEPT.csv",
        [
            {
                "concept_id": "100",
                "concept_name": "Aspirin 81 MG Oral Tablet",
                "domain_id": "Drug",
                "vocabulary_id": "RxNorm",
                "concept_class_id": "Clinical Drug",
                "standard_concept": "S",
                "concept_code": "12345",
                "valid_start_date": "20200101",
                "valid_end_date": "20991231",
            },
            {
                "concept_id": "101",
                "concept_name": "Acetaminophen 500 MG Oral Tablet",
                "domain_id": "Drug",
                "vocabulary_id": "RxNorm Extension",
                "concept_class_id": "Clinical Drug",
                "standard_concept": "S",
                "concept_code": "RXE101",
                "valid_start_date": "20200101",
                "valid_end_date": "20991231",
            },
            {
                "concept_id": "200",
                "concept_name": "Aspirin NDC Package",
                "domain_id": "Drug",
                "vocabulary_id": "NDC",
                "concept_class_id": "11-digit NDC",
                "standard_concept": "",
                "concept_code": "00000000001",
                "valid_start_date": "20200101",
                "valid_end_date": "20991231",
            },
            {
                "concept_id": "300",
                "concept_name": "ATC L3 Analgesic Fixture",
                "domain_id": "Drug",
                "vocabulary_id": "ATC",
                "concept_class_id": "ATC 3rd",
                "standard_concept": "C",
                "concept_code": "N02B",
                "valid_start_date": "20200101",
                "valid_end_date": "20991231",
            },
            {
                "concept_id": "400",
                "concept_name": "ATC L4 Aspirin Fixture",
                "domain_id": "Drug",
                "vocabulary_id": "ATC",
                "concept_class_id": "ATC 4th",
                "standard_concept": "C",
                "concept_code": "N02BA",
                "valid_start_date": "20200101",
                "valid_end_date": "20991231",
            },
        ],
        concept_fields,
    )
    write_tsv(
        root / "CONCEPT_RELATIONSHIP.csv",
        [{"concept_id_1": "200", "concept_id_2": "100", "relationship_id": "Maps to", "valid_start_date": "20200101", "valid_end_date": "20991231", "invalid_reason": ""}],
        ["concept_id_1", "concept_id_2", "relationship_id", "valid_start_date", "valid_end_date", "invalid_reason"],
    )
    write_tsv(
        root / "CONCEPT_ANCESTOR.csv",
        [
            {"ancestor_concept_id": "300", "descendant_concept_id": "100", "min_levels_of_separation": "1", "max_levels_of_separation": "1"},
            {"ancestor_concept_id": "400", "descendant_concept_id": "100", "min_levels_of_separation": "1", "max_levels_of_separation": "1"},
            {"ancestor_concept_id": "300", "descendant_concept_id": "101", "min_levels_of_separation": "1", "max_levels_of_separation": "1"},
        ],
        ["ancestor_concept_id", "descendant_concept_id", "min_levels_of_separation", "max_levels_of_separation"],
    )
    write_tsv(
        root / "CONCEPT_SYNONYM.csv",
        [
            {"concept_id": "100", "concept_synonym_name": "Aspirin", "language_concept_id": "4180186"},
            {"concept_id": "101", "concept_synonym_name": "Acetaminophen", "language_concept_id": "4180186"},
        ],
        ["concept_id", "concept_synonym_name", "language_concept_id"],
    )
    write_tsv(root / "RELATIONSHIP.csv", [], ["relationship_id", "relationship_name", "is_hierarchical", "defines_ancestry", "reverse_relationship_id", "relationship_concept_id"])
    write_tsv(root / "CONCEPT_CLASS.csv", [], ["concept_class_id", "concept_class_name", "concept_class_concept_id"])
    write_tsv(root / "DOMAIN.csv", [], ["domain_id", "domain_name", "domain_concept_id"])
    write_tsv(root / "DRUG_STRENGTH.csv", [], ["drug_concept_id"])


def write_mrconso(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    rows = [
        ["C1", "ENG", "P", "L1", "PF", "S1", "Y", "A1", "", "", "", "RXNORM", "SCD", "12345", "Aspirin 81 MG Oral Tablet", "0", "N", "", ""],
        ["C2", "ENG", "P", "L2", "PF", "S2", "Y", "A2", "", "", "", "RXNORM", "IN", "12345", "Aspirin", "0", "N", "", ""],
        ["C3", "ENG", "P", "L3", "PF", "S3", "Y", "A3", "", "", "", "RXNORM", "SCD", "99999", "Suppressed Drug", "0", "Y", "", ""],
    ]
    path.write_text("".join("|".join(row) + "\n" for row in rows))


def make_auto_norm_inventory(path: Path) -> None:
    write_parquet(
        path,
        [
            {"normalized_drug_name": "ASPIRIN", "raw_drug_name_examples": "Aspirin", "event_count": 10, "landmark_count": 3, "subject_count": 2},
            {
                "normalized_drug_name": "ASPIRIN 81 MG ORAL TABLET",
                "raw_drug_name_examples": "Aspirin 81 MG Oral Tablet",
                "event_count": 4,
                "landmark_count": 2,
                "subject_count": 1,
            },
            {"normalized_drug_name": "UNKNOWN", "raw_drug_name_examples": "Unknown", "event_count": 2, "landmark_count": 1, "subject_count": 1},
        ],
        [
            ("normalized_drug_name", "VARCHAR"),
            ("raw_drug_name_examples", "VARCHAR"),
            ("event_count", "BIGINT"),
            ("landmark_count", "BIGINT"),
            ("subject_count", "BIGINT"),
        ],
    )


def test_string_cleaner_is_deterministic_and_candidate_only():
    assert normalize_medication_string(" Acetaminophen 500mg Oral Tablet ") == "ACETAMINOPHEN 500MG ORAL TABLET"
    assert strip_medication_string("Acetaminophen 500mg Oral Tablet") == "ACETAMINOPHEN"
    assert strip_medication_string("Drug 5 MG/ML Solution") == "DRUG"
    assert strip_medication_string("Drug 10 MCG/ML Injection") == "DRUG"
    assert strip_medication_string("Insulin 100 Units/ML Solution") == "INSULIN"
    assert strip_medication_string("Insulin 1 Unit/ML Solution") == "INSULIN"
    assert strip_medication_string("Vancomycin HCl IV") == "VANCOMYCIN HYDROCHLORIDE"
    assert strip_medication_string("Insulin Regular Human Sliding Scale") == "INSULIN REGULAR HUMAN"


def test_auto_normalization_asset_pack_builds_audit_only_outputs_and_resolver_fixture(tmp_path: Path):
    athena = tmp_path / "athena_unzip"
    mrconso = tmp_path / "MRCONSO.RRF"
    semantic_root = tmp_path / "semantic"
    output_dir = semantic_root / "runtime" / "assets" / "medication_auto_normalization_asset_pack_v1"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    sample = semantic_root / "pilot_samples" / "medication_atc_sample1000_v1" / "frozen_medication_events_sample1000.parquet"
    top5_root = tmp_path / "top5"
    make_full_rxnorm_athena_pack(athena)
    write_mrconso(mrconso)
    make_auto_norm_inventory(inventory)
    sample, manifest, selection = make_frozen_inputs(top5_root, sample)
    make_full_preflight_inputs(top5_root, drug_name="Aspirin")

    result = build_medication_auto_normalization_asset_pack_v1(
        athena_root=athena,
        mrconso_path=mrconso,
        semantic_root=semantic_root,
        drug_name_inventory=inventory,
        output_dir=output_dir,
        atc_levels="L3,L4",
        sample1000_parquet=sample,
        sample1000_manifest=manifest,
        sample1000_selection_audit=selection,
        top5_root=top5_root,
    )

    assert result["mode"] == "audit_only"
    assert result["model_facing_emission_allowed"] is False
    assert result["asset_validation"]["rxnorm_present"] is True
    assert result["asset_validation"]["asset_license_gate"] is True
    assert not (semantic_root / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()

    expected = [
        output_dir / "derived" / "umls_rxnorm_term_index.parquet",
        output_dir / "derived" / "athena_rxnorm_concept_index.parquet",
        output_dir / "derived" / "athena_rxnorm_synonym_index.parquet",
        output_dir / "derived" / "omop_standard_drug_to_atc_bridge_v3.parquet",
        output_dir / "derived" / "mimic_drug_name_to_rxnorm_candidates_v1.parquet",
        output_dir / "derived" / "auto_accepted_drug_name_to_standard_drug_v1.parquet",
        output_dir / "derived" / "blocked_ambiguous_drug_name_mappings_v1.parquet",
        output_dir / "derived" / "blocked_unmapped_drug_names_v1.parquet",
        output_dir / "derived" / "drug_name_to_atc_candidates_v1.parquet",
        output_dir / "audits" / "umls_mrconso_rxnorm_inventory_v1.json",
        output_dir / "audits" / "athena_full_rxnorm_vocab_inventory_v3.json",
        output_dir / "audits" / "candidate_generation_summary.json",
        output_dir / "audits" / "auto_acceptance_summary.json",
    ]
    assert all(path.exists() for path in expected)

    candidates = read_rows(output_dir / "derived" / "mimic_drug_name_to_rxnorm_candidates_v1.parquet")
    aspirin = [row for row in candidates if row["normalized_drug_name"] == "ASPIRIN"]
    assert any(row["candidate_status"] == "auto_eligible" and row["rxnorm_rxcui"] == "12345" for row in aspirin)
    assert any(row["normalized_drug_name"] == "UNKNOWN" and row["candidate_status"] == "unmapped" for row in candidates)

    sample_audit = json.loads((semantic_root / "audits" / "read_layer_medication_resolution_audit_sample1000_auto_norm_v1.json").read_text())
    assert sample_audit["model_facing_emission_allowed"] is False
    preflight = json.loads((semantic_root / "audits" / "medication_payload_coverage_preflight_auto_norm_v1.json").read_text())
    assert preflight["raw_mimic_rows_read"] is False
    assert preflight["raw_athena_cancer_read"] is False
    assert preflight["counts"]["mapped_to_atc_count"] == 1
    assert preflight["model_facing_emission_allowed"] is False

    registry = MappingAssetRegistry.from_path(output_dir / "asset_registry.json")
    resolver = MedicationSemanticResolver(registry=registry, asset_pack_validation=result["asset_validation"])
    event = FrozenClinicalEvent(
        landmark_id="L1",
        subject_id=1,
        hadm_id=11,
        stay_id=None,
        split="train",
        benchmark_cancer_type="lung",
        source_event_id="prescriptions:1",
        source_event_table="prescriptions",
        source_event_time="2150-01-01 01:00:00",
        event_available_time="2150-01-01 01:00:00",
        landmark_time="2150-01-01 02:00:00",
        included_in_prompt=True,
        event_payload_json='{"drug":"Aspirin"}',
        source_provenance_hash="prov-1",
    )
    audit_result = resolver.resolve_event(event, mode="audit_only")
    assert audit_result.model_facing_allowed is False
    assert audit_result.mapping_audit and audit_result.mapping_audit[0]["mapped_to_atc"] is True
    assert audit_result.concepts == []
    model_result = resolver.resolve_event(event, mode="model_facing")
    assert model_result.model_facing_allowed is False
    assert model_result.unmapped[0].unmapped_reason == "model_facing_readiness_gate_failed"
    assert model_result.mapping_audit[0]["model_facing_readiness_gate"] is False
    assert model_result.mapping_audit[0]["model_facing_emission_allowed_gate"] is False


def test_auto_normalization_cli_rejects_existing_model_facing_table(tmp_path: Path):
    athena = tmp_path / "athena_unzip"
    mrconso = tmp_path / "MRCONSO.RRF"
    semantic_root = tmp_path / "semantic"
    inventory = semantic_root / "audits" / "medication_drug_name_inventory_v1.parquet"
    output_dir = semantic_root / "runtime" / "assets" / "medication_auto_normalization_asset_pack_v1"
    make_full_rxnorm_athena_pack(athena)
    write_mrconso(mrconso)
    make_auto_norm_inventory(inventory)
    forbidden = semantic_root / "concept_tables" / "landmark_medication_atc_concepts.parquet"
    forbidden.parent.mkdir(parents=True)
    forbidden.write_text("forbidden")

    cmd = [
        sys.executable,
        "scripts/build_medication_auto_normalization_asset_pack_v1.py",
        "--athena-root",
        str(athena),
        "--mrconso-rrf",
        str(mrconso),
        "--semantic-root",
        str(semantic_root),
        "--drug-name-inventory",
        str(inventory),
        "--output-dir",
        str(output_dir),
        "--fail-on-model-facing-emission",
    ]
    completed = subprocess.run(cmd, cwd=Path.cwd(), text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert completed.returncode != 0
    assert "model-facing ATC feature table exists" in completed.stderr
