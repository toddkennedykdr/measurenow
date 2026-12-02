"""MN-05 acceptance on SYNTHETIC data: >= 40 labeled images, >= 90% correct flags, <= 2 s per photo at 12 MP."""
import statistics
import time
import unittest

from photoqc import PhotoQC
from photoqc import synthetic as S
from photoqc.evaluate import evaluate

HELD_OUT_SEED = 4242017          # a seed never used while setting thresholds (an earlier held-out seed exposed two defects; see README)
MIN_ACCURACY = 0.90              # MN-05 "proposed" acceptance
_STATE = {}


def held_out():
    if "ev" not in _STATE:
        items = S.labeled_set(HELD_OUT_SEED)
        _STATE["items"] = items
        _STATE["ev"] = evaluate(PhotoQC(), items)
    return _STATE["items"], _STATE["ev"]


class LabeledSet(unittest.TestCase):
    def test_set_is_big_enough_varied_and_synthetic(self):
        items, _ = held_out()
        self.assertGreaterEqual(len(items), 40)
        groups = {i.group for i in items}
        for g in ("good", "blur_gauss", "blur_motion", "under", "over", "lowres", "zoom", "lens",
                  "exif_missing", "exif_partial", "overlap_good", "overlap_low", "overlap_none"):
            self.assertIn(g, groups)
        good = sum(1 for i in items if all(v in (True, None) for v in i.expected.values()))
        bad = len(items) - good
        self.assertGreaterEqual(good, 20)
        self.assertGreaterEqual(bad, 20)
        self.assertEqual(len({i.id for i in items}), len(items))

    def test_generation_is_deterministic(self):
        a = S.render_scene(5, 640, 480)
        b = S.render_scene(5, 640, 480)
        self.assertTrue((a == b).all())
        self.assertEqual(S.to_jpeg(a, S.ExifSpec(), 3), S.to_jpeg(b, S.ExifSpec(), 3))
        self.assertNotEqual(S.to_jpeg(a, S.ExifSpec(), 3), S.to_jpeg(a, S.ExifSpec(), 4))
        self.assertFalse((S.render_scene(6, 640, 480) == a).all())

    def test_no_binary_fixtures_are_committed(self):
        import subprocess
        root = __import__("pathlib").Path(__file__).resolve().parents[1]
        exts = {".jpg", ".jpeg", ".png", ".heic", ".heif", ".tif", ".tiff", ".bmp", ".webp"}
        found = [p for p in root.rglob("*") if p.suffix.lower() in exts]
        self.assertEqual(found, [], "photo-qc must generate images at test time, not ship them")

    def test_every_check_meets_90_percent_on_the_held_out_synthetic_set(self):
        _, ev = held_out()
        for c, cm in ev.confusion.items():
            self.assertGreaterEqual(cm.accuracy, MIN_ACCURACY, f"{c}: {cm}\n" + "\n".join(ev.mismatches))
            if cm.recall is not None:
                self.assertGreaterEqual(cm.recall, MIN_ACCURACY, f"{c} recall")
            if cm.precision is not None:
                self.assertGreaterEqual(cm.precision, MIN_ACCURACY, f"{c} precision")
            self.assertEqual(cm.skipped_bad, 0, c)
        self.assertGreaterEqual(ev.overall_accuracy, MIN_ACCURACY, "\n".join(ev.mismatches))

    def test_each_check_was_actually_exercised_with_both_outcomes(self):
        _, ev = held_out()
        for c, cm in ev.confusion.items():
            self.assertGreater(cm.tp + cm.fn, 3, f"{c}: too few bad examples")
            self.assertGreater(cm.tn + cm.fp, 3, f"{c}: too few good examples")


class Timing(unittest.TestCase):
    def test_under_two_seconds_per_12mp_photo_including_overlap(self):
        qc = PhotoQC()
        W, H = 4032, 3024
        scene = S.render_scene(99, int(W * 1.4), H)
        a = S.to_jpeg(scene[:, :W], S.ExifSpec(), 1)
        b = S.to_jpeg(scene[:, int(0.3 * W):int(0.3 * W) + W], S.ExifSpec(), 2)
        prev = qc.prepare(a)
        times = []
        for _ in range(3):
            t0 = time.perf_counter()
            r = qc.check(b, previous=prev)
            times.append(time.perf_counter() - t0)
        self.assertEqual(r.overall_status, "pass", r.to_dict())
        self.assertEqual(r.checks["overlap"].status, "pass")
        self.assertLessEqual(statistics.median(times), 2.0, f"times {times}")
        self.assertLessEqual(max(times), 4.0, "an outlier this slow suggests a regression or an overloaded box")


if __name__ == "__main__":
    unittest.main()
