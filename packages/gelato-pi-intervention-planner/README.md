# @gelato/pi-intervention-planner

Evidence-bound, candidate-only intervention planning for Gelato.

The package builds a governed planning context, generates candidate packages,
ranks candidate readiness, and applies safety-review revisions. It cannot
approve a candidate, perform clinical safety review, construct a final
recommendation, or place an order. Trusted refs and policy context are supplied
by the host rather than caller-controlled prose.

Runtime tools use the `pi_intervention_planner.*` namespace. Audit-facing
canonical aliases use `gelato_intervention_planner_*`; ONCOLOOP aliases are
deprecated compatibility metadata in the v0.1 preview.

```bash
npm run build:intervention-planner
npm run test:intervention-planner
```
