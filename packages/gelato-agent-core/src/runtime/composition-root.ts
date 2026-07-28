import type { Pool } from "pg";
import {
  FINAL_VERIFIER_LINEAGE_ATTESTATION_SCHEMA_VERSION_V1,
  computeSourceSafetyAttestationDigestV1,
  sha256DigestCanonicalJsonV1,
  type CandidatePackageV1,
  type EvidenceBundleArtifactV1,
  type EvidenceBundleContainerV2,
  type FinalVerifierLineageResolverV1,
  type PlannerRunBindingV1,
  type ResolvedPlannerInputsV1,
  type TrustedSafetyContextResolverV1,
} from "@gelato/schemas";
import {
  classifyEventPolicy,
  createEvidenceTools,
  eventVisibleInMode,
  normalizePolicyMode,
  type CasePackStore,
  type CaseRecord,
  type CaseSummary,
  type ClinicalEvent,
  type EvidenceToolOptions,
  type KnowledgeContextRuntimeContextV1,
  type PolicyMode,
  type SemanticFeature,
} from "@gelato/pi-evidence";
import {
  createKnowledgeContextArtifactStoreV1,
  createKnowledgeContextResolverFactoryV1,
  type KnowledgeContextArtifactStoreV1,
  type KnowledgeContextResolverV1,
} from "@earendil-works/pi-agent-core/gelato";
import { createClinicalSemanticTools, type ClinicalSemanticToolOptions } from "@gelato/pi-semantic";
import { createKnowledgeWarehouseTools } from "@gelato/pi-knowledge-warehouse";
import { createInterventionPlannerTools, type InterventionPlannerToolOptions } from "@gelato/pi-intervention-planner";
import {
  createClinicalSafetyReviewTools,
  type ClinicalSafetyReviewToolOptions,
} from "@gelato/pi-clinical-safety-review";
import {
  createFinalVerifierTools,
  deriveResolvedEvidenceBundleV1,
  type CandidatePackageLineageResolverV1,
  type FinalVerifierAuditOptionsV1,
  type FinalVerifierCoreOptions,
  type FinalVerifierPackageBuilderOptionsV1,
  type TrustedSitePolicyAttestationResolverV1,
} from "@gelato/pi-final-verifier";
import {
  knowledgeContextKeyringV1,
  prepareKnowledgeContextArtifactV1,
  type KnowledgeHmacKeyRegistry,
  type PrepareKnowledgeContextArtifactInputV1,
  type PreparedKnowledgeContextArtifactV1,
} from "../adapters/knowledge-context-capability.js";
import { PostgresKnowledgeContextPersistenceV1 } from "../adapters/postgres-knowledge-context-persistence.js";
import { createPostgresPatientStateTools, PostgresPatientStateSnapshotHost } from "../adapters/patient-state-snapshot-host.js";
import {
  PACKAGE_NATIVE_STATUS_ADAPTERS,
  type StageResultAdapter,
} from "../adapters/tool-result-adapters.js";
import {
  PostgresExactArtifactFacade,
  createPrivatePostgresFacadeGraph,
  type ArtifactPersistenceContextProvider,
  type PrivatePostgresFacadeGraph,
} from "../adapters/package-store-facades.js";
import { PostgresArtifactRepository } from "./postgres/postgres-artifact-repository.js";
import { PostgresRunEventRepository } from "./postgres/postgres-run-event-repository.js";
import { PostgresRunLedger } from "./postgres/postgres-run-ledger.js";
import { SnapshotPersistenceContextController } from "./persistence-context.js";
import { assertLockedSnapshotClinicalIdentity } from "./clinical-artifact-identity.js";
import {
  createPostgresSafetyContextArtifactStoreV1,
  createSafetyContextHostFacadeV1,
  type SafetyContextArtifactStoreV1,
  type SafetyContextHostFacadeV1,
} from "./safety-context-facade.js";

export interface TrustedCanonicalClock {
  now(): string;
}

export interface TrustedCaseReleaseDescriptor {
  readonly releaseId: string;
  readonly caseReleaseDigest: string;
  readonly sourceFileDigests: Readonly<Record<string, string>>;
}

export type TrustedCasePackSource = CasePackStore & {
  /** Private host attestation hook. Implementations backed by files must
   * re-read and hash their allowlisted sources rather than trust cached rows. */
  assertCurrentRelease?(expected: TrustedCaseReleaseDescriptor): Promise<void>;
};

