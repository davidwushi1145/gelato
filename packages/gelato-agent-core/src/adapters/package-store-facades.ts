import {
  canonicalizeCandidatePackageReplayV1,
  canonicalizeJsonV1,
  computeCandidatePackageDigestV1,
  computeFinalVerifierPackageDigestV1,
  computeFinalVerifierPackageIdV1,
  computeFinalVerifierPackageIdempotencyFingerprintV1,
  computeFinalVerifierPackageRefV1,
  computeSafetyFeedbackDigestV1,
  finalVerifierPackageSemanticDraftV1,
  sha256DigestCanonicalJsonV1,
  validateCandidatePackageCanonicalIdentityV1,
  type CandidatePackageV1,
  type EvidenceBundleArtifactV1,
  type EvidenceBundleContainerV2,
  type EvidenceBundleRefV1,
  type FinalVerifierClinicianFacingPackageV1,
  type PlannerContextV1,
  type PlannerRunBindingV1,
  type SafetyFeedbackV1,
  type TrustedSafetyFeedbackResolverArgs,
  type TrustedSafetyFeedbackResolution,
  type TrustedSafetyFeedbackStore,
} from "@gelato/schemas";
import { assertEvidenceBundleClinicalIdentity } from "../runtime/clinical-artifact-identity.js";
import type {
  TrustedEvidenceBundleArtifactPutResultV1,
  TrustedEvidenceBundleArtifactStoreV1,
} from "@gelato/pi-evidence";
import {
  buildFinalVerificationArtifact,
  finalVerificationArtifactSemanticDraftV1,
  type FinalVerificationArtifactPutIfAbsentInputV1,
  type FinalVerificationArtifactPutIfAbsentResultV1,
  type FinalVerificationArtifactV1,
  type FinalVerificationStoreV1,
  type FinalVerifierPackagePutIfAbsentInputV1,
  type FinalVerifierPackagePutIfAbsentResultV1,
  type FinalVerifierPackageStoreV1,
} from "@gelato/pi-final-verifier";
import type { InterventionPlannerToolOptions } from "@gelato/pi-intervention-planner";
import {
  CLINICAL_SAFETY_REVIEW_PACKAGE_SCHEMA_VERSION_V1,
  canonicalizeSafetyReviewReplayV1,
  createInMemorySafetyReviewStore,
  deriveCanonicalSafetyReviewRefV1,
  type SafetyReviewPackageV1,
  type TrustedSafetyReviewCandidateBindingV1,
  type TrustedSafetyReviewStore,
} from "@gelato/pi-clinical-safety-review";
import { canonicalJson, sha256Hex, type JsonValue } from "../runtime/canonical-identity.js";
import { PersistenceError } from "../runtime/errors.js";
import type { ExecutionOwnership, ImmutableArtifact, PutArtifactInput } from "../runtime/artifact-store.js";

type TrustedPlannerContextStore = NonNullable<InterventionPlannerToolOptions["trustedPlannerContextStore"]>;
type TrustedCandidatePackageStore = NonNullable<InterventionPlannerToolOptions["trustedCandidatePackageStore"]>;
type TrustedRevisionStore = NonNullable<InterventionPlannerToolOptions["trustedRevisionStore"]>;
type TrustedRevisionPut = NonNullable<TrustedRevisionStore["putIfAbsent"]>;
type TrustedRevisionStorePutArgs = Parameters<TrustedRevisionPut>[0];
type TrustedRevisionStorePutResult = Exclude<Awaited<ReturnType<TrustedRevisionPut>>, undefined>;

export interface ArtifactRepositoryPort {
  put(input: PutArtifactInput): Promise<ImmutableArtifact>;
  putWithDisposition(input: PutArtifactInput): Promise<{
    readonly artifact: ImmutableArtifact;
    readonly status: "created" | "replayed";
  }>;
  getByRef(artifactRef: string): Promise<ImmutableArtifact | undefined>;
  revoke(artifactRef: string, semanticDigest: string, reasonCode: string): Promise<void>;
  isRevoked?(artifactRef: string, semanticDigest?: string): Promise<boolean>;
}

export interface ArtifactPersistenceContext extends ExecutionOwnership {
  readonly originStageKey?: string;
  readonly inputBindingDigest?: string;
  readonly afterDurableOutput?: (outputSlot: string) => void | Promise<void>;
  readonly beforeDurableOutput?: (outputSlot: string) => void | Promise<void>;
}

export type ArtifactPersistenceContextProvider = () => ArtifactPersistenceContext;

