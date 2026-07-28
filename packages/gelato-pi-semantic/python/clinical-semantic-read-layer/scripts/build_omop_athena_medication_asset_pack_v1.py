#!/usr/bin/env python3
"""Build audit-only OMOP Athena medication bridge caches and preflight audits."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import NoReturn

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from semantic_read_layer.assets.omop_athena import (  # noqa: E402
    ASSET_PACK_NAME,
    ASSET_PACK_NAME_V2,
    build_medication_mapping_coverage_lift_v2,
    build_omop_athena_medication_asset_pack_v1,
)


def fail(message: str) -> NoReturn:
    raise SystemExit(f"ERROR: {message}")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--athena-medication-root", type=Path, required=True)
    parser.add_argument("--athena-medication-root-v2", type=Path)
    parser.add_argument("--semantic-root", type=Path, required=True)
    parser.add_argument("--drug-name-inventory", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, default=None)
    parser.add_argument("--output-dir-v2", type=Path, default=None)
    parser.add_argument("--atc-levels", default="L3,L4")
    parser.add_argument("--mode", choices=("audit-only", "audit_only"), default="audit-only")
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--build-asset-pack", action="store_true")
    parser.add_argument("--sample1000-parquet", type=Path)
    parser.add_argument("--sample1000-manifest", type=Path)
    parser.add_argument("--sample1000-selection-audit", type=Path)
    parser.add_argument("--top5-root", type=Path)
    parser.add_argument("--run-sample1000-omop-athena-audit", action="store_true")
    parser.add_argument("--run-full-omop-athena-preflight", action="store_true")
    parser.add_argument("--run-coverage-remediation", action="store_true")
    parser.add_argument("--fix-gate-semantics-reporting", action="store_true")
    parser.add_argument("--write-mapped-row-inspection", action="store_true")
    parser.add_argument("--write-drug-name-failure-analysis", action="store_true")
    parser.add_argument("--write-curated-seed-template", action="store_true")
    parser.add_argument("--curated-seed-path", type=Path)
    parser.add_argument("--run-sample1000-curated-audit", action="store_true")
    parser.add_argument("--run-full-curated-preflight", action="store_true")
    parser.add_argument("--write-topk-eval-sample", action="store_true")
    parser.add_argument("--run-coverage-lift-v2", action="store_true")
    parser.add_argument("--write-v1-v2-coverage-comparison", action="store_true")
    parser.add_argument("--write-v2-curation-queues", action="store_true")
    parser.add_argument("--write-curated-seed-v2-template", action="store_true")
    parser.add_argument("--curated-seed-v2-path", type=Path)
    parser.add_argument("--run-sample1000-curated-v2-audit", action="store_true")
    parser.add_argument("--run-full-curated-v2-preflight", action="store_true")
    parser.add_argument("--fail-on-model-facing-emission", action="store_true")
    parser.add_argument(
        "--require-full-lanes",
        action="store_true",
        help="Require asset-pack + sample1000 audit + full preflight in one final-smoke run.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    semantic_root = args.semantic_root
    output_dir = args.output_dir or semantic_root / "runtime" / "assets" / ASSET_PACK_NAME
    output_dir_v2 = args.output_dir_v2 or semantic_root / "runtime" / "assets" / ASSET_PACK_NAME_V2
    run_v2 = (
        args.run_coverage_lift_v2
        or args.write_v1_v2_coverage_comparison
        or args.write_v2_curation_queues
        or args.write_curated_seed_v2_template
        or args.curated_seed_v2_path is not None
        or args.run_sample1000_curated_v2_audit
        or args.run_full_curated_v2_preflight
    )
    if run_v2:
        result = build_medication_mapping_coverage_lift_v2(
            athena_medication_root=args.athena_medication_root,
            athena_medication_root_v2=args.athena_medication_root_v2,
            semantic_root=semantic_root,
            drug_name_inventory=args.drug_name_inventory,
            output_dir_v1=output_dir,
            output_dir_v2=output_dir_v2,
            atc_levels=args.atc_levels,
            mode=args.mode,
            sample1000_parquet=args.sample1000_parquet,
            sample1000_manifest=args.sample1000_manifest,
            sample1000_selection_audit=args.sample1000_selection_audit,
            top5_root=args.top5_root,
            curated_seed_v2_path=args.curated_seed_v2_path,
            threads=args.threads,
        )
        if args.fail_on_model_facing_emission and (semantic_root / "concept_tables" / "landmark_medication_atc_concepts.parquet").exists():
            fail("model-facing ATC feature table exists after Coverage Lift v2 run")
        print(json.dumps(result, indent=2, sort_keys=True, default=str))
        return 0
    if not args.build_asset_pack and not args.run_sample1000_omop_athena_audit and not args.run_full_omop_athena_preflight:
        # Historical minimal command in the PRD should build the asset pack by default.
        args.build_asset_pack = True
    if args.require_full_lanes and (not args.build_asset_pack or not args.run_sample1000_omop_athena_audit or not args.run_full_omop_athena_preflight):
        fail("--require-full-lanes requires --build-asset-pack, --run-sample1000-omop-athena-audit, and --run-full-omop-athena-preflight")
    result = build_omop_athena_medication_asset_pack_v1(
        athena_medication_root=args.athena_medication_root,
        semantic_root=semantic_root,
        drug_name_inventory=args.drug_name_inventory,
        output_dir=output_dir,
        atc_levels=args.atc_levels,
        mode=args.mode,
        build_asset_pack=args.build_asset_pack,
        sample1000_parquet=args.sample1000_parquet,
        sample1000_manifest=args.sample1000_manifest,
        sample1000_selection_audit=args.sample1000_selection_audit,
        top5_root=args.top5_root,
        run_sample1000_audit=args.run_sample1000_omop_athena_audit,
        run_full_preflight=args.run_full_omop_athena_preflight,
        run_coverage_remediation=args.run_coverage_remediation
        or args.fix_gate_semantics_reporting
        or args.write_mapped_row_inspection
        or args.write_drug_name_failure_analysis
        or args.write_topk_eval_sample,
        write_curated_seed_template=args.write_curated_seed_template,
        curated_seed_path=args.curated_seed_path,
        run_sample1000_curated_audit=args.run_sample1000_curated_audit,
        run_full_curated_preflight=args.run_full_curated_preflight,
        fail_on_model_facing_emission=args.fail_on_model_facing_emission,
        require_full_lanes=args.require_full_lanes,
        threads=args.threads,
    )
    print(json.dumps(result, indent=2, sort_keys=True, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