export interface TrustedCaseStoreFacade extends CasePackStore {
  readonly caseRelease: TrustedCaseReleaseDescriptor;
  assertBoundRelease(expectedReleaseDigest: string): void;
  assertCurrentRelease(expected: TrustedCaseReleaseDescriptor): Promise<void>;
}

export interface RuntimeTool {
  readonly name: string;
  readonly label?: string;
  readonly description?: string;
  readonly parameters?: unknown;
  readonly executionMode?: string;
  execute(...args: any[]): unknown;
}

export interface RuntimeToolRegistry {
  readonly names: readonly string[];
  readonly size: number;
  get(name: string): RuntimeTool | undefined;
  require(name: string): RuntimeTool;
  statusAdapter(name: string): StageResultAdapter;
}

export interface RuntimeExactArtifactStore<T> {
  readonly facade: PostgresExactArtifactFacade;
  put(input: {
    readonly ref: string;
    readonly value: T;
    readonly schemaVersion: string;
    readonly semanticDigest: string;
    readonly bindingDigest: string;
    readonly outputSlot: string;
  }): Promise<"created" | "replayed">;
  resolve(ref: string, expected?: { readonly semanticDigest?: string; readonly bindingDigest?: string }): Promise<T>;
}

export interface OncoLoopRuntimeBindings {
  readonly evidence: {
    readonly caseStore: TrustedCaseStoreFacade;
    readonly knowledgeContextStore: KnowledgeContextArtifactStoreV1;
    readonly knowledgeContextResolver: KnowledgeContextResolverV1;
    readonly evidenceBundleStore: PrivatePostgresFacadeGraph["evidenceBundleStore"];
  };
  readonly planner: {
    readonly evidenceBundleStore: PrivatePostgresFacadeGraph["evidenceBundleStore"];
    readonly lockedSnapshotStore: RuntimeExactArtifactStore<unknown>;
    readonly plannerContextStore: PrivatePostgresFacadeGraph["plannerContextStore"];
    readonly candidatePackageStore: PrivatePostgresFacadeGraph["candidatePackageStore"];
    readonly revisionStore: PrivatePostgresFacadeGraph["revisionStore"];
    readonly safetyFeedbackStore: PrivatePostgresFacadeGraph["safetyFeedbackStore"];
    readonly clock: TrustedCanonicalClock;
  };
  readonly safety: {
    readonly evidenceBundleStore: PrivatePostgresFacadeGraph["evidenceBundleStore"];
    readonly lockedSnapshotStore: RuntimeExactArtifactStore<unknown>;
    readonly candidatePackageStore: PrivatePostgresFacadeGraph["candidatePackageStore"];
    readonly safetyFeedbackStore: PrivatePostgresFacadeGraph["safetyFeedbackStore"];
    readonly safetyReviewStore: PrivatePostgresFacadeGraph["safetyReviewStore"];
    readonly safetyContextStore: SafetyContextArtifactStoreV1;
    readonly trustedSafetyContextResolver: TrustedSafetyContextResolverV1;
    readonly clock: TrustedCanonicalClock;
  };
  readonly finalVerifier: {
    readonly evidenceBundleStore: PrivatePostgresFacadeGraph["evidenceBundleStore"];
    readonly lockedSnapshotStore: RuntimeExactArtifactStore<unknown>;
    readonly candidatePackageStore: PrivatePostgresFacadeGraph["candidatePackageStore"];
    readonly safetyFeedbackStore: PrivatePostgresFacadeGraph["safetyFeedbackStore"];
    readonly safetyReviewStore: PrivatePostgresFacadeGraph["safetyReviewStore"];
    readonly finalVerificationStore: PrivatePostgresFacadeGraph["finalVerificationStore"];
    readonly terminalPackageStore: PrivatePostgresFacadeGraph["terminalPackageStore"];
    readonly clock: TrustedCanonicalClock;
  };
}

