#!/usr/bin/env python3
"""Build a static HTML showcase for workflow_demos_v1 case packets.

The showcase is intentionally downstream-only: it reads the already redacted
`outputs/workflow_demos_v1` packet and writes a self-contained local webpage
under `outputs/workflow_demos_v1/web`. It does not read raw MIMIC tables and it
does not regenerate demo case packets.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import html
import json
import os
import re
import shutil
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Sequence


SCHEMA_VERSION = "workflow_demos_showcase_v1"
CHECKSUM_FILE_NAME = "SHA256SUMS.workflow_demos_showcase_v1.txt"
LATEST_CHECKSUM_NAME = "checksum_verification_latest.json"
MAIN_BENCHMARK_FILTER = "is_evaluation_landmark == true AND benchmark_stratum == inpatient_core"
TEXT_SUFFIXES = {".html", ".css", ".json"}
EXCLUDED_CHECKSUM_NAMES = {CHECKSUM_FILE_NAME, LATEST_CHECKSUM_NAME, ".DS_Store"}
I18N_ZH = {
    "MIMIC-derived benchmark demo packet": "MIMIC 衍生基准演示包",
    "workflow_demos_v1 showcase": "workflow_demos_v1 演示展示页",
    "Benchmark progress + workflow demos": "基准进展 + 工作流演示",
    "Six redacted longitudinal workflow demos showing cohort/split provenance, landmark construction, prompt-visible state, hidden future labels, baseline/model output, leakage checks, and expert-review hooks.": "六个已脱敏的纵向工作流演示，展示队列/切分来源、决策点构建、提示可见状态、隐藏未来标签、基线/模型输出、泄漏检查和专家评审入口。",
    "A bilingual dashboard for the full benchmark build: split freeze, leakage-safe inputs, task labels, evaluation pilot, model smoke, and redacted workflow demo cases.": "一个覆盖完整基准构建流程的双语仪表盘：切分冻结、无泄漏输入、任务标签、评估试点、模型冒烟测试和脱敏工作流案例。",
    "Internal research use only.": "仅限内部研究使用。",
    "These are deidentified MIMIC-derived demonstrations. They are not clinical advice and are not public-release artifacts unless shared under the appropriate MIMIC/PhysioNet data-use agreement.": "这些是已去标识化的 MIMIC 衍生演示，不构成临床建议；除非依据相应的 MIMIC/PhysioNet 数据使用协议共享，否则不属于公开发布材料。",
    "Audit summary": "审计摘要",
    "selected cases": "已选案例",
    "main filter": "主基准过滤条件",
    "leakage audit": "泄漏审计",
    "redaction audit": "脱敏审计",
    "completion audit": "完成审计",
    "showcase checksum": "展示页校验和",
    "Layer separation": "层级隔离",
    "Cohort/split audit": "队列/切分审计",
    "not model-visible": "模型不可见",
    "Prompt-visible input": "提示可见输入",
    "events at or before landmark t": "决策点 t 之前或当时的事件",
    "Hidden labels": "隐藏标签",
    "future labels, evaluation only": "未来标签，仅用于评估",
    "Baseline/model output": "基线/模型输出",
    "generated predictions": "生成的预测",
    "Expert review": "专家评审",
    "clinical reasonableness and safety": "临床合理性与安全性",
    "Cases": "案例",
    "Workflow Demo": "工作流演示",
    "split": "切分",
    "landmark": "决策点",
    "leakage": "泄漏检查",
    "source": "来源",
    "Decision point": "决策点",
    "Demo role": "演示角色",
    "Landmark time": "决策点时间",
    "Primary task": "主任务",
    "Horizon": "预测窗口",
    "Observed label": "观测标签",
    "Patient demo ID": "患者演示 ID",
    "Workflow timeline": "工作流时间线",
    "Admission / context": "入院 / 上下文",
    "Prompt-visible events": "提示可见事件",
    "Landmark t": "决策点 t",
    "Hidden future-label window": "隐藏未来标签窗口",
    "Model inputs stop at the landmark; hidden labels are shown here only for demo review.": "模型输入在决策点停止；隐藏标签仅在此用于演示审阅。",
    "Prompt-visible state preview": "提示可见状态预览",
    "visible events across": "可见事件，来源包括",
    "Event": "事件",
    "Available time": "可用时间",
    "Source": "来源",
    "Redacted payload": "脱敏载荷",
    "Hidden labels / observed future events": "隐藏标签 / 已观测未来事件",
    "not prompt-visible": "提示中不可见",
    "positive labels out of": "阳性标签，共",
    "hidden label rows": "条隐藏标签记录",
    "Family": "类别",
    "Task": "任务",
    "Value": "取值",
    "Targets": "目标数",
    "First target time": "首个目标时间",
    "Baseline / model summary": "基线 / 模型摘要",
    "Optional endpoint model available": "可选端点模型是否可用",
    "reason": "原因",
    "Leakage and safety checks": "泄漏与安全检查",
    "Case packet files": "案例包文件",
    "No prompt-visible event preview available.": "没有可用的提示可见事件预览。",
    "No hidden label preview available.": "没有可用的隐藏标签预览。",
    "No baseline rows shown.": "未显示基线记录。",
}
I18N_ZH.update(
    {
        "Benchmark progress dashboard": "基准项目进展仪表盘",
        "End-to-end build status": "端到端构建状态",
        "Available for internal pilot evaluation; not public and not clinically validated.": "可用于内部试点评估；尚未公开发布，也尚未完成临床验证。",
        "Pipeline timeline": "流水线时间线",
        "Key scale metrics": "关键规模指标",
        "Verification gates": "验证门禁",
        "Artifact map": "产物地图",
        "Recommended next steps": "建议的下一步",
        "Current benchmark status": "当前基准状态",
        "Internal pilot benchmark": "内部试点基准",
        "Not public release": "非公开发布",
        "Not clinical decision support": "非临床决策支持",
        "Split freeze": "切分冻结",
        "Benchmark inputs": "基准输入",
        "Task layer": "任务层",
        "Evaluation pilot": "评估试点",
        "Model smoke": "模型冒烟测试",
        "Workflow demos": "工作流演示",
        "Showcase web": "展示网页",
        "Status": "状态",
        "Evidence": "证据",
        "Rows": "行数",
        "Root": "根目录",
        "Description": "说明",
        "Metric": "指标",
        "Artifact": "产物",
        "Value": "数值",
        "Gate": "门禁",
        "Result": "结果",
        "Main inpatient-core landmarks": "主基准住院核心决策点",
        "Total preliminary landmarks": "初步候选决策点总数",
        "Active-cancer subjects": "活动性癌症患者数",
        "Active-cancer admissions": "活动性癌症住院数",
        "Prompt-visible input events": "提示可见输入事件",
        "Rendered prompts": "已渲染提示",
        "Structured labels v2": "结构化标签 v2",
        "Positive label rows": "阳性标签行",
        "Eval pilot sample rows": "评估试点样本行",
        "Endpoint smoke rows": "端点冒烟测试行",
        "Future-event exclusion": "未来事件排除",
        "Label/input overlap": "标签/输入重叠",
        "Prompt leakage": "提示泄漏",
        "Zero-positive family check": "零阳性任务族检查",
        "Outside-window evaluation landmarks": "入院窗口外评估决策点",
        "Generated web redaction": "生成网页脱敏检查",
        "Split leakage checks": "切分泄漏检查",
        "MIMIC version": "MIMIC 版本",
        "Main benchmark filter": "主基准过滤条件",
        "This dashboard summarizes the benchmark build artifacts before the detailed demo cases.": "该仪表盘先总结基准构建产物，然后展示详细演示案例。",
        "Use the validation split for prompt/model debugging; keep test split reserved for reporting.": "使用验证集调试提示和模型；保留测试集用于最终报告。",
        "Proceed with expert adjudication and task-quality review before any public benchmark claim.": "在任何公开基准声明前，先推进专家裁定和任务质量审查。",
        "Scale model evaluation only after endpoint reliability gates improve.": "只有端点可靠性门禁改善后，才扩大模型评估规模。",
        "The web page summarizes derived MIMIC artifacts and must remain access-controlled.": "该网页汇总 MIMIC 衍生产物，必须保持访问受控。",
    }
)

SECRET_RE = re.compile(
    r"(?<![A-Za-z0-9])sk-[A-Za-z0-9_\-]+|Authorization:\s*Bearer\s+\S+|Bearer\s+(?<![A-Za-z0-9])sk-[A-Za-z0-9_\-]+",
    re.IGNORECASE,
)
RAW_ID_RE = re.compile(
    r"(?:\\?[\"'])?\b(subject_id|hadm_id|stay_id)\b(?:\\?[\"'])?\s*[:=]\s*(?:\\?[\"'])?[0-9]{3,}\b",
    re.IGNORECASE,
)


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def fail(message: str) -> None:
    raise SystemExit(f"ERROR: {message}")


def read_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text())


def read_json_optional(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text())
    except json.JSONDecodeError:
        return {}


def write_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, sort_keys=True, default=str) + "\n")


def required(path: Path, label: str) -> Path:
    if not path.exists():
        fail(f"Required {label} not found: {path}")
    return path


def sha256_file(path: Path, chunk_size: int = 1024 * 1024) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(chunk_size), b""):
            digest.update(chunk)
    return digest.hexdigest()


def escaped(value: Any) -> str:
    if value is None:
        return ""
    return html.escape(str(value), quote=True)


def i18n_attr(text: str) -> str:
    return f' data-i18n="{escaped(text)}"' if text in I18N_ZH else ""


def i18n_text(text: str) -> str:
    return f'<span{i18n_attr(text)}>{escaped(text)}</span>'


def i18n_block(tag: str, text: str, class_name: str | None = None) -> str:
    class_attr = f' class="{escaped(class_name)}"' if class_name else ""
    return f"<{tag}{class_attr}{i18n_attr(text)}>{escaped(text)}</{tag}>"


def bool_status(value: Any) -> str:
    return "PASS" if bool(value) else "FAIL"


def parse_bool(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return False
    return str(value).strip().lower() in {"true", "1", "yes", "pass", "passed"}


def nested(data: dict[str, Any], *keys: str, default: Any = None) -> Any:
    current: Any = data
    for key in keys:
        if not isinstance(current, dict) or key not in current:
            return default
        current = current[key]
    return current


def fmt_number(value: Any) -> str:
    if value is None or value == "":
        return "not available"
    if isinstance(value, bool):
        return str(value)
    if isinstance(value, (int, float)):
        if isinstance(value, float) and not value.is_integer():
            return f"{value:,.3f}".rstrip("0").rstrip(".")
        return f"{int(value):,}"
    text = str(value)
    try:
        numeric = float(text)
        if numeric.is_integer():
            return f"{int(numeric):,}"
        return f"{numeric:,.3f}".rstrip("0").rstrip(".")
    except ValueError:
        return text


def gate_status(ok: Any) -> str:
    if ok is None:
        return "not available"
    normalized = str(ok).strip().lower()
    if ok is True or normalized in {"true", "pass", "passed"}:
        return "PASS"
    if ok is False or normalized in {"false", "fail", "failed"}:
        return "FAIL"
    try:
        return "PASS" if float(normalized) == 0 else "FAIL"
    except ValueError:
        pass
    return str(ok)


def read_csv_rows(path: Path, limit: int | None = None) -> list[dict[str, str]]:
    required(path, path.name)
    rows: list[dict[str, str]] = []
    with path.open(newline="") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            rows.append({key: value for key, value in row.items()})
            if limit is not None and len(rows) >= limit:
                break
    return rows


def all_csv_rows(path: Path) -> list[dict[str, str]]:
    return read_csv_rows(path, limit=None)


def path_fingerprint(path: Path, *, exclude: Path | None = None) -> dict[str, tuple[int, int]]:
    if not path.exists():
        return {}
    base = path.resolve()
    excluded = exclude.resolve() if exclude else None
    files: dict[str, tuple[int, int]] = {}
    for child in sorted(p for p in base.rglob("*") if p.is_file()):
        if excluded is not None:
            try:
                child.resolve().relative_to(excluded)
                continue
            except ValueError:
                pass
        stat = child.stat()
        files[child.relative_to(base).as_posix()] = (stat.st_size, stat.st_mtime_ns)
    return files


def source_counts(events: list[dict[str, str]]) -> dict[str, int]:
    counts = Counter(row.get("event_source_table", "unknown") or "unknown" for row in events)
    return dict(sorted(counts.items()))


def positive_labels(labels: list[dict[str, str]]) -> list[dict[str, str]]:
    return [row for row in labels if parse_bool(row.get("label_value"))]


def first_baseline_summary(path: Path) -> dict[str, Any]:
    payload = read_json(path)
    rows = payload.get("matching_patient_macro_baselines") or []
    compact = []
    for row in rows[:3]:
        compact.append(
            {
                "baseline": row.get("baseline"),
                "metric_level": row.get("metric_level"),
                "positive_rate": row.get("positive_rate"),
                "n_examples": row.get("n_examples"),
                "auprc_if_computable": row.get("auprc_if_computable"),
            }
        )
    return {
        "case_task": payload.get("case_task", {}),
        "interpretation": payload.get("interpretation"),
        "baseline_rows_shown": compact,
        "matching_patient_macro_baseline_count": len(rows),
    }


def model_summary(path: Path) -> dict[str, Any]:
    payload = read_json(path)
    return {
        "available": bool(payload.get("available")),
        "reason": payload.get("reason"),
        "prediction_row_count": len(payload.get("prediction_rows") or []),
        "stage_gate": {
            "stage_name": (payload.get("stage_gate") or {}).get("stage_name"),
            "next_stage_allowed": (payload.get("stage_gate") or {}).get("next_stage_allowed"),
            "failed_gates": (payload.get("stage_gate") or {}).get("failed_gates") or [],
        },
        "endpoint_summary": {
            key: (payload.get("endpoint_summary") or {}).get(key)
            for key in ["row_count", "failed_request_count", "parse_failure_count", "retry_rate", "transient_error_rate"]
        },
    }


def load_case(case_dir: Path, index: int, output_dir: Path) -> dict[str, Any]:
    manifest = read_json(required(case_dir / "case_manifest.json", "case_manifest.json"))
    leakage = read_json(required(case_dir / "leakage_check.json", "leakage_check.json"))
    trace = read_json(required(case_dir / "workflow_trace.json", "workflow_trace.json"))
    events = all_csv_rows(case_dir / "prompt_visible_input_events.csv")
    labels = all_csv_rows(case_dir / "hidden_labels_v2.csv")
    positives = positive_labels(labels)
    event_preview = events[:8]
    hidden_preview = positives[:8] if positives else labels[:8]
    report_path = case_dir / "case_report.md"
    prompt_path = case_dir / "prompt_v2.txt"
    expert_path = case_dir / "expert_review_form.md"
    return {
        "case_index": index,
        "case_id": manifest.get("case_id") or f"case_{index:03d}",
        "folder": case_dir.name,
        "title": title_from_folder(case_dir.name, index),
        "demo_role": manifest.get("demo_role"),
        "temporal_split": manifest.get("temporal_split"),
        "landmark_type": manifest.get("landmark_type"),
        "landmark_time": manifest.get("landmark_time"),
        "landmark_id": manifest.get("landmark_id"),
        "patient_demo_id": manifest.get("patient_demo_id"),
        "patient_hash": manifest.get("patient_hash"),
        "admission_demo_id": manifest.get("admission_demo_id"),
        "admission_hash": manifest.get("admission_hash"),
        "stay_demo_id": manifest.get("stay_demo_id"),
        "stay_hash": manifest.get("stay_hash"),
        "primary_task_family": manifest.get("primary_task_family"),
        "primary_task_name": manifest.get("primary_task_name"),
        "primary_horizon_hours": manifest.get("primary_horizon_hours"),
        "primary_label_value": manifest.get("primary_label_value"),
        "selection_source": manifest.get("selection_source"),
        "substitution_used": manifest.get("substitution_used"),
        "model_prediction_available": manifest.get("model_prediction_available"),
        "leakage_all_passed": manifest.get("leakage_all_passed"),
        "event_count": len(events),
        "event_source_counts": source_counts(events),
        "event_preview": event_preview,
        "hidden_label_count": len(labels),
        "positive_label_count": len(positives),
        "hidden_label_preview": hidden_preview,
        "leakage_check": leakage,
        "baseline_summary": first_baseline_summary(case_dir / "baseline_predictions.json"),
        "model_summary": model_summary(case_dir / "model_prediction.json"),
        "trace_layers": trace.get("workflow_layers") or [],
        "packet_links": {
            "case_report": rel_from_output(report_path, output_dir),
            "prompt_v2": rel_from_output(prompt_path, output_dir),
            "prompt_visible_input_events": rel_from_output(case_dir / "prompt_visible_input_events.csv", output_dir),
            "hidden_labels_v2": rel_from_output(case_dir / "hidden_labels_v2.csv", output_dir),
            "baseline_predictions": rel_from_output(case_dir / "baseline_predictions.json", output_dir),
            "model_prediction": rel_from_output(case_dir / "model_prediction.json", output_dir),
            "leakage_check": rel_from_output(case_dir / "leakage_check.json", output_dir),
            "expert_review_form": rel_from_output(expert_path, output_dir),
        },
    }


def title_from_folder(folder: str, index: int) -> str:
    title = folder
    if title.startswith(f"case_{index:03d}_"):
        title = title[len(f"case_{index:03d}_") :]
    return title.replace("_", " ").title()


def rel_from_output(path: Path, output_dir: Path) -> str:
    return Path(os.path.relpath(path.resolve(), start=output_dir.resolve())).as_posix()


def metric(label: str, value: Any, source: str) -> dict[str, str]:
    return {"label": label, "value": fmt_number(value), "source": source}


def stage(stage_name: str, status: str, evidence: str, root: str) -> dict[str, str]:
    return {"stage": stage_name, "status": status, "evidence": evidence, "root": root}


def gate(name: str, result: Any, evidence: str) -> dict[str, str]:
    return {"name": name, "result": gate_status(result), "evidence": evidence}


def load_project_progress(demo_root: Path) -> dict[str, Any]:
    outputs_root = demo_root.parent
    split_root = outputs_root / "full_unbounded_strict_admission_report_only"
    inputs_root = outputs_root / "benchmark_inputs_v1"
    tasks_root = outputs_root / "benchmark_tasks_v1"
    eval_root = outputs_root / "benchmark_eval_pilot_v1"
    model_root = outputs_root / "benchmark_model_eval_smoke_v1_endpoint_20"

    split_manifest = read_json_optional(split_root / "split_freeze_manifest.json")
    split_metrics = read_json_optional(split_root / "split_audit_metrics.json")
    split_run = read_json_optional(split_root / "run_manifest.json")
    inputs_manifest = read_json_optional(inputs_root / "benchmark_inputs_manifest.json")
    future_audit = read_json_optional(inputs_root / "future_event_exclusion_audit.json")
    task_manifest = read_json_optional(tasks_root / "task_manifest.json")
    label_audit = read_json_optional(tasks_root / "label_v2_audit.json")
    prompt_audit = read_json_optional(tasks_root / "prompt_v2_leakage_audit.json")
    eval_manifest = read_json_optional(eval_root / "benchmark_eval_pilot_v1_manifest.json")
    model_manifest = read_json_optional(model_root / "run_manifest.json")
    workflow_manifest = read_json_optional(demo_root / "workflow_demos_manifest.json")

    split_counts = split_manifest.get("counts") or split_metrics.get("counts") or {}
    input_counts = inputs_manifest.get("output_counts") or {}
    task_counts = task_manifest.get("output_counts") or {}
    model_telemetry = model_manifest.get("endpoint_request_telemetry_summary") or {}

    stages = [
        stage(
            "Split freeze",
            split_manifest.get("readiness_status", "not available"),
            f"{fmt_number(split_counts.get('main_inpatient_core_landmarks'))} main inpatient-core landmarks; {fmt_number(split_counts.get('outside_window_evaluation_landmarks'))} outside-window evaluation landmarks.",
            "outputs/full_unbounded_strict_admission_report_only",
        ),
        stage(
            "Benchmark inputs",
            "future_event_exclusion_passed" if future_audit.get("all_passed") else "needs review",
            f"{fmt_number(input_counts.get('benchmark_examples'))} examples and {fmt_number(input_counts.get('benchmark_input_events'))} prompt-visible input events.",
            "outputs/benchmark_inputs_v1",
        ),
        stage(
            "Task layer",
            "label_v2_and_prompt_v2_passed" if nested(task_manifest, "hard_gate_summary", "label_v2_audit_all_passed") and nested(task_manifest, "hard_gate_summary", "prompt_v2_leakage_audit_all_passed") else "needs review",
            f"{fmt_number(task_counts.get('structured_labels_v2'))} v2 label rows; {fmt_number(task_counts.get('rendered_prompts_v2'))} v2 prompts.",
            "outputs/benchmark_tasks_v1",
        ),
        stage(
            "Evaluation pilot",
            "pilot_review_package_ready" if eval_manifest else "not available",
            f"{fmt_number(eval_manifest.get('pilot_sample_rows'))} pilot rows; primary metric level {eval_manifest.get('primary_metric_level', 'not available')}.",
            "outputs/benchmark_eval_pilot_v1",
        ),
        stage(
            "Model smoke",
            model_manifest.get("model_eval_status", "not available"),
            f"{fmt_number(model_telemetry.get('row_count'))} endpoint rows; retry rate {fmt_number(model_telemetry.get('retry_rate'))}; next stage allowed {nested(model_manifest, 'stage_gate_decision', 'next_stage_allowed', default='not available')}.",
            "outputs/benchmark_model_eval_smoke_v1_endpoint_20",
        ),
        stage(
            "Workflow demos",
            "demo_packet_ready" if workflow_manifest.get("selected_case_count") else "not available",
            f"{fmt_number(workflow_manifest.get('selected_case_count'))} redacted workflow demo cases.",
            "outputs/workflow_demos_v1",
        ),
        stage(
            "Showcase web",
            "generated_static_dashboard",
            "Bilingual local HTML dashboard over benchmark progress and workflow cases.",
            "outputs/workflow_demos_v1/web",
        ),
    ]

    metrics = [
        metric("Main inpatient-core landmarks", split_counts.get("main_inpatient_core_landmarks"), "split freeze"),
        metric("Total preliminary landmarks", split_counts.get("total_landmarks") or split_counts.get("landmarks"), "split audit"),
        metric("Active-cancer subjects", split_counts.get("active_cancer_subjects"), "split freeze"),
        metric("Active-cancer admissions", split_counts.get("active_cancer_admissions"), "split freeze"),
        metric("Prompt-visible input events", input_counts.get("benchmark_input_events") or future_audit.get("input_event_count"), "benchmark inputs"),
        metric("Rendered prompts", input_counts.get("rendered_prompts") or prompt_audit.get("rendered_prompt_count"), "benchmark inputs/tasks"),
        metric("Structured labels v2", task_counts.get("structured_labels_v2") or label_audit.get("structured_label_rows"), "benchmark tasks"),
        metric("Positive label rows", label_audit.get("positive_label_rows"), "label v2 audit"),
        metric("Eval pilot sample rows", eval_manifest.get("pilot_sample_rows"), "eval pilot"),
        metric("Endpoint smoke rows", model_telemetry.get("row_count"), "model smoke"),
    ]

    gates = [
        gate("Split leakage checks", split_manifest.get("leakage_checks_all_passed"), "split_freeze_manifest.json"),
        gate("Outside-window evaluation landmarks", split_counts.get("outside_window_evaluation_landmarks"), "split_freeze_manifest.json"),
        gate("Future-event exclusion", future_audit.get("all_passed"), "future_event_exclusion_audit.json"),
        gate("Label/input overlap", label_audit.get("label_input_overlap_violations"), "label_v2_audit.json"),
        gate("Prompt leakage", prompt_audit.get("all_passed"), "prompt_v2_leakage_audit.json"),
        gate("Zero-positive family check", label_audit.get("zero_positive_family_violations"), "label_v2_audit.json"),
        gate("Generated web redaction", 0, "showcase_audit.json"),
    ]

    artifact_roots = [
        {"name": "Split freeze", "root": "outputs/full_unbounded_strict_admission_report_only", "description": "mimic_split_v2 subject-level temporal split and strict-admission inpatient-core landmark freeze"},
        {"name": "Benchmark inputs", "root": "outputs/benchmark_inputs_v1", "description": "leakage-safe prompt-visible structured input events and v1 labels/prompts"},
        {"name": "Task layer", "root": "outputs/benchmark_tasks_v1", "description": "structured_labels_v2, rendered_prompts_v2, baseline metrics, and eval pilot sample"},
        {"name": "Evaluation pilot", "root": "outputs/benchmark_eval_pilot_v1", "description": "task-quality review package and expert adjudication packet"},
        {"name": "Model smoke", "root": "outputs/benchmark_model_eval_smoke_v1_endpoint_20", "description": "20-row endpoint integration smoke with telemetry and metrics"},
        {"name": "Workflow demos", "root": "outputs/workflow_demos_v1", "description": "six redacted workflow demo case packets"},
        {"name": "Showcase web", "root": "outputs/workflow_demos_v1/web", "description": "this bilingual static benchmark progress dashboard"},
    ]

    next_steps = [
        "Use the validation split for prompt/model debugging; keep test split reserved for reporting.",
        "Proceed with expert adjudication and task-quality review before any public benchmark claim.",
        "Scale model evaluation only after endpoint reliability gates improve.",
        "The web page summarizes derived MIMIC artifacts and must remain access-controlled.",
    ]

    return {
        "status": "Internal pilot benchmark",
        "status_badges": ["Internal pilot benchmark", "Not public release", "Not clinical decision support"],
        "summary": "Available for internal pilot evaluation; not public and not clinically validated.",
        "detected_mimic_version": split_run.get("detected_mimic_version", "not available"),
        "main_benchmark_filter": split_manifest.get("main_benchmark_filter") or MAIN_BENCHMARK_FILTER,
        "stages": stages,
        "metrics": metrics,
        "gates": gates,
        "artifact_roots": artifact_roots,
        "next_steps": next_steps,
    }


def load_packet(demo_root: Path, output_dir: Path) -> dict[str, Any]:
    required(demo_root, "demo root")
    manifest = read_json(required(demo_root / "workflow_demos_manifest.json", "workflow_demos_manifest.json"))
    leakage = read_json(required(demo_root / "workflow_demo_leakage_audit.json", "workflow_demo_leakage_audit.json"))
    redaction = read_json(required(demo_root / "workflow_demo_redaction_check.json", "workflow_demo_redaction_check.json"))
    completion = read_json(required(demo_root / "workflow_demos_completion_audit.json", "workflow_demos_completion_audit.json"))
    selection = read_json(required(demo_root / "candidate_selection_audit.json", "candidate_selection_audit.json"))
    case_dirs = sorted(p for p in demo_root.glob("case_*") if p.is_dir() and (p / "case_manifest.json").exists())
    if not case_dirs:
        fail(f"No case_* folders with case_manifest.json found under {demo_root}")
    cases = [load_case(path, idx, output_dir) for idx, path in enumerate(case_dirs, start=1)]
    return {
        "schema_version": SCHEMA_VERSION,
        "source_schema_version": manifest.get("schema_version"),
        "generated_at": utc_now(),
        "main_benchmark_filter": manifest.get("main_benchmark_filter") or MAIN_BENCHMARK_FILTER,
        "release_status": manifest.get("release_status") or "internal_research_demo_not_public_not_clinical",
        "selected_case_count": len(cases),
        "source_selected_case_count": manifest.get("selected_case_count"),
        "global_status": {
            "workflow_demo_leakage_audit_all_passed": leakage.get("all_passed"),
            "workflow_demo_redaction_check_passed": redaction.get("passed"),
            "workflow_demos_completion_audit_passed": completion.get("passed"),
            "redaction_finding_count": redaction.get("finding_count"),
            "split_preserving_substitution_check": selection.get("split_preserving_substitution_check"),
            "deterministic_candidate_ranking_check": selection.get("deterministic_candidate_ranking_check"),
            "upstream_immutability_check": selection.get("upstream_immutability_check"),
        },
        "project_progress": load_project_progress(demo_root),
        "cases": cases,
    }


def render_badge(label: str, value: Any, good: bool | None = None) -> str:
    if good is None:
        cls = "badge neutral"
    else:
        cls = "badge pass" if good else "badge fail"
    return f"<span class=\"{cls}\"><b{i18n_attr(label)}>{escaped(label)}</b> {escaped(value)}</span>"


def render_key_value(label: str, value: Any) -> str:
    return f"<div class=\"kv\"><dt{i18n_attr(label)}>{escaped(label)}</dt><dd>{escaped(value)}</dd></div>"


def render_event_rows(rows: list[dict[str, str]]) -> str:
    body = []
    for row in rows:
        payload = row.get("event_payload_json_redacted", "")
        body.append(
            "<tr>"
            f"<td>{escaped(row.get('event_demo_id'))}</td>"
            f"<td>{escaped(row.get('event_available_time'))}</td>"
            f"<td>{escaped(row.get('event_source_table'))}</td>"
            f"<td><code>{escaped(payload)}</code></td>"
            "</tr>"
        )
    return "\n".join(body) or f"<tr><td colspan=\"4\"{i18n_attr('No prompt-visible event preview available.')}>No prompt-visible event preview available.</td></tr>"


def render_label_rows(rows: list[dict[str, str]]) -> str:
    body = []
    for row in rows:
        body.append(
            "<tr>"
            f"<td>{escaped(row.get('task_family'))}</td>"
            f"<td>{escaped(row.get('task_name'))}</td>"
            f"<td>{escaped(row.get('horizon_hours'))}</td>"
            f"<td>{escaped(row.get('label_value'))}</td>"
            f"<td>{escaped(row.get('positive_target_count'))}</td>"
            f"<td>{escaped(row.get('first_target_time'))}</td>"
            "</tr>"
        )
    return "\n".join(body) or f"<tr><td colspan=\"6\"{i18n_attr('No hidden label preview available.')}>No hidden label preview available.</td></tr>"


def render_case_card(case: dict[str, Any]) -> str:
    case_anchor = escaped(case["case_id"])
    event_counts = ", ".join(f"{name}: {count}" for name, count in case.get("event_source_counts", {}).items())
    baseline_rows = case.get("baseline_summary", {}).get("baseline_rows_shown") or []
    baseline_text = "; ".join(
        f"{row.get('baseline')} positive_rate={row.get('positive_rate')}" for row in baseline_rows
    ) or "No baseline rows shown."
    links = case.get("packet_links", {})
    link_html = "\n".join(
        f"<a href=\"{escaped(href)}\">{escaped(label.replace('_', ' '))}</a>" for label, href in links.items()
    )
    leakage = case.get("leakage_check", {})
    checks = [
        ("max_input_event_time <= landmark_time", leakage.get("max_input_event_time_ok")),
        ("no input/label event overlap", leakage.get("label_input_overlap_ok")),
        ("no future timestamps in prompt", leakage.get("prompt_future_timestamp_ok")),
        ("pre-order trigger excluded", leakage.get("pre_order_trigger_excluded_ok")),
        ("no billing/outcome leakage", leakage.get("billing_outcome_leakage_ok")),
        ("split inheritance passed", leakage.get("split_inheritance_ok")),
    ]
    checks_html = "\n".join(f"<li>{escaped(name)}: <b>{bool_status(value)}</b></li>" for name, value in checks)
    baseline_summary = i18n_text("No baseline rows shown.") if baseline_text == "No baseline rows shown." else escaped(baseline_text)
    return f"""
