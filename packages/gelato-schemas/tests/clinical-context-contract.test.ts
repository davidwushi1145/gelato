import { describe, expect, it } from "vitest";
import {
  assertClinicalContextArtifactV1,
  buildClinicalContextArtifactV1,
} from "../src/index.js";

describe("clinical context contract", () => {
  const input = {
    case_id: "case-1",
    landmark_id: "landmark-1",
    semantic_features: [],
    timeline: [
      {
        event_ref: "e002",
        event_index: 2,
        relative_time: "-12h",
        domain: "medication",
        domain_decision: "model_input_reuse_candidate",
        payload_summary: "second",
        model_facing_semantics: [],
      },
      {
        event_ref: "e001",
        event_index: 1,
        relative_time: "-1d",
        domain: "medication",
        domain_decision: "model_input_reuse_candidate",
        payload_summary: "first",
        model_facing_semantics: [],
      },
    ],
  } as const;

  it("builds a deterministic cutoff-safe context", () => {
    const first = buildClinicalContextArtifactV1(input);
    const second = buildClinicalContextArtifactV1(input);
    expect(first).toEqual(second);
    expect(first.timeline.map((event) => event.event_ref)).toEqual(["e001", "e002"]);
    expect(() => assertClinicalContextArtifactV1(first)).not.toThrow();
  });

  it("rejects future, ambiguous, duplicate, and tampered events", () => {
    expect(() => buildClinicalContextArtifactV1({
      ...input,
      timeline: [{ ...input.timeline[0], relative_time: "+1s" }],
    })).toThrow("clinical_context_post_landmark_event_forbidden");
    expect(() => buildClinicalContextArtifactV1({
      ...input,
      timeline: [{ ...input.timeline[0], relative_time: "-1" }],
    })).toThrow("clinical_context_relative_time_invalid");
    expect(() => buildClinicalContextArtifactV1({
      ...input,
      timeline: [input.timeline[0], { ...input.timeline[1], event_ref: input.timeline[0].event_ref }],
    })).toThrow("clinical_context_event_ref_duplicate");
    const context = buildClinicalContextArtifactV1(input);
    expect(() => assertClinicalContextArtifactV1({ ...context, landmark_id: "tampered" }))
      .toThrow("clinical_context_identity_invalid");
  });

  it("rejects invalid or contradictory dual landmark offsets", () => {
    expect(() => buildClinicalContextArtifactV1({
      ...input,
      timeline: [{ ...input.timeline[0], relative_time: "not-a-time", seconds_from_landmark: -1 }],
    })).toThrow("clinical_context_relative_time_invalid");
    expect(() => buildClinicalContextArtifactV1({
      ...input,
      timeline: [{ ...input.timeline[0], relative_time: "+1d", seconds_from_landmark: -1 }],
    })).toThrow("clinical_context_relative_time_mismatch");
    expect(() => buildClinicalContextArtifactV1({
      ...input,
      timeline: [{ ...input.timeline[0], relative_time: "-1h", seconds_from_landmark: -3600 }],
    })).not.toThrow();
  });

  it("detaches and recursively freezes semantic records before hashing", () => {
    const eventSemantic: Record<string, unknown> = {
      vocab_token: "ATC_L3:B01A",
      metadata: { tags: ["baseline"] },
    };
    const semanticFeature: Record<string, unknown> = {
      domain: "medication",
      nested: { score: 1 },
    };
    const context = buildClinicalContextArtifactV1({
      ...input,
      timeline: [{ ...input.timeline[0], model_facing_semantics: [eventSemantic] }],
      semantic_features: [semanticFeature],
    });
    const digest = context.context_digest;

    eventSemantic.vocab_token = "mutated";
    ((eventSemantic.metadata as { tags: string[] }).tags)[0] = "mutated";
    (semanticFeature.nested as { score: number }).score = 2;

    expect(context.timeline[0]!.model_facing_semantics[0]).toEqual({
      vocab_token: "ATC_L3:B01A",
      metadata: { tags: ["baseline"] },
    });
    expect(context.semantic_features[0]).toEqual({ domain: "medication", nested: { score: 1 } });
    expect(context.context_digest).toBe(digest);
    expect(Object.isFrozen(context.timeline[0]!.model_facing_semantics[0])).toBe(true);
    expect(Object.isFrozen(context.timeline[0]!.model_facing_semantics[0]!.metadata)).toBe(true);
    expect(Object.isFrozen((context.timeline[0]!.model_facing_semantics[0]!.metadata as { tags: string[] }).tags)).toBe(true);
    expect(Object.isFrozen(context.semantic_features[0])).toBe(true);
    expect(Object.isFrozen(context.semantic_features[0]!.nested)).toBe(true);
    expect(() => assertClinicalContextArtifactV1(context)).not.toThrow();
  });

  it("rejects malformed event and semantic feature shapes with stable contract errors", () => {
    expect(() => buildClinicalContextArtifactV1({
      ...input,
      timeline: [{ ...input.timeline[0], event_ref: "" }],
    })).toThrow("clinical_context_event_invalid");
    expect(() => buildClinicalContextArtifactV1({
      ...input,
      timeline: [{ ...input.timeline[0], event_index: 1.5 }],
    })).toThrow("clinical_context_event_invalid");
    expect(() => buildClinicalContextArtifactV1({
      ...input,
      semantic_features: [null as unknown as Record<string, unknown>],
    })).toThrow("clinical_context_shape_invalid");
  });
});
