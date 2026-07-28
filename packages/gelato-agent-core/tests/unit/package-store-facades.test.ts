import {
  FINAL_VERIFIER_PACKAGE_CONTRACT_SCHEMA_VERSION_V1,
  computeFinalVerifierPackageIdV1,
  computeFinalVerifierPackageIdempotencyFingerprintV1,
  computeFinalVerifierPackageRefV1,
  sha256DigestCanonicalJsonV1,
  stampCandidatePackageIdentityV1,
  type CandidatePackageV1,
  type FinalVerifierPackageSemanticDraftV1,
  type PlannerRunBindingV1,
} from "@gelato/schemas";
import {
  buildFinalVerificationArtifact,
  type FinalVerificationArtifactSemanticDraftV1,
} from "@gelato/pi-final-verifier";
import {
  ABSENT_CONTEXT_DIGEST,
  ABSENT_REGIONAL_POLICY_VERSION,
  EMPTY_ASSESSMENTS_DIGEST,
  deriveClinicalDecisionProjectionDigestV1,
  deriveCanonicalSafetyReviewRefV1,
  type SafetyReviewPackageV1,
} from "@gelato/pi-clinical-safety-review";
import { describe, expect, it, vi } from "vitest";
import {
  PostgresExactArtifactFacade,
  createPostgresCandidatePackageStore,
  createPostgresFinalVerificationStore,
  createPostgresRevisionStore,
  createPostgresSafetyReviewStore,
  createPostgresTerminalPackageStore,
  type ArtifactRepositoryPort,
} from "../../src/adapters/package-store-facades.js";
import { canonicalJson, sha256Hex } from "../../src/runtime/canonical-identity.js";
import type { ImmutableArtifact, PutArtifactInput } from "../../src/runtime/artifact-store.js";
import { PersistenceError } from "../../src/runtime/errors.js";

const T0 = "2026-07-13T00:00:00.000Z";
const T1 = "2026-07-13T00:00:01.000Z";

const binding: PlannerRunBindingV1 = {
  run_id: "run-replay",
  case_id: "case-1",
  patient_id: "patient-1",
  snapshot_id: "snapshot-1",
  snapshot_digest: `sha256:${"1".repeat(64)}`,
  evidence_bundle_id: "evidence-bundle-1",
  evidence_bundle_digest: `sha256:${"2".repeat(64)}`,
  objective_id: "objective-1",
  objective_type: "systemic_therapy",
  objective_digest: `sha256:${"3".repeat(64)}`,
  treatment_region: "US",
  practice_region: "US",
  patient_state_schema_version: "patient_state.v1",
  evidence_policy_version: "evidence_policy.v1",
};

function candidateAt(generatedAt: string): CandidatePackageV1 {
  return stampCandidatePackageIdentityV1({
    schema_version: "planner_candidate_package.v1",
    planner_context_id: "planner-context-1",
    planner_context_digest: `sha256:${"4".repeat(64)}`,
    binding,
    snapshot_digest: binding.snapshot_digest,
    evidence_bundle_digest: binding.evidence_bundle_digest,
    objective_id: binding.objective_id,
    objective_digest: binding.objective_digest,
    treatment_region: binding.treatment_region,
    practice_region: binding.practice_region,
    generated_at: generatedAt,
    revision_number: 0,
    candidates: [],
    readiness_buckets: {
      ready_for_safety_review: [],
      blocked_by_missing_information: [],
      reference_only: [],
      abstain: [],
    },
    policy_summary: { phase: "replay-test" },
  });
}

function artifact(input: PutArtifactInput): ImmutableArtifact {
  return {
    artifactRef: input.artifactRef,
    refLookupKey: sha256Hex(input.artifactRef),
    refKind: input.refKind,
    artifactKind: input.artifactKind,
    schemaVersion: input.schemaVersion,
    semanticDigest: input.semanticDigest,
    bindingDigest: input.bindingDigest,
    exactStorageDigest: sha256Hex(input.canonicalText),
    canonicalText: input.canonicalText,
    queryProjection: JSON.parse(input.canonicalText),
    firstCreatedAt: new Date(T0),
  };
}

