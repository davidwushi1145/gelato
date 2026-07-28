#!/usr/bin/env python3
"""Compatibility wrapper for benchmark_eval_pilot_v1 freeze verification."""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import build_benchmark_eval_pilot_v1


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-root", required=True)
    parser.add_argument("--output-dir", default="outputs/benchmark_eval_pilot_v1")
    parser.add_argument("--verify-only", action="store_true")
    args = parser.parse_args(argv)
    forwarded = [
        "--input-root",
        str(Path(args.input_root)),
        "--output-dir",
        str(Path(args.output_dir)),
    ]
    if args.verify_only:
        forwarded.append("--verify-only")
    return build_benchmark_eval_pilot_v1.main(forwarded)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
