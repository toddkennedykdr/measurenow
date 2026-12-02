import copy
import json
import unittest

from photoqc import config as C


class ConfigTests(unittest.TestCase):
    def raw(self):
        with open(C.DEFAULT_PATH) as fh:
            return json.load(fh)

    def test_default_config_loads_and_carries_doc04_values(self):
        cfg = C.load()
        self.assertTrue(cfg.version)
        self.assertEqual(cfg["resolution"]["min_long_edge_px"], 3000)            # doc 04: long edge >= 3000 px
        self.assertEqual(cfg["exposure"]["max_clipped_highlight_pct"], 5.0)      # doc 04: < 5% clipped highlights
        self.assertLessEqual(cfg["resolution"]["max_digital_zoom_ratio"], 1.01)  # doc 04: zoom ratio 1 or absent
        self.assertEqual(sorted(cfg["exif"]["required"]), ["focal_length", "image_dimensions"])  # doc 04
        self.assertEqual(cfg["exif"]["severity"], "warn")                         # doc 04: "Warn: lower confidence"
        self.assertEqual(cfg["blur"]["severity"], "fail")

    def test_notes_say_the_thresholds_are_proposals(self):
        self.assertIn("PROPOSED", self.raw()["_notes"]["status"])
        self.assertIn("SYNTHETIC", self.raw()["_notes"]["status"])

    def test_unknown_missing_and_mistyped_keys_are_rejected(self):
        r = self.raw()
        r["blur"]["min_laplacian"] = 1.0
        with self.assertRaises(C.ConfigError):
            C.validate(r)
        r = self.raw()
        del r["overlap"]
        with self.assertRaises(C.ConfigError):
            C.validate(r)
        r = self.raw()
        del r["blur"]["min_directional_var"]
        with self.assertRaises(C.ConfigError):
            C.validate(r)
        r = self.raw()
        r["resolution"]["min_long_edge_px"] = "3000"
        with self.assertRaises(C.ConfigError):
            C.validate(r)
        r = self.raw()
        r["overlap"]["min_inliers"] = True          # bool is not an int here
        with self.assertRaises(C.ConfigError):
            C.validate(r)
        r = self.raw()
        r["surprise"] = {}
        with self.assertRaises(C.ConfigError):
            C.validate(r)

    def test_value_sanity_is_enforced(self):
        for mutate in (lambda r: r["blur"].update(severity="meh"),
                       lambda r: r["blur"].update(min_laplacian_var=0),
                       lambda r: r["exposure"]["roi"].update(x0=0.9, x1=0.1),
                       lambda r: r["exposure"]["roi"].pop("y0"),
                       lambda r: r["exif"].update(required=["focal_length", "shoe_size"]),
                       lambda r: r["lens"].update(main_lens_35mm_equiv_mm_min=40.0),
                       lambda r: r.update(thresholds_version="")):
            r = self.raw()
            mutate(r)
            with self.assertRaises(C.ConfigError):
                C.validate(r)

    def test_ints_are_accepted_for_float_fields_and_values_are_normalised(self):
        r = self.raw()
        r["blur"]["min_laplacian_var"] = 40
        self.assertIsInstance(C.validate(r)["blur"]["min_laplacian_var"], float)

    def test_a_custom_config_changes_behaviour(self):
        from photoqc import checks
        import numpy as np
        flat = np.full((200, 300), 128.0, np.float32)
        base = C.load()
        self.assertEqual(checks.check_exposure(flat, base["exposure"]).status, "pass")
        r = self.raw()
        r["exposure"]["min_mean_luma"] = 200.0
        self.assertEqual(checks.check_exposure(flat, C.validate(r)["exposure"]).reasons, ["underexposed"])


if __name__ == "__main__":
    unittest.main()