export interface ExactArtifactSpec<T> {
  readonly artifactRef: string;
  readonly artifactKind: string;
  readonly schemaVersion: string;
  readonly semanticDigest: string;
  readonly bindingDigest: string;
  readonly value: T;
  readonly outputSlot: string;
}

export type ExactPutResult = "created" | "replayed" | "conflict";

function digestHex(value: string): string {
  const normalized = value.startsWith("sha256:") ? value.slice(7) : value;
  if (!/^[0-9a-f]{64}$/.test(normalized)) throw new Error("artifact_facade_digest_invalid");
  return normalized;
}

function schemaVersion(value: unknown, fallback: string): string {
  const candidate = typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>).schema_version
    : undefined;
  return typeof candidate === "string" && candidate.length > 0 ? candidate : fallback;
}

function bodyBindingDigest(value: unknown): string {
  const binding = typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>).binding
    : undefined;
  return digestHex(sha256DigestCanonicalJsonV1(binding ?? value));
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function sameBody(left: unknown, right: unknown): boolean {
  return canonicalizeJsonV1(left) === canonicalizeJsonV1(right);
}

function exactCanonicalText(value: unknown): string {
  return canonicalJson(JSON.parse(JSON.stringify(value)) as JsonValue);
}

function exactArtifactMatchesSpec<T>(artifact: ImmutableArtifact, spec: ExactArtifactSpec<T>): boolean {
  try {
    const canonicalText = exactCanonicalText(spec.value);
    return artifact.firstCreatedAt instanceof Date
      && !Number.isNaN(artifact.firstCreatedAt.getTime())
      && artifact.artifactRef === spec.artifactRef
      && artifact.refLookupKey === sha256Hex(spec.artifactRef)
      && artifact.refKind === "opaque"
      && artifact.artifactKind === spec.artifactKind
      && artifact.schemaVersion === spec.schemaVersion
      && artifact.semanticDigest === digestHex(spec.semanticDigest)
      && artifact.bindingDigest === digestHex(spec.bindingDigest)
      && artifact.exactStorageDigest === sha256Hex(canonicalText)
      && artifact.canonicalText === canonicalText
      && canonicalJson(artifact.queryProjection) === canonicalText;
  } catch {
    return false;
  }
}

function isFacadeResolutionMismatch(error: unknown): boolean {
  return error instanceof Error && error.message === "artifact_facade_resolution_mismatch";
}

function safeMatch(operation: () => boolean): boolean {
  try {
    return operation();
  } catch {
    return false;
  }
}

const SEMANTIC_READ_CONFLICT = Symbol("semantic_read_conflict");

async function semanticFirstWrite<T>(input: {
  readonly facade: PostgresExactArtifactFacade;
  readonly artifactRef: string;
  readonly artifactKind: string;
  readonly create: () => T;
  readonly spec: (value: T) => ExactArtifactSpec<T>;
  readonly matchesStored: (value: T) => boolean;
}): Promise<{ readonly status: ExactPutResult; readonly stored?: T }> {
  const readStored = async (): Promise<T | undefined | typeof SEMANTIC_READ_CONFLICT> => {
    const artifact = await input.facade.repository.getByRef(input.artifactRef);
    if (artifact === undefined) return undefined;
    try {
      const stored = JSON.parse(artifact.canonicalText) as T;
      const spec = input.spec(stored);
      return spec.artifactRef === input.artifactRef
        && spec.artifactKind === input.artifactKind
        && exactArtifactMatchesSpec(artifact, spec)
        ? stored
        : SEMANTIC_READ_CONFLICT;
    } catch {
      return SEMANTIC_READ_CONFLICT;
    }
  };
  const existing = await readStored();
  if (existing === SEMANTIC_READ_CONFLICT) return { status: "conflict" };
  if (existing !== undefined) return input.matchesStored(existing)
    ? { status: "replayed", stored: existing }
    : { status: "conflict", stored: existing };

  const proposed = input.create();
  let status: ExactPutResult;
  try {
    status = await input.facade.putExact(input.spec(proposed));
  } catch (error) {
    if (!(error instanceof PersistenceError && error.code === "ARTIFACT_INTEGRITY_CONFLICT")) throw error;
    status = "conflict";
  }
  if (status === "created") return { status, stored: proposed };

  const raced = await readStored();
  if (raced === SEMANTIC_READ_CONFLICT || raced === undefined) return { status: "conflict" };
  return input.matchesStored(raced)
    ? { status: "replayed", stored: raced }
    : { status: "conflict", stored: raced };
}

