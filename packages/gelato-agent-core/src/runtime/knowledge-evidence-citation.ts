import { renderKnowledgeCitationV1 } from "@gelato/pi-evidence";
import { validateKnowledgeCitationV1, type KnowledgeCitationV1 } from "@gelato/schemas";

export type KnowledgeEvidenceCitationPath =
  | "reference_evidence_knowledge"
  | "reference_recovered_knowledge"
  | "publication_evidence_knowledge";

type KnowledgeEvidenceCitationFailure =
  | "row_invalid"
  | "reference_citation_invalid"
  | "governed_content_invalid"
  | "governed_claim_invalid"
  | "governed_canonical_citation_invalid";

type GovernedFixtureCitationV1 = Extract<KnowledgeCitationV1, { kind: "governed_fixture" }>;
type InternalGovernedFixtureIdentity = typeof INTERNAL_GOVERNED_FIXTURE_IDENTITIES[number];

const INTERNAL_GOVERNED_FIXTURE_IDENTITIES = [
  ["structured_rule", "kw_rule_fixture_001", "source_kw_rule_fixture_001", "v1"],
  ["guideline", "kw_guideline_fixture_001", "source_kw_guideline_fixture_001", "v1"],
  ["drug_label", "kw_drug_label_fixture_001", "source_kw_drug_label_fixture_001", "v1"],
  ["regulatory_gate", "kw_reg_gate_fixture_001", "source_kw_reg_gate_fixture_001", "v1"],
] as const;

function fail(path: KnowledgeEvidenceCitationPath, reason: KnowledgeEvidenceCitationFailure): never {
  throw new Error(`${path}_${reason}`);
}

function record(
  value: unknown,
  path: KnowledgeEvidenceCitationPath,
  reason: Extract<KnowledgeEvidenceCitationFailure, "row_invalid" | "governed_content_invalid" | "governed_claim_invalid">,
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(path, reason);
  return value as Record<string, unknown>;
}

function internalGovernedFixtureIdentity(
  row: Record<string, unknown>,
): InternalGovernedFixtureIdentity | undefined {
  if (
    row.evidence_role !== "can_drive_recommendation"
    || row.trust_tier !== "local_fixture"
    || row.representation !== "structured"
    || row.validity !== "active"
  ) return undefined;

  return INTERNAL_GOVERNED_FIXTURE_IDENTITIES.find(
    ([sourceType, entryId, sourceId]) => (
      row.source_type === sourceType
      && row.entry_id === entryId
      && row.source_id === sourceId
    ),
  );
}

function isInternalGovernedFixture(
  row: Record<string, unknown>,
  citation: GovernedFixtureCitationV1,
): boolean {
  const identity = internalGovernedFixtureIdentity(row);
  return identity !== undefined
    && citation.entry_id === identity[1]
    && citation.fixture_id === identity[2]
    && citation.fixture_version === identity[3];
}

export function renderKnowledgeEvidenceCitationV1(
  value: unknown,
  path: KnowledgeEvidenceCitationPath,
): string {
  const row = record(value, path, "row_invalid");
  if (typeof row.evidence_role !== "string" || row.evidence_role.length === 0) fail(path, "row_invalid");

  if (row.evidence_role === "reference_only") {
    const citation = validateKnowledgeCitationV1(row.citation);
    if (!citation.ok) fail(path, "reference_citation_invalid");
    return renderKnowledgeCitationV1(citation.value);
  }

  const fixtureIdentity = internalGovernedFixtureIdentity(row);
  if (fixtureIdentity !== undefined && row.citation === `fixture:${fixtureIdentity[1]}`) {
    return row.citation;
  }

  const validatedCitation = validateKnowledgeCitationV1(row.citation);
  if (validatedCitation.ok && validatedCitation.value.kind === "governed_fixture"
    && isInternalGovernedFixture(row, validatedCitation.value)) {
    return renderKnowledgeCitationV1(validatedCitation.value);
  }

  if (typeof row.content !== "string") fail(path, "governed_content_invalid");
  let content: unknown;
  try {
    content = JSON.parse(row.content);
  } catch {
    fail(path, "governed_content_invalid");
  }
  const governedContent = record(content, path, "governed_content_invalid");
  const claim = record(governedContent.governed_clinical_claim, path, "governed_claim_invalid");
  const citation = claim.canonical_citation;
  if (typeof citation !== "string" || citation.trim().length === 0) {
    fail(path, "governed_canonical_citation_invalid");
  }
  return citation;
}
