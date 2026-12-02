DROP TABLE IF EXISTS capture.photo_qc_overrides;
DROP FUNCTION IF EXISTS capture.qc_overrides_no_update();
ALTER TABLE capture.photo_quality_checks DROP CONSTRAINT IF EXISTS quality_checks_photo_id_id;
