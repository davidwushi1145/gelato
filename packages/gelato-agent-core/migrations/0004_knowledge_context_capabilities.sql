DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM oncoloop_artifacts
    WHERE artifact_kind = 'knowledge_context'
  ) THEN
    RAISE EXCEPTION 'ONCOLOOP_KNOWLEDGE_CONTEXT_LEGACY_ROWS_PRESENT'
      USING ERRCODE = 'P0001';
  END IF;
END
$$;

CREATE TABLE oncoloop_knowledge_context_artifacts (
  artifact_digest text PRIMARY KEY CHECK (artifact_digest ~ '^[0-9a-f]{64}$'),
  schema_version text NOT NULL CHECK (schema_version = 'knowledge_context_artifact.v1'),
  canonical_body jsonb NOT NULL,
  authenticity_metadata jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (canonical_body->'digest'->>'value' = artifact_digest),
  CHECK (canonical_body->>'schema_version' = schema_version),
  CHECK (authenticity_metadata = canonical_body->'authenticity')
);

CREATE TABLE oncoloop_knowledge_context_refs (
  ref_lookup_hash text PRIMARY KEY
    CHECK (ref_lookup_hash ~ '^hmac-sha256:[0-9a-f]{64}$'),
  artifact_digest text NOT NULL
    REFERENCES oncoloop_knowledge_context_artifacts(artifact_digest) ON DELETE RESTRICT,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > issued_at),
  replay_mode text NOT NULL CHECK (replay_mode IN ('one_time', 'idempotent')),
  idempotency_key text,
  replay_reserved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (
    (replay_mode = 'one_time' AND idempotency_key IS NULL)
    OR
    (replay_mode = 'idempotent' AND idempotency_key IS NOT NULL)
  ),
  CHECK (replay_reserved_at IS NULL OR replay_mode = 'one_time')
);

CREATE INDEX oncoloop_knowledge_context_refs_artifact_idx
  ON oncoloop_knowledge_context_refs (artifact_digest);

CREATE INDEX oncoloop_knowledge_context_refs_expiry_idx
  ON oncoloop_knowledge_context_refs (expires_at)
  WHERE replay_reserved_at IS NULL;

