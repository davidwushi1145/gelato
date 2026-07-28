# npm pack audit

The planner package uses an explicit publish allowlist instead of broad `dist` / `src` directory publication.

Required public surfaces retained in pack output:

- package entrypoint: `dist/src/index.js` and `dist/src/index.d.ts`
- extension entrypoint: `dist/extensions/gelato-intervention-planner.js` and `.d.ts`
- public tool implementation/types and required runtime helpers
- `docs/`, `prompts/`, `skills/`, and extension source for Pi packaging metadata

Forbidden surfaces that must not appear in `npm pack --dry-run --json -w @gelato/pi-intervention-planner` output:

- `src/internal.ts`
- `dist/src/internal.*`
- `src/stores/fixture-knowledge-context-store.ts`
- `dist/src/stores/fixture-knowledge-context-store.*`
- tests/fixtures/internal resolver seams

Goal 3 evidence is stored separately from `npm run verify` because the root verify script may not include pack dry-runs.
