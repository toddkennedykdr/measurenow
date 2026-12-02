"""Schema assertions: constraints, FKs, triggers and the MN-02 mapping. Synthetic data only."""
import hashlib
import sys
import unittest
import uuid
from pathlib import Path

from tests import pg_harness as H
import migrate

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "geometry"))
from roofgeom import EDGE_CLASSES, measure  # noqa: E402
from roofgeom import synthetic as syn  # noqa: E402

PG = None
DB = None

ACTOR = "user:1001"
PROP = hashlib.sha256(b"synthetic-property-1").hexdigest()
PROP2 = hashlib.sha256(b"synthetic-property-2").hexdigest()
SHOTS = ["front", "front_right_corner", "right", "rear_right_corner",
         "rear", "rear_left_corner", "left", "front_left_corner"]


def setUpModule():
    global PG, DB
    PG = H.TempPostgres()
    PG.start()
    DB = PG.create_db("constraints")
    migrate.up(DB)
    print(f"\n[engine] {PG.version()}", file=sys.stderr)


def tearDownModule():
    if PG:
        PG.stop()


def new_id():
    return str(uuid.uuid4())


def q(db, sql):
    return H.scalar(db, sql)


def session(consent=True, prop=PROP, status="capturing", split="unassigned", sid=None):
    sid = sid or new_id()
    cols = ["id", "property_key", "status", "dataset_split"]
    vals = [f"'{sid}'", f"'{prop}'", f"'{status}'", f"'{split}'"]
    if consent:
        cols += ["consent_given", "consent_at", "consent_source", "consent_text_version"]
        vals += ["true", "now()", "'in_app_checkbox'", "'v1-draft'"]
    if status != "draft":
        cols += ["ground_safety_ack_at"]
        vals += ["now()"]
    ok, err = H.try_sql(DB, f"INSERT INTO capture.capture_sessions ({','.join(cols)}) VALUES ({','.join(vals)})")
    if not ok:
        raise AssertionError(err)
    return sid


def photo_sql(sid, pid=None, shot=1, key=None, sha=None, content_type="image/jpeg", ext="jpg",
              byte_size=4_000_000, kind="standard", code="auto", extra=""):
    pid = pid or new_id()
    code = SHOTS[shot - 1] if code == "auto" and shot else code
    key = key or f"captures/test/2026/{sid}/orig/{pid}.{ext}"
    sha = sha or hashlib.sha256(pid.encode()).hexdigest()
    shot_no = "NULL" if shot is None else str(shot)
    code_sql = "NULL" if code in (None, "auto") else f"'{code}'"
    return pid, (f"INSERT INTO capture.photos (id, session_id, shot_kind, shot_no, shot_code, storage_bucket, "
                 f"storage_key, sha256, byte_size, content_type {extra and ',' + extra.split('=')[0]}) VALUES "
                 f"('{pid}', '{sid}', '{kind}', {shot_no}, {code_sql}, 'measurenow-captures', '{key}', "
                 f"'{sha}', {byte_size}, '{content_type}' {extra and ',' + extra.split('=')[1]})")


def photo(sid, **kw):
    pid, sql = photo_sql(sid, **kw)
    ok, err = H.try_sql(DB, sql)
    if not ok:
        raise AssertionError(err)
    return pid


def rejected(tc, sql, needle):
    ok, err = H.try_sql(DB, sql)
    tc.assertFalse(ok, f"expected rejection containing {needle!r}")
    tc.assertIn(needle, err)


class Consent(unittest.TestCase):
    def test_session_cannot_leave_draft_without_consent(self):
        sid = new_id()
        rejected(self, f"INSERT INTO capture.capture_sessions (id, property_key, status, ground_safety_ack_at) "
                       f"VALUES ('{sid}', '{PROP}', 'capturing', now())", "consent_required_after_draft")

    def test_consent_needs_timestamp_source_and_text_version(self):
        sid = new_id()
        rejected(self, f"INSERT INTO capture.capture_sessions (id, property_key, consent_given) "
                       f"VALUES ('{sid}', '{PROP}', true)", "consent_fields_complete")
        rejected(self, f"INSERT INTO capture.capture_sessions (id, property_key, consent_given, consent_at, consent_source) "
                       f"VALUES ('{sid}', '{PROP}', true, now(), 'in_app_checkbox')", "consent_fields_complete")
        rejected(self, f"INSERT INTO capture.capture_sessions (id, property_key, consent_given, consent_at, "
                       f"consent_source, consent_text_version) VALUES ('{sid}', '{PROP}', true, now(), 'carrier_pigeon', 'v1')",
                 "consent_source_check")

    def test_no_consent_fields_without_consent_flag(self):
        rejected(self, f"INSERT INTO capture.capture_sessions (id, property_key, consent_at) "
                       f"VALUES ('{new_id()}', '{PROP}', now())", "consent_fields_complete")

    def test_photos_need_a_consenting_session(self):
        sid = session(consent=False, status="draft")
        _, sql = photo_sql(sid)
        rejected(self, sql, "customer consent is required")

    def test_withdrawal_blocks_new_photos_and_requires_withdrawn_status(self):
        sid = session()
        photo(sid)
        rejected(self, f"UPDATE capture.capture_sessions SET consent_withdrawn_at = now() WHERE id='{sid}'",
                 "withdrawn_means_withdrawn_status")
        ok, err = H.try_sql(DB, f"UPDATE capture.capture_sessions SET consent_withdrawn_at = now(), status='withdrawn' WHERE id='{sid}'")
        self.assertTrue(ok, err)
        _, sql = photo_sql(sid, shot=2)
        rejected(self, sql, "customer consent is required")

    def test_ground_safety_ack_required_after_draft(self):
        rejected(self, f"INSERT INTO capture.capture_sessions (id, property_key, status, consent_given, consent_at, "
                       f"consent_source, consent_text_version) VALUES ('{new_id()}', '{PROP}', 'capturing', true, now(), "
                       f"'signed_form', 'v1')", "ground_ack_required_after_draft")

    def test_property_key_must_be_a_hash_not_an_address(self):
        rejected(self, f"INSERT INTO capture.capture_sessions (id, property_key) VALUES ('{new_id()}', '12 Main St, Anytown')",
                 "property_key")

    def test_roof_class_enum_and_source_rule(self):
        rejected(self, f"INSERT INTO capture.capture_sessions (id, property_key, roof_class) VALUES ('{new_id()}', '{PROP}', 'mansard')",
                 "invalid input value for enum")
        rejected(self, f"INSERT INTO capture.capture_sessions (id, property_key, roof_class) VALUES ('{new_id()}', '{PROP}', 'gable')",
                 "roof_class_source_consistent")
        ok, err = H.try_sql(DB, f"INSERT INTO capture.capture_sessions (id, property_key, roof_class, roof_class_source) "
                                f"VALUES ('{new_id()}', '{PROP}', 'gable', 'inspector')")
        self.assertTrue(ok, err)

    def test_property_level_split_cannot_straddle(self):
        p = hashlib.sha256(b"split-test-property").hexdigest()
        a = session(prop=p, split="heldout")
        rejected(self, f"INSERT INTO capture.capture_sessions (id, property_key, dataset_split) "
                       f"VALUES ('{new_id()}', '{p}', 'train')", "different dataset split")
        session(prop=p, split="heldout")           # same split is fine
        session(prop=p, split="unassigned")        # unassigned is fine
        rejected(self, f"UPDATE capture.capture_sessions SET dataset_split='train' WHERE id='{a}'",
                 "different dataset split")


