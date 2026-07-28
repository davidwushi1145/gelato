import csv
import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "build_benchmark_top5_semantic_concepts_v1.py"
SPEC = importlib.util.spec_from_file_location("build_benchmark_top5_semantic_concepts_v1", SCRIPT)
assert SPEC and SPEC.loader
builder = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(builder)

normalize_icd_code = builder.normalize_icd_code
normalize_ndc = builder.normalize_ndc
stable_slug = builder.stable_slug


def require_duckdb():
    return pytest.importorskip("duckdb")


def write_typed_parquet(conn, rows, path: Path, schema):
    path.parent.mkdir(parents=True, exist_ok=True)
    table = f"tmp_{abs(hash(str(path))) % 10_000_000}"
    cols = ", ".join(f"{name} {typ}" for name, typ in schema)
    conn.execute(f"CREATE TABLE {table} ({cols})")
    placeholders = ", ".join(["?"] * len(schema))
    conn.executemany(f"INSERT INTO {table} VALUES ({placeholders})", [[row.get(name) for name, _ in schema] for row in rows])
    dest = str(path).replace("'", "''")
    conn.execute(f"COPY {table} TO '{dest}' (FORMAT PARQUET)")
    conn.execute(f"DROP TABLE {table}")


def write_csv(path: Path, rows, fields):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)


def read_json(path: Path):
    return json.loads(path.read_text())


