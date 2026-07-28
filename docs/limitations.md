# Capabilities and limitations

| Area | Implemented in the research preview | Not claimed |
| --- | --- | --- |
| Longitudinal evidence | governed timeline/features and bound snapshots | clinical completeness or correctness |
| Knowledge evidence | provenance-aware adapters and source bindings | exhaustive or always-current guidance |
| Planning | candidate generation, ranking, safety-driven revision | treatment recommendation or prescribing |
| Safety | deterministic checks and fail-closed contract gates | replacement for clinician/pharmacist review |
| Jurisdiction | regional-guideline feasibility proxy | hospital inventory, formulary, payer or legal approval |
| Integrity | canonicalization, refs, digests, immutable audit records | tamper-proof operation outside a secured host |
| Runtime | TypeScript packages and optional PostgreSQL host | production readiness, availability or scalability SLA |
| Demo | deterministic two-case synthetic, no-network run | validation on real patients or real hospitals |

The preview has not been prospectively or retrospectively validated for
clinical accuracy, safety, fairness, calibration, utility, or workflow impact.
It has no medical-device clearance, privacy certification, or regulatory
approval. External model and retrieval behavior can change independently.

Gelato is a framework for studying contracts and evidence flow. It is not an
autonomous agent for diagnosis, treatment, prescribing, or order entry.