class MemoryRepository implements ArtifactRepositoryPort {
  readonly records = new Map<string, ImmutableArtifact>();

  async getByRef(ref: string): Promise<ImmutableArtifact | undefined> {
    return this.records.get(ref);
  }

  async put(input: PutArtifactInput): Promise<ImmutableArtifact> {
    return (await this.putWithDisposition(input)).artifact;
  }

  async putWithDisposition(input: PutArtifactInput): Promise<{
    readonly artifact: ImmutableArtifact;
    readonly status: "created" | "replayed";
  }> {
    const existing = this.records.get(input.artifactRef);
    if (existing !== undefined) {
      if (existing.artifactKind !== input.artifactKind
        || existing.schemaVersion !== input.schemaVersion
        || existing.semanticDigest !== input.semanticDigest
        || existing.bindingDigest !== input.bindingDigest
        || existing.canonicalText !== input.canonicalText) {
        throw new PersistenceError("ARTIFACT_INTEGRITY_CONFLICT");
      }
      return { artifact: existing, status: "replayed" };
    }
    const stored = artifact(input);
    this.records.set(input.artifactRef, stored);
    return { artifact: stored, status: "created" };
  }

  async revoke(): Promise<void> {}
}

class RaceRepository extends MemoryRepository {
  readonly winner: ImmutableArtifact;

  constructor(winner: ImmutableArtifact) {
    super();
    this.winner = winner;
  }

  override async putWithDisposition(_input: PutArtifactInput): Promise<{
    readonly artifact: ImmutableArtifact;
    readonly status: "created" | "replayed";
  }> {
    this.records.set(this.winner.artifactRef, this.winner);
    throw new PersistenceError("ARTIFACT_INTEGRITY_CONFLICT");
  }
}

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => { resolve = settle; });
  return { promise, resolve };
}

class ConcurrentAtomicRepository extends MemoryRepository {
  private readCount = 0;
  private readonly gates = [deferred(), deferred()];

  override async getByRef(ref: string): Promise<ImmutableArtifact | undefined> {
    const snapshot = this.records.get(ref);
    if (snapshot === undefined && this.readCount < 4) {
      const readIndex = this.readCount++;
      const gateIndex = Math.floor(readIndex / 2);
      if (readIndex % 2 === 1) this.gates[gateIndex]!.resolve();
      await this.gates[gateIndex]!.promise;
    }
    return snapshot;
  }

}

function facade(repository: ArtifactRepositoryPort): PostgresExactArtifactFacade {
  return new PostgresExactArtifactFacade(repository, () => ({
    runId: "run-replay",
    attemptId: "attempt-replay",
    executionEpoch: 1,
  }));
}

function storedJson(repository: MemoryRepository, ref: string): Record<string, any> {
  return JSON.parse(repository.records.get(ref)!.canonicalText) as Record<string, any>;
}

function revisionInput(candidate_package: CandidatePackageV1) {
  return {
    idempotency_key: "source\u001freview",
    fingerprint: `sha256:${"5".repeat(64)}`,
    candidate_package,
    binding,
    source_candidate_package_id: "source-package-1",
    safety_review_id: "safety-review-1",
  };
}