CREATE TABLE oncoloop_knowledge_context_ref_revocations (
  ref_lookup_hash text PRIMARY KEY
    REFERENCES oncoloop_knowledge_context_refs(ref_lookup_hash) ON DELETE RESTRICT,
  revoked_at timestamptz NOT NULL,
  reason_code text NOT NULL CHECK (reason_code ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')
);

CREATE TABLE oncoloop_knowledge_context_artifact_revocations (
  artifact_digest text PRIMARY KEY
    REFERENCES oncoloop_knowledge_context_artifacts(artifact_digest) ON DELETE RESTRICT,
  revoked_at timestamptz NOT NULL,
  reason_code text NOT NULL CHECK (reason_code ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')
);

CREATE TABLE oncoloop_knowledge_context_audit (
  audit_event_id text PRIMARY KEY
    CHECK (audit_event_id ~ '^kcaud_v1_[A-Za-z0-9_-]{22}$'),
  event_name text NOT NULL CHECK (event_name IN (
    'knowledge_context_ref_issued',
    'knowledge_context_ref_resolved',
    'knowledge_context_ref_rejected',
    'knowledge_context_ref_revoked',
    'knowledge_context_artifact_revoked'
  )),
  occurred_at timestamptz NOT NULL,
  ref_lookup_hash text CHECK (
    ref_lookup_hash IS NULL OR ref_lookup_hash ~ '^hmac-sha256:[0-9a-f]{64}$'
  ),
  artifact_digest text CHECK (
    artifact_digest IS NULL OR artifact_digest ~ '^[0-9a-f]{64}$'
  ),
  closed_code text,
  safe_message text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (closed_code IS NULL OR closed_code ~ '^[A-Z][A-Z0-9_]{0,127}$'),
  CHECK (closed_code IS NULL OR closed_code IN (
    'ARTIFACT_REF_MALFORMED', 'ARTIFACT_REF_NOT_FOUND', 'ARTIFACT_REF_REVOKED',
    'ARTIFACT_DIGEST_REVOKED', 'ARTIFACT_REF_EXPIRED', 'ARTIFACT_REF_REPLAYED',
    'ARTIFACT_SCOPE_MISMATCH', 'ARTIFACT_SCHEMA_MISMATCH', 'ARTIFACT_HASH_MISMATCH',
    'ARTIFACT_HMAC_MISMATCH', 'ARTIFACT_POLICY_VERSION_MISMATCH',
    'ARTIFACT_UNSAFE_PAYLOAD', 'ARTIFACT_INTERNAL_ERROR'
  )),
  CHECK (safe_message IS NULL OR length(safe_message) BETWEEN 1 AND 160),
  CHECK (
    (event_name = 'knowledge_context_ref_issued' AND closed_code IS NULL AND safe_message = 'knowledge context ref issued') OR
    (event_name = 'knowledge_context_ref_resolved' AND closed_code IS NULL AND safe_message = 'knowledge context ref resolved') OR
    (event_name = 'knowledge_context_ref_revoked' AND closed_code IS NULL AND safe_message = 'knowledge context ref revoked') OR
    (event_name = 'knowledge_context_artifact_revoked' AND closed_code IS NULL AND safe_message = 'knowledge context artifact revoked') OR
    (event_name = 'knowledge_context_ref_rejected' AND closed_code IS NOT NULL AND safe_message = CASE closed_code
      WHEN 'ARTIFACT_REF_MALFORMED' THEN 'knowledge context ref is malformed'
      WHEN 'ARTIFACT_REF_NOT_FOUND' THEN 'knowledge context ref was not found'
      WHEN 'ARTIFACT_REF_REVOKED' THEN 'knowledge context ref is revoked'
      WHEN 'ARTIFACT_DIGEST_REVOKED' THEN 'knowledge context artifact digest is revoked'
      WHEN 'ARTIFACT_REF_EXPIRED' THEN 'knowledge context ref is expired'
      WHEN 'ARTIFACT_REF_REPLAYED' THEN 'knowledge context one-time ref has already been reserved'
      WHEN 'ARTIFACT_SCOPE_MISMATCH' THEN 'knowledge context scope does not match runtime'
      WHEN 'ARTIFACT_SCHEMA_MISMATCH' THEN 'knowledge context artifact schema is unsupported'
      WHEN 'ARTIFACT_HASH_MISMATCH' THEN 'knowledge context artifact integrity check failed'
      WHEN 'ARTIFACT_HMAC_MISMATCH' THEN 'knowledge context artifact authenticity check failed'
      WHEN 'ARTIFACT_POLICY_VERSION_MISMATCH' THEN 'knowledge context policy version is unsupported'
      WHEN 'ARTIFACT_UNSAFE_PAYLOAD' THEN 'knowledge context artifact payload is unsafe'
      WHEN 'ARTIFACT_INTERNAL_ERROR' THEN 'knowledge context persistence is unavailable'
    END)
  )
);

CREATE INDEX oncoloop_knowledge_context_audit_event_idx
  ON oncoloop_knowledge_context_audit (event_name, occurred_at);

CREATE INDEX oncoloop_knowledge_context_audit_code_idx
  ON oncoloop_knowledge_context_audit (closed_code, occurred_at)
  WHERE closed_code IS NOT NULL;

CREATE FUNCTION oncoloop_reject_knowledge_context_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ONCOLOOP_KNOWLEDGE_CONTEXT_IMMUTABLE';
END
$$;

CREATE FUNCTION oncoloop_guard_knowledge_context_ref_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.ref_lookup_hash <> OLD.ref_lookup_hash
    OR NEW.artifact_digest <> OLD.artifact_digest
    OR NEW.issued_at <> OLD.issued_at
    OR NEW.expires_at <> OLD.expires_at
    OR NEW.replay_mode <> OLD.replay_mode
    OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
    OR NEW.created_at <> OLD.created_at
    OR OLD.replay_reserved_at IS NOT NULL
    OR NEW.replay_reserved_at IS NULL THEN
    RAISE EXCEPTION 'ONCOLOOP_KNOWLEDGE_CONTEXT_REF_IMMUTABLE';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER oncoloop_knowledge_context_artifacts_immutable
  BEFORE UPDATE OR DELETE ON oncoloop_knowledge_context_artifacts
  FOR EACH ROW EXECUTE FUNCTION oncoloop_reject_knowledge_context_mutation();

CREATE TRIGGER oncoloop_knowledge_context_refs_monotonic
  BEFORE UPDATE ON oncoloop_knowledge_context_refs
  FOR EACH ROW EXECUTE FUNCTION oncoloop_guard_knowledge_context_ref_update();

CREATE TRIGGER oncoloop_knowledge_context_refs_no_delete
  BEFORE DELETE ON oncoloop_knowledge_context_refs
  FOR EACH ROW EXECUTE FUNCTION oncoloop_reject_knowledge_context_mutation();

CREATE TRIGGER oncoloop_knowledge_context_ref_revocations_immutable
  BEFORE UPDATE OR DELETE ON oncoloop_knowledge_context_ref_revocations
  FOR EACH ROW EXECUTE FUNCTION oncoloop_reject_knowledge_context_mutation();

CREATE TRIGGER oncoloop_knowledge_context_artifact_revocations_immutable
  BEFORE UPDATE OR DELETE ON oncoloop_knowledge_context_artifact_revocations
  FOR EACH ROW EXECUTE FUNCTION oncoloop_reject_knowledge_context_mutation();

CREATE TRIGGER oncoloop_knowledge_context_audit_append_only
  BEFORE UPDATE OR DELETE ON oncoloop_knowledge_context_audit
  FOR EACH ROW EXECUTE FUNCTION oncoloop_reject_knowledge_context_mutation();
