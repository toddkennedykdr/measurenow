-- MN-06 (part 1) / 0008: the inspector's traces behind each manual-assisted gable build, with the outcome.
-- One row per build request. Append-only, like roof_edits: the inputs behind a measurement are provenance.
-- graph_version is NULL when the build stayed PROVISIONAL (missing inputs or inputs that do not fit the model):
-- in that case no geometry is stored and nothing is guessed.

CREATE TABLE capture.roof_trace_sets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id      uuid NOT NULL REFERENCES capture.capture_sessions (id) ON DELETE RESTRICT,
  graph_version   integer,
  input_kind      text NOT NULL CHECK (input_kind IN ('plan', 'photo')),
  -- pixel or plan-unit polylines tagged with edge class (and photo id for photos); never image bytes
  traces          jsonb NOT NULL CHECK (jsonb_typeof(traces) = 'object' AND octet_length(traces::text) <= 262144),
  status          text NOT NULL CHECK (status IN ('provisional', 'complete')),
  missing         text[] NOT NULL DEFAULT '{}' CHECK (cardinality(missing) <= 20),
  -- blocking, warnings, derived values, partial numbers
  outcome         jsonb NOT NULL CHECK (jsonb_typeof(outcome) = 'object' AND octet_length(outcome::text) <= 65536),
  engine_version  text NOT NULL CHECK (engine_version ~ '^[a-z0-9._-]{1,40}$'),
  created_by_ref  text NOT NULL CHECK (created_by_ref ~ '^[a-z][a-z_]{1,23}:[A-Za-z0-9_-]{1,64}$'),
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT trace_set_graph_version_fk FOREIGN KEY (session_id, graph_version)
    REFERENCES capture.roof_graph_versions (session_id, version) ON DELETE RESTRICT,
  -- complete means geometry exists and nothing was missing; provisional never points at geometry
  CONSTRAINT trace_set_status_matches CHECK (
    (status = 'complete' AND graph_version IS NOT NULL AND cardinality(missing) = 0)
    OR (status = 'provisional' AND graph_version IS NULL))
);
CREATE INDEX roof_trace_sets_session_idx ON capture.roof_trace_sets (session_id, created_at);

CREATE FUNCTION capture.roof_trace_sets_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'roof_trace_sets is append-only (provenance log)' USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER roof_trace_sets_no_update_delete BEFORE UPDATE OR DELETE ON capture.roof_trace_sets
  FOR EACH ROW EXECUTE FUNCTION capture.roof_trace_sets_append_only();
CREATE TRIGGER roof_trace_sets_no_truncate BEFORE TRUNCATE ON capture.roof_trace_sets
  FOR EACH STATEMENT EXECUTE FUNCTION capture.roof_trace_sets_append_only();
