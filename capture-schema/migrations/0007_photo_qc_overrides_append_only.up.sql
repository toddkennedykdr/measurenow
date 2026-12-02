-- MN-04 follow-up / 0007: make photo_qc_overrides fully append-only, like roof_edits (Tester LOW-1 at 3ff97c4).
-- 0006 refused UPDATE only; DELETE and TRUNCATE could still wipe the record of who kept a failed photo.
--   * BEFORE DELETE row trigger and BEFORE TRUNCATE statement trigger raise (TRUNCATE ... CASCADE from photos too).
--   * The two foreign keys become ON DELETE RESTRICT (as roof_edits' are), so deleting a photo or a check run that has an
--     override is refused with a clear FK error instead of silently cascading the record away.
-- Retention purges set photos.purged_at and keep rows, so no product path deletes these rows. A future, approved purge job
-- that must remove them would need its own reviewed migration.

CREATE FUNCTION capture.qc_overrides_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'photo_qc_overrides is append-only (provenance log)' USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER photo_qc_overrides_no_delete BEFORE DELETE ON capture.photo_qc_overrides
  FOR EACH ROW EXECUTE FUNCTION capture.qc_overrides_append_only();
CREATE TRIGGER photo_qc_overrides_no_truncate BEFORE TRUNCATE ON capture.photo_qc_overrides
  FOR EACH STATEMENT EXECUTE FUNCTION capture.qc_overrides_append_only();

ALTER TABLE capture.photo_qc_overrides DROP CONSTRAINT photo_qc_overrides_photo_id_fkey;
ALTER TABLE capture.photo_qc_overrides ADD CONSTRAINT photo_qc_overrides_photo_id_fkey
  FOREIGN KEY (photo_id) REFERENCES capture.photos (id) ON DELETE RESTRICT;
ALTER TABLE capture.photo_qc_overrides DROP CONSTRAINT qc_overrides_same_photo_check;
ALTER TABLE capture.photo_qc_overrides ADD CONSTRAINT qc_overrides_same_photo_check
  FOREIGN KEY (photo_id, quality_check_id) REFERENCES capture.photo_quality_checks (photo_id, id) ON DELETE RESTRICT;
