# Public research-preview release checklist

This checklist applies to `v0.1.0-research-preview.1`. It does not authorize an
npm publication or claim clinical, production, or regulatory readiness.

## Repository boundary

- Keep the original repository and complete history private under the
  `gelato-internal` boundary.
- Run `npm ci` and `npm run verify:public` from a clean Node 22.19 checkout.
- Export only the reviewed working tree into a new, initially private repository;
  initialize a fresh Git history instead of copying `.git`.
- Confirm the candidate contains no case-derived data, oracle, development plan,
  internal case builder, copied WeKnora documentation, private URL, absolute data
  path, credential, or unapproved binary.

## Legal and human review

- Review the MIT `LICENSE`, `THIRD_PARTY_NOTICES.md`, and the upstream Pi license.
- Check that the Pi source is described as a Gelato-modified fork and that its
  upstream authors and repository remain attributed.
- Manually review both READMEs, all safety statements, limitations, migration
  guidance, synthetic fixture fields, and local/remote documentation links.
- Verify that every clinical-facing output says it is for clinician review only
  and not for autonomous diagnosis, treatment, or ordering.

## Candidate and release

- Perform a second `npm ci && npm run verify:public` in a clean clone of the new
  candidate repository.
- Confirm GitHub private vulnerability reporting is enabled and Issues are
  available for ordinary support.
- Keep every workspace `private: true`; do not run `npm publish`.
- Open the repository only after license and documentation approval.
- Create the GitHub release and tag `v0.1.0-research-preview.1` from the approved
  commit, attaching source archives only.