function safetyReviewAt(generatedAt: string): SafetyReviewPackageV1 {
  const candidate = candidateAt(T0);
  const safetyReviewId = "safety-review-1";
  const safetyFeedbackRef = "safety-feedback-1";
  const safetyPolicyVersion = "safety-policy.v1";
  const ref = deriveCanonicalSafetyReviewRefV1({
    safety_review_id: safetyReviewId,
    source_candidate_package_digest: candidate.package_digest,
  });
  return {
    schema_version: "clinical_safety_review_package.v1",
    safety_review_id: safetyReviewId,
    binding,
    source_candidate_package_id: candidate.candidate_package_id,
    source_candidate_package_digest: candidate.package_digest,
    planner_context_id: candidate.planner_context_id,
    planner_context_digest: candidate.planner_context_digest,
    snapshot_digest: candidate.snapshot_digest,
    evidence_bundle_digest: candidate.evidence_bundle_digest,
    safety_policy_version: safetyPolicyVersion,
    generated_at: generatedAt,
    aggregate_decision: "abstain",
    aggregate_severity: "low",
    check_results: [],
    planner_feedback: {
      schema_version: "safety_feedback.v1",
      safety_review_id: safetyReviewId,
      source_candidate_package_id: candidate.candidate_package_id,
      source_candidate_package_digest: candidate.package_digest,
      snapshot_digest: candidate.snapshot_digest,
      planner_context_digest: candidate.planner_context_digest,
      safety_policy_version: safetyPolicyVersion,
      decisions: [],
    },
    source_safety_attestation: {
      schema_version: "source_safety_review_attestation.v1",
      safety_review_ref: ref,
      safety_review_id: safetyReviewId,
      safety_feedback_ref: safetyFeedbackRef,
      binding_digest: sha256DigestCanonicalJsonV1(binding),
      source_candidate_package_id: candidate.candidate_package_id,
      source_candidate_package_digest: candidate.package_digest,
      snapshot_digest: candidate.snapshot_digest,
      evidence_bundle_digest: candidate.evidence_bundle_digest,
      safety_policy_version: safetyPolicyVersion,
      aggregate_decision: "abstain",
      aggregate_severity: "low",
      review_completed_at: generatedAt,
      producer_attestation: {
        produced_by: "pi_clinical_safety_review.site_check",
        package_name: "@gelato/pi-clinical-safety-review",
        policy_id: "oncoloop-pi-clinical-safety-review-v1",
      },
    },
    policy_summary: {
      clinical_safety_review_only: true,
      no_order_entry: true,
      no_final_recommendation: true,
      downstream_final_verifier_required: true,
      critical_block_terminates: false,
    },
  };
}

function auditSafetyReviewAt(
  generatedAt: string,
  sourceCandidatePackageRef = `candidate_package/${candidateAt(T0).candidate_package_id}`,
): SafetyReviewPackageV1 {
  const base = safetyReviewAt(generatedAt);
  const projectionBody = {
    schema_version: "clinical_decision_projection.v1" as const,
    candidate_ids: [],
    findings: [],
    decisions: [],
  };
  return {
    ...base,
    source_candidate_package_ref: sourceCandidatePackageRef,
    regional_feasibility_audit: {
      schema_version: "regional_feasibility_audit.v1",
      mode: "audit_only_v1",
      context_status: "absent",
      context_digest: ABSENT_CONTEXT_DIGEST,
      regional_policy_version: ABSENT_REGIONAL_POLICY_VERSION,
      access_scope: "regional_guideline_proxy",
      site_verification_status: "not_performed",
      normalized_assessments: [],
      assessment_digest: EMPTY_ASSESSMENTS_DIGEST,
      clinical_decision_projection: {
        ...projectionBody,
        projection_digest: deriveClinicalDecisionProjectionDigestV1(projectionBody),
      },
      results: [],
      summary: {
        mode: "audit_only_v1",
        evaluated_candidate_count: 0,
        require_review_count: 0,
        warning_count: 0,
        site_verification_status: "not_performed",
      },
    },
    policy_summary: {
      ...base.policy_summary,
      regional_feasibility_proxy: {
        mode: "audit_only_v1",
        decisioning_applied: false,
        site_operational_verification_performed: false,
      },
    },
  };
}

