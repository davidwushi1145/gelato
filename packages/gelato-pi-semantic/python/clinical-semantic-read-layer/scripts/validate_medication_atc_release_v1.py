#!/usr/bin/env python3
from __future__ import annotations

import sys
from pathlib import Path

# Compatibility wrapper for direct source-tree execution. The supported public
# entrypoint is the installed `clinical-semantic-read-layer` console script.
ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from semantic_read_layer.cli import main as cli_main  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    return cli_main(['medication', 'validate-release', '--write-audit', '--write-release-decision-artifacts', *(argv if argv is not None else sys.argv[1:])])


if __name__ == "__main__":
    raise SystemExit(main())