class Photos(unittest.TestCase):
    def test_valid_photo_and_exif_and_quality_rows(self):
        sid = session()
        pid = photo(sid, shot=3)
        ok, err = H.try_sql(DB, f"""
          INSERT INTO capture.photo_exif (photo_id, exif_present, make, model, focal_length_mm, digital_zoom_ratio,
            image_width_px, image_height_px, gps_lat, gps_lon, raw)
          VALUES ('{pid}', true, 'SyntheticCam', 'SC-1', 6.86, 1.000, 4032, 3024, 35.78, -78.64, '{{"Make":"SyntheticCam"}}');
          INSERT INTO capture.photo_quality_checks (photo_id, thresholds_version, blur_laplacian_var, blur_pass,
            clipped_highlight_pct, exposure_pass, long_edge_px, resolution_pass, overall_status)
          VALUES ('{pid}', 'pilot-0', 212.5, true, 1.2, true, 4032, true, 'pass')""")
        self.assertTrue(ok, err)

    def test_base64_and_data_uris_cannot_be_stored_as_keys(self):
        sid = session()
        blob = "data:image/jpeg;base64," + "A" * 5000
        pid, sql = photo_sql(sid, key=blob)
        rejected(self, sql, "photos_key_layout")
        pid, sql = photo_sql(sid, key="A" * 5000)
        rejected(self, sql, "photos_key_layout")
        pid, sql = photo_sql(sid, key="/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/")
        rejected(self, sql, "photos_key_layout")

    def test_key_must_be_derived_from_the_session_and_photo_ids(self):
        sid, other = session(), session()
        pid = new_id()
        _, sql = photo_sql(sid, pid=pid, key=f"captures/test/2026/{other}/orig/{pid}.jpg")
        rejected(self, sql, "photos_key_layout")
        _, sql = photo_sql(sid, pid=pid, key=f"captures/test/2026/{sid}/orig/{new_id()}.jpg")
        rejected(self, sql, "photos_key_layout")

    def test_content_type_must_match_extension_and_be_an_image_original(self):
        sid = session()
        _, sql = photo_sql(sid, content_type="image/heic", ext="jpg")
        rejected(self, sql, "photos_key_matches_type")
        _, sql = photo_sql(sid, content_type="application/octet-stream")
        rejected(self, sql, "photos_content_type_check")
        photo(sid, shot=2, content_type="image/heic", ext="heic")

    def test_overlong_or_empty_files_are_rejected(self):
        sid = session()
        _, sql = photo_sql(sid, byte_size=104857601)
        rejected(self, sql, "photos_byte_size_check")
        _, sql = photo_sql(sid, byte_size=0)
        rejected(self, sql, "photos_byte_size_check")

    def test_sha256_must_be_hex(self):
        sid = session()
        _, sql = photo_sql(sid, sha="not-a-hash")
        rejected(self, sql, "photos_sha256_check")

    def test_exif_raw_json_is_capped_and_must_be_an_object(self):
        sid = session()
        pid = photo(sid)
        big = '{"MakerNote":"' + "A" * 70000 + '"}'
        rejected(self, f"INSERT INTO capture.photo_exif (photo_id, exif_present, raw) VALUES ('{pid}', true, '{big}')", "raw_check")
        rejected(self, f"INSERT INTO capture.photo_exif (photo_id, exif_present, raw) VALUES ('{pid}', true, '[1,2]')", "raw_check")
        rejected(self, f"INSERT INTO capture.photo_exif (photo_id, exif_present, gps_lat) VALUES ('{pid}', true, 35.0)", "exif_gps_pair")
        rejected(self, f"INSERT INTO capture.photo_exif (photo_id, exif_present, focal_length_mm) VALUES ('{pid}', false, 6.8)",
                 "exif_absent_means_empty")

    def test_shot_numbering_rules(self):
        sid = session()
        _, sql = photo_sql(sid, shot=3, code="front")
        rejected(self, sql, "photos_shot_consistent")
        _, sql = photo_sql(sid, shot=9, code="front")
        rejected(self, sql, "photos_shot_consistent")
        _, sql = photo_sql(sid, kind="standard", shot=None, code=None)
        rejected(self, sql, "photos_shot_consistent")
        _, sql = photo_sql(sid, kind="extra_ground", shot=1, code="front")
        rejected(self, sql, "photos_shot_consistent")
        photo(sid, kind="extra_ground", shot=None, code=None)
        photo(sid, kind="extra_ground", shot=None, code=None)  # extras are unlimited

    def test_one_current_photo_per_standard_shot_but_retakes_are_kept(self):
        sid = session()
        first = photo(sid, shot=1)
        _, sql = photo_sql(sid, shot=1)
        rejected(self, sql, "photos_one_current_standard_shot")
        self.assertTrue(H.try_sql(DB, f"UPDATE capture.photos SET is_current=false WHERE id='{first}'")[0])
        _, sql = photo_sql(sid, shot=1, extra="attempt=2")
        ok, err = H.try_sql(DB, sql)
        self.assertTrue(ok, err)
        self.assertEqual(q(DB, f"SELECT count(*) FROM capture.photos WHERE session_id='{sid}' AND shot_no=1"), "2")

    def test_same_file_twice_in_a_session_is_rejected(self):
        sid = session()
        sha = hashlib.sha256(b"same-bytes").hexdigest()
        photo(sid, shot=1, sha=sha)
        _, sql = photo_sql(sid, shot=2, sha=sha)
        rejected(self, sql, "photos_unique_content_per_session")

    def test_quality_check_consistency_and_ranges(self):
        sid = session()
        pid = photo(sid)
        rejected(self, f"INSERT INTO capture.photo_quality_checks (photo_id, thresholds_version, overall_status, fail_reasons) "
                       f"VALUES ('{pid}', 'v', 'pass', ARRAY['blur'])", "quality_pass_has_no_reasons")
        rejected(self, f"INSERT INTO capture.photo_quality_checks (photo_id, thresholds_version, overall_status, clipped_highlight_pct) "
                       f"VALUES ('{pid}', 'v', 'warn', 140)", "clipped_highlight_pct_check")
        rejected(self, f"INSERT INTO capture.photo_quality_checks (photo_id, thresholds_version, overall_status) "
                       f"VALUES ('{pid}', 'v', 'great')", "overall_status_check")