export interface OncoLoopRuntime {
  readonly pool: Pool;
  readonly clock: TrustedCanonicalClock;
  readonly caseRelease: TrustedCaseReleaseDescriptor;
  readonly caseStore: TrustedCaseStoreFacade;
  readonly knowledgeContextStore: KnowledgeContextArtifactStoreV1;
  readonly knowledgeContextResolver: KnowledgeContextResolverV1;
  readonly prepareKnowledgeContextArtifact: (input: Omit<PrepareKnowledgeContextArtifactInputV1, "keys">) => PreparedKnowledgeContextArtifactV1;
  readonly evidenceBundleStore: PrivatePostgresFacadeGraph["evidenceBundleStore"];
  readonly patientStateCheckpointStore: RuntimeExactArtifactStore<unknown>;
  readonly lockedSnapshotStore: RuntimeExactArtifactStore<unknown>;
  readonly plannerContextStore: PrivatePostgresFacadeGraph["plannerContextStore"];
  readonly candidatePackageStore: PrivatePostgresFacadeGraph["candidatePackageStore"];
  readonly revisionStore: PrivatePostgresFacadeGraph["revisionStore"];
  readonly safetyFeedbackStore: PrivatePostgresFacadeGraph["safetyFeedbackStore"];
  readonly safetyReviewStore: PrivatePostgresFacadeGraph["safetyReviewStore"];
  readonly safetyContextStore: SafetyContextArtifactStoreV1;
  readonly safetyContextFacade: SafetyContextHostFacadeV1;
  readonly finalVerificationStore: PrivatePostgresFacadeGraph["finalVerificationStore"];
  readonly terminalPackageStore: PrivatePostgresFacadeGraph["terminalPackageStore"];
  readonly artifactRepository: PostgresArtifactRepository;
  readonly runLedger: PostgresRunLedger;
  readonly auditRepository: PostgresRunEventRepository;
  readonly persistenceContextController?: SnapshotPersistenceContextController;
  readonly tools: RuntimeToolRegistry;
  readonly plannerResolverUnavailableTool: RuntimeTool;
  readonly bindings: OncoLoopRuntimeBindings;
}

export interface CreateOncoLoopRuntimeOptions {
  readonly pool: Pool;
  readonly clock: TrustedCanonicalClock;
  readonly caseRelease: TrustedCaseReleaseDescriptor;
  readonly caseStore: TrustedCasePackSource;
  readonly persistenceContext: ArtifactPersistenceContextProvider | SnapshotPersistenceContextController;
  readonly knowledgeKeys: KnowledgeHmacKeyRegistry;
  readonly knowledgeRuntimeContext: () => KnowledgeContextRuntimeContextV1 | Promise<KnowledgeContextRuntimeContextV1>;
  readonly semantic?: ClinicalSemanticToolOptions;
  readonly knowledge?: Parameters<typeof createKnowledgeWarehouseTools>[0];
  readonly evidence?: Omit<Extract<EvidenceToolOptions, { caseStore: unknown }>, "caseStore" | "source_authority" | "knowledgeContextResolver" | "knowledgeContextRuntimeContextProvider" | "evidenceBundleArtifactStore">;
  readonly planner?: Omit<InterventionPlannerToolOptions, "trustedPlannerInputResolver" | "trustedPlannerContextResolver" | "trustedPlannerContextStore" | "trustedCandidatePackageResolver" | "trustedCandidatePackageStore" | "trustedSafetyFeedbackResolver" | "trustedSafetyFeedbackStore" | "trustedRevisionStore" | "trustedRuntimeClock" | "expectedSafetyPolicyVersion">;
  readonly safety?: Omit<ClinicalSafetyReviewToolOptions, "trustedSafetyReviewInputResolver" | "trustedCandidatePackageResolver" | "trustedSafetyFeedbackStore" | "trustedSafetyFeedbackResolver" | "trustedSafetyReviewStore" | "trustedRuntimeClock" | "trustedSafetyContextResolver" | "regionalFeasibilityMode" | "safetyPolicyVersion">;
  readonly regionalFeasibility?: {
    readonly mode: "disabled" | "audit_only_v1" | "decisioning_v1";
  };
  readonly finalVerifier?: {
    readonly sitePolicy?: FinalVerifierCoreOptions["sitePolicy"];
    readonly sitePolicyAttestationResolver?: TrustedSitePolicyAttestationResolverV1;
    readonly audit?: FinalVerifierAuditOptionsV1;
  };
  readonly faultInjection?: Readonly<{
    plannerInputResolverUnavailable?: boolean;
  }>;
}

