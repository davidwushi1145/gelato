import type { ControlledBackendProfile, KnowledgeChunk, KnowledgeDocumentInput, KnowledgeDocumentMetadata, KnowledgeIngestManifest, KnowledgeSearchFilters, KnowledgeUpsertAction, KnowledgeUpsertPlan } from "../types.ts";
import { redactForEvidenceSafety, sha256Text } from "../redaction.ts";
import { scoreTokenOverlap } from "../retrieval/tokenize.ts";

function stableId(prefix: string, value: unknown): string {
  return `${prefix}_${sha256Text(JSON.stringify(stableValue(value))).slice(0, 12)}`;
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, stableValue(child)]),
    );
  }
  return value;
}

function sortedOperationChunkDescriptors(chunks: KnowledgeChunk[]): Array<{ chunk_id: string; content_hash: string | null }> {
  return chunks
    .map((chunk) => ({ chunk_id: chunk.chunk_id, content_hash: chunk.content_hash ?? null }))
    .sort((left, right) => `${left.chunk_id}:${left.content_hash ?? ""}`.localeCompare(`${right.chunk_id}:${right.content_hash ?? ""}`));
}

function titleFor(doc: KnowledgeDocumentInput, index: number): string {
  return doc.title ?? doc.path?.split(/[\\/]/).pop() ?? `document_${index + 1}`;
}

function textFor(doc: KnowledgeDocumentInput, index: number): string {
  return doc.text ?? `Knowledge source ${titleFor(doc, index)} from ${doc.source}. This fixture chunk is citable source text for deterministic retrieval tests.`;
}