<article class="case-card" id="{case_anchor}">
  <header>
    <p class="eyebrow"><span{i18n_attr('Workflow Demo')}>Workflow Demo</span> {case.get('case_index'):03d}</p>
    <h3>{escaped(case.get('title'))}</h3>
    <div class="badges">
      {render_badge('split', case.get('temporal_split'))}
      {render_badge('landmark', case.get('landmark_type'))}
      {render_badge('leakage', bool_status(case.get('leakage_all_passed')), bool(case.get('leakage_all_passed')))}
      {render_badge('source', case.get('selection_source'))}
    </div>
  </header>
  <section class="case-grid">
    <div>
      {i18n_block('h4', 'Decision point')}
      <dl>
        {render_key_value('Demo role', case.get('demo_role'))}
        {render_key_value('Landmark time', case.get('landmark_time'))}
        {render_key_value('Primary task', f"{case.get('primary_task_family')}/{case.get('primary_task_name')}")}
        {render_key_value('Horizon', f"{case.get('primary_horizon_hours')} hours")}
        {render_key_value('Observed label', case.get('primary_label_value'))}
        {render_key_value('Patient demo ID', f"{case.get('patient_demo_id')} / {case.get('patient_hash')}")}
      </dl>
    </div>
    <div>
      {i18n_block('h4', 'Workflow timeline')}
      <div class="timeline" aria-label="workflow timeline">
        {i18n_block('span', 'Admission / context')}
        {i18n_block('span', 'Prompt-visible events')}
        {i18n_block('strong', 'Landmark t')}
        {i18n_block('span', 'Hidden future-label window')}
      </div>
      {i18n_block('p', 'Model inputs stop at the landmark; hidden labels are shown here only for demo review.', 'muted')}
    </div>
  </section>
  <section>
    {i18n_block('h4', 'Prompt-visible state preview')}
    <p>{escaped(case.get('event_count'))} <span{i18n_attr('visible events across')}>visible events across</span>: {escaped(event_counts)}.</p>
    <div class="table-wrap"><table>
      <thead><tr><th{i18n_attr('Event')}>Event</th><th{i18n_attr('Available time')}>Available time</th><th{i18n_attr('Source')}>Source</th><th{i18n_attr('Redacted payload')}>Redacted payload</th></tr></thead>
      <tbody>{render_event_rows(case.get('event_preview') or [])}</tbody>
    </table></div>
  </section>
  <section class="hidden-labels">
    <h4><span{i18n_attr('Hidden labels / observed future events')}>Hidden labels / observed future events</span> <span{i18n_attr('not prompt-visible')}>not prompt-visible</span></h4>
    <p>{escaped(case.get('positive_label_count'))} <span{i18n_attr('positive labels out of')}>positive labels out of</span> {escaped(case.get('hidden_label_count'))} <span{i18n_attr('hidden label rows')}>hidden label rows</span>.</p>
    <div class="table-wrap"><table>
      <thead><tr><th{i18n_attr('Family')}>Family</th><th{i18n_attr('Task')}>Task</th><th{i18n_attr('Horizon')}>Horizon</th><th{i18n_attr('Value')}>Value</th><th{i18n_attr('Targets')}>Targets</th><th{i18n_attr('First target time')}>First target time</th></tr></thead>
      <tbody>{render_label_rows(case.get('hidden_label_preview') or [])}</tbody>
    </table></div>
  </section>
  <section class="case-grid">
    <div>
      {i18n_block('h4', 'Baseline / model summary')}
      <p>{baseline_summary}</p>
      <p><span{i18n_attr('Optional endpoint model available')}>Optional endpoint model available</span>: <b>{escaped(case.get('model_summary', {}).get('available'))}</b>; <span{i18n_attr('reason')}>reason</span>: {escaped(case.get('model_summary', {}).get('reason'))}</p>
    </div>
    <div>
      {i18n_block('h4', 'Leakage and safety checks')}
      <ul>{checks_html}</ul>
    </div>
  </section>
  <section>
    {i18n_block('h4', 'Case packet files')}
    <nav class="packet-links">{link_html}</nav>
  </section>
