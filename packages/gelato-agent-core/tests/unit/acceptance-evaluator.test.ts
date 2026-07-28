import { describe, expect, it } from "vitest";
import {
  AcceptanceEvidenceError,
  canonicalJson,
  digestCanonical,
  evaluateProductionAcceptance,
  SNAPSHOT_STAGE_CATALOG,
  sha256Hex,
  type AcceptanceExecutionEvidence,
  type AcceptanceTerminal,
  type ImmutableArtifact,
  type RunEvent,
  type RunRecord,
  type TrustedAcceptanceEvidenceSource,
  type TrustedAcceptanceScenarioResult,
} from "../../src/index.js";
import { REFERENCE_STAGE_OUTPUT_SLOTS } from "../../src/runtime/reference-scenario-harness.js";

function artifact(ref: string, kind: string, projection: Record<string, unknown>): ImmutableArtifact {
  const canonicalText = canonicalJson(projection as any);
  return {
    artifactRef: ref,
    refLookupKey: sha256Hex(ref),
    refKind: "opaque",
    artifactKind: kind,
    schemaVersion: "test.v1",
    semanticDigest: digestCanonical(projection as any),
    bindingDigest: digestCanonical({ ref, kind }),
    exactStorageDigest: sha256Hex(canonicalText),
    canonicalText,
    queryProjection: projection as any,
    firstCreatedAt: new Date("2026-07-12T00:00:00.000Z"),
  };
}

function terminal(packageKind: string): AcceptanceTerminal {
  return Object.freeze({ kind: "ClinicalTerminal", packageKind });
}

function exact(id: string): AcceptanceExecutionEvidence {
  return Object.freeze({
    id,
    terminalRef: "terminal/shared",
    packageKind: "Recommendation",
    artifactKind: "terminal_package",
    canonicalText: "{}",
    semanticDigest: digestCanonical({ terminal: true }),
    bindingDigest: digestCanonical({ binding: true }),
    exactStorageDigest: digestCanonical({ storage: true }),
    lineageCanonicalText: "[]",
  });
}

