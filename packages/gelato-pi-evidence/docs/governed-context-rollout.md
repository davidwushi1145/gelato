# Governed context clean cutover and recovery

The implemented production path is:

```text
pi-knowledge-warehouse governed_items
  -> @gelato/agent-core composition/PostgreSQL adapter
  -> @earendil-works/pi-agent-core/gelato canonical service
  -> direct trusted pi-evidence invocation
```

`@earendil-works/pi-agent-core/gelato` owns capability semantics; `@gelato/agent-core` owns PostgreSQL mechanics and orchestration; pi-evidence owns consumer validation/conversion and its public CasePack/policy seams. There is no production shadow mode, deterministic-ref compatibility reader, dual read, or dual write.

## Before migration

Run the read-only preflight in the target Agent Core schema:

```sql
SELECT count(*)
FROM oncoloop_artifacts
WHERE artifact_kind = 'knowledge_context';
```

- A zero result permits normal migration verification.
- A nonzero result is a hard stop: do not run `0004_knowledge_context_capabilities.sql`, do not delete/transform rows, preserve the database, and escalate legacy-row disposition as a separate approved operation.
- Migration `0004` repeats this guard and raises `ONCOLOOP_KNOWLEDGE_CONTEXT_LEGACY_ROWS_PRESENT` before creating its new objects.

## Cutover contract

- Agent Core uses the supported `@earendil-works/pi-agent-core/gelato` subpath and provides `PostgresKnowledgeContextPersistenceV1`.
- The generic pi-agent root contains no ONCOLOOP symbols. `/oncoloop/testing` is test-only. `@gelato/schemas@0.1.0` is an optional peer: root-only consumers do not need it; ONCOLOOP subpath consumers do.
- Dedicated immutable/append-only `oncoloop_knowledge_context_*` tables store artifact digests, keyed lookup HMACs, revocations, replay state, and redacted audit events. Raw refs are never durable.
- Agent Core wraps a raw ref in a non-serializable execution-only envelope and unwraps it only inside the direct trusted Evidence invocation. Model requests, generic tool hooks/transcripts, stage artifacts, logs, and CLI JSON must not contain it.
- Rejected, incompatible, expired, replayed, revoked, or empty governed context remains terminal fail-closed. A present ref never falls back to case-only success.

## Retention, encryption, and cleanup

`KNOWLEDGE_CONTEXT_REDACTED_LOGGING_POLICY_V1` declares a 30-day safe-audit-metadata retention target. The current append-only schema and migration `0004` expiry index provide no supported purge/background service and do not enforce that target. An approved retention mechanism is an unmet production prerequisite; until it is implemented and verified, no 30-day retention or compliance claim may be made. PostgreSQL files/WAL/backups/replicas require platform-provided encryption at rest; signing and lookup keys remain in an external secret boundary.

## Recovery

- Stop affected traffic before database recovery.
- Use the deployment-owned recovery/backup plan; this repository does not provide an automatic rollback or cleanup command.
- Disabling resolver injection must yield `unavailable` / `KNOWLEDGE_CONTEXT_UNAVAILABLE`; it must not re-enable generic knowledge artifact reads or legacy local knowledge in production.
- If warehouse output is suspect, stop artifact issuance. Never pass `governed_items` directly as model-facing arguments.
- Revoke refs/digests through the canonical service when integrity, scope, or governance is suspect; do not edit dedicated tables manually.

## Required evidence

- `npm run build:schemas && npm run test:schemas`
- `npm run build:pi-agent && npm run test:pi-agent`
- `npm run build:evidence && npm run test:evidence`
- Agent Core migration refusal and shared in-memory/PostgreSQL conformance tests
- Static leak/duplicate guards and all ten public Synthetic cases with zero package-kind drift