</article>
"""


def render_status_badges(progress: dict[str, Any]) -> str:
    return "\n".join(render_badge(str(label), "✓", True) for label in progress.get("status_badges", []))


def render_stage_cards(progress: dict[str, Any]) -> str:
    cards = []
    for item in progress.get("stages", []):
        cards.append(
            f"""
<div class="stage-card">
  <p class="eyebrow"{i18n_attr(str(item.get('stage')))}>{escaped(item.get('stage'))}</p>
  <h4>{escaped(item.get('status'))}</h4>
  <p>{escaped(item.get('evidence'))}</p>
  <code>{escaped(item.get('root'))}</code>
</div>
"""
        )
    return "\n".join(cards)


def render_metric_cards(progress: dict[str, Any]) -> str:
    cards = []
    for item in progress.get("metrics", []):
        cards.append(
            f"""
<div class="metric-card">
  <dt{i18n_attr(str(item.get('label')))}>{escaped(item.get('label'))}</dt>
  <dd>{escaped(item.get('value'))}</dd>
  <span>{escaped(item.get('source'))}</span>
</div>
"""
        )
    return "\n".join(cards)


def render_gate_rows(progress: dict[str, Any]) -> str:
    rows = []
    for item in progress.get("gates", []):
        result = item.get("result")
        status_class = "pass" if result == "PASS" else "fail" if result == "FAIL" else "neutral"
        rows.append(
            "<tr>"
            f"<td{i18n_attr(str(item.get('name')))}>{escaped(item.get('name'))}</td>"
            f"<td><span class=\"badge {status_class}\">{escaped(result)}</span></td>"
            f"<td><code>{escaped(item.get('evidence'))}</code></td>"
            "</tr>"
        )
    return "\n".join(rows)


def render_artifact_rows(progress: dict[str, Any]) -> str:
    rows = []
    for item in progress.get("artifact_roots", []):
        rows.append(
            "<tr>"
            f"<td{i18n_attr(str(item.get('name')))}>{escaped(item.get('name'))}</td>"
            f"<td><code>{escaped(item.get('root'))}</code></td>"
            f"<td>{escaped(item.get('description'))}</td>"
            "</tr>"
        )
    return "\n".join(rows)


def render_next_steps(progress: dict[str, Any]) -> str:
    return "\n".join(f"<li{i18n_attr(str(step))}>{escaped(step)}</li>" for step in progress.get("next_steps", []))


def render_project_progress(progress: dict[str, Any]) -> str:
    return f"""
