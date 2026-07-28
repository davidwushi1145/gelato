# ADR-0003: Governed Context Capability-Ref Handoff

Status: accepted and implemented; ownership/cutover reconciliation completed 2026-07-13.

Date: 2026-06-22

Supersedes narrowly:

- ADR-0001 / package docs language that says governed warehouse output must not be adapted for `pi_evidence.build_evidence_bundle`.
- Documentation that assigns both reusable capability semantics and host persistence to one package.

Does not supersede:

- Warehouse ownership of retrieval, RAG, source registration, freshness, retraction lookup, and upstream governance.
- ADR-0002 live-backend fail-closed constraints.
- The prohibition on routing governed warehouse output through legacy `knowledge_collection_ids` or local fixture retrieval.

---

## Context

The repository contains two deliberately separate owners. `pi-agent` publishes reusable knowledge-context behavior as the supported `@earendil-works/pi-agent-core/gelato` subpath. `@gelato/agent-core`, located at `packages/gelato-agent-core`, owns PostgreSQL mechanics, composition, orchestration, recovery, and publication. `pi_evidence.build_evidence_bundle` consumes the opaque ref only through a trusted resolver injected by that host composition.

The old warehouse clause "不建适配器" was correct only for legacy collection-id adaptation. It is now too broad: it would also forbid the safe governed handoff path where a trusted orchestrator issues an opaque capability ref and `pi-evidence` resolves it through a trusted resolver.

---

## Decision

Adopt a B/C hybrid governed handoff:

```text
pi-knowledge-warehouse
  owns retrieval, RAG, structured knowledge, source governance,
  freshness/retraction evaluation, and production of governed
  StrictEvidenceBundleInputV1-compatible items.

pi-agent / @earendil-works/pi-agent-core
  owns reusable capability semantics and contracts: artifact/ref
  creation and issuance over a persistence port, resolver semantics,
  TTL/scope, digest/authenticity checks, atomic replay reservation,
  revocation, and closed error/audit semantics.

Agent Core / @gelato/agent-core
  owns PostgreSQL persistence mechanics, transaction/locking/retry,
  host composition, runtime context injection, execution-only ref
  delivery, recovery, handoff orchestration, and publication.

pi-evidence
  owns secondary artifact validation, strict DTO conversion,
  monotonic governance downgrade, case evidence merge,
  model-safe serialization, leak scan, and final EvidenceBundle assembly.
```

### Locked current landing

```text
current_owner_package = "pi-agent"
current_owner_npm_package = "@earendil-works/pi-agent-core"
supported_runtime_subpath = "@earendil-works/pi-agent-core/gelato"
supported_testing_subpath = "@earendil-works/pi-agent-core/gelato/testing"
artifact_store_interface_path = "pi-agent/src/gelato/knowledge-context-artifact-store.ts" # superseded Phase-0 locator; not a supported import
artifact_contract_path = "pi-agent/src/gelato/knowledge-context-artifact.ts"
persistence_contract_path = "pi-agent/src/gelato/knowledge-context-persistence.ts"
canonical_service_path = "pi-agent/src/gelato/knowledge-context-store.ts"
resolver_factory_path = "pi-agent/src/gelato/knowledge-context-resolver-factory.ts"
host_persistence_adapter = "packages/gelato-agent-core/src/adapters/postgres-knowledge-context-persistence.ts"
runtime_context_source = "@gelato/agent-core composition and direct Evidence invocation"
production_implementation_required = true
```

The generic `@earendil-works/pi-agent-core` root remains free of ONCOLOOP symbols. The ONCOLOOP subpath may use the optional `@gelato/schemas@0.1.0` peer; root-only consumers do not need that peer. Agent Core consumes only the supported package subpaths and supplies `PostgresKnowledgeContextPersistenceV1`; it must not reimplement ref, scope, replay, revocation, validation, error, or audit policy.

### Superseded clause

Still forbidden:

- Adapting governed warehouse output through legacy `knowledge_collection_ids`.
- Passing raw `EvidenceBundleInput[]`, `knowledge_context_items`, excluded items, audit refs, manifest refs, artifact URLs, or backend IDs as model-facing tool arguments.
- Letting warehouse call `pi_evidence.build_evidence_bundle` directly.

Now required for the governed handoff:

- The pi-agent canonical service writes an immutable governed artifact and issues an opaque `knowledge_context_ref`; Agent Core injects trusted runtime context and retains host-only orchestration control.
- Model requests and generic tool traces never carry the raw ref. Agent Core unwraps the execution-only envelope only inside the direct trusted Evidence invocation, which receives the ref plus safe case/query arguments.
- `pi-evidence` treats `knowledge_context_ref` as a real source and fails closed when the ref is malformed, unavailable, rejected, or incompatible.

---

## Implemented release order

1. Shared schemas and validators.
2. Warehouse producer alignment.
3. `pi-agent` supported subpaths, canonical service, persistence port, resolver, and conformance suite.
4. `pi-evidence` public CasePack/policy seams and resolver type alignment.
5. PatientState truthful store profiles.
6. Atomic Agent Core PostgreSQL cutover, cross-package tests, and reconciled documentation.