class ForeignKeys(unittest.TestCase):
    def test_session_with_photos_cannot_be_deleted_but_exif_cascades_with_photo(self):
        sid = session()
        pid = photo(sid)
        H.try_sql(DB, f"INSERT INTO capture.photo_exif (photo_id, exif_present) VALUES ('{pid}', true)")
        rejected(self, f"DELETE FROM capture.capture_sessions WHERE id='{sid}'", "violates foreign key constraint")
        ok, err = H.try_sql(DB, f"DELETE FROM capture.photos WHERE id='{pid}'")
        self.assertTrue(ok, err)
        self.assertEqual(q(DB, f"SELECT count(*) FROM capture.photo_exif WHERE photo_id='{pid}'"), "0")
        ok, err = H.try_sql(DB, f"DELETE FROM capture.capture_sessions WHERE id='{sid}'")
        self.assertTrue(ok, err)

    def test_photo_needs_a_real_session(self):
        _, sql = photo_sql(new_id())
        rejected(self, sql, "unknown capture session")


def ref_sql(sid, pid, a="R0", b="R1", cls="ridge", role="primary_scale", value=480, unit="in",
            method="tape", actor=ACTOR, extra_cols="", extra_vals=""):
    return (f"INSERT INTO capture.reference_measurements (session_id, photo_id, edge_a, edge_b, edge_class, role, value, "
            f"unit, method, measured_by_ref{extra_cols}) VALUES ('{sid}', '{pid}', '{a}', '{b}', '{cls}', '{role}', "
            f"{value}, '{unit}', '{method}', '{actor}'{extra_vals})")


def graph_sql(sid, version, graph_json, actor=ACTOR, source="manual_inspector"):
    return (f"INSERT INTO capture.roof_graph_versions (session_id, version, graph, source, created_by_ref) "
            f"VALUES ('{sid}', {version}, $g${graph_json}$g$::jsonb, '{source}', '{actor}')")


class References(unittest.TestCase):
    def setUp(self):
        self.sid = session()
        self.pid = photo(self.sid, shot=1)

    def test_valid_primary_and_secondary_and_pitch_references(self):
        for sql in (ref_sql(self.sid, self.pid),
                    ref_sql(self.sid, self.pid, a="N0", b="S0", cls="rake", role="secondary_scale", value=300, method="laser"),
                    ref_sql(self.sid, self.pid, a="E1", b="Q", cls="rake", role="pitch_inclinometer", value=6, unit="x12", method="inclinometer")):
            ok, err = H.try_sql(DB, sql)
            self.assertTrue(ok, err)
        self.assertEqual(q(DB, f"SELECT edge_key FROM capture.reference_measurements WHERE session_id='{self.sid}' AND role='primary_scale'"), "R0|R1")

    def test_photo_must_belong_to_the_same_session(self):
        other = session()
        other_photo = photo(other, shot=1)
        rejected(self, ref_sql(self.sid, other_photo), "reference_photo_same_session")

    def test_unknown_photo_and_edge_class_rejected(self):
        rejected(self, ref_sql(self.sid, new_id()), "reference_photo_same_session")
        rejected(self, ref_sql(self.sid, self.pid, cls="gutter"), "invalid input value for enum")

    def test_edge_ids_must_be_sorted_like_mn02(self):
        rejected(self, ref_sql(self.sid, self.pid, a="R1", b="R0"), "reference_edge_sorted")
        rejected(self, ref_sql(self.sid, self.pid, a="R0", b="R0"), "reference_edge_sorted")
        rejected(self, ref_sql(self.sid, self.pid, a="A|B", b="Z"), "edge_a_check")

    def test_unit_role_method_rules(self):
        rejected(self, ref_sql(self.sid, self.pid, role="pitch_inclinometer", unit="in", method="tape"), "reference_unit_matches_role")
        rejected(self, ref_sql(self.sid, self.pid, role="primary_scale", unit="x12", method="inclinometer", value=6), "reference_unit_matches_role")
        rejected(self, ref_sql(self.sid, self.pid, role="pitch_inclinometer", unit="x12", method="tape"), "reference_method_matches_unit")
        rejected(self, ref_sql(self.sid, self.pid, role="pitch_inclinometer", unit="x12", method="inclinometer", value=40), "reference_pitch_range")
        rejected(self, ref_sql(self.sid, self.pid, value=0), "reference_measurements_value_check")
        rejected(self, ref_sql(self.sid, self.pid, value=20000), "reference_length_range")

    def test_one_live_primary_and_secondary_and_distinct_edges(self):
        self.assertTrue(H.try_sql(DB, ref_sql(self.sid, self.pid))[0])
        rejected(self, ref_sql(self.sid, self.pid, a="N0", b="S0", cls="rake"), "reference_one_primary")
        rejected(self, ref_sql(self.sid, self.pid, role="secondary_scale", method="laser"), "reference_distinct_length_edges")
        self.assertTrue(H.try_sql(DB, ref_sql(self.sid, self.pid, a="N0", b="S0", cls="rake", role="secondary_scale"))[0])
        rejected(self, ref_sql(self.sid, self.pid, a="N1", b="S1", cls="rake", role="secondary_scale"), "reference_one_secondary")
        # superseding a primary frees the slot
        ok, err = H.try_sql(DB, f"UPDATE capture.reference_measurements SET superseded_at = now() + interval '1 second' "
                                f"WHERE session_id='{self.sid}' AND role='primary_scale'")
        self.assertTrue(ok, err)
        self.assertTrue(H.try_sql(DB, ref_sql(self.sid, self.pid, a="N1", b="S1", cls="rake", value=500))[0])

    def test_photo_with_references_cannot_be_deleted(self):
        self.assertTrue(H.try_sql(DB, ref_sql(self.sid, self.pid))[0])
        rejected(self, f"DELETE FROM capture.photos WHERE id='{self.pid}'", "violates foreign key constraint")

    def test_measurer_must_be_an_opaque_actor_not_a_name(self):
        rejected(self, ref_sql(self.sid, self.pid, actor="Jane Doe"), "measured_by_ref_check")
        rejected(self, ref_sql(self.sid, self.pid, actor="jane"), "measured_by_ref_check")