function finalVerificationInput() {
  const draft = {
    schema_version: "final_verification_result.v1",
    binding,
    source_candidate_package_id: candidateAt(T0).candidate_package_id,
    source_candidate_package_digest: candidateAt(T0).package_digest,
    execution_status: "passed",
    decision: "block",
    display_allowed: false,
    required_seams_checked: [],
    reason_codes: ["safety_review_required"],
    check_results: [],
    idempotency_key: `sha256:${"6".repeat(64)}`,
    checked_refs: {},
    critical_safety_block: false,
    display_candidate_ids: [],
  } as unknown as FinalVerificationArtifactSemanticDraftV1;
  const identity = buildFinalVerificationArtifact(draft);
  return {
    verification_id: identity.verification_id,
    expected_ref: identity.final_verification_ref,
    idempotency_fingerprint: identity.idempotency_fingerprint,
    draft,
  };
}

function terminalInput() {
  const draft = {
    schema_version: FINAL_VERIFIER_PACKAGE_CONTRACT_SCHEMA_VERSION_V1,
    package_kind: "HumanReview",
    source_final_verification_ref: "finalverification_v1_0123456789abcdef0123456789abcdef",
    source_final_verification_digest: `sha256:${"7".repeat(64)}`,
    source_candidate_package_id: candidateAt(T0).candidate_package_id,
    source_candidate_package_digest: candidateAt(T0).package_digest,
    disclaimer: {
      en: "For clinician review only. Not for autonomous order entry.",
      zh: "仅供临床人员审核，不用于自动下医嘱。",
    },
    reason_codes: ["safety_review_required"],
    review_reason: "safety_block",
  } as FinalVerifierPackageSemanticDraftV1;
  return {
    package_id: computeFinalVerifierPackageIdV1(draft),
    expected_ref: computeFinalVerifierPackageRefV1(draft),
    idempotency_fingerprint: computeFinalVerifierPackageIdempotencyFingerprintV1(draft),
    draft,
  };
}

type ReplayScenario = {
  readonly ref: string;
  readonly replayIsConflict: () => Promise<boolean>;
};

const replayScenarioFactories = [
  ["candidate", async (repository: MemoryRepository): Promise<ReplayScenario> => {
    const first = candidateAt(T0);
    const store = createPostgresCandidatePackageStore(facade(repository));
    const ref = await store.put(first);
    return {
      ref,
      replayIsConflict: async () => Promise.resolve(store.put(candidateAt(T1))).then(() => false, (error: unknown) => error instanceof Error && error.message === "candidate_package_ref_collision"),
    };
  }],
  ["revision", async (repository: MemoryRepository): Promise<ReplayScenario> => {
    const first = revisionInput(candidateAt(T0));
    const store = createPostgresRevisionStore(facade(repository));
    const created = await store.putIfAbsent(first);
    if (created === undefined) throw new Error("revision_store_result_missing");
    const ref = created.candidate_package_ref!;
    return {
      ref,
      replayIsConflict: async () => (await store.putIfAbsent(revisionInput(candidateAt(T1))))?.status === "conflict",
    };
  }],
  ["safety review", async (repository: MemoryRepository): Promise<ReplayScenario> => {
    const store = createPostgresSafetyReviewStore(facade(repository));
    const ref = await store.put(safetyReviewAt(T0));
    return {
      ref,
      replayIsConflict: async () => Promise.resolve(store.put(safetyReviewAt(T1))).then(() => false, (error: unknown) => error instanceof Error && error.message === "safety_review_ref_collision"),
    };
  }],
  ["final verification", async (repository: MemoryRepository): Promise<ReplayScenario> => {
    const input = finalVerificationInput();
    const store = createPostgresFinalVerificationStore(facade(repository), () => T0);
    await store.putIfAbsentFinalVerificationArtifactV1(input);
    return {
      ref: input.expected_ref,
      replayIsConflict: async () => (await store.putIfAbsentFinalVerificationArtifactV1(input)).status === "conflict",
    };
  }],
  ["terminal package", async (repository: MemoryRepository): Promise<ReplayScenario> => {
    const input = terminalInput();
    const store = createPostgresTerminalPackageStore(facade(repository), () => T0);
    await store.putIfAbsentFinalVerifierPackageV1(input);
    return {
      ref: input.expected_ref,
      replayIsConflict: async () => (await store.putIfAbsentFinalVerifierPackageV1(input)).status === "conflict",
    };
  }],
] as const;