async function assertStoredSemanticDigest(
  facade: PostgresExactArtifactFacade,
  artifactRef: string,
  artifactKind: string,
  expectedDigest: string,
  code: string,
): Promise<void> {
  let stored;
  try {
    stored = await facade.resolveExact<unknown>({ artifactRef, artifactKind, semanticDigest: expectedDigest });
  } catch (error) {
    if (isFacadeResolutionMismatch(error)) throw new Error(code, { cause: error });
    throw error;
  }
  if (stored === undefined) throw new Error(code);
}

function assertFinalVerificationCanonicalIdentity(artifact: FinalVerificationArtifactV1): void {
  const {
    verification_id: _verificationId,
    final_verification_ref: _ref,
    idempotency_fingerprint: _fingerprint,
    generated_at: generatedAt,
    final_verification_digest: _digest,
    ...draft
  } = artifact;
  const rebuilt = buildFinalVerificationArtifact(draft, generatedAt);
  if (!sameBody(rebuilt, artifact)) throw new Error("final_verification_store_identity_invalid");
}

function assertTerminalPackageCanonicalIdentity(artifact: FinalVerifierClinicianFacingPackageV1): void {
  const {
    package_id: _packageId,
    package_ref: _packageRef,
    idempotency_fingerprint: _fingerprint,
    generated_at: _generatedAt,
    package_digest: packageDigest,
    ...draft
  } = artifact;
  const semanticDraft = draft as Parameters<typeof computeFinalVerifierPackageIdV1>[0];
  const { package_digest: _discard, ...digestBody } = artifact;
  if (artifact.package_id !== computeFinalVerifierPackageIdV1(semanticDraft)
    || artifact.package_ref !== computeFinalVerifierPackageRefV1(semanticDraft)
    || artifact.idempotency_fingerprint !== computeFinalVerifierPackageIdempotencyFingerprintV1(semanticDraft)
    || packageDigest !== computeFinalVerifierPackageDigestV1(digestBody)) {
    throw new Error("final_verifier_package_store_integrity_error");
  }
}

export class PostgresExactArtifactFacade {
  readonly repository: ArtifactRepositoryPort;
  readonly contextProvider: ArtifactPersistenceContextProvider;

  constructor(repository: ArtifactRepositoryPort, contextProvider: ArtifactPersistenceContextProvider) {
    this.repository = repository;
    this.contextProvider = contextProvider;
  }

  async putExact<T>(spec: ExactArtifactSpec<T>): Promise<ExactPutResult> {
    const canonicalText = exactCanonicalText(spec.value);
    const context = this.contextProvider();
    const existing = await this.repository.getByRef(spec.artifactRef);
    if (existing !== undefined && !exactArtifactMatchesSpec(existing, spec)) return "conflict";
    const linked = context.originStageKey === undefined ? {} : {
      originStageKey: context.originStageKey,
      outputSlot: spec.outputSlot,
      inputBindingDigest: digestHex(context.inputBindingDigest ?? spec.bindingDigest),
    };
    const putInput = {
      runId: context.runId,
      attemptId: context.attemptId,
      executionEpoch: context.executionEpoch,
      artifactRef: spec.artifactRef,
      refKind: "opaque",
      artifactKind: spec.artifactKind,
      schemaVersion: spec.schemaVersion,
      semanticDigest: digestHex(spec.semanticDigest),
      bindingDigest: digestHex(spec.bindingDigest),
      canonicalText,
      afterDurableOutput: context.afterDurableOutput,
      beforeDurableOutput: context.beforeDurableOutput,
      ...linked,
    } satisfies PutArtifactInput;
    try {
      return (await this.repository.putWithDisposition(putInput)).status;
    } catch (error) {
      if (error instanceof PersistenceError && error.code === "ARTIFACT_INTEGRITY_CONFLICT") return "conflict";
      throw error;
    }
  }

  async resolveExact<T>(input: {
    readonly artifactRef: string;
    readonly artifactKind: string;
    readonly schemaVersion?: string;
    readonly semanticDigest?: string;
    readonly bindingDigest?: string;
  }): Promise<T | undefined> {
    const artifact = await this.repository.getByRef(input.artifactRef);
    if (artifact === undefined) return undefined;
    if (artifact.artifactKind !== input.artifactKind
      || (input.schemaVersion !== undefined && artifact.schemaVersion !== input.schemaVersion)
      || (input.semanticDigest !== undefined && artifact.semanticDigest !== digestHex(input.semanticDigest))
      || (input.bindingDigest !== undefined && artifact.bindingDigest !== digestHex(input.bindingDigest))) {
      throw new Error("artifact_facade_resolution_mismatch");
    }
    return JSON.parse(artifact.canonicalText) as T;
  }
}

