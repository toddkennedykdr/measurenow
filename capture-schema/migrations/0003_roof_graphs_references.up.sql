-- MN-03 / 0003: roof graph snapshots (MN-02 RoofGraph.to_dict JSON) and reference
-- measurements tagged to a photo and to a roof-graph edge.
--
-- Edge identity matches MN-02: an edge is the unordered vertex-id pair, stored sorted
-- (a < b), keyed "a|b" (the same key as roofgeom Measurements.edge_lengths), plus its class.

CREATE TABLE capture.roof_graph_versions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id    uuid NOT NULL REFERENCES capture.capture_sessions (id) ON DELETE RESTRICT,
  version       integer NOT NULL CHECK (version >= 1),
  -- Output of RoofGraph.to_dict(): {"vertices": {...}, "edges": [...], "facets": [...]}
  graph         jsonb NOT NULL CHECK (
                  jsonb_typeof(graph) = 'object'
                  AND graph ?& ARRAY['vertices', 'edges', 'facets']
                  AND octet_length(graph::text) <= 1048576),
  -- Optional snapshot of Measurements.to_dict() for this graph version.
  measurements  jsonb CHECK (measurements IS NULL OR
                  (jsonb_typeof(measurements) = 'object' AND octet_length(measurements::text) <= 1048576)),
  source        text NOT NULL CHECK (source IN ('manual_inspector', 'sfm_fit', 'import', 'system')),
  created_by_ref text NOT NULL CHECK (created_by_ref ~ '^[a-z][a-z_]{1,23}:[A-Za-z0-9_-]{1,64}$'),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT roof_graph_versions_unique UNIQUE (session_id, version)
);

CREATE TABLE capture.reference_measurements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id      uuid NOT NULL,
  photo_id        uuid NOT NULL,                    -- the photo the measured edge is tagged on
  -- Roof-graph edge tag (MN-02 vertex ids, sorted) and its class.
  edge_a          text NOT NULL CHECK (edge_a ~ '^[A-Za-z0-9_.-]{1,64}$'),
  edge_b          text NOT NULL CHECK (edge_b ~ '^[A-Za-z0-9_.-]{1,64}$'),
  edge_class      capture.edge_class NOT NULL,
  edge_key        text GENERATED ALWAYS AS (edge_a || '|' || edge_b) STORED,

  role            text NOT NULL CHECK (role IN
                    ('primary_scale', 'secondary_scale', 'pitch_inclinometer', 'overhang', 'other')),
  value           numeric(10,3) NOT NULL CHECK (value > 0),
  unit            text NOT NULL CHECK (unit IN ('in', 'x12')),   -- inches, or rise per 12 of run
  method          text NOT NULL CHECK (method IN ('tape', 'laser', 'inclinometer', 'other_measured')),
  measured_by_ref text NOT NULL CHECK (measured_by_ref ~ '^[a-z][a-z_]{1,23}:[A-Za-z0-9_-]{1,64}$'),
  measured_at     timestamptz NOT NULL DEFAULT now(),
  graph_version   integer,
  superseded_at   timestamptz,                      -- corrections supersede; history is kept
  notes           text CHECK (length(notes) <= 500),
  created_at      timestamptz NOT NULL DEFAULT now(),

  -- Same-session guarantee: the photo must belong to this session.
  CONSTRAINT reference_photo_same_session FOREIGN KEY (session_id, photo_id)
    REFERENCES capture.photos (session_id, id) ON DELETE RESTRICT,
  CONSTRAINT reference_graph_version_fk FOREIGN KEY (session_id, graph_version)
    REFERENCES capture.roof_graph_versions (session_id, version) ON DELETE RESTRICT,
  CONSTRAINT reference_session_fk FOREIGN KEY (session_id)
    REFERENCES capture.capture_sessions (id) ON DELETE RESTRICT,
  CONSTRAINT reference_edge_sorted CHECK (edge_a COLLATE "C" < edge_b COLLATE "C"),
  CONSTRAINT reference_unit_matches_role CHECK ((role = 'pitch_inclinometer') = (unit = 'x12')),
  CONSTRAINT reference_method_matches_unit CHECK ((unit = 'x12') = (method = 'inclinometer')),
  CONSTRAINT reference_pitch_range CHECK (unit <> 'x12' OR value <= 36),
  CONSTRAINT reference_length_range CHECK (unit <> 'in' OR value <= 12000),   -- 1000 ft in inches
  CONSTRAINT reference_superseded_after CHECK (superseded_at IS NULL OR superseded_at >= measured_at)
);

-- At most one live primary and one live secondary scale reference per session.
CREATE UNIQUE INDEX reference_one_primary
  ON capture.reference_measurements (session_id) WHERE role = 'primary_scale' AND superseded_at IS NULL;
CREATE UNIQUE INDEX reference_one_secondary
  ON capture.reference_measurements (session_id) WHERE role = 'secondary_scale' AND superseded_at IS NULL;
-- The second reference must be a different edge (independent check): no two live
-- length references on one edge.
CREATE UNIQUE INDEX reference_distinct_length_edges
  ON capture.reference_measurements (session_id, edge_key) WHERE unit = 'in' AND superseded_at IS NULL;
CREATE INDEX reference_photo_idx ON capture.reference_measurements (photo_id);
CREATE INDEX reference_edge_idx  ON capture.reference_measurements (session_id, edge_key);
