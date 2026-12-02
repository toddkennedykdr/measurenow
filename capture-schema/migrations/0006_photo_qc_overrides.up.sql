-- MN-04 follow-up / 0006: "Use this photo anyway" provenance.
-- When a photo fails an automatic check and the person on site chooses to keep it, that choice is recorded: which photo,
-- which check run, which checks had failed, who chose, and when. It does not change or hide the quality-check row.
-- Whether an overridden photo may go into a final report is still an open product question (MN-04 Q10); this only records the fact.

-- Lets an override point at a check run of the SAME photo (composite foreign key below).
ALTER TABLE capture.photo_quality_checks ADD CONSTRAINT quality_checks_photo_id_id UNIQUE (photo_id, id);

CREATE TABLE capture.photo_qc_overrides (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  photo_id           uuid NOT NULL REFERENCES capture.photos (id) ON DELETE CASCADE,
  -- The check run the person was looking at. NULL only when the failure is not a photo-qc row (e.g. portrait orientation).
  quality_check_id   uuid,
  override_kind      text NOT NULL DEFAULT 'use_anyway' CHECK (override_kind = 'use_anyway'),
  failed_reasons     text[] NOT NULL CHECK (cardinality(failed_reasons) BETWEEN 1 AND 20),
  overridden_by_ref  text NOT NULL CHECK (overridden_by_ref ~ '^[a-z][a-z_]{1,23}:[A-Za-z0-9_-]{1,64}$'),
  overridden_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT qc_overrides_same_photo_check FOREIGN KEY (photo_id, quality_check_id)
    REFERENCES capture.photo_quality_checks (photo_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX photo_qc_overrides_one_per_check ON capture.photo_qc_overrides (photo_id, quality_check_id)
  WHERE quality_check_id IS NOT NULL;
CREATE UNIQUE INDEX photo_qc_overrides_one_without_check ON capture.photo_qc_overrides (photo_id)
  WHERE quality_check_id IS NULL;

-- The record of who chose what cannot be edited afterwards (rows leave only when their photo is deleted).
CREATE FUNCTION capture.qc_overrides_no_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'photo_qc_overrides rows cannot be changed' USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER photo_qc_overrides_no_update BEFORE UPDATE ON capture.photo_qc_overrides
  FOR EACH ROW EXECUTE FUNCTION capture.qc_overrides_no_update();
