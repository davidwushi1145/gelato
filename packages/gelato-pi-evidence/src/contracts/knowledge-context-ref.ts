export const KNOWLEDGE_CONTEXT_REF_PATTERN_SOURCE = "^kwctx_v1_[A-Za-z0-9_-]{43}$" as const;
export const KNOWLEDGE_CONTEXT_REF_PATTERN = new RegExp(KNOWLEDGE_CONTEXT_REF_PATTERN_SOURCE);
export const KNOWLEDGE_CONTEXT_REF_SCHEMA = {
  type: "string",
  pattern: KNOWLEDGE_CONTEXT_REF_PATTERN_SOURCE,
  minLength: 52,
  maxLength: 52,
} as const;

export type KnowledgeContextRef = string;

export function isKnowledgeContextRef(value: unknown): value is KnowledgeContextRef {
  return typeof value === "string" && KNOWLEDGE_CONTEXT_REF_PATTERN.test(value);
}

export function assertKnowledgeContextRef(value: unknown): KnowledgeContextRef {
  if (!isKnowledgeContextRef(value)) throw new Error("ARTIFACT_REF_MALFORMED");
  return value;
}
