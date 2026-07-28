import type { ClinicalEvent, ControlledBackendProfile, PolicyMode, PolicyStatus } from "../types.ts";

export const MODEL_FACING_ALLOWED_SEMANTICS = ["medication/ATC_cap4"] as const;
export const DENIED_ARGUMENT_SEGMENTS = [
  "sealed_oracles",
  "expected_outputs",
  "answer_keys",
  "rubric",
  "true_split",
  "benchmark_cancer_type",
  "raw",
  "raw_roots",
  "mimic",
  "mimiciii",
  "mimiciv",
  "mimic-iii",
  "mimic-iv",
  "hosp",
  "icu",
  "subject_id",
  "hadm_id",
  "stay_id",
  "provenance_hash",
  "unsafe_raw",
] as const;

const AUDIT_ONLY_DOMAINS = new Set(["lab", "transfer", "careunit"]);
const REPORT_ONLY_DOMAINS = new Set(["diagnosis", "procedure", "microbiology", "unsupported", "unsupported_report_only"]);

export function normalizePolicyMode(mode?: string): PolicyMode {
  if (mode === undefined || mode === null || mode === "") return "model_facing";
  if (mode === "model_facing" || mode === "audit" || mode === "debug") return mode;
  throw new Error(`Invalid policy_mode: ${mode}`);
}

export function classifyEventPolicy(event: Pick<ClinicalEvent, "domain" | "model_facing_allowed" | "report_only" | "domain_decision">): { policy_status: PolicyStatus; reason?: string } {
  const domain = event.domain.toLowerCase();
  if (event.model_facing_allowed && domain === "medication") return { policy_status: "model_facing" };
  if (AUDIT_ONLY_DOMAINS.has(domain) || event.domain_decision === "staging_only_candidate") {
    return { policy_status: "audit_only", reason: `${event.domain} evidence is staging/audit-only in this release` };
  }
  if (REPORT_ONLY_DOMAINS.has(domain) || event.report_only || event.domain_decision === "report_only") {
    return { policy_status: "report_only", reason: `${event.domain} evidence is report-only in this release` };
  }
  return { policy_status: "blocked", reason: `${event.domain} evidence is not authorized by the v1 evidence policy` };
}

export function eventVisibleInMode(policyStatus: PolicyStatus, mode: PolicyMode): boolean {
  if (mode === "debug" || mode === "audit") return policyStatus !== "blocked";
  return policyStatus === "model_facing";
}

export function isControlledBackendProfile(profile?: string): profile is ControlledBackendProfile {
  return profile === "local_dev_index" || profile === "fixture_local" || profile === "test_controlled";
}
