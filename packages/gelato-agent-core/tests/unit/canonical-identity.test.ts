import fs from "node:fs";
import { canonicalizePersistenceJsonV1, sha256HexCanonicalPersistenceJsonV1, sha256HexV1 } from "@gelato/schemas";
import { describe, expect, it } from "vitest";
import {
  PersistenceError,
  canonicalJson,
  digestCanonical,
  deriveAdvisoryLockKey,
  deriveInputBindingDigest,
  deriveRunId,
  deriveStageKey,
  parseAndVerifyCanonicalJson,
  serializePersistenceError,
  sha256Hex,
} from "../../src/index.js";

interface PersistenceCanonicalVectorsV1 {
  readonly successful: readonly { readonly id: string; readonly input: unknown; readonly persistence: string }[];
  readonly runtimeSuccess: readonly { readonly id: string; readonly persistence: string }[];
  readonly profileDifferences: readonly {
    readonly id: string;
    readonly persistence?: string;
    readonly persistenceError?: string;
  }[];
  readonly rejections: readonly { readonly id: string }[];
  readonly parseRejections: readonly string[];
  readonly rawSha256: { readonly input: string; readonly hex: string };
}

const canonicalVectors = JSON.parse(fs.readFileSync(
  new URL("../../../gelato-schemas/tests/fixtures/canonical-json-v1.vectors.json", import.meta.url),
  "utf8",
)) as PersistenceCanonicalVectorsV1;

function runtimeValue(id: string): unknown {
  switch (id) {
    case "negative-zero": return -0;
    case "null-prototype": return Object.assign(Object.create(null) as Record<string, unknown>, { a: 1 });
    case "shared-child": {
      const child = { value: 1 };
      return { a: child, b: child };
    }
    case "object-undefined": return { omitted: undefined, kept: 1 };
    case "nfc-key-collision": return { "e\u0301": 1, "\u00e9": 2 };
    case "nfc-key-collision-with-undefined": return { "e\u0301": undefined, "\u00e9": 2 };
    case "root-undefined": return undefined;
    case "array-undefined": return [undefined];
    case "nan": return Number.NaN;
    case "positive-infinity": return Number.POSITIVE_INFINITY;
    case "negative-infinity": return Number.NEGATIVE_INFINITY;
    case "direct-cycle": {
      const value: Record<string, unknown> = {};
      value.self = value;
      return value;
    }
    case "indirect-cycle": {
      const left: Record<string, unknown> = {};
      const right = { left };
      left.right = right;
      return left;
    }
    case "date": return new Date(0);
    case "map": return new Map();
    case "set": return new Set();
    case "class-instance": return new (class Fixture {})();
    case "symbol": return Symbol("fixture");
    case "bigint": return 1n;
    case "function": return () => undefined;
    case "accessor": return Object.defineProperty({}, "value", { enumerable: true, get: () => 1 });
    case "symbol-key": return { [Symbol("fixture")]: true };
    case "sparse-array": return new Array(1);
    case "throwing-proxy": return new Proxy({}, { ownKeys: () => { throw new Error("proxy trap"); } });
    default: throw new Error(`unknown canonical JSON vector: ${id}`);
  }
}