export function createPostgresEvidenceBundleStore(facade: PostgresExactArtifactFacade): TrustedEvidenceBundleArtifactStoreV1 {
  return Object.freeze({
    async putIfAbsent(artifact: EvidenceBundleArtifactV1<EvidenceBundleContainerV2>): Promise<TrustedEvidenceBundleArtifactPutResultV1> {
      assertEvidenceBundleClinicalIdentity(artifact, {
        artifactRef: artifact.evidence_bundle_ref,
        semanticDigest: artifact.evidence_bundle_digest,
      });
      const status = await facade.putExact({
        artifactRef: artifact.evidence_bundle_ref,
        artifactKind: "evidence_bundle",
        schemaVersion: schemaVersion(artifact, "evidence_bundle_artifact.v1"),
        semanticDigest: artifact.evidence_bundle_digest,
        bindingDigest: sha256Hex(canonicalizeJsonV1({ evidence_bundle_id: artifact.evidence_bundle_id })),
        value: artifact,
        outputSlot: "evidence_bundle",
      });
      return { status };
    },
    async resolve(ref: EvidenceBundleRefV1): Promise<EvidenceBundleArtifactV1<EvidenceBundleContainerV2> | undefined> {
      const artifact = await facade.resolveExact<EvidenceBundleArtifactV1<EvidenceBundleContainerV2>>({
        artifactRef: ref,
        artifactKind: "evidence_bundle",
      });
      if (artifact !== undefined) assertEvidenceBundleClinicalIdentity(artifact, { artifactRef: ref });
      return artifact;
    },
  });
}

export function createPostgresPlannerContextStore(facade: PostgresExactArtifactFacade): Required<TrustedPlannerContextStore> {
  return Object.freeze({
    async put(context: PlannerContextV1): Promise<string> {
      const ref = `planner_context/${context.planner_context_id}`;
      const status = await facade.putExact({
        artifactRef: ref,
        artifactKind: "planner_context",
        schemaVersion: context.schema_version,
        semanticDigest: context.planner_context_digest,
        bindingDigest: bodyBindingDigest(context),
        value: context,
        outputSlot: "planner_context",
      });
      if (status === "conflict") throw new Error("planner_context_ref_collision");
      return ref;
    },
    async resolve(input): Promise<PlannerContextV1> {
      const context = await facade.resolveExact<PlannerContextV1>({
        artifactRef: input.planner_context_ref,
        artifactKind: "planner_context",
        bindingDigest: bodyBindingDigest({ binding: input.binding }),
      });
      if (context === undefined) throw new Error("planner_context_ref_unresolved");
      if (!sameBody(context.binding, input.binding)) throw new Error("planner_context_binding_mismatch");
      return clone(context);
    },
  });
}

export function createPostgresCandidatePackageStore(facade: PostgresExactArtifactFacade): Required<TrustedCandidatePackageStore> {
  return Object.freeze({
    async put(candidatePackage: CandidatePackageV1): Promise<string> {
      if (!validateCandidatePackageCanonicalIdentityV1(candidatePackage).ok) throw new Error("candidate_package_identity_invalid");
      const ref = `candidate_package/${candidatePackage.candidate_package_id}`;
      const write = await semanticFirstWrite({
        facade,
        artifactRef: ref,
        artifactKind: "candidate_package",
        create: () => candidatePackage,
        spec: (value) => ({
          artifactRef: ref,
          artifactKind: "candidate_package",
          schemaVersion: value.schema_version,
          semanticDigest: value.package_digest,
          bindingDigest: bodyBindingDigest(value),
          value,
          outputSlot: "candidate_package",
        }),
        matchesStored: (stored) => validateCandidatePackageCanonicalIdentityV1(stored).ok
          && canonicalizeCandidatePackageReplayV1(stored) === canonicalizeCandidatePackageReplayV1(candidatePackage),
      });
      if (write.status === "conflict") throw new Error("candidate_package_ref_collision");
      return ref;
    },
    async resolve(input): Promise<CandidatePackageV1> {
      const candidatePackage = await facade.resolveExact<CandidatePackageV1>({
        artifactRef: input.candidate_package_ref,
        artifactKind: "candidate_package",
        bindingDigest: bodyBindingDigest({ binding: input.binding }),
      });
      if (candidatePackage === undefined) throw new Error("candidate_package_ref_unresolved");
      if (!sameBody(candidatePackage.binding, input.binding)) throw new Error("candidate_package_binding_mismatch");
      if (!validateCandidatePackageCanonicalIdentityV1(candidatePackage).ok
        || input.candidate_package_ref !== `candidate_package/${candidatePackage.candidate_package_id}`) {
        throw new Error("candidate_package_identity_invalid");
      }
      await assertStoredSemanticDigest(facade, input.candidate_package_ref, "candidate_package", computeCandidatePackageDigestV1(candidatePackage), "candidate_package_identity_invalid");
      return clone(candidatePackage);
    },
  });
}

