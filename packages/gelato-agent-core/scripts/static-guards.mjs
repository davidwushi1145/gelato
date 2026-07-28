import { access, readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const forbidden = [/pi-agent\/src\//];
const intentionalSealedOracleGuards = new Set([
  join(root, "tests", "scenario", "reference-guards.ts"),
  join(root, "tests", "scenario", "reference-guards.test.ts"),
  join(root, "tests", "scenario", "scenario-harness.test.ts"),
]);
const localSourceRoot = `${join(root, "src")}${sep}`;
const importSpecifier = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)["']([^"']+)["']/g;

function assertNoPackageDeepSourceImport(path, source) {
  for (const match of source.matchAll(importSpecifier)) {
    const specifier = match[1];
    if (!specifier?.includes("/src/")) continue;
    const resolved = specifier.startsWith(".") ? resolve(dirname(path), specifier) : undefined;
    if (resolved?.startsWith(localSourceRoot)) continue;
    throw new Error(`Forbidden package deep src import in ${path}: ${specifier}`);
  }
}

async function visit(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await visit(path);
    else if (entry.name.endsWith(".ts")) {
      const source = await readFile(path, "utf8");
      for (const pattern of forbidden) {
        if (pattern.test(source)) throw new Error(`Forbidden private import/read in ${path}: ${pattern}`);
      }
      if (/sealed_oracles\//.test(source) && !intentionalSealedOracleGuards.has(path)) {
        throw new Error(`Forbidden private import/read in ${path}: /sealed_oracles\\//`);
      }
      assertNoPackageDeepSourceImport(path, source);
    }
  }
}

await visit(join(root, "src"));
await visit(join(root, "tests"));
await access(join(root, "src", "adapters", "knowledge-context-host.ts"))
  .then(() => { throw new Error("Legacy Agent Core knowledge-context host still exists"); }, () => undefined);
const referenceHarness = await readFile(join(root, "src", "runtime", "reference-scenario-harness.ts"), "utf8");
for (const forbiddenRuntimeDependency of ["input.name", "manifestDigest", "expectedTerminal"]) {
  if (referenceHarness.includes(forbiddenRuntimeDependency)) {
    throw new Error(`Reference execution depends on assertion/report metadata: ${forbiddenRuntimeDependency}`);
  }
}
for (const forbiddenKnowledgeProjection of [
  "knowledge_context_ref:",
  'artifactKind: "knowledge_context"',
  "deriveKnowledgeContextCapabilityRef",
]) {
  if (referenceHarness.includes(forbiddenKnowledgeProjection)) {
    throw new Error(`Reference execution retains a forbidden durable knowledge capability projection: ${forbiddenKnowledgeProjection}`);
  }
}

const compositionRoot = await readFile(join(root, "src", "runtime", "composition-root.ts"), "utf8");
for (const duplicateOwner of ["ImmutableGovernedKnowledgeHost", "CasePackStoreContract"]) {
  if (compositionRoot.includes(duplicateOwner)) throw new Error(`Composition retains duplicate knowledge/Evidence ownership: ${duplicateOwner}`);
}
for (const canonicalKnowledgeSeam of [
  "PostgresKnowledgeContextPersistenceV1",
  "createKnowledgeContextArtifactStoreV1",
  "createKnowledgeContextResolverFactoryV1",
]) {
  if (!compositionRoot.includes(canonicalKnowledgeSeam)) throw new Error(`Composition is missing canonical knowledge seam: ${canonicalKnowledgeSeam}`);
}
const compositionRootWithoutComments = compositionRoot
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/.*$/gm, "");
for (const [regionalSafetySeam, pattern] of [
  ["createSafetyContextHostFacadeV1", /\bcreateSafetyContextHostFacadeV1\b/],
  ["safetyContextFacade", /\bsafetyContextFacade\s*[,}]/],
]) {
  if (!pattern.test(compositionRootWithoutComments)) throw new Error(`Composition is missing regional safety seam: ${regionalSafetySeam}`);
}
for (const requiredCurrentPolicyOwnership of [
  'runtimeSafetyPolicyVersion = regionalFeasibilityMode === "decisioning_v1"',
  '"safety_policy.v2" as const',
  '"safety_policy.v1" as const',
  "expectedSafetyPolicyVersion: _callerExpectedSafetyPolicyVersion",
  "safetyPolicyVersion: _callerSafetyPolicyVersion",
  "expectedSafetyPolicyVersion: runtimeSafetyPolicyVersion",
  "safetyPolicyVersion: runtimeSafetyPolicyVersion",
]) {
  if (!compositionRoot.includes(requiredCurrentPolicyOwnership)) {
    throw new Error(`Composition is missing single-owner current safety policy enforcement: ${requiredCurrentPolicyOwnership}`);
  }
}

