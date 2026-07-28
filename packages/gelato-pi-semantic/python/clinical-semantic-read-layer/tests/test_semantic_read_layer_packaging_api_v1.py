from __future__ import annotations

import json
import subprocess
import sys
import tomllib
from pathlib import Path
from typing import Any

import pytest

from semantic_read_layer import api, cli
from semantic_read_layer.config import ConfigError, SemanticReadLayerConfig, coerce_config, config_from_paths


REQUIRED_WRAPPERS = {
    "scripts/build_medication_atc_model_facing_view_v1.py": ["medication", "build-model-facing"],
    "scripts/build_medication_atc_model_inputs_v1.py": ["medication", "build-model-inputs"],
    "scripts/validate_medication_atc_release_v1.py": ["medication", "validate-release"],
    "scripts/run_lab_transfer_full_preflight_v1.py": ["lab-transfer", "run-preflight"],
    "scripts/validate_lab_transfer_full_preflight_v1.py": ["lab-transfer", "validate-preflight"],
}


def test_pyproject_declares_installable_package_boundary() -> None:
    pyproject = tomllib.loads(Path("pyproject.toml").read_text())
    assert pyproject["build-system"]["build-backend"] == "setuptools.build_meta"
    project = pyproject["project"]
    assert project["name"] == "clinical-semantic-read-layer"
    assert project["requires-python"] == ">=3.12"
    assert "duckdb>=1.0" in project["dependencies"]
    assert project["scripts"]["clinical-semantic-read-layer"] == "semantic_read_layer.cli:main"
    finder = pyproject["tool"]["setuptools"]["packages"]["find"]
    assert finder["include"] == ["semantic_read_layer*"]
    excluded = set(finder["exclude"])
    assert {"tests*", "scripts*", "outputs*", "hosp*", "icu*", ".omx*"}.issubset(excluded)
    assert not Path("setup.py").exists()
    assert not Path("setup.cfg").exists()


def test_config_loads_toml_json_and_cli_overrides(tmp_path: Path) -> None:
    config_toml = tmp_path / "semantic.toml"
    config_toml.write_text(
        """
[paths]
semantic_root = "semantic-a"
top5_root = "top5-a"
asset_pack_dir = "asset-a"

[medication_model_facing]
release_policy = "l3_l4_cap4"
threads = 2
coverage_thresholds = { global = 0.61 }

""".strip()
    )
    loaded = SemanticReadLayerConfig.from_file(config_toml)
    assert loaded.paths.semantic_root == Path("semantic-a")
    assert loaded.medication_model_facing is not None
    assert loaded.medication_model_facing.paths.asset_pack_dir == Path("asset-a")
    assert loaded.medication_model_facing.coverage_thresholds["global"] == 0.61
    overridden = coerce_config(config_toml, semantic_root=tmp_path / "semantic-b", threads=5)
    assert overridden.paths.semantic_root == tmp_path / "semantic-b"
    assert overridden.medication_model_facing is not None
    assert overridden.medication_model_facing.threads == 5

    config_json = tmp_path / "semantic.json"
    config_json.write_text(json.dumps({"paths": {"semantic_root": "semantic-j", "top5_root": "top5-j"}}))
    loaded_json = SemanticReadLayerConfig.from_file(config_json)
    assert loaded_json.paths.semantic_root == Path("semantic-j")
    assert loaded_json.paths.top5_root == Path("top5-j")


def test_config_fails_closed_for_missing_roots_and_forbidden_safety_overrides(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match="semantic_root and top5_root"):
        SemanticReadLayerConfig.from_mapping({"paths": {"semantic_root": "only-one-root"}})
    with pytest.raises(ConfigError, match="unsupported medication ATC release policy"):
        SemanticReadLayerConfig.from_mapping(
            {
                "paths": {"semantic_root": "semantic", "top5_root": "top5", "asset_pack_dir": "asset"},
                "medication_model_facing": {"release_policy": "unsafe-policy"},
            }
        )
    with pytest.raises(ConfigError, match="promote_if_all_gates_pass.*boolean"):
        SemanticReadLayerConfig.from_mapping(
            {
                "paths": {"semantic_root": "semantic", "top5_root": "top5", "asset_pack_dir": "asset"},
                "medication_model_facing": {"promote_if_all_gates_pass": "false"},
            }
        )
    with pytest.raises(ConfigError, match="coverage threshold must use key=value syntax"):
        SemanticReadLayerConfig.from_mapping(
            {
                "paths": {"semantic_root": "semantic", "top5_root": "top5", "asset_pack_dir": "asset"},
                "medication_model_facing": {"coverage_thresholds": "not-key-value"},
            }
        )
    with pytest.raises(ConfigError, match="forbidden safety-sensitive config key"):
        SemanticReadLayerConfig.from_mapping(
            {
                "paths": {"semantic_root": "semantic", "top5_root": "top5"},
                "direct_model_safe_domains": ["lab", "careunit"],
            }
        )
    yaml_path = tmp_path / "semantic.yaml"
    yaml_path.write_text("semantic_root: semantic\n")
    with pytest.raises(ConfigError, match="TOML or JSON"):
        SemanticReadLayerConfig.from_file(yaml_path)


