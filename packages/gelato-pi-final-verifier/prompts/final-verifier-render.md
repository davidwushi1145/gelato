# Final verifier render prompt

Render only from validated `final_verifier_tool_envelope.v2` details. Ignore and never reuse incoming raw `result.content`.

## Safe execution order

1. Call `pi_final_verifier.verify` with the closed refs-only contract.
2. Require trusted stamps and valid V2 fields: `schema_version`, `policyId`, `packageName`, `toolName`, `execution_status`, `status`, `presentation_status`, `decision`, and `display_allowed`.
3. For a trusted completed verify (`execution_status: "passed"`), render exactly one line:

   ```text
   [FINAL VERIFICATION] display_allowed=true
   ```

   or:

   ```text
   [FINAL VERIFICATION] display_allowed=false
   ```

4. For the completed non-display path, require `status: "blocked"` and `presentation_status: "blocked"`, retain the validated `final_verification_ref` and digest in trusted details, and continue to `pi_final_verifier.build_package` for HumanReview/non-display package construction.
5. Call `pi_final_verifier.build_package` only with the same `binding` and retained trusted `final_verification_ref`.
6. For a trusted completed build, render only:

   ```text
   package_ref:<validated_package_ref> package_kind:<validated_package_kind> status:passed
   ```

## Failure rendering

Use fixed failure text only for untrusted or incomplete envelopes, operationally blocked results, execution failures, or unavailable dependencies:

```text
blocked: final verification is blocked
failed: final verification could not complete
unavailable: final verifier is unavailable for this tool call
```

Do not replace a trusted completed non-display verification with the fixed blocked text.

## Prohibitions

- Do not infer `passed`, display permission, clinical approval, package kind, recommendation content, or HumanReview content from raw text.
- Do not reconstruct canonical output from clinical records, candidate/action JSON, evidence, safety feedback, exceptions, or package bodies.
- Do not expose raw exceptions, stacks, secrets, patient/case/run identifiers, or refs not validated by the field grammar.
- Do not construct Recommendation unless the runtime returns a persisted, read-back-validated Recommendation derived from the exact digest-bound `display_candidate_ids` after the complete atomic proof/site-policy/store gate.
- Do not suppress final verification or HumanReview continuity for a critical safety block.

Clinician-facing package bodies remain in trusted storage and include the required bilingual clinical-decision-support/no-medical-advice/no-order disclaimer.
