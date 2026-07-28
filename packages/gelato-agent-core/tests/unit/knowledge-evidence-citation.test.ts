import { renderKnowledgeCitationV1 } from "@gelato/pi-evidence";
import { describe, expect, it } from "vitest";
import { renderKnowledgeEvidenceCitationV1 } from "../../src/runtime/knowledge-evidence-citation.js";

const CITATION_PATHS = [
  "reference_evidence_knowledge",
  "reference_recovered_knowledge",
  "publication_evidence_knowledge",
] as const;

const GOVERNED_FIXTURE_TUPLES = [
  ["structured_rule", "kw_rule_fixture_001", "source_kw_rule_fixture_001", "v1"],
  ["guideline", "kw_guideline_fixture_001", "source_kw_guideline_fixture_001", "v1"],
  ["drug_label", "kw_drug_label_fixture_001", "source_kw_drug_label_fixture_001", "v1"],
  ["regulatory_gate", "kw_reg_gate_fixture_001", "source_kw_reg_gate_fixture_001", "v1"],
] as const;

type GovernedFixtureTuple = typeof GOVERNED_FIXTURE_TUPLES[number];

function governedFixtureRow(
  tuple: GovernedFixtureTuple = GOVERNED_FIXTURE_TUPLES[0],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const [sourceType, entryId, fixtureId, fixtureVersion] = tuple;
  return {
    entry_id: entryId,
    source_id: fixtureId,
    source_type: sourceType,
    trust_tier: "local_fixture",
    evidence_role: "can_drive_recommendation",
    representation: "structured",
    validity: "active",
    citation: {
      kind: "governed_fixture",
      fixture_id: fixtureId,
      entry_id: entryId,
      fixture_version: fixtureVersion,
    },
    content: `Structured fixture prose for ${entryId}; deliberately not JSON.`,
    ...overrides,
  };
}

function expectedFixtureCitation(row: Record<string, unknown>): string {
  return renderKnowledgeCitationV1(row.citation as Parameters<typeof renderKnowledgeCitationV1>[0]);
}

function actualFixtureStoreRow(tuple: GovernedFixtureTuple): Record<string, unknown> {
  const [sourceType, entryId, sourceId] = tuple;
  return governedFixtureRow(tuple, {
    source_type: sourceType,
    entry_id: entryId,
    source_id: sourceId,
    citation: `fixture:${entryId}`,
  });
}

