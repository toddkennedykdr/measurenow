-- Reverses 0001. The (empty) schema and the migrations bookkeeping table are kept
-- on purpose: migrate.py owns them.
DROP TABLE IF EXISTS capture.capture_sessions;
DROP FUNCTION IF EXISTS capture.enforce_property_split();
DROP FUNCTION IF EXISTS capture.touch_updated_at();
DROP TYPE IF EXISTS capture.report_label;
DROP TYPE IF EXISTS capture.session_status;
DROP TYPE IF EXISTS capture.edge_class;
DROP TYPE IF EXISTS capture.roof_class;
