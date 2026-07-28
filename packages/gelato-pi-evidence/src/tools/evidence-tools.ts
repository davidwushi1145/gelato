import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  canonicalizeJsonV1,
  computeKnowledgeContextItemDigestV1,
  validateEvidenceBundleContainerV2,
  validateTrustedEvidenceBundleArtifactV1,
  type EvidenceBundleArtifactV1,
  type EvidenceBundleContainerV2,
  type StrictEvidenceBundleInputV1,
} from "@gelato/schemas";
import {
  AuditEvidencePolicyParams,
  BuildEvidenceBundleParams,
  GetCaseTimelineParams,
  GetSemanticFeaturesParams,
  ListCasesParams,
  LoadCaseParams,
  PrepareKnowledgeIngestParams,
  SearchCaseEventsParams,
  SearchKnowledgeEvidenceParams,
  UpsertKnowledgeCollectionParams,
} from "../schemas.ts";
import { caseReleaseContract, FixtureCasePackStore, type CasePackStore } from "../stores/case-pack-store.ts";
import { FixtureKnowledgeStore, type KnowledgeStore } from "../stores/knowledge-store.ts";
import { EVIDENCE_PACKAGE_NAME, EVIDENCE_POLICY_ID, type ClinicalEvent, type EvidenceExclusionItem, type EvidenceItem, type EvidencePolicySummary, type EvidenceToolDetails, type EvidenceToolResult, type EvidenceToolStatus, type KnowledgeChunk, type PolicyMode } from "../types.ts";
import { classifyEventPolicy, eventVisibleInMode, normalizePolicyMode } from "../policy/rules.ts";
import { assertEvidenceBundleValid, assertNoDeniedArguments, assertUpsertAllowed, validateEvidenceItem } from "../policy/validators.ts";
import { finalizeDetails, makeSafeText } from "../redaction.ts";
import { searchCaseEvents as runCaseSearch } from "../retrieval/case-search.ts";
import { buildBundle } from "../retrieval/bundle.ts";
import { createTrustedEvidenceBundleArtifactV1 } from "../artifacts/evidence-bundle-artifact.ts";
import type { TrustedEvidenceBundleArtifactStoreV1 } from "../stores/in-memory-evidence-bundle-artifact-store.ts";
import { isKnowledgeContextRef } from "../contracts/knowledge-context-ref.ts";
import { computeEffectiveEvidencePolicy, evaluateLegacyKnowledgePolicy, type EvidenceStagePolicy, type RuntimeEvidenceProfile } from "../policy/stage-policy.ts";
import {
  convertKnowledgeContextArtifactToEvidence,
  mapResolverRejectCodeToEvidenceCode,
  type KnowledgeContextRuntimeContextProviderForEvidenceV1,
  type KnowledgeContextRuntimeContextV1,
  type TrustedKnowledgeContextResolverV1,
} from "../artifacts/knowledge-context-consumer.ts";

interface EvidenceToolBaseOptions {
  knowledgeStore?: KnowledgeStore;
  stagePolicy?: EvidenceStagePolicy;
  runtimeProfile?: RuntimeEvidenceProfile;
  /**
   * Trusted, host-injected governed context resolver. This is intentionally not
   * a tool argument: the model can only pass an opaque knowledge_context_ref.
   */
  knowledgeContextResolver?: TrustedKnowledgeContextResolverV1;
  /** Trusted pi-agent/orchestrator runtime context for scoped artifact resolution. */
  knowledgeContextRuntimeContext?: KnowledgeContextRuntimeContextV1;
  /** Trusted pi-agent/orchestrator runtime context provider for scoped artifact resolution. */
  knowledgeContextRuntimeContextProvider?: KnowledgeContextRuntimeContextProviderForEvidenceV1;
  /** Trusted host-injected atomic store for full canonical evidence artifacts. */
  evidenceBundleArtifactStore?: TrustedEvidenceBundleArtifactStoreV1;
}

export type EvidenceToolOptions =
  | (EvidenceToolBaseOptions & {
      caseStore?: undefined;
      source_authority?: never;
    })
  | (EvidenceToolBaseOptions & {
      caseStore: CasePackStore;
      source_authority: "ehr_authoritative";
    });

type AnyArgs = Record<string, any>;

function asArgs(args: unknown): AnyArgs {
  return (args ?? {}) as AnyArgs;
}

