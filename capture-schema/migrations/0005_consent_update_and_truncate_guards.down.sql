-- Restores the 0002 / 0004 behaviour exactly (INSERT-only consent trigger, no TRUNCATE guard).
DROP TRIGGER IF EXISTS roof_edits_no_truncate ON capture.roof_edits;
DROP TRIGGER IF EXISTS capture_sessions_protect_consent ON capture.capture_sessions;
DROP FUNCTION IF EXISTS capture.protect_consent_when_photos_exist();

DROP TRIGGER IF EXISTS photos_require_consent ON capture.photos;
CREATE OR REPLACE FUNCTION capture.require_consent_for_photo() RETURNS trigger LANGUAGE plpgsql AS $$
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