def make_fixture(tmp_path: Path, *, include_billing_prompt=False, include_late_prompt=False):
    duckdb = require_duckdb()
    conn = duckdb.connect(database=":memory:")
    top5 = tmp_path / "top5"
    derived = tmp_path / "derived"
    hosp = tmp_path / "hosp"
    top5.mkdir()
    derived.mkdir()
    hosp.mkdir()

    landmark_schema = [
        ("landmark_id", "VARCHAR"),
        ("subject_id", "VARCHAR"),
        ("hadm_id", "VARCHAR"),
        ("temporal_split", "VARCHAR"),
        ("landmark_time", "TIMESTAMP"),
        ("benchmark_cancer_type", "VARCHAR"),
    ]
    event_schema = [
        ("landmark_id", "VARCHAR"),
        ("event_source_table", "VARCHAR"),
        ("event_id", "VARCHAR"),
        ("subject_id", "VARCHAR"),
        ("hadm_id", "VARCHAR"),
        ("stay_id", "VARCHAR"),
        ("event_available_time", "TIMESTAMP"),
        ("event_original_time_column", "VARCHAR"),
        ("source_time_quality", "VARCHAR"),
        ("event_payload_json", "VARCHAR"),
        ("included_in_prompt", "BOOLEAN"),
        ("source_rank", "INTEGER"),
        ("provenance_hash", "VARCHAR"),
    ]
    landmarks = {
        "train": [
            {
                "landmark_id": "L1",
                "subject_id": "1",
                "hadm_id": "11",
                "temporal_split": "train",
                "landmark_time": "2150-01-01 10:00:00",
                "benchmark_cancer_type": "lung",
            }
        ],
        "validation": [
            {
                "landmark_id": "L2",
                "subject_id": "2",
                "hadm_id": "22",
                "temporal_split": "validation",
                "landmark_time": "2150-01-02 10:00:00",
                "benchmark_cancer_type": "breast",
            }
        ],
        "test": [
            {
                "landmark_id": "L3",
                "subject_id": "3",
                "hadm_id": "33",
                "temporal_split": "test",
                "landmark_time": "2150-01-03 10:00:00",
                "benchmark_cancer_type": "prostate",
            }
        ],
    }
    events = {
        "train": [
            {
                "landmark_id": "L1",
                "event_source_table": "prescriptions",
                "event_id": "rx-L1",
                "subject_id": "1",
                "hadm_id": "11",
                "stay_id": None,
                "event_available_time": "2150-01-01 09:00:00",
                "event_original_time_column": "starttime",
                "source_time_quality": "fixture",
                "event_payload_json": '{"ndc":"0002-8215-01"}',
                "included_in_prompt": True,
                "source_rank": 1,
                "provenance_hash": "ph-rx-L1",
            },
            {
                "landmark_id": "L1",
                "event_source_table": "labevents",
                "event_id": "lab-L1",
                "subject_id": "1",
                "hadm_id": "11",
                "stay_id": None,
                "event_available_time": "2150-01-01 08:00:00",
                "event_original_time_column": "charttime",
                "source_time_quality": "fixture",
                "event_payload_json": '{"itemid":"50912"}',
                "included_in_prompt": True,
                "source_rank": 2,
                "provenance_hash": "ph-lab-L1",
            },
        ],
        "validation": [
            {
                "landmark_id": "L2",
                "event_source_table": "transfers",
                "event_id": "tr-L2",
                "subject_id": "2",
                "hadm_id": "22",
                "stay_id": None,
                "event_available_time": "2150-01-02 09:30:00",
                "event_original_time_column": "intime",
                "source_time_quality": "fixture",
                "event_payload_json": '{"careunit":"Medicine"}',
                "included_in_prompt": True,
                "source_rank": 1,
                "provenance_hash": "ph-tr-L2",
            }
        ],
        "test": [
            {
                "landmark_id": "L3",
                "event_source_table": "microbiologyevents",
                "event_id": "micro-L3",
                "subject_id": "3",
                "hadm_id": "33",
                "stay_id": None,
                "event_available_time": "2150-01-03 09:00:00",
                "event_original_time_column": "charttime",
                "source_time_quality": "fixture",
                "event_payload_json": '{"spec_type_desc":"Blood"}',
                "included_in_prompt": False,
                "source_rank": 1,
                "provenance_hash": "ph-micro-L3",
            }
        ],
    }
    if include_billing_prompt:
        events["train"].append(
            {
                "landmark_id": "L1",
                "event_source_table": "diagnoses_icd",
                "event_id": "dx-L1",
                "subject_id": "1",
                "hadm_id": "11",
                "stay_id": None,
                "event_available_time": "2150-01-01 09:30:00",
                "event_original_time_column": "discharge",
                "source_time_quality": "fixture",
                "event_payload_json": '{"icd_code":"C3490"}',
                "included_in_prompt": True,
                "source_rank": 3,
                "provenance_hash": "ph-dx-L1",
            }
        )
    if include_late_prompt:
        events["validation"].append(
            {
                "landmark_id": "L2",
                "event_source_table": "pharmacy",
                "event_id": "late-L2",
                "subject_id": "2",
                "hadm_id": "22",
                "stay_id": None,
                "event_available_time": "2150-01-02 11:00:00",
                "event_original_time_column": "starttime",
                "source_time_quality": "fixture",
                "event_payload_json": "{}",
                "included_in_prompt": True,
                "source_rank": 2,
                "provenance_hash": "ph-late-L2",
            }
        )

    for split in ("train", "validation", "test"):
        write_typed_parquet(conn, landmarks[split], top5 / "top5_landmarks.parquet" / f"{split}.parquet", landmark_schema)
        write_typed_parquet(conn, events[split], top5 / "benchmark_input_events_top5.parquet" / f"{split}.parquet", event_schema)
    (top5 / "top5_cancer_types_manifest.json").write_text(json.dumps({"schema_version": "benchmark_top5_cancer_types_v1", "all_passed": True}) + "\n")
    (derived / "top5_derived_splits_manifest.json").write_text(
        json.dumps(
            {
                "schema_version": "benchmark_top5_derived_splits_v1",
                "all_passed": True,
                "input_roots": {"top5_root": str(top5)},
                "cli_args": {"top5_root": str(top5)},
            }
        )
        + "\n"
    )
    write_csv(hosp / "d_labitems.csv.gz", [{"itemid": "50912", "label": "Creatinine", "fluid": "Blood", "category": "Chemistry"}], ["itemid", "label", "fluid", "category"])
    write_csv(hosp / "diagnoses_icd.csv.gz", [{"subject_id": "1", "hadm_id": "11", "seq_num": "1", "icd_code": "C3490", "icd_version": "10"}], ["subject_id", "hadm_id", "seq_num", "icd_code", "icd_version"])
    write_csv(hosp / "procedures_icd.csv.gz", [{"subject_id": "1", "hadm_id": "11", "seq_num": "1", "chartdate": "2150-01-01", "icd_code": "0WQF0ZZ", "icd_version": "10"}], ["subject_id", "hadm_id", "seq_num", "chartdate", "icd_code", "icd_version"])
    write_csv(hosp / "microbiologyevents.csv.gz", [{"subject_id": "3", "hadm_id": "33", "microevent_id": "1", "spec_type_desc": "Blood"}], ["subject_id", "hadm_id", "microevent_id", "spec_type_desc"])
    return top5, derived, hosp


