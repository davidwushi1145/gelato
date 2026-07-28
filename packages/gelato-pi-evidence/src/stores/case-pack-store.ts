import type { CaseRecord, CaseSummary, ClinicalEvent, PolicyMode, SemanticFeature } from "../types.ts";
import { classifyEventPolicy, eventVisibleInMode, MODEL_FACING_ALLOWED_SEMANTICS } from "../policy/rules.ts";

const anticoagulantFeature: SemanticFeature = {
  domain: "medication",
  concept_system: "ATC",
  vocab_id: "B01A",
  vocab_token: "ATC_L3:B01A",
  feature_count: 1,
  presence: true,
  source_event_count: 1,
  unknown_bucket_applied: false,
};

const baseTimeline: ClinicalEvent[] = [
  {
    case_id: "synthetic_case_0001",
    landmark_id: "synthetic_landmark_0001",
    event_ref: "e001",
    event_index: 1,
    relative_time: "-5.7h",
    seconds_from_landmark: -20520,
    source_event_table: "pharmacy",
    domain: "medication",
    domain_decision: "model_input_reuse_candidate",
    model_facing_allowed: true,
    report_only: false,
    blocked_reason: null,
    unsupported_reason: null,
    payload_summary: "Medication evidence before landmark with ATC anticoagulant semantic token ATC_L3:B01A.",
    audit_note: null,
    model_facing_semantics: [anticoagulantFeature],
  },
  {
    case_id: "synthetic_case_0001",
    landmark_id: "synthetic_landmark_0001",
    event_ref: "e002",
    event_index: 2,
    relative_time: "-4.1h",
    seconds_from_landmark: -14760,
    source_event_table: "labevents",
    domain: "lab",
    domain_decision: "staging_only_candidate",
    model_facing_allowed: false,
    report_only: false,
    blocked_reason: "LABITEM evidence is staging/audit-only in this release",
    unsupported_reason: null,
    payload_summary: "Laboratory candidate exists before landmark; audit-only and excluded from model-facing evidence.",
    audit_note: "staging/audit-only",
    model_facing_semantics: [],
  },
  {
    case_id: "synthetic_case_0001",
    landmark_id: "synthetic_landmark_0001",
    event_ref: "e003",
    event_index: 3,
    relative_time: "-2.0h",
    seconds_from_landmark: -7200,
    source_event_table: "transfers",
    domain: "transfer",
    domain_decision: "staging_only_candidate",
    model_facing_allowed: false,
    report_only: false,
    blocked_reason: "Transfer evidence is staging/audit-only in this release",
    unsupported_reason: null,
    payload_summary: "Care location transfer context exists; audit-only and excluded from model-facing evidence.",
    audit_note: "staging/audit-only",
    model_facing_semantics: [],
  },
  {
    case_id: "synthetic_case_0001",
    landmark_id: "synthetic_landmark_0001",
    event_ref: "e004",
    event_index: 4,
    relative_time: "-0.8h",
    seconds_from_landmark: -2880,
    source_event_table: "diagnoses",
    domain: "diagnosis",
    domain_decision: "report_only",
    model_facing_allowed: false,
    report_only: true,
    blocked_reason: "Diagnosis evidence is report-only in this release",
    unsupported_reason: null,
    payload_summary: "Diagnosis-coded row is present only for audit/report inventory; not a model-facing feature.",
    audit_note: "report-only",
    model_facing_semantics: [],
  },
];

const cases: CaseRecord[] = Array.from({ length: 10 }, (_, index) => {
  const n = String(index + 1).padStart(4, "0");
  const case_id = `synthetic_case_${n}`;
  const landmark_id = `synthetic_landmark_${n}`;
  if (index === 0) return {
    case_id,
    landmark_id,
    summary: "Agent-visible frozen landmark case with medication ATC model-facing evidence plus audit/report-only context.",
    timeline: baseTimeline,
    semantic_features: [anticoagulantFeature],
  };
  return {
    case_id,
    landmark_id,
    summary: "Agent-visible frozen landmark case summary; fixture timeline intentionally minimal.",
    timeline: [
      {
        ...baseTimeline[0],
        case_id,
        landmark_id,
        event_ref: "e001",
        event_index: 1,
        payload_summary: "Medication evidence before landmark with release-allowed medication ATC semantics.",
      },
    ],
    semantic_features: [{ ...anticoagulantFeature, source_event_count: 1 }],
  };
});

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function summarize(record: CaseRecord): CaseSummary {
  let audit_only_count = 0;
  let report_only_count = 0;
  for (const event of record.timeline) {
    const { policy_status } = classifyEventPolicy(event);
    if (policy_status === "audit_only") audit_only_count++;
    if (policy_status === "report_only") report_only_count++;
  }
  return {
    case_id: record.case_id,
    landmark_id: record.landmark_id,
    split: "public",
    event_count: record.timeline.length,
    model_safe_semantic_count: record.semantic_features.length,
    audit_only_count,
    report_only_count,
  };
}

export interface CasePackStore {
  listCases(args?: { limit?: number }): Promise<CaseSummary[]>;
  loadCase(caseId: string): Promise<CaseRecord>;
  getTimeline(caseId: string, filters?: { domains?: string[]; policyMode?: PolicyMode; maxEvents?: number }): Promise<ClinicalEvent[]>;
  getSemanticFeatures(caseId: string): Promise<SemanticFeature[]>;
}

export class FixtureCasePackStore implements CasePackStore {
  async listCases(args: { limit?: number } = {}): Promise<CaseSummary[]> {
    return clone(cases.slice(0, args.limit ?? 50).map(summarize));
  }

  async loadCase(caseId: string): Promise<CaseRecord> {
    const record = cases.find((item) => item.case_id === caseId);
    if (!record) throw new Error(`Unknown case_id: ${caseId}`);
    return clone(record);
  }

  async getTimeline(caseId: string, filters: { domains?: string[]; policyMode?: PolicyMode; maxEvents?: number } = {}): Promise<ClinicalEvent[]> {
    const record = await this.loadCase(caseId);
    const domains = new Set((filters.domains ?? []).map((domain) => domain.toLowerCase()));
    const mode = filters.policyMode ?? "model_facing";
    return record.timeline
      .filter((event) => domains.size === 0 || domains.has(event.domain.toLowerCase()))
      .filter((event) => eventVisibleInMode(classifyEventPolicy(event).policy_status, mode))
      .sort((a, b) => a.event_index - b.event_index)
      .slice(0, filters.maxEvents ?? 50);
  }

  async getSemanticFeatures(caseId: string): Promise<SemanticFeature[]> {
    const record = await this.loadCase(caseId);
    return clone(record.semantic_features);
  }
}

export function caseReleaseContract() {
  return {
    raw_mimic_reselection: false,
    allowed_model_facing_semantics: [...MODEL_FACING_ALLOWED_SEMANTICS],
  } as const;
}