The order is dependency-driven: schemas precede the optional ONCOLOOP subpath, the canonical service precedes the PostgreSQL adapter, and the adapter plus migration land atomically so no runnable composition has two owners.

---

## Result status and code contract

Model-facing text must be fixed and non-sensitive. Internal audit may record precise reasons; model-facing content must not expose raw refs, artifact paths, backend IDs, stack traces, blocked item text, or existence-oracle details.

| Condition | Model-facing status | Model-facing code | Model-facing text |
|---|---|---|---|
| Ref format invalid | `blocked` | `INVALID_KNOWLEDGE_CONTEXT_REF` | `blocked: governed knowledge context unavailable` |
| Resolver missing, timeout, dependency unavailable | `unavailable` | `KNOWLEDGE_CONTEXT_UNAVAILABLE` | `unavailable: governed knowledge context unavailable` |
| Scope/audience/expiry/replay/digest/MAC mismatch | `blocked` | `KNOWLEDGE_CONTEXT_REJECTED` | `blocked: governed knowledge context rejected` |
| Schema/policy/stage version unsupported | `blocked` | `KNOWLEDGE_CONTEXT_INCOMPATIBLE` | `blocked: governed knowledge context incompatible` |
| Unexpected internal exception | `failed` | `KNOWLEDGE_CONTEXT_INTERNAL_ERROR` | `failed: governed knowledge context internal error` |
| Governed and legacy local knowledge mixed by default | `blocked` | `MIXED_GOVERNED_AND_LEGACY_DISABLED` | `blocked: governed and legacy knowledge cannot be mixed` |
| Legacy local knowledge requested in production/default policy | `blocked` | `LEGACY_KNOWLEDGE_DISABLED` | `blocked: legacy local knowledge is disabled` |
| Valid artifact but all knowledge items excluded by governance | `passed` | `KNOWLEDGE_CONTEXT_ALL_ITEMS_EXCLUDED` warning | fixed warning code with included/excluded counts only |
| Ref-only request with zero usable knowledge after valid artifact conversion | `blocked` | `KNOWLEDGE_CONTEXT_EMPTY` | `blocked: governed knowledge context empty` |

`EvidenceToolStatus` must include `unavailable`; consumers must not treat unknown or unavailable statuses as `passed`.

---

## Capability ref contract

`KnowledgeContextRefV1` is a bearer capability, not an identifier and not a digest.

```ts
type KnowledgeContextRefV1 = string;
// Runtime pattern: ^kwctx_v1_[A-Za-z0-9_-]{43}$
// 43 base64url chars = 32 random bytes = 256-bit entropy.
```

Rules:

- Generate with CSPRNG only; minimum entropy is 256 bits.
- The ref is random and opaque. It must not encode tenant, workspace, case, time, digest, artifact ID, policy version, or any semantic value.
- The ref must not be derived from artifact digest or content-addressed artifact IDs.
- Store lookup key should be `HMAC(serverLookupKey, ref)` or an equivalent irreversible lookup hash.
- Ordinary logs must never record raw refs. Audit records may store only irreversible lookup hash or audit ID.
- Secret-bearing comparisons use constant-time comparison.
- Malformed, missing, and non-existent refs must not create a model-facing existence oracle.

---

## Strict artifact envelope lock

`pi-evidence` consumes a versioned artifact envelope, never model-supplied raw item arrays.

Required envelope constants:

```ts
schema_version: "knowledge_context_artifact.v1"
producer: "pi-knowledge-warehouse"
issuer: "oncoloop-orchestrator"
audience: "pi-evidence"
limits_policy: "knowledge_context_limits.v1"
digest.algorithm: "sha256"
digest.canonicalization: "rfc8785"
digest.covers: "artifact_without_digest_and_authenticity"
authenticity.mechanism: "hmac-sha256"
```

Required limits:

```ts
const KNOWLEDGE_CONTEXT_LIMITS_V1 = {
  maxItems: 64,
  maxItemContentChars: 4_000,
  maxTotalCanonicalBytes: 256 * 1024,
  maxWarningCodes: 16,
  maxCitationIdChars: 128,
  maxOpaqueIdChars: 160,
  maxTtlSeconds: 600,
  allowedClockSkewSeconds: 60,
} as const;
```

Artifact schemas must use `additionalProperties: false`; every string identifier must have explicit charset and length; dates must be canonical RFC 3339 UTC `Z` strings; freshness SLA values use ISO 8601 durations such as `P30D` or `PT24H`; test clocks must be injectable.

Allowed stages are closed in v1:

```ts
type KnowledgeContextStageV1 = "pcsb" | "cip" | "snapshot";
```

Scope is a discriminated union. Production multi-tenant deployments use explicit tenant/workspace/case scope; single-tenant deployments must still declare `single_tenant_case` explicitly. Absence of tenant fields is not a scope model.

