#!/usr/bin/env python3
"""Stdlib fallback test runner for environments without pytest."""
import tempfile
import traceback
from pathlib import Path

import test_mimic_split_builder as tests

TESTS = [
    tests.test_report_only_outputs_schema_and_core_semantics,
    tests.test_drop_ambiguous_and_latest_possible_policies,
    tests.test_random_reproducibility_and_sample_mode,
    tests.test_strict_sample_mode_retains_outside_window_as_non_evaluation,
    tests.test_strict_full_run_allows_outside_window_non_evaluation_landmarks,
    tests.test_report_only_policy_preserves_outside_window_sensitivity_blocker,
    tests.test_care_episode_alias_matches_strict_admission,
]


def main() -> int:
    failures = []
    for test in TESTS:
        with tempfile.TemporaryDirectory() as d:
            try:
                test(Path(d))
                print(f"PASS {test.__name__}")
            except Exception:
                print(f"FAIL {test.__name__}")
                traceback.print_exc()
                failures.append(test.__name__)
    if failures:
        print(f"FAILED {len(failures)} test(s): {', '.join(failures)}")
        return 1
    print(f"PASSED {len(TESTS)} test(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
