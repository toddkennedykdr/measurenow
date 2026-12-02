-- MN-03 / 0002: original photos (object-storage pointers only), EXIF, per-shot protocol
-- fields and automatic quality checks (doc 04). No image bytes or base64 in Postgres.

CREATE TYPE capture.shot_kind AS ENUM ('standard', 'extra_ground', 'drone_nadir', 'drone_oblique');

CREATE TABLE capture.photos (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id            uuid NOT NULL REFERENCES capture.capture_sessions (id) ON DELETE RESTRICT,

  -- Protocol (doc 04): shots 1..8 walk clockwise from the street.
  shot_kind             capture.shot_kind NOT NULL DEFAULT 'standard',
  shot_no               smallint,
  shot_code             text,
  attempt               smallint NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 20),
  is_current            boolean NOT NULL DEFAULT true,   -- false once a retake replaced it; originals are kept

  -- Object storage pointer. The original file is stored untouched (EXIF kept).
  storage_bucket        text NOT NULL CHECK (storage_bucket ~ '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$'),
  storage_key           text NOT NULL,
  sha256                text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size             bigint NOT NULL CHECK (byte_size > 0 AND byte_size <= 104857600),  -- 100 MiB
  content_type          text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/heic', 'image/heif')),
  width_px              integer CHECK (width_px  BETWEEN 1 AND 30000),
  height_px             integer CHECK (height_px BETWEEN 1 AND 30000),

  -- Capture details from the guided flow (all optional, all bounded).
  lens_used             text NOT NULL DEFAULT 'unknown'
                          CHECK (lens_used IN ('main_1x', 'ultra_wide', 'telephoto', 'digital_zoom', 'unknown')),
  orientation_landscape boolean,
  camera_height_ft      numeric(5,1) CHECK (camera_height_ft > 0 AND camera_height_ft <= 400),
  subject_distance_ft   numeric(6,1) CHECK (subject_distance_ft > 0 AND subject_distance_ft <= 1000),
  roof_width_frame_pct  numeric(5,2) CHECK (roof_width_frame_pct >= 0 AND roof_width_frame_pct <= 100),

  captured_at           timestamptz,
  uploaded_at           timestamptz NOT NULL DEFAULT now(),
  created_by_ref        text CHECK (created_by_ref IS NULL OR created_by_ref ~ '^[a-z][a-z_]{1,23}:[A-Za-z0-9_-]{1,64}$'),
  -- Set when the original was deleted from object storage under the retention policy.
  purged_at             timestamptz,

  CONSTRAINT photos_shot_consistent CHECK (
    (shot_kind = 'standard'
       AND shot_no IS NOT NULL AND shot_no BETWEEN 1 AND 8
       AND shot_code = (ARRAY['front', 'front_right_corner', 'right', 'rear_right_corner',
                              'rear', 'rear_left_corner', 'left', 'front_left_corner'])[shot_no])
    OR (shot_kind <> 'standard' AND shot_no IS NULL AND shot_code IS NULL)
  ),
  -- Keys are derived from ids and a fixed layout (see README "Object storage key layout").
  -- The pattern also makes base64 / data: URIs / overlong strings impossible.
  CONSTRAINT photos_key_layout CHECK (
    length(storage_key) <= 256
    AND storage_key ~ '^captures/(dev|test|prod)/[0-9]{4}/[0-9a-f-]{36}/orig/[0-9a-f-]{36}\.(jpg|jpeg|heic|heif)$'
    AND storage_key LIKE 'captures/%/' || session_id::text || '/orig/' || id::text || '.%'
  ),
  CONSTRAINT photos_key_matches_type CHECK (
    (content_type = 'image/jpeg' AND storage_key ~ '\.(jpg|jpeg)$')
    OR (content_type IN ('image/heic', 'image/heif') AND storage_key ~ '\.(heic|heif)$')
  ),
  CONSTRAINT photos_unique_object UNIQUE (storage_bucket, storage_key),
  CONSTRAINT photos_unique_content_per_session UNIQUE (session_id, sha256),
  CONSTRAINT photos_session_id_id UNIQUE (session_id, id)  -- target for composite FKs (same-session guarantee)
);

CREATE UNIQUE INDEX photos_one_current_standard_shot
  ON capture.photos (session_id, shot_no) WHERE shot_kind = 'standard' AND is_current;
CREATE UNIQUE INDEX photos_attempt_unique
  ON capture.photos (session_id, shot_no, attempt) WHERE shot_kind = 'standard';
CREATE INDEX photos_session_idx ON capture.photos (session_id, shot_kind, shot_no);

-- Photos need a consenting, non-withdrawn session.
CREATE FUNCTION capture.require_consent_for_photo() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s capture.capture_sessions%ROWTYPE;
BEGIN
  SELECT * INTO s FROM capture.capture_sessions WHERE id = NEW.session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown capture session' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NOT s.consent_given OR s.consent_withdrawn_at IS NOT NULL THEN
    RAISE EXCEPTION 'customer consent is required before photos can be stored'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER photos_require_consent BEFORE INSERT ON capture.photos
  FOR EACH ROW EXECUTE FUNCTION capture.require_consent_for_photo();

