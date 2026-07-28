# @gelato/schemas

Shared closed schemas, canonical JSON profiles, evidence envelopes, and
tool-name registries for Gelato.

New audit-facing tool aliases use `gelato_*`. Runtime `pi_*` names remain the
callable package boundary; deprecated `oncoloop_*` aliases resolve to their
Gelato canonical name during the v0.1 compatibility window. Historical
canonical JSON profile and digest-domain literals remain readable and must not
be rewritten because doing so would invalidate stored digests.

```bash
npm run build:schemas
npm run test:schemas
```