describe("canonical identity", () => {
  it("canonicalizes object keys and preserves role/ref/digest association", () => {
    expect(canonicalJson({ z: 1, a: [true, null] })).toBe('{"a":[true,null],"z":1}');
    const first = deriveInputBindingDigest([
      { role: "source", ref: "ref-a", digest: sha256Hex("a") },
      { role: "current", ref: "ref-b", digest: sha256Hex("b") },
    ]);
    const reordered = deriveInputBindingDigest([
      { role: "current", ref: "ref-b", digest: sha256Hex("b") },
      { role: "source", ref: "ref-a", digest: sha256Hex("a") },
    ]);
    const swapped = deriveInputBindingDigest([
      { role: "source", ref: "ref-b", digest: sha256Hex("b") },
      { role: "current", ref: "ref-a", digest: sha256Hex("a") },
    ]);
    expect(first).toBe(reordered);
    expect(first).toBe("6546a45a363da6588e7f9b9bff5b03a201ec858e78304cd848465d55f2e71219");
    expect(swapped).not.toBe(first);
  });

  it("derives deterministic domain-separated identities and signed advisory keys", () => {
    const identity = {
      pipelineVersion: "pipeline-v1",
      scenarioId: "scenario-1",
      caseId: "case-1",
      patientId: "patient-1",
      landmarkId: "landmark-1",
      objectiveId: "objective-1",
    };
    const runId = deriveRunId(identity);
    expect(runId).toBe("run_v1_58120f1851025d8e2886061f9566eb4ecdb591220700d8a1807ebb80be9d6b88");
    expect(deriveRunId(identity)).toBe(runId);
    expect(deriveRunId({ ...identity, attemptId: "retry-2" } as typeof identity)).toBe(runId);
    expect(deriveAdvisoryLockKey(runId)).toBe(deriveAdvisoryLockKey(runId));
    expect(deriveAdvisoryLockKey("run_v1_fixture")).toBe(5303201202949037189n);

    const bindings = [{ role: "source", ref: "ref-a", digest: sha256Hex("a") }];
    const stageKey = deriveStageKey({
      runId,
      stage: "semantic",
      inputBindings: bindings,
      operationInputDigest: sha256Hex("{}"),
      inputFingerprint: sha256Hex("fingerprint"),
      pipelineVersion: "pipeline-v1",
      policyVersions: { policy: "1" },
      promptVersions: { prompt: "1" },
      toolVersions: { tool: "1" },
    });
    expect(stageKey).toBe("stage_v1_33464f2b7605618d798077d60f5432e1437083081b3b9a6b86abab3d2123a420");
  });

  it("delegates persistence canonicalization and SHA-256 to schemas using the shared vectors", () => {
    for (const vector of canonicalVectors.successful) {
      expect(canonicalJson(vector.input), vector.id).toBe(vector.persistence);
      expect(canonicalJson(vector.input), vector.id).toBe(canonicalizePersistenceJsonV1(vector.input));
    }
    for (const vector of canonicalVectors.runtimeSuccess) {
      const value = runtimeValue(vector.id);
      expect(canonicalJson(value), vector.id).toBe(vector.persistence);
      expect(canonicalJson(value), vector.id).toBe(canonicalizePersistenceJsonV1(value));
    }
    for (const vector of canonicalVectors.profileDifferences) {
      const value = runtimeValue(vector.id);
      if (vector.persistence !== undefined) expect(canonicalJson(value), vector.id).toBe(vector.persistence);
      if (vector.persistenceError !== undefined) {
        expect(() => canonicalJson(value), vector.id).toThrowError(PersistenceError);
      }
    }

    expect(sha256Hex(canonicalVectors.rawSha256.input)).toBe(canonicalVectors.rawSha256.hex);
    expect(sha256Hex(canonicalVectors.rawSha256.input)).toBe(sha256HexV1(canonicalVectors.rawSha256.input));
    expect(digestCanonical({ b: 2, a: 1 })).toBe(sha256HexCanonicalPersistenceJsonV1({ b: 2, a: 1 }));
  });

  it("maps every shared canonicalization rejection to PersistenceError without invoking getters", () => {
    for (const vector of canonicalVectors.rejections) {
      try {
        canonicalJson(runtimeValue(vector.id));
        throw new Error(`expected rejection for ${vector.id}`);
      } catch (error) {
        expect(error, vector.id).toBeInstanceOf(PersistenceError);
        expect((error as PersistenceError).code, vector.id).toBe("INVALID_ARGUMENT");
      }
    }

    let getterInvocations = 0;
    const accessor = Object.defineProperty({}, "secret", {
      enumerable: true,
      get: () => {
        getterInvocations += 1;
        return "must-not-run";
      },
    });
    expect(() => canonicalJson(accessor)).toThrowError(PersistenceError);
    expect(getterInvocations).toBe(0);
  });

  it("rejects non-canonical bytes and sanitizes typed errors", () => {
    expect(parseAndVerifyCanonicalJson('{"a":1,"b":2}')).toEqual({ a: 1, b: 2 });
    for (const text of canonicalVectors.parseRejections) {
      try {
        parseAndVerifyCanonicalJson(text);
        throw new Error(`expected noncanonical text rejection: ${text}`);
      } catch (error) {
        expect(error).toBeInstanceOf(PersistenceError);
        expect((error as PersistenceError).code).toBe("ARTIFACT_INTEGRITY_ERROR");
      }
    }
    const serialized = serializePersistenceError(
      new PersistenceError("ARTIFACT_INTEGRITY_CONFLICT", { cause: new Error("secret clinical body") }),
    );
    expect(serialized).toEqual({
      code: "ARTIFACT_INTEGRITY_CONFLICT",
      message: "An immutable artifact identity was reused with different content.",
      retryable: false,
    });
    expect(JSON.stringify(serialized)).not.toContain("secret");
  });
});