const syntheticStore = await readFile(join(root, "src", "adapters", "synthetic-public-case-pack-store.ts"), "utf8");
for (const evidencePolicySeam of ["classifyEventPolicy", "eventVisibleInMode", "normalizePolicyMode"]) {
  if (!syntheticStore.includes(evidencePolicySeam)) throw new Error(`Synthetic adapter is missing Evidence policy seam: ${evidencePolicySeam}`);
}
if (syntheticStore.includes('event.domain === "medication" && event.model_facing_allowed && !event.report_only')) {
  throw new Error("Synthetic adapter retains duplicate Evidence policy filtering");
}

const syntheticRunner = await readFile(join(root, "src", "runtime", "synthetic-agent-runner.ts"), "utf8");
for (const a0ProtocolLock of [
  'systemPrompt: "Call the single available tool exactly once. After receiving the tool result, provide one concise final answer without calling the tool again. The tool owns the complete governed stage order; do not simulate or decompose it.",',
  "tools: [tool],",
  'name: "run_synthetic_reference_scenario",',
]) {
  if (!syntheticRunner.includes(a0ProtocolLock)) throw new Error(`Synthetic A0 protocol lock missing: ${a0ProtocolLock}`);
}
if (syntheticRunner.includes("runtime/autonomous")) throw new Error("Synthetic A0 imports autonomous runtime");

const autonomousRoot = join(root, "src", "runtime", "autonomous");
for (const file of await readdir(autonomousRoot)) {
  if (!file.endsWith(".ts")) continue;
  const source = await readFile(join(autonomousRoot, file), "utf8");
  for (const forbiddenAutonomousPattern of [
    "sealed_oracles",
    "allowed_next_tools",
    "stage_filtered",
    "JSON.parse(",
    'toolExecution: "parallel"',
  ]) {
    if (source.includes(forbiddenAutonomousPattern)) {
      throw new Error(`Autonomous runtime contains forbidden pattern ${forbiddenAutonomousPattern}: ${file}`);
    }
  }
}

const canonicalIdentity = await readFile(join(root, "src", "runtime", "canonical-identity.ts"), "utf8");
for (const forbiddenCanonicalImplementation of [
  /\bcreateHash\s*\(/,
  /\bfunction\s+canonicalize\w*\s*\(/,
  /\bArray\.isArray\s*\(/,
  /\bObject\.keys\s*\(/,
  /\bReflect\.ownKeys\s*\(/,
]) {
  if (forbiddenCanonicalImplementation.test(canonicalIdentity)) {
    throw new Error(`Agent Core must delegate canonical JSON recursion and hashing to @gelato/schemas: ${forbiddenCanonicalImplementation}`);
  }
}
for (const requiredSchemasDelegate of [
  "canonicalizePersistenceJsonV1",
  "sha256HexCanonicalPersistenceJsonV1",
  "sha256HexV1",
]) {
  if (!canonicalIdentity.includes(requiredSchemasDelegate)) {
    throw new Error(`Agent Core canonical identity is missing schemas delegate: ${requiredSchemasDelegate}`);
  }
}
console.log("agent-core static guards: PASS");
