-- MN-03 follow-up / 0005: close the three LOWs from Tester's review of 6ae8b49.
--   LOW-A: consent could be cleared on a session that already has photos (UPDATE path).
--   LOW-B: a photo could be UPDATEd (session_id + storage_key) onto a session without consent.
--   LOW-C: TRUNCATE bypassed the append-only trigger on roof_edits (row triggers do not fire on TRUNCATE).
-- These are customer-photo consent and provenance guarantees, so they are enforced in the database.

-- LOW-B: the photo consent check now also runs when a photo moves to another session.
CREATE OR REPLACE FUNCTION capture.require_consent_for_photo() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s capture.capture_sessions%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.session_id IS NOT DISTINCT FROM OLD.session_id THEN
    RETURN NEW;  -- unrelated column change: nothing to re-check
  END IF;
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

DROP TRIGGER photos_require_consent ON capture.photos;
CREATE TRIGGER photos_require_consent BEFORE INSERT OR UPDATE OF session_id ON capture.photos
  FOR EACH ROW EXECUTE FUNCTION capture.require_consent_for_photo();

-- LOW-A: while a session has photos, its recorded consent is frozen. The only allowed change is
-- the explicit withdrawal path (consent_withdrawn_at set, status 'withdrawn', consent_given stays true),
-- and a withdrawal cannot be undone. A new consent needs a new session.
CREATE FUNCTION capture.protect_consent_when_photos_exist() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.consent_given AND EXISTS (SELECT 1 FROM capture.photos p WHERE p.session_id = OLD.id) THEN
    IF NOT NEW.consent_given
       OR NEW.consent_at IS DISTINCT FROM OLD.consent_at
       OR NEW.consent_source IS DISTINCT FROM OLD.consent_source
       OR NEW.consent_text_version IS DISTINCT FROM OLD.consent_text_version THEN
      RAISE EXCEPTION 'consent cannot be cleared or changed while photos exist; withdraw it instead'
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.consent_withdrawn_at IS NOT NULL AND NEW.consent_withdrawn_at IS DISTINCT FROM OLD.consent_withdrawn_at THEN
      RAISE EXCEPTION 'a consent withdrawal cannot be undone or altered while photos exist'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER capture_sessions_protect_consent
  BEFORE UPDATE OF consent_given, consent_at, consent_source, consent_text_version, consent_withdrawn_at
  ON capture.capture_sessions
  FOR EACH ROW EXECUTE FUNCTION capture.protect_consent_when_photos_exist();

-- LOW-C: statement-level guard. The row trigger from 0004 does not fire on TRUNCATE (including
-- TRUNCATE ... CASCADE from a referenced table), so add one that does. Reuses the 0004 function,
-- which raises unconditionally.
CREATE TRIGGER roof_edits_no_truncate BEFORE TRUNCATE ON capture.roof_edits
  FOR EACH STATEMENT EXECUTE FUNCTION capture.roof_edits_append_only();
