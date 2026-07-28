export const EmptyParams = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const;

export const SemanticToolParams = EmptyParams;
export type SemanticToolArgs = Record<string, never>;
