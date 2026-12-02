-- MN-03 / 0004: provenance of manual edits to a roof graph. Append-only audit log:
-- who/what source, before/after values, when. Maps onto MN-02 VertexEdit
-- (vertex, old, new, source) and covers edge-class, facet and value overrides.

CREATE TABLE capture.roof_edits (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id     uuid NOT NULL REFERENCES capture.capture_sessions (id) ON DELETE RESTRICT,
  graph_version  integer NOT NULL,                  -- graph version the edit produced
  edit_kind      text NOT NULL CHECK (edit_kind IN
                   ('vertex_move', 'edge_class_change', 'edge_add', 'edge_remove',
                    'facet_change', 'value_override')),
  -- vertex id, edge key "a|b", facet id, or a named value
  target_key     text NOT NULL CHECK (length(target_key) BETWEEN 1 AND 140),
  before_value   jsonb CHECK (before_value IS NULL OR octet_length(before_value::text) <= 16384),
  after_value    jsonb CHECK (after_value  IS NULL OR octet_length(after_value::text)  <= 16384),
  -- Mirrors MN-02 VertexEdit.source (default "manual" there = inspector_manual here).
  source         text NOT NULL CHECK (source IN
                   ('inspector_manual', 'ai_suggestion_accepted', 'sfm_fit', 'import', 'system')),
  -- Opaque actor ('user:42', 'service:sfm-worker'); never a person's name.
  actor_ref      text NOT NULL CHECK (actor_ref ~ '^[a-z][a-z_]{1,23}:[A-Za-z0-9_-]{1,64}$'),
  photo_id       uuid,                              -- photo the edit was made against, if any
  reason         text CHECK (length(reason) <= 500),
  created_at     timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT edit_graph_version_fk FOREIGN KEY (session_id, graph_version)
    REFERENCES capture.roof_graph_versions (session_id, version) ON DELETE RESTRICT,
  CONSTRAINT edit_photo_same_session FOREIGN KEY (session_id, photo_id)
    REFERENCES capture.photos (session_id, id) ON DELETE RESTRICT,
  CONSTRAINT edit_before_after_shape CHECK (
    CASE edit_kind
      WHEN 'edge_add'    THEN before_value IS NULL AND after_value IS NOT NULL
      WHEN 'edge_remove' THEN before_value IS NOT NULL AND after_value IS NULL
      ELSE before_value IS NOT NULL AND after_value IS NOT NULL
    END),
  -- vertex_move: [x, y, z] arrays of three numbers (feet), like MN-02 vertices
  CONSTRAINT edit_vertex_move_xyz CHECK (
    edit_kind <> 'vertex_move' OR (
      jsonb_typeof(before_value) = 'array' AND jsonb_array_length(before_value) = 3
      AND jsonb_typeof(after_value) = 'array' AND jsonb_array_length(after_value) = 3)),
  CONSTRAINT edit_edge_target_key CHECK (
    edit_kind NOT IN ('edge_class_change', 'edge_add', 'edge_remove')
    OR target_key ~ '^[A-Za-z0-9_.-]{1,64}[|][A-Za-z0-9_.-]{1,64}$')
);
CREATE INDEX roof_edits_session_idx ON capture.roof_edits (session_id, created_at);
CREATE INDEX roof_edits_target_idx  ON capture.roof_edits (session_id, target_key);

CREATE FUNCTION capture.roof_edits_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'roof_edits is append-only (provenance log)' USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER roof_edits_no_update_delete BEFORE UPDATE OR DELETE ON capture.roof_edits
  FOR EACH ROW EXECUTE FUNCTION capture.roof_edits_append_only();