-- EXIF: structured key fields plus the raw tag dump (capped JSON, never binary).
CREATE TABLE capture.photo_exif (
  photo_id              uuid PRIMARY KEY REFERENCES capture.photos (id) ON DELETE CASCADE,
  exif_present          boolean NOT NULL,
  make                  text CHECK (length(make) <= 128),
  model                 text CHECK (length(model) <= 128),
  lens_model            text CHECK (length(lens_model) <= 128),
  software              text CHECK (length(software) <= 128),
  focal_length_mm       numeric(7,2) CHECK (focal_length_mm > 0),
  focal_length_35mm     numeric(7,2) CHECK (focal_length_35mm > 0),
  digital_zoom_ratio    numeric(6,3) CHECK (digital_zoom_ratio > 0),   -- NULL when absent (doc 04: 1 or absent = OK)
  f_number              numeric(5,2) CHECK (f_number > 0),
  exposure_time_s       numeric(10,6) CHECK (exposure_time_s > 0),
  iso                   integer CHECK (iso > 0),
  orientation           smallint CHECK (orientation BETWEEN 1 AND 8),
  image_width_px        integer CHECK (image_width_px BETWEEN 1 AND 30000),
  image_height_px       integer CHECK (image_height_px BETWEEN 1 AND 30000),
  datetime_original     timestamp,                                      -- camera local time, as in EXIF
  offset_time           text CHECK (offset_time ~ '^[+-][0-9]{2}:[0-9]{2}$'),
  -- GPS locates a customer's home: treat as personal data (see README retention notes).
  gps_lat               double precision CHECK (gps_lat BETWEEN -90 AND 90),
  gps_lon               double precision CHECK (gps_lon BETWEEN -180 AND 180),
  gps_alt_m             double precision CHECK (gps_alt_m BETWEEN -1000 AND 20000),
  raw                   jsonb NOT NULL DEFAULT '{}'::jsonb
                          CHECK (jsonb_typeof(raw) = 'object' AND octet_length(raw::text) <= 65536),
  extractor             text CHECK (length(extractor) <= 64),
  extracted_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT exif_gps_pair CHECK ((gps_lat IS NULL) = (gps_lon IS NULL)),
  CONSTRAINT exif_absent_means_empty CHECK (
    exif_present OR (raw = '{}'::jsonb AND focal_length_mm IS NULL AND image_width_px IS NULL
                     AND gps_lat IS NULL AND make IS NULL AND model IS NULL)
  )
);

-- Automatic per-photo quality checks (doc 04 table). One row per run so threshold
-- changes can be re-evaluated; NULL means "not evaluated".
CREATE TABLE capture.photo_quality_checks (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  photo_id                uuid NOT NULL REFERENCES capture.photos (id) ON DELETE CASCADE,
  thresholds_version      text NOT NULL CHECK (length(thresholds_version) BETWEEN 1 AND 64),
  checked_at              timestamptz NOT NULL DEFAULT now(),
  blur_laplacian_var      numeric(12,3) CHECK (blur_laplacian_var >= 0),
  blur_pass               boolean,
  clipped_highlight_pct   numeric(5,2) CHECK (clipped_highlight_pct BETWEEN 0 AND 100),
  exposure_pass           boolean,
  long_edge_px            integer CHECK (long_edge_px > 0),
  resolution_pass         boolean,
  focal_length_ok         boolean,
  exif_pass               boolean,
  roof_edge_sides         smallint CHECK (roof_edge_sides BETWEEN 0 AND 4),
  sky_above_ridge         boolean,
  visibility_pass         boolean,
  overlap_prev_matches    integer CHECK (overlap_prev_matches >= 0),
  overlap_pass            boolean,
  overall_status          text NOT NULL CHECK (overall_status IN ('pass', 'warn', 'fail')),
  fail_reasons            text[] NOT NULL DEFAULT '{}' CHECK (cardinality(fail_reasons) <= 20),
  processing_ms           integer CHECK (processing_ms >= 0),
  CONSTRAINT quality_pass_has_no_reasons CHECK (overall_status <> 'pass' OR cardinality(fail_reasons) = 0)
);
CREATE INDEX photo_quality_checks_photo_idx ON capture.photo_quality_checks (photo_id, checked_at DESC);

-- The single consolidated recapture request (doc 04, coverage rule).
CREATE TABLE capture.recapture_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id    uuid NOT NULL REFERENCES capture.capture_sessions (id) ON DELETE RESTRICT,
  items         jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array' AND octet_length(items::text) <= 8192),
  requested_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz,
  CONSTRAINT recapture_resolved_after_request CHECK (resolved_at IS NULL OR resolved_at >= requested_at)
);
CREATE INDEX recapture_requests_session_idx ON capture.recapture_requests (session_id);
