-- MN-03 / 0001: capture sessions, roof class, consent, property-level split.
-- Everything lives in its own Postgres schema "capture" so it cannot collide with
-- the Node app's tables in "public". Nothing here references the app's tables.
-- Local/dev only until Todd and Tech approve a prod rollout (see README).

-- (migrate.py creates the schema and capture.capture_schema_migrations before running this file.)

-- Roof class used to split evaluation metrics (doc 06). Keep in sync with README.
CREATE TYPE capture.roof_class AS ENUM
  ('gable', 'hip', 'l_gable', 'cross_gable', 'gambrel', 'shed', 'flat', 'complex', 'other', 'unknown');

-- Edge classes: MUST equal MN-02 roofgeom.EDGE_CLASSES (asserted by a test).
CREATE TYPE capture.edge_class AS ENUM
  ('eave', 'rake', 'ridge', 'hip', 'valley', 'flashing');

CREATE TYPE capture.session_status AS ENUM
  ('draft', 'capturing', 'submitted', 'manual_review', 'complete', 'withdrawn');

-- Report label per the finish rule in doc 04. "verified" additionally needs a primary
-- scale reference; that cross-table rule is enforced in the app/MN-10, not here.
CREATE TYPE capture.report_label AS ENUM ('provisional', 'verified');

CREATE FUNCTION capture.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE TABLE capture.capture_sessions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Opaque property id: sha256 hex of the normalised address plus a server-side salt.
  -- NEVER the address itself (doc 06: "property ID (hashed)"). Train/held-out
  -- splitting is per property_key.
  property_key          text NOT NULL CHECK (property_key ~ '^[0-9a-f]{64}$'),

  roof_class            capture.roof_class NOT NULL DEFAULT 'unknown',
  roof_class_source     text NOT NULL DEFAULT 'unset'
                          CHECK (roof_class_source IN ('unset', 'inspector', 'ai_suggested', 'derived')),

  status                capture.session_status NOT NULL DEFAULT 'draft',
  report_label          capture.report_label,
  dataset_split         text NOT NULL DEFAULT 'unassigned'
                          CHECK (dataset_split IN ('unassigned', 'train', 'dev', 'heldout')),

  protocol_version      text NOT NULL DEFAULT 'v0.1' CHECK (length(protocol_version) BETWEEN 1 AND 32),
  capture_mode          text NOT NULL DEFAULT 'phone_ground'
                          CHECK (capture_mode IN ('phone_ground', 'drone', 'mixed', 'homeowner_ground')),
  capture_device_model  text CHECK (capture_device_model IS NULL OR length(capture_device_model) <= 128),
  -- small free-form conditions (lighting, weather, notes); capped, never photo data
  capture_conditions    jsonb NOT NULL DEFAULT '{}'::jsonb
                          CHECK (jsonb_typeof(capture_conditions) = 'object'
                                 AND octet_length(capture_conditions::text) <= 8192),

  -- Safety rule 1 of doc 04: ground or drone only. Recorded when the capturer
  -- acknowledged the ground-only rule in the app.
  ground_safety_ack_at  timestamptz,

  -- Consent (customer photos). consent_given=false means no consent fields at all.
  consent_given         boolean NOT NULL DEFAULT false,
  consent_at            timestamptz,
  consent_source        text CHECK (consent_source IN
                          ('in_app_checkbox', 'signed_form', 'verbal_recorded', 'staff_attested')),
  consent_text_version  text CHECK (consent_text_version IS NULL OR length(consent_text_version) BETWEEN 1 AND 64),
  consent_withdrawn_at  timestamptz,

  started_at            timestamptz,
  submitted_at          timestamptz,

  -- Opaque actor reference, e.g. 'user:123' or 'service:capture-api'. Never a name.
  created_by_ref        text CHECK (created_by_ref IS NULL OR created_by_ref ~ '^[a-z][a-z_]{1,23}:[A-Za-z0-9_-]{1,64}$'),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT consent_fields_complete CHECK (
    (consent_given AND consent_at IS NOT NULL AND consent_source IS NOT NULL
        AND consent_text_version IS NOT NULL)
    OR (NOT consent_given AND consent_at IS NULL AND consent_source IS NULL
        AND consent_text_version IS NULL AND consent_withdrawn_at IS NULL)
  ),
  -- Consent is required before anything leaves draft.
  CONSTRAINT consent_required_after_draft CHECK (status = 'draft' OR consent_given),
  CONSTRAINT ground_ack_required_after_draft CHECK (status = 'draft' OR ground_safety_ack_at IS NOT NULL),
  CONSTRAINT withdrawn_means_withdrawn_status CHECK (consent_withdrawn_at IS NULL OR status = 'withdrawn'),
  CONSTRAINT withdrawn_after_consent CHECK (consent_withdrawn_at IS NULL OR consent_withdrawn_at >= consent_at),
  CONSTRAINT label_only_after_submit CHECK (report_label IS NULL OR status IN ('submitted', 'manual_review', 'complete')),
  CONSTRAINT roof_class_source_consistent CHECK (roof_class = 'unknown' OR roof_class_source <> 'unset'),
  CONSTRAINT submitted_after_started CHECK (submitted_at IS NULL OR started_at IS NULL OR submitted_at >= started_at)
);

CREATE INDEX capture_sessions_property_key_idx ON capture.capture_sessions (property_key);
CREATE INDEX capture_sessions_status_idx       ON capture.capture_sessions (status);
CREATE INDEX capture_sessions_split_idx        ON capture.capture_sessions (dataset_split, roof_class);
CREATE INDEX capture_sessions_created_at_idx   ON capture.capture_sessions (created_at DESC);

CREATE TRIGGER capture_sessions_touch BEFORE UPDATE ON capture.capture_sessions
  FOR EACH ROW EXECUTE FUNCTION capture.touch_updated_at();

-- Property-level split: all sessions of one property must share one assigned split,
-- so a property can never straddle train and held-out.
CREATE FUNCTION capture.enforce_property_split() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.dataset_split <> 'unassigned' AND EXISTS (
       SELECT 1 FROM capture.capture_sessions s
        WHERE s.property_key = NEW.property_key
          AND s.id <> NEW.id
          AND s.dataset_split <> 'unassigned'
          AND s.dataset_split <> NEW.dataset_split) THEN
    RAISE EXCEPTION 'property already assigned to a different dataset split'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER capture_sessions_property_split
  BEFORE INSERT OR UPDATE OF dataset_split, property_key ON capture.capture_sessions
  FOR EACH ROW EXECUTE FUNCTION capture.enforce_property_split();