function trustedCaseStore(source: TrustedCasePackSource, release: TrustedCaseReleaseDescriptor): TrustedCaseStoreFacade {
  if (!release.releaseId || !/^(?:sha256:)?[0-9a-f]{64}$/.test(release.caseReleaseDigest)) throw new Error("trusted_case_release_invalid");
  if (Object.keys(release.sourceFileDigests).length === 0
    || Object.values(release.sourceFileDigests).some((digest) => !/^(?:sha256:)?[0-9a-f]{64}$/.test(digest))) {
    throw new Error("trusted_case_release_source_digests_invalid");
  }
  const retainedRelease = Object.freeze({
    releaseId: release.releaseId,
    caseReleaseDigest: release.caseReleaseDigest,
    sourceFileDigests: Object.freeze({ ...release.sourceFileDigests }),
  });
  return Object.freeze({
    caseRelease: retainedRelease,
    assertBoundRelease(expectedReleaseDigest: string): void {
      if (expectedReleaseDigest !== retainedRelease.caseReleaseDigest) throw new Error("trusted_case_release_binding_mismatch");
    },
    async assertCurrentRelease(expected: TrustedCaseReleaseDescriptor): Promise<void> {
      if (expected.releaseId !== retainedRelease.releaseId
        || expected.caseReleaseDigest !== retainedRelease.caseReleaseDigest
        || JSON.stringify(expected.sourceFileDigests) !== JSON.stringify(retainedRelease.sourceFileDigests)) {
        throw new Error("trusted_case_release_binding_mismatch");
      }
      await source.assertCurrentRelease?.(expected);
    },
    listCases: source.listCases.bind(source),
    loadCase: source.loadCase.bind(source),
    getTimeline: source.getTimeline.bind(source),
    getSemanticFeatures: source.getSemanticFeatures.bind(source),
  });
}

function exactStore<T>(
  facade: PostgresExactArtifactFacade,
  artifactKind: string,
  validate?: (value: T, expected: Readonly<{ artifactRef: string; semanticDigest?: string; schemaVersion?: string }>) => void,
): RuntimeExactArtifactStore<T> {
  return Object.freeze({
    facade,
    async put(input: {
      readonly ref: string;
      readonly value: T;
      readonly schemaVersion: string;
      readonly semanticDigest: string;
      readonly bindingDigest: string;
      readonly outputSlot: string;
    }) {
      validate?.(input.value, {
        artifactRef: input.ref,
        semanticDigest: input.semanticDigest,
        schemaVersion: input.schemaVersion,
      });
      const status = await facade.putExact({
        artifactRef: input.ref,
        artifactKind,
        schemaVersion: input.schemaVersion,
        semanticDigest: input.semanticDigest,
        bindingDigest: input.bindingDigest,
        value: input.value,
        outputSlot: input.outputSlot,
      });
      if (status === "conflict") throw new Error(`${artifactKind}_ref_collision`);
      return status;
    },
    async resolve(ref: string, expected: { readonly semanticDigest?: string; readonly bindingDigest?: string } = {}) {
      const value = await facade.resolveExact<T>({
        artifactRef: ref,
        artifactKind,
        semanticDigest: expected.semanticDigest,
        bindingDigest: expected.bindingDigest,
      });
      if (value === undefined) throw new Error(`${artifactKind}_ref_unresolved`);
      validate?.(value, { artifactRef: ref, semanticDigest: expected.semanticDigest });
      return structuredClone(value);
    },
  });
}

function runtimeStatusAdapter(name: string): StageResultAdapter {
  if (name.startsWith("semantic_")) return PACKAGE_NATIVE_STATUS_ADAPTERS.semantic;
  if (name.startsWith("pi_evidence.")) return PACKAGE_NATIVE_STATUS_ADAPTERS.evidence;
  if (name.startsWith("pi_knowledge_warehouse.")) return PACKAGE_NATIVE_STATUS_ADAPTERS.knowledge;
  if (name.startsWith("pi_patient_state.")) return PACKAGE_NATIVE_STATUS_ADAPTERS.patientState;
  if (name.startsWith("pi_intervention_planner.")) return PACKAGE_NATIVE_STATUS_ADAPTERS.planner;
  if (name.startsWith("pi_clinical_safety_review.")) return PACKAGE_NATIVE_STATUS_ADAPTERS.safety;
  if (name.startsWith("pi_final_verifier.")) return PACKAGE_NATIVE_STATUS_ADAPTERS.finalVerifier;
  throw new Error(`runtime_tool_status_adapter_missing:${name}`);
}

function runtimeToolRegistry(
  tools: readonly RuntimeTool[],
  statusAdapterFor: (name: string) => StageResultAdapter,
): RuntimeToolRegistry {
  const byName = new Map<string, RuntimeTool>();
  for (const tool of tools) {
    if (!tool.name || byName.has(tool.name)) throw new Error(`runtime_tool_name_not_unique:${tool.name}`);
    statusAdapterFor(tool.name);
    byName.set(tool.name, tool);
  }
  const names = Object.freeze([...byName.keys()].sort());
  return Object.freeze({
    names,
    size: names.length,
    get: (name: string) => byName.get(name),
    require(name: string): RuntimeTool {
      const tool = byName.get(name);
      if (tool === undefined) throw new Error(`runtime_tool_missing:${name}`);
      return tool;
    },
    statusAdapter: statusAdapterFor,
  });
}

