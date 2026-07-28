import { createHash } from "node:crypto";

export const ONCOLOOP_CANONICAL_JSON_VERSION_V1 = "oncoloop_canonical_json.v1" as const;
export const ONCOLOOP_DOMAIN_JSON_PROFILE_V1 = "oncoloop_domain_json.v1" as const;
export const ONCOLOOP_PERSISTENCE_JSON_PROFILE_V1 = "oncoloop_persistence_json.v1" as const;
export const CANONICAL_JSON_PROFILES_V1 = Object.freeze([
  ONCOLOOP_DOMAIN_JSON_PROFILE_V1,
  ONCOLOOP_PERSISTENCE_JSON_PROFILE_V1,
] as const);
export const ONCOLOOP_DIGEST_ALGORITHM_V1 = "sha-256" as const;
export const ONCOLOOP_DIGEST_ENCODING_V1 = "hex-lower" as const;
export const ONCOLOOP_DIGEST_DISPLAY_PREFIX_V1 = "sha256:" as const;
export const ONCOLOOP_PREF_SHA256_DIGEST_PATTERN_SOURCE_V1 = "^sha256:[0-9a-f]{64}$" as const;
export const ONCOLOOP_PREF_SHA256_DIGEST_PATTERN_V1 = new RegExp(ONCOLOOP_PREF_SHA256_DIGEST_PATTERN_SOURCE_V1);

export type CanonicalJsonProfileV1 = (typeof CANONICAL_JSON_PROFILES_V1)[number];
export type CanonicalHexSha256V1 = string & { readonly __brand: "CanonicalHexSha256V1" };
export type PrefixedSha256DigestV1 = `${typeof ONCOLOOP_DIGEST_DISPLAY_PREFIX_V1}${string}`;
export type CanonicalArrayPolicyV1 = "order_preserving" | "set_like";

export const canonicalJsonErrorCodesV1 = [
  "INVALID_PROFILE",
  "INVALID_DOMAIN_SEPARATOR",
  "INVALID_PREFIXED_DIGEST",
  "UNSUPPORTED_TYPE",
  "NON_FINITE_NUMBER",
  "UNDEFINED_VALUE",
  "CYCLIC_REFERENCE",
  "NON_PLAIN_OBJECT",
  "DUPLICATE_NORMALIZED_KEY",
  "ACCESSOR_PROPERTY",
  "SYMBOL_KEY",
  "SPARSE_ARRAY",
  "REFLECTION_FAILED",
] as const;

export type CanonicalJsonErrorCodeV1 = (typeof canonicalJsonErrorCodesV1)[number];

export class CanonicalJsonError extends Error {
  readonly code: CanonicalJsonErrorCodeV1;

  constructor(code: CanonicalJsonErrorCodeV1, options: { readonly cause?: unknown } = {}) {
    super(`Canonical JSON rejected the value (${code}).`, { cause: options.cause });
    this.name = "CanonicalJsonError";
    this.code = code;
  }
}

export interface DigestDomainV1 {
  readonly domain: string;
  readonly schema_version: string;
  readonly canonicalization: typeof ONCOLOOP_CANONICAL_JSON_VERSION_V1;
  readonly digest_algorithm: typeof ONCOLOOP_DIGEST_ALGORITHM_V1;
  readonly array_policy?: Record<string, CanonicalArrayPolicyV1>;
  readonly excluded_fields?: readonly string[];
}

interface CanonicalJsonProfilePolicyV1 {
  readonly normalizeUnicode: boolean;
  readonly omitUndefinedObjectProperties: boolean;
}

const PROFILE_POLICY_V1: Readonly<Record<CanonicalJsonProfileV1, CanonicalJsonProfilePolicyV1>> = Object.freeze({
  [ONCOLOOP_DOMAIN_JSON_PROFILE_V1]: Object.freeze({
    normalizeUnicode: true,
    omitUndefinedObjectProperties: true,
  }),
  [ONCOLOOP_PERSISTENCE_JSON_PROFILE_V1]: Object.freeze({
    normalizeUnicode: false,
    omitUndefinedObjectProperties: false,
  }),
});

function assertCanonicalJsonProfileV1(profile: string): asserts profile is CanonicalJsonProfileV1 {
  if (profile !== ONCOLOOP_DOMAIN_JSON_PROFILE_V1 && profile !== ONCOLOOP_PERSISTENCE_JSON_PROFILE_V1) {
    throw new CanonicalJsonError("INVALID_PROFILE");
  }
}

function normalizeString(value: string, policy: CanonicalJsonProfilePolicyV1): string {
  return policy.normalizeUnicode ? normalizeUnicodeNfcV1(value) : value;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function propertyDescriptors(value: object): readonly (readonly [PropertyKey, PropertyDescriptor])[] {
  return Reflect.ownKeys(value).map((key) => {
    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) throw new CanonicalJsonError("REFLECTION_FAILED");
    return [key, descriptor] as const;
  });
}