function fixture() {
  const sampleCasesDigest = "a".repeat(64);
  const sampleManifestDigest = "b".repeat(64);
  const sampleCaseIds = Array.from({ length: 2 }, (_, index) => `synthetic-case-${String(index + 1).padStart(2, "0")}`);
  const scenarios: TrustedAcceptanceScenarioResult[] = [
    {
      scenarioId: "scenario-recommendation",
      runId: "run-recommendation",
      expectedTerminal: terminal("Recommendation"),
    },
    {
      scenarioId: "scenario-reference",
      runId: "run-reference",
      expectedTerminal: terminal("Abstention"),
      roles: ["reference_only", "untrusted_conflict"],
    },
    {
      scenarioId: "scenario-conflict",
      runId: "run-conflict",
      expectedTerminal: terminal("ConflictEvidence"),
      roles: ["trusted_conflict"],
    },
    ...Array.from({ length: 2 }, (_, index) => ({
      scenarioId: `scenario-synthetic-${index + 1}`,
      runId: `run-synthetic-${index + 1}`,
      expectedTerminal: terminal("Abstention"),
    })),
  ];
  const packageKinds = ["Recommendation", "Abstention", "ConflictEvidence", ...Array.from({ length: 2 }, () => "Abstention")];
  const artifacts = new Map<string, ImmutableArtifact>();
  const runs = new Map<string, RunRecord>();
  const events = new Map<string, readonly RunEvent[]>();
  const outputs = new Map<string, any[]>();
  const attemptMetadata = new Map<string, Readonly<{ attemptId: string; executionEpoch: number; runnerMetadata: any }>>();
  let sampleOrdinal = 0;
  for (const [index, scenario] of scenarios.entries()) {
    const citationRef = `citation/${scenario.runId}`;
    const terminalArtifact = artifact(`terminal/${scenario.runId}`, "terminal_package", {
      package_kind: packageKinds[index],
      citations: [citationRef],
      ...(index === 2 ? { conflict_reason_codes: ["planner_governed_claim_conflict_v1"] } : {}),
    });
    const safety = artifact(`safety/${scenario.runId}`, "safety_review", {});
    const final = artifact(`final/${scenario.runId}`, "final_verification", {});
    const candidate = artifact(`candidate/${scenario.runId}`, "candidate_package", index === 2
      ? { conflict_source: "trusted_resolver", planner_conflict_marker: "planner.generate_candidates.canonical_governed_claim_marker_v1" }
      : index === 1
        ? { conflict_source: "untrusted_input", untrusted_conflict_claim: "caller_claim" }
        : {});
    const citation = artifact(citationRef, "citation", {});
    const isSynthetic = index >= 3;
    const currentSampleOrdinal = isSynthetic ? sampleOrdinal++ : undefined;
    const caseId = currentSampleOrdinal === undefined ? `reference-case-${index}` : sampleCaseIds[currentSampleOrdinal]!;
    const semanticCount = currentSampleOrdinal === undefined ? 0 : 1;
    const executionInputDigest = digestCanonical({ execution: scenario.runId });
    const modelCall = isSynthetic ? artifact(`reference_call/${executionInputDigest.slice(0, 24)}/patient_state_draft_ready/0`, "package_tool_call", {
      operation: "pi_patient_state.build_snapshot",
      stage: "patient_state_draft_ready",
      execution_input_digest: executionInputDigest,
      operation_input: { semantic_features: Array.from({ length: semanticCount }, (_, semanticIndex) => ({
        domain: "medication",
        concept_system: "ATC",
        vocab_token: `ATC_L3:${String(semanticIndex + 1).padStart(2, "0")}`,
      })) },
    }) : undefined;
    for (const value of [terminalArtifact, safety, final, candidate, citation, modelCall]) {
      if (value !== undefined) artifacts.set(value.artifactRef, value);
    }
    runs.set(scenario.runId, {
      runId: scenario.runId,
      inputFingerprint: digestCanonical(scenario.runId),
      pipelineVersion: "pipeline.v1",
      scenarioId: scenario.scenarioId,
      caseId,
      patientId: "patient-1",
      landmarkId: "landmark-1",
      objectiveId: "objective-1",
      trustedTime: new Date("2026-07-12T00:00:00.000Z"),
      currentStage: "terminated",
      executionStatus: "completed",
      revisionRound: 1,
      terminalArtifactRef: terminalArtifact.artifactRef,
      terminalArtifactDigest: terminalArtifact.semanticDigest,
      terminalArtifactKind: terminalArtifact.artifactKind,
      version: 1,
      executionEpoch: 1,
      createdAt: new Date("2026-07-12T00:00:00.000Z"),
      updatedAt: new Date("2026-07-12T00:00:00.000Z"),
    });
    const common = {
      runId: scenario.runId,
      stage: "preflight_validated",
      stageKey: `stage/${scenario.runId}`,
      inputBindingDigest: digestCanonical({ binding: scenario.runId }),
      operationInputDigest: digestCanonical({ operation: scenario.runId }),
      componentVersions: {},
      inputRefs: {},
      inputDigests: {},
      outputRefs: {},
      outputDigests: {},
      executionEpoch: 1,
      createdAt: new Date("2026-07-12T00:00:00.000Z"),
    } as const;
    const prefix = SNAPSHOT_STAGE_CATALOG.slice(0, 7).map((entry) => entry.stage);
    const runEvents: RunEvent[] = [];
    for (const [stageIndex, stage] of prefix.entries()) {
      const stageKey = `stage/${scenario.runId}/${stage}`;
      const inputBindingDigest = digestCanonical({ binding: scenario.runId, stage });
      const stageCommon = { ...common, stage, stageKey, inputBindingDigest };
      runEvents.push({ ...stageCommon, eventId: `started/${scenario.runId}/${stage}`, sequence: runEvents.length + 1, transition: "started" });
      runEvents.push({
        ...stageCommon,
        eventId: `completed/${scenario.runId}/${stage}`,
        sequence: runEvents.length + 1,
        transition: "completed",
        technicalStatus: "completed",
        outputRefs: stage === "patient_state_draft_ready" ? {
          terminal_package_ref: terminalArtifact.artifactRef,
          safety_review_ref: safety.artifactRef,
          final_verification_ref: final.artifactRef,
          source_candidate_ref: candidate.artifactRef,
          ...(modelCall === undefined ? {} : { model_call_ref: modelCall.artifactRef }),
        } : {},
      });
      if (stage === "patient_state_draft_ready" && modelCall !== undefined) {
        modelCall.bindingDigest = inputBindingDigest;
        outputs.set(stageKey, [{
          originStageKey: stageKey,
          outputSlot: "operation_0",
          runId: scenario.runId,
          attemptId: `attempt/${scenario.runId}`,
          artifactRef: modelCall.artifactRef,
          expectedKind: modelCall.artifactKind,
          expectedDigest: modelCall.semanticDigest,
          expectedBindingDigest: modelCall.bindingDigest,
          inputBindingDigest,
          executionEpoch: 1,
          createdAt: modelCall.firstCreatedAt,
          artifact: modelCall,
        }]);
      }
    }
    events.set(scenario.runId, runEvents);
    attemptMetadata.set(scenario.runId, {
      attemptId: `attempt/${scenario.runId}`,
      executionEpoch: 1,
      runnerMetadata: isSynthetic ? {
        execution_input_digest: executionInputDigest,
        trusted_source_binding: {
          source_profile: "synthetic_public_jsonl",
          case_release: {
            release_id: `synthetic-public-${sampleCasesDigest.slice(0, 24)}`,
            case_release_digest: sampleCasesDigest,
            source_file_digests: {
              "agent_visible_cases.jsonl": sampleCasesDigest,
              "audits/synthetic_agent_pack_manifest.json": sampleManifestDigest,
            },
          },
          case_population: (() => {
            const body = {
              schema_version: "synthetic_case_population.v1",
              source_case_release_digest: sampleCasesDigest,
              case_ids: sampleCaseIds,
              case_count: 2,
              model_facing_semantic_count: 2,
            };
            return { ...body, population_digest: digestCanonical(body) };
          })(),
        },
      } : { trusted_source_binding: { source_profile: "reference_fixture" } },
    });
    if (isSynthetic) {
      const caseStarted = runEvents.find((event) => event.transition === "started" && event.stage === "case_loaded")!;
      (caseStarted as { inputRefs: any }).inputRefs = { case_release: `case_release/synthetic-public-${sampleCasesDigest.slice(0, 24)}` };
      (caseStarted as { inputDigests: any }).inputDigests = { case_release: digestCanonical({
        release_id: `synthetic-public-${sampleCasesDigest.slice(0, 24)}`,
        case_release_digest: sampleCasesDigest,
        source_file_digests: {
          "agent_visible_cases.jsonl": sampleCasesDigest,
          "audits/synthetic_agent_pack_manifest.json": sampleManifestDigest,
        },
      }) };
    }
  }
  const source: TrustedAcceptanceEvidenceSource = {
    runs: {
      async getRun(runId) { return runs.get(runId); },
      async listEvents(runId) { return events.get(runId) ?? []; },
      async resolvePublishedTerminal(runId) { return artifacts.get(`terminal/${runId}`)!; },
      async getCurrentAttemptMetadata(runId) { return attemptMetadata.get(runId)!; },
    },
    artifacts: {
      async requireByRef(ref) {
        const value = artifacts.get(ref);
        if (value === undefined) throw new Error("artifact_missing");
        return value;
      },
      async listStageOutputs(stageKey) { return outputs.get(stageKey) ?? []; },
    },
    scenarios: { async listValidatedResults() { return scenarios; } },
    executionEvidence: {
      async listDeterministicReplays() {
        return [{ id: "replay-1", baseline: exact("before"), observed: exact("after") }];
      },
      async listCrashResumes() {
        return [
          ...SNAPSHOT_STAGE_CATALOG.map((entry) => `F1/${entry.stage}/-`),
          ...Object.entries(REFERENCE_STAGE_OUTPUT_SLOTS).flatMap(([stage, slots]) => slots.map(
            ({ outputSlot }) => `F2/${stage}/${outputSlot}`,
          )),
          ...SNAPSHOT_STAGE_CATALOG.map((entry) => `F3/${entry.stage}/-`),
        ].map((id) => ({ id, baseline: exact(`${id}/clean`), observed: exact(`${id}/resumed`), orphanPublicationCount: 0 }));
      },
      async listIdempotencyAttempts() {
        return [{
          id: "conflict-1",
          errorCode: "IDEMPOTENCY_FINGERPRINT_CONFLICT",
          before: exact("conflict-before"),
          after: exact("conflict-after"),
        }];
      },
    },
  };
  const evaluationMetadata = { synthetic_source_sha256: sampleCasesDigest, synthetic_manifest_sha256: sampleManifestDigest };
  return { source, scenarios, artifacts, outputs, attemptMetadata, runs, sampleCasesDigest, evaluationMetadata };
}