export function createPostgresRevisionStore(facade: PostgresExactArtifactFacade): Required<TrustedRevisionStore> {
  return Object.freeze({
    async putIfAbsent(input: TrustedRevisionStorePutArgs): Promise<TrustedRevisionStorePutResult> {
      if (!validateCandidatePackageCanonicalIdentityV1(input.candidate_package).ok) throw new Error("revision_candidate_package_identity_invalid");
      const ref = `revision_package/${input.candidate_package.candidate_package_id}`;
      const proposed = { ...input, candidate_package_ref: ref };
      const write = await semanticFirstWrite({
        facade,
        artifactRef: ref,
        artifactKind: "candidate_revision",
        create: () => proposed,
        spec: (value) => ({
          artifactRef: ref,
          artifactKind: "candidate_revision",
          schemaVersion: value.candidate_package.schema_version,
          semanticDigest: computeCandidatePackageDigestV1(value.candidate_package),
          bindingDigest: bodyBindingDigest(value.candidate_package),
          value,
          outputSlot: "candidate_revision",
        }),
        matchesStored: (stored) => {
          const { candidate_package: storedPackage, ...storedRecord } = stored;
          const { candidate_package: proposedPackage, ...proposedRecord } = proposed;
          return validateCandidatePackageCanonicalIdentityV1(storedPackage).ok
            && sameBody(storedRecord, proposedRecord)
            && canonicalizeCandidatePackageReplayV1(storedPackage) === canonicalizeCandidatePackageReplayV1(proposedPackage);
        },
      });
      if (write.status === "conflict" || write.stored === undefined) return { status: "conflict" };
      return {
        status: write.status,
        candidate_package: clone(write.stored.candidate_package),
        candidate_package_ref: write.stored.candidate_package_ref,
        fingerprint: write.stored.fingerprint,
      };
    },
    async resolve(input): Promise<CandidatePackageV1> {
      const record = await facade.resolveExact<TrustedRevisionStorePutArgs & { candidate_package_ref: string }>({
        artifactRef: input.candidate_package_ref,
        artifactKind: "candidate_revision",
        bindingDigest: bodyBindingDigest({ binding: input.binding }),
      });
      if (record === undefined) throw new Error("revision_candidate_package_ref_unresolved");
      if (!sameBody(record.binding, input.binding)) throw new Error("revision_binding_mismatch");
      if (!validateCandidatePackageCanonicalIdentityV1(record.candidate_package).ok
        || input.candidate_package_ref !== `revision_package/${record.candidate_package.candidate_package_id}`) {
        throw new Error("revision_candidate_package_identity_invalid");
      }
      await assertStoredSemanticDigest(facade, input.candidate_package_ref, "candidate_revision", computeCandidatePackageDigestV1(record.candidate_package), "revision_candidate_package_identity_invalid");
      return clone(record.candidate_package);
    },
  });
}

export function createPostgresSafetyFeedbackStore(facade: PostgresExactArtifactFacade): Required<TrustedSafetyFeedbackStore> {
  return Object.freeze({
    async put(feedback: SafetyFeedbackV1): Promise<string> {
      const digest = computeSafetyFeedbackDigestV1(feedback);
      const ref = `safetyfb_v1_${digest.slice(7, 39)}`;
      const status = await facade.putExact({
        artifactRef: ref,
        artifactKind: "safety_feedback",
        schemaVersion: feedback.schema_version,
        semanticDigest: digest,
        bindingDigest: digestHex(sha256DigestCanonicalJsonV1({ snapshot_digest: feedback.snapshot_digest })),
        value: feedback,
        outputSlot: "safety_feedback",
      });
      if (status === "conflict") throw new Error("safety_feedback_ref_collision");
      return ref;
    },
    async resolve(input: TrustedSafetyFeedbackResolverArgs): Promise<TrustedSafetyFeedbackResolution> {
      const feedback = await facade.resolveExact<SafetyFeedbackV1>({ artifactRef: input.safety_feedback_ref, artifactKind: "safety_feedback" });
      if (feedback === undefined) throw new Error("safety_feedback_ref_unresolved");
      if (feedback.source_candidate_package_id !== input.source_candidate_package_id) throw new Error("safety_feedback_source_candidate_package_id_mismatch");
      if (feedback.snapshot_digest !== input.binding.snapshot_digest) throw new Error("safety_feedback_snapshot_digest_binding_mismatch");
      const digest = computeSafetyFeedbackDigestV1(feedback);
      if (input.safety_feedback_ref !== `safetyfb_v1_${digest.slice(7, 39)}`) throw new Error("safety_feedback_identity_invalid");
      await assertStoredSemanticDigest(facade, input.safety_feedback_ref, "safety_feedback", digest, "safety_feedback_identity_invalid");
      return { safety_feedback: clone(feedback), safety_feedback_digest: digest };
    },
  });
}