function makeResult(
  toolName: string,
  status: EvidenceToolStatus,
  text: string,
  details: Partial<EvidenceToolDetails> = {},
  policyTags: string[] = ["evidence-only", "fail-closed"],
): EvidenceToolResult {
  const safeText = makeSafeText(text);
  return {
    content: [{ type: "text", text: safeText }],
    details: finalizeDetails({
      ...details,
      policyId: EVIDENCE_POLICY_ID,
      packageName: EVIDENCE_PACKAGE_NAME,
      toolName,
      status,
      policyTags,
    }, safeText),
  };
}

function eventToSafeDetails(event: ClinicalEvent) {
  const policy = classifyEventPolicy(event);
  return {
    event_ref: event.event_ref,
    event_index: event.event_index,
    relative_time: event.relative_time,
    domain: event.domain,
    domain_decision: event.domain_decision,
    payload_summary: event.payload_summary,
    audit_note: event.audit_note ?? null,
    policy_status: policy.policy_status,
    model_facing_semantics: event.model_facing_semantics,
    citation: `case:${event.case_id}/${event.event_ref}`,
  };
}

function knowledgeChunkToItem(chunk: KnowledgeChunk): EvidenceItem {
  return {
    source_type: "knowledge_chunk",
    doc_id: chunk.doc_id,
    chunk_id: chunk.chunk_id,
    text: chunk.text,
    score: chunk.retrieval_score ?? null,
    policy_status: "model_facing",
    citation: chunk.citation,
    metadata: {
      collection_id: chunk.collection_id,
      source: chunk.source,
      version: chunk.version,
      doc_type: chunk.doc_type,
      section_path: chunk.section_path,
      heading: chunk.heading,
      page: chunk.page,
      table_id: chunk.table_id,
    },
  };
}

function knowledgeChunkToStrictItem(chunk: KnowledgeChunk): StrictEvidenceBundleInputV1 {
  const body = {
    entry_id: chunk.chunk_id,
    source_id: chunk.doc_id,
    source_type: "document" as const,
    trust_tier: "curated" as const,
    freshness: {
      freshness_sla: "P36500D",
      as_of: chunk.metadata.accessed_at ?? chunk.metadata.published_at ?? "1970-01-01T00:00:00Z",
      storage_mode: "stored_snapshot" as const,
    },
    privacy_class: "public" as const,
    evidence_role: "can_drive_recommendation" as const,
    representation: "document_rag" as const,
    region: "global" as const,
    validity: "active" as const,
    citation: { kind: "document_chunk" as const, namespace: "document_rag" as const, doc_id: chunk.doc_id, chunk_id: chunk.chunk_id },
    content: chunk.text,
    governance: {
      blocked: false,
      visibility: "model_safe" as const,
      verification_status: "not_applicable" as const,
      retraction_status: "not_applicable" as const,
      allowed_uses: ["context_reference", "candidate_generation", "recommendation_support", "audit"],
      policy_status: "allowed" as const,
      policy_codes: ["governance_checked"],
    },
  };
  return { ...body, item_digest: computeKnowledgeContextItemDigestV1(body) } as StrictEvidenceBundleInputV1;
}

function validPutStatus(value: unknown): value is { status: "created" | "replayed" | "conflict" } {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.keys(value).length === 1
    && ["created", "replayed", "conflict"].includes((value as { status?: string }).status ?? "");
}

async function persistAndVerifyEvidenceArtifact(
  store: TrustedEvidenceBundleArtifactStoreV1,
  expected: EvidenceBundleArtifactV1<EvidenceBundleContainerV2>,
): Promise<{ ok: true; artifact: EvidenceBundleArtifactV1<EvidenceBundleContainerV2> } | { ok: false; code: string; status: "blocked" | "unavailable" | "failed" }> {
  let putResult: unknown;
  try {
    putResult = await store.putIfAbsent(expected);
  } catch {
    return { ok: false, code: "EVIDENCE_BUNDLE_STORE_WRITE_FAILED", status: "unavailable" };
  }
  if (!validPutStatus(putResult)) return { ok: false, code: "EVIDENCE_BUNDLE_STORE_PROTOCOL_INVALID", status: "blocked" };
  if (putResult.status === "conflict") return { ok: false, code: "EVIDENCE_BUNDLE_STORE_CONFLICT", status: "blocked" };
  let resolved: EvidenceBundleArtifactV1<EvidenceBundleContainerV2> | undefined;
  try {
    resolved = await store.resolve(expected.evidence_bundle_ref);
  } catch {
    return { ok: false, code: "EVIDENCE_BUNDLE_STORE_READ_FAILED", status: "unavailable" };
  }
  if (!resolved) return { ok: false, code: "EVIDENCE_BUNDLE_STORE_READBACK_MISSING", status: "unavailable" };
  const outerValidation = validateTrustedEvidenceBundleArtifactV1<EvidenceBundleContainerV2>(resolved, { inputBoundary: "trusted_host_closure" });
  const containerValidation = validateEvidenceBundleContainerV2(resolved.bundle);
  if (!outerValidation.ok || !containerValidation.ok) return { ok: false, code: "EVIDENCE_BUNDLE_STORE_READBACK_INVALID", status: "blocked" };
  if (resolved.evidence_bundle_ref !== expected.evidence_bundle_ref
    || resolved.evidence_bundle_id !== expected.evidence_bundle_id
    || resolved.evidence_bundle_digest !== expected.evidence_bundle_digest
    || canonicalizeJsonV1(resolved.digest_domain) !== canonicalizeJsonV1(expected.digest_domain)
    || canonicalizeJsonV1(resolved) !== canonicalizeJsonV1(expected)) {
    return { ok: false, code: "EVIDENCE_BUNDLE_STORE_READBACK_MISMATCH", status: "blocked" };
  }
  return { ok: true, artifact: resolved };
}

