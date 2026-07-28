import {
  computeSafetyContextDigestV1,
  sha256DigestCanonicalJsonV1,
  validateCanonicalSafetyContextArtifactV1,
} from "@gelato/schemas";
import { digestCanonical, type JsonValue } from "./canonical-identity.js";
import { PersistenceError } from "./errors.js";

function record(value: JsonValue): Readonly<Record<string, JsonValue>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
  }
  return value;
}

/**
 * Recomputes semantic identity for artifact kinds whose canonical body is the
 * authority. This is deliberately invoked by the repository on every write
 * and read so recovery cannot rely on a mutable semantic_digest column alone.
 */
export function assertArtifactSemanticIdentity(
  artifactKind: string,
  queryProjection: JsonValue,
  semanticDigest: string,
  bindingDigest?: string,
): void {
  if (artifactKind === "safety_context") {
    const validated = validateCanonicalSafetyContextArtifactV1(queryProjection);
    if (!validated.ok || bindingDigest === undefined) {
      throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
    }
    const { context_digest: contextDigest, ...payload } = validated.value;
    const computedContextDigest = computeSafetyContextDigestV1(payload);
    const computedBindingDigest = sha256DigestCanonicalJsonV1(validated.value.binding);
    if (contextDigest.replace(/^sha256:/, "") !== semanticDigest.replace(/^sha256:/, "")
      || computedContextDigest !== contextDigest
      || computedBindingDigest.replace(/^sha256:/, "") !== bindingDigest.replace(/^sha256:/, "")) {
      throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
    }
    return;
  }
  if (artifactKind !== "package_tool_call") return;

  const call = record(queryProjection);
  if (typeof call.operation !== "string"
    || typeof call.stage !== "string"
    || typeof call.execution_input_digest !== "string"
    || call.operation_input === undefined
    || call.tool_details === undefined
    || call.package_result === undefined
    || digestCanonical(queryProjection) !== semanticDigest) {
    throw new PersistenceError("ARTIFACT_INTEGRITY_ERROR");
  }
}
