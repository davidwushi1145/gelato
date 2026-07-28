import {
  type KnowledgeContextRef,
  isKnowledgeContextRef,
} from "../contracts/knowledge-context-ref.ts";
import { type ArtifactIntegrityErrorCode } from "../policy/stage-policy.ts";

export interface EvidenceRuntimeContext {
  run_id: string;
  stage: string;
  case_id?: string;
  snapshot_id?: string;
  policy_version?: string;
  now?: string;
}

export interface KnowledgeContextCapabilityBinding {
  ref: KnowledgeContextRef;
  artifact_id: string;
  artifact_hash?: string;
  run_id: string;
  stage: string;
  case_id?: string;
  snapshot_id?: string;
  patient_scope_hash?: string;
  policy_version: string;
  created_at: string;
  expires_at: string;
  one_time?: boolean;
  consumed_at?: string;
  issuer: "pi-knowledge-warehouse" | "orchestrator";
}

export interface KnowledgeContextArtifactHeader {
  schema_version: "knowledge_context_artifact.v1";
  artifact_id: string;
  artifact_hash: string;
  run_id: string;
  stage: string;
  snapshot_id?: string;
  policy_version: string;
  immutable: true;
}

export interface KnowledgeContextArtifact<TItem = unknown> extends KnowledgeContextArtifactHeader {
  patient_scope?: {
    case_id?: string;
    cohort_id?: string;
    region?: string;
  };
  created_at: string;
  items: TItem[];
  excluded_items: unknown[];
  blocked_entry_ids: string[];
  warnings: string[];
  audit_refs?: string[];
  manifest_refs?: string[];
}

export type KnowledgeContextResolveResult<TItem = unknown> =
  | { ok: true; binding: KnowledgeContextCapabilityBinding; artifact: KnowledgeContextArtifact<TItem> }
  | { ok: false; code: ArtifactIntegrityErrorCode; message: string; artifact_id?: string };

export interface KnowledgeContextResolver<TItem = unknown> {
  resolve(ref: KnowledgeContextRef, runtimeContext: EvidenceRuntimeContext): Promise<KnowledgeContextResolveResult<TItem>>;
}

function millis(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function scopeMatches(binding: KnowledgeContextCapabilityBinding, artifact: KnowledgeContextArtifact, runtime: EvidenceRuntimeContext): boolean {
  if (binding.run_id !== runtime.run_id || artifact.run_id !== runtime.run_id) return false;
  if (binding.stage !== runtime.stage || artifact.stage !== runtime.stage) return false;
  if (binding.case_id && runtime.case_id !== binding.case_id) return false;
  if (artifact.patient_scope?.case_id && runtime.case_id !== artifact.patient_scope.case_id) return false;
  if (binding.snapshot_id && runtime.snapshot_id !== binding.snapshot_id) return false;
  if (artifact.snapshot_id && runtime.snapshot_id !== artifact.snapshot_id) return false;
  return true;
}

export interface InMemoryKnowledgeContextRecord<TItem = unknown> {
  binding: KnowledgeContextCapabilityBinding;
  artifact: KnowledgeContextArtifact<TItem>;
}

export class InMemoryKnowledgeContextResolver<TItem = unknown> implements KnowledgeContextResolver<TItem> {
  private readonly records = new Map<string, InMemoryKnowledgeContextRecord<TItem>>();

  constructor(records: InMemoryKnowledgeContextRecord<TItem>[] = []) {
    for (const record of records) this.records.set(record.binding.ref, record);
  }

  async resolve(ref: KnowledgeContextRef, runtimeContext: EvidenceRuntimeContext): Promise<KnowledgeContextResolveResult<TItem>> {
    if (!isKnowledgeContextRef(ref)) return { ok: false, code: "ARTIFACT_REF_MALFORMED", message: "knowledge_context_ref is malformed" };
    const record = this.records.get(ref);
    if (!record) return { ok: false, code: "ARTIFACT_REF_NOT_FOUND", message: "knowledge context artifact ref not found" };
    const now = millis(runtimeContext.now ?? new Date().toISOString());
    const expiresAt = millis(record.binding.expires_at);
    if (!Number.isFinite(now) || !Number.isFinite(expiresAt)) return { ok: false, code: "ARTIFACT_REF_EXPIRED", message: "knowledge context ref timestamp is invalid", artifact_id: record.binding.artifact_id };
    if (expiresAt <= now) return { ok: false, code: "ARTIFACT_REF_EXPIRED", message: "knowledge context ref expired", artifact_id: record.binding.artifact_id };
    if (record.binding.one_time && record.binding.consumed_at) return { ok: false, code: "ARTIFACT_REF_REPLAYED", message: "knowledge context ref already consumed", artifact_id: record.binding.artifact_id };
    if (!scopeMatches(record.binding, record.artifact, runtimeContext)) return { ok: false, code: "ARTIFACT_SCOPE_MISMATCH", message: "knowledge context ref scope mismatch", artifact_id: record.binding.artifact_id };
    if (record.artifact.schema_version !== "knowledge_context_artifact.v1") return { ok: false, code: "ARTIFACT_SCHEMA_MISMATCH", message: "knowledge context artifact schema mismatch", artifact_id: record.binding.artifact_id };
    if (record.artifact.artifact_id !== record.binding.artifact_id) return { ok: false, code: "ARTIFACT_HASH_MISMATCH", message: "knowledge context artifact id mismatch", artifact_id: record.binding.artifact_id };
    if (record.artifact.immutable !== true) return { ok: false, code: "ARTIFACT_UNSAFE_PAYLOAD", message: "knowledge context artifact is mutable", artifact_id: record.binding.artifact_id };
    if (record.binding.artifact_hash && record.binding.artifact_hash !== record.artifact.artifact_hash) return { ok: false, code: "ARTIFACT_HASH_MISMATCH", message: "knowledge context artifact hash mismatch", artifact_id: record.binding.artifact_id };
    if (record.artifact.policy_version !== record.binding.policy_version) return { ok: false, code: "ARTIFACT_POLICY_VERSION_MISMATCH", message: "knowledge context artifact policy version mismatch", artifact_id: record.binding.artifact_id };
    if (runtimeContext.policy_version && record.binding.policy_version !== runtimeContext.policy_version) return { ok: false, code: "ARTIFACT_POLICY_VERSION_MISMATCH", message: "knowledge context runtime policy version mismatch", artifact_id: record.binding.artifact_id };
    if (record.binding.one_time) record.binding.consumed_at = runtimeContext.now ?? new Date().toISOString();
    return { ok: true, binding: record.binding, artifact: record.artifact };
  }
}
