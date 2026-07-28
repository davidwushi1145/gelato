from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Callable

from semantic_read_layer import api
from semantic_read_layer.config import ConfigError, SemanticReadLayerConfig, coerce_config
from semantic_read_layer.feature_encoder import ConsumerIntegrationError

Handler = Callable[[argparse.Namespace], tuple[dict[str, Any], int]]


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    handler = getattr(args, "handler", None)
    if handler is None:
        parser.print_help()
        return 2
    try:
        payload, status = handler(args)
    except ConfigError as exc:
        print(json.dumps({"passed": False, "errors": [str(exc)]}, indent=2, sort_keys=True), file=sys.stderr)
        return 2
    except FileNotFoundError as exc:
        print(json.dumps({"passed": False, "errors": [str(exc)]}, indent=2, sort_keys=True), file=sys.stderr)
        return 1
    except (ConsumerIntegrationError, RuntimeError, ValueError) as exc:
        print(json.dumps({"passed": False, "errors": [str(exc)]}, indent=2, sort_keys=True), file=sys.stderr)
        return 1
    print(json.dumps(payload, indent=2, sort_keys=True, default=str))
    return status


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="clinical-semantic-read-layer",
        description="Package-owned CLI for the Clinical Semantic Read Layer schema-on-read component.",
    )
    parser.add_argument("--version", action="version", version="clinical-semantic-read-layer 0.1.0")
    groups = parser.add_subparsers(dest="group", required=True)

    medication = groups.add_parser("medication", help="Medication ATC model-facing and model-input operations.")
    medication_actions = medication.add_subparsers(dest="action", required=True)
    med_build = medication_actions.add_parser("build-model-facing", help="Build gated Medication ATC model-facing view cache.", description="Build the gated Medication ATC model-facing feature-view cache v1.")
    _add_common_config_args(med_build)
    med_build.add_argument("--asset-pack-dir", type=Path, default=None)
    med_build.add_argument("--staging-dir", type=Path, default=None)
    med_build.add_argument(
        "--coverage-thresholds",
        default=None,
        help="Comma-separated threshold overrides, e.g. global=0.50,split=0.40.",
    )
    med_build.add_argument("--release-policy", default=None, help="Approved policy id; currently l3_l4_cap4.")
    med_build.add_argument("--promote-if-all-gates-pass", action="store_true", default=None)
    med_build.add_argument("--threads", type=int, default=None)
    med_build.set_defaults(handler=_handle_medication_build_model_facing)

    med_inputs = medication_actions.add_parser("build-model-inputs", help="Build safe Medication ATC cap4 token/count model inputs.", description="Build safe Medication ATC cap4 token/count model-input sidecar artifacts.")
    _add_common_config_args(med_inputs)
    med_inputs.set_defaults(handler=_handle_medication_build_model_inputs)

    med_validate = medication_actions.add_parser("validate-release", help="Validate released Medication ATC model-facing view cache.", description="Validate released Medication ATC model-facing feature-view cache.")
    _add_common_config_args(med_validate)
    med_validate.add_argument("--write-audit", action="store_true", default=False, help="Write validation audit artifacts. Public CLI defaults to read-only validation.")
    med_validate.add_argument("--write-release-decision-artifacts", action="store_true", default=False, help="Rewrite release decision artifacts. Public CLI defaults to read-only validation.")
    med_validate.set_defaults(handler=_handle_medication_validate_release)

    lab_transfer = groups.add_parser("lab-transfer", help="Lab/Careunit staging-audit-only preflight operations.")
    lab_actions = lab_transfer.add_subparsers(dest="action", required=True)
    lab_run = lab_actions.add_parser("run-preflight", help="Run Lab/Transfer Full Preflight v1.", description="Run Lab/Transfer Full Preflight v1 audit-only artifacts.")
    _add_common_config_args(lab_run)
    lab_run.set_defaults(handler=_handle_lab_transfer_run_preflight)
    lab_validate = lab_actions.add_parser("validate-preflight", help="Validate Lab/Transfer Full Preflight v1 artifacts.", description="Validate Lab/Transfer Full Preflight v1 artifacts.")
    _add_common_config_args(lab_validate)
    lab_validate.add_argument("--write-audit", action="store_true", default=False, help="Write validation audit artifacts. Public CLI defaults to read-only validation.")
    lab_validate.set_defaults(handler=_handle_lab_transfer_validate_preflight)

    return parser


def _add_common_config_args(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--config", type=Path, default=None, help="TOML/JSON config file; explicit CLI args override matching fields.")
    parser.add_argument("--semantic-root", type=Path, default=None, help="Semantic sidecar root.")
    parser.add_argument("--top5-root", type=Path, default=None, help="Frozen top5 benchmark root.")


def _config_from_args(args: argparse.Namespace) -> SemanticReadLayerConfig:
    return coerce_config(
        args.config,
        semantic_root=getattr(args, "semantic_root", None),
        top5_root=getattr(args, "top5_root", None),
        asset_pack_dir=getattr(args, "asset_pack_dir", None),
        staging_dir=getattr(args, "staging_dir", None),
        coverage_thresholds=getattr(args, "coverage_thresholds", None),
        release_policy=getattr(args, "release_policy", None),
        promote_if_all_gates_pass=getattr(args, "promote_if_all_gates_pass", None),
        threads=getattr(args, "threads", None),
    )


def _handle_medication_build_model_facing(args: argparse.Namespace) -> tuple[dict[str, Any], int]:
    result = api.build_medication_model_facing_view(_config_from_args(args))
    return result, 0 if result.get("all_passed") is True else 1


def _handle_medication_build_model_inputs(args: argparse.Namespace) -> tuple[dict[str, Any], int]:
    result = api.build_medication_model_inputs(_config_from_args(args))
    return result, 0 if result.get("passed", True) else 1


def _handle_medication_validate_release(args: argparse.Namespace) -> tuple[dict[str, Any], int]:
    result = api.validate_medication_release(_config_from_args(args), write_audit=bool(args.write_audit), write_release_decision_artifacts=bool(args.write_release_decision_artifacts))
    return result, 0 if result.get("passed") else 1


def _handle_lab_transfer_run_preflight(args: argparse.Namespace) -> tuple[dict[str, Any], int]:
    result = api.run_lab_transfer_preflight(_config_from_args(args))
    return result, 0 if result.get("preflight_status") == "passed" else 1


def _handle_lab_transfer_validate_preflight(args: argparse.Namespace) -> tuple[dict[str, Any], int]:
    result = api.validate_lab_transfer_preflight(_config_from_args(args), write_audit=bool(args.write_audit))
    return result, 0 if result.get("passed") else 1


__all__ = ["build_parser", "main"]


if __name__ == "__main__":
    raise SystemExit(main())
