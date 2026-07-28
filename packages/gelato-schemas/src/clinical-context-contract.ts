import { sha256DigestCanonicalJsonV1, type PrefixedSha256DigestV1 } from "./canonical-json.ts";

export const CLINICAL_CONTEXT_SCHEMA_VERSION_V1 = "oncoloop_clinical_context.v1" as const;

export interface ClinicalContextEventV1 {
  readonly event_ref: string;
  readonly event_index: number;
  readonly relative_time: string;
  readonly seconds_from_landmark?: number;
  readonly domain: string;
  readonly domain_decision: string;
  readonly payload_summary: string;
  readonly model_facing_semantics: readonly Record<string, unknown>[];
}

export interface ClinicalContextArtifactV1 {
  readonly schema_version: typeof CLINICAL_CONTEXT_SCHEMA_VERSION_V1;
  readonly case_id: string;
  readonly landmark_id: string;
  readonly cutoff_policy: "events_at_or_before_landmark";
  readonly timeline: readonly ClinicalContextEventV1[];
  readonly semantic_features: readonly Record<string, unknown>[];
  readonly context_digest: PrefixedSha256DigestV1 | string;
}

export type ClinicalContextDraftV1 = Omit<ClinicalContextArtifactV1, "context_digest">;

export function computeClinicalContextDigestV1(draft: ClinicalContextDraftV1): PrefixedSha256DigestV1 {
  return sha256DigestCanonicalJsonV1(draft);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepFreeze<T>(value: T, visited = new WeakSet<object>()): T {
  if (value !== null && typeof value === "object") {
    if (visited.has(value)) return value;
    visited.add(value);
    for (const nested of Object.values(value)) deepFreeze(nested, visited);
    Object.freeze(value);
  }
  return value;
}

function immutableCopy<T>(value: T): T {
  return deepFreeze(structuredClone(value));
}

function assertClinicalContextEventV1(value: unknown): asserts value is ClinicalContextEventV1 {
  if (!isRecord(value)
    || typeof value.event_ref !== "string" || value.event_ref.length === 0
    || !Number.isInteger(value.event_index) || (value.event_index as number) < 0
    || typeof value.relative_time !== "string" || value.relative_time.length === 0
    || (value.seconds_from_landmark !== undefined
      && (typeof value.seconds_from_landmark !== "number" || !Number.isFinite(value.seconds_from_landmark)))
    || typeof value.domain !== "string" || value.domain.length === 0
    || typeof value.domain_decision !== "string" || value.domain_decision.length === 0
    || typeof value.payload_summary !== "string"
    || !Array.isArray(value.model_facing_semantics)
    || value.model_facing_semantics.some((entry) => !isRecord(entry))) {
    throw new Error("clinical_context_event_invalid");
  }
}

function parseRelativeSeconds(relativeTime: string): number {
  const match = /^([+-]?\d+(?:\.\d+)?)\s*(s|m|h|d|w)$/i.exec(relativeTime.trim());
  if (match === null) throw new Error("clinical_context_relative_time_invalid");
  const multiplier = ({ s: 1, m: 60, h: 3600, d: 86400, w: 604800 } as const)[
    match[2]!.toLowerCase() as "s" | "m" | "h" | "d" | "w"
  ];
  const seconds = Number(match[1]) * multiplier;
  if (!Number.isFinite(seconds)) throw new Error("clinical_context_relative_time_invalid");
  return seconds;
}

function relativeSeconds(event: Readonly<{ relative_time: string; seconds_from_landmark?: number }>): number {
  const parsed = parseRelativeSeconds(event.relative_time);
  if (event.seconds_from_landmark !== undefined && event.seconds_from_landmark !== parsed) {
    throw new Error("clinical_context_relative_time_mismatch");
  }
  return event.seconds_from_landmark ?? parsed;
}

export function buildClinicalContextArtifactV1(input: Readonly<{
  case_id: string;
  landmark_id: string;
  timeline: readonly ClinicalContextEventV1[];
  semantic_features: readonly Record<string, unknown>[];
}>): ClinicalContextArtifactV1 {
  if (!input.case_id || !input.landmark_id) throw new Error("clinical_context_identity_invalid");
  if (!Array.isArray(input.timeline) || !Array.isArray(input.semantic_features)
    || input.semantic_features.some((entry) => !isRecord(entry))) {
    throw new Error("clinical_context_shape_invalid");
  }
  const timeline = [...input.timeline].map((event) => {
    assertClinicalContextEventV1(event);
    if (relativeSeconds(event) > 0) throw new Error("clinical_context_post_landmark_event_forbidden");
    return immutableCopy(event);
  }).sort((left, right) => relativeSeconds(left) - relativeSeconds(right)
    || left.event_index - right.event_index || left.event_ref.localeCompare(right.event_ref));
  if (new Set(timeline.map((event) => event.event_ref)).size !== timeline.length) {
    throw new Error("clinical_context_event_ref_duplicate");
  }
  const draft: ClinicalContextDraftV1 = Object.freeze({
    schema_version: CLINICAL_CONTEXT_SCHEMA_VERSION_V1,
    case_id: input.case_id,
    landmark_id: input.landmark_id,
    cutoff_policy: "events_at_or_before_landmark",
    timeline: Object.freeze(timeline),
    semantic_features: immutableCopy(input.semantic_features),
  });
  return Object.freeze({ ...draft, context_digest: computeClinicalContextDigestV1(draft) });
}

export function assertClinicalContextArtifactV1(value: unknown): asserts value is ClinicalContextArtifactV1 {
  if (!isRecord(value)) throw new Error("clinical_context_invalid");
  const context = value as Record<string, unknown>;
  const { context_digest: digest, ...draft } = context;
  if (context.schema_version !== CLINICAL_CONTEXT_SCHEMA_VERSION_V1
    || context.cutoff_policy !== "events_at_or_before_landmark"
    || typeof context.case_id !== "string" || context.case_id.length === 0
    || typeof context.landmark_id !== "string" || context.landmark_id.length === 0
    || !Array.isArray(context.timeline) || !Array.isArray(context.semantic_features)
    || typeof digest !== "string"
    || computeClinicalContextDigestV1(draft as unknown as ClinicalContextDraftV1) !== digest) {
    throw new Error("clinical_context_identity_invalid");
  }
  const rebuilt = buildClinicalContextArtifactV1({
    case_id: String(context.case_id ?? ""),
    landmark_id: String(context.landmark_id ?? ""),
    timeline: context.timeline as unknown as ClinicalContextEventV1[],
    semantic_features: context.semantic_features as Record<string, unknown>[],
  });
  if (rebuilt.context_digest !== digest) throw new Error("clinical_context_identity_invalid");
}
