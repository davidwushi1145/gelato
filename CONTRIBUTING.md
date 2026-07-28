# Contributing to Gelato

Gelato is a research preview. Contributions should preserve its fail-closed
contracts, provenance, and clinician-review-only boundary.

## Before opening a change

1. Open an Issue for a behavioral or contract change so its scope can be
   reviewed before implementation.
2. Never include patient-derived records, private links, credentials, absolute
   clinical-data paths, expected clinical outputs, or evaluation oracles.
3. Use fully synthetic fixtures with relative time and fictitious identifiers.
4. Keep database migrations, persisted table names, historical error codes,
   and existing digest domains backward readable.

## Local checks

Use Node.js 22.19 or newer, then run:

```bash
npm ci
npm run verify:public
```

New code should include focused tests. A change to a public schema, tool, or
artifact contract must include a compatibility test and documentation update.

By contributing, you agree that your contribution is licensed under the same
license as the file or component you modify.