const metadataCorruptions = [
  ["artifactRef", (artifact: ImmutableArtifact) => ({ ...artifact, artifactRef: `${artifact.artifactRef}-corrupt` })],
  ["refLookupKey", (artifact: ImmutableArtifact) => ({ ...artifact, refLookupKey: "0".repeat(64) })],
  ["refKind", (artifact: ImmutableArtifact) => ({ ...artifact, refKind: "content_addressed" })],
  ["artifactKind", (artifact: ImmutableArtifact) => ({ ...artifact, artifactKind: `${artifact.artifactKind}_corrupt` })],
  ["schemaVersion", (artifact: ImmutableArtifact) => ({ ...artifact, schemaVersion: `${artifact.schemaVersion}.corrupt` })],
  ["semanticDigest", (artifact: ImmutableArtifact) => ({ ...artifact, semanticDigest: "0".repeat(64) })],
  ["bindingDigest", (artifact: ImmutableArtifact) => ({ ...artifact, bindingDigest: "0".repeat(64) })],
  ["exactStorageDigest", (artifact: ImmutableArtifact) => ({ ...artifact, exactStorageDigest: "0".repeat(64) })],
  ["canonicalText", (artifact: ImmutableArtifact) => {
    const queryProjection = { ...(JSON.parse(artifact.canonicalText) as Record<string, unknown>), corruption_probe: true };
    const canonicalText = canonicalJson(queryProjection);
    return { ...artifact, canonicalText, exactStorageDigest: sha256Hex(canonicalText), queryProjection };
  }],
  ["queryProjection", (artifact: ImmutableArtifact) => ({ ...artifact, queryProjection: { corruption_probe: true } })],
  ["firstCreatedAt", (artifact: ImmutableArtifact) => ({ ...artifact, firstCreatedAt: new Date("invalid") })],
] as const;