export function createRuntimeToolRegistry(tools: readonly RuntimeTool[]): RuntimeToolRegistry {
  return runtimeToolRegistry(tools, runtimeStatusAdapter);
}

function privateRuntimeStatusAdapter(name: string): StageResultAdapter {
  if (name === "host.prepare_knowledge_context") return PACKAGE_NATIVE_STATUS_ADAPTERS.knowledge;
  if (name === "host.persist_and_evaluate") return PACKAGE_NATIVE_STATUS_ADAPTERS.evidence;
  return runtimeStatusAdapter(name);
}

async function resolveCandidate(
  ref: string,
  binding: PlannerRunBindingV1,
  facades: PrivatePostgresFacadeGraph,
): Promise<CandidatePackageV1> {
  if (ref.startsWith("candidate_package/") && ref.length > "candidate_package/".length) {
    return facades.candidatePackageStore.resolve({ candidate_package_ref: ref, binding });
  }
  if (ref.startsWith("revision_package/") && ref.length > "revision_package/".length) {
    return facades.revisionStore.resolve({ candidate_package_ref: ref, binding });
  }
  throw new Error("candidate_package_ref_namespace_invalid");
}

/** The sole production constructor for the private trusted runtime graph. */
export function createOncoLoopRuntime(options: CreateOncoLoopRuntimeOptions): OncoLoopRuntime {
  const requestedRegionalProfile = options.regionalFeasibility;
  if (requestedRegionalProfile !== undefined
    && (Object.keys(requestedRegionalProfile).length !== 1
      || !["disabled", "audit_only_v1", "decisioning_v1"].includes(requestedRegionalProfile.mode))) {
    throw new Error("regional_feasibility_profile_invalid");
  }
  const regionalFeasibilityMode = requestedRegionalProfile?.mode ?? "disabled";
  const artifactRepository = new PostgresArtifactRepository(options.pool);
  const runLedger = new PostgresRunLedger(options.pool, artifactRepository);
  const auditRepository = new PostgresRunEventRepository(runLedger);
  const packageClock = (): string => options.clock.now();
  const persistenceContextController = options.persistenceContext instanceof SnapshotPersistenceContextController
    ? options.persistenceContext
    : undefined;
  const facades = createPrivatePostgresFacadeGraph({
    repository: artifactRepository,
    contextProvider: persistenceContextController?.current ?? options.persistenceContext as ArtifactPersistenceContextProvider,
    clock: packageClock,
  });
  const safetyContextStore = createPostgresSafetyContextArtifactStoreV1(facades.exact);
  const safetyContextFacade = createSafetyContextHostFacadeV1({ store: safetyContextStore, clock: options.clock });
  const retainedCaseRelease = Object.freeze({
    releaseId: options.caseRelease.releaseId,
    caseReleaseDigest: options.caseRelease.caseReleaseDigest,
    sourceFileDigests: Object.freeze({ ...options.caseRelease.sourceFileDigests }),
  });
  const caseStore = trustedCaseStore(options.caseStore, retainedCaseRelease);
  const patientStateCheckpointStore = exactStore<unknown>(facades.exact, "patient_state_checkpoint");
  const lockedSnapshotStore = exactStore<unknown>(facades.exact, "locked_snapshot", assertLockedSnapshotClinicalIdentity);
  const knowledgeContextPersistence = new PostgresKnowledgeContextPersistenceV1(options.pool);
  const knowledgeContextStore = createKnowledgeContextArtifactStoreV1({
    ...knowledgeContextKeyringV1(options.knowledgeKeys),
    persistence: knowledgeContextPersistence,
    now: () => options.clock.now() as any,
  });
  const knowledgeContextResolver = createKnowledgeContextResolverFactoryV1({
    artifactStore: knowledgeContextStore,
    runtimeContextProvider: options.knowledgeRuntimeContext,
  });
  const prepareKnowledgeContextArtifact = (input: Omit<PrepareKnowledgeContextArtifactInputV1, "keys">): PreparedKnowledgeContextArtifactV1 =>
    prepareKnowledgeContextArtifactV1({ ...input, keys: options.knowledgeKeys });

  const evidenceArtifact = async (ref: string): Promise<EvidenceBundleArtifactV1<EvidenceBundleContainerV2>> => {
    const artifact = await facades.evidenceBundleStore.resolve(ref as any);
    if (artifact === undefined) throw new Error("evidence_bundle_ref_unresolved");
    return artifact;
  };
  const plannerInputResolver = async (input: {
    locked_snapshot_ref: string;
    evidence_bundle_ref: string;
    binding: PlannerRunBindingV1;
  }): Promise<ResolvedPlannerInputsV1> => {
    const snapshot = await lockedSnapshotStore.resolve(input.locked_snapshot_ref, {
      semanticDigest: input.binding.snapshot_digest,
    });
    const snapshotRecord = snapshot as Record<string, unknown>;
    if (snapshotRecord.locked !== true || snapshotRecord.patient_id !== input.binding.patient_id
      || snapshotRecord.snapshot_id !== input.binding.snapshot_id || snapshotRecord.snapshot_digest !== input.binding.snapshot_digest) {
      throw new Error("locked_snapshot_binding_mismatch");
    }
    const artifact = await evidenceArtifact(input.evidence_bundle_ref);
    if (artifact.evidence_bundle_id !== input.binding.evidence_bundle_id
      || artifact.evidence_bundle_digest !== input.binding.evidence_bundle_digest) throw new Error("evidence_bundle_binding_mismatch");
    return {
      binding: structuredClone(input.binding),
      locked_snapshot: snapshot,
      evidence_bundle: structuredClone(artifact),
      resolver_attestation: {
        snapshot_ref: input.locked_snapshot_ref,
        evidence_bundle_ref: input.evidence_bundle_ref,
        snapshot_digest: input.binding.snapshot_digest,
        evidence_bundle_digest: input.binding.evidence_bundle_digest,
        resolved_by: "trusted_host",
      },
    };
  };
  const finalEvidenceResolver: FinalVerifierCoreOptions["evidenceBundleResolver"] = {
    async resolveEvidenceBundleV1(input) {
      const artifact = await evidenceArtifact(input.evidence_bundle_ref);
      if (artifact.evidence_bundle_id !== input.expected_evidence_bundle_id
        || artifact.evidence_bundle_digest !== input.expected_evidence_bundle_digest) throw new Error("evidence_bundle_identity_mismatch");
      return deriveResolvedEvidenceBundleV1({
        binding: input.binding,
        artifact,
        requested_evidence_bundle_ref: input.evidence_bundle_ref,
        resolved_at: options.clock.now(),
        resolver_id: "agent_core_postgres_evidence_resolver.v1",
      });
    },
  };
  const finalLockedResolver: FinalVerifierCoreOptions["lockedSnapshotResolver"] = {
    async resolveLockedSnapshotV1(input) {
      const snapshot = await lockedSnapshotStore.resolve(input.locked_snapshot_ref, {
        semanticDigest: input.binding.snapshot_digest,
      }) as Record<string, unknown>;
      if (snapshot.locked !== true || snapshot.patient_id !== input.binding.patient_id
        || snapshot.snapshot_id !== input.binding.snapshot_id || snapshot.snapshot_digest !== input.binding.snapshot_digest) {
        throw new Error("locked_snapshot_binding_mismatch");
      }
      return { snapshot, snapshot_id: input.binding.snapshot_id, snapshot_digest: input.binding.snapshot_digest };
    },
  };
  const lineageResolver: FinalVerifierLineageResolverV1 = {
    async resolveFinalVerifierLineageV1(input) {
      const current = await resolveCandidate(input.candidate_package_ref, input.binding, facades);
      if (current.package_digest !== input.expected_current_candidate_package_digest) throw new Error("candidate_package_digest_mismatch");
      const sourceAttestation = await facades.safetyReviewStore.resolveSourceSafetyReviewAttestationV1({
        safety_review_ref: input.safety_review_ref,
        safety_feedback_ref: input.safety_feedback_ref,
        binding: input.binding,
      });
      const sourceRef = `candidate_package/${sourceAttestation.source_candidate_package_id}`;
      const source = await resolveCandidate(sourceRef, input.binding, facades);
      if (source.package_digest !== sourceAttestation.source_candidate_package_digest) throw new Error("source_candidate_package_digest_mismatch");
      return {
        current_package: current,
        source_package: source,
        source_safety_attestation: sourceAttestation,
        lineage_attestation: {
          schema_version: FINAL_VERIFIER_LINEAGE_ATTESTATION_SCHEMA_VERSION_V1,
          binding_digest: sha256DigestCanonicalJsonV1(input.binding),
          requested_candidate_package_ref: input.candidate_package_ref,
          expected_current_candidate_package_digest: input.expected_current_candidate_package_digest,
          resolved_current_candidate_package_id: current.candidate_package_id,
          resolved_current_candidate_package_digest: current.package_digest,
          source_safety_review_ref: input.safety_review_ref,
          source_safety_review_id: sourceAttestation.safety_review_id,
          source_safety_feedback_ref: input.safety_feedback_ref,
          source_safety_attestation_digest: computeSourceSafetyAttestationDigestV1(sourceAttestation),
          source_safety_policy_version: sourceAttestation.safety_policy_version,
          source_candidate_package_id: sourceAttestation.source_candidate_package_id,
          source_candidate_package_digest: sourceAttestation.source_candidate_package_digest,
          resolver_attestation: {
            resolved_by: "trusted_host",
            resolver_id: "agent_core_postgres_lineage_resolver.v1",
            requested_candidate_package_ref: input.candidate_package_ref,
            requested_safety_review_ref: input.safety_review_ref,
            resolved_at: options.clock.now(),
          },
        },
      };
    },
  };
  const candidatePackageLineageResolver: CandidatePackageLineageResolverV1 = {
    async resolveCandidatePackageLineageV1(input) {
      const candidate = await facades.exact.resolveExact<CandidatePackageV1>({
        artifactRef: input.candidate_package_ref,
        artifactKind: input.candidate_package_ref.startsWith("revision_package/") ? "candidate_revision" : "candidate_package",
      });
      const packageValue = candidate && "candidate_package" in (candidate as any)
        ? (candidate as any).candidate_package as CandidatePackageV1
        : candidate;
      if (packageValue === undefined || packageValue.package_digest !== input.expected_candidate_package_digest) throw new Error("candidate_package_lineage_unresolved");
      return {
        package: structuredClone(packageValue),
        lineage: {
          candidate_package_id: packageValue.candidate_package_id,
          candidate_package_digest: packageValue.package_digest,
          resolver_attestation: { resolved_by: "trusted_host", resolver_id: "agent_core_postgres_candidate_lineage.v1" },
        },
      };
    },
  };

  const semanticTools = createClinicalSemanticTools(options.semantic);
  const evidenceTools = createEvidenceTools({
    ...options.evidence,
    caseStore,
    source_authority: "ehr_authoritative",
    knowledgeContextResolver,
    knowledgeContextRuntimeContextProvider: options.knowledgeRuntimeContext,
    evidenceBundleArtifactStore: facades.evidenceBundleStore,
  });
  const knowledgeTools = createKnowledgeWarehouseTools(options.knowledge);
  const patientTools = createPostgresPatientStateTools(new PostgresPatientStateSnapshotHost(options.pool, facades.exact));
  const runtimeSafetyPolicyVersion = regionalFeasibilityMode === "decisioning_v1"
    ? "safety_policy.v2" as const
    : "safety_policy.v1" as const;
  const {
    expectedSafetyPolicyVersion: _callerExpectedSafetyPolicyVersion,
    ...callerPlannerOptions
  } = (options.planner ?? {}) as InterventionPlannerToolOptions;
  const plannerResolverUnavailableTool = createInterventionPlannerTools()
    .find((tool) => tool.name === "pi_intervention_planner.build_context");
  if (plannerResolverUnavailableTool === undefined) throw new Error("planner_resolver_unavailable_tool_missing");
  const plannerTools = createInterventionPlannerTools({
    ...callerPlannerOptions,
    ...(options.faultInjection?.plannerInputResolverUnavailable ? {} : { trustedPlannerInputResolver: plannerInputResolver }),
    trustedPlannerContextStore: facades.plannerContextStore,
    trustedCandidatePackageStore: facades.candidatePackageStore,
    trustedSafetyFeedbackStore: facades.safetyFeedbackStore,
    trustedRevisionStore: facades.revisionStore,
    trustedRuntimeClock: packageClock,
    expectedSafetyPolicyVersion: runtimeSafetyPolicyVersion,
  });
  const {
    trustedSafetyContextResolver: _callerSafetyContextResolver,
    regionalFeasibilityMode: _callerRegionalMode,
    safetyPolicyVersion: _callerSafetyPolicyVersion,
    ...callerSafetyOptions
  } = (options.safety ?? {}) as ClinicalSafetyReviewToolOptions & Record<string, unknown>;
  const safetyTools = createClinicalSafetyReviewTools({
    ...callerSafetyOptions,
    trustedSafetyReviewInputResolver: async (input) => {
      const resolved = await plannerInputResolver(input);
      return { locked_snapshot: resolved.locked_snapshot, evidence_bundle: resolved.evidence_bundle };
    },
    trustedCandidatePackageResolver: (input) => resolveCandidate(input.candidate_package_ref, input.binding, facades),
    trustedSafetyFeedbackStore: facades.safetyFeedbackStore,
    trustedSafetyFeedbackResolver: facades.safetyFeedbackStore.resolve,
    trustedSafetyReviewStore: facades.safetyReviewStore,
    trustedRuntimeClock: packageClock,
    safetyPolicyVersion: runtimeSafetyPolicyVersion,
    regionalFeasibilityMode,
    trustedSafetyContextResolver: safetyContextFacade.resolver,
  });
  const finalVerifierTools = createFinalVerifierTools({
    trustedResolvers: {
      finalVerifierLineageResolver: lineageResolver,
      lockedSnapshotResolver: finalLockedResolver,
      evidenceBundleResolver: finalEvidenceResolver,
      safetyFeedbackResolver: facades.safetyFeedbackStore.resolve,
      finalVerificationStore: facades.finalVerificationStore,
      sitePolicy: options.finalVerifier?.sitePolicy,
      sitePolicyAttestationResolver: options.finalVerifier?.sitePolicyAttestationResolver,
      audit: options.finalVerifier?.audit,
    },
    trustedPackageBuilder: {
      finalVerificationStore: facades.finalVerificationStore,
      candidatePackageLineageResolver,
      packageStore: facades.terminalPackageStore,
      audit: options.finalVerifier?.audit,
    },
  });
  const productionTools = [
    ...semanticTools,
    ...evidenceTools,
    ...knowledgeTools,
    ...patientTools,
    ...plannerTools,
    ...safetyTools,
    ...finalVerifierTools,
  ] as RuntimeTool[];
  const tools = runtimeToolRegistry(productionTools, privateRuntimeStatusAdapter);
  const bindings: OncoLoopRuntimeBindings = Object.freeze({
    evidence: Object.freeze({ caseStore, knowledgeContextStore, knowledgeContextResolver, evidenceBundleStore: facades.evidenceBundleStore }),
    planner: Object.freeze({
      evidenceBundleStore: facades.evidenceBundleStore,
      lockedSnapshotStore,
      plannerContextStore: facades.plannerContextStore,
      candidatePackageStore: facades.candidatePackageStore,
      revisionStore: facades.revisionStore,
      safetyFeedbackStore: facades.safetyFeedbackStore,
      clock: options.clock,
    }),
    safety: Object.freeze({
      evidenceBundleStore: facades.evidenceBundleStore,
      lockedSnapshotStore,
      candidatePackageStore: facades.candidatePackageStore,
      safetyFeedbackStore: facades.safetyFeedbackStore,
      safetyReviewStore: facades.safetyReviewStore,
      safetyContextStore,
      trustedSafetyContextResolver: safetyContextFacade.resolver,
      clock: options.clock,
    }),
    finalVerifier: Object.freeze({
      evidenceBundleStore: facades.evidenceBundleStore,
      lockedSnapshotStore,
      candidatePackageStore: facades.candidatePackageStore,
      safetyFeedbackStore: facades.safetyFeedbackStore,
      safetyReviewStore: facades.safetyReviewStore,
      finalVerificationStore: facades.finalVerificationStore,
      terminalPackageStore: facades.terminalPackageStore,
      clock: options.clock,
    }),
  });
  return Object.freeze({
    pool: options.pool,
    clock: options.clock,
    caseRelease: caseStore.caseRelease,
    caseStore,
    knowledgeContextStore,
    knowledgeContextResolver,
    prepareKnowledgeContextArtifact,
    evidenceBundleStore: facades.evidenceBundleStore,
    patientStateCheckpointStore,
    lockedSnapshotStore,
    plannerContextStore: facades.plannerContextStore,
    candidatePackageStore: facades.candidatePackageStore,
    revisionStore: facades.revisionStore,
    safetyFeedbackStore: facades.safetyFeedbackStore,
    safetyReviewStore: facades.safetyReviewStore,
    safetyContextStore,
    safetyContextFacade,
    finalVerificationStore: facades.finalVerificationStore,
    terminalPackageStore: facades.terminalPackageStore,
    artifactRepository,
    runLedger,
    auditRepository,
    persistenceContextController,
    tools,
    plannerResolverUnavailableTool,
    bindings,
  });
}