def make_sample_fixture(tmp_path: Path):
    top5, derived, hosp = make_fixture(tmp_path)
    duckdb = require_duckdb()
    conn = duckdb.connect(database=":memory:")
    shutil_targets = [
        top5 / "top5_landmarks.parquet",
        top5 / "benchmark_input_events_top5.parquet",
    ]
    for target in shutil_targets:
        for child in target.glob("*.parquet"):
            child.unlink()

    landmark_schema = [
        ("landmark_id", "VARCHAR"),
        ("subject_id", "VARCHAR"),
        ("hadm_id", "VARCHAR"),
        ("temporal_split", "VARCHAR"),
        ("landmark_time", "TIMESTAMP"),
        ("benchmark_cancer_type", "VARCHAR"),
    ]
    event_schema = [
        ("landmark_id", "VARCHAR"),
        ("event_source_table", "VARCHAR"),
        ("event_id", "VARCHAR"),
        ("subject_id", "VARCHAR"),
        ("hadm_id", "VARCHAR"),
        ("stay_id", "VARCHAR"),
        ("event_available_time", "TIMESTAMP"),
        ("event_original_time_column", "VARCHAR"),
        ("source_time_quality", "VARCHAR"),
        ("event_payload_json", "VARCHAR"),
        ("included_in_prompt", "BOOLEAN"),
        ("source_rank", "INTEGER"),
        ("provenance_hash", "VARCHAR"),
    ]
    split_landmarks = {"train": 4, "validation": 2, "test": 2}
    cancers = ["lung", "breast", "prostate", "colorectal", "pancreatic"]
    payloads = [
        '{"rxcui":"1049630","starttime":"2150-02-01 08:30:00"}',
        '{"ndc":"0002-8215-01"}',
        '{"gsn":"12345"}',
        '{"drug":"HydrALAZINE","route":"PO"}',
        '{"medication":"Vancomycin","route":"IV"}',
        '{}',
    ]
    landmarks_by_split = {split: [] for split in split_landmarks}
    events_by_split = {split: [] for split in split_landmarks}
    ordinal = 0
    for split, count in split_landmarks.items():
        for idx in range(count):
            ordinal += 1
            landmark_id = f"{split}-L{idx}"
            subject_id = str(1000 + ordinal)
            hadm_id = str(2000 + ordinal)
            landmark_time = f"2150-02-{idx + 1:02d} 12:00:00"
            cancer = cancers[(ordinal - 1) % len(cancers)]
            landmarks_by_split[split].append(
                {
                    "landmark_id": landmark_id,
                    "subject_id": subject_id,
                    "hadm_id": hadm_id,
                    "temporal_split": split,
                    "landmark_time": landmark_time,
                    "benchmark_cancer_type": cancer,
                }
            )
            rank = 0
            for source in ("prescriptions", "pharmacy"):
                for j, payload in enumerate(payloads):
                    rank += 1
                    events_by_split[split].append(
                        {
                            "landmark_id": landmark_id,
                            "event_source_table": source,
                            "event_id": f"{source}-{landmark_id}-{j}",
                            "subject_id": subject_id,
                            "hadm_id": hadm_id,
                            "stay_id": str(3000 + ordinal),
                            "event_available_time": f"2150-02-{idx + 1:02d} 09:{j:02d}:00",
                            "event_original_time_column": "starttime",
                            "source_time_quality": "fixture",
                            "event_payload_json": payload,
                            "included_in_prompt": True,
                            "source_rank": rank,
                            "provenance_hash": f"prov-{source}-{landmark_id}-{j}",
                        }
                    )
            # These rows must be excluded from the pilot sample.
            events_by_split[split].extend(
                [
                    {
                        "landmark_id": landmark_id,
                        "event_source_table": "labevents",
                        "event_id": f"forbidden-lab-{landmark_id}",
                        "subject_id": subject_id,
                        "hadm_id": hadm_id,
                        "stay_id": str(3000 + ordinal),
                        "event_available_time": f"2150-02-{idx + 1:02d} 08:00:00",
                        "event_original_time_column": "charttime",
                        "source_time_quality": "fixture",
                        "event_payload_json": '{"itemid":"50912"}',
                        "included_in_prompt": True,
                        "source_rank": 99,
                        "provenance_hash": f"prov-lab-{landmark_id}",
                    },
                    {
                        "landmark_id": landmark_id,
                        "event_source_table": "pharmacy",
                        "event_id": f"late-pharm-{landmark_id}",
                        "subject_id": subject_id,
                        "hadm_id": hadm_id,
                        "stay_id": str(3000 + ordinal),
                        "event_available_time": f"2150-02-{idx + 1:02d} 13:00:00",
                        "event_original_time_column": "starttime",
                        "source_time_quality": "fixture",
                        "event_payload_json": '{"drug":"Too Late"}',
                        "included_in_prompt": True,
                        "source_rank": 100,
                        "provenance_hash": f"prov-late-{landmark_id}",
                    },
                    {
                        "landmark_id": landmark_id,
                        "event_source_table": "prescriptions",
                        "event_id": f"hidden-rx-{landmark_id}",
                        "subject_id": subject_id,
                        "hadm_id": hadm_id,
                        "stay_id": str(3000 + ordinal),
                        "event_available_time": f"2150-02-{idx + 1:02d} 07:00:00",
                        "event_original_time_column": "starttime",
                        "source_time_quality": "fixture",
                        "event_payload_json": '{"drug":"Hidden"}',
                        "included_in_prompt": False,
                        "source_rank": 101,
                        "provenance_hash": f"prov-hidden-{landmark_id}",
                    },
                ]
            )
    for split in ("train", "validation", "test"):
        write_typed_parquet(conn, landmarks_by_split[split], top5 / "top5_landmarks.parquet" / f"{split}.parquet", landmark_schema)
        write_typed_parquet(conn, events_by_split[split], top5 / "benchmark_input_events_top5.parquet" / f"{split}.parquet", event_schema)
    write_csv(
        hosp / "prescriptions.csv.gz",
        [{"subject_id": "999", "hadm_id": "999", "drug": "RAW_ONLY_SHOULD_NOT_APPEAR", "ndc": "0002-8215-01"}],
        ["subject_id", "hadm_id", "drug", "ndc"],
    )
    return top5, derived, hosp


