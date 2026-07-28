/**
 * @deprecated Import from `@earendil-works/pi-agent-core/gelato`.
 * This bridge remains for the Gelato v0.1 research-preview compatibility window.
 */
process.emitWarning(
  "@earendil-works/pi-agent-core/oncoloop is deprecated; use @earendil-works/pi-agent-core/gelato.",
  { code: "GELATO_LEGACY_EXPORT" },
);
export * from "../gelato/index.ts";