export function createPostgresSafetyReviewStore(facade: PostgresExactArtifactFacade): TrustedSafetyReviewStore {
  const resolveCandidateAtRef = async (
    candidateRef: string,
    expectedBinding: PlannerRunBindingV1,
  ): Promise<CandidatePackageV1 | undefined> => {
    if (candidateRef.startsWith("candidate_package/")) {
      const candidatePackage = await facade.resolveExact<CandidatePackageV1>({
        artifactRef: candidateRef,
        artifactKind: "candidate_package",
        schemaVersion: "planner_candidate_package.v1",
        bindingDigest: bodyBindingDigest({ binding: expectedBinding }),
      });
      if (candidatePackage !== undefined) {
        if (candidateRef !== `candidate_package/${candidatePackage.candidate_package_id}`) {
          throw new Error("safety_review_trusted_candidate_package_unresolved");
        }
        await assertStoredSemanticDigest(facade, candidateRef, "candidate_package", computeCandidatePackageDigestV1(candidatePackage), "safety_review_trusted_candidate_package_unresolved");
      }
      return candidatePackage;
    }
    if (candidateRef.startsWith("revision_package/")) {
      const revision = await facade.resolveExact<TrustedRevisionStorePutArgs & { candidate_package_ref: string }>({
        artifactRef: candidateRef,
        artifactKind: "candidate_revision",
        schemaVersion: "planner_candidate_package.v1",
        bindingDigest: bodyBindingDigest({ binding: expectedBinding }),
      });
      if (revision !== undefined) {
        if (revision.candidate_package_ref !== candidateRef
          || candidateRef !== `revision_package/${revision.candidate_package.candidate_package_id}`) {
          throw new Error("safety_review_trusted_candidate_package_unresolved");
        }
        await assertStoredSemanticDigest(facade, candidateRef, "candidate_revision", computeCandidatePackageDigestV1(revision.candidate_package), "safety_review_trusted_candidate_package_unresolved");
      }
      return revision?.candidate_package;
    }
    throw new Error("safety_review_trusted_candidate_package_ref_invalid");
  };
  const resolveTrustedCandidatePackage = async (
    artifact: SafetyReviewPackageV1,
    candidateRef?: string,
  ): Promise<{ candidate_package_ref: string; candidate_package: CandidatePackageV1 } | undefined> => {
    if (artifact.regional_feasibility_audit === undefined) return undefined;
    const exactRef = candidateRef ?? artifact.source_candidate_package_ref;
    if (exactRef === undefined || exactRef !== artifact.source_candidate_package_ref) {
      throw new Error("safety_review_trusted_candidate_package_ref_required");
    }
    const candidatePackage = await resolveCandidateAtRef(exactRef, artifact.binding);
    if (candidatePackage === undefined
      || !validateCandidatePackageCanonicalIdentityV1(candidatePackage).ok
      || candidatePackage.candidate_package_id !== artifact.source_candidate_package_id
      || candidatePackage.package_digest !== artifact.source_candidate_package_digest
      || !sameBody(candidatePackage.binding, artifact.binding)) {
      throw new Error("safety_review_trusted_candidate_package_unresolved");
    }
    return { candidate_package_ref: exactRef, candidate_package: candidatePackage };
  };
  const resolve = async (input: { safety_review_ref: string; binding: PlannerRunBindingV1 }): Promise<SafetyReviewPackageV1 | undefined> => {
    const artifact = await facade.resolveExact<SafetyReviewPackageV1>({
      artifactRef: input.safety_review_ref,
      artifactKind: "safety_review",
      schemaVersion: CLINICAL_SAFETY_REVIEW_PACKAGE_SCHEMA_VERSION_V1,
      bindingDigest: bodyBindingDigest({ binding: input.binding }),
    });
    if (artifact === undefined) return undefined;
    if (!sameBody(artifact.binding, input.binding)) return undefined;
    const trustedCandidateBinding = await resolveTrustedCandidatePackage(artifact);
    const canonicalRef = createInMemorySafetyReviewStore().put(artifact, trustedCandidateBinding);
    if (canonicalRef !== input.safety_review_ref) throw new Error("safety_review_identity_invalid");
    await assertStoredSemanticDigest(facade, input.safety_review_ref, "safety_review", sha256DigestCanonicalJsonV1(artifact), "safety_review_identity_invalid");
    return clone(artifact);
  };
  return Object.freeze({
    async put(
      artifact: SafetyReviewPackageV1,
      callerCandidateBinding?: TrustedSafetyReviewCandidateBindingV1,
    ): Promise<string> {
      const ref = deriveCanonicalSafetyReviewRefV1(artifact);
      const trustedCandidateBinding = await resolveTrustedCandidatePackage(artifact, callerCandidateBinding?.candidate_package_ref);
      if (trustedCandidateBinding !== undefined && callerCandidateBinding !== undefined
        && canonicalizeJsonV1(trustedCandidateBinding) !== canonicalizeJsonV1(callerCandidateBinding)) {
        throw new Error("safety_review_trusted_candidate_package_unresolved");
      }
      const validatedRef = createInMemorySafetyReviewStore().put(artifact, trustedCandidateBinding);
      if (validatedRef !== ref) throw new Error("safety_review_identity_invalid");
      const write = await semanticFirstWrite({
        facade,
        artifactRef: ref,
        artifactKind: "safety_review",
        create: () => artifact,
        spec: (value) => ({
          artifactRef: ref,
          artifactKind: "safety_review",
          schemaVersion: value.schema_version,
          semanticDigest: sha256DigestCanonicalJsonV1(value),
          bindingDigest: bodyBindingDigest(artifact),
          value,
          outputSlot: "safety_review",
        }),
        matchesStored: (stored) => safeMatch(() => createInMemorySafetyReviewStore().put(stored, trustedCandidateBinding) === ref
          && canonicalizeSafetyReviewReplayV1(stored) === canonicalizeSafetyReviewReplayV1(artifact)),
      });
      if (write.status === "conflict") throw new Error("safety_review_ref_collision");
      return ref;
    },
    resolve,
    async resolveSourceSafetyReviewAttestationV1(input: {
      safety_review_ref: string;
      safety_feedback_ref: string;
      binding: PlannerRunBindingV1;
    }) {
      const artifact = await resolve(input);
      if (artifact === undefined) throw new Error("safety_review_ref_unresolved");
      if (artifact.source_safety_attestation.safety_feedback_ref !== input.safety_feedback_ref) throw new Error("safety_review_feedback_ref_mismatch");
      return clone(artifact.source_safety_attestation);
    },
  });
}