def run_builder(top5: Path, derived: Path, hosp: Path, output: Path, *extra):
    cmd = [
        sys.executable,
        str(SCRIPT),
        "--top5-root",
        str(top5),
        "--derived-splits-root",
        str(derived),
        "--mimic-hosp-root",
        str(hosp),
        "--output-dir",
        str(output),
        "--duckdb-temp-dir",
        str(output.parent / "duckdb_tmp"),
        "--threads",
        "1",
        *extra,
    ]
    return subprocess.run(cmd, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def run_sample_builder(top5: Path, derived: Path, hosp: Path, output: Path, *, sample_size=30, seed=20260527, sample_dir=None, extra=()):
    args = [
        "--report-only-no-external-assets",
        "--extract-medication-pilot-sample",
        "--pilot-sample-size",
        str(sample_size),
        "--pilot-sampling-seed",
        str(seed),
    ]
    if sample_dir is not None:
        args.extend(["--pilot-sample-output-dir", str(sample_dir)])
    args.extend(extra)
    return run_builder(top5, derived, hosp, output, *args)


def read_parquet_rows(path: Path):
    duckdb = require_duckdb()
    conn = duckdb.connect(database=":memory:")
    sql_path = str(path).replace("'", "''")
    rows = conn.execute(f"SELECT * FROM read_parquet('{sql_path}') ORDER BY sample_rank").fetchall()
    fields = [d[0] for d in conn.description]
    return [dict(zip(fields, row)) for row in rows]


def test_normalizers_preserve_clinical_code_semantics():
    assert normalize_icd_code(" 001.0 ") == "0010"
    assert normalize_icd_code("c34.90") == "C3490"
    assert normalize_ndc("0002-8215-01") == "00002821501"
    assert normalize_ndc("50242-040-62") == "50242004062"
    assert normalize_ndc("00000000000") == ""
    assert stable_slug("Medical ICU / Step-down") == "medical_icu_step_down"


def test_report_only_sidecar_emits_audits_without_model_facing_ccs_atc(tmp_path):
    top5, derived, hosp = make_fixture(tmp_path)
    output = tmp_path / "semantic"
    result = run_builder(top5, derived, hosp, output, "--report-only-no-external-assets", "--fail-on-audit")
    assert result.returncode == 0, result.stderr
    manifest = read_json(output / "semantic_concepts_manifest.json")
    assert manifest["all_passed"] is True
    hard = manifest["hard_gate_summary"]
    assert hard["report_only_mode_no_model_facing_ccs_atc_features"] is True
    assert hard["no_model_facing_billing_code_leakage"] is True
    assert hard["model_facing_rows_anchored_to_frozen_input_events"] is True
    assert hard["no_raw_absent_events_in_model_facing_tables"] is True
    assert hard["top5_manifest_schema_and_audit_passed"] is True
    assert hard["derived_manifest_schema_and_audit_passed"] is True
    assert manifest["model_facing_gate_evaluation"]["status"] == "not_applicable_report_only_no_model_facing_tables"
    assert manifest["input_manifest_checks"]["top5"]["schema_version_ok"] is True
    assert any(
        item["path"] == "concept_tables/report_only_domain_summary.csv" and item["artifact_kind"] == "audit_only"
        for item in manifest["artifact_catalog"]
    )
    assert (output / "audits" / "mapping_coverage_by_split.csv").exists()
    assert (output / "audits" / "leakage_audit_semantic_concepts.json").exists()
    assert (output / "concept_tables" / "concept_vocabulary_train_frozen.json").exists()
    assert not (output / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()
    assert not (output / "concept_tables" / "admission_diagnosis_ccs_concepts.parquet").exists()
    vocab = read_json(output / "concept_tables" / "concept_vocabulary_train_frozen.json")
    assert vocab["model_facing_vocabularies"] == {}


def test_missing_mapping_assets_fail_closed_without_report_only_mode(tmp_path):
    top5, derived, hosp = make_fixture(tmp_path)
    output = tmp_path / "semantic"
    result = run_builder(top5, derived, hosp, output)
    assert result.returncode != 0
    assert "External mapping assets are required" in result.stderr
    assert not (output / "semantic_concepts_manifest.json").exists()


@pytest.mark.parametrize(
    ("case", "expected_message"),
    [
        ("equal", "must not equal protected root"),
        ("inside", "must not be inside protected immutable root"),
        ("contains", "must not contain protected immutable root"),
    ],
)
def test_output_dir_must_not_touch_protected_roots(tmp_path, case, expected_message):
    top5, derived, hosp = make_fixture(tmp_path)
    if case == "equal":
        output = top5
    elif case == "inside":
        output = top5 / "semantic_child"
    else:
        output = tmp_path
    result = run_builder(top5, derived, hosp, output, "--report-only-no-external-assets")
    assert result.returncode != 0
    assert expected_message in result.stderr
    assert (top5 / "top5_cancer_types_manifest.json").exists()
    assert (derived / "top5_derived_splits_manifest.json").exists()


def test_upstream_manifest_schema_must_match(tmp_path):
    top5, derived, hosp = make_fixture(tmp_path)
    (top5 / "top5_cancer_types_manifest.json").write_text(
        json.dumps({"schema_version": "wrong_schema", "all_passed": True}) + "\n"
    )
    output = tmp_path / "semantic"
    result = run_builder(top5, derived, hosp, output, "--report-only-no-external-assets")
    assert result.returncode != 0
    assert "schema_version mismatch" in result.stderr
    assert not (output / "semantic_concepts_manifest.json").exists()


def test_upstream_manifest_must_have_passed_audit(tmp_path):
    top5, derived, hosp = make_fixture(tmp_path)
    (derived / "top5_derived_splits_manifest.json").write_text(
        json.dumps({"schema_version": "benchmark_top5_derived_splits_v1", "all_passed": False}) + "\n"
    )
    output = tmp_path / "semantic"
    result = run_builder(top5, derived, hosp, output, "--report-only-no-external-assets")
    assert result.returncode != 0
    assert "does not report all_passed=true" in result.stderr
    assert not (output / "semantic_concepts_manifest.json").exists()


def test_billing_code_prompt_visibility_fails_audit(tmp_path):
    top5, derived, hosp = make_fixture(tmp_path, include_billing_prompt=True)
    output = tmp_path / "semantic"
    result = run_builder(top5, derived, hosp, output, "--report-only-no-external-assets", "--fail-on-audit")
    assert result.returncode != 0
    manifest = read_json(output / "semantic_concepts_manifest.json")
    assert manifest["all_passed"] is False
    assert manifest["hard_gate_summary"]["no_model_facing_billing_code_leakage"] is False
    leakage = read_json(output / "audits" / "leakage_audit_semantic_concepts.json")
    assert leakage["billing_code_prompt_visible_rows"] == 1


def test_late_prompt_visible_event_fails_temporal_gate(tmp_path):
    top5, derived, hosp = make_fixture(tmp_path, include_late_prompt=True)
    output = tmp_path / "semantic"
    result = run_builder(top5, derived, hosp, output, "--report-only-no-external-assets", "--fail-on-audit")
    assert result.returncode != 0
    manifest = read_json(output / "semantic_concepts_manifest.json")
    assert manifest["hard_gate_summary"]["prompt_visible_events_temporally_valid"] is False
    leakage = read_json(output / "audits" / "leakage_audit_semantic_concepts.json")
    assert leakage["prompt_temporal_violation_rows"] == 1


def test_upstream_roots_unchanged_in_immutability_audit(tmp_path):
    top5, derived, hosp = make_fixture(tmp_path)
    output = tmp_path / "semantic"
    result = run_builder(top5, derived, hosp, output, "--report-only-no-external-assets", "--fail-on-audit")
    assert result.returncode == 0, result.stderr
    audit = read_json(output / "audits" / "immutability_audit_semantic_concepts.json")
    assert audit["top5_fingerprint_unchanged"] is True
    assert audit["derived_splits_fingerprint_unchanged"] is True
    assert audit["no_upstream_artifacts_modified"] is True


def test_medication_sample1000_outputs_are_frozen_prompt_visible_and_non_model_facing(tmp_path):
    top5, derived, hosp = make_sample_fixture(tmp_path)
    output = tmp_path / "semantic"
    sample_dir = output / "pilot_samples" / "medication_atc_sample1000_v1"
    result = run_sample_builder(top5, derived, hosp, output, sample_size=30, sample_dir=sample_dir)
    assert result.returncode == 0, result.stderr

    assert {path.name for path in sample_dir.iterdir() if path.is_file()} == set(builder.PILOT_SAMPLE_ARTIFACTS)
    assert not (output / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()
    assert not (sample_dir / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()

    rows = read_parquet_rows(sample_dir / "frozen_medication_events_sample1000.parquet")
    assert 0 < len(rows) <= 30
    assert {row["source_event_table"] for row in rows} <= {"prescriptions", "pharmacy"}
    assert all(row["included_in_prompt"] is True for row in rows)
    assert all(row["event_available_time"] <= row["landmark_time"] for row in rows)
    assert all(row["artifact_kind"] == "pilot_input_sample" for row in rows)
    assert all(row["model_facing_feature"] is False for row in rows)
    assert {row["source_event_time_policy"] for row in rows} >= {"alias_event_available_time", "frozen_payload_source_time"}
    assert all(not row["source_event_id"].startswith(("forbidden-lab", "late-pharm", "hidden-rx")) for row in rows)
    assert "RAW_ONLY_SHOULD_NOT_APPEAR" not in (sample_dir / "frozen_medication_events_sample1000_preview.csv").read_text()

    manifest = read_json(sample_dir / "sample1000_manifest.json")
    assert manifest["schema_version"] == "medication_atc_sample1000_v1"
    assert manifest["all_passed"] is True
    assert manifest["artifact_kind"] == "pilot_input_sample"
    assert manifest["model_facing_feature"] is False
    assert manifest["model_facing_emission_allowed"] is False
    assert manifest["no_model_facing_atc_table_emitted"] is True
    assert manifest["hard_gate_summary"]["source_allowlist_gate"] is True
    assert manifest["hard_gate_summary"]["prompt_visibility_gate"] is True
    assert manifest["hard_gate_summary"]["temporal_gate"] is True
    assert manifest["hard_gate_summary"]["immutability_gate"] is True
    assert all(item["model_facing_feature"] is False for item in manifest["artifact_catalog"])

    selection = read_json(sample_dir / "sample1000_selection_audit.json")
    assert selection["sampling_seed"] == 20260527
    assert selection["selection_algorithm_version"] == builder.SELECTION_ALGORITHM_VERSION
    assert selection["sample_size_requested"] == 30
    assert selection["sample_size_emitted"] == len(rows)
    assert selection["candidate_pool_count"] > selection["eligible_count_after_prompt_gate"] >= selection["eligible_count_after_temporal_gate"]
    assert selection["underfill_reason"] == "none"
    assert "target_quotas" in selection
    assert "actual_quotas" in selection
    assert "spillover_fill_count" in selection
    assert selection["eligible_after_hard_caps_count"] >= len(rows)
    assert selection["cap_violations"]["cap_violations"] == 0
    assert selection["cap_violations"]["max_events_per_landmark"] <= 5
    assert selection["cap_violations"]["max_events_per_subject"] <= 20
    assert selection["candidate_counts"]["temporal_ineligible_medication_rows"] > 0
    assert selection["candidate_counts"]["not_prompt_visible_medication_rows"] > 0
    assert selection["root_resolution"]["all_present_fields_match"] is True
    assert selection["sample_is_not_prevalence_estimate"] is True

    coverage = read_json(sample_dir / "sample1000_payload_coverage_preflight.json")
    assert coverage["model_facing_emission_allowed"] is False
    assert coverage["coverage_thresholds"] == {"min_mapping_eligible_count": 500, "min_mapping_eligible_rate": 0.5}
    assert set(coverage["identifier_coverage"]) == {
        "rxcui_present",
        "ndc_present",
        "drug_name_present",
        "gsn_present",
        "unknown_identifier",
    }


def test_medication_sample1000_is_deterministic_for_same_seed_and_changes_for_new_seed(tmp_path):
    top5, derived, hosp = make_sample_fixture(tmp_path)

    out_a = tmp_path / "semantic-a"
    out_b = tmp_path / "semantic-b"
    out_c = tmp_path / "semantic-c"
    result_a = run_sample_builder(top5, derived, hosp, out_a, sample_size=30, seed=20260527)
    result_b = run_sample_builder(top5, derived, hosp, out_b, sample_size=30, seed=20260527)
    result_c = run_sample_builder(top5, derived, hosp, out_c, sample_size=30, seed=20260528)
    assert result_a.returncode == 0, result_a.stderr
    assert result_b.returncode == 0, result_b.stderr
    assert result_c.returncode == 0, result_c.stderr

    def ordered_keys(output: Path):
        sample = output / "pilot_samples" / "medication_atc_sample1000_v1" / "frozen_medication_events_sample1000.parquet"
        return [
            (row["landmark_id"], row["source_event_table"], row["source_event_id"], row["source_provenance_hash"])
            for row in read_parquet_rows(sample)
        ]

    assert ordered_keys(out_a) == ordered_keys(out_b)
    assert ordered_keys(out_a) != ordered_keys(out_c)


@pytest.mark.parametrize(
    "manifest_payload",
    [
        {
            "schema_version": "benchmark_top5_derived_splits_v1",
            "all_passed": True,
            "input_roots": {"top5_root": "/wrong/top5"},
            "cli_args": {"top5_root": "/wrong/top5"},
        },
        {"schema_version": "benchmark_top5_derived_splits_v1", "all_passed": True},
    ],
)
def test_medication_sample1000_fails_closed_on_derived_manifest_root_gate(tmp_path, manifest_payload):
    top5, derived, hosp = make_sample_fixture(tmp_path)
    (derived / "top5_derived_splits_manifest.json").write_text(json.dumps(manifest_payload) + "\n")
    output = tmp_path / "semantic"
    result = run_sample_builder(top5, derived, hosp, output, sample_size=10)
    assert result.returncode != 0
    assert "Derived manifest root resolution gate failed" in result.stderr
    sample_dir = output / "pilot_samples" / "medication_atc_sample1000_v1"
    assert not (sample_dir / "sample1000_manifest.json").exists()


def test_medication_sample1000_preserves_sibling_pilot_artifacts(tmp_path):
    top5, derived, hosp = make_sample_fixture(tmp_path)
    output = tmp_path / "semantic"
    sibling = output / "pilot_samples" / "other_manual_audit" / "keep.txt"
    sibling.parent.mkdir(parents=True)
    sibling.write_text("preserve me")

    result = run_sample_builder(top5, derived, hosp, output, sample_size=10)

    assert result.returncode == 0, result.stderr
    assert sibling.read_text() == "preserve me"


def test_medication_sample1000_refuses_preexisting_model_facing_table(tmp_path):
    top5, derived, hosp = make_sample_fixture(tmp_path)
    output = tmp_path / "semantic"
    bad_table = output / "pilot_samples" / "medication_atc_sample1000_v1" / "concept_tables" / "landmark_medication_atc_concepts.parquet"
    bad_table.parent.mkdir(parents=True)
    bad_table.write_text("stale model-facing table")
    result = run_sample_builder(top5, derived, hosp, output, sample_size=10)
    assert result.returncode != 0
    assert "pre-existing model-facing" in result.stderr
    assert bad_table.exists()


def test_semantic_read_layer_audit_integrates_with_sample1000_builder(tmp_path):
    top5, derived, hosp = make_sample_fixture(tmp_path)
    output = tmp_path / "semantic"
    result = run_sample_builder(top5, derived, hosp, output, sample_size=30, extra=("--run-semantic-read-layer-audit",))
    assert result.returncode == 0, result.stderr

    manifest = read_json(output / "semantic_concepts_manifest.json")
    assert manifest["semantic_read_layer"]["enabled"] is True
    assert manifest["semantic_read_layer"]["model_facing_emission_allowed"] is False
    assert manifest["semantic_read_layer"]["emitted_model_facing_tables"] == []
    assert "runtime/semantic_read_layer_manifest.json" in manifest["output_files"]
    assert any(item["path"] == "runtime/semantic_read_layer_manifest.json" for item in manifest["artifact_catalog"])

    runtime_manifest = read_json(output / "runtime" / "semantic_read_layer_manifest.json")
    assert runtime_manifest["all_passed"] is True
    assert runtime_manifest["artifact_kinds"]["model_facing"] == []
    noop = read_json(output / "audits" / "read_layer_noop_decision.json")
    assert noop["model_facing_emission_allowed"] is False
    assert noop["emitted_model_facing_tables"] == []
    assert noop["input_rows"] > 0
    assert not (output / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()


def test_medication_asset_pack_inventory_and_preflight_builder_outputs_are_audit_only(tmp_path):
    top5, derived, hosp = make_sample_fixture(tmp_path)
    output = tmp_path / "semantic"
    result = run_sample_builder(
        top5,
        derived,
        hosp,
        output,
        sample_size=30,
        extra=(
            "--run-semantic-read-layer-audit",
            "--generate-medication-drug-name-inventory",
            "--ensure-medication-asset-pack",
            "--run-medication-sample-with-assets-audit",
            "--run-full-medication-with-assets-preflight",
        ),
    )
    assert result.returncode == 0, result.stderr

    manifest = read_json(output / "semantic_concepts_manifest.json")
    assert manifest["medication_drug_name_inventory_v1"]["enabled"] is True
    assert manifest["medication_semantic_asset_pack_v1"]["enabled"] is True
    assert manifest["medication_semantic_asset_pack_v1"]["all_passed"] is False
    assert manifest["medication_sample1000_with_assets"]["model_facing_emission_allowed"] is False
    assert manifest["medication_full_with_assets_preflight"]["model_facing_emission_allowed"] is False

    inventory_summary = read_json(output / "audits" / "medication_drug_name_inventory_summary.json")
    assert inventory_summary["artifact_kind"] == "audit_only_inventory"
    assert inventory_summary["model_facing_feature"] is False
    assert inventory_summary["total_eligible_medication_events"] > 0
    assert "top_50" in inventory_summary["top_k_cumulative_event_coverage"]

    asset_validation = read_json(output / "audits" / "medication_atc_asset_validation_sample1000.json")
    assert asset_validation["asset_license_gate"] is False
    assert asset_validation["asset_rows_available"] is False

    preflight = read_json(output / "audits" / "medication_payload_coverage_preflight_with_assets.json")
    assert preflight["artifact_kind"] == "audit_only_full_with_assets"
    assert preflight["model_facing_feature"] is False
    assert preflight["fact_source"] == "frozen_prompt_visible_events"
    assert preflight["semantic_asset_source"] == "local_asset_pack_or_missing_asset_template"
    assert preflight["model_facing_emission_allowed"] is False
    assert preflight["emitted_model_facing_tables"] == []

    for rel in [
        "audits/medication_drug_name_inventory_v1.parquet",
        "audits/medication_drug_name_inventory_v1.csv",
        "audits/read_layer_medication_resolution_audit_sample1000_with_assets.json",
        "audits/read_layer_medication_unmapped_sample1000_with_assets.parquet",
        "audits/medication_atc_mapping_audit_full.parquet",
        "audits/medication_atc_one_to_many_audit_full.parquet",
        "runtime/assets/medication_semantic_asset_pack_v1/asset_registry.json",
        "runtime/assets/medication_semantic_asset_pack_v1/license_notes.md",
        "runtime/assets/medication_semantic_asset_pack_v1/mapping_policy.yaml",
        "runtime/assets/medication_semantic_asset_pack_v1/checksums.json",
    ]:
        assert (output / rel).exists(), rel
    assert not (output / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists()
