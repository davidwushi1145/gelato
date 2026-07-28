import type { EvidenceBundle, EvidenceExclusionItem, EvidenceItem, KnowledgeUpsertPlan, PolicyMode } from "../types.ts";
import { DENIED_ARGUMENT_SEGMENTS, isControlledBackendProfile, normalizePolicyMode } from "./rules.ts";

interface StringAtPath {
  text: string;
  path: string[];
}

function flattenStrings(value: unknown): StringAtPath[] {
  const out: StringAtPath[] = [];
  const stack: Array<{ value: unknown; path: string[] }> = [{ value, path: [] }];
  const visited = new WeakSet<object>();
  while (stack.length) {
    const frame = stack.pop();
    if (!frame) continue;
    const current = frame.value;
    if (typeof current === "string") out.push({ text: current, path: frame.path });
    else if (current && typeof current === "object") {
      if (visited.has(current)) continue;
      visited.add(current);
      if (Array.isArray(current)) {
        for (let index = 0; index < current.length; index += 1) {
          stack.push({ value: current[index], path: [...frame.path, String(index)] });
        }
        continue;
      }
      for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
        out.push({ text: key, path: [...frame.path, key] });
        stack.push({ value: child, path: [...frame.path, key] });
      }
    }
  }
  return out;
}

function isPathLike(path: string[]): boolean {
  return path
    .filter((segment) => !/^\d+$/.test(segment))
    .some((segment) => /(path|paths|file|files|dir|dirs|directory|directories|filename|filenames|filepath|filepaths|source_path|source_paths|manifest_path|manifest_paths)/i.test(segment));
}

export function assertNoDeniedArguments(args: unknown): void {
  const strings = flattenStrings(args);
  for (const { text, path } of strings) {
    const lower = text.toLowerCase();
    if (isPathLike(path) && lower.includes("..")) throw new Error("Evidence policy denied path traversal argument");
    const normalized = lower.split(/[\\/\s:]+/).filter(Boolean);
    for (const denied of DENIED_ARGUMENT_SEGMENTS) {
      if (lower === denied || normalized.includes(denied) || lower.includes(`/${denied}/`)) {
        throw new Error(`Evidence policy denied unsafe argument segment: ${denied}`);
      }
    }
  }
}

export function assertValidPolicyMode(mode?: string): PolicyMode {
  return normalizePolicyMode(mode);
}

export function assertUpsertAllowed(args: { mode?: string; backend_profile?: string; idempotency_key?: string }): void {
  if (args.mode === "apply") {
    if (!isControlledBackendProfile(args.backend_profile)) throw new Error("Knowledge collection apply requires a controlled backend_profile");
    if (!args.idempotency_key) throw new Error("Knowledge collection apply requires an idempotency_key");
  }
}

type CitationShape = Pick<EvidenceItem, "source_type" | "event_ref" | "doc_id" | "chunk_id" | "policy_status" | "citation">;

function validateCitationShape(item: CitationShape): string[] {
  const violations: string[] = [];
  if (item.source_type === "case_event" && !item.event_ref) violations.push("case_event_missing_event_ref");
  if (item.source_type === "knowledge_chunk" && (!item.doc_id || !item.chunk_id)) violations.push("knowledge_chunk_missing_doc_or_chunk_id");
  if (item.source_type === "case_event" && !item.citation.startsWith("case:")) violations.push("case_event_bad_citation_namespace");
  if (item.source_type === "semantic_feature" && !item.citation.startsWith("case:")) violations.push("semantic_feature_bad_citation_namespace");
  if (item.source_type === "knowledge_chunk" && !item.citation.startsWith("doc:")) violations.push("knowledge_chunk_bad_citation_namespace");
  if (item.source_type === "knowledge_context" && !/^(doc|structured|fixture|opaque):/.test(item.citation)) violations.push("knowledge_context_bad_citation_namespace");
  if (item.event_ref && item.chunk_id && item.policy_status === "model_facing") violations.push("model_facing_cross_namespace_item");
  return violations;
}

export function validateEvidenceItem(item: EvidenceItem): string[] {
  return validateCitationShape(item);
}

export function validateEvidenceExclusionItem(item: EvidenceExclusionItem): string[] {
  const violations = validateCitationShape({
    source_type: item.source_type,
    event_ref: item.event_ref ?? undefined,
    doc_id: item.doc_id ?? undefined,
    chunk_id: item.chunk_id ?? undefined,
    policy_status: item.policy_status,
    citation: item.citation,
  });
  if ("text" in item) violations.push("exclusion_item_must_not_include_text");
  return violations;
}

export function validateEvidenceBundle(bundle: EvidenceBundle): string[] {
  return [
    ...bundle.items.flatMap(validateEvidenceItem),
    ...bundle.excluded_items.flatMap(validateEvidenceExclusionItem),
  ];
}

export function assertEvidenceBundleValid(bundle: EvidenceBundle): void {
  const violations = validateEvidenceBundle(bundle);
  if (violations.length > 0) throw new Error(`Evidence bundle failed policy validation: ${violations.join(",")}`);
}

export function summarizeUpsert(plan: KnowledgeUpsertPlan): string {
  return `${plan.mode} ${plan.collection_id}: ${plan.planned_actions.length} planned, ${plan.applied_actions.length} applied`;
}
