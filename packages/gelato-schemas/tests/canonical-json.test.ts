import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CANONICAL_JSON_PROFILES_V1,
  CanonicalJsonError,
  ONCOLOOP_DOMAIN_JSON_PROFILE_V1,
  ONCOLOOP_PERSISTENCE_JSON_PROFILE_V1,
  canonicalizeDomainJsonV1,
  canonicalizeJsonByProfileV1,
  canonicalizeJsonV1,
  canonicalizePersistenceJsonV1,
  parsePrefixedSha256DigestV1,
  sha256DigestCanonicalJsonByProfileV1,
  sha256DigestV1,
  sha256HexCanonicalJsonByProfileV1,
  sha256HexDomainSeparatedCanonicalJsonByProfileV1,
  sha256HexV1,
  type CanonicalJsonErrorCodeV1,
  type CanonicalJsonProfileV1,
} from "../src/index.ts";

interface CanonicalJsonVectorsV1 {
  readonly profileIds: { readonly domain: string; readonly persistence: string };
  readonly successful: readonly {
    readonly id: string;
    readonly input: unknown;
    readonly domain: string;
    readonly persistence: string;
  }[];
  readonly runtimeSuccess: readonly {
    readonly id: string;
    readonly domain: string;
    readonly persistence: string;
  }[];
  readonly profileDifferences: readonly {
    readonly id: string;
    readonly domain?: string;
    readonly domainError?: CanonicalJsonErrorCodeV1;
    readonly persistence?: string;
    readonly persistenceError?: CanonicalJsonErrorCodeV1;
  }[];
  readonly rejections: readonly { readonly id: string; readonly code: CanonicalJsonErrorCodeV1 }[];
  readonly rawSha256: { readonly input: string; readonly hex: string };
}

const vectors = JSON.parse(
  fs.readFileSync("packages/gelato-schemas/tests/fixtures/canonical-json-v1.vectors.json", "utf8"),
) as CanonicalJsonVectorsV1;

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

function expectCanonicalError(
  profile: CanonicalJsonProfileV1,
  value: unknown,
  code: CanonicalJsonErrorCodeV1,
): void {
  try {
    canonicalizeJsonByProfileV1(profile, value);
    throw new Error("expected canonicalization to reject the value");
  } catch (error) {
    expect(error).toBeInstanceOf(CanonicalJsonError);
    expect((error as CanonicalJsonError).code).toBe(code);
  }
}

describe("versioned canonical JSON profiles", () => {
  it("publishes stable profile identifiers and compatibility wrappers", () => {
    expect(ONCOLOOP_DOMAIN_JSON_PROFILE_V1).toBe(vectors.profileIds.domain);
    expect(ONCOLOOP_PERSISTENCE_JSON_PROFILE_V1).toBe(vectors.profileIds.persistence);
    expect(CANONICAL_JSON_PROFILES_V1).toEqual([vectors.profileIds.domain, vectors.profileIds.persistence]);

    for (const vector of vectors.successful) {
      expect(canonicalizeDomainJsonV1(vector.input), vector.id).toBe(vector.domain);
      expect(canonicalizeJsonV1(vector.input), vector.id).toBe(vector.domain);
      expect(canonicalizePersistenceJsonV1(vector.input), vector.id).toBe(vector.persistence);
    }
  });

  it("covers successful runtime-only values and permits shared non-cyclic references", () => {
    for (const vector of vectors.runtimeSuccess) {
      const value = runtimeValue(vector.id);
      expect(canonicalizeDomainJsonV1(value), vector.id).toBe(vector.domain);
      expect(canonicalizePersistenceJsonV1(value), vector.id).toBe(vector.persistence);
    }
  });

  it("keeps domain and exact-persistence differences explicit", () => {
    for (const vector of vectors.profileDifferences) {
      const value = runtimeValue(vector.id);
      if (vector.domain !== undefined) expect(canonicalizeDomainJsonV1(value), vector.id).toBe(vector.domain);
      if (vector.domainError !== undefined) expectCanonicalError(ONCOLOOP_DOMAIN_JSON_PROFILE_V1, value, vector.domainError);
      if (vector.persistence !== undefined) expect(canonicalizePersistenceJsonV1(value), vector.id).toBe(vector.persistence);
      if (vector.persistenceError !== undefined) expectCanonicalError(ONCOLOOP_PERSISTENCE_JSON_PROFILE_V1, value, vector.persistenceError);
    }
  });

  it("rejects hostile values with stable shared errors for both profiles", () => {
    for (const vector of vectors.rejections) {
      for (const profile of CANONICAL_JSON_PROFILES_V1) {
        expectCanonicalError(profile, runtimeValue(vector.id), vector.code);
      }
    }
  });

  it("rejects accessors without invoking their getters", () => {
    let invocations = 0;
    const value = Object.defineProperty({}, "secret", {
      enumerable: true,
      get: () => {
        invocations += 1;
        return "must-not-run";
      },
    });
    expectCanonicalError(ONCOLOOP_DOMAIN_JSON_PROFILE_V1, value, "ACCESSOR_PROPERTY");
    expectCanonicalError(ONCOLOOP_PERSISTENCE_JSON_PROFILE_V1, value, "ACCESSOR_PROPERTY");
    expect(invocations).toBe(0);
  });

  it("owns raw, canonical, prefixed, and profile-aware domain-separated SHA-256", () => {
    expect(sha256HexV1(vectors.rawSha256.input)).toBe(vectors.rawSha256.hex);
    expect(sha256DigestV1(vectors.rawSha256.input)).toBe(`sha256:${vectors.rawSha256.hex}`);
    expect(parsePrefixedSha256DigestV1(`sha256:${vectors.rawSha256.hex}`)).toBe(`sha256:${vectors.rawSha256.hex}`);
    expect(() => parsePrefixedSha256DigestV1(vectors.rawSha256.hex)).toThrowError(CanonicalJsonError);

    const value = { b: 2, a: 1 };
    expect(sha256DigestCanonicalJsonByProfileV1(ONCOLOOP_DOMAIN_JSON_PROFILE_V1, value))
      .toBe(`sha256:${sha256HexCanonicalJsonByProfileV1(ONCOLOOP_DOMAIN_JSON_PROFILE_V1, value)}`);
    const domainDigest = sha256HexDomainSeparatedCanonicalJsonByProfileV1(ONCOLOOP_DOMAIN_JSON_PROFILE_V1, "fixture.a.v1", value);
    expect(sha256HexDomainSeparatedCanonicalJsonByProfileV1(ONCOLOOP_DOMAIN_JSON_PROFILE_V1, "fixture.b.v1", value)).not.toBe(domainDigest);
    expect(sha256HexDomainSeparatedCanonicalJsonByProfileV1(ONCOLOOP_PERSISTENCE_JSON_PROFILE_V1, "fixture.a.v1", value)).not.toBe(domainDigest);
    expect(() => sha256HexDomainSeparatedCanonicalJsonByProfileV1(ONCOLOOP_DOMAIN_JSON_PROFILE_V1, "", value))
      .toThrowError(CanonicalJsonError);
    expect(() => sha256HexDomainSeparatedCanonicalJsonByProfileV1(ONCOLOOP_DOMAIN_JSON_PROFILE_V1, "bad\0domain", value))
      .toThrowError(CanonicalJsonError);
  });
});
