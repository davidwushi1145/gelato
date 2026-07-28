from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Sequence

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from semantic_read_layer.one_to_many_policy import (
    DEFAULT_POLICIES,
    simulate_medication_atc_one_to_many_policies_v1,
)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Audit-only Medication ATC one-to-many compression policy simulation v1.")
    parser.add_argument("--semantic-root", type=Path, required=True)
    parser.add_argument("--top5-root", type=Path, required=True)
    parser.add_argument("--asset-pack-dir", type=Path, required=True)
    parser.add_argument("--mode", choices=("audit-only", "audit_only"), default="audit-only")
    parser.add_argument("--policies", default=",".join(DEFAULT_POLICIES))
    parser.add_argument("--threads", type=int, default=4)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    result = simulate_medication_atc_one_to_many_policies_v1(
        top5_root=args.top5_root,
        semantic_root=args.semantic_root,
        asset_pack_dir=args.asset_pack_dir,
        policies=args.policies,
        threads=args.threads,
    )
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
