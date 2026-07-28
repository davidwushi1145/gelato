CREATE TABLE oncoloop_runs (
  run_id text PRIMARY KEY,
  input_fingerprint text NOT NULL CHECK (input_fingerprint ~ '^[0-9a-f]{64}$'),
  pipeline_version text NOT NULL,
  scenario_id text NOT NULL,
  case_id text NOT NULL,
  patient_id text NOT NULL,
  landmark_id text NOT NULL,
  objective_id text NOT NULL,
  trusted_time timestamptz NOT NULL,
  current_stage text NOT NULL,
  execution_status text NOT NULL CHECK (execution_status IN ('running', 'completed', 'blocked', 'failed', 'unavailable')),
  failed_stage text,
  error_code text,
  error_retryable boolean,
  revision_round integer NOT NULL DEFAULT 0 CHECK (revision_round >= 0),
  terminal_artifact_ref text,
  terminal_artifact_digest text,
  terminal_artifact_kind text,
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
  execution_epoch bigint NOT NULL DEFAULT 0 CHECK (execution_epoch >= 0),
  current_attempt_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (
    (execution_status = 'completed'
      AND terminal_artifact_ref IS NOT NULL
      AND terminal_artifact_digest IS NOT NULL
      AND terminal_artifact_kind IS NOT NULL
      AND failed_stage IS NULL
      AND error_code IS NULL)
    OR
    (execution_status <> 'completed'
      AND terminal_artifact_ref IS NULL
      AND terminal_artifact_digest IS NULL
      AND terminal_artifact_kind IS NULL)
  )
);

CREATE INDEX oncoloop_runs_status_stage_idx
  ON oncoloop_runs (execution_status, current_stage);

CREATE TABLE oncoloop_run_attempts (
  attempt_id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES oncoloop_runs(run_id) ON DELETE RESTRICT,
  execution_epoch bigint NOT NULL CHECK (execution_epoch > 0),
  runner_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  crash_category text,
  UNIQUE (run_id, execution_epoch)
);

CREATE INDEX oncoloop_run_attempts_run_idx
  ON oncoloop_run_attempts (run_id, started_at);

CREATE TABLE oncoloop_run_events (
  event_id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES oncoloop_runs(run_id) ON DELETE RESTRICT,
  sequence bigint NOT NULL CHECK (sequence > 0),
  stage text NOT NULL,
  transition text NOT NULL CHECK (transition IN ('started', 'completed', 'blocked', 'failed', 'unavailable')),
  technical_status text CHECK (technical_status IN ('completed', 'blocked', 'failed', 'unavailable')),
  component_versions jsonb NOT NULL DEFAULT '{}'::jsonb,
  input_refs jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_refs jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_digests jsonb NOT NULL DEFAULT '{}'::jsonb,
  decision_code text,
  error_code text,
  duration_ms integer CHECK (duration_ms IS NULL OR duration_ms >= 0),
  execution_epoch bigint NOT NULL CHECK (execution_epoch > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (run_id, sequence),
  CHECK ((transition = 'started' AND technical_status IS NULL) OR (transition <> 'started' AND technical_status = transition))
);

CREATE UNIQUE INDEX oncoloop_run_events_one_started_idx
  ON oncoloop_run_events (run_id, stage)
  WHERE transition = 'started';

CREATE UNIQUE INDEX oncoloop_run_events_one_terminal_idx
  ON oncoloop_run_events (run_id, stage)
  WHERE transition IN ('completed', 'blocked', 'failed', 'unavailable');

CREATE TABLE oncoloop_stage_results (
  stage_key text PRIMARY KEY,
  run_id text NOT NULL REFERENCES oncoloop_runs(run_id) ON DELETE RESTRICT,
  stage text NOT NULL,
  input_fingerprint text NOT NULL CHECK (input_fingerprint ~ '^[0-9a-f]{64}$'),
  input_binding_digest text NOT NULL CHECK (input_binding_digest ~ '^[0-9a-f]{64}$'),
  operation_input_digest text NOT NULL CHECK (operation_input_digest ~ '^[0-9a-f]{64}$'),
  technical_status text NOT NULL CHECK (technical_status IN ('completed', 'blocked', 'failed', 'unavailable')),
  safe_outputs jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_refs jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_digests jsonb NOT NULL DEFAULT '{}'::jsonb,
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  retryable boolean NOT NULL DEFAULT false,
  error_code text,
  execution_epoch bigint NOT NULL CHECK (execution_epoch > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX oncoloop_stage_results_run_stage_idx
  ON oncoloop_stage_results (run_id, stage);