export function createPostgresFinalVerificationStore(
  facade: PostgresExactArtifactFacade,
  clock: () => string,
): FinalVerificationStoreV1 {
  return Object.freeze({
    async putIfAbsentFinalVerificationArtifactV1(input: FinalVerificationArtifactPutIfAbsentInputV1): Promise<FinalVerificationArtifactPutIfAbsentResultV1> {
      const identityProbe = buildFinalVerificationArtifact(input.draft);
      if (identityProbe.verification_id !== input.verification_id
        || identityProbe.final_verification_ref !== input.expected_ref
        || identityProbe.idempotency_fingerprint !== input.idempotency_fingerprint) throw new Error("final_verification_store_identity_invalid");
      const write = await semanticFirstWrite({
        facade,
        artifactRef: input.expected_ref,
        artifactKind: "final_verification",
        create: () => buildFinalVerificationArtifact(input.draft, clock()),
        spec: (artifact) => ({
          artifactRef: artifact.final_verification_ref,
          artifactKind: "final_verification",
          schemaVersion: artifact.schema_version,
          semanticDigest: artifact.final_verification_digest,
          bindingDigest: bodyBindingDigest(artifact),
          value: artifact,
          outputSlot: "final_verification",
        }),
        matchesStored: (stored) => safeMatch(() => {
          assertFinalVerificationCanonicalIdentity(stored);
          return stored.verification_id === input.verification_id
            && stored.final_verification_ref === input.expected_ref
            && stored.idempotency_fingerprint === input.idempotency_fingerprint
            && sameBody(finalVerificationArtifactSemanticDraftV1(stored), input.draft);
        }),
      });
      return { status: write.status };
    },
    async resolveFinalVerificationArtifactV1(ref: string): Promise<FinalVerificationArtifactV1> {
      const artifact = await facade.resolveExact<FinalVerificationArtifactV1>({ artifactRef: ref, artifactKind: "final_verification" });
      if (artifact === undefined) throw new Error("final_verification_store_record_missing");
      assertFinalVerificationCanonicalIdentity(artifact);
      if (artifact.final_verification_ref !== ref) throw new Error("final_verification_store_identity_invalid");
      await assertStoredSemanticDigest(facade, ref, "final_verification", artifact.final_verification_digest, "final_verification_store_identity_invalid");
      return clone(artifact);
    },
  });
}

