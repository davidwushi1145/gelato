import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import {
  classifyEventPolicy,
  eventVisibleInMode,
  normalizePolicyMode,
  type CaseRecord,
  type CaseSummary,
  type ClinicalEvent,
  type PolicyMode,
  type SemanticFeature,
} from "@gelato/pi-evidence";
import type { TrustedCasePackSource, TrustedCaseReleaseDescriptor } from "../runtime/composition-root.js";

const CASES_FILE = "agent_visible_cases.jsonl";
const MANIFEST_FILE = "audits/synthetic_agent_pack_manifest.json";
const PRIVATE_SEGMENT = ["sealed", "oracles"].join("_");
const PUBLIC_CASE_COUNT = 2;

type JsonRecord = Record<string, unknown>;

function record(value: unknown, code: string): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(code);
  return value as JsonRecord;
}

function string(value: unknown, code: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(code);
  return value;
}

function array(value: unknown, code: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(code);
  return value;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isForbiddenPrivatePackPath(value: string): boolean {
  const absolute = resolve(value);
  const components = relative(parse(absolute).root, absolute).split(sep).filter(Boolean);
  return components.includes(PRIVATE_SEGMENT);
}

function inspectionBase(absolute: string): string {
  const candidates = [resolve(process.cwd()), resolve(tmpdir())]
    .filter((candidate) => {
      const fromCandidate = relative(candidate, absolute);
      return fromCandidate === "" || (!fromCandidate.startsWith(`..${sep}`) && fromCandidate !== ".." && !isAbsolute(fromCandidate));
    })
    .sort((left, right) => right.length - left.length);
  return candidates[0] ?? parse(absolute).root;
}

async function assertNoSymlinkComponents(value: string, trustedBase?: string): Promise<void> {
  const absolute = resolve(value);
  const base = trustedBase === undefined ? inspectionBase(absolute) : resolve(trustedBase);
  let current = base;
  for (const component of relative(base, absolute).split(sep).filter(Boolean)) {
    current = join(current, component);
    if ((await lstat(current)).isSymbolicLink()) throw new Error("synthetic_case_store_symlink_forbidden");
  }
}

async function publicFile(root: string, requested: string): Promise<string> {
  if (isAbsolute(requested) || (requested !== CASES_FILE && requested !== MANIFEST_FILE)) throw new Error("synthetic_case_store_path_not_allowlisted");
  const requestedTarget = resolve(root, requested);
  await assertNoSymlinkComponents(requestedTarget, root);
  const canonicalRoot = await realpath(root);
  const canonicalTarget = await realpath(requestedTarget);
  const fromRoot = relative(canonicalRoot, canonicalTarget);
  if (fromRoot === "" || fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    throw new Error("synthetic_case_store_path_escape");
  }
  return canonicalTarget;
}

function semantic(value: unknown): SemanticFeature {
  const row = record(value, "synthetic_case_store_semantic_invalid");
  const conceptSystem = string(row.concept_system, "synthetic_case_store_concept_system_invalid");
  const vocabToken = string(row.vocab_token, "synthetic_case_store_vocab_token_invalid");
  if (conceptSystem !== "ATC" || !vocabToken.startsWith("ATC_")) throw new Error("synthetic_case_store_non_atc_semantic");
  return {
    domain: "medication",
    concept_system: "ATC",
    vocab_id: typeof row.vocab_id === "number" || typeof row.vocab_id === "string" ? row.vocab_id : undefined,
    vocab_token: vocabToken,
    feature_count: Number(row.feature_count),
    presence: row.presence === true,
    source_event_count: Number(row.source_event_count),
    unknown_bucket_applied: row.unknown_bucket_applied === true,
  };
}

function assertPublicDomainDecision(event: ClinicalEvent): void {
  const semantics = event.model_facing_semantics.length;
  const valid = event.domain_decision === "model_input_reuse_candidate"
    ? event.domain === "medication" && event.report_only === false && semantics > 0
    : event.domain_decision === "staging_only_candidate"
      ? (event.domain === "lab" || event.domain === "transfer") && event.report_only === false && semantics === 0
      : event.domain_decision === "report_only"
        ? event.domain === "unsupported_report_only" && event.report_only === true && semantics === 0
        : false;
  if (!valid) throw new Error("synthetic_case_store_domain_decision_incoherent");
}

function parseCase(value: unknown): CaseRecord & { readonly split: string } {
  const row = record(value, "synthetic_case_store_case_invalid");
  const caseId = string(row.case_id, "synthetic_case_store_case_id_invalid");
  const landmarkId = string(row.landmark_id, "synthetic_case_store_landmark_id_invalid");
  const semantics = array(row.model_safe_semantics, "synthetic_case_store_semantics_invalid").map(semantic);
  const timeline = array(row.timeline, "synthetic_case_store_timeline_invalid").map((entry, index): ClinicalEvent => {
    const event = record(entry, "synthetic_case_store_event_invalid");
    const modelFacingSemantics = array(event.model_facing_semantics, "synthetic_case_store_event_semantics_invalid").map(semantic);
    const parsed = {
      case_id: caseId,
      landmark_id: landmarkId,
      event_ref: string(event.event_ref, "synthetic_case_store_event_ref_invalid"),
      event_index: index + 1,
      relative_time: string(event.relative_time, "synthetic_case_store_relative_time_invalid"),
      source_event_table: string(event.source_event_table, "synthetic_case_store_source_table_invalid"),
      domain: string(event.domain, "synthetic_case_store_domain_invalid"),
      domain_decision: string(event.domain_decision, "synthetic_case_store_domain_decision_invalid"),
      model_facing_allowed: modelFacingSemantics.length > 0,
      report_only: event.report_only === true,
      blocked_reason: null,
      unsupported_reason: null,
      payload_summary: string(event.text, "synthetic_case_store_text_invalid"),
      audit_note: typeof event.audit_note === "string" ? event.audit_note : null,
      model_facing_semantics: modelFacingSemantics,
    };
    assertPublicDomainDecision(parsed);
    return parsed;
  });
  return {
    case_id: caseId,
    landmark_id: landmarkId,
    summary: `Public Synthetic case ${caseId}.`,
    timeline,
    semantic_features: semantics,
    split: "synthetic",
  };
}

export async function createSyntheticPublicCasePackStore(root: string): Promise<Readonly<{
  store: TrustedCasePackSource;
  release: TrustedCaseReleaseDescriptor;
}>> {
  if (isForbiddenPrivatePackPath(root)) {
    throw new Error("synthetic_case_store_root_forbidden");
  }
  await assertNoSymlinkComponents(root);
  const [casesPath, manifestPath] = await Promise.all([publicFile(root, CASES_FILE), publicFile(root, MANIFEST_FILE)]);
  const [casesBytes, manifestBytes] = await Promise.all([readFile(casesPath), readFile(manifestPath)]);
  const manifest = record(JSON.parse(manifestBytes.toString("utf8")), "synthetic_case_store_manifest_invalid");
  const outputArtifacts = record(manifest.output_artifacts, "synthetic_case_store_manifest_outputs_invalid");
  const visibleCases = record(outputArtifacts.agent_visible_cases, "synthetic_case_store_manifest_cases_invalid");
  const casesDigest = sha256(casesBytes);
  if (visibleCases.sha256 !== casesDigest || visibleCases.size_bytes !== casesBytes.byteLength) {
    throw new Error("synthetic_case_store_source_fingerprint_mismatch");
  }
  const cases = casesBytes.toString("utf8").trimEnd().split("\n").map((line) => parseCase(JSON.parse(line)));
  if (cases.length !== PUBLIC_CASE_COUNT || new Set(cases.map((entry) => entry.case_id)).size !== PUBLIC_CASE_COUNT) {
    throw new Error("synthetic_case_store_population_invalid");
  }
  const byId = new Map(cases.map((entry) => [entry.case_id, entry]));
  const store: TrustedCasePackSource = Object.freeze({
    async assertCurrentRelease(expected: TrustedCaseReleaseDescriptor): Promise<void> {
      const [currentCases, currentManifest] = await Promise.all([readFile(casesPath), readFile(manifestPath)]);
      const actual = {
        [CASES_FILE]: sha256(currentCases),
        [MANIFEST_FILE]: sha256(currentManifest),
      };
      if (expected.releaseId !== `synthetic-public-${actual[CASES_FILE].slice(0, 24)}`
        || expected.caseReleaseDigest !== actual[CASES_FILE]
        || expected.sourceFileDigests[CASES_FILE] !== actual[CASES_FILE]
        || expected.sourceFileDigests[MANIFEST_FILE] !== actual[MANIFEST_FILE]) {
        throw new Error("synthetic_case_store_release_drift");
      }
    },
    async listCases(args?: { limit?: number }): Promise<CaseSummary[]> {
      return cases.slice(0, args?.limit ?? cases.length).map((entry) => ({
        case_id: entry.case_id,
        landmark_id: entry.landmark_id,
        split: entry.split,
        event_count: entry.timeline.length,
        model_safe_semantic_count: entry.semantic_features.length,
        audit_only_count: entry.timeline.filter((event) => classifyEventPolicy(event).policy_status === "audit_only").length,
        report_only_count: entry.timeline.filter((event) => classifyEventPolicy(event).policy_status === "report_only").length,
      }));
    },
    async loadCase(caseId: string): Promise<CaseRecord> {
      const value = byId.get(caseId);
      if (value === undefined) throw new Error("synthetic_case_store_case_not_found");
      return structuredClone(value);
    },
    async getTimeline(caseId: string, filters?: { domains?: string[]; policyMode?: PolicyMode; maxEvents?: number }): Promise<ClinicalEvent[]> {
      const value = byId.get(caseId);
      if (value === undefined) throw new Error("synthetic_case_store_case_not_found");
      const domainFiltered = filters?.domains === undefined
        ? value.timeline
        : value.timeline.filter((event) => filters.domains!.includes(event.domain));
      const mode = normalizePolicyMode(filters?.policyMode);
      const filtered = domainFiltered.filter((event) => eventVisibleInMode(classifyEventPolicy(event).policy_status, mode));
      return structuredClone(filtered.slice(0, filters?.maxEvents ?? filtered.length));
    },
    async getSemanticFeatures(caseId: string): Promise<SemanticFeature[]> {
      const value = byId.get(caseId);
      if (value === undefined) throw new Error("synthetic_case_store_case_not_found");
      return structuredClone(value.semantic_features);
    },
  });
  return Object.freeze({
    store,
    release: Object.freeze({
      releaseId: `synthetic-public-${casesDigest.slice(0, 24)}`,
      caseReleaseDigest: casesDigest,
      sourceFileDigests: Object.freeze({ [CASES_FILE]: casesDigest, [MANIFEST_FILE]: sha256(manifestBytes) }),
    }),
  });
}