function deidentifyText(text: string): string {
  const redacted = redactForEvidenceSafety(text);
  let safe = typeof redacted === "string" ? redacted : JSON.stringify(redacted);
  safe = safe.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu, "[redacted email]");
  safe = safe.replace(/\b(?:\+?\d[\d .-]{7,}\d)\b/gu, "[redacted phone]");
  safe = safe.replace(/\b\d{3}-\d{2}-\d{4}\b/gu, "[redacted ssn]");
  safe = safe.replace(/\b(?:mrn|medical record number|patient[-_\s]*id)[\s:#=_-]*[A-Za-z0-9._-]+\b/giu, "[redacted identifier]");
  safe = safe.replace(/\b(?:patient\s+name|name)\s*[:=]\s*[^\n.;,，。]{2,80}/giu, (match) => {
    const [label = "name"] = match.split(/[:=]/u);
    return `${label.trim()}: [redacted name]`;
  });
  return safe;
}

function safeDocumentString(value: string | null | undefined, deidentify: boolean): string | null | undefined {
  if (value === null || value === undefined) return value;
  return deidentify ? deidentifyText(value) : value;
}

function safeDocumentMetadata(metadata: KnowledgeDocumentMetadata | undefined, deidentify: boolean): KnowledgeDocumentMetadata {
  if (!metadata) return {};
  return {
    source_url: safeDocumentString(metadata.source_url, deidentify) ?? null,
    published_at: safeDocumentString(metadata.published_at, deidentify) ?? null,
    accessed_at: safeDocumentString(metadata.accessed_at, deidentify) ?? null,
    license: safeDocumentString(metadata.license, deidentify) ?? null,
    jurisdiction: safeDocumentString(metadata.jurisdiction, deidentify) ?? null,
    language: safeDocumentString(metadata.language, deidentify) ?? null,
    tags: Array.isArray(metadata.tags) ? metadata.tags.map((tag) => safeDocumentString(tag, deidentify) ?? "") : undefined,
  };
}

export interface KnowledgeStore {
  prepareIngest(args: { collection_id: string; documents: KnowledgeDocumentInput[]; dry_run?: boolean; deidentify?: boolean }): Promise<KnowledgeIngestManifest>;
  upsertCollection(args: { collection_id: string; manifest_id: string; backend_profile?: ControlledBackendProfile; mode?: "plan" | "apply" | "reconcile"; idempotency_key?: string; reconcile?: boolean }): Promise<KnowledgeUpsertPlan>;
  search(args: { query: string; collection_ids: string[]; top_k?: number; filters?: KnowledgeSearchFilters }): Promise<KnowledgeChunk[]>;
}

export class FixtureKnowledgeStore implements KnowledgeStore {
  private manifests = new Map<string, KnowledgeIngestManifest>();
  private collections = new Map<string, KnowledgeChunk[]>();
  private appliedKeys = new Map<string, string>();

  async prepareIngest(args: { collection_id: string; documents: KnowledgeDocumentInput[]; dry_run?: boolean; deidentify?: boolean }): Promise<KnowledgeIngestManifest> {
    const deidentify = true;
    const identityOrdinals = new Map<string, number>();
    const documents = args.documents.map((doc, index) => {
      const rawText = textFor(doc, index);
      const rawTitle = titleFor(doc, index);
      const text = deidentify ? deidentifyText(rawText) : rawText;
      const title = safeDocumentString(rawTitle, deidentify) ?? `document_${index + 1}`;
      const source = safeDocumentString(doc.source, deidentify) ?? doc.source;
      const version = safeDocumentString(doc.version, deidentify) ?? null;
      const docType = safeDocumentString(doc.doc_type, deidentify) ?? null;
      const metadata = safeDocumentMetadata(doc.metadata, deidentify);
      const rawIdentityBase = { collection: args.collection_id, title: rawTitle, path: doc.path ?? null, source: doc.source, version: doc.version };
      const rawIdentityKey = JSON.stringify(stableValue(rawIdentityBase));
      const duplicate_ordinal = identityOrdinals.get(rawIdentityKey) ?? 0;
      identityOrdinals.set(rawIdentityKey, duplicate_ordinal + 1);
      const rawIdentity = { ...rawIdentityBase, duplicate_ordinal };
      const doc_id = stableId("doc", rawIdentity);
      const chunk_id = `${doc_id}_chunk_001`;
      const chunk: KnowledgeChunk = {
        doc_id,
        chunk_id,
        collection_id: args.collection_id,
        text,
        citation: `doc:${doc_id}/${chunk_id}`,
        source,
        version,
        doc_type: docType,
        section_path: [title],
        heading: title,
        page: null,
        table_id: null,
        content_hash: sha256Text(text),
        metadata,
      };
      return {
        doc_id,
        title,
        source,
        version,
        content_hash: sha256Text(text),
        chunk_count: 1,
        chunks_preview: [{ chunk_id, citation: chunk.citation, section_path: chunk.section_path, heading: chunk.heading }],
        chunks: [chunk],
      };
    });
    const manifestDocuments = documents
      .map((doc) => ({ doc_id: doc.doc_id, title: doc.title, source: doc.source, version: doc.version ?? null, content_hash: doc.content_hash }))
      .sort((left, right) => `${left.doc_id}:${left.content_hash}`.localeCompare(`${right.doc_id}:${right.content_hash}`));
    const manifest_id = stableId("manifest", { collection: args.collection_id, documents: manifestDocuments });
    const manifest: KnowledgeIngestManifest = {
      collection_id: args.collection_id,
      documents,
      manifest: { manifest_id, operation: "prepare_only", dry_run: args.dry_run ?? true },
      warnings: [],
    };
    this.manifests.set(manifest_id, manifest);
    return JSON.parse(JSON.stringify(manifest)) as KnowledgeIngestManifest;
  }

  async upsertCollection(args: { collection_id: string; manifest_id: string; backend_profile?: ControlledBackendProfile; mode?: "plan" | "apply" | "reconcile"; idempotency_key?: string; reconcile?: boolean }): Promise<KnowledgeUpsertPlan> {
    const mode = args.mode ?? "plan";
    const manifest = this.manifests.get(args.manifest_id);
    if (!manifest) throw new Error(`Unknown manifest_id: ${args.manifest_id}`);
    if (manifest.collection_id !== args.collection_id) throw new Error(`Manifest ${args.manifest_id} does not belong to collection ${args.collection_id}`);
    const existing = this.collections.get(args.collection_id) ?? [];
    const desired = manifest.documents.flatMap((doc) => doc.chunks);
    const existingById = new Map(existing.map((chunk) => [chunk.chunk_id, chunk]));
    const desiredById = new Map(desired.map((chunk) => [chunk.chunk_id, chunk]));
    const insertActions: KnowledgeUpsertAction[] = [];
    const updateActions: KnowledgeUpsertAction[] = [];
    let unchanged = 0;
    for (const chunk of desired) {
      const existingChunk = existingById.get(chunk.chunk_id);
      if (!existingChunk) {
        insertActions.push({ action: "insert", doc_id: chunk.doc_id, chunk_id: chunk.chunk_id, chunk_count: 1 });
      } else if ((existingChunk.content_hash ?? null) !== (chunk.content_hash ?? null)) {
        updateActions.push({ action: "update", doc_id: chunk.doc_id, chunk_id: chunk.chunk_id, chunk_count: 1, reason: "content_hash_changed" });
      } else {
        unchanged += 1;
      }
    }
    const fullDiffRequested = mode === "reconcile" || (mode === "plan" && args.reconcile === true);
    const deleteActions: KnowledgeUpsertAction[] = fullDiffRequested
      ? existing
        .filter((chunk) => !desiredById.has(chunk.chunk_id))
        .map((chunk) => ({ action: "delete", doc_id: chunk.doc_id, chunk_id: chunk.chunk_id, chunk_count: 1, reason: "absent_from_manifest_audit_only" }))
      : [];
    const planned: KnowledgeUpsertAction[] = [...insertActions, ...updateActions, ...deleteActions];
    const audit_id = stableId("audit", { collection: args.collection_id, manifest: args.manifest_id, mode, key: args.idempotency_key ?? null });
    const operationFingerprint = stableId("operation", {
      collection: args.collection_id,
      manifest: args.manifest_id,
      mode,
      reconcile: fullDiffRequested,
      backend_profile: args.backend_profile ?? null,
      desired_chunks: sortedOperationChunkDescriptors(desired),
      delete_candidates: deleteActions.map((action) => action.chunk_id).sort(),
    });
    const plan: KnowledgeUpsertPlan = {
      collection_id: args.collection_id,
      backend_profile: args.backend_profile ?? null,
      mode,
      planned_actions: planned,
      applied_actions: [],
      audit_id,
      rollback_plan_id: stableId("rollback", audit_id),
      reconcile_summary: { unchanged, to_insert: insertActions.length, to_update: updateActions.length, to_delete: deleteActions.length },
      warnings: mode === "reconcile" && deleteActions.length > 0 ? ["Reconcile delete candidates are audit-only in v1; no chunks were deleted"] : [],
    };
    if (mode === "apply") {
      const key = args.idempotency_key ?? audit_id;
      const previousFingerprint = this.appliedKeys.get(key);
      if (previousFingerprint && previousFingerprint !== operationFingerprint) {
        throw new Error("Knowledge collection apply idempotency_key was already used for a different operation");
      }
      if (!previousFingerprint) {
        const merged = new Map(existing.map((chunk) => [chunk.chunk_id, chunk]));
        for (const chunk of desired) merged.set(chunk.chunk_id, chunk);
        this.collections.set(args.collection_id, Array.from(merged.values()));
        this.appliedKeys.set(key, operationFingerprint);
        plan.applied_actions = [...insertActions, ...updateActions];
        plan.reconcile_summary = { unchanged, to_insert: insertActions.length, to_update: updateActions.length, to_delete: 0 };
      } else {
        plan.applied_actions = [{ action: "idempotent_replay", doc_id: manifest.documents[0]?.doc_id ?? "none", chunk_count: desired.length, reason: "idempotency_key already applied for the same operation" }];
        plan.reconcile_summary = { unchanged: desired.length, to_insert: 0, to_update: 0, to_delete: 0 };
        plan.warnings = ["Idempotent replay: collection already reflects this manifest operation"];
      }
    }
    return JSON.parse(JSON.stringify(plan)) as KnowledgeUpsertPlan;
  }

  async search(args: { query: string; collection_ids: string[]; top_k?: number; filters?: KnowledgeSearchFilters }): Promise<KnowledgeChunk[]> {
    const docTypes = Array.isArray(args.filters?.doc_type) && args.filters.doc_type.length > 0 ? new Set(args.filters.doc_type.map(String)) : undefined;
    const sources = Array.isArray(args.filters?.source) && args.filters.source.length > 0 ? new Set(args.filters.source.map(String)) : undefined;
    const versions = Array.isArray(args.filters?.version) && args.filters.version.length > 0 ? new Set(args.filters.version.map(String)) : undefined;
    const collectionIds = Array.from(new Set(args.collection_ids));
    const chunks = collectionIds.flatMap((collectionId) => this.collections.get(collectionId) ?? []);
    const scored = chunks
      .filter((chunk) => !docTypes || (chunk.doc_type && docTypes.has(chunk.doc_type)))
      .filter((chunk) => !sources || sources.has(chunk.source))
      .filter((chunk) => !versions || (chunk.version && versions.has(chunk.version)))
      .map((chunk) => {
        const score = scoreTokenOverlap(args.query, chunk.text);
        return { chunk, score };
      })
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, args.top_k ?? 10)
      .map(({ chunk, score }) => ({ ...chunk, retrieval_score: score }));
    return JSON.parse(JSON.stringify(scored)) as KnowledgeChunk[];
  }
}