describe("Knowledge evidence citation interpretation", () => {
  it("fails closed with a stable path for an invalid included-row shape", () => {
    expect(() => renderKnowledgeEvidenceCitationV1(
      null,
      "reference_evidence_knowledge",
    )).toThrow("reference_evidence_knowledge_row_invalid");
  });

  it("validates and renders structured reference-only citations without parsing prose", () => {
    expect(renderKnowledgeEvidenceCitationV1({
      evidence_role: "reference_only",
      citation: {
        kind: "document_chunk",
        namespace: "document_rag",
        doc_id: "public-document",
        chunk_id: "chunk-01",
      },
      content: "Plain reference text; deliberately not JSON.",
    }, "reference_evidence_knowledge")).toBe("doc:public-document/chunk-01");
  });

  it("fails closed with a stable path when a reference-only citation is not structured KnowledgeCitationV1", () => {
    expect(() => renderKnowledgeEvidenceCitationV1({
      evidence_role: "reference_only",
      citation: "doc:public-document/chunk-01",
      content: "Plain reference text.",
    }, "reference_evidence_knowledge")).toThrow("reference_evidence_knowledge_reference_citation_invalid");
  });

  it.each(GOVERNED_FIXTURE_TUPLES.flatMap((tuple) => CITATION_PATHS.map((path) => [tuple, path] as const)))(
    "renders exact governed fixture tuple %j at %s without parsing prose",
    (tuple, path) => {
      const row = governedFixtureRow(tuple);
      expect(renderKnowledgeEvidenceCitationV1(row, path)).toBe(expectedFixtureCitation(row));
    },
  );

  it.each(GOVERNED_FIXTURE_TUPLES.flatMap((tuple) => CITATION_PATHS.map((path) => [tuple, path] as const)))(
    "renders the actual fixture-store citation for tuple %j at %s without parsing prose",
    (tuple, path) => {
      const row = actualFixtureStoreRow(tuple);
      expect(renderKnowledgeEvidenceCitationV1(row, path)).toBe(`fixture:${tuple[1]}`);
    },
  );

  for (const path of CITATION_PATHS) {
    it.each([
      ["not JSON", "governed_content_invalid"],
      [JSON.stringify({ unrelated: true }), "governed_claim_invalid"],
      [JSON.stringify({ governed_clinical_claim: { canonical_citation: "   " } }), "governed_canonical_citation_invalid"],
    ])(`keeps malformed non-reference governed content fail closed at ${path}`, (content, reason) => {
      expect(() => renderKnowledgeEvidenceCitationV1({
        evidence_role: "can_drive_recommendation",
        citation: {
          kind: "structured_entry",
          namespace: "guideline",
          source_id: "source-01",
          entry_id: "entry-01",
        },
        content,
      }, path)).toThrow(`${path}_${reason}`);
    });

    it.each([
      ["validity=superseded", { validity: "superseded" }],
      ["validity=withdrawn", { validity: "withdrawn" }],
      ["validity=retracted", { validity: "retracted" }],
      ["validity=blocked", { validity: "blocked" }],
      ["trust_tier is not local_fixture", { trust_tier: "curated" }],
      ["representation is not structured", { representation: "hybrid" }],
      ["evidence_role cannot drive recommendations", { evidence_role: "candidate_only" }],
      ["citation kind is not governed_fixture", {
        citation: {
          kind: "structured_entry",
          namespace: "clinical_rule",
          source_id: "source_kw_rule_fixture_001",
          entry_id: "kw_rule_fixture_001",
          version: "v1",
        },
      }],
      ["citation is missing", { citation: undefined }],
      ["citation string does not match the fixture entry", { citation: "fixture:kw_rule_fixture_999" }],
      ["citation is an invalid object", { citation: { kind: "governed_fixture", fixture_id: "source_kw_rule_fixture_001" } }],
    ])(`keeps fixture classification near miss %s strict at ${path}`, (_label, overrides) => {
      expect(() => renderKnowledgeEvidenceCitationV1(
        governedFixtureRow(GOVERNED_FIXTURE_TUPLES[0], overrides),
        path,
      )).toThrow(`${path}_governed_content_invalid`);
    });

    it.each([
      ["unknown well-formed identity", governedFixtureRow(GOVERNED_FIXTURE_TUPLES[0], {
        entry_id: "kw_rule_fixture_999",
        source_id: "source_kw_rule_fixture_999",
        citation: { kind: "governed_fixture", fixture_id: "source_kw_rule_fixture_999", entry_id: "kw_rule_fixture_999", fixture_version: "v1" },
      })],
      ["altered entry suffix", governedFixtureRow(GOVERNED_FIXTURE_TUPLES[0], {
        entry_id: "kw_rule_fixture_001_forged",
        citation: { kind: "governed_fixture", fixture_id: "source_kw_rule_fixture_001", entry_id: "kw_rule_fixture_001_forged", fixture_version: "v1" },
      })],
      ["altered fixture/source suffix", governedFixtureRow(GOVERNED_FIXTURE_TUPLES[0], {
        source_id: "source_kw_rule_fixture_001_forged",
        citation: { kind: "governed_fixture", fixture_id: "source_kw_rule_fixture_001_forged", entry_id: "kw_rule_fixture_001", fixture_version: "v1" },
      })],
      ["row/citation entry mismatch", governedFixtureRow(GOVERNED_FIXTURE_TUPLES[0], {
        citation: { kind: "governed_fixture", fixture_id: "source_kw_rule_fixture_001", entry_id: "kw_rule_fixture_002", fixture_version: "v1" },
      })],
      ["row/citation source mismatch", governedFixtureRow(GOVERNED_FIXTURE_TUPLES[0], {
        citation: { kind: "governed_fixture", fixture_id: "source_kw_rule_fixture_002", entry_id: "kw_rule_fixture_001", fixture_version: "v1" },
      })],
      ["wrong source type", governedFixtureRow(GOVERNED_FIXTURE_TUPLES[0], { source_type: "guideline" })],
      ["wrong fixture version", governedFixtureRow(GOVERNED_FIXTURE_TUPLES[0], {
        citation: { kind: "governed_fixture", fixture_id: "source_kw_rule_fixture_001", entry_id: "kw_rule_fixture_001", fixture_version: "v2" },
      })],
      ["mixed known tuple identities", governedFixtureRow(GOVERNED_FIXTURE_TUPLES[0], {
        source_id: "source_kw_guideline_fixture_001",
        citation: { kind: "governed_fixture", fixture_id: "source_kw_guideline_fixture_001", entry_id: "kw_rule_fixture_001", fixture_version: "v1" },
      })],
    ])(`keeps fixture identity near miss %s strict at ${path}`, (_label, row) => {
      expect(() => renderKnowledgeEvidenceCitationV1(row, path))
        .toThrow(`${path}_governed_content_invalid`);
    });

    it.each([
      ["not JSON", "governed_content_invalid"],
      [JSON.stringify({ unrelated: true }), "governed_claim_invalid"],
      [JSON.stringify({ governed_clinical_claim: { canonical_citation: "   " } }), "governed_canonical_citation_invalid"],
    ])(`keeps ineligible governed-fixture content fail closed at ${path}: %s`, (content, reason) => {
      expect(() => renderKnowledgeEvidenceCitationV1(governedFixtureRow(GOVERNED_FIXTURE_TUPLES[0], {
        trust_tier: "curated",
        content,
      }), path)).toThrow(`${path}_${reason}`);
    });

    it(`keeps governed content authoritative for an ineligible fixture-shaped row at ${path}`, () => {
      const row = governedFixtureRow(GOVERNED_FIXTURE_TUPLES[0], {
        trust_tier: "curated",
        content: JSON.stringify({ governed_clinical_claim: { canonical_citation: "Governed canonical citation v1" } }),
      });
      expect(renderKnowledgeEvidenceCitationV1(row, path)).toBe("Governed canonical citation v1");
      expect(renderKnowledgeEvidenceCitationV1(row, path)).not.toBe(expectedFixtureCitation(row));
    });

    it(`keeps the reference-only citation branch unchanged at ${path}`, () => {
      expect(renderKnowledgeEvidenceCitationV1({
        evidence_role: "reference_only",
        citation: {
          kind: "document_chunk",
          namespace: "document_rag",
          doc_id: "public-document",
          chunk_id: "chunk-01",
        },
        content: "Plain reference text; deliberately not JSON.",
      }, path)).toBe("doc:public-document/chunk-01");
      expect(() => renderKnowledgeEvidenceCitationV1({
        evidence_role: "reference_only",
        citation: "doc:public-document/chunk-01",
        content: "Plain reference text.",
      }, path)).toThrow(`${path}_reference_citation_invalid`);
    });
  }

  it("uses governed content rather than falling back to a structured citation for non-reference evidence", () => {
    expect(renderKnowledgeEvidenceCitationV1({
      evidence_role: "can_drive_recommendation",
      citation: {
        kind: "structured_entry",
        namespace: "guideline",
        source_id: "source-01",
        entry_id: "entry-01",
      },
      content: JSON.stringify({ governed_clinical_claim: { canonical_citation: "Guideline canonical citation v1" } }),
    }, "publication_evidence_knowledge")).toBe("Guideline canonical citation v1");
  });
});
