# Getting started

Gelato `v0.1.0-research-preview.1` is distributed as source. It requires
Node.js 22.19 or newer and npm; no workspace is intended for npm publication.

## Offline installation verification

On a machine with a populated npm cache, install without lifecycle scripts,
build, and run the synthetic demonstration:

```bash
npm ci --ignore-scripts --offline
npm run build
npm run demo:synthetic
```

For a first installation, `npm ci` may access the npm registry to obtain the
locked dependencies. After dependencies are present, the build, unit tests,
and synthetic demo do not require an API key, database, model, sidecar, or
network service. The demo prints exactly two fictitious case summaries and the
clinician-review-only notice.

Run the public release gate with:

```bash
npm run verify:public
```

The optional PostgreSQL and external retrieval integration tests are separate
from the no-network public verification path.

## Minimal imports

Packages are workspace-local in this release:

```ts
import { resolveToolName } from "@gelato/schemas";
import * as gelatoPi from "@earendil-works/pi-agent-core/gelato";
```

See [Packages and public APIs](packages.md) before integrating individual
modules. Outputs remain research artifacts for clinician review only.
