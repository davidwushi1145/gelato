import { resolve } from "node:path";
import { createSyntheticPublicCasePackStore } from "@gelato/agent-core";

const root = resolve(process.cwd(), "examples/synthetic/synthetic_case_pack_v1");
const { store, release } = await createSyntheticPublicCasePackStore(root);
const cases = await store.listCases();
const publicCases = cases.map((entry) => ({
  case_id: entry.case_id,
  landmark_id: entry.landmark_id,
  event_count: entry.event_count,
  model_safe_semantic_count: entry.model_safe_semantic_count,
  audit_only_count: entry.audit_only_count,
  report_only_count: entry.report_only_count,
}));

const result = {
  project: "Gelato",
  mode: "deterministic-no-network-synthetic-demo",
  release_id: release.releaseId,
  case_count: cases.length,
  cases: publicCases,
  disclaimer: {
    en: "Research software only. For clinician review only. Not for diagnosis, treatment, or autonomous order entry.",
    zh: "仅供研究与临床人员审核，不用于诊断、治疗或自动下医嘱。",
  },
};

process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