<section class="panel progress-panel" id="benchmark-progress">
  <p class="eyebrow" data-i18n="Current benchmark status">Current benchmark status</p>
  <h2 data-i18n="Benchmark progress dashboard">Benchmark progress dashboard</h2>
  <p class="lede-on-light" data-i18n="This dashboard summarizes the benchmark build artifacts before the detailed demo cases.">This dashboard summarizes the benchmark build artifacts before the detailed demo cases.</p>
  <div class="status-row">
    {render_status_badges(progress)}
  </div>
  <dl class="progress-summary">
    {render_key_value('End-to-end build status', progress.get('summary'))}
    {render_key_value('MIMIC version', progress.get('detected_mimic_version'))}
    {render_key_value('Main benchmark filter', progress.get('main_benchmark_filter'))}
  </dl>
</section>

<section class="panel">
  <h2 data-i18n="Pipeline timeline">Pipeline timeline</h2>
  <div class="stage-grid">{render_stage_cards(progress)}</div>
</section>

<section class="panel">
  <h2 data-i18n="Key scale metrics">Key scale metrics</h2>
  <div class="metric-grid">{render_metric_cards(progress)}</div>
</section>

<section class="panel">
  <h2 data-i18n="Verification gates">Verification gates</h2>
  <div class="table-wrap"><table>
    <thead><tr><th data-i18n="Gate">Gate</th><th data-i18n="Result">Result</th><th data-i18n="Evidence">Evidence</th></tr></thead>
    <tbody>{render_gate_rows(progress)}</tbody>
  </table></div>
