import { describe, expect, it } from "vitest";
import { assertConsumerSafe, redactForClinicalSafety } from "../src/redaction.ts";

describe("redaction", () => {
  it("hashes forbidden details and rejects unsafe surfaces", () => {
    const redacted = redactForClinicalSafety({ subject_id: 123, nested: { rxnorm_id: "abc", ok: 2 } }) as Record<string, unknown>;
    expect(redacted).not.toHaveProperty("subject_id_hash");
    expect(JSON.stringify(redacted)).toContain("redactedFieldHashes");
    expect(JSON.stringify(redacted)).not.toMatch(/subject_id|rxnorm/i);
    expect(() => assertConsumerSafe("/tmp/sealed_oracles/labels.json")).toThrow(/forbidden/);
    expect(() => assertConsumerSafe(redacted)).not.toThrow();
  });
});
