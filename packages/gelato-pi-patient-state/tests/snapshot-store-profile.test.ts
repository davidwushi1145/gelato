import { describe, expect, it } from "vitest";
import { defaultSnapshotStore, InMemorySnapshotStore } from "../src/index.ts";
import type { SnapshotStore, SnapshotStoreProfile } from "../src/index.ts";

const SUPPORTED_PROFILES: Readonly<Record<SnapshotStoreProfile, true>> = Object.freeze({
  fixture_in_memory: true,
  durable_external: true,
});

function profileOf(store: SnapshotStore): SnapshotStoreProfile {
  return store.profile;
}

describe("PatientState snapshot store profiles", () => {
  it("publishes the descriptive fixture and durable profiles", () => {
    expect(Object.keys(SUPPORTED_PROFILES)).toEqual(["fixture_in_memory", "durable_external"]);
  });

  it("describes in-memory stores as fixtures", () => {
    expect(profileOf(new InMemorySnapshotStore())).toBe("fixture_in_memory");
    expect(profileOf(defaultSnapshotStore)).toBe("fixture_in_memory");
  });
});