function canonicalizeArray(
  value: readonly unknown[],
  policy: CanonicalJsonProfilePolicyV1,
  ancestors: Set<object>,
): string {
  const descriptors = propertyDescriptors(value);
  for (const [key, descriptor] of descriptors) {
    if (typeof key === "symbol") throw new CanonicalJsonError("SYMBOL_KEY");
    if ("get" in descriptor || "set" in descriptor) throw new CanonicalJsonError("ACCESSOR_PROPERTY");
  }

  const lengthDescriptor = descriptors.find(([key]) => key === "length")?.[1];
  if (lengthDescriptor === undefined || !("value" in lengthDescriptor) || typeof lengthDescriptor.value !== "number") {
    throw new CanonicalJsonError("REFLECTION_FAILED");
  }

  const entries: string[] = [];
  for (let index = 0; index < lengthDescriptor.value; index += 1) {
    const descriptor = Reflect.getOwnPropertyDescriptor(value, String(index));
    if (descriptor === undefined) throw new CanonicalJsonError("SPARSE_ARRAY");
    if ("get" in descriptor || "set" in descriptor) throw new CanonicalJsonError("ACCESSOR_PROPERTY");
    if (!("value" in descriptor)) throw new CanonicalJsonError("REFLECTION_FAILED");
    if (descriptor.value === undefined) throw new CanonicalJsonError("UNDEFINED_VALUE");
    entries.push(canonicalizeValue(descriptor.value, policy, ancestors));
  }
  return `[${entries.join(",")}]`;
}

function canonicalizeObject(
  value: object,
  policy: CanonicalJsonProfilePolicyV1,
  ancestors: Set<object>,
): string {
  const prototype = Reflect.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new CanonicalJsonError("NON_PLAIN_OBJECT");

  const normalizedKeys = new Set<string>();
  const entries: Array<readonly [string, unknown]> = [];
  for (const [key, descriptor] of propertyDescriptors(value)) {
    if (typeof key === "symbol") throw new CanonicalJsonError("SYMBOL_KEY");
    if ("get" in descriptor || "set" in descriptor) throw new CanonicalJsonError("ACCESSOR_PROPERTY");
    if (!descriptor.enumerable) continue;
    if (!("value" in descriptor)) throw new CanonicalJsonError("REFLECTION_FAILED");

    const normalizedKey = normalizeString(String(key), policy);
    if (normalizedKeys.has(normalizedKey)) throw new CanonicalJsonError("DUPLICATE_NORMALIZED_KEY");
    normalizedKeys.add(normalizedKey);

    if (descriptor.value === undefined) {
      if (policy.omitUndefinedObjectProperties) continue;
      throw new CanonicalJsonError("UNDEFINED_VALUE");
    }

    entries.push([normalizedKey, descriptor.value]);
  }

  entries.sort(([left], [right]) => compareCodeUnits(left, right));
  return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${canonicalizeValue(child, policy, ancestors)}`).join(",")}}`;
}

function canonicalizeValue(
  value: unknown,
  policy: CanonicalJsonProfilePolicyV1,
  ancestors: Set<object>,
): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return JSON.stringify(normalizeString(value, policy));
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new CanonicalJsonError("NON_FINITE_NUMBER");
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (value === undefined) throw new CanonicalJsonError("UNDEFINED_VALUE");
  if (typeof value !== "object") throw new CanonicalJsonError("UNSUPPORTED_TYPE");
  if (ancestors.has(value)) throw new CanonicalJsonError("CYCLIC_REFERENCE");

  ancestors.add(value);
  try {
    return Array.isArray(value)
      ? canonicalizeArray(value, policy, ancestors)
      : canonicalizeObject(value, policy, ancestors);
  } finally {
    ancestors.delete(value);
  }
}

function normalizeCanonicalJsonError(error: unknown): CanonicalJsonError {
  return error instanceof CanonicalJsonError
    ? error
    : new CanonicalJsonError("REFLECTION_FAILED", { cause: error });
}

function assertDomainSeparatorV1(domain: string): void {
  if (domain.length === 0 || domain.trim().length === 0 || domain.includes("\0")) {
    throw new CanonicalJsonError("INVALID_DOMAIN_SEPARATOR");
  }
}

export function normalizeUnicodeNfcV1(value: string): string {
  return value.normalize("NFC");
}

export function canonicalizeJsonByProfileV1(profile: CanonicalJsonProfileV1, value: unknown): string {
  try {
    assertCanonicalJsonProfileV1(profile);
    return canonicalizeValue(value, PROFILE_POLICY_V1[profile], new Set());
  } catch (error) {
    throw normalizeCanonicalJsonError(error);
  }
}