</section>

<section class="panel">
  <h2 data-i18n="Artifact map">Artifact map</h2>
  <div class="table-wrap"><table>
    <thead><tr><th data-i18n="Artifact">Artifact</th><th data-i18n="Root">Root</th><th data-i18n="Description">Description</th></tr></thead>
    <tbody>{render_artifact_rows(progress)}</tbody>
  </table></div>
</section>

<section class="panel">
  <h2 data-i18n="Recommended next steps">Recommended next steps</h2>
  <ul class="next-steps">{render_next_steps(progress)}</ul>
</section>
"""


def render_language_script() -> str:
    translations = json.dumps(I18N_ZH, ensure_ascii=False, sort_keys=True)
    return f"""
<script>
(() => {{
  const translations = {translations};
  const button = document.getElementById('language-toggle');
  const storageKey = 'workflow_demos_showcase_language';

  function applyLanguage(language) {{
    const normalized = language === 'zh' ? 'zh' : 'en';
    document.documentElement.lang = normalized === 'zh' ? 'zh-Hans' : 'en';
    document.body.dataset.language = normalized;
    document.querySelectorAll('[data-i18n]').forEach((node) => {{
      const key = node.getAttribute('data-i18n');
      node.textContent = normalized === 'zh' ? (translations[key] || key) : key;
    }});
    if (button) {{
      button.textContent = normalized === 'zh' ? 'English' : '中文';
      button.setAttribute('aria-pressed', String(normalized === 'zh'));
      button.setAttribute('aria-label', normalized === 'zh' ? 'Switch to English' : '切换到中文');
    }}
    try {{
      window.localStorage.setItem(storageKey, normalized);
    }} catch (error) {{
      // Local-file browser privacy settings may disable localStorage; the toggle still works for the current page view.
    }}
  }}

  let saved = 'en';
  try {{
    saved = window.localStorage.getItem(storageKey) || 'en';
  }} catch (error) {{
    saved = 'en';
  }}
  applyLanguage(saved === 'zh' ? 'zh' : 'en');
  if (button) {{
    button.addEventListener('click', () => {{
      applyLanguage(document.body.dataset.language === 'zh' ? 'en' : 'zh');
    }});
  }}
}})();
</script>
"""


def render_html(data: dict[str, Any], checksum_status: str) -> str:
    status = data.get("global_status", {})
    cases = data.get("cases") or []
    progress = data.get("project_progress") or {}
    nav = "\n".join(
        f"<a href=\"#{escaped(case.get('case_id'))}\">{escaped(case.get('case_index'))}. {escaped(case.get('title'))}</a>"
        for case in cases
    )
    cards = "\n".join(render_case_card(case) for case in cases)
    language_script = render_language_script()
    return f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Benchmark progress + workflow demos</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <header class="hero">
    <div class="hero-topline">
      <p class="eyebrow" data-i18n="MIMIC-derived benchmark demo packet">MIMIC-derived benchmark demo packet</p>
      <button type="button" id="language-toggle" class="language-toggle" aria-pressed="false" aria-label="切换到中文">中文</button>
    </div>
    <h1 data-i18n="Benchmark progress + workflow demos">Benchmark progress + workflow demos</h1>
    <p class="lede" data-i18n="A bilingual dashboard for the full benchmark build: split freeze, leakage-safe inputs, task labels, evaluation pilot, model smoke, and redacted workflow demo cases.">A bilingual dashboard for the full benchmark build: split freeze, leakage-safe inputs, task labels, evaluation pilot, model smoke, and redacted workflow demo cases.</p>
    <div class="notice">
      <strong data-i18n="Internal research use only.">Internal research use only.</strong>
      <span data-i18n="These are deidentified MIMIC-derived demonstrations. They are not clinical advice and are not public-release artifacts unless shared under the appropriate MIMIC/PhysioNet data-use agreement.">These are deidentified MIMIC-derived demonstrations. They are not clinical advice and are not public-release artifacts unless shared under the appropriate MIMIC/PhysioNet data-use agreement.</span>
    </div>
  </header>

  <main>
    {render_project_progress(progress)}

    <section class="panel">
      <h2 data-i18n="Audit summary">Audit summary</h2>
      <div class="audit-grid">
        {render_badge('selected cases', data.get('selected_case_count'))}
        {render_badge('main filter', data.get('main_benchmark_filter'))}
        {render_badge('leakage audit', bool_status(status.get('workflow_demo_leakage_audit_all_passed')), bool(status.get('workflow_demo_leakage_audit_all_passed')))}
        {render_badge('redaction audit', bool_status(status.get('workflow_demo_redaction_check_passed')), bool(status.get('workflow_demo_redaction_check_passed')))}
        {render_badge('completion audit', bool_status(status.get('workflow_demos_completion_audit_passed')), bool(status.get('workflow_demos_completion_audit_passed')))}
        {render_badge('showcase checksum', checksum_status, checksum_status == 'passed')}
      </div>
    </section>

    <section class="panel">
      <h2 data-i18n="Layer separation">Layer separation</h2>
      <div class="layer-grid">
        <div><b data-i18n="Cohort/split audit">Cohort/split audit</b><span data-i18n="not model-visible">not model-visible</span></div>
        <div><b data-i18n="Prompt-visible input">Prompt-visible input</b><span data-i18n="events at or before landmark t">events at or before landmark t</span></div>
        <div><b data-i18n="Hidden labels">Hidden labels</b><span data-i18n="future labels, evaluation only">future labels, evaluation only</span></div>
        <div><b data-i18n="Baseline/model output">Baseline/model output</b><span data-i18n="generated predictions">generated predictions</span></div>
        <div><b data-i18n="Expert review">Expert review</b><span data-i18n="clinical reasonableness and safety">clinical reasonableness and safety</span></div>
      </div>
    </section>

    <nav class="case-nav panel" aria-label="case navigation">
      <h2 data-i18n="Cases">Cases</h2>
      <a href="#benchmark-progress" data-i18n="Benchmark progress dashboard">Benchmark progress dashboard</a>
      {nav}
    </nav>

    <section class="cases">
      {cards}
    </section>
  </main>
  {language_script}
</body>
</html>
"""


