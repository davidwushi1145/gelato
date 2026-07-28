ALTER TABLE oncoloop_run_events
  ADD COLUMN stage_key text,
  ADD COLUMN input_binding_digest text CHECK (input_binding_digest IS NULL OR input_binding_digest ~ '^[0-9a-f]{64}$'),
  ADD COLUMN operation_input_digest text CHECK (operation_input_digest IS NULL OR operation_input_digest ~ '^[0-9a-f]{64}$'),
  ADD COLUMN input_digests jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE UNIQUE INDEX oncoloop_run_events_stage_key_transition_idx
  ON oncoloop_run_events (stage_key, transition)
  WHERE stage_key IS NOT NULL;