def test_public_api_exports_are_explicit_and_delegate(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    assert "build_medication_model_inputs" in api.__all__
    assert "run_lab_transfer_preflight" in api.__all__
    assert "validate_agent_sample10_pack" not in api.__all__
    cfg = config_from_paths(semantic_root=tmp_path / "semantic", top5_root=tmp_path / "top5")

    calls: dict[str, Any] = {}

    def fake_inputs(semantic_root: Path, top5_root: Path) -> dict[str, Any]:
        calls["inputs"] = (semantic_root, top5_root)
        return {"passed": True}

    def fake_validate(semantic_root: Path, top5_root: Path, **kwargs: Any) -> dict[str, Any]:
        calls["validate"] = (semantic_root, top5_root, kwargs)
        return {"passed": True}

    def fake_lab(semantic_root: Path, top5_root: Path) -> dict[str, Any]:
        calls["lab"] = (semantic_root, top5_root)
        return {"preflight_status": "passed"}

    monkeypatch.setattr(api, "_build_medication_model_inputs", fake_inputs)
    monkeypatch.setattr(api, "_validate_medication_release", fake_validate)
    monkeypatch.setattr(api, "_run_lab_transfer_preflight", fake_lab)

    assert api.build_medication_model_inputs(cfg) == {"passed": True}
    assert api.validate_medication_release(cfg) == {"passed": True}
    assert api.run_lab_transfer_preflight(cfg) == {"preflight_status": "passed"}
    assert calls["inputs"] == (tmp_path / "semantic", tmp_path / "top5")
    assert calls["validate"][2]["requested_direct_feature_columns"] == ("vocab_id", "vocab_token")
    assert calls["lab"] == (tmp_path / "semantic", tmp_path / "top5")


def test_cli_help_and_status_use_package_api_without_syspath_mutation(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path) -> None:
    cli_source = Path("semantic_read_layer/cli.py").read_text()
    assert "sys.path.insert" not in cli_source

    with pytest.raises(SystemExit) as help_exit:
        cli.build_parser().parse_args(["medication", "--help"])
    assert help_exit.value.code == 0
    capsys.readouterr()

    def fake_validate(config: SemanticReadLayerConfig, **kwargs: Any) -> dict[str, Any]:
        assert config.paths.semantic_root == tmp_path / "semantic"
        assert config.paths.top5_root == tmp_path / "top5"
        assert kwargs["write_audit"] is False
        assert kwargs["write_release_decision_artifacts"] is False
        return {"passed": False, "errors": ["expected-test-failure"]}

    monkeypatch.setattr(cli.api, "validate_medication_release", fake_validate)
    status = cli.main(
        [
            "medication",
            "validate-release",
            "--semantic-root",
            str(tmp_path / "semantic"),
            "--top5-root",
            str(tmp_path / "top5"),
        ]
    )
    output = json.loads(capsys.readouterr().out)
    assert status == 1
    assert output["errors"] == ["expected-test-failure"]


def test_cli_reports_invalid_coverage_thresholds_as_json_config_error(capsys: pytest.CaptureFixture[str], tmp_path: Path) -> None:
    status = cli.main(
        [
            "medication",
            "build-model-facing",
            "--semantic-root",
            str(tmp_path / "semantic"),
            "--top5-root",
            str(tmp_path / "top5"),
            "--asset-pack-dir",
            str(tmp_path / "asset"),
            "--coverage-thresholds",
            "not-key-value",
        ]
    )
    captured = capsys.readouterr()
    assert status == 2
    assert not captured.out
    payload = json.loads(captured.err)
    assert payload["passed"] is False
    assert "coverage threshold must use key=value syntax" in payload["errors"][0]


def test_cli_reports_runtime_validation_errors_as_json_without_traceback(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    def fake_validate(config: SemanticReadLayerConfig, **kwargs: Any) -> dict[str, Any]:
        raise cli.ConsumerIntegrationError("semantic manifest missing or empty: test-fixture")

    monkeypatch.setattr(cli.api, "validate_medication_release", fake_validate)
    status = cli.main(
        [
            "medication",
            "validate-release",
            "--semantic-root",
            str(tmp_path / "semantic"),
            "--top5-root",
            str(tmp_path / "top5"),
        ]
    )
    captured = capsys.readouterr()
    assert status == 1
    assert not captured.out
    assert "Traceback" not in captured.err
    payload = json.loads(captured.err)
    assert payload["passed"] is False
    assert payload["errors"] == ["semantic manifest missing or empty: test-fixture"]


def test_cli_build_model_facing_returns_nonzero_when_gates_fail(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    def fake_build(config: SemanticReadLayerConfig) -> dict[str, Any]:
        assert config.paths.asset_pack_dir == tmp_path / "asset"
        return {"all_passed": False, "gates": {"asset_gate": False}}

    monkeypatch.setattr(cli.api, "build_medication_model_facing_view", fake_build)
    status = cli.main(
        [
            "medication",
            "build-model-facing",
            "--semantic-root",
            str(tmp_path / "semantic"),
            "--top5-root",
            str(tmp_path / "top5"),
            "--asset-pack-dir",
            str(tmp_path / "asset"),
        ]
    )
    output = json.loads(capsys.readouterr().out)
    assert status == 1
    assert output["all_passed"] is False


def test_legacy_semantic_scripts_delegate_to_package_cli() -> None:
    for raw_path, prefix in REQUIRED_WRAPPERS.items():
        text = Path(raw_path).read_text()
        assert "from semantic_read_layer.cli import main as cli_main" in text
        assert repr(prefix[0]) in text
        assert repr(prefix[1]) in text
        assert "from semantic_read_layer.feature_encoder" not in text
        assert "from semantic_read_layer.lab_transfer_preflight" not in text
        assert "from semantic_read_layer.model_facing" not in text


def test_module_help_smoke() -> None:
    module_help = subprocess.run(
        [sys.executable, "-m", "semantic_read_layer.cli", "--help"],
        check=False,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    assert module_help.returncode == 0, module_help.stderr
    assert "medication" in module_help.stdout
    assert "lab-transfer" in module_help.stdout
    assert "agent-sample10" not in module_help.stdout