class Mn02Mapping(unittest.TestCase):
    """The schema stores MN-02 graphs and edge tags unchanged."""

    def test_edge_class_enum_equals_mn02_edge_classes(self):
        labels = q(DB, "SELECT string_agg(enumlabel, ',' ORDER BY enumsortorder) FROM pg_enum e "
                       "JOIN pg_type t ON t.oid=e.enumtypid JOIN pg_namespace n ON n.oid=t.typnamespace "
                       "WHERE n.nspname='capture' AND t.typname='edge_class'").split(",")
        self.assertEqual(sorted(labels), sorted(EDGE_CLASSES))

    def test_graph_json_roundtrip_and_edge_key_matches_measure_keys(self):
        import json
        g, _ = syn.l_gable(50, 28, 10, 14, 16, 7)
        sid = session()
        pid = photo(sid, shot=1)
        ok, err = H.try_sql(DB, graph_sql(sid, 1, json.dumps(g.to_dict())))
        self.assertTrue(ok, err)
        stored = json.loads(q(DB, f"SELECT graph::text FROM capture.roof_graph_versions WHERE session_id='{sid}'"))
        self.assertEqual(stored, g.to_dict())
        keys = set(measure(g).edge_lengths)
        valley = next(e for e in g.edges if e.cls == "valley")
        a, b = valley.key
        ok, err = H.try_sql(DB, ref_sql(sid, pid, a=a, b=b, cls="valley", graph_version=None) if False else
                            ref_sql(sid, pid, a=a, b=b, cls="valley", extra_cols=", graph_version", extra_vals=", 1"))
        self.assertTrue(ok, err)
        self.assertIn(q(DB, f"SELECT edge_key FROM capture.reference_measurements WHERE session_id='{sid}'"), keys)

    def test_graph_snapshot_shape_and_size_limits(self):
        sid = session()
        rejected(self, graph_sql(sid, 1, '{"vertices": {}}'), "roof_graph_versions_graph_check")
        rejected(self, graph_sql(sid, 1, "[]"), "roof_graph_versions_graph_check")
        big = '{"vertices":{},"edges":[],"facets":[],"pad":"' + "A" * 1_100_000 + '"}'
        ok, err = H.try_sql(DB, graph_sql(sid, 1, big))
        self.assertFalse(ok)
        self.assertIn("roof_graph_versions_graph_check", err)
        rejected(self, graph_sql(sid, 0, '{"vertices":{},"edges":[],"facets":[]}'), "roof_graph_versions_version_check")

    def test_reference_graph_version_fk(self):
        sid = session()
        pid = photo(sid, shot=1)
        rejected(self, ref_sql(sid, pid, extra_cols=", graph_version", extra_vals=", 7"), "reference_graph_version_fk")


def edit_sql(sid, version=1, kind="vertex_move", target="R0", before="[0,12,6]", after="[0,12,7]",
             source="inspector_manual", actor=ACTOR, reason="'raised ridge'"):
    b = "NULL" if before is None else f"'{before}'::jsonb"
    a = "NULL" if after is None else f"'{after}'::jsonb"
    return (f"INSERT INTO capture.roof_edits (session_id, graph_version, edit_kind, target_key, before_value, after_value, "
            f"source, actor_ref, reason) VALUES ('{sid}', {version}, '{kind}', '{target}', {b}, {a}, '{source}', '{actor}', {reason})")