export function createPostgresTerminalPackageStore(
  facade: PostgresExactArtifactFacade,
  clock: () => string,
): FinalVerifierPackageStoreV1 {
  return Object.freeze({
    async putIfAbsentFinalVerifierPackageV1(input: FinalVerifierPackagePutIfAbsentInputV1): Promise<FinalVerifierPackagePutIfAbsentResultV1> {
      if (input.package_id !== computeFinalVerifierPackageIdV1(input.draft)
        || input.expected_ref !== computeFinalVerifierPackageRefV1(input.draft)
        || input.idempotency_fingerprint !== computeFinalVerifierPackageIdempotencyFingerprintV1(input.draft)) {
        throw new Error("final_verifier_package_store_identity_invalid");
      }
      const write = await semanticFirstWrite({
        facade,
        artifactRef: input.expected_ref,
        artifactKind: "terminal_package",
        create: () => {
          const body = {
            ...input.draft,
            package_id: input.package_id,
            package_ref: input.expected_ref,
            idempotency_fingerprint: input.idempotency_fingerprint,
            generated_at: clock(),
          } as Omit<FinalVerifierClinicianFacingPackageV1, "package_digest">;
          return { ...body, package_digest: computeFinalVerifierPackageDigestV1(body) } as FinalVerifierClinicianFacingPackageV1;
        },
        spec: (artifact) => ({
          artifactRef: artifact.package_ref,
          artifactKind: "terminal_package",
          schemaVersion: artifact.schema_version,
          semanticDigest: artifact.package_digest,
          bindingDigest: sha256DigestCanonicalJsonV1({ source_final_verification_ref: artifact.source_final_verification_ref }),
          value: artifact,
          outputSlot: "terminal_package",
        }),
        matchesStored: (stored) => safeMatch(() => {
          assertTerminalPackageCanonicalIdentity(stored);
          return stored.package_id === input.package_id
            && stored.package_ref === input.expected_ref
            && stored.idempotency_fingerprint === input.idempotency_fingerprint
            && sameBody(finalVerifierPackageSemanticDraftV1(stored), input.draft);
        }),
      });
      return { status: write.status };
    },
    async resolveFinalVerifierPackageV1(ref: string): Promise<FinalVerifierClinicianFacingPackageV1> {
      const artifact = await facade.resolveExact<FinalVerifierClinicianFacingPackageV1>({ artifactRef: ref, artifactKind: "terminal_package" });
      if (artifact === undefined) throw new Error("final_verifier_package_store_record_missing");
      assertTerminalPackageCanonicalIdentity(artifact);
      if (artifact.package_ref !== ref) throw new Error("final_verifier_package_store_integrity_error");
      await assertStoredSemanticDigest(facade, ref, "terminal_package", artifact.package_digest, "final_verifier_package_store_integrity_error");
      return clone(artifact);
    },
  });
}

export interface PrivatePostgresFacadeGraph {
  readonly exact: PostgresExactArtifactFacade;
  readonly evidenceBundleStore: TrustedEvidenceBundleArtifactStoreV1;
  readonly plannerContextStore: Required<TrustedPlannerContextStore>;
  readonly candidatePackageStore: Required<TrustedCandidatePackageStore>;
  readonly revisionStore: Required<TrustedRevisionStore>;
  readonly safetyFeedbackStore: Required<TrustedSafetyFeedbackStore>;
  readonly safetyReviewStore: TrustedSafetyReviewStore;
  readonly finalVerificationStore: FinalVerificationStoreV1;
  readonly terminalPackageStore: FinalVerifierPackageStoreV1;
}

export function createPrivatePostgresFacadeGraph(input: {
  readonly repository: ArtifactRepositoryPort;
  readonly contextProvider: ArtifactPersistenceContextProvider;
  readonly clock: () => string;
}): PrivatePostgresFacadeGraph {
  const exact = new PostgresExactArtifactFacade(input.repository, input.contextProvider);
  return Object.freeze({
    exact,
    evidenceBundleStore: createPostgresEvidenceBundleStore(exact),
    plannerContextStore: createPostgresPlannerContextStore(exact),
    candidatePackageStore: createPostgresCandidatePackageStore(exact),
    revisionStore: createPostgresRevisionStore(exact),
    safetyFeedbackStore: createPostgresSafetyFeedbackStore(exact),
    safetyReviewStore: createPostgresSafetyReviewStore(exact),
    finalVerificationStore: createPostgresFinalVerificationStore(exact, input.clock),
    terminalPackageStore: createPostgresTerminalPackageStore(exact, input.clock),
  });
}
