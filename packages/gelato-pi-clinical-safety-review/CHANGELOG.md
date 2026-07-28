# Changelog

## 0.1.0

- P0 clinical-safety-review pi package exposing the single public `site_check` tool: refs-only resolver-proven inputs (the locked-snapshot boundary mirrors the planner's trusted boundary), 13 internal safety checks over an ingestion-normalized rule set, per-candidate decision aggregation, and the planner-facing `SafetyFeedbackV1` handoff through the shared feedback store. Fails closed (`unavailable`) when trusted resolvers/stores are not configured or the rule provider cannot supply a rule set.