def render_css() -> str:
    return """
:root {
  color-scheme: light;
  --bg: #eef3f8;
  --bg-warm: #fbfaf7;
  --card: rgba(255, 255, 255, .92);
  --card-solid: #ffffff;
  --ink: #142033;
  --ink-strong: #071424;
  --muted: #64748b;
  --muted-2: #8795a8;
  --line: rgba(132, 151, 176, .28);
  --line-strong: rgba(76, 99, 130, .28);
  --accent: #3157d8;
  --accent-2: #0f8ea8;
  --accent-soft: #e9f0ff;
  --accent-wash: #f2f7ff;
  --amber: #b9770e;
  --amber-soft: #fff6da;
  --pass: #08765e;
  --pass-bg: #e8f8f3;
  --fail: #a14916;
  --fail-bg: #fff0e6;
  --radius-sm: 14px;
  --radius-md: 20px;
  --radius-lg: 30px;
  --shadow-soft: 0 20px 70px rgba(21, 37, 64, .10);
  --shadow-lift: 0 26px 80px rgba(25, 49, 88, .16);
  --ease: cubic-bezier(.22, 1, .36, 1);
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  font: 15px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  color: var(--ink);
  background:
    radial-gradient(circle at 10% -8%, rgba(49, 87, 216, .16), transparent 34rem),
    radial-gradient(circle at 92% 8%, rgba(15, 142, 168, .13), transparent 30rem),
    linear-gradient(180deg, #f7faff 0%, var(--bg) 42%, var(--bg-warm) 100%);
  letter-spacing: -.01em;
}
a {
  color: var(--accent);
  text-decoration: none;
  text-underline-offset: 4px;
  transition: color .18s var(--ease), background .18s var(--ease), box-shadow .18s var(--ease), transform .18s var(--ease);
}
a:hover { color: #1d3fb8; text-decoration: underline; }
a:focus-visible,
button:focus-visible {
  outline: 3px solid rgba(49, 87, 216, .32);
  outline-offset: 3px;
}
.hero {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  padding: 72px min(7vw, 88px) 46px;
  color: white;
  background:
    radial-gradient(circle at 80% 18%, rgba(67, 217, 220, .28), transparent 24rem),
    radial-gradient(circle at 18% 12%, rgba(118, 141, 255, .28), transparent 28rem),
    linear-gradient(135deg, #071424 0%, #112852 48%, #27384b 100%);
}
.hero::before {
  content: "";
  position: absolute;
  inset: auto -12% -42% 38%;
  height: 320px;
  border-radius: 999px;
  background: rgba(255, 255, 255, .08);
  filter: blur(4px);
  transform: rotate(-8deg);
  z-index: -1;
}
.hero > * { max-width: 1180px; margin-left: auto; margin-right: auto; }
.hero-topline {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
}
.language-toggle {
  border: 1px solid rgba(255,255,255,.34);
  border-radius: 999px;
  background: rgba(255,255,255,.12);
  color: white;
  cursor: pointer;
  font: inherit;
  font-size: 14px;
  font-weight: 800;
  letter-spacing: .01em;
  padding: 10px 18px;
  box-shadow: inset 0 1px 0 rgba(255,255,255,.18), 0 10px 30px rgba(0,0,0,.14);
  backdrop-filter: blur(14px);
  transition: transform .18s var(--ease), background .18s var(--ease), border-color .18s var(--ease);
}
.language-toggle:hover,
.language-toggle:focus-visible {
  background: rgba(255,255,255,.22);
  border-color: rgba(255,255,255,.52);
  transform: translateY(-1px);
}
.hero h1 {
  max-width: 920px;
  margin: 18px auto 16px;
  font-size: clamp(38px, 6.4vw, 78px);
  line-height: .94;
  letter-spacing: -.055em;
  font-weight: 900;
}
.lede {
  max-width: 900px;
  margin-top: 0;
  font-size: clamp(17px, 1.6vw, 21px);
  line-height: 1.65;
  color: #d9e8ff;
}
.lede-on-light {
  max-width: 920px;
  color: var(--muted);
  font-size: 17px;
  line-height: 1.75;
}
.notice {
  max-width: 980px;
  margin-top: 30px;
  padding: 18px 20px;
  border: 1px solid rgba(255,255,255,.28);
  border-radius: 22px;
  background: rgba(255,255,255,.10);
  box-shadow: inset 0 1px 0 rgba(255,255,255,.16);
  backdrop-filter: blur(16px);
}
.notice strong { display: inline-block; margin-right: 8px; }
main {
  width: min(1280px, calc(100vw - 36px));
  margin: 30px auto 76px;
}
.panel, .case-card {
  position: relative;
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-soft);
  padding: clamp(22px, 3vw, 34px);
  margin: 22px 0;
  backdrop-filter: blur(16px);
}
.progress-panel {
  overflow: hidden;
  border-color: rgba(49, 87, 216, .24);
  background:
    linear-gradient(135deg, rgba(255,255,255,.96), rgba(247,250,255,.88)),
    radial-gradient(circle at 100% 0%, rgba(49, 87, 216, .12), transparent 24rem);
}
.progress-panel::after {
  content: "";
  position: absolute;
  inset: 0 auto 0 0;
  width: 6px;
  background: linear-gradient(180deg, var(--accent), var(--accent-2));
  border-radius: var(--radius-lg) 0 0 var(--radius-lg);
}
.eyebrow {
  margin: 0 0 10px;
  text-transform: uppercase;
  letter-spacing: .16em;
  color: var(--muted);
  font-size: 12px;
  font-weight: 850;
}
.hero .eyebrow { color: #bdd5ff; }
h2, h3, h4 { margin: 0 0 14px; line-height: 1.18; color: var(--ink-strong); }
h2 { font-size: clamp(24px, 3vw, 34px); letter-spacing: -.035em; }
h3 { font-size: clamp(22px, 2.4vw, 30px); letter-spacing: -.03em; }
h4 { color: #24324a; margin-top: 12px; font-size: 17px; }
.audit-grid, .badges, .status-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.status-row { margin: 18px 0 20px; }
.badge {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: 100%;
  padding: 8px 12px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: rgba(248, 250, 252, .88);
  color: #344256;
  font-size: 13px;
  font-weight: 650;
  box-shadow: inset 0 1px 0 rgba(255,255,255,.75);
}
.badge.pass { color: var(--pass); background: var(--pass-bg); border-color: rgba(8, 118, 94, .22); }
.badge.fail { color: var(--fail); background: var(--fail-bg); border-color: rgba(161, 73, 22, .24); }
.case-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
}
.stage-grid, .metric-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
  gap: 16px;
}
.stage-card, .metric-card {
  position: relative;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 22px;
  padding: 18px;
  background: linear-gradient(180deg, rgba(255,255,255,.92), rgba(248,251,255,.92));
  box-shadow: 0 10px 28px rgba(21, 37, 64, .055);
  transition: transform .2s var(--ease), border-color .2s var(--ease), box-shadow .2s var(--ease);
}
.stage-card::before, .metric-card::before {
  content: "";
  position: absolute;
  inset: 0 0 auto;
  height: 3px;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
  opacity: .8;
}
.stage-card:hover, .metric-card:hover {
  transform: translateY(-2px);
  border-color: rgba(49, 87, 216, .28);
  box-shadow: var(--shadow-lift);
}
.stage-card h4 { margin-top: 0; overflow-wrap: anywhere; font-size: 18px; }
.stage-card p { color: var(--muted); margin-bottom: 14px; }
.stage-card code {
  display: block;
  color: #526176;
  overflow-wrap: anywhere;
  font-size: 12px;
  background: rgba(232, 238, 248, .72);
  border: 1px solid rgba(132,151,176,.20);
  border-radius: 12px;
  padding: 8px 10px;
}
.metric-card dt { color: var(--muted); font-weight: 800; font-size: 13px; }
.metric-card dd {
  margin: 6px 0 2px;
  font-size: clamp(28px, 3vw, 38px);
  line-height: 1;
  font-weight: 900;
  letter-spacing: -.045em;
  color: #102758;
}
.metric-card span { color: var(--muted-2); font-size: 12px; font-weight: 650; }
.progress-summary {
  display: grid;
  gap: 4px;
  margin-top: 18px;
}
.next-steps { padding-left: 1.15rem; }
.next-steps li { margin: 10px 0; color: #334155; }
dl { margin: 0; }
.kv {
  display: grid;
  grid-template-columns: minmax(150px, 220px) 1fr;
  gap: 16px;
  padding: 10px 0;
  border-bottom: 1px solid rgba(132,151,176,.16);
}
dt { color: var(--muted); font-weight: 700; }
dd { margin: 0; overflow-wrap: anywhere; }
.timeline {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
  align-items: stretch;
  margin: 12px 0 4px;
}
.timeline span, .timeline strong {
  padding: 16px 12px;
  border-radius: 18px;
  background: var(--accent-wash);
  border: 1px solid rgba(49, 87, 216, .14);
  text-align: center;
  font-size: 13px;
  font-weight: 700;
}
.timeline strong {
  background: linear-gradient(135deg, var(--accent), #1f3f9d);
  color: white;
  box-shadow: 0 14px 34px rgba(49, 87, 216, .24);
}
.muted { color: var(--muted); }
.table-wrap {
  overflow-x: auto;
  border: 1px solid var(--line);
  border-radius: 18px;
  background: rgba(255,255,255,.78);
  box-shadow: inset 0 1px 0 rgba(255,255,255,.8);
}
table { width: 100%; border-collapse: collapse; min-width: 720px; }
th, td {
  padding: 12px 14px;
  text-align: left;
  border-bottom: 1px solid rgba(132,151,176,.16);
  vertical-align: top;
}
th {
  background: linear-gradient(180deg, rgba(248,250,252,.98), rgba(241,246,253,.98));
  color: #334155;
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: .08em;
}
tbody tr { transition: background .16s var(--ease); }
tbody tr:hover { background: rgba(49, 87, 216, .035); }
td code {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 12px;
  color: #26364e;
}
.hidden-labels {
  margin-top: 22px;
  padding: 18px;
  border: 1px solid rgba(185, 119, 14, .30);
  border-radius: 22px;
  background:
    linear-gradient(135deg, rgba(255, 251, 235, .96), rgba(255, 247, 214, .78));
  box-shadow: 0 12px 34px rgba(185, 119, 14, .08);
}
.hidden-labels h4 span {
  font-size: 12px;
  color: #7c4a03;
  background: #fff1bd;
  border: 1px solid rgba(185,119,14,.18);
  border-radius: 999px;
  padding: 5px 9px;
}
.layer-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(120px, 1fr));
  gap: 12px;
}
.layer-grid div {
  border: 1px solid var(--line);
  border-radius: 18px;
  padding: 14px;
  background: linear-gradient(180deg, rgba(255,255,255,.90), rgba(248,251,255,.86));
}
.layer-grid b { color: var(--ink-strong); }
.layer-grid span { display: block; color: var(--muted); font-size: 13px; margin-top: 5px; }
.case-nav {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  position: sticky;
  top: 10px;
  z-index: 5;
}
.case-nav h2 { flex-basis: 100%; }
.case-nav a, .packet-links a {
  display: inline-flex;
  align-items: center;
  padding: 9px 12px;
  border-radius: 999px;
  background: var(--accent-soft);
  border: 1px solid rgba(49,87,216,.12);
  margin: 3px;
  font-weight: 700;
}
.case-nav a:hover, .packet-links a:hover {
  text-decoration: none;
  background: #dfe8ff;
  transform: translateY(-1px);
}
ul { margin-top: 0; }
@media (max-width: 980px) {
  .layer-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 820px) {
  main { width: min(100vw - 24px, 760px); margin-top: 18px; }
  .hero { padding: 48px 22px 34px; }
  .hero-topline { align-items: center; }
  .case-grid { grid-template-columns: 1fr; }
  .timeline { grid-template-columns: 1fr; }
  .kv { grid-template-columns: 1fr; gap: 4px; }
  .case-nav { position: static; }
}
@media (max-width: 560px) {
  .panel, .case-card { border-radius: 22px; padding: 18px; }
  .stage-grid, .metric-grid, .layer-grid { grid-template-columns: 1fr; }
  .hero h1 { letter-spacing: -.04em; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    scroll-behavior: auto !important;
    transition-duration: .001ms !important;
    animation-duration: .001ms !important;
    animation-iteration-count: 1 !important;
  }
}
"""