---

## Citation and item contract lock

`KnowledgeCitationV1` is structured input; rendered citation strings are generated by `pi-evidence`.

Allowed citation kinds:

- `document_chunk` → render only as `doc:<doc_id>/<chunk_id>` when the source is a real document RAG chunk.
- `structured_entry` → render as `structured:<namespace>/<source_id>/<entry_id>`.
- `governed_fixture` → render as `fixture:<fixture_id>/<entry_id>`.
- `opaque` → render as `opaque:<issuer>/<namespace>/<opaque_id>` only when the namespace is registered as model-safe.

Opaque namespaces are registry-gated. A syntactically valid ID is not enough to make a citation model-facing.

`StrictEvidenceBundleInputV1` must include closed runtime-validated fields for identity, source, trust tier, freshness, privacy class, evidence role, representation, region, validity, citation, bounded content, governance, and `item_digest`. Arbitrary model-facing `Record<string, unknown>` metadata is forbidden.

`EvidenceGovernanceV1` is closed and includes `blocked`, `visibility`, `verification_status`, `retraction_status`, `allowed_uses`, `policy_status`, and `policy_codes`. All allowed-use computation is set intersection. `pi-evidence` may preserve or downgrade governance only; it must never upgrade warehouse governance.

---

## Store, replay, revocation, and merge lock

`pi-agent` resolver/store must enforce:

- write-once or content-addressed artifact storage;
- HMAC over canonical artifact body with domain separator `oncoloop:knowledge-context:v1`;
- digest and HMAC verification before scope/replay/revocation acceptance;
- atomic one-time and idempotent replay reservation semantics;
- central revocation checks for artifact ref lookup hash, artifact digest, and every model-facing item identity/digest;
- no raw refs in ordinary logs;
- documented retention and production encryption-at-rest requirement.

`pi-evidence` merge must deduplicate only when canonical citation identity and `item_digest` are both identical. Same identity with different digest rejects the governed artifact as `KNOWLEDGE_CONTEXT_REJECTED`; it must not silently pick a winner or fall back to case-only when a ref was present.

---

## Clean cutover, persistence, and operations

- Migration `0004_knowledge_context_capabilities.sql` refuses to run when generic `oncoloop_artifacts` contains an `artifact_kind='knowledge_context'` row, raising `ONCOLOOP_KNOWLEDGE_CONTEXT_LEGACY_ROWS_PRESENT` before creating any new object. Operators must resolve legacy rows outside the migration; there is no transform, delete, deterministic-ref reader, dual read/write, or compatibility shim.
- New capability state uses dedicated immutable artifact rows; ref rows have immutable binding fields, with one allowed monotonic replay-reservation transition (`replay_reserved_at: NULL -> timestamp`) for one-time replay reservation; revocation rows and the redacted audit table are append-only. Raw refs are execution-only bearer secrets: hash immediately, never persist or log them, never put them in stage/operation artifacts, and retain only the keyed `ref_lookup_hash` and stable `artifact_digest` where explicitly allowed.
- `KNOWLEDGE_CONTEXT_REDACTED_LOGGING_POLICY_V1` declares a 30-day safe-audit-metadata retention target. The current append-only schema and migration `0004` expiry index provide no supported purge/background service and do not enforce that target. An approved retention mechanism is an unmet production prerequisite; until it is implemented and verified, no 30-day retention or compliance claim may be made. Production deployments must provide encryption at rest for PostgreSQL storage/backups and keep signing/lookup keys in an external secret boundary; repository migrations do not provision those facilities.
- `@gelato/schemas` owns canonicalization. `oncoloop_domain_json.v1` performs NFC normalization and omits undefined object properties; `oncoloop_persistence_json.v1` preserves Unicode bytes and rejects undefined everywhere. Both reject non-finite numbers, cycles, non-plain objects, accessors, symbol keys, sparse arrays, and duplicate normalized keys where applicable.
- Preflight before migration with `SELECT count(*) FROM oncoloop_artifacts WHERE artifact_kind = 'knowledge_context';`. If the result is nonzero, stop without running `0004`, preserve the database, and escalate because legacy-row disposition is a separate approved operation. After cutover, recovery is deployment-owned; stop traffic and follow the platform database recovery plan. Never re-enable the legacy generic knowledge artifact path or make capability failures fall back to case-only evidence.

## Verification gate

Phase 0 is complete when:

- this ADR exists and is referenced by warehouse and evidence docs;
- owner/package/path constants above are present;
- release order is documented;
- exact result status/code table is documented;
- exact artifact/citation/limits contract is documented;
- docs describe the pi-agent semantic owner and Agent Core PostgreSQL host owner separately;
- tests prove the ADR presence and locked constants.

The handoff implementation is represented by the six boundary commits preceding this documentation reconciliation. Acceptance still requires the shared in-memory/PostgreSQL conformance suite, migration refusal test, static leak/duplicate guards, package builds/typechecks, and the two-case Synthetic clinical baseline gate on the same integrated HEAD.