class EditProvenance(unittest.TestCase):
    def setUp(self):
        self.sid = session()
        self.pid = photo(self.sid, shot=1)
        ok, err = H.try_sql(DB, graph_sql(self.sid, 1, '{"vertices":{},"edges":[],"facets":[]}'))
        self.assertTrue(ok, err)

    def test_valid_edits_of_each_kind(self):
        for sql in (edit_sql(self.sid),
                    edit_sql(self.sid, kind="edge_class_change", target="R0|R1", before='"ridge"', after='"hip"', source="ai_suggestion_accepted"),
                    edit_sql(self.sid, kind="edge_add", target="A|B", before=None, after='{"class":"valley"}', source="sfm_fit", actor="service:sfm-worker"),
                    edit_sql(self.sid, kind="edge_remove", target="A|B", before='{"class":"valley"}', after=None),
                    edit_sql(self.sid, kind="value_override", target="pitch_x12", before="6", after="7")):
            ok, err = H.try_sql(DB, sql)
            self.assertTrue(ok, err)
        ok, err = H.try_sql(DB, edit_sql(self.sid).replace("reason) VALUES", "reason, photo_id) VALUES").replace("'raised ridge')", f"'raised ridge', '{self.pid}')"))
        self.assertTrue(ok, err)

    def test_shape_rules(self):
        rejected(self, edit_sql(self.sid, before=None), "edit_before_after_shape")
        rejected(self, edit_sql(self.sid, kind="edge_add", target="A|B", before="{}", after="{}"), "edit_before_after_shape")
        rejected(self, edit_sql(self.sid, before="[0,12]"), "edit_vertex_move_xyz")
        rejected(self, edit_sql(self.sid, before='{"x":1}', after="[0,12,7]"), "edit_vertex_move_xyz")
        rejected(self, edit_sql(self.sid, kind="edge_class_change", target="R0", before='"ridge"', after='"hip"'), "edit_edge_target_key")
        rejected(self, edit_sql(self.sid, source="staff_hunch"), "roof_edits_source_check")
        rejected(self, edit_sql(self.sid, kind="teleport"), "roof_edits_edit_kind_check")

    def test_actor_must_be_opaque_and_graph_version_must_exist(self):
        rejected(self, edit_sql(self.sid, actor="Jane Doe"), "roof_edits_actor_ref_check")
        rejected(self, edit_sql(self.sid, version=3), "edit_graph_version_fk")

    def test_photo_must_be_in_session(self):
        other_photo = photo(session(), shot=1)
        sql = edit_sql(self.sid).replace("reason) VALUES", "reason, photo_id) VALUES").replace("'raised ridge')", f"'raised ridge', '{other_photo}')")
        rejected(self, sql, "edit_photo_same_session")

    def test_log_is_append_only(self):
        self.assertTrue(H.try_sql(DB, edit_sql(self.sid))[0])
        rejected(self, f"UPDATE capture.roof_edits SET reason='x' WHERE session_id='{self.sid}'", "append-only")
        rejected(self, f"DELETE FROM capture.roof_edits WHERE session_id='{self.sid}'", "append-only")
        rejected(self, f"DELETE FROM capture.roof_graph_versions WHERE session_id='{self.sid}'", "violates foreign key constraint")

    def test_mn02_vertex_edit_maps_to_a_row(self):
        g, _ = syn.gable(40, 24, 6)
        g.move_vertex("R0", (0, 12, 7), source="manual")
        e = g.edit_log[0]
        import json
        sql = edit_sql(self.sid, target=e.vertex, before=json.dumps(list(e.old)), after=json.dumps(list(e.new)),
                       source="inspector_manual" if e.source == "manual" else e.source)
        ok, err = H.try_sql(DB, sql)
        self.assertTrue(ok, err)


def move_sql(pid, new_sid, key_ext="jpg"):
    return (f"UPDATE capture.photos SET session_id='{new_sid}', "
            f"storage_key='captures/test/2026/{new_sid}/orig/{pid}.{key_ext}' WHERE id='{pid}'")


CLEAR_CONSENT = ("UPDATE capture.capture_sessions SET status='draft', consent_given=false, consent_at=NULL, "
                 "consent_source=NULL, consent_text_version=NULL, consent_withdrawn_at=NULL, "
                 "ground_safety_ack_at=NULL WHERE id='{sid}'")


class ConsentUpdateGuards(unittest.TestCase):
    """Tester LOW-A and LOW-B (0005): consent holes on UPDATE paths."""

    def test_low_a_consent_cannot_be_cleared_while_photos_exist(self):
        sid = session()
        photo(sid)
        rejected(self, CLEAR_CONSENT.format(sid=sid), "consent cannot be cleared or changed while photos exist")
        rejected(self, f"UPDATE capture.capture_sessions SET consent_given=false WHERE id='{sid}'",
                 "consent cannot be cleared or changed while photos exist")
        self.assertEqual(q(DB, f"SELECT consent_given FROM capture.capture_sessions WHERE id='{sid}'"), "t")
        self.assertEqual(q(DB, f"SELECT count(*) FROM capture.photos WHERE session_id='{sid}'"), "1")

    def test_low_a_consent_details_are_frozen_while_photos_exist(self):
        sid = session()
        photo(sid)
        for col, val in (("consent_source", "'signed_form'"), ("consent_text_version", "'v2'"),
                         ("consent_at", "now() - interval '1 day'")):
            rejected(self, f"UPDATE capture.capture_sessions SET {col}={val} WHERE id='{sid}'", "consent cannot be cleared")

    def test_low_a_explicit_withdrawal_path_still_works_and_cannot_be_undone(self):
        sid = session()
        photo(sid)
        ok, err = H.try_sql(DB, f"UPDATE capture.capture_sessions SET consent_withdrawn_at=now(), status='withdrawn' WHERE id='{sid}'")
        self.assertTrue(ok, err)
        rejected(self, f"UPDATE capture.capture_sessions SET consent_withdrawn_at=NULL, status='capturing' WHERE id='{sid}'",
                 "withdrawal cannot be undone")
        rejected(self, CLEAR_CONSENT.format(sid=sid), "consent cannot be cleared or changed while photos exist")

    def test_low_a_sessions_without_photos_can_still_be_reset_and_updated(self):
        sid = session()
        ok, err = H.try_sql(DB, CLEAR_CONSENT.format(sid=sid))
        self.assertTrue(ok, err)
        sid2 = session()
        photo(sid2)
        ok, err = H.try_sql(DB, f"UPDATE capture.capture_sessions SET roof_class='gable', roof_class_source='inspector', "
                                f"status='submitted' WHERE id='{sid2}'")
        self.assertTrue(ok, err)  # unrelated updates are unaffected

    def test_low_b_photo_cannot_move_onto_a_session_without_consent(self):
        sid = session()
        pid = photo(sid)
        no_consent = session(consent=False, status="draft")
        rejected(self, move_sql(pid, no_consent), "customer consent is required")
        self.assertEqual(q(DB, f"SELECT session_id FROM capture.photos WHERE id='{pid}'"), sid)

    def test_low_b_photo_cannot_move_onto_a_withdrawn_session(self):
        sid, other = session(), session()
        photo(other, shot=2)
        self.assertTrue(H.try_sql(DB, f"UPDATE capture.capture_sessions SET consent_withdrawn_at=now(), status='withdrawn' WHERE id='{other}'")[0])
        pid = photo(sid)
        rejected(self, move_sql(pid, other), "customer consent is required")

    def test_low_b_move_to_a_consenting_session_and_unrelated_updates_still_work(self):
        sid, other = session(), session()
        pid = photo(sid)
        ok, err = H.try_sql(DB, move_sql(pid, other))
        self.assertTrue(ok, err)
        ok, err = H.try_sql(DB, f"UPDATE capture.photos SET is_current=false, lens_used='main_1x' WHERE id='{pid}'")
        self.assertTrue(ok, err)
        # moving to a session that does not exist is still a clear error
        rejected(self, move_sql(pid, new_id()), "unknown capture session")

    def test_low_b_trigger_is_a_row_trigger_on_insert_and_update_of_session_id(self):
        d = q(DB, "SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname='photos_require_consent'")
        self.assertIn("INSERT OR UPDATE OF session_id", d)


