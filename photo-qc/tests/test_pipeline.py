import os
import re
import socket
import unittest
from pathlib import Path

from photoqc import PhotoQC, config as C, image_io
from photoqc import synthetic as S

ROOT = Path(__file__).resolve().parents[1]
MIGRATION_0002 = ROOT.parent / "capture-schema" / "migrations" / "0002_photos_exif_quality.up.sql"


def jpeg(seed=1, w=1600, h=1200, **kw):
    return S.to_jpeg(S.render_scene(seed, w, h), kw.pop("exif", S.ExifSpec()), seed, **kw)


class Pipeline(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.qc = PhotoQC()

    def test_overall_status_rules(self):
        r = self.qc.check(jpeg())
        self.assertEqual(r.checks["resolution"].reasons, ["low_resolution"])     # 1600 px < 3000: fail
        self.assertEqual(r.overall_status, "fail")
        self.assertEqual(r.fail_reasons, ["low_resolution"])
        # exif missing only -> warn; build a 3200px image so nothing else trips
        big = S.to_jpeg(S.render_scene(2, 3200, 2400), S.ExifSpec(write=False), 2)
        r = self.qc.check(big)
        self.assertEqual((r.overall_status, r.fail_reasons), ("warn", ["exif_missing"]))
        good = S.to_jpeg(S.render_scene(2, 3200, 2400), S.ExifSpec(), 2)
        r = self.qc.check(good)
        self.assertEqual((r.overall_status, r.fail_reasons), ("pass", []))

    def test_unreadable_file_is_a_fail_not_an_exception(self):
        r = self.qc.check(b"definitely not an image")
        self.assertEqual((r.overall_status, r.fail_reasons), ("fail", ["unreadable_image"]))
        self.assertIsNotNone(r.error)
        self.assertEqual(r.to_db_row()["overall_status"], "fail")

    def test_sequence_uses_previous_readable_photo_and_survives_a_bad_file(self):
        canvas = S.render_scene(31, 2400, 900)
        a = S.to_jpeg(canvas[:, 0:1600], S.ExifSpec(), 1)
        b = S.to_jpeg(canvas[:, 500:2100], S.ExifSpec(), 2)
        res = self.qc.check_sequence([a, b"junk", b])
        self.assertEqual(res[0].checks["overlap"].status, "skip")
        self.assertEqual(res[1].fail_reasons, ["unreadable_image"])
        self.assertEqual(res[2].checks["overlap"].status, "pass")      # compared against `a`, skipping the bad file

    def test_db_row_matches_photo_quality_checks_table(self):
        sql = MIGRATION_0002.read_text()
        block = sql[sql.index("CREATE TABLE capture.photo_quality_checks"):]
        block = block[:block.index(");\nCREATE INDEX")]
        cols = set(re.findall(r"^\s{2}([a-z_0-9]+)\s", block, re.M)) - {"CONSTRAINT"}
        row = self.qc.check(jpeg()).to_db_row()
        self.assertTrue(set(row) <= cols, f"unknown columns: {set(row) - cols}")
        for required in ("thresholds_version", "overall_status"):
            self.assertIn(required, row)
        self.assertIn(row["overall_status"], ("pass", "warn", "fail"))
        if row["overall_status"] == "pass":
            self.assertEqual(row["fail_reasons"], [])

    def test_db_row_ranges_fit_the_table_constraints(self):
        row = self.qc.check(jpeg()).to_db_row()
        self.assertGreaterEqual(row["blur_laplacian_var"], 0)
        self.assertTrue(0 <= row["clipped_highlight_pct"] <= 100)
        self.assertGreater(row["long_edge_px"], 0)
        self.assertIsInstance(row["processing_ms"], int)
        self.assertLessEqual(len(row["fail_reasons"]), 20)
        self.assertIsNone(row["overlap_pass"])                 # first shot: not evaluated

    def test_results_are_deterministic(self):
        data = jpeg(7)
        a, b = self.qc.check(data).to_dict(), self.qc.check(data).to_dict()
        for d in (a, b):
            d.pop("processing_ms")
        self.assertEqual(a, b)

    def test_thresholds_come_from_the_config_object(self):
        import json
        with open(C.DEFAULT_PATH, encoding="utf-8") as fh:
            raw = json.load(fh)
        raw["resolution"]["min_long_edge_px"] = 1000
        raw["thresholds_version"] = "test-low-res-ok"
        qc = PhotoQC(C.validate(raw))
        r = qc.check(jpeg())
        self.assertEqual(r.thresholds_version, "test-low-res-ok")
        self.assertEqual(r.checks["resolution"].status, "pass")

    def test_no_network_is_used(self):
        real = socket.socket

        def deny(*a, **k):
            raise AssertionError("network socket opened by photo QC")

        socket.socket = deny
        try:
            self.qc.check(jpeg(9))
        finally:
            socket.socket = real

    def test_source_has_no_network_or_subprocess_imports(self):
        banned = re.compile(r"^\s*(import|from)\s+(socket|urllib|http|requests|httpx|aiohttp|ftplib|smtplib|subprocess)\b", re.M)
        for p in (ROOT / "photoqc").glob("*.py"):
            self.assertIsNone(banned.search(p.read_text()), f"{p.name} imports a network/subprocess module")

    def test_package_does_not_import_the_node_app_or_other_trees(self):
        for p in (ROOT / "photoqc").glob("*.py"):
            t = p.read_text()
            self.assertNotIn("capture_schema", t.replace("capture-schema", ""))
            self.assertNotIn("roofgeom", t)


if __name__ == "__main__":
    unittest.main()
