import type { EvidenceRef, EvidenceSourceAuthority, EvidenceSourceType, GovernedKnowledgeEvidenceMetadata, ModelVisibility, PatientStateDomain, SourceAuthority, StateAtom, StateAtomCategory, StateAtomDraft, StateAtomStatus } from "../types.ts";

const DOMAIN_KEYWORDS: Array<[PatientStateDomain, RegExp]> = [
  ["allergy", /allerg/i],
  ["performance_status", /\b(ecog|performance status|karnofsky)\b/i],
  ["lab", /\b(creatinine|egfr|renal|hemoglobin|platelet|lab)\b/i],
  ["medication", /\b(medication|drug|dose|rx|prescription|stopped|started)\b/i],
  ["staging", /\b(stage|tnm|metastatic|metastasis)\b/i],
  ["genomics", /\b(egfr|alk|ros1|braf|kras|nras|brca|msi|tmb|mutation)\b/i],
  ["imaging", /\b(ct|mri|pet|imaging|scan)\b/i],
  ["pathology", /\b(pathology|biopsy|histology)\b/i],
  ["symptom", /\b(pain|nausea|fatigue|fever|symptom)\b/i],
  ["toxicity", /\b(toxicity|adverse|rash|neutropenia)\b/i],
  ["patient_preference", /\b(prefers|preference|concern|worry|declines|refuses|evening|morning|call)\b/i],
  ["care_context", /\b(caregiver|transport|insurance|clinic|home|follow.?up)\b/i],
];

const BIOMARKER_CODES = ["EGFR", "ALK", "ROS1", "BRAF", "KRAS", "NRAS", "BRCA", "MSI", "TMB"] as const;
const BIOMARKER_NEGATION_PATTERN = /\b(negative|not detected|undetected|absent|wild[- ]?type)\b/i;
const BIOMARKER_POSITIVE_PATTERN = /\b(positive|mutated|mutation\s+(?:present|detected)|amplified|present|detected|high|low)\b/i;
const BIOMARKER_PATTERN = new RegExp(`\\b(${BIOMARKER_CODES.join("|")})\\b`, "gi");

export function textOf(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of ["text", "payload_summary", "summary", "assertion", "display", "vocab_token", "citation"]) {
      if (typeof record[key] === "string") return record[key] as string;
    }
    return JSON.stringify(record);
  }
  return String(value);
}

export function inferDomain(text: string): PatientStateDomain {
  return DOMAIN_KEYWORDS.find(([, pattern]) => pattern.test(text))?.[0] ?? "diagnosis";
}

export function inferCategory(text: string, sourceAuthority: SourceAuthority): StateAtomCategory {
  if (/\b(unknown|missing|uncertain|not available|not documented)\b/i.test(text)) return "uncertainty";
  if (sourceAuthority === "agent_inferred") return "inferred_state";
  if (sourceAuthority === "patient_reported" || /\b(prefers|preference|concern|worry|declines|refuses)\b/i.test(text)) return "patient_reported_belief_preference";
  return "observed_fact";
}

export function inferStatus(text: string): StateAtomStatus {
  if (/\b(stopped|discontinued|resolved|completed|no longer)\b/i.test(text)) return "resolved";
  if (/\b(history|historical|prior|previous|former)\b/i.test(text)) return "historical";
  if (/\b(conflict|contradict|inconsistent)\b/i.test(text)) return "contradicted";
  if (/\b(unknown|uncertain|missing)\b/i.test(text)) return "unknown";
  return "active";
}

function firstBoundaryIndex(text: string, start: number): number {
  const punctuation = /[.;,\n]/g;
  punctuation.lastIndex = start;
  const boundary = punctuation.exec(text);
  return boundary?.index ?? text.length;
}

function isLowercaseEgfrGenomicMention(segment: string): boolean {
  return /\b(exon|mutation|mutated|deletion|del|insertion|variant|amplified|amplification|positive|negative|detected|not detected|wild[- ]?type)\b/i.test(segment);
}