class TruncateGuard(unittest.TestCase):
    """Tester LOW-C (0005): TRUNCATE must not wipe the provenance log."""

    def setUp(self):
        self.sid = session()
        photo(self.sid, shot=1)
        ok, err = H.try_sql(DB, graph_sql(self.sid, 1, '{"vertices":{},"edges":[],"facets":[]}'))
        self.assertTrue(ok, err)
        ok, err = H.try_sql(DB, edit_sql(self.sid))
        self.assertTrue(ok, err)
        self.before = int(q(DB, "SELECT count(*) FROM capture.roof_edits"))
        self.assertGreater(self.before, 0)

    def assert_log_intact(self):
        self.assertEqual(int(q(DB, "SELECT count(*) FROM capture.roof_edits")), self.before)

    def test_truncate_roof_edits_is_rejected_for_the_superuser(self):
        rejected(self, "TRUNCATE capture.roof_edits", "append-only")
        rejected(self, "TRUNCATE capture.roof_edits RESTART IDENTITY", "append-only")
        self.assert_log_intact()

    def test_truncate_roof_edits_is_rejected_for_a_role_granted_truncate(self):
        H.try_sql(DB, "DROP OWNED BY mn05_app; DROP ROLE IF EXISTS mn05_app") if q(DB, "SELECT count(*) FROM pg_roles WHERE rolname='mn05_app'") == "1" else None
        ok, err = H.try_sql(DB, "CREATE ROLE mn05_app LOGIN; GRANT USAGE ON SCHEMA capture TO mn05_app; "
                                "GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA capture TO mn05_app")
        self.assertTrue(ok, err)
        try:
            app = migrate.Db(str(PG.sock), PG.port, "constraints", "mn05_app", PG.psql)
            ok, err = H.try_sql(app, "TRUNCATE capture.roof_edits")
            self.assertFalse(ok)
            self.assertIn("append-only", err)
            self.assert_log_intact()
        finally:
            H.try_sql(DB, "REVOKE ALL ON ALL TABLES IN SCHEMA capture FROM mn05_app; REVOKE USAGE ON SCHEMA capture FROM mn05_app; DROP ROLE mn05_app")

    def test_cascading_truncate_from_a_parent_table_is_rejected_too(self):
        rejected(self, "TRUNCATE capture.roof_graph_versions CASCADE", "append-only")
        rejected(self, "TRUNCATE capture.capture_sessions CASCADE", "append-only")
        self.assert_log_intact()
        self.assertEqual(q(DB, f"SELECT count(*) FROM capture.capture_sessions WHERE id='{self.sid}'"), "1")

    def test_update_and_delete_are_still_rejected(self):
        rejected(self, f"UPDATE capture.roof_edits SET reason='x' WHERE session_id='{self.sid}'", "append-only")
        rejected(self, f"DELETE FROM capture.roof_edits WHERE session_id='{self.sid}'", "append-only")
        self.assert_log_intact()

    def test_the_guard_is_a_statement_level_before_truncate_trigger(self):
        d = q(DB, "SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname='roof_edits_no_truncate'")
        self.assertIn("BEFORE TRUNCATE", d)
        self.assertIn("FOR EACH STATEMENT", d)


class GuardsAreReversible(unittest.TestCase):
    """0005 down really restores the 0002/0004 behaviour, and up closes the holes again."""

    def test_down_reopens_and_up_recloses(self):
        db = PG.create_db("guards_roundtrip")
        migrate.up(db)
        self.assertEqual(migrate.down(db, to=4), [8, 7, 6, 5])
        self.assertEqual(q(db, "SELECT count(*) FROM pg_trigger WHERE tgname IN ('roof_edits_no_truncate','capture_sessions_protect_consent')"), "0")
        self.assertIn("BEFORE INSERT ON", q(db, "SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname='photos_require_consent'"))
        self.assertEqual(migrate.up(db), [5, 6, 7, 8])
        self.assertEqual(q(db, "SELECT count(*) FROM pg_trigger WHERE tgname IN ('roof_edits_no_truncate','capture_sessions_protect_consent')"), "2")
        self.assertIn("INSERT OR UPDATE OF session_id", q(db, "SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname='photos_require_consent'"))


