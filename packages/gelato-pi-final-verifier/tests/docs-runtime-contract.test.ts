import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const PACKAGE_ROOT = "packages/gelato-pi-final-verifier";
const files = {
  readme: "README.md",
  changelog: "CHANGELOG.md",
  skill: "skills/gelato-final-verifier/SKILL.md",
  prompt: "prompts/final-verifier-render.md",
  adr: "docs/adr/2026-07-08-phase0-contract-boundary.md",
  contract: "docs/p0-contract.md",
  reviewGates: "docs/contract-review-gates.md",
  packAudit: "docs/pack-audit.md",
  verify: "docs/tools/verify.md",
  build: "docs/tools/build-package.md",
  types: "src/types.ts",
} as const;

type Surface = keyof typeof files;

function read(surface: Surface): string {
  return fs.readFileSync(path.join(PACKAGE_ROOT, files[surface]), "utf8");
}

function combined(...surfaces: Surface[]): string {
  return surfaces.map(read).join("\n");
}

function expectConcept(text: string, patterns: readonly RegExp[]): void {
  for (const pattern of patterns) expect(text).toMatch(pattern);
}

const activeSurfaces: Surface[] = ["readme", "changelog", "skill", "prompt", "contract", "verify", "build", "types"];
const guidanceSurfaces: Surface[] = ["readme", "skill", "prompt", "verify", "build"];
const EXPECTED_GUIDANCE_FILES = [
  "docs/adr/2026-07-08-phase0-contract-boundary.md",
  "docs/contract-review-gates.md",
  "docs/p0-contract.md",
  "docs/pack-audit.md",
  "docs/tools/build-package.md",
  "docs/tools/verify.md",
  "prompts/final-verifier-render.md",
  "skills/gelato-final-verifier/SKILL.md",
] as const;
const ERROR_CATEGORIES = [
  "final_verifier_lineage_resolver_error",
  "final_verifier_lineage_validation_error",
  "locked_snapshot_resolver_error",
  "evidence_bundle_resolver_error",
  "evidence_bundle_validation_error",
  "site_policy_attestation_error",
  "safety_feedback_resolver_error",
  "source_safety_review_attestation_error",
  "final_verification_store_write_error",
  "final_verification_store_read_error",
  "final_verification_store_integrity_error",
  "final_verification_construction_error",
  "final_verifier_package_construction_error",
  "final_verifier_package_store_write_error",
  "final_verifier_package_store_read_error",
  "final_verifier_package_store_integrity_error",
] as const;

describe("FV-DOC shipped runtime contract", () => {
  it("FV-DOC-001 removes active FV-0 stub claims", () => {
    const forbidden = [
      /both tools (?:are )?(?:unavailable )?stubs/i,
      /both tools as unavailable stubs/i,
      /FV-0 (?:exposes|has|uses|rules?:).*stubs?/i,
      /FV-0 stubs? never return passed/i,
      /keep implementation fail-closed and unavailable until FV-1\/FV-2/i,
    ];
    for (const surface of activeSurfaces) {
      const text = read(surface);
      for (const pattern of forbidden) expect(text, `${files[surface]} contains an active FV-0 claim`).not.toMatch(pattern);
    }
  });

  it("FV-DOC-002 describes both current refs-only capabilities", () => {
    const text = combined("readme", "skill", "contract", "verify", "build");
    expectConcept(text, [
      /pi_final_verifier\.verify/,
      /refs-only/i,
      /resolver-backed/i,
      /pi_final_verifier\.build_package/,
      /final[_ -]verification[_ -]ref/i,
      /trusted/i,
      /package builder/i,
    ]);
  });

  it("FV-DOC-003 separates operational and presentation status and fixes canonical text", () => {
    const text = combined(...guidanceSurfaces, "contract");
    expectConcept(text, [
      /FinalVerifierToolEnvelopeV2|final_verifier_tool_envelope\.v2/,
      /execution_status/,
      /presentation_status/,
      /status/,
      /\[FINAL VERIFICATION\] display_allowed=true/,
      /\[FINAL VERIFICATION\] display_allowed=false/,
      /raw (?:tool )?(?:content|text)/i,
      /trusted details/i,
    ]);
    expect(text).toMatch(/fixed.*blocked.*failed.*unavailable|blocked.*failed.*unavailable.*fixed/is);
    expect(text).toMatch(/untrusted|incomplete|not completed/i);
  });

  it("FV-DOC-004 preserves completed non-display refs for HumanReview continuity", () => {
    const text = combined("readme", "skill", "contract", "verify", "build");
    expectConcept(text, [
      /display_allowed=false/,
      /(?:tool-facing|presentation).*status.*blocked|status.*blocked.*(?:tool-facing|presentation)/is,
      /final_verification_ref/,
      /retain|preserv/i,
      /HumanReview/,
      /critical/i,
      /noncritical|non-critical/i,
    ]);
  });

  it("FV-DOC-005 marks the FV-0 ADR historical and superseded with a current-contract link", () => {
    const adr = read("adr");
    expect(adr).toMatch(/Historical/i);
    expect(adr).toMatch(/Superseded/i);
    expect(adr).toMatch(/\.\.\/\.\.\/p0-contract\.md|\.\.\/p0-contract\.md|docs\/p0-contract\.md/);
  });

  it("FV-DOC-006 keeps packaged guidance aligned with the complete fail-closed contract", () => {
    const text = combined("readme", "changelog", "skill", "prompt", "contract", "reviewGates", "verify", "build");
    expectConcept(text, [
      /display_candidate_ids/,
      /exact/i,
      /Recommendation/,
      /unique.*(?:required )?seams?|(?:required )?seams?.*unique/is,
      /source-only/i,
      /current-aware/i,
      /source.*attestation|attestation.*source/is,
      /current.*attestation|attestation.*current/is,
      /typed evidence|canonical evidence (?:artifact|bundle)/i,
      /recommendation_support/,
      /site-policy|site policy/i,
      /local_protocol/,
      /deterministic/i,
      /generated_at/,
      /revision-ref-<token>|revision-ref-/,
      /bounded/i,
      /raw exception/i,
    ]);
    const documentedErrorCategories = [...new Set(text.match(/\b[a-z][a-z0-9_]+_error\b/g) ?? [])].sort();
    expect(documentedErrorCategories).toEqual([...ERROR_CATEGORIES].sort());

    const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8")) as { files: string[] };
    expect(pkg.files.filter((entry) => /^(?:docs|skills|prompts)\//.test(entry)).sort()).toEqual([...EXPECTED_GUIDANCE_FILES].sort());
    expect(pkg.files.filter((entry) => /^(?:docs|skills|prompts|extensions)\/?$/.test(entry))).toEqual([]);

    const skill = read("skill");
    const prompt = read("prompt");
    for (const guidance of [skill, prompt]) {
      expect(guidance).toMatch(/refs-only/i);
      expect(guidance).toMatch(/display_allowed/);
      expect(guidance).toMatch(/HumanReview/);
    }
    expect(skill).toMatch(/fail(?:s|ed)?[- ]closed/i);
    expect(prompt).toMatch(/fixed failure text/i);
    expect(prompt).toMatch(/untrusted or incomplete/i);
  });
});
