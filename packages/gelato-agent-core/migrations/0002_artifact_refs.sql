CREATE TABLE oncoloop_artifacts (
  artifact_ref text PRIMARY KEY,
  ref_lookup_key text NOT NULL UNIQUE,
  ref_kind text NOT NULL,
  artifact_kind text NOT NULL,
  schema_version text NOT NULL,
  semantic_digest text NOT NULL CHECK (semantic_digest ~ '^[0-9a-f]{64}$'),
  binding_digest text NOT NULL CHECK (binding_digest ~ '^[0-9a-f]{64}$'),
  exact_storage_digest text NOT NULL CHECK (exact_storage_digest ~ '^[0-9a-f]{64}$'),
  canonical_text text NOT NULL,
  query_projection jsonb NOT NULL,
  first_created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX oncoloop_artifacts_kind_digest_idx
  ON oncoloop_artifacts (artifact_kind, semantic_digest);

CREATE TABLE oncoloop_stage_artifact_outputs (
  origin_stage_key text NOT NULL,
  output_slot text NOT NULL,
  run_id text NOT NULL REFERENCES oncoloop_runs(run_id) ON DELETE RESTRICT,
  attempt_id text NOT NULL REFERENCES oncoloop_run_attempts(attempt_id) ON DELETE RESTRICT,
  artifact_ref text NOT NULL REFERENCES oncoloop_artifacts(artifact_ref) ON DELETE RESTRICT,
  expected_kind text NOT NULL,
  expected_digest text NOT NULL CHECK (expected_digest ~ '^[0-9a-f]{64}$'),
  expected_binding_digest text NOT NULL CHECK (expected_binding_digest ~ '^[0-9a-f]{64}$'),
  input_binding_digest text NOT NULL CHECK (input_binding_digest ~ '^[0-9a-f]{64}$'),
  execution_epoch bigint NOT NULL CHECK (execution_epoch > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (origin_stage_key, output_slot)
);

CREATE INDEX oncoloop_stage_artifact_outputs_ref_idx
  ON oncoloop_stage_artifact_outputs (artifact_ref);

CREATE INDEX oncoloop_stage_artifact_outputs_run_idx
  ON oncoloop_stage_artifact_outputs (run_id, origin_stage_key);

CREATE TABLE oncoloop_artifact_revocations (
  artifact_ref text PRIMARY KEY REFERENCES oncoloop_artifacts(artifact_ref) ON DELETE RESTRICT,
  semantic_digest text NOT NULL CHECK (semantic_digest ~ '^[0-9a-f]{64}$'),
  revoked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reason_code text NOT NULL
);