function inferBiomarkerValue(text: string): { code: string; value: string } | undefined {
  const mentions = [...text.matchAll(BIOMARKER_PATTERN)];
  for (const [index, mention] of mentions.entries()) {
    if (mention.index === undefined) continue;
    const nextBiomarker = mentions[index + 1]?.index ?? text.length;
    const segmentStart = mention.index + mention[0].length;
    const segmentEnd = Math.min(firstBoundaryIndex(text, segmentStart), nextBiomarker);
    const segment = text.slice(segmentStart, segmentEnd);
    if (mention[1].toUpperCase() === "EGFR" && mention[1] !== "EGFR") {
      if (mention[1] !== "egfr" || !isLowercaseEgfrGenomicMention(segment)) continue;
    }
    if (BIOMARKER_NEGATION_PATTERN.test(segment)) {
      const wildType = /\bwild[- ]?type\b/i.test(segment);
      return { code: mention[1].toUpperCase(), value: wildType ? "wild_type" : "negative" };
    }
    const positive = BIOMARKER_POSITIVE_PATTERN.exec(segment);
    if (!positive) continue;
    const rawValue = positive[1].toLowerCase().replace(/\s+/g, "_").replace("-", "_");
    return {
      code: mention[1].toUpperCase(),
      value: rawValue.startsWith("mutation_") ? "mutated" : rawValue === "detected" ? "positive" : rawValue,
    };
  }
  return undefined;
}

function isRenalEgfrMention(text: string, token: string, unit: string | undefined): boolean {
  if (unit) return true;
  if (token !== "egfr") return true;
  return /\b(renal|kidney|estimated\s+gfr|lab)\b/i.test(text);
}

function inferNormalizedValue(text: string, domain: PatientStateDomain): StateAtom["normalized"] | undefined {
  const atc = /\bATC_L(\d+):([A-Z0-9]+)\b/i.exec(text);
  if (atc) {
    return {
      code_system: "ATC",
      code: `ATC_L${atc[1]}`,
      display: `ATC level ${atc[1]}`,
      value: atc[2].toUpperCase(),
    };
  }

  const ecog = /\b(?:ECOG|performance status)\s*(?:performance status)?\s*(\d)\b/i.exec(text);
  if (ecog) {
    return {
      code_system: "ECOG",
      code: "ECOG",
      display: "ECOG performance status",
      value: ecog[1],
    };
  }

  const egfr = /\b(eGFR|egfr|GFR|gfr)\s*(?:(?:of|is)\s+)?(?:[:=]\s*)?(\d+(?:\.\d+)?)\s*([mM][lL]\/min(?:\/1\.73[mM](?:2|\^2|²))?)?(?=$|[\s,.;)])/.exec(text);
  if (egfr && isRenalEgfrMention(text, egfr[1], egfr[3])) {
    const unit = egfr[3];
    return {
      code_system: "local_lab",
      code: "egfr",
      display: "Estimated GFR",
      value: Number(egfr[2]),
      ...(unit ? { unit } : {}),
    };
  }

  const biomarker = inferBiomarkerValue(text);
  if (biomarker) {
    return {
      code_system: "oncology_fixture",
      code: biomarker.code,
      display: biomarker.code,
      value: biomarker.value,
    };
  }

  const creatinine = /\bcreatinine\s*(\d+(?:\.\d+)?)\s*(mg\/dL|mg\/dl|[uµμ]mol\/L)?\b/i.exec(text);
  if (creatinine) {
    const unit = creatinine[2];
    return {
      code_system: "local_lab",
      code: "creatinine",
      display: "Creatinine",
      value: Number(creatinine[1]),
      ...(unit ? { unit } : {}),
    };
  }

  if (domain === "staging") {
    const stage = /\bstage\s*([0-9IVX]+[A-C]?)\b/i.exec(text);
    if (stage) {
      return {
        code_system: "AJCC",
        code: "stage",
        display: "Stage",
        value: stage[1].toUpperCase(),
      };
    }
  }

  return undefined;
}

const SOURCE_AUTHORITIES: SourceAuthority[] = ["ehr_authoritative", "patient_reported", "semantic_safe_view", "derived_memory", "agent_inferred", "human_reviewed", "cohort_memory"];
const EVIDENCE_SOURCE_TYPES: EvidenceSourceType[] = ["case_event", "semantic_feature", "knowledge_chunk", "knowledge_context", "derived_memory", "patient_report", "human_review"];

export function sourceAuthorityFromItem(item: Record<string, unknown>, fallbackAuthority: SourceAuthority): SourceAuthority {
  const rawAuthority = typeof item.source_authority === "string" ? item.source_authority : typeof item.authority === "string" ? item.authority : undefined;
  if (rawAuthority && SOURCE_AUTHORITIES.includes(rawAuthority as SourceAuthority)) return rawAuthority as SourceAuthority;
  const sourceType = typeof item.source_type === "string" ? item.source_type : undefined;
  if (sourceType === "derived_memory") return "derived_memory";
  if (sourceType === "cohort_memory") return "cohort_memory";
  if (sourceType === "patient_report") return "patient_reported";
  if (sourceType === "semantic_feature") return "semantic_safe_view";
  return fallbackAuthority;
}