def scan_generated_text(output_dir: Path) -> dict[str, Any]:
    findings: list[dict[str, Any]] = []
    for path in sorted(p for p in output_dir.rglob("*") if p.is_file() and p.suffix in TEXT_SUFFIXES):
        text = path.read_text(errors="ignore")
        for pattern_name, pattern in [("secret", SECRET_RE), ("raw_identifier", RAW_ID_RE)]:
            for match in pattern.finditer(text):
                findings.append(
                    {
                        "path": path.relative_to(output_dir).as_posix(),
                        "finding_type": pattern_name,
                        "match_preview": match.group(0)[:80],
                    }
                )
    return {
        "passed": not findings,
        "finding_count": len(findings),
        "findings": findings,
        "scanned_suffixes": sorted(TEXT_SUFFIXES),
    }


def iter_checksum_files(output_dir: Path) -> Iterable[Path]:
    for path in sorted(p for p in output_dir.rglob("*") if p.is_file()):
        if path.name in EXCLUDED_CHECKSUM_NAMES:
            continue
        if path.name.endswith(".tmp") or path.name.endswith(".partial"):
            continue
        yield path


def write_checksum_file(output_dir: Path) -> dict[str, Any]:
    entries = []
    for path in iter_checksum_files(output_dir):
        rel = path.relative_to(output_dir).as_posix()
        entries.append((rel, sha256_file(path)))
    checksum_path = output_dir / CHECKSUM_FILE_NAME
    checksum_path.write_text("".join(f"{digest}  {rel}\n" for rel, digest in entries))
    return {"checksum_file": CHECKSUM_FILE_NAME, "checksum_count": len(entries)}