describe("durable package facade replay parity", () => {
  it.each(replayScenarioFactories)("fails closed for every corrupted %s artifact metadata field", async (_label, createScenario) => {
    for (const [field, corrupt] of metadataCorruptions) {
      const repository = new MemoryRepository();
      const scenario = await createScenario(repository);
      repository.records.set(scenario.ref, corrupt(repository.records.get(scenario.ref)!));
      expect(await scenario.replayIsConflict(), field).toBe(true);
    }
  });

  it("reports one created and one replayed disposition for concurrent identical first writers", async () => {
    const input = finalVerificationInput();
    const repository = new ConcurrentAtomicRepository();
    const first = createPostgresFinalVerificationStore(facade(repository), () => T0);
    const second = createPostgresFinalVerificationStore(facade(repository), () => T0);
    const results = await Promise.all([
      first.putIfAbsentFinalVerificationArtifactV1(input),
      second.putIfAbsentFinalVerificationArtifactV1(input),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(["created", "replayed"]);
  });

  it("preserves the first candidate body across clock drift and a race", async () => {
    const first = candidateAt(T0);
    const replay = candidateAt(T1);
    const ref = `candidate_package/${first.candidate_package_id}`;
    const repository = new MemoryRepository();
    const store = createPostgresCandidatePackageStore(facade(repository));
    await store.put(first);
    await expect(store.put(replay)).resolves.toBe(ref);
    await expect(store.resolve({ candidate_package_ref: ref, binding })).resolves.toEqual(first);

    const race = new RaceRepository(repository.records.get(ref)!);
    const raceStore = createPostgresCandidatePackageStore(facade(race));
    await expect(raceStore.put(replay)).resolves.toBe(ref);
    await expect(raceStore.resolve({ candidate_package_ref: ref, binding })).resolves.toEqual(first);
  });

  it("returns the first revision package across clock drift and a race", async () => {
    const first = revisionInput(candidateAt(T0));
    const replay = revisionInput(candidateAt(T1));
    const ref = `revision_package/${first.candidate_package.candidate_package_id}`;
    const repository = new MemoryRepository();
    const store = createPostgresRevisionStore(facade(repository));
    expect(await store.putIfAbsent(first)).toMatchObject({ status: "created", candidate_package: first.candidate_package });
    expect(await store.putIfAbsent(replay)).toMatchObject({ status: "replayed", candidate_package: first.candidate_package });

    const race = new RaceRepository(repository.records.get(ref)!);
    const raced = await createPostgresRevisionStore(facade(race)).putIfAbsent(replay);
    expect(raced).toMatchObject({ status: "replayed", candidate_package: first.candidate_package });
  });

  it("preserves the first safety review body across clock drift and a race", async () => {
    const first = safetyReviewAt(T0);
    const replay = safetyReviewAt(T1);
    const repository = new MemoryRepository();
    const store = createPostgresSafetyReviewStore(facade(repository));
    const ref = await store.put(first);
    await expect(store.put(replay)).resolves.toBe(ref);
    expect(storedJson(repository, ref)).toMatchObject({ generated_at: T0, source_safety_attestation: { review_completed_at: T0 } });

    const race = new RaceRepository(repository.records.get(ref)!);
    await expect(createPostgresSafetyReviewStore(facade(race)).put(replay)).resolves.toBe(ref);
    expect(storedJson(race, ref).generated_at).toBe(T0);
  });

  it("persists an exact private audit candidate association and resolves both base and revision namespaces", async () => {
    for (const sourceKind of ["base", "revision"] as const) {
      const repository = new MemoryRepository();
      const exact = facade(repository);
      const candidate = candidateAt(T0);
      let candidateRef: string;
      if (sourceKind === "base") candidateRef = await createPostgresCandidatePackageStore(exact).put(candidate);
      else {
        const revision = await createPostgresRevisionStore(exact).putIfAbsent(revisionInput(candidate));
        if (revision?.candidate_package_ref === undefined) throw new Error("revision_candidate_ref_missing");
        candidateRef = revision.candidate_package_ref;
      }
      const review = auditSafetyReviewAt(T0, candidateRef);
      const store = createPostgresSafetyReviewStore(exact);
      const reviewRef = await store.put(review, { candidate_package_ref: candidateRef, candidate_package: candidate });
      expect(storedJson(repository, reviewRef)).toEqual(review);
      await expect(store.resolve({ safety_review_ref: reviewRef, binding })).resolves.toEqual(review);
      const original = repository.records.get(reviewRef)!;
      for (const corrupted of [
        { ...original, schemaVersion: `${original.schemaVersion}.tampered` },
        { ...original, bindingDigest: "0".repeat(64) },
      ]) {
        repository.records.set(reviewRef, corrupted);
        await expect(store.resolve({ safety_review_ref: reviewRef, binding })).rejects.toThrow();
        repository.records.set(reviewRef, original);
      }
    }
  });

  it("rejects missing, mismatched, swapped, or tampered audit candidate associations", async () => {
    const candidate = candidateAt(T0);
    const review = auditSafetyReviewAt(T0);

    const missingRepository = new MemoryRepository();
    await expect(createPostgresSafetyReviewStore(facade(missingRepository)).put(review, {
      candidate_package_ref: `candidate_package/${candidate.candidate_package_id}`,
      candidate_package: candidate,
    })).rejects.toThrow("safety_review_trusted_candidate_package_unresolved");

    const repository = new MemoryRepository();
    const exact = facade(repository);
    const candidateRef = await createPostgresCandidatePackageStore(exact).put(candidate);
    const store = createPostgresSafetyReviewStore(exact);
    await expect(store.put(review, {
      candidate_package_ref: candidateRef,
      candidate_package: { ...candidate, package_digest: `sha256:${"0".repeat(64)}` },
    })).rejects.toThrow("safety_review_trusted_candidate_package_unresolved");

    const reviewRef = await store.put(review, { candidate_package_ref: candidateRef, candidate_package: candidate });
    const storedReview = storedJson(repository, reviewRef);
    for (const mutation of [
      { ...storedReview, unknown: true },
      { ...storedReview, source_candidate_package_ref: `revision_package/${candidate.candidate_package_id}` },
    ]) {
      const canonicalText = canonicalJson(mutation);
      repository.records.set(reviewRef, {
        ...repository.records.get(reviewRef)!,
        semanticDigest: sha256Hex(canonicalText),
        exactStorageDigest: sha256Hex(canonicalText),
        canonicalText,
        queryProjection: mutation,
      });
      await expect(store.resolve({ safety_review_ref: reviewRef, binding })).rejects.toThrow();
    }
  });

  it("rejects hostile audit first writes before creating a durable safety-review record", async () => {
    const repository = new MemoryRepository();
    const exact = facade(repository);
    const candidate = candidateAt(T0);
    const candidateRef = await createPostgresCandidatePackageStore(exact).put(candidate);
    const valid = auditSafetyReviewAt(T0, candidateRef);
    const reviewRef = deriveCanonicalSafetyReviewRefV1(valid);
    const store = createPostgresSafetyReviewStore(exact);

    const summaryTamper = structuredClone(valid) as any;
    summaryTamper.regional_feasibility_audit!.summary.warning_count += 1;

    const projectionTamper = structuredClone(valid) as any;
    const fakeDecision = { candidate_id: "cand-fake", decision: "allow" as const, severity: "low" as const, reason_codes: ["no_safety_findings"] };
    const projectionBody = {
      schema_version: "clinical_decision_projection.v1" as const,
      candidate_ids: ["cand-fake"],
      findings: [],
      decisions: [fakeDecision],
    };
    projectionTamper.regional_feasibility_audit!.clinical_decision_projection = {
      ...projectionBody,
      projection_digest: deriveClinicalDecisionProjectionDigestV1(projectionBody),
    };
    projectionTamper.planner_feedback.decisions = [fakeDecision];

    const resultTamper = structuredClone(valid) as any;
    resultTamper.regional_feasibility_audit.results.push({ candidate_id: "cand-fake", decision_applied: false });

    for (const hostile of [summaryTamper, projectionTamper, resultTamper]) {
      await expect(store.put(hostile, { candidate_package_ref: candidateRef, candidate_package: candidate })).rejects.toThrow();
      expect(repository.records.has(reviewRef)).toBe(false);
    }
  });

  it("rejects base and revision candidate artifacts stored under a wrong id suffix", async () => {
    for (const sourceKind of ["base", "revision"] as const) {
      const repository = new MemoryRepository();
      const exact = facade(repository);
      const candidate = candidateAt(T0);
      let actualRef: string;
      if (sourceKind === "base") actualRef = await createPostgresCandidatePackageStore(exact).put(candidate);
      else {
        const revision = await createPostgresRevisionStore(exact).putIfAbsent(revisionInput(candidate));
        if (revision?.candidate_package_ref === undefined) throw new Error("revision_candidate_ref_missing");
        actualRef = revision.candidate_package_ref;
      }
      const wrongRef = `${sourceKind === "base" ? "candidate_package" : "revision_package"}/wrong-suffix`;
      const original = repository.records.get(actualRef)!;
      let queryProjection = original.queryProjection;
      if (sourceKind === "revision") {
        queryProjection = { ...(queryProjection as Record<string, unknown>), candidate_package_ref: wrongRef };
      }
      const canonicalText = canonicalJson(queryProjection as any);
      repository.records.set(wrongRef, {
        ...original,
        artifactRef: wrongRef,
        refLookupKey: sha256Hex(wrongRef),
        canonicalText,
        exactStorageDigest: sha256Hex(canonicalText),
        queryProjection,
      });
      repository.records.delete(actualRef);
      const review = auditSafetyReviewAt(T0, wrongRef);
      await expect(createPostgresSafetyReviewStore(exact).put(review, {
        candidate_package_ref: wrongRef,
        candidate_package: candidate,
      })).rejects.toThrow("safety_review_trusted_candidate_package_unresolved");
      expect(repository.records.has(deriveCanonicalSafetyReviewRefV1(review))).toBe(false);
    }
  });

  it("preserves the first final verification body and timestamp-inclusive digest across clock drift and a race", async () => {
    const input = finalVerificationInput();
    const times = [T0, T1];
    const repository = new MemoryRepository();
    const store = createPostgresFinalVerificationStore(facade(repository), () => times.shift()!);
    expect(await store.putIfAbsentFinalVerificationArtifactV1(input)).toEqual({ status: "created" });
    const first = await store.resolveFinalVerificationArtifactV1(input.expected_ref);
    expect(await store.putIfAbsentFinalVerificationArtifactV1(input)).toEqual({ status: "replayed" });
    expect(await store.resolveFinalVerificationArtifactV1(input.expected_ref)).toEqual(first);

    const race = new RaceRepository(repository.records.get(input.expected_ref)!);
    const raceStore = createPostgresFinalVerificationStore(facade(race), () => T1);
    expect(await raceStore.putIfAbsentFinalVerificationArtifactV1(input)).toEqual({ status: "replayed" });
    expect(await raceStore.resolveFinalVerificationArtifactV1(input.expected_ref)).toEqual(first);
  });

  it("preserves the first terminal package body and timestamp-inclusive digest across clock drift and a race", async () => {
    const input = terminalInput();
    const times = [T0, T1];
    const repository = new MemoryRepository();
    const store = createPostgresTerminalPackageStore(facade(repository), () => times.shift()!);
    expect(await store.putIfAbsentFinalVerifierPackageV1(input)).toEqual({ status: "created" });
    const first = await store.resolveFinalVerifierPackageV1(input.expected_ref);
    expect(await store.putIfAbsentFinalVerifierPackageV1(input)).toEqual({ status: "replayed" });
    expect(await store.resolveFinalVerifierPackageV1(input.expected_ref)).toEqual(first);

    const race = new RaceRepository(repository.records.get(input.expected_ref)!);
    const raceStore = createPostgresTerminalPackageStore(facade(race), () => T1);
    expect(await raceStore.putIfAbsentFinalVerifierPackageV1(input)).toEqual({ status: "replayed" });
    expect(await raceStore.resolveFinalVerifierPackageV1(input.expected_ref)).toEqual(first);
  });

  it("translates only semantic digest mismatches while preserving persistence failures", async () => {
    const candidate = candidateAt(T0);
    const mismatchFacade = {
      resolveExact: vi.fn()
        .mockResolvedValueOnce(candidate)
        .mockRejectedValueOnce(new Error("artifact_facade_resolution_mismatch")),
    } as unknown as PostgresExactArtifactFacade;
    await expect(createPostgresCandidatePackageStore(mismatchFacade).resolve({
      candidate_package_ref: `candidate_package/${candidate.candidate_package_id}`,
      binding,
    })).rejects.toThrow("candidate_package_identity_invalid");

    const unavailable = new PersistenceError("DATABASE_UNAVAILABLE", { retryable: true });
    const persistenceFacade = {
      resolveExact: vi.fn().mockResolvedValueOnce(candidate).mockRejectedValueOnce(unavailable),
    } as unknown as PostgresExactArtifactFacade;
    const failure = await Promise.resolve(createPostgresCandidatePackageStore(persistenceFacade).resolve({
      candidate_package_ref: `candidate_package/${candidate.candidate_package_id}`,
      binding,
    })).catch((error: unknown) => error);
    expect(failure).toBe(unavailable);

    const missingFacade = {
      resolveExact: vi.fn().mockResolvedValueOnce(candidate).mockResolvedValueOnce(undefined),
    } as unknown as PostgresExactArtifactFacade;
    await expect(createPostgresCandidatePackageStore(missingFacade).resolve({
      candidate_package_ref: `candidate_package/${candidate.candidate_package_id}`,
      binding,
    })).rejects.toThrow("candidate_package_identity_invalid");
  });
});
