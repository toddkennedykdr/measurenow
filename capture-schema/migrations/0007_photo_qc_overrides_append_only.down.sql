-- Restores the 0006 behaviour exactly (UPDATE-only guard, cascading foreign keys).
ALTER TABLE capture.photo_qc_overrides DROP CONSTRAINT qc_overrides_same_photo_check;
ALTER TABLE capture.photo_qc_overrides ADD CONSTRAINT qc_overrides_same_photo_check
  FOREIGN KEY (photo_id, quality_check_id) REFERENCES capture.photo_quality_checks (photo_id, id) ON DELETE CASCADE;
ALTER TABLE capture.photo_qc_overrides DROP CONSTRAINT photo_qc_overrides_photo_id_fkey;
ALTER TABLE capture.photo_qc_overrides ADD CONSTRAINT photo_qc_overrides_photo_id_fkey
  FOREIGN KEY (photo_id) REFERENCES capture.photos (id) ON DELETE CASCADE;
DROP TRIGGER IF EXISTS photo_qc_overrides_no_truncate ON capture.photo_qc_overrides;
DROP TRIGGER IF EXISTS photo_qc_overrides_no_delete ON capture.photo_qc_overrides;
DROP FUNCTION IF EXISTS capture.qc_overrides_append_only();