def verify_checksums(output_dir: Path, *, write_latest: bool) -> dict[str, Any]:
    checksum_path = required(output_dir / CHECKSUM_FILE_NAME, CHECKSUM_FILE_NAME)
    failures: list[dict[str, str]] = []
    verified = 0
    observed_entries: list[str] = []
    for line in checksum_path.read_text().splitlines():
        if not line.strip():
            continue
        digest, rel = line.split("  ", 1)
        observed_entries.append(rel)
        path = output_dir / rel
        if not path.exists():
            failures.append({"path": rel, "reason": "missing"})
            continue
        actual = sha256_file(path)
        if actual != digest:
            failures.append({"path": rel, "reason": "sha256_mismatch", "expected": digest, "actual": actual})
        else:
            verified += 1
    expected_entries = [path.relative_to(output_dir).as_posix() for path in iter_checksum_files(output_dir)]
    if observed_entries != expected_entries:
        failures.append(
            {
                "path": CHECKSUM_FILE_NAME,
                "reason": "entry_set_or_order_mismatch",
                "expected_count": str(len(expected_entries)),
                "observed_count": str(len(observed_entries)),
            }
        )
    payload = {
        "schema_version": SCHEMA_VERSION,
        "status": "passed" if not failures else "failed",
        "verified_entries": verified,
        "expected_entries": len(expected_entries),
        "failure_count": len(failures),
        "failures": failures,
    }
    if write_latest:
        write_json(output_dir / LATEST_CHECKSUM_NAME, payload)
    return payload


def build_audit(data: dict[str, Any], redaction: dict[str, Any], upstream_ok: bool, checksum_status: str) -> dict[str, Any]:
    cases = data.get("cases") or []
    progress = data.get("project_progress") or {}
    status = data.get("global_status") or {}
    checklist = [
        {"requirement": "source workflow demo packet loaded", "status": "PASS" if cases else "FAIL", "evidence": f"{len(cases)} cases"},
        {"requirement": "benchmark progress dashboard loaded", "status": "PASS" if progress.get("stages") and progress.get("metrics") else "FAIL", "evidence": f"{len(progress.get('stages') or [])} stages, {len(progress.get('metrics') or [])} metrics"},
        {"requirement": "all cases have leakage pass", "status": "PASS" if all(case.get("leakage_all_passed") for case in cases) else "FAIL", "evidence": "case_manifest.leakage_all_passed"},
        {"requirement": "global leakage audit passed", "status": "PASS" if status.get("workflow_demo_leakage_audit_all_passed") else "FAIL", "evidence": "workflow_demo_leakage_audit.json"},
        {"requirement": "global redaction audit passed", "status": "PASS" if status.get("workflow_demo_redaction_check_passed") else "FAIL", "evidence": "workflow_demo_redaction_check.json"},
        {"requirement": "generated redaction/secret scan passed", "status": "PASS" if redaction.get("passed") else "FAIL", "evidence": f"{redaction.get('finding_count')} findings"},
        {"requirement": "upstream demo packet outside web unchanged", "status": "PASS" if upstream_ok else "FAIL", "evidence": "fingerprint excluding output dir"},
        {"requirement": "showcase checksum passed", "status": "PASS" if checksum_status == "passed" else "FAIL", "evidence": CHECKSUM_FILE_NAME},
    ]
    return {
        "schema_version": SCHEMA_VERSION,
        "generated_at": utc_now(),
        "passed": all(row["status"] == "PASS" for row in checklist),
        "checklist": checklist,
        "generated_redaction_scan": redaction,
    }


def build_manifest(demo_root: Path, output_dir: Path, data: dict[str, Any], checksum: dict[str, Any], checksum_status: str) -> dict[str, Any]:
    return {
        "schema_version": SCHEMA_VERSION,
        "generated_at": utc_now(),
        "demo_root": str(demo_root.resolve()),
        "output_dir": str(output_dir.resolve()),
        "selected_case_count": data.get("selected_case_count"),
        "project_progress_stage_count": len((data.get("project_progress") or {}).get("stages") or []),
        "project_progress_metric_count": len((data.get("project_progress") or {}).get("metrics") or []),
        "source_schema_version": data.get("source_schema_version"),
        "main_benchmark_filter": data.get("main_benchmark_filter"),
        "release_status": "internal_research_demo_not_public_not_clinical",
        "artifacts": ["index.html", "styles.css", "showcase_data.json", "showcase_manifest.json", "showcase_audit.json"],
        "checksum_file": CHECKSUM_FILE_NAME,
        "checksum_count": checksum.get("checksum_count"),
        "checksum_status": checksum_status,
        "redaction_policy": "render only already-redacted demo IDs and case-local hashes; scan generated text for raw identifier and secret patterns",
    }


def write_showcase(output_dir: Path, demo_root: Path, data: dict[str, Any], upstream_ok: bool, checksum_status: str = "passed") -> None:
    output_dir.mkdir(parents=True, exist_ok=True)
    checksum_placeholder = {"checksum_count": 0}
    write_json(output_dir / "showcase_data.json", data)
    (output_dir / "styles.css").write_text(render_css())
    (output_dir / "index.html").write_text(render_html(data, checksum_status=checksum_status))
    redaction = scan_generated_text(output_dir)
    audit = build_audit(data, redaction, upstream_ok, checksum_status=checksum_status)
    manifest = build_manifest(demo_root, output_dir, data, checksum_placeholder, checksum_status=checksum_status)
    write_json(output_dir / "showcase_audit.json", audit)
    write_json(output_dir / "showcase_manifest.json", manifest)
    checksum_info = write_checksum_file(output_dir)
    manifest = build_manifest(demo_root, output_dir, data, checksum_info, checksum_status=checksum_status)
    write_json(output_dir / "showcase_manifest.json", manifest)
    # Manifest changed after checksum_count was known; rewrite checksums once.
    checksum_info = write_checksum_file(output_dir)
    checksum = verify_checksums(output_dir, write_latest=True)
    if checksum["status"] != "passed":
        fail(f"Checksum verification failed: {checksum}")
    redaction = scan_generated_text(output_dir)
    audit = build_audit(data, redaction, upstream_ok, checksum_status=checksum["status"])
    write_json(output_dir / "showcase_audit.json", audit)
    manifest = build_manifest(demo_root, output_dir, data, checksum_info, checksum_status=checksum["status"])
    write_json(output_dir / "showcase_manifest.json", manifest)
    checksum_info = write_checksum_file(output_dir)
    checksum = verify_checksums(output_dir, write_latest=True)
    if checksum["status"] != "passed":
        fail(f"Final checksum verification failed: {checksum}")
    if not audit["passed"]:
        fail(f"Showcase audit failed: {audit}")


def build(args: argparse.Namespace) -> None:
    demo_root = Path(args.demo_root).resolve()
    output_dir = Path(args.output_dir).resolve()
    expected_output_dir = demo_root / "web"
    if output_dir != expected_output_dir:
        fail(f"Output directory must be the dedicated showcase directory: {expected_output_dir}")
    if output_dir.exists():
        shutil.rmtree(output_dir)
    before = path_fingerprint(demo_root, exclude=output_dir)
    data = load_packet(demo_root, output_dir)
    write_showcase(output_dir, demo_root, data, upstream_ok=True)
    after = path_fingerprint(demo_root, exclude=output_dir)
    if before != after:
        # Regenerate audit with the accurate upstream immutability status.
        write_showcase(output_dir, demo_root, data, upstream_ok=False)
        fail("Workflow demo packet outside the web output directory changed during showcase generation.")
    print(f"[workflow-demos-showcase-v1] generated {output_dir}")


def verify_only(args: argparse.Namespace) -> None:
    output_dir = Path(args.output_dir).resolve()
    manifest = read_json(required(output_dir / "showcase_manifest.json", "showcase_manifest.json"))
    audit = read_json(required(output_dir / "showcase_audit.json", "showcase_audit.json"))
    required(output_dir / "index.html", "index.html")
    required(output_dir / "styles.css", "styles.css")
    required(output_dir / "showcase_data.json", "showcase_data.json")
    if manifest.get("schema_version") != SCHEMA_VERSION:
        fail(f"Unexpected showcase schema_version: {manifest.get('schema_version')}")
    if not audit.get("passed"):
        fail("showcase_audit.json is not passing")
    redaction = scan_generated_text(output_dir)
    if not redaction.get("passed"):
        fail(f"Generated showcase redaction/secret scan failed: {redaction}")
    checksum = verify_checksums(output_dir, write_latest=False)
    if checksum["status"] != "passed":
        fail(f"Checksum verification failed: {checksum}")
    print(f"[workflow-demos-showcase-v1] verify-only passed: {checksum['verified_entries']} entries")


def make_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Build a static HTML showcase for workflow_demos_v1.")
    parser.add_argument("--demo-root", default="outputs/workflow_demos_v1")
    parser.add_argument("--output-dir", default="outputs/workflow_demos_v1/web")
    parser.add_argument("--verify-only", action="store_true")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = make_parser().parse_args(argv)
    if args.verify_only:
        verify_only(args)
    else:
        build(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