function evidenceSourceAuthorityFromItem(item: Record<string, unknown>, fallbackAuthority: SourceAuthority): EvidenceSourceAuthority {
  const rawAuthority = typeof item.source_authority === "string" ? item.source_authority : typeof item.authority === "string" ? item.authority : undefined;
  const rawSourceType = typeof item.source_type === "string" ? item.source_type : undefined;
  const sourceType = evidenceSourceTypeFromItem(item);
  if (rawSourceType && sourceType === "unknown") return "unknown";
  if (rawAuthority === "governed_knowledge_context" || sourceType === "knowledge_context") return "governed_knowledge_context";
  if (rawAuthority && SOURCE_AUTHORITIES.includes(rawAuthority as SourceAuthority)) return rawAuthority as SourceAuthority;
  return sourceAuthorityFromItem(item, fallbackAuthority);
}

export function modelVisibilityFromPolicyStatus(status: unknown): ModelVisibility {
  if (status === "model_safe" || status === "model_facing") return "model_safe";
  if (status === "audit_only" || status === "report_only" || status === "blocked") return status;
  return "model_safe";
}

function modelVisibilityForEvidenceRef(status: unknown, sourceType: EvidenceSourceType): ModelVisibility {
  if (sourceType === "knowledge_context" && status !== "model_safe" && status !== "model_facing") return "blocked";
  return modelVisibilityFromPolicyStatus(status);
}

function modelVisibilityFromEvidenceRefs(refs: EvidenceRef[]): ModelVisibility {
  if (refs.some((ref) => ref.policy_status === "blocked")) return "blocked";
  if (refs.some((ref) => ref.policy_status === "report_only")) return "report_only";
  if (refs.some((ref) => ref.policy_status === "audit_only")) return "audit_only";
  return "model_safe";
}

function evidenceSourceTypeFromItem(item: Record<string, unknown>): EvidenceSourceType {
  const sourceType = typeof item.source_type === "string" ? item.source_type : "case_event";
  if (EVIDENCE_SOURCE_TYPES.includes(sourceType as EvidenceSourceType)) return sourceType as EvidenceSourceType;
  if (sourceType === "cohort_memory") return "derived_memory";
  return "unknown";
}

function rawGovernedMetadata(item: Record<string, unknown>): Record<string, unknown> | undefined {
  const direct = item.governed_knowledge;
  if (direct && typeof direct === "object" && !Array.isArray(direct)) return direct as Record<string, unknown>;
  const metadata = item.metadata;
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) return metadata as Record<string, unknown>;
  return undefined;
}

function sanitizedGovernedKnowledge(item: Record<string, unknown>): GovernedKnowledgeEvidenceMetadata | undefined {
  if (evidenceSourceTypeFromItem(item) !== "knowledge_context") return undefined;
  const metadata = rawGovernedMetadata(item);
  if (!metadata) return undefined;
  const freshness = metadata.freshness && typeof metadata.freshness === "object" && !Array.isArray(metadata.freshness)
    ? metadata.freshness as Record<string, unknown>
    : undefined;
  return {
    governed_source_type: typeof metadata.governed_source_type === "string" ? metadata.governed_source_type : "unknown",
    trust_tier: typeof metadata.trust_tier === "string" ? metadata.trust_tier : undefined,
    freshness: freshness ? {
      status: freshness.status === "fresh" || freshness.status === "stale" || freshness.status === "unknown" ? freshness.status : "unknown",
      freshness_sla: typeof freshness.freshness_sla === "string" ? freshness.freshness_sla : undefined,
      as_of: typeof freshness.as_of === "string" ? freshness.as_of : undefined,
      storage_mode: typeof freshness.storage_mode === "string" ? freshness.storage_mode : undefined,
    } : undefined,
    visibility: typeof metadata.visibility === "string" ? metadata.visibility : undefined,
    record_kind: typeof metadata.record_kind === "string" ? metadata.record_kind : undefined,
    claim_type: typeof metadata.claim_type === "string" ? metadata.claim_type : undefined,
    privacy_class: typeof metadata.privacy_class === "string" ? metadata.privacy_class : undefined,
    policy_version: typeof metadata.policy_version === "string" ? metadata.policy_version : undefined,
    evidence_role: typeof metadata.evidence_role === "string" ? metadata.evidence_role : undefined,
    representation: typeof metadata.representation === "string" ? metadata.representation : undefined,
    region: typeof metadata.region === "string" ? metadata.region : undefined,
    validity: typeof metadata.validity === "string" ? metadata.validity : undefined,
    allowed_uses: Array.isArray(metadata.allowed_uses) ? metadata.allowed_uses.filter((value): value is string => typeof value === "string") : undefined,
    governance_policy_status: typeof metadata.governance_policy_status === "string" ? metadata.governance_policy_status : undefined,
    governance_policy_codes: Array.isArray(metadata.governance_policy_codes) ? metadata.governance_policy_codes.filter((value): value is string => typeof value === "string") : undefined,
  };
}

