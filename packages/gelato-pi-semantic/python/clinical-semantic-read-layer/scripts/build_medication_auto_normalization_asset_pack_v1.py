#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from semantic_read_layer.assets.medication_auto_normalization import (  # noqa: E402
    ASSET_PACK_NAME,
    build_medication_auto_normalization_asset_pack_v1,
)
from semantic_read_layer.assets.omop_athena import MODEL_FACING_TABLE_RELATIVE  # noqa: E402


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Build the audit-only Medication Auto-Normalization Asset Pack v1 from "
            "local Athena full medication vocabulary and UMLS MRCONSO.RRF."
        )
    )
    parser.add_argument("--athena-root", type=Path, required=True, help="Local Athena vocabulary root with CONCEPT.csv etc.")
    parser.add_argument("--mrconso-rrf", type=Path, required=True, help="Local UMLS MRCONSO.RRF file.")
    parser.add_argument("--semantic-root", type=Path, required=True, help="Semantic sidecar root.")
    parser.add_argument("--drug-name-inventory", type=Path, required=True, help="Audit-only medication drug-name inventory parquet.")
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=None,
        help="Asset pack output dir. Defaults to <semantic-root>/runtime/assets/medication_auto_normalization_asset_pack_v1.",
    )
    parser.add_argument("--atc-levels", default="L3,L4", help="Comma-separated ATC levels for the pilot bridge cache.")
    parser.add_argument("--mode", default="audit-only", choices=("audit-only", "audit_only"), help="Only audit-only mode is supported.")
    parser.add_argument("--threads", type=int, default=4, help="DuckDB worker threads.")
    parser.add_argument("--sample1000-parquet", type=Path, default=None, help="Optional sample1000 frozen medication events parquet.")
    parser.add_argument("--sample1000-manifest", type=Path, default=None, help="Optional sample1000 manifest JSON.")
    parser.add_argument("--sample1000-selection-audit", type=Path, default=None, help="Optional sample1000 selection audit JSON.")
    parser.add_argument("--top5-root", type=Path, default=None, help="Optional frozen top5 root for full preflight rerun.")
    parser.add_argument(
        "--fail-on-model-facing-emission",
        action="store_true",
        help="Exit non-zero if the forbidden model-facing ATC parquet exists after the run.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    semantic_root = args.semantic_root
    output_dir = args.output_dir or semantic_root / "runtime" / "assets" / ASSET_PACK_NAME
    result = build_medication_auto_normalization_asset_pack_v1(
        athena_root=args.athena_root,
        mrconso_path=args.mrconso_rrf,
        semantic_root=semantic_root,
        drug_name_inventory=args.drug_name_inventory,
        output_dir=output_dir,
        atc_levels=args.atc_levels,
        mode=args.mode,
        sample1000_parquet=args.sample1000_parquet,
        sample1000_manifest=args.sample1000_manifest,
        sample1000_selection_audit=args.sample1000_selection_audit,
        top5_root=args.top5_root,
        threads=args.threads,
    )
    forbidden = semantic_root / MODEL_FACING_TABLE_RELATIVE
    if args.fail_on_model_facing_emission and forbidden.exists():
        raise RuntimeError(f"Forbidden model-facing ATC feature table exists: {forbidden}")
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