export function canonicalizeDomainJsonV1(value: unknown): string {
  return canonicalizeJsonByProfileV1(ONCOLOOP_DOMAIN_JSON_PROFILE_V1, value);
}

export function canonicalizePersistenceJsonV1(value: unknown): string {
  return canonicalizeJsonByProfileV1(ONCOLOOP_PERSISTENCE_JSON_PROFILE_V1, value);
}

/** Compatibility wrapper retaining the established domain-profile bytes. */
export function canonicalizeJsonV1(value: unknown): string {
  return canonicalizeDomainJsonV1(value);
}

export function sha256HexV1(value: string | Uint8Array): CanonicalHexSha256V1 {
  return createHash("sha256").update(value).digest("hex") as CanonicalHexSha256V1;
}

export function sha256DigestV1(value: string | Uint8Array): PrefixedSha256DigestV1 {
  return `${ONCOLOOP_DIGEST_DISPLAY_PREFIX_V1}${sha256HexV1(value)}`;
}

export function parsePrefixedSha256DigestV1(value: unknown): PrefixedSha256DigestV1 {
  if (typeof value !== "string" || !ONCOLOOP_PREF_SHA256_DIGEST_PATTERN_V1.test(value)) {
    throw new CanonicalJsonError("INVALID_PREFIXED_DIGEST");
  }
  return value as PrefixedSha256DigestV1;
}

export function sha256HexCanonicalJsonByProfileV1(
  profile: CanonicalJsonProfileV1,
  value: unknown,
): CanonicalHexSha256V1 {
  return sha256HexV1(canonicalizeJsonByProfileV1(profile, value));
}

export function sha256DigestCanonicalJsonByProfileV1(
  profile: CanonicalJsonProfileV1,
  value: unknown,
): PrefixedSha256DigestV1 {
  return `${ONCOLOOP_DIGEST_DISPLAY_PREFIX_V1}${sha256HexCanonicalJsonByProfileV1(profile, value)}`;
}

export function sha256HexDomainSeparatedCanonicalJsonByProfileV1(
  profile: CanonicalJsonProfileV1,
  domain: string,
  value: unknown,
): CanonicalHexSha256V1 {
  assertDomainSeparatorV1(domain);
  return sha256HexV1(`${profile}\0${domain}\0${canonicalizeJsonByProfileV1(profile, value)}`);
}

export function sha256DigestDomainSeparatedCanonicalJsonByProfileV1(
  profile: CanonicalJsonProfileV1,
  domain: string,
  value: unknown,
): PrefixedSha256DigestV1 {
  return `${ONCOLOOP_DIGEST_DISPLAY_PREFIX_V1}${sha256HexDomainSeparatedCanonicalJsonByProfileV1(profile, domain, value)}`;
}

export function sha256HexCanonicalDomainJsonV1(value: unknown): CanonicalHexSha256V1 {
  return sha256HexCanonicalJsonByProfileV1(ONCOLOOP_DOMAIN_JSON_PROFILE_V1, value);
}

export function sha256DigestCanonicalDomainJsonV1(value: unknown): PrefixedSha256DigestV1 {
  return sha256DigestCanonicalJsonByProfileV1(ONCOLOOP_DOMAIN_JSON_PROFILE_V1, value);
}

export function sha256HexCanonicalPersistenceJsonV1(value: unknown): CanonicalHexSha256V1 {
  return sha256HexCanonicalJsonByProfileV1(ONCOLOOP_PERSISTENCE_JSON_PROFILE_V1, value);
}

export function sha256DigestCanonicalPersistenceJsonV1(value: unknown): PrefixedSha256DigestV1 {
  return sha256DigestCanonicalJsonByProfileV1(ONCOLOOP_PERSISTENCE_JSON_PROFILE_V1, value);
}

/** Compatibility wrapper retaining the established domain-profile digest. */
export function sha256HexCanonicalJsonV1(value: unknown): CanonicalHexSha256V1 {
  return sha256HexCanonicalDomainJsonV1(value);
}

/** Compatibility wrapper retaining the established prefixed domain-profile digest. */
export function sha256DigestCanonicalJsonV1(value: unknown): PrefixedSha256DigestV1 {
  return sha256DigestCanonicalDomainJsonV1(value);
}

export function sortSetLikeArrayV1<T>(items: readonly T[]): T[] {
  return [...items].sort((left, right) => compareCodeUnits(canonicalizeJsonV1(left), canonicalizeJsonV1(right)));
}

export function canonicalizeSetLikeArrayV1(items: readonly unknown[]): string {
  return canonicalizeJsonV1(sortSetLikeArrayV1(items));
}