function ensureBundleSource(args: AnyArgs): void {
  if (!args.case_id && typeof args.knowledge_context_ref !== "string" && (!Array.isArray(args.knowledge_collection_ids) || args.knowledge_collection_ids.length === 0)) {
    throw new Error("build_evidence_bundle requires case_id, knowledge_context_ref, or knowledge_collection_ids");
  }
}

function statusForKnowledgeContextCode(code: string): Extract<EvidenceToolStatus, "blocked" | "failed" | "unavailable"> {
  if (code === "KNOWLEDGE_CONTEXT_UNAVAILABLE") return "unavailable";
  if (code === "KNOWLEDGE_CONTEXT_INTERNAL_ERROR") return "failed";
  return "blocked";
}

function textForKnowledgeContextCode(code: string): string {
  if (code === "KNOWLEDGE_CONTEXT_UNAVAILABLE") return "unavailable: governed knowledge context unavailable";
  if (code === "KNOWLEDGE_CONTEXT_INCOMPATIBLE") return "blocked: governed knowledge context incompatible";
  if (code === "KNOWLEDGE_CONTEXT_INTERNAL_ERROR") return "failed: governed knowledge context internal error";
  if (code === "KNOWLEDGE_CONTEXT_EMPTY") return "blocked: governed knowledge context empty";
  if (code === "INVALID_KNOWLEDGE_CONTEXT_REF") return "blocked: governed knowledge context unavailable";
  return "blocked: governed knowledge context rejected";
}

function reasonForKnowledgeContextCode(code: string): string {
  if (code === "KNOWLEDGE_CONTEXT_UNAVAILABLE") return "trusted knowledge context resolver is not configured or unavailable";
  if (code === "KNOWLEDGE_CONTEXT_REQUIRED") return "effective evidence policy requires a governed knowledge_context_ref";
  if (code === "KNOWLEDGE_CONTEXT_INCOMPATIBLE") return "knowledge context artifact is incompatible with the supported contract";
  if (code === "KNOWLEDGE_CONTEXT_INTERNAL_ERROR") return "knowledge context resolver failed internally";
  if (code === "KNOWLEDGE_CONTEXT_EMPTY") return "knowledge_context_ref resolved but produced no model-facing knowledge items";
  if (code === "INVALID_KNOWLEDGE_CONTEXT_REF") return "knowledge_context_ref failed fixed format validation";
  return "knowledge context artifact was rejected by fail-closed governance";
}

function policyRequiresGovernedContext(effectivePolicy: ReturnType<typeof computeEffectiveEvidencePolicy>): boolean {
  return effectivePolicy.requireKnowledgeContext || effectivePolicy.requireUsableKnowledge || effectivePolicy.requireStrictKnowledgeContext;
}

function policyRequiresUsableGovernedContext(effectivePolicy: ReturnType<typeof computeEffectiveEvidencePolicy>): boolean {
  return effectivePolicy.requireUsableKnowledge || effectivePolicy.requireStrictKnowledgeContext;
}

