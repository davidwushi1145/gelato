# Changelog

## 0.1.1

- **Governed resolver consumer path** — `build_evidence_bundle` now accepts a trusted host-injected knowledge context resolver/runtime context, strict-validates `knowledge_context_artifact.v1`, converts shared-schema `StrictEvidenceBundleInputV1` items into model-safe evidence DTOs, renders structured citation identities, excludes audit-only/blocked/retracted/withdrawn items, fails closed on digest conflicts, and preserves no-resolver `unavailable` behavior.
- **Cross-package no-network acceptance** — added warehouse fixture → pi-agent artifact/ref → pi-evidence bundle integration coverage, including cross-tenant/case/stage mismatch, expiry/replay/revocation, unsupported artifact version, malicious citation rejection, and raw-ref/content leak checks. Rollout/rollback is documented in `docs/governed-context-rollout.md`.
- **Fail-closed `knowledge_context_ref` handling** — `pi_evidence.build_evidence_bundle` treats `knowledge_context_ref` as a real source. Malformed refs return `blocked` / `INVALID_KNOWLEDGE_CONTEXT_REF`; V1-shaped refs return `unavailable` / `KNOWLEDGE_CONTEXT_UNAVAILABLE` when no trusted resolver is configured. `case_id + knowledge_context_ref` never silently falls back to case-only success.
- **Typed status surface** — `EvidenceToolStatus` now includes `unavailable` for resolver/dependency unavailable cases.
- **V1 ref shape locked in runtime schema** — `knowledge_context_ref` now validates `^kwctx_v1_[A-Za-z0-9_-]{43}$`.
- **Legacy local bundle source disabled by default** — `knowledge_collection_ids` in `build_evidence_bundle` now returns `blocked` / `LEGACY_KNOWLEDGE_DISABLED` unless an explicit dev/test runtime policy enables legacy local knowledge. Governed + legacy mixed mode returns `blocked` / `MIXED_GOVERNED_AND_LEGACY_DISABLED` by default.

## 0.1.0

- Initial evidence infrastructure package with PR-0 warehouse handoff contract helpers and local fixture evidence tools.