class PhotoQcOverrides(unittest.TestCase):
    """0006: "Use this photo anyway" is recorded with who, when and which checks had failed."""

    def setUp(self):
        self.sid = session()
        self.pid = photo(self.sid, shot=3)
        self.cid = q(DB, f"INSERT INTO capture.photo_quality_checks (photo_id, thresholds_version, overall_status, fail_reasons) "
                         f"VALUES ('{self.pid}', 'pilot-0', 'fail', '{{blur}}') RETURNING id").splitlines()[0]

    def ins(self, check="auto", reasons="'{blur}'", by="'user:1001'", kind=None, pid=None):
        check = f"'{self.cid}'" if check == "auto" else ("NULL" if check is None else f"'{check}'")
        return (f"INSERT INTO capture.photo_qc_overrides (photo_id, quality_check_id, failed_reasons, overridden_by_ref"
                f"{', override_kind' if kind else ''}) VALUES ('{pid or self.pid}', {check}, {reasons}, {by}{', ' + kind if kind else ''})")

    def test_valid_override_records_who_when_and_which_checks(self):
        ok, err = H.try_sql(DB, self.ins(reasons="'{blur,low_overlap}'"))
        self.assertTrue(ok, err)
        row = q(DB, f"SELECT overridden_by_ref || '|' || array_to_string(failed_reasons, ',') || '|' || (overridden_at IS NOT NULL) || '|' || override_kind "
                    f"FROM capture.photo_qc_overrides WHERE photo_id='{self.pid}'")
        self.assertEqual(row, "user:1001|blur,low_overlap|true|use_anyway")

    def test_shape_rules(self):
        rejected(self, self.ins(by="'Todd Kennedy'"), "overridden_by_ref")           # opaque refs only, no names
        rejected(self, self.ins(by="NULL"), "overridden_by_ref")
        rejected(self, self.ins(reasons="'{}'"), "failed_reasons")                      # which checks failed is required
        rejected(self, self.ins(kind="'approved_by_boss'"), "override_kind")

    def test_same_photo_check_and_one_override_per_check(self):
        other = photo(self.sid, shot=4)
        rejected(self, self.ins(pid=other), "qc_overrides_same_photo_check")            # a check run of another photo is refused
        ok, err = H.try_sql(DB, self.ins())
        self.assertTrue(ok, err)
        rejected(self, self.ins(), "photo_qc_overrides_one_per_check")
        ok, err = H.try_sql(DB, self.ins(check=None, reasons="'{portrait_orientation}'"))  # a failure that is not a photo-qc row
        self.assertTrue(ok, err)
        rejected(self, self.ins(check=None, reasons="'{portrait_orientation}'"), "photo_qc_overrides_one_without_check")

    def test_rows_cannot_be_edited_and_do_not_vanish_with_their_photo(self):
        ok, err = H.try_sql(DB, self.ins())
        self.assertTrue(ok, err)
        rejected(self, f"UPDATE capture.photo_qc_overrides SET overridden_by_ref='user:2' WHERE photo_id='{self.pid}'", "cannot be changed")
        # 0007: the photo (and the check run) can no longer be deleted out from under the record
        rejected(self, f"DELETE FROM capture.photos WHERE id='{self.pid}'", "photo_qc_overrides_photo_id_fkey")
        rejected(self, f"DELETE FROM capture.photo_quality_checks WHERE id='{self.cid}'", "qc_overrides_same_photo_check")
        self.assertEqual(q(DB, f"SELECT count(*) FROM capture.photo_qc_overrides WHERE photo_id='{self.pid}'"), "1")

    def test_a_photo_without_an_override_can_still_be_deleted(self):
        other = photo(self.sid, shot=5)
        ok, err = H.try_sql(DB, f"DELETE FROM capture.photos WHERE id='{other}'")
        self.assertTrue(ok, err)

    def test_down_removes_it_and_up_restores_it(self):
        db = PG.create_db("override_roundtrip")
        migrate.up(db)
        self.assertEqual(migrate.down(db, to=5), [8, 7, 6])
        self.assertEqual(q(db, "SELECT count(*) FROM pg_tables WHERE tablename='photo_qc_overrides'"), "0")
        self.assertEqual(q(db, "SELECT count(*) FROM pg_constraint WHERE conname='quality_checks_photo_id_id'"), "0")
        self.assertEqual(migrate.up(db, to=6), [6])
        self.assertEqual(q(db, "SELECT count(*) FROM pg_tables WHERE tablename='photo_qc_overrides'"), "1")


class PhotoQcOverridesAppendOnly(unittest.TestCase):
    """0007 (Tester LOW-1 at 3ff97c4): DELETE and TRUNCATE are refused, like roof_edits."""

    def setUp(self):
        self.sid = session()
        self.pid = photo(self.sid, shot=2)
        self.cid = q(DB, f"INSERT INTO capture.photo_quality_checks (photo_id, thresholds_version, overall_status, fail_reasons) "
                         f"VALUES ('{self.pid}', 'pilot-0', 'fail', '{{blur}}') RETURNING id").splitlines()[0]
        ok, err = H.try_sql(DB, f"INSERT INTO capture.photo_qc_overrides (photo_id, quality_check_id, failed_reasons, overridden_by_ref) "
                                f"VALUES ('{self.pid}', '{self.cid}', '{{blur}}', 'user:1001')")
        self.assertTrue(ok, err)
        self.before = int(q(DB, "SELECT count(*) FROM capture.photo_qc_overrides"))

    def intact(self):
        self.assertEqual(int(q(DB, "SELECT count(*) FROM capture.photo_qc_overrides")), self.before)
        self.assertEqual(q(DB, f"SELECT count(*) FROM capture.photo_qc_overrides WHERE photo_id='{self.pid}'"), "1")

    def test_delete_is_refused(self):
        rejected(self, f"DELETE FROM capture.photo_qc_overrides WHERE photo_id='{self.pid}'", "append-only")
        rejected(self, "DELETE FROM capture.photo_qc_overrides", "append-only")
        self.intact()

    def test_truncate_is_refused_directly_and_by_cascade(self):
        rejected(self, "TRUNCATE capture.photo_qc_overrides", "append-only")
        rejected(self, "TRUNCATE capture.photo_qc_overrides RESTART IDENTITY", "append-only")
        rejected(self, "TRUNCATE capture.photo_quality_checks CASCADE", "append-only")
        rejected(self, "TRUNCATE capture.photos CASCADE", "append-only")
        self.intact()

    def test_refused_for_a_role_granted_delete_and_truncate(self):
        if q(DB, "SELECT count(*) FROM pg_roles WHERE rolname='mn06_app'") == "1":
            H.try_sql(DB, "DROP OWNED BY mn06_app; DROP ROLE mn06_app")
        ok, err = H.try_sql(DB, "CREATE ROLE mn06_app LOGIN; GRANT USAGE ON SCHEMA capture TO mn06_app; "
                                "GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA capture TO mn06_app")
        self.assertTrue(ok, err)
        try:
            app = migrate.Db(str(PG.sock), PG.port, "constraints", "mn06_app", PG.psql)
            for sql in ("DELETE FROM capture.photo_qc_overrides", "TRUNCATE capture.photo_qc_overrides",
                        "UPDATE capture.photo_qc_overrides SET overridden_by_ref='user:9'"):
                ok, err = H.try_sql(app, sql)
                self.assertFalse(ok, sql)
            self.intact()
        finally:
            H.try_sql(DB, "REVOKE ALL ON ALL TABLES IN SCHEMA capture FROM mn06_app; REVOKE USAGE ON SCHEMA capture FROM mn06_app; DROP ROLE mn06_app")

    def test_guards_are_row_and_statement_level_triggers(self):
        d = q(DB, "SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname='photo_qc_overrides_no_delete'")
        self.assertIn("BEFORE DELETE", d)
        self.assertIn("FOR EACH ROW", d)
        t = q(DB, "SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname='photo_qc_overrides_no_truncate'")
        self.assertIn("BEFORE TRUNCATE", t)
        self.assertIn("FOR EACH STATEMENT", t)

    def test_down_restores_0006_exactly_and_up_recloses(self):
        db = PG.create_db("override_guard_roundtrip")
        migrate.up(db)
        guards = "SELECT count(*) FROM pg_trigger WHERE tgname IN ('photo_qc_overrides_no_delete','photo_qc_overrides_no_truncate')"
        fk = "SELECT confdeltype FROM pg_constraint WHERE conname='photo_qc_overrides_photo_id_fkey'"
        self.assertEqual(q(db, guards), "2")
        self.assertEqual(q(db, fk), "r")
        self.assertEqual(migrate.down(db, to=6), [8, 7])
        self.assertEqual(q(db, guards), "0")
        self.assertEqual(q(db, fk), "c")
        self.assertEqual(q(db, "SELECT count(*) FROM pg_proc WHERE proname='qc_overrides_append_only'"), "0")
        self.assertEqual(migrate.up(db, to=7), [7])
        self.assertEqual(q(db, guards), "2")
        self.assertEqual(q(db, fk), "r")


