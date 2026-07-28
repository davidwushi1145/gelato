import type { EvidenceBundleInput, PiKnowledgeEntry, Region, SourceType } from "@gelato/schemas";
import { makeFixtureFreshness } from "../fixture-freshness.ts";

export interface SourceRecord {
  source_id: string;
  source_type: SourceType;
  region: Region;
  title: string;
  trust_tier: string;
  internal?: {
    knowledge_base_id?: string;
  };
  metadata: Record<string, unknown>;
}

export interface StructuredKnowledgeItem extends EvidenceBundleInput {
  kind: "structured_rule" | "guideline_claim" | "drug_label" | "regulatory_gate" | "cohort_pattern" | "literature";
  blocked?: boolean;
}

export interface KnowledgeAuditEntrySummary {
  entry_id: string;
  source_id?: string;
  source_type: PiKnowledgeEntry["source_type"];
  trust_tier: PiKnowledgeEntry["trust_tier"];
  freshness: PiKnowledgeEntry["freshness"];
  privacy_class: PiKnowledgeEntry["privacy_class"];
  evidence_role: PiKnowledgeEntry["evidence_role"];
  record_kind: PiKnowledgeEntry["record_kind"];
  representation: PiKnowledgeEntry["representation"];
  region: PiKnowledgeEntry["region"];
  validity: PiKnowledgeEntry["validity"];
  blocked?: boolean;
  provenance_summary: {
    redacted: true;
    field_count: number;
    has_citation: boolean;
    has_source_id: boolean;
  };
  payload_summary: {
    redacted: true;
    field_count: number;
  };
}

export interface KnowledgeFixtureStoreOptions {
  referenceDate?: Date;
}

export class KnowledgeFixtureStore {
  private readonly sources = new Map<string, SourceRecord>();
  private readonly entries = new Map<string, KnowledgeAuditEntrySummary>();
  private readonly referenceDate: Date;

  constructor(options: KnowledgeFixtureStoreOptions = {}) {
    this.referenceDate = options.referenceDate ?? new Date();
  }

  registerSource(source: SourceRecord): SourceRecord {
    this.sources.set(source.source_id, source);
    return source;
  }

  getSource(sourceId: string): SourceRecord | undefined {
    return this.sources.get(sourceId);
  }

  listSources(): SourceRecord[] {
    return [...this.sources.values()];
  }

  upsertAuditEntrySummary(entry: PiKnowledgeEntry): KnowledgeAuditEntrySummary {
    const summary = summarizeKnowledgeEntry(entry);
    this.entries.set(summary.entry_id, summary);
    return summary;
  }

  listEntries(): KnowledgeAuditEntrySummary[] {
    return [...this.entries.values()];
  }

  queryStructured(topic = "oncology", region: Region = "global"): StructuredKnowledgeItem[] {
    return [makeStructuredItem("kw_rule_fixture_001", "structured_rule", `Structured fixture for ${topic} (${region})`, region, this.referenceDate)];
  }

  guidelineClaims(topic: string, region: Region = "global"): StructuredKnowledgeItem[] {
    return [makeStructuredItem("kw_guideline_fixture_001", "guideline_claim", `Guideline claim fixture for ${topic} (${region})`, region, this.referenceDate)];
  }

  drugLabel(drug: string, region: Region = "global"): StructuredKnowledgeItem[] {
    return [makeStructuredItem("kw_drug_label_fixture_001", "drug_label", `Drug label fixture for ${drug} (${region})`, region, this.referenceDate)];
  }

  regulatoryGate(intervention: string, region: Region = "global"): StructuredKnowledgeItem[] {
    return [makeStructuredItem("kw_reg_gate_fixture_001", "regulatory_gate", `Gate-1 regulatory fixture for ${intervention} (${region})`, region, this.referenceDate)];
  }
}

function summarizeKnowledgeEntry(entry: PiKnowledgeEntry): KnowledgeAuditEntrySummary {
  const payloadKeys = Object.keys(entry.payload ?? {});
  const provenance = entry.provenance ?? {};
  return {
    entry_id: entry.entry_id,
    source_id: entry.source_id,
    source_type: entry.source_type,
    trust_tier: entry.trust_tier,
    freshness: entry.freshness,
    privacy_class: entry.privacy_class,
    evidence_role: entry.evidence_role,
    record_kind: entry.record_kind,
    representation: entry.representation,
    region: entry.region,
    validity: entry.validity,
    blocked: entry.blocked,
    provenance_summary: {
      redacted: true,
      field_count: Object.keys(provenance).length,
      has_citation: typeof provenance.citation === "string" && provenance.citation.length > 0,
      has_source_id: typeof provenance.source_id === "string" && provenance.source_id.length > 0,
    },
    payload_summary: {
      redacted: true,
      field_count: payloadKeys.length,
    },
  };
}

function makeStructuredItem(entryId: string, kind: StructuredKnowledgeItem["kind"], content: string, region: Region, referenceDate: Date): StructuredKnowledgeItem {
  const sourceType = kind === "drug_label" ? "drug_label" : kind === "regulatory_gate" ? "regulatory_gate" : kind === "structured_rule" ? "structured_rule" : "guideline";
  return {
    kind,
    entry_id: entryId,
    source_id: `source_${entryId}`,
    source_type: sourceType,
    trust_tier: "local_fixture",
    freshness: makeFixtureFreshness(referenceDate),
    privacy_class: "public",
    evidence_role: "can_drive_recommendation",
    representation: "structured",
    region,
    validity: "active",
    citation: `fixture:${entryId}`,
    content,
    provenance: { source_id: `source_${entryId}`, citation: `fixture:${entryId}`, title: content },
    metadata: { fixture: true, kind },
  };
}
