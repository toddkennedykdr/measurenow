"""Unit tests for each check and the image/EXIF reader (small, fast, synthetic inputs)."""
import io
import unittest

import numpy as np
from PIL import Image

from photoqc import checks, config as C, image_io, overlap
from photoqc import synthetic as S

CFG = C.load()
EXP, BLUR = CFG["exposure"], CFG["blur"]


def gray(arr):
    return Image.fromarray(arr).convert("L"), np.asarray(Image.fromarray(arr).convert("L"), dtype=np.float32)


class Blur(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.scene = S.render_scene(11, 1600, 1200)     # analysis size

    def score(self, arr):
        return checks.check_blur(gray(arr)[1], BLUR)

    def test_sharp_passes(self):
        self.assertEqual(self.score(self.scene).status, "pass")

    def test_gaussian_blur_is_flagged(self):
        r = self.score(S.gaussian_blur(self.scene, 3))
        self.assertEqual((r.status, r.reasons), ("fail", ["blur"]))

    def test_motion_blur_is_flagged_even_though_plain_laplacian_looks_ok(self):
        arr = S.motion_blur(self.scene, 40).astype(np.uint8)
        r = self.score(arr)
        self.assertEqual(r.status, "fail")
        self.assertGreater(r.metrics["blur_laplacian_var"], BLUR["min_laplacian_var"])   # the Laplacian alone passes
        self.assertLess(r.metrics["directional_var"], BLUR["min_directional_var"])       # the directional guard catches it

    def test_score_is_independent_of_overall_gain(self):
        a = self.score(self.scene).metrics["blur_laplacian_var"]
        dark = (self.scene.astype(np.float32) * 0.3).astype(np.uint8)
        b = self.score(dark).metrics["blur_laplacian_var"]
        self.assertAlmostEqual(a, b, delta=0.15 * a)
        self.assertEqual(self.score(dark).status, "pass")

    def test_flat_image_is_flagged_and_zero_image_does_not_crash(self):
        self.assertEqual(checks.check_blur(np.full((100, 100), 90.0, np.float32), BLUR).status, "fail")
        self.assertEqual(checks.check_blur(np.zeros((100, 100), np.float32), BLUR).status, "fail")


class Exposure(unittest.TestCase):
    def test_midtone_passes(self):
        self.assertEqual(checks.check_exposure(np.full((300, 400), 120.0, np.float32), EXP).status, "pass")

    def test_overexposure_threshold_is_five_percent_of_the_roi(self):
        g = np.full((1000, 1000), 120.0, np.float32)
        roi_h, roi_w = int(0.7 * 1000), int(0.8 * 1000)              # default ROI y 0.25-0.95, x 0.10-0.90
        n = roi_h * roi_w
        side = lambda frac: int(round((frac * n) ** 0.5))          # square block covering `frac` of the ROI
        s1 = side(0.04)
        g[300:300 + s1, 150:150 + s1] = 255                          # about 4% of ROI pixels clipped
        self.assertEqual(checks.check_exposure(g, EXP).status, "pass")
        s2 = side(0.06)
        g[300:300 + s2, 150:150 + s2] = 255                          # about 6%
        r = checks.check_exposure(g, EXP)
        self.assertEqual((r.status, r.reasons), ("fail", ["overexposed"]))

    def test_bright_sky_outside_the_roi_is_ignored(self):
        g = np.full((1000, 1000), 120.0, np.float32)
        g[:200, :] = 255                                              # sky band above ridge
        self.assertEqual(checks.check_exposure(g, EXP).status, "pass")

    def test_underexposed_and_silhouetted_are_flagged(self):
        self.assertEqual(checks.check_exposure(np.full((300, 400), 20.0, np.float32), EXP).reasons, ["underexposed"])
        g = np.full((300, 400), 140.0, np.float32)
        g[:, :] = np.where(np.arange(400)[None, :] < 200, 5.0, 200.0)   # half the ROI crushed to black
        self.assertIn("underexposed", checks.check_exposure(g, EXP).reasons)

    def test_both_reasons_can_be_reported(self):
        g = np.where(np.arange(400)[None, :] < 300, 5.0, 255.0) * np.ones((300, 1), np.float32)
        self.assertEqual(sorted(checks.check_exposure(g.astype(np.float32), EXP).reasons), ["overexposed", "underexposed"])


class ResolutionLens(unittest.TestCase):
    R, L = CFG["resolution"], CFG["lens"]

    def test_long_edge_threshold_is_3000(self):
        e = image_io.ExifInfo()
        self.assertEqual(checks.check_resolution(3000, 2250, e, self.R).status, "pass")
        self.assertEqual(checks.check_resolution(2999, 2000, e, self.R).reasons, ["low_resolution"])
        self.assertEqual(checks.check_resolution(2250, 3000, e, self.R).status, "pass")     # portrait

    def test_digital_zoom(self):
        ok = lambda z: checks.check_resolution(4032, 3024, image_io.ExifInfo(digital_zoom_ratio=z), self.R).status
        self.assertEqual((ok(None), ok(1.0)), ("pass", "pass"))
        self.assertEqual(ok(1.5), "fail")
        r = checks.check_resolution(2000, 1500, image_io.ExifInfo(digital_zoom_ratio=2.0), self.R)
        self.assertEqual(r.reasons, ["low_resolution", "digital_zoom"])

    def test_lens_band_and_skip(self):
        f = lambda mm: checks.check_lens(image_io.ExifInfo(focal_length_35mm=mm), self.L)
        self.assertEqual(f(26).status, "pass")
        self.assertEqual((f(13).reasons, f(52).reasons), (["wrong_lens"], ["wrong_lens"]))
        self.assertEqual(checks.check_lens(image_io.ExifInfo(), self.L).status, "skip")
        self.assertIsNone(checks.check_lens(image_io.ExifInfo(), self.L).passed)


class ExifCheck(unittest.TestCase):
    X = CFG["exif"]

    def test_complete_partial_missing_unreadable(self):
        full = image_io.ExifInfo(present=True, focal_length_mm=6.8, pixel_x=4032, pixel_y=3024)
        self.assertEqual(checks.check_exif(full, self.X).status, "pass")
        self.assertEqual(checks.check_exif(image_io.ExifInfo(present=True, pixel_x=1, pixel_y=1), self.X).reasons, ["exif_partial"])
        self.assertEqual(checks.check_exif(image_io.ExifInfo(present=True, focal_length_mm=6.8), self.X).reasons, ["exif_partial"])
        r = checks.check_exif(image_io.ExifInfo(present=False), self.X)
        self.assertEqual((r.status, r.reasons), ("warn", ["exif_missing"]))                # warn, not fail
        self.assertEqual(checks.check_exif(image_io.ExifInfo(readable=False), self.X).reasons, ["exif_unreadable"])

    def test_35mm_only_counts_as_focal_length(self):
        e = image_io.ExifInfo(present=True, focal_length_35mm=26.0, pixel_x=1, pixel_y=1)
        self.assertEqual(checks.check_exif(e, self.X).status, "pass")

    def test_required_fields_are_configurable(self):
        cfg = dict(self.X, required=["focal_length", "image_dimensions", "gps"])
        e = image_io.ExifInfo(present=True, focal_length_mm=6.8, pixel_x=1, pixel_y=1)
        self.assertEqual(checks.check_exif(e, cfg).reasons, ["exif_partial"])
        self.assertEqual(checks.check_exif(image_io.ExifInfo(present=True, focal_length_mm=1, pixel_x=1, pixel_y=1, has_gps=True), cfg).status, "pass")


class ImageIO(unittest.TestCase):
    A = CFG["analysis"]

    def load(self, data):
        return image_io.load_photo(data, self.A["long_edge_px"], self.A["max_pixels"])

    def test_exif_round_trip(self):
        scene = S.render_scene(3, 640, 480)
        p = self.load(S.to_jpeg(scene, S.ExifSpec(zoom=2.0, focal_35mm=52, gps=True), 1))
        e = p.exif
        self.assertTrue(e.present and e.readable)
        self.assertEqual((e.make, e.model), ("SyntheticCam", "SC-1"))
        self.assertAlmostEqual(e.focal_length_mm, 6.86, places=2)
        self.assertEqual((e.focal_length_35mm, e.digital_zoom_ratio, e.pixel_x, e.pixel_y), (52.0, 2.0, 640, 480))
        self.assertEqual(e.datetime_original, "2026:11:21 10:15:00")
        self.assertTrue(e.has_gps)
        self.assertEqual((p.width, p.height), (640, 480))

    def test_no_exif(self):
        p = self.load(S.to_jpeg(S.render_scene(3, 320, 240), S.ExifSpec(write=False), 1))
        self.assertFalse(p.exif.present)
        self.assertIsNone(p.exif.focal_length_mm)
        self.assertFalse(p.exif.has_dimensions)

    def test_true_size_comes_from_the_header_and_analysis_copy_is_reduced(self):
        im = Image.new("RGB", (4000, 3000), (120, 120, 120))
        buf = io.BytesIO()
        im.save(buf, "JPEG")
        p = self.load(buf.getvalue())
        self.assertEqual((p.width, p.height), (4000, 3000))
        self.assertLessEqual(max(p.gray.shape), self.A["long_edge_px"])
        self.assertAlmostEqual(p.analysis_scale, max(p.gray.shape) / 4000, places=6)

    def test_orientation_tag_swaps_size_and_rotates_analysis_copy(self):
        im = Image.fromarray(S.render_scene(5, 640, 480))
        ex = Image.Exif()
        ex[0x0112] = 6
        buf = io.BytesIO()
        im.save(buf, "JPEG", exif=ex)
        p = self.load(buf.getvalue())
        self.assertEqual((p.width, p.height), (480, 640))
        self.assertEqual(p.gray.shape, (640, 480))

    def test_png_and_path_inputs(self):
        buf = io.BytesIO()
        Image.fromarray(S.render_scene(5, 320, 240)).save(buf, "PNG")
        p = self.load(buf.getvalue())
        self.assertFalse(p.exif.present)
        import tempfile, os
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "x.jpg")
            with open(path, "wb") as fh:
                fh.write(S.to_jpeg(S.render_scene(5, 320, 240), S.ExifSpec(), 1))
            self.assertEqual(self.load(path).width, 320)

    def test_garbage_truncated_and_oversized_are_rejected_cleanly(self):
        good = S.to_jpeg(S.render_scene(5, 640, 480), S.ExifSpec(), 1)
        for bad in (b"", b"not an image", good[: len(good) // 3], b"\xff\xd8\xff" + b"\x00" * 50):
            with self.assertRaises(image_io.UnreadableImage):
                self.load(bad)
        with self.assertRaises(image_io.UnreadableImage):
            image_io.load_photo(good, 1600, max_pixels=1000)

    def test_corrupt_exif_does_not_crash(self):
        im = Image.fromarray(S.render_scene(5, 320, 240))
        buf = io.BytesIO()
        im.save(buf, "JPEG", exif=b"Exif\x00\x00garbage-not-tiff")
        p = self.load(buf.getvalue())            # pixels still decode
        self.assertEqual(p.width, 320)
        self.assertIsNotNone(p.exif)

    def test_zero_digital_zoom_means_not_used(self):
        p = self.load(S.to_jpeg(S.render_scene(5, 320, 240), S.ExifSpec(zoom=0.0), 1))
        self.assertIsNone(p.exif.digital_zoom_ratio)


class Overlap(unittest.TestCase):
    OC = CFG["overlap"]
    AN = CFG["analysis"]["overlap_long_edge_px"]

    @classmethod
    def setUpClass(cls):
        cls.canvas = S.render_scene(21, 2400, 900)
        cls.other = S.render_scene(22, 1600, 900)

    def feats(self, arr):
        im = Image.fromarray(arr).convert("L")
        return overlap.extract_features(np.asarray(im, dtype=np.float32), self.AN, self.OC)

    def test_shifted_view_of_the_same_scene_matches_and_unrelated_does_not(self):
        a, b = self.feats(self.canvas[:, 0:1600]), self.feats(self.canvas[:, 400:2000])
        r = overlap.check_overlap(a, b, self.OC)
        self.assertEqual(r.status, "pass")
        self.assertGreaterEqual(r.metrics["overlap_prev_matches"], 100)
        r2 = overlap.check_overlap(a, self.feats(self.other), self.OC)
        self.assertEqual((r2.status, r2.reasons), ("fail", ["low_overlap"]))
        self.assertLess(r2.metrics["overlap_prev_matches"], self.OC["min_inliers"])

    def test_first_shot_has_nothing_to_compare_with(self):
        r = overlap.check_overlap(None, self.feats(self.canvas[:, :1600]), self.OC)
        self.assertEqual(r.status, "skip")
        self.assertIsNone(r.passed)

    def test_blank_image_has_no_features_and_fails_overlap(self):
        a = self.feats(self.canvas[:, :1600])
        blank = self.feats(np.full((900, 1600, 3), 128, np.uint8))
        self.assertEqual(len(blank.keypoints), 0)
        self.assertEqual(overlap.check_overlap(a, blank, self.OC).status, "fail")

    def test_result_is_deterministic(self):
        a, b = self.feats(self.canvas[:, 0:1600]), self.feats(self.canvas[:, 700:2300])
        self.assertEqual(overlap.match_inliers(a, b, self.OC), overlap.match_inliers(a, b, self.OC))

    def test_min_inliers_is_a_config_value(self):
        a, b = self.feats(self.canvas[:, 0:1600]), self.feats(self.canvas[:, 400:2000])
        strict = dict(self.OC, min_inliers=100000)
        self.assertEqual(overlap.check_overlap(a, b, strict).status, "fail")


if __name__ == "__main__":
    unittest.main()
