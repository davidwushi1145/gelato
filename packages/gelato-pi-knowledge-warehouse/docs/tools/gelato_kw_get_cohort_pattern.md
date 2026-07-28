# gelato_kw_get_cohort_pattern

Canonical alias for runtime tool `pi_knowledge_warehouse.get_cohort_pattern`.

All outputs are governed by @gelato/pi-knowledge-warehouse policy and must not expose raw backend identifiers, PHI, or clinical recommendations.

---

## Purpose

Returns a de-identified cohort pattern from the governed in-package fixture store. Cohort patterns represent aggregate statistical observations over patient populations and are used as hypothesis-generating context only.

There is **no live cohort backend**. The tool always serves fixture data. The live-profile branch returns `unavailable` fail-closed before any privacy-gate evaluation.

---

## Backend profiles

| `backend_profile` value | Behaviour |
|---|---|
| `fixture_local` (default) | Returns the governed in-package cohort fixture, subject to privacy gate. |
| `test_controlled` | Returns the in-memory test stub, subject to privacy gate. |
| Any live profile value | Returns `unavailable` immediately. No network call. No privacy-gate evaluation. |

The fail-closed `unavailable` return for live profiles is evaluated **before** the privacy gate, preserving the gate ordering.

---

## Parameters

| Parameter | Type | Required | Description |
|---|---|---|---|
| `pattern_id` | string | Yes | Identifier of the cohort pattern to retrieve. |
| `cohort_size` | integer (0–100 000 000) | Yes | Aggregate cohort size. Used by the privacy gate: must be `≥ MIN_K_ANONYMITY`. |
| `k_anonymity_k` | integer (0–100 000 000) | Yes | K-anonymity parameter. Must be `≥ MIN_K_ANONYMITY` (currently 5) or the call is blocked. |
| `min_cohort_size_enforced` | boolean | Yes | Must be `true`. Signals that the caller has confirmed minimum cohort-size enforcement. Any other value causes a `blocked` response. |
| `backend_profile` | `BackendProfile` | No | Backend selector. Defaults to `fixture_local`. |

Schema is `Closed` (`additionalProperties: false`).

---

## Privacy gate

The privacy gate runs on every fixture-profile response before any data is returned. All three conditions must be satisfied or the tool returns `blocked`:

| Condition | Requirement |
|---|---|
| `k_anonymity_k` | Must be a positive integer and `≥ MIN_K_ANONYMITY` (package constant, currently 5). |
| `min_cohort_size_enforced` | Must be `true`. |
| `cohort_size` | Must meet the minimum cohort size threshold. |

A `blocked` result is a governed terminal state. It is excluded from all model-facing output by hard rule R6 and by `isModelFacingKnowledgeItem`. Audit access via `audit_freshness` is the only permitted consumer of a `blocked` result.

Hard rule R5 (`privacy_class=phi_derived` → `k_anonymity_k ≥ MIN_K_ANONYMITY` + `min_cohort_size_enforced === true`) is enforced at the `hard-rules.ts` seam and at `beforeToolCall`.

---

## Output

| Field | Value | Notes |
|---|---|---|
| `pattern_id` | string | Echoes the requested pattern identifier. |
| `cohort_size` | integer | Aggregate count (de-identified). |
| `k_anonymity_k` | integer | K-anonymity parameter. Always `≥ MIN_K_ANONYMITY` in non-blocked results. |
| `min_cohort_size_enforced` | boolean | Always `true` in non-blocked results. |
| `evidence_role` | `hypothesis_generating` | Always. Hard rule R2 enforces this. |
| `privacy_class` | `phi_derived` | Always. Hard rule R5 enforces the privacy gate. |
| `freshness.storage_mode` | `on_demand_only` | Always. Cohort patterns are served on demand from fixture; this value is enforced regardless of profile. |

Cohort patterns must not be used as causal evidence or as a direct treatment basis. They are hypothesis-generating only and cannot drive clinical recommendations.

---

## Governance

- Output is always `evidence_role: "hypothesis_generating"`. Hard rule R2 enforces this.
- Hard rule R4 (`validity ∈ {retracted, withdrawn}` → cannot drive recommendation) and R5 (phi_derived privacy gate) are enforced at the `hard-rules.ts` seam.
- `blocked` results are excluded from all model-facing queries and from `build_context` assembly.
- No individual patient data, raw EHR records, or re-identifiable cohort trajectories are ever returned.
- `freshness.storage_mode` is always `on_demand_only`; there is no live query path and no live freshness timestamp.

---

## Freshness note

Because there is no live cohort backend, freshness is `storage_mode: "on_demand_only"`. The fixture reflects a governed point-in-time snapshot. When a real de-identified cohort data source becomes available, a live backend will be introduced under a new `*_controlled` profile with the same privacy-gate requirements.

---

## Example (fixture profile)

```json
{
  "tool": "pi_knowledge_warehouse.get_cohort_pattern",
  "params": {
    "pattern_id": "cohort-nsclc-kras-g12c-2024",
    "cohort_size": 100,
    "k_anonymity_k": 5,
    "min_cohort_size_enforced": true
  }
}
```

Returns the governed fixture cohort pattern if it passes the privacy gate. No network call is made regardless of environment configuration.

---

## Example (live profile — always unavailable)

```json
{
  "tool": "pi_knowledge_warehouse.get_cohort_pattern",
  "params": {
    "pattern_id": "cohort-nsclc-kras-g12c-2024",
    "cohort_size": 100,
    "k_anonymity_k": 5,
    "min_cohort_size_enforced": true,
    "backend_profile": "weknora_controlled"
  }
}
```

Returns `unavailable` immediately. No live cohort backend exists. No network call is made.
