import assert from "node:assert/strict";

const warnings = [];
const originalEmitWarning = process.emitWarning;
process.emitWarning = (warning, options) => {
  warnings.push({ warning: String(warning), code: options?.code });
};

try {
  const schemas = await import("@gelato/schemas");
  const legacySchemas = await import("@oncoloop/schemas");
  assert.deepEqual(Object.keys(legacySchemas).sort(), Object.keys(schemas).sort());
  assert.equal(legacySchemas.resolveFinalVerifierToolName, schemas.resolveFinalVerifierToolName);

  const gelatoPi = await import("@earendil-works/pi-agent-core/gelato");
  const legacyPi = await import("@earendil-works/pi-agent-core/oncoloop");
  assert.deepEqual(Object.keys(legacyPi).sort(), Object.keys(gelatoPi).sort());

  const canonicalTool = schemas.resolveFinalVerifierToolName("gelato_final_verifier_build_package");
  const legacyTool = schemas.resolveFinalVerifierToolName("oncoloop_final_verifier_build_package");
  assert.ok(canonicalTool);
  assert.ok(legacyTool);
  assert.equal(legacyTool.canonicalName, canonicalTool.canonicalName);
  assert.equal(legacyTool.runtimeName, canonicalTool.runtimeName);

  const { resolveSemanticConfig } = await import("../packages/gelato-pi-semantic/dist/src/config.js");
  const legacyEnvConfig = resolveSemanticConfig({ ONCOLOOP_SEMANTIC_CLI: "legacy-semantic-cli" });
  assert.equal(legacyEnvConfig.cliExecutable, "legacy-semantic-cli");

  assert.ok(warnings.some(({ code }) => code === "GELATO_LEGACY_PACKAGE"));
  assert.ok(warnings.some(({ code }) => code === "GELATO_LEGACY_EXPORT"));
  assert.ok(warnings.some(({ code }) => code === "GELATO_LEGACY_ENV"));
} finally {
  process.emitWarning = originalEmitWarning;
}

process.stdout.write("Gelato compatibility verification passed.\n");