export function createEvidenceTools(options: EvidenceToolOptions = {}): AgentTool<any, EvidenceToolDetails>[] {
  const rawCaseStore = options.caseStore;
  const rawSourceAuthority = options.source_authority;
  let sourceBinding: { caseStore: CasePackStore; source_authority: "ehr_authoritative" };
  if (rawCaseStore === undefined) {
    if (rawSourceAuthority !== undefined) {
      throw new Error("case_event_source_authority_unsupported");
    }
    sourceBinding = { caseStore: new FixtureCasePackStore(), source_authority: "ehr_authoritative" };
  } else {
    if (rawSourceAuthority === undefined) {
      throw new Error("case_event_source_authority_required");
    }
    if (rawSourceAuthority !== "ehr_authoritative") {
      throw new Error("case_event_source_authority_unsupported");
    }
    sourceBinding = { caseStore: rawCaseStore, source_authority: rawSourceAuthority };
  }
  const caseStore = sourceBinding.caseStore;
  const knowledgeStore = options.knowledgeStore ?? new FixtureKnowledgeStore();
  const stagePolicy = options.stagePolicy ?? {};
  const runtimeProfile = options.runtimeProfile ?? {};
  const knowledgeContextResolver = options.knowledgeContextResolver;
  const knowledgeContextRuntimeContextProvider = options.knowledgeContextRuntimeContextProvider;
  const evidenceBundleArtifactStore = options.evidenceBundleArtifactStore;

  const listCases: AgentTool<any, EvidenceToolDetails> = {
    name: "pi_evidence.list_cases",
    label: "List evidence cases",
    description: "List agent-visible cases and safe pack-level release contract metadata without raw identifiers or oracle fields.",
    parameters: ListCasesParams,
    executionMode: "parallel",
    execute: async (_id, argsUnknown) => {
      const args = asArgs(argsUnknown);
      assertNoDeniedArguments(args);
      const cases = await caseStore.listCases({ limit: args.limit });
      return makeResult("pi_evidence.list_cases", "passed", `Listed ${cases.length} agent-visible case(s).`, {
        pack_id: args.pack_id ?? "synthetic_case_pack_v1",
        case_count: cases.length,
        cases,
        contract: caseReleaseContract(),
      });
    },
  };

  const loadCase: AgentTool<any, EvidenceToolDetails> = {
    name: "pi_evidence.load_case",
    label: "Load evidence case",
    description: "Load a prompt-safe case contract with optional model-facing timeline and medication ATC semantics.",
    parameters: LoadCaseParams,
    executionMode: "parallel",
    execute: async (_id, argsUnknown) => {
      const args = asArgs(argsUnknown);
      assertNoDeniedArguments(args);
      const policyMode = normalizePolicyMode(args.policy_mode);
      const record = await caseStore.loadCase(args.case_id);
      const timeline = args.include_timeline === false ? [] : await caseStore.getTimeline(args.case_id, { policyMode, maxEvents: 100 });
      const semantic_features = args.include_semantics === false ? [] : await caseStore.getSemanticFeatures(args.case_id);
      const auditTimeline = await caseStore.getTimeline(args.case_id, { policyMode: "debug", maxEvents: 100 });
      const excluded = auditTimeline.length - timeline.length;
      return makeResult("pi_evidence.load_case", "passed", `Loaded case ${record.case_id} with ${timeline.length} visible event(s).`, {
        case_id: record.case_id,
        landmark_id: record.landmark_id,
        summary: record.summary,
        timeline: timeline.map(eventToSafeDetails),
        semantic_features,
        policy_summary: { policy_mode: policyMode, excluded_event_count: excluded, allowed_model_facing_semantics: caseReleaseContract().allowed_model_facing_semantics },
        warnings: excluded > 0 ? [`${excluded} event(s) excluded from ${policyMode} output`] : [],
      });
    },
  };

  const getCaseTimeline: AgentTool<any, EvidenceToolDetails> = {
    name: "pi_evidence.get_case_timeline",
    label: "Get case timeline",
    description: "Return safe chronological case events with policy status and event_ref citations.",
    parameters: GetCaseTimelineParams,
    executionMode: "parallel",
    execute: async (_id, argsUnknown) => {
      const args = asArgs(argsUnknown);
      assertNoDeniedArguments(args);
      const policyMode = normalizePolicyMode(args.policy_mode);
      const events = await caseStore.getTimeline(args.case_id, { domains: args.domains, policyMode, maxEvents: args.max_events });
      return makeResult("pi_evidence.get_case_timeline", "passed", `Returned ${events.length} safe timeline event(s) for ${args.case_id}.`, {
        case_id: args.case_id,
        events: events.map(eventToSafeDetails),
        policy_summary: { policy_mode: policyMode },
      });
    },
  };

  const searchCaseEvents: AgentTool<any, EvidenceToolDetails> = {
    name: "pi_evidence.search_case_events",
    label: "Search case events",
    description: "Search case-local event evidence and return event_ref-cited evidence items plus policy exclusions.",
    parameters: SearchCaseEventsParams,
    executionMode: "parallel",
    execute: async (_id, argsUnknown) => {
      const args = asArgs(argsUnknown);
      assertNoDeniedArguments(args);
      const policyMode = normalizePolicyMode(args.policy_mode);
      const result = await runCaseSearch(caseStore, { case_id: args.case_id, query: args.query, domains: args.domains, semantic_filters: args.semantic_filters, policyMode, top_k: args.top_k });
      return makeResult("pi_evidence.search_case_events", "passed", `Found ${result.items.length} case evidence item(s).`, {
        items: result.items,
        excluded_items: result.excluded_items,
        warnings: result.warnings,
      });
    },
  };

  const getSemanticFeatures: AgentTool<any, EvidenceToolDetails> = {
    name: "pi_evidence.get_semantic_features",
    label: "Get semantic features",
    description: "Return release-allowed medication ATC cap4 semantic features only.",
    parameters: GetSemanticFeaturesParams,
    executionMode: "parallel",
    execute: async (_id, argsUnknown) => {
      const args = asArgs(argsUnknown);
      assertNoDeniedArguments(args);
      if ((args.domain ?? "medication") !== "medication" || (args.concept_system ?? "ATC") !== "ATC") {
        throw new Error("Only medication ATC semantics are model-facing in v1");
      }
      const features = await caseStore.getSemanticFeatures(args.case_id);
      return makeResult("pi_evidence.get_semantic_features", "passed", `Returned ${features.length} medication ATC semantic feature(s).`, {
        case_id: args.case_id,
        features,
        policy_summary: { allowed_model_facing_semantics: caseReleaseContract().allowed_model_facing_semantics },
      });
    },
  };

  const prepareKnowledgeIngest: AgentTool<any, EvidenceToolDetails> = {
    name: "pi_evidence.prepare_knowledge_ingest",
    label: "Prepare knowledge ingest",
    description: "Prepare external knowledge documents into a citable ingest manifest without writing to a backend by default.",
    parameters: PrepareKnowledgeIngestParams,
    executionMode: "sequential",
    execute: async (_id, argsUnknown) => {
      const args = asArgs(argsUnknown);
      assertNoDeniedArguments(args);
      const manifest = await knowledgeStore.prepareIngest({ collection_id: args.collection_id, documents: args.documents, dry_run: args.dry_run ?? true, deidentify: args.deidentify ?? true });
      return makeResult("pi_evidence.prepare_knowledge_ingest", "planned", `Prepared ${manifest.documents.length} document(s) for collection ${args.collection_id}.`, manifest, ["knowledge-ingest", "dry-run-default"]);
    },
  };

  const upsertKnowledgeCollection: AgentTool<any, EvidenceToolDetails> = {
    name: "pi_evidence.upsert_knowledge_collection",
    label: "Upsert knowledge collection",
    description: "Plan, apply, or reconcile a prepared knowledge collection under a controlled backend profile.",
    parameters: UpsertKnowledgeCollectionParams,
    executionMode: "sequential",
    execute: async (_id, argsUnknown) => {
      const args = asArgs(argsUnknown);
      assertNoDeniedArguments(args);
      assertUpsertAllowed(args);
      const plan = await knowledgeStore.upsertCollection({ collection_id: args.collection_id, manifest_id: args.manifest_id, backend_profile: args.backend_profile, mode: args.mode ?? "plan", idempotency_key: args.idempotency_key, reconcile: args.reconcile ?? false });
      return makeResult("pi_evidence.upsert_knowledge_collection", plan.mode === "apply" ? "applied" : "planned", `${plan.mode} ${plan.collection_id}: ${plan.planned_actions.length} planned, ${plan.applied_actions.length} applied.`, { ...plan, auditId: plan.audit_id }, ["knowledge-upsert", "idempotent", "auditable"]);
    },
  };

  const searchKnowledgeEvidence: AgentTool<any, EvidenceToolDetails> = {
    name: "pi_evidence.search_knowledge_evidence",
    label: "Search knowledge evidence",
    description: "Retrieve citable source chunks from prepared/indexed knowledge collections; does not return generated chat answers.",
    parameters: SearchKnowledgeEvidenceParams,
    executionMode: "parallel",
    execute: async (_id, argsUnknown) => {
      const args = asArgs(argsUnknown);
      assertNoDeniedArguments(args);
      const chunks = await knowledgeStore.search({ query: args.query, collection_ids: args.collection_ids, top_k: args.top_k, filters: args.filters });
      const items = chunks.map(knowledgeChunkToItem);
      const warnings = items.length === 0 ? ["No matching knowledge evidence found for requested collections"] : [];
      return makeResult("pi_evidence.search_knowledge_evidence", "passed", `Found ${items.length} knowledge evidence chunk(s).`, { items, warnings }, ["knowledge-search", "citable-chunks"]);
    },
  };

  const auditEvidencePolicy: AgentTool<any, EvidenceToolDetails> = {
    name: "pi_evidence.audit_evidence_policy",
    label: "Audit evidence policy",
    description: "Explain allowed/excluded/blocked evidence policy boundaries for case events or supplied evidence items.",
    parameters: AuditEvidencePolicyParams,
    executionMode: "parallel",
    execute: async (_id, argsUnknown) => {
      const args = asArgs(argsUnknown);
      assertNoDeniedArguments(args);
      const policyMode = normalizePolicyMode(args.policy_mode);
      const supplied = Array.isArray(args.evidence_items) ? args.evidence_items as EvidenceItem[] : [];
      const caseEvents = args.case_id ? await caseStore.getTimeline(args.case_id, { policyMode: "debug", maxEvents: 100 }) : [];
      const caseItems = caseEvents.map((event): EvidenceItem => {
        const policy = classifyEventPolicy(event);
        return { source_type: "case_event", case_id: event.case_id, event_ref: event.event_ref, text: event.payload_summary, score: null, policy_status: policy.policy_status, citation: `case:${event.case_id}/${event.event_ref}`, metadata: { domain: event.domain, policy_reason: policy.reason ?? null } };
      });
      const allItems = [...supplied, ...caseItems];
      const allowed = allItems.filter((item) => eventVisibleInMode(item.policy_status, policyMode));
      const excluded = allItems.filter((item) => !eventVisibleInMode(item.policy_status, policyMode)).map((item) => ({ citation: item.citation, policy_status: item.policy_status, reason: "policy_reason" in item.metadata && item.metadata.policy_reason ? item.metadata.policy_reason : `${item.policy_status} evidence excluded from ${policyMode}` }));
      const violations = allItems.flatMap((item) => validateEvidenceItem(item).map((violation) => ({ citation: item.citation, violation })));
      return makeResult("pi_evidence.audit_evidence_policy", violations.length > 0 ? "blocked" : "passed", `Policy audit complete: ${allowed.length} allowed, ${excluded.length} excluded, ${violations.length} violation(s).`, {
        allowed,
        excluded,
        violations,
        policy_summary: {
          policy_mode: policyMode,
          model_facing_allowed_domains: ["medication_ATC_cap4"],
          audit_only_domains: ["lab", "transfer", "careunit"],
          report_only_domains: ["diagnosis", "procedure", "microbiology", "unsupported"],
        },
        warnings: excluded.length > 0 ? [`${excluded.length} item(s) excluded by policy`] : [],
      });
    },
  };

  const buildEvidenceBundle: AgentTool<any, EvidenceToolDetails> = {
    name: "pi_evidence.build_evidence_bundle",
    label: "Build evidence bundle",
    description: "Build a unified evidence-only bundle from case events and knowledge chunks while preserving citation namespaces.",
    parameters: BuildEvidenceBundleParams,
    executionMode: "sequential",
    execute: async (_id, argsUnknown) => {
      const args = asArgs(argsUnknown);
      assertNoDeniedArguments(args);
      ensureBundleSource(args);
      const effectivePolicy = computeEffectiveEvidencePolicy({ request_strict_knowledge_context: args.request_strict_knowledge_context }, stagePolicy, runtimeProfile);
      const legacyDecision = evaluateLegacyKnowledgePolicy({ knowledge_context_ref: args.knowledge_context_ref, knowledge_collection_ids: args.knowledge_collection_ids }, effectivePolicy);
      if (!legacyDecision.allowed) {
        const code = legacyDecision.errors.includes("MIXED_GOVERNED_AND_LEGACY_DISABLED")
          ? "MIXED_GOVERNED_AND_LEGACY_DISABLED"
          : legacyDecision.errors[0];
        return makeResult("pi_evidence.build_evidence_bundle", "blocked", "blocked: governed knowledge context policy rejected", {
          code,
          reason: "knowledge source policy rejected",
          warnings: legacyDecision.warnings,
        }, ["evidence-bundle", "fail-closed", "knowledge-context-policy"]);
      }
      if (policyRequiresGovernedContext(effectivePolicy) && typeof args.knowledge_context_ref !== "string") {
        return makeResult("pi_evidence.build_evidence_bundle", "blocked", "blocked: governed knowledge context required", {
          code: "KNOWLEDGE_CONTEXT_REQUIRED",
          reason: reasonForKnowledgeContextCode("KNOWLEDGE_CONTEXT_REQUIRED"),
          warnings: effectivePolicy.warnings,
        }, ["evidence-bundle", "fail-closed", "knowledge-context-policy"]);
      }
      if (typeof args.knowledge_context_ref === "string") {
        if (!isKnowledgeContextRef(args.knowledge_context_ref)) {
          return makeResult("pi_evidence.build_evidence_bundle", "blocked", "blocked: governed knowledge context unavailable", {
            code: "INVALID_KNOWLEDGE_CONTEXT_REF",
            reason: "knowledge_context_ref failed fixed format validation",
          }, ["evidence-bundle", "fail-closed", "knowledge-context-ref"]);
        }
      }

      let governedKnowledgeItems: EvidenceItem[] = [];
      let governedExcludedItems: EvidenceExclusionItem[] = [];
      let governedWarnings: string[] = [];
      let governedIncludedCount = 0;
      let governedExcludedCount = 0;
      let canonicalKnowledgeIncluded: StrictEvidenceBundleInputV1[] = [];
      let canonicalKnowledgeExcluded: StrictEvidenceBundleInputV1[] = [];

      if (typeof args.knowledge_context_ref === "string") {
        if (!knowledgeContextResolver) {
          return makeResult("pi_evidence.build_evidence_bundle", "unavailable", "unavailable: governed knowledge context unavailable", {
            code: "KNOWLEDGE_CONTEXT_UNAVAILABLE",
            reason: "trusted knowledge context resolver is not configured",
          }, ["evidence-bundle", "fail-closed", "knowledge-context-ref"]);
        }

        try {
          const runtimeContext = knowledgeContextRuntimeContextProvider
            ? await knowledgeContextRuntimeContextProvider()
            : options.knowledgeContextRuntimeContext;
          const resolved = await knowledgeContextResolver.resolve(args.knowledge_context_ref, runtimeContext);
          if (!resolved.ok) {
            const code = mapResolverRejectCodeToEvidenceCode(resolved.code);
            return makeResult("pi_evidence.build_evidence_bundle", statusForKnowledgeContextCode(code), textForKnowledgeContextCode(code), {
              code,
              reason: reasonForKnowledgeContextCode(code),
            }, ["evidence-bundle", "fail-closed", "knowledge-context-ref"]);
          }

          const converted = convertKnowledgeContextArtifactToEvidence(resolved.artifact, { now: runtimeContext?.now });
          if (!converted.ok) {
            return makeResult("pi_evidence.build_evidence_bundle", statusForKnowledgeContextCode(converted.code), textForKnowledgeContextCode(converted.code), {
              code: converted.code,
              reason: reasonForKnowledgeContextCode(converted.code),
            }, ["evidence-bundle", "fail-closed", "knowledge-context-ref"]);
          }
          governedKnowledgeItems = converted.items;
          governedExcludedItems = converted.excluded_items;
          governedWarnings = converted.warnings;
          governedIncludedCount = converted.included_count;
          governedExcludedCount = converted.excluded_count;
          canonicalKnowledgeIncluded = converted.canonical_included;
          canonicalKnowledgeExcluded = converted.canonical_excluded;
        } catch (error) {
          const code = error instanceof Error && /runtime context is required|resolver is not configured|unavailable/i.test(error.message)
            ? "KNOWLEDGE_CONTEXT_UNAVAILABLE"
            : "KNOWLEDGE_CONTEXT_INTERNAL_ERROR";
          return makeResult("pi_evidence.build_evidence_bundle", statusForKnowledgeContextCode(code), textForKnowledgeContextCode(code), {
            code,
            reason: reasonForKnowledgeContextCode(code),
          }, ["evidence-bundle", "fail-closed", "knowledge-context-ref"]);
        }
      }

      if (policyRequiresUsableGovernedContext(effectivePolicy) && governedKnowledgeItems.length === 0) {
        return makeResult("pi_evidence.build_evidence_bundle", "blocked", "blocked: governed knowledge context empty", {
          code: governedExcludedCount > 0 ? "KNOWLEDGE_CONTEXT_ALL_ITEMS_EXCLUDED" : "KNOWLEDGE_CONTEXT_EMPTY",
          reason: "effective evidence policy requires at least one usable model-facing governed knowledge item",
          warnings: governedWarnings,
        }, ["evidence-bundle", "fail-closed", "knowledge-context-policy"]);
      }

      const policyMode = normalizePolicyMode(args.policy_mode);
      const caseResult = args.case_id ? await runCaseSearch(caseStore, { case_id: args.case_id, query: args.query, domains: args.case_domains, policyMode, top_k: args.top_k_case }) : { items: [], excluded_items: [], warnings: [], included_events: [], excluded_events: [] };
      const knowledgeChunks = Array.isArray(args.knowledge_collection_ids) && args.knowledge_collection_ids.length > 0
        ? await knowledgeStore.search({ query: args.query, collection_ids: args.knowledge_collection_ids, top_k: args.top_k_knowledge })
        : [];
      const knowledgeItems = knowledgeChunks.map(knowledgeChunkToItem);
      const canonicalLegacyKnowledge = knowledgeChunks.map(knowledgeChunkToStrictItem);
      const knowledgeWarnings = Array.isArray(args.knowledge_collection_ids) && args.knowledge_collection_ids.length > 0 && knowledgeItems.length === 0
        ? ["No matching knowledge evidence found for requested collections"]
        : [];
      if (typeof args.knowledge_context_ref === "string" && governedKnowledgeItems.length === 0 && caseResult.items.length === 0 && knowledgeItems.length === 0) {
        return makeResult("pi_evidence.build_evidence_bundle", "blocked", "blocked: governed knowledge context empty", {
          code: "KNOWLEDGE_CONTEXT_EMPTY",
          reason: "knowledge_context_ref resolved but produced no model-facing knowledge items",
          warnings: governedWarnings,
        }, ["evidence-bundle", "fail-closed", "knowledge-context-ref"]);
      }
      const bundle = buildBundle({
        sourceAuthority: sourceBinding.source_authority,
        query: args.query,
        case_id: args.case_id,
        caseItems: caseResult.items,
        caseIncludedEvents: caseResult.included_events,
        knowledgeItems: [...governedKnowledgeItems, ...knowledgeItems],
        canonicalKnowledgeIncluded: [...canonicalKnowledgeIncluded, ...canonicalLegacyKnowledge],
        excludedItems: [...caseResult.excluded_items, ...governedExcludedItems],
        caseExcludedEvents: caseResult.excluded_events,
        canonicalKnowledgeExcluded,
        warnings: [...caseResult.warnings, ...governedWarnings, ...knowledgeWarnings],
      });
      if (typeof args.knowledge_context_ref === "string") {
        const summary = bundle.policy_summary as EvidencePolicySummary;
        summary.knowledge_context_item_count = governedIncludedCount;
        summary.knowledge_context_excluded_count = governedExcludedCount;
        summary.knowledge_context_warning_codes = governedWarnings;
      }
      assertEvidenceBundleValid(bundle as unknown as import("../types.ts").EvidenceBundle);
      if (!evidenceBundleArtifactStore) {
        return makeResult("pi_evidence.build_evidence_bundle", "unavailable", "unavailable: trusted evidence artifact store unavailable", {
          code: "EVIDENCE_BUNDLE_STORE_UNAVAILABLE",
          reason: "trusted evidence artifact store is not configured",
        }, ["evidence-bundle", "fail-closed", "artifact-store"]);
      }
      const expectedArtifact = createTrustedEvidenceBundleArtifactV1(bundle);
      const persisted = await persistAndVerifyEvidenceArtifact(evidenceBundleArtifactStore, expectedArtifact);
      if (!persisted.ok) {
        return makeResult("pi_evidence.build_evidence_bundle", persisted.status, `${persisted.status}: evidence bundle persistence failed closed`, {
          code: persisted.code,
          reason: "trusted evidence artifact persistence or readback failed",
        }, ["evidence-bundle", "fail-closed", "artifact-store"]);
      }
      return makeResult("pi_evidence.build_evidence_bundle", "passed", `Built evidence bundle with ${bundle.items.length} included item(s) and ${bundle.excluded_items.length} excluded item(s).`, {
        query: bundle.query,
        case_id: bundle.case_id,
        items: [...bundle.items] as EvidenceItem[],
        excluded_items: [...bundle.excluded_items] as EvidenceExclusionItem[],
        warnings: [...bundle.warnings],
        policy_summary: bundle.policy_summary,
        evidence_bundle_id: persisted.artifact.evidence_bundle_id,
        evidence_bundle_ref: persisted.artifact.evidence_bundle_ref,
        evidence_bundle_digest: persisted.artifact.evidence_bundle_digest,
      }, ["evidence-bundle", "namespace-preserving", "evidence-only"]);
    },
  };

  return [
    listCases,
    loadCase,
    getCaseTimeline,
    searchCaseEvents,
    getSemanticFeatures,
    prepareKnowledgeIngest,
    upsertKnowledgeCollection,
    searchKnowledgeEvidence,
    auditEvidencePolicy,
    buildEvidenceBundle,
  ];
}