export function evidenceRefFromItem(item: Record<string, unknown>, index: number, fallbackAuthority: SourceAuthority): EvidenceRef {
  const sourceType = evidenceSourceTypeFromItem(item);
  const sourceAuthority = evidenceSourceAuthorityFromItem(item, fallbackAuthority);
  const citation = typeof item.citation === "string" && item.citation.length > 0
    ? item.citation
    : typeof item.event_ref === "string"
      ? `case:${item.event_ref}`
      : `patient-state:input/${index}`;
  const ref: EvidenceRef = {
    evidence_id: typeof item.evidence_id === "string" ? item.evidence_id : citation,
    citation,
    source_type: sourceType,
    source_authority: sourceAuthority,
    policy_status: modelVisibilityForEvidenceRef(item.policy_status, sourceType),
    observed_at: typeof item.observed_at === "string" ? item.observed_at : typeof item.relative_time === "string" ? item.relative_time : undefined,
    summary: textOf(item).slice(0, 500),
  };
  const governed = sanitizedGovernedKnowledge(item);
  if (governed) ref.governed_knowledge = governed;
  return ref;
}

export function makeAtom(params: {
  patient_id: string;
  index: number;
  assertion: string;
  evidenceRefs: EvidenceRef[];
  sourceAuthority: SourceAuthority;
  category?: StateAtomCategory;
  domain?: PatientStateDomain;
  landmark_time?: string;
  confidence?: number;
  createdBy: string;
  createdAt?: string;
}): StateAtomDraft {
  const category = params.category ?? inferCategory(params.assertion, params.sourceAuthority);
  const domain = params.domain ?? (category === "uncertainty" ? "uncertainty" : inferDomain(params.assertion));
  const normalized = category === "uncertainty" ? undefined : inferNormalizedValue(params.assertion, domain);
  return {
    atom_id: `atom-${params.createdBy}-${params.index}`,
    patient_id: params.patient_id,
    category,
    domain,
    assertion: params.assertion.slice(0, 1000),
    ...(normalized ? { normalized } : {}),
    temporal: {
      landmark_time: params.landmark_time,
      status: inferStatus(params.assertion),
    },
    source_authority: params.sourceAuthority,
    evidence_refs: params.evidenceRefs,
    supporting_evidence_refs: params.evidenceRefs,
    confidence: params.confidence ?? (params.evidenceRefs.length > 0 ? 0.9 : 0.4),
    model_visibility: modelVisibilityFromEvidenceRefs(params.evidenceRefs),
    provenance: {
      created_by_tool: params.createdBy,
      tool_version: "0.1.0",
      created_at: params.createdAt ?? new Date().toISOString(),
      audit_refs: params.evidenceRefs.map((ref) => ref.citation),
    },
  };
}

function normalizeConceptText(value: unknown): string {
  const stopwords = new Set([
    "a",
    "according",
    "active",
    "an",
    "case",
    "current",
    "derived",
    "diagnosed",
    "diagnosis",
    "documented",
    "ehr",
    "ehrs",
    "electronic",
    "finding",
    "from",
    "has",
    "health",
    "historical",
    "history",
    "memory",
    "observed",
    "patient",
    "per",
    "record",
    "reported",
    "row",
    "says",
    "source",
    "the",
    "with",
  ]);
  const tokens = String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((token) => token && !stopwords.has(token));
  return [...new Set(tokens)].sort().join(" ");
}

export function conceptKeyForAtom(atom: StateAtom): string {
  const normalized = atom.normalized;
  if (normalized?.code_system && normalized.code) {
    return `${atom.domain}:code:${normalizeConceptText(normalized.code_system)}:${normalizeConceptText(normalized.code)}`;
  }
  const displayOrValue = normalized?.display ?? normalized?.value;
  if (displayOrValue !== undefined) {
    return `${atom.domain}:normalized:${normalizeConceptText(displayOrValue)}`;
  }
  return `${atom.domain}:assertion:${normalizeConceptText(atom.assertion)}`;
}