def trace_sql(sid, status="provisional", graph_version="NULL", missing="'{pitch_reference}'", kind="plan", actor=ACTOR):
    return (f"INSERT INTO capture.roof_trace_sets (session_id, graph_version, input_kind, traces, status, missing, outcome, "
            f"engine_version, created_by_ref) VALUES ('{sid}', {graph_version}, '{kind}', '{{\"polylines\": []}}', "
            f"'{status}', {missing}, '{{}}', 'gable-manual-0.1', '{actor}') RETURNING id")


class RoofTraceSets(unittest.TestCase):
    """0008 (MN-06): the traces behind each manual gable build. Append-only; provisional never points at geometry."""

    def setUp(self):
        self.sid = session()

    def graph(self, v=1):
        ok, err = H.try_sql(DB, graph_sql(self.sid, v, '{"vertices":{},"edges":[],"facets":[]}'))
        self.assertTrue(ok, err)

    def test_provisional_and_complete_rows(self):
        ok, err = H.try_sql(DB, trace_sql(self.sid))
        self.assertTrue(ok, err)
        self.graph(1)
        ok, err = H.try_sql(DB, trace_sql(self.sid, status="complete", graph_version=1, missing="'{}'"))
        self.assertTrue(ok, err)

    def test_status_must_match_geometry_and_missing(self):
        self.graph(1)
        rejected(self, trace_sql(self.sid, status="complete"), "trace_set_status_matches")
        rejected(self, trace_sql(self.sid, status="complete", graph_version=1), "trace_set_status_matches")
        rejected(self, trace_sql(self.sid, status="provisional", graph_version=1), "trace_set_status_matches")
        rejected(self, trace_sql(self.sid, status="verified"), "roof_trace_sets_status_check")
        rejected(self, trace_sql(self.sid, status="complete", graph_version=9, missing="'{}'"), "trace_set_graph_version_fk")
        rejected(self, trace_sql(self.sid, kind="sfm"), "roof_trace_sets_input_kind_check")
        rejected(self, trace_sql(self.sid, actor="Jane Smith"), "roof_trace_sets_created_by_ref_check")

    def test_append_only(self):
        ok, err = H.try_sql(DB, trace_sql(self.sid))
        self.assertTrue(ok, err)
        rejected(self, f"UPDATE capture.roof_trace_sets SET status='complete' WHERE session_id='{self.sid}'", "append-only")
        rejected(self, f"DELETE FROM capture.roof_trace_sets WHERE session_id='{self.sid}'", "append-only")
        rejected(self, "TRUNCATE capture.roof_trace_sets", "append-only")
        rejected(self, "TRUNCATE capture.capture_sessions CASCADE", "append-only")
        rejected(self, f"DELETE FROM capture.capture_sessions WHERE id='{self.sid}'", "roof_trace_sets_session_id_fkey")
        self.assertEqual(q(DB, f"SELECT count(*) FROM capture.roof_trace_sets WHERE session_id='{self.sid}'"), "1")

    def test_down_and_up(self):
        db = PG.create_db("trace_sets_roundtrip")
        migrate.up(db)
        self.assertEqual(migrate.down(db, to=7), [8])
        self.assertEqual(q(db, "SELECT count(*) FROM pg_tables WHERE tablename='roof_trace_sets'"), "0")
        self.assertEqual(q(db, "SELECT count(*) FROM pg_proc WHERE proname='roof_trace_sets_append_only'"), "0")
        self.assertEqual(migrate.up(db), [8])
        self.assertEqual(q(db, "SELECT count(*) FROM pg_trigger WHERE tgname IN ('roof_trace_sets_no_update_delete','roof_trace_sets_no_truncate')"), "2")


class NoBlobs(unittest.TestCase):
    def test_no_bytea_or_large_object_columns_anywhere(self):
        self.assertEqual(q(DB, "SELECT count(*) FROM information_schema.columns WHERE table_schema='capture' "
                               "AND data_type IN ('bytea','oid')"), "0")

    def test_every_free_text_column_is_length_capped_or_pattern_constrained(self):
        # unbounded text columns would allow stuffing blobs; list them and assert each is covered by a CHECK.
        rows = q(DB, """
          SELECT c.table_name || '.' || c.column_name FROM information_schema.columns c
           WHERE c.table_schema='capture' AND c.data_type='text' AND c.table_name <> 'capture_schema_migrations' AND c.is_generated = 'NEVER'
             AND NOT EXISTS (
               SELECT 1 FROM pg_constraint co
                WHERE co.conrelid = ('capture.' || c.table_name)::regclass AND co.contype = 'c'
                  AND pg_get_constraintdef(co.oid) LIKE '%' || c.column_name || '%')
        """)
        self.assertEqual(rows, "", f"uncapped text columns: {rows}")


if __name__ == "__main__":
    unittest.main()