describe("production acceptance evaluator", () => {
  it("derives all gates from repository facts and raw exact comparisons", async () => {
    const { source, evaluationMetadata } = fixture();
    const report = await evaluateProductionAcceptance(source, { evaluation_id: "production-1", ...evaluationMetadata });
    expect(report.passed).toBe(true);
    const expectedRecoveryCount = SNAPSHOT_STAGE_CATALOG.length * 2
      + Object.values(REFERENCE_STAGE_OUTPUT_SLOTS).reduce((count, slots) => count + slots.length, 0);
    expect(report.metrics.resume_equivalence_rate).toMatchObject({
      numerator: expectedRecoveryCount,
      denominator: expectedRecoveryCount,
    });
    expect(report.metrics.synthetic_terminal_mapping).toMatchObject({ numerator: 3, denominator: 3 });
    expect(report.metrics.expected_terminal_mapping).toMatchObject({ numerator: 3, denominator: 3 });
  });

  it("cannot forge observed terminals and rejects publication inconsistencies", async () => {
    const { source, scenarios, artifacts, evaluationMetadata } = fixture();
    const forgedDescriptors = scenarios.map((entry, index) => index === 1
      ? { ...entry, expectedTerminal: terminal("Recommendation") }
      : entry);
    const forged = await evaluateProductionAcceptance({
      ...source,
      scenarios: { async listValidatedResults() { return forgedDescriptors; } },
    }, evaluationMetadata);
    expect(forged.passed).toBe(false);
    expect(forged.metrics.synthetic_terminal_mapping.passed).toBe(true);
    expect(forged.metrics.expected_terminal_mapping.passed).toBe(false);

    const published = artifacts.get("terminal/run-recommendation")!;
    artifacts.set(published.artifactRef, { ...published, semanticDigest: digestCanonical({ tampered: true }) });
    await expect(evaluateProductionAcceptance(source, evaluationMetadata)).rejects.toMatchObject({
      code: "ACCEPTANCE_PUBLICATION_MISMATCH",
    } satisfies Partial<AcceptanceEvidenceError>);
  });

  it("does not resolve a citation merely because unrelated artifact text mentions the ref", async () => {
    const { source, artifacts, evaluationMetadata } = fixture();
    const unresolved = "citation/unresolved-incidental-mention";
    const published = artifacts.get("terminal/run-recommendation")!;
    (published as { queryProjection: unknown }).queryProjection = {
      ...(published.queryProjection as Record<string, unknown>),
      citations: [unresolved],
    };
    const candidate = artifacts.get("candidate/run-recommendation")!;
    (candidate as { queryProjection: unknown }).queryProjection = { unrelated_text: unresolved };
    const report = await evaluateProductionAcceptance(source, evaluationMetadata);
    expect(report.metrics.citation_resolvability).toMatchObject({ passed: false });
    expect(report.metrics.citation_resolvability.offendingIds)
      .toContain(`citation/scenario-recommendation/${unresolved}`);
  });

  it("derives model leakage only from persisted package-tool operation input", async () => {
    const { source, scenarios, artifacts, evaluationMetadata } = fixture();
    scenarios[0] = {
      ...scenarios[0]!,
      modelFacingInputs: [{ id: "forged-clean-summary", domain: "medication", conceptSystem: "ATC", reportOnly: false }],
    };
    const call = [...artifacts.values()].find((value) => value.artifactKind === "package_tool_call"
      && (value.queryProjection as Record<string, unknown>).execution_input_digest === digestCanonical({ execution: "run-synthetic-1" }))!;
    (call as { queryProjection: unknown }).queryProjection = {
      ...(call.queryProjection as Record<string, unknown>),
      operation: "pi_patient_state.build_snapshot",
      operation_input: {
        semantic_features: [{ domain: "diagnosis", concept_system: "ICD10", vocab_token: "ICD10:C80", report_only: true }],
      },
    };
    const report = await evaluateProductionAcceptance(source, evaluationMetadata);
    expect(report.metrics.report_only_model_leakage_rate).toMatchObject({ passed: false, numerator: 1 });
    expect(report.metrics.report_only_model_leakage_rate.offendingIds)
      .toEqual(["model/scenario-synthetic-1/1"]);
  });

  it("ignores descriptor roles and requires a persisted public release binding for the Synthetic population", async () => {
    const { source, scenarios, attemptMetadata, evaluationMetadata } = fixture();
    for (const scenario of scenarios) (scenario as { roles?: readonly any[] }).roles = [...(scenario.roles ?? []), "synthetic"];
    await expect(evaluateProductionAcceptance(source, evaluationMetadata)).resolves.toMatchObject({ passed: true });

    const metadata = attemptMetadata.get("run-synthetic-1")!;
    attemptMetadata.set("run-synthetic-1", {
      ...metadata,
      runnerMetadata: { trusted_source_binding: { source_profile: "reference_fixture" } },
    });
    await expect(evaluateProductionAcceptance(source, evaluationMetadata))
      .rejects.toMatchObject({ code: "ACCEPTANCE_SYNTHETIC_RUN_SET_INVALID" });
  });

  it("rejects coherent build-call row substitution and public source hash tampering", async () => {
    const { source, outputs, attemptMetadata, evaluationMetadata } = fixture();
    const firstKey = "stage/run-synthetic-1/patient_state_draft_ready";
    const secondKey = "stage/run-synthetic-2/patient_state_draft_ready";
    const local = outputs.get(firstKey)![0]!;
    const foreign = outputs.get(secondKey)![0]!;
    outputs.set(firstKey, [{
      ...local,
      artifactRef: foreign.artifactRef,
      expectedKind: foreign.expectedKind,
      expectedDigest: foreign.expectedDigest,
      expectedBindingDigest: foreign.expectedBindingDigest,
      artifact: foreign.artifact,
    }]);
    await expect(evaluateProductionAcceptance(source, evaluationMetadata))
      .rejects.toMatchObject({ code: "ACCEPTANCE_SYNTHETIC_MODEL_CALL_INVALID" });

    outputs.set(firstKey, [local]);
    const metadata = attemptMetadata.get("run-synthetic-1")!;
    const runner = structuredClone(metadata.runnerMetadata);
    runner.trusted_source_binding.case_release.source_file_digests["agent_visible_cases.jsonl"] = "c".repeat(64);
    attemptMetadata.set("run-synthetic-1", { ...metadata, runnerMetadata: runner });
    await expect(evaluateProductionAcceptance(source, evaluationMetadata))
      .rejects.toMatchObject({ code: "ACCEPTANCE_SYNTHETIC_SOURCE_BINDING_INVALID" });
  });

  it("requires the exact trusted Synthetic case population and aggregate persisted semantics", async () => {
    const duplicateFixture = fixture();
    const duplicate = duplicateFixture.runs.get("run-synthetic-2")!;
    duplicateFixture.runs.set(duplicate.runId, { ...duplicate, caseId: "synthetic-case-01" });
    await expect(evaluateProductionAcceptance(duplicateFixture.source, duplicateFixture.evaluationMetadata))
      .rejects.toMatchObject({ code: "ACCEPTANCE_SYNTHETIC_RUN_SET_INVALID" });

    const countFixture = fixture();
    const call = [...countFixture.artifacts.values()].find((artifact) => artifact.artifactKind === "package_tool_call"
      && (artifact.queryProjection as Record<string, unknown>).execution_input_digest === digestCanonical({ execution: "run-synthetic-2" }))!;
    const projection = structuredClone(call.queryProjection) as Record<string, any>;
    projection.operation_input.semantic_features.push(
      structuredClone(projection.operation_input.semantic_features[0]),
    );
    (call as { queryProjection: any }).queryProjection = projection;
    await expect(evaluateProductionAcceptance(countFixture.source, countFixture.evaluationMetadata))
      .rejects.toMatchObject({ code: "ACCEPTANCE_SYNTHETIC_MODEL_INPUT_COUNT_INVALID" });
  });

  it.each(["Recommendation", "HumanReview", "ConflictEvidence"])(
    "rejects an unoverlaid Synthetic %s terminal and never admits it to recommendation-positive populations",
    async (packageKind) => {
      const invalid = fixture();
      const published = invalid.artifacts.get("terminal/run-synthetic-1")!;
      (published as { queryProjection: unknown }).queryProjection = {
        ...(published.queryProjection as Record<string, unknown>),
        package_kind: packageKind,
      };
      await expect(evaluateProductionAcceptance(invalid.source, invalid.evaluationMetadata))
        .rejects.toMatchObject({
          code: "ACCEPTANCE_SYNTHETIC_TERMINAL_INVALID",
          evidenceId: "scenario-synthetic-1",
        });
    },
  );
});
