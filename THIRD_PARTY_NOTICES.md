# Third-party notices

Gelato-owned source code is available under the root [MIT License](LICENSE).
The following components keep their own attribution and license terms.

## pi-ai and pi-agent-core

This repository contains modified forks of `@earendil-works/pi-ai` and
`@earendil-works/pi-agent-core` from the
[pi-mono project](https://github.com/earendil-works/pi-mono), authored by
Mario Zechner and contributors. The upstream components are licensed under
the MIT License. Gelato changes add governed oncology-oriented extension
boundaries, including the `@earendil-works/pi-agent-core/gelato` export.

The complete upstream MIT text distributed with this source tree is at
[`third_party/licenses/earendil-works-pi-MIT.txt`](third_party/licenses/earendil-works-pi-MIT.txt).

## WeKnora

WeKnora is an optional external integration. No WeKnora source code,
generated Swagger definition, screenshot, or documentation snapshot is
redistributed by Gelato. See [the integration guide](docs/integrations/weknora.md)
and the upstream project's current documentation and license.

## PhysioNet credentialed data terms

The semantic-sidecar source tree retains a copy of the PhysioNet credentialed
data-use terms as `PHYSIONET_DATA_LICENSE.txt` for provenance. Those terms
apply to credentialed datasets obtained separately; they do not license
Gelato source code and no PhysioNet patient data is included in this release.
