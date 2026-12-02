"""MN-07 tests. Run from the repo root: python3 -m unittest discover -s eval/tests -t eval

Standard library only. Covers: the 5-row hand-computed fixture (values hard-coded from fixtures/HAND_MATH.md), the
percentile rule, outcome handling, the registry validator, the config rules, the one-command CLI, and static checks that
eval/ stays a black box (no engine / geometry / server imports, no internal fields, stdlib only, no staff names).
"""
import ast
import copy
import csv
import io
import json
import os
import re
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
EVAL = os.path.dirname(HERE)
FIX = os.path.join(EVAL, "fixtures")
sys.path.insert(0, EVAL)
import config as cfgmod  # noqa: E402
import metrics  # noqa: E402
import registry as regmod  # noqa: E402
import run_eval  # noqa: E402

TOL = 1e-9
CFG = cfgmod.load_config(os.path.join(EVAL, "config.json"))


def read(path, mode="r"):
    with open(path, mode) as fh:
        return fh.read()


def jload(name):
    with open(os.path.join(FIX, name), encoding="utf-8") as fh:
        return json.load(fh)["records"]


def fixture_report(split="all", pred=None, truth=None, rows=None):
    reg = rows if rows is not None else regmod.load_valid(os.path.join(FIX, "registry.csv"), CFG["roof_classes"])
    return run_eval.build(CFG, reg, pred if pred is not None else jload("pred.json"), truth if truth is not None else jload("truth.json"), split)


def near(t, a, b, msg=""):
    if b is None:
        t.assertIsNone(a, msg)
    else:
        t.assertIsNotNone(a, msg)
        t.assertAlmostEqual(a, b, delta=TOL, msg=msg)


class HandMath(unittest.TestCase):
    """Expected values are copied from fixtures/HAND_MATH.md, not recomputed."""

    @classmethod
    def setUpClass(cls):
        cls.r = fixture_report()

    def test_counts_and_rates(self):
        o, g, h = self.r["overall"], self.r["by_roof_class"]["gable"], self.r["by_roof_class"]["hip"]
        self.assertEqual([(x["n_records"], x["n_complete"], x["n_incomplete"], x["n_rejected"]) for x in (o, g, h)],
                         [(5, 3, 1, 1), (4, 2, 1, 1), (1, 1, 0, 0)])
        for x, inc, rej, both in ((o, 0.2, 0.2, 0.4), (g, 0.25, 0.25, 0.5), (h, 0.0, 0.0, 0.0)):
            near(self, x["incomplete_rate"], inc); near(self, x["rejected_rate"], rej); near(self, x["incomplete_or_rejected_rate"], both)
            self.assertEqual(x["verified_label_violations"], 0)
        self.assertEqual(sorted(self.r["by_roof_class"]), ["gable", "hip"])

    def test_area_accepted(self):
        for key, med, p90, mx, bias in (("overall", 3.0, 4.6, 5.0, 4.0 / 3.0), ("gable", 2.5, 2.9, 3.0, -0.5), ("hip", 5.0, 5.0, 5.0, 5.0)):
            a = (self.r["overall"] if key == "overall" else self.r["by_roof_class"][key])["area_accepted"]
            near(self, a["median_abs_pct"], med, key); near(self, a["p90_abs_pct"], p90, key)
            near(self, a["max_abs_pct"], mx, key); near(self, a["bias_signed_pct"], bias, key)

    def test_squares_equal_area_in_fixture(self):
        for g in (self.r["overall"], self.r["by_roof_class"]["gable"], self.r["by_roof_class"]["hip"]):
            for k in ("median_abs_pct", "p90_abs_pct", "max_abs_pct", "bias_signed_pct"):
                near(self, g["squares_accepted"][k], g["area_accepted"][k])

    def test_area_intent_to_measure(self):
        o, g, h = self.r["overall"]["area_itt"], self.r["by_roof_class"]["gable"]["area_itt"], self.r["by_roof_class"]["hip"]["area_itt"]
        near(self, o["median_abs_pct"], 5.0); self.assertIsNone(o["p90_abs_pct"]); self.assertIsNone(o["max_abs_pct"])
        self.assertIsNone(g["median_abs_pct"]); self.assertIsNone(g["p90_abs_pct"])
        near(self, h["median_abs_pct"], 5.0); near(self, h["p90_abs_pct"], 5.0)

    def test_edge_pass_rates(self):
        o, g, h = (x["edge_length_accepted"] for x in (self.r["overall"], self.r["by_roof_class"]["gable"], self.r["by_roof_class"]["hip"]))
        self.assertEqual((o["n_pass"], o["n"]), (6, 9)); self.assertEqual((g["n_pass"], g["n"]), (4, 6)); self.assertEqual((h["n_pass"], h["n"]), (2, 3))
        for x in (o, g, h):
            near(self, x["pass_rate"], 2.0 / 3.0)
        bc = o["by_class"]
        self.assertEqual({k: (v["n_pass"], v["n"]) for k, v in bc.items()}, {"eave": (2, 3), "hip": (0, 1), "rake": (1, 2), "ridge": (3, 3)})
        oi, gi, hi = (x["edge_length_itt"] for x in (self.r["overall"], self.r["by_roof_class"]["gable"], self.r["by_roof_class"]["hip"]))
        self.assertEqual((oi["n_pass"], oi["n"]), (6, 15)); self.assertEqual((gi["n_pass"], gi["n"]), (4, 12)); self.assertEqual((hi["n_pass"], hi["n"]), (2, 3))
        near(self, oi["pass_rate"], 0.4); near(self, gi["pass_rate"], 1.0 / 3.0)

    def test_pitch_pass_rates(self):
        o, g, h = (x["pitch_accepted"] for x in (self.r["overall"], self.r["by_roof_class"]["gable"], self.r["by_roof_class"]["hip"]))
        self.assertEqual([(x["n_pass"], x["n"]) for x in (o, g, h)], [(6, 8), (3, 4), (3, 4)])
        oi, gi, hi = (x["pitch_itt"] for x in (self.r["overall"], self.r["by_roof_class"]["gable"], self.r["by_roof_class"]["hip"]))
        self.assertEqual([(x["n_pass"], x["n"]) for x in (oi, gi, hi)], [(6, 12), (3, 8), (3, 4)])
        near(self, oi["pass_rate"], 0.5); near(self, gi["pass_rate"], 0.375); near(self, hi["pass_rate"], 0.75)

    def test_processing_time(self):
        for g, p50, p90, mx in ((self.r["overall"], 1200, 1800, 2000), (self.r["by_roof_class"]["gable"], 1000, 1410, 1500), (self.r["by_roof_class"]["hip"], 2000, 2000, 2000)):
            t = g["processing_ms"]
            near(self, t["p50"], p50); near(self, t["p90"], p90); near(self, t["max"], mx); self.assertEqual(t["n_missing"], 0)

    def test_gate(self):
        g = self.r["gate"]
        self.assertEqual((g["roof_class"], g["set"], g["n_records"], g["n_properties"]), ("gable", "heldout", 4, 4))
        res = {r["criterion"]: r["result"] for r in g["rows"]}
        self.assertEqual(res["median absolute area error % (accepted jobs)"], "PASS")
        self.assertEqual(res["P90 absolute area error % (accepted jobs)"], "PASS")
        self.assertEqual(res["edge-length pass rate (accepted jobs)"], "FAIL")
        self.assertEqual(res["pitch pass rate (accepted jobs)"], "FAIL")
        self.assertEqual(res["incomplete + rejected rate"], "FAIL")
        self.assertEqual(res["verified label on a non-complete result"], "PASS")
        self.assertEqual(res["held-out properties (minimum)"], "FAIL")
        self.assertEqual(res["processing time p50 ms"], "TBD")
        self.assertEqual(g["overall"], "NOT MET")

    def test_split_filter_keeps_gate_on_heldout(self):
        t = fixture_report("train")
        self.assertEqual(t["overall"]["n_records"], 1)
        self.assertEqual(t["gate"]["n_records"], 4)
        self.assertEqual(fixture_report("heldout")["overall"]["n_records"], 4)


class Percentile(unittest.TestCase):
    def test_type7(self):
        self.assertIsNone(metrics.percentile([], 50))
        self.assertEqual(metrics.percentile([7], 90), 7)
        self.assertAlmostEqual(metrics.percentile([2, 3, 5], 90), 4.6, delta=TOL)
        self.assertAlmostEqual(metrics.percentile([5, 1, 3, 2], 50), 2.5, delta=TOL)          # unsorted input, even n
        self.assertAlmostEqual(metrics.percentile(list(range(1, 11)), 90), 9.1, delta=TOL)    # h = 8.1
        self.assertEqual(metrics.percentile([1, 2, 3, 4, 5], 50), 3)

    def test_infinite(self):
        inf = metrics.INF
        self.assertEqual(metrics.percentile([2, 3, 5, inf, inf], 50), 5)
        self.assertIsNone(metrics.percentile([2, 3, 5, inf, inf], 90))
        self.assertIsNone(metrics.percentile([2, inf], 50))
        self.assertEqual(metrics.percentile([2, inf], 0), 2)
        self.assertEqual(metrics.percentile([2, 4, inf], 50), 4)   # h = 1 exactly, never touches inf


class Outcomes(unittest.TestCase):
    def test_incomplete_stray_numbers_are_never_read(self):
        a = jload("pred.json")
        b = copy.deepcopy(a)
        for rec in b:
            if rec["record_id"] == "SYN-0004":
                rec["response"]["total_area_sqft"] = 1.0
                rec["response"]["partial"] = {"total_plan_area_sqft": 5.0}
                rec["response"]["edges"] = []
                rec["response"]["facets"] = []
        self.assertEqual(fixture_report(pred=a), fixture_report(pred=b))

    def test_rejection_by_status_or_error_body(self):
        p = metrics.normalise_prediction({"record_id": "X", "response": {"error": "boom"}})
        self.assertEqual(p["outcome"], "rejected")
        p = metrics.normalise_prediction({"record_id": "X", "http_status": 503, "response": {"status": "complete", "total_area_sqft": 1, "facets": [], "edges": []}})
        self.assertEqual(p["outcome"], "rejected")

    def test_malformed_inputs_raise(self):
        bad = [
            {"record_id": "X", "response": {}},                                  # no status, no error
            {"record_id": "X", "response": {"status": "weird"}},
            {"record_id": "X", "response": {"status": "complete"}},              # no area
            {"record_id": "X", "response": {"status": "complete", "total_area_sqft": 10}},   # no facets/edges
            {"record_id": "X", "response": {"status": "complete", "total_area_sqft": -5, "facets": [], "edges": []}},
            {"record_id": "X", "response": [], "http_status": 200},
            {"record_id": "X", "response": {"status": "provisional"}, "processing_ms": -1},
            {"response": {"status": "provisional"}},
            {"record_id": "X", "response": {"schema": "measurenow.gable-export.v1"}},   # export without report
        ]
        for rec in bad:
            with self.assertRaises(metrics.EvalInputError, msg=str(rec)):
                metrics.normalise_prediction(rec)

    def test_truth_validation(self):
        for rec in ({"record_id": "T", "total_area_sqft": 0}, {"record_id": "T", "total_area_sqft": 5, "edges": [{"key": "AB", "class": "eave", "length_ft": 3}]},
                    {"record_id": "T", "total_area_sqft": 5, "edges": [{"key": "A|B", "class": "eave", "length_ft": 3}, {"key": "B|A", "class": "eave", "length_ft": 3}]},
                    {"record_id": "T", "total_area_sqft": 5, "facets": [{"id": "f", "pitch_x12": 1}, {"id": "f", "pitch_x12": 2}]}):
            with self.assertRaises(metrics.EvalInputError, msg=str(rec)):
                metrics.normalise_truth(rec)

    def test_verified_on_incomplete_is_counted(self):
        p = fixture_report(pred=[dict(r, response=dict(r["response"], verified=True)) if r["record_id"] == "SYN-0004" else r for r in jload("pred.json")])
        self.assertEqual(p["overall"]["verified_label_violations"], 1)
        self.assertEqual(p["gate"]["rows"][7]["result"], "FAIL")

    def test_verified_on_complete_is_fine(self):
        p = fixture_report(pred=[dict(r, response=dict(r["response"], verified=True)) if r["record_id"] == "SYN-0001" else r for r in jload("pred.json")])
        self.assertEqual(p["overall"]["verified_label_violations"], 0)

    def test_missing_time_counted(self):
        pred = [dict(r) for r in jload("pred.json")]
        del pred[0]["processing_ms"]
        t = fixture_report(pred=pred)["overall"]["processing_ms"]
        self.assertEqual((t["n"], t["n_missing"]), (4, 1))
        near(self, t["p50"], 1150.0)   # [100, 800, 1500, 2000]: h = 1.5 -> 800 + 0.5 x 700

    def test_edge_and_facet_edge_cases(self):
        tol = {"edge_abs_ft": 1.0, "edge_rel": 0.05, "pitch_x12": 0.5}
        truth = metrics.normalise_truth({"record_id": "Q", "total_area_sqft": 100.0, "facets": [{"id": "a", "pitch_x12": 6}, {"id": "gone", "pitch_x12": 6}],
                                         "edges": [{"key": "P|Q", "class": "eave", "length_ft": 40}, {"key": "R|S", "class": "rake", "length_ft": 10}, {"key": "T|U", "class": "ridge", "length_ft": 40}]})
        pred = metrics.normalise_prediction({"record_id": "Q", "response": {"status": "complete", "total_area_sqft": 100.0, "squares": 1.0,
                                                                              "facets": [{"id": "a", "pitch_x12": 6.5}],
                                                                              "edges": [{"key": "Q|P", "class": "eave", "length_ft": 42.0}, {"key": "R|S", "class": "rake", "length_ft": 11.0001}]}})
        s = metrics.score_record(pred, truth, tol)
        self.assertEqual([e["pass"] for e in s["edges"]], [True, False, False])   # 42 vs 40 = exactly 5%; 1.0001 > 1 ft floor; T|U missing
        self.assertEqual([f["pass"] for f in s["facets"]], [True, False])         # exactly 0.5 passes; missing facet fails


class RunEvalCli(unittest.TestCase):
    ARGS = ["--config", os.path.join(EVAL, "config.json"), "--registry", os.path.join(FIX, "registry.csv"),
            "--pred", os.path.join(FIX, "pred.json"), "--truth", os.path.join(FIX, "truth.json")]

    def run_cli(self, out, extra=None, args=None):
        buf, err = io.StringIO(), io.StringIO()
        with redirect_stdout(buf), redirect_stderr(err):
            rc = run_eval.main((args or self.ARGS) + ["--out", out] + (extra or []))
        return rc, buf.getvalue(), err.getvalue()

    def test_one_command_writes_both_reports_deterministically(self):
        with tempfile.TemporaryDirectory() as d1, tempfile.TemporaryDirectory() as d2:
            rc, out, _ = self.run_cli(d1)
            self.assertEqual(rc, 0, out)
            self.run_cli(d2)
            for f in ("report.json", "report.md"):
                a, b = read(os.path.join(d1, f), "rb"), read(os.path.join(d2, f), "rb")
                self.assertTrue(a and a == b, f)
            rep = json.loads(read(os.path.join(d1, "report.json")))
            self.assertEqual(rep["schema"], "measurenow.eval-report.v1")
            self.assertEqual(rep["config"], {"proposed": 12, "tbd": 3, "frozen": 0})
            self.assertIn("1631abb", rep["shape"]["contract_version"])
            near(self, rep["overall"]["area_accepted"]["p90_abs_pct"], 4.6)
            md = read(os.path.join(d1, "report.md"))
            self.assertIn("PROPOSED, not frozen", md)
            self.assertIn("| Area abs error, P90 (accepted) | 4.600% | 2.900% | 5.000% |", md)
            self.assertNotIn("inf", md.lower().replace("information", "").replace("informational", ""))

    def test_missing_prediction_is_an_error_and_writes_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            short = os.path.join(d, "pred.json")
            with open(short, "w") as fh:
                json.dump({"records": jload("pred.json")[:4]}, fh)
            args = ["--config", os.path.join(EVAL, "config.json"), "--registry", os.path.join(FIX, "registry.csv"), "--pred", short, "--truth", os.path.join(FIX, "truth.json")]
            rc, _, err = self.run_cli(os.path.join(d, "out"), args=args)
            self.assertEqual(rc, 2)
            self.assertIn("SYN-0005", err)
            self.assertFalse(os.path.exists(os.path.join(d, "out")))

    def test_truth_record_not_in_registry_is_an_error(self):
        with self.assertRaises(metrics.EvalInputError):
            fixture_report(truth=jload("truth.json") + [dict(jload("truth.json")[0], record_id="SYN-9999")], pred=jload("pred.json") + [dict(jload("pred.json")[0], record_id="SYN-9999")])

    def test_invalid_registry_blocks_the_run(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "reg.csv")
            with open(os.path.join(FIX, "registry.csv"), newline="") as fh:
                rows = list(csv.reader(fh))
            rows[1][10] = "heldout"; rows.append(["SYN-0006"] + ["SYN-P0001"] + rows[1][2:10] + ["train", "no", "yes"])
            with open(p, "w", newline="") as fh:
                csv.writer(fh).writerows(rows)
            args = ["--config", os.path.join(EVAL, "config.json"), "--registry", p, "--pred", os.path.join(FIX, "pred.json"), "--truth", os.path.join(FIX, "truth.json")]
            rc, _, err = self.run_cli(os.path.join(d, "out"), args=args)
            self.assertEqual(rc, 2)
            self.assertIn("both splits", err)

    def test_no_heldout_means_gate_not_met(self):
        rows = regmod.load_valid(os.path.join(FIX, "registry.csv"), CFG["roof_classes"])
        rows = [dict(r, split="train") for r in rows]
        g = fixture_report(rows=rows)["gate"]
        self.assertEqual((g["n_records"], g["rows"]), (0, []))
        self.assertTrue(g["overall"].startswith("NOT MET"))


class Registry(unittest.TestCase):
    def rows(self):
        return regmod.load_registry(os.path.join(EVAL, "registry.csv"))

    def test_shipped_registries_are_valid_and_synthetic(self):
        for path in (os.path.join(EVAL, "registry.csv"), os.path.join(FIX, "registry.csv")):
            h, rows = regmod.load_registry(path)
            self.assertEqual(regmod.validate_rows(h, rows, CFG["roof_classes"]), [])
        h, rows = regmod.load_registry(os.path.join(EVAL, "registry.csv"))
        self.assertTrue(all(r["synthetic"] == "yes" and r["record_id"].startswith("SYN-") for r in rows))
        by = {}
        for r in rows:
            by.setdefault(r["property_id"], set()).add(r["split"])
        self.assertTrue(all(len(s) == 1 for s in by.values()), "a property is on both sides")
        self.assertTrue(any(sum(1 for r in rows if r["property_id"] == p) > 1 for p in by), "no multi-record property exercises the rule")
        self.assertEqual({r["split"] for r in rows}, {"train", "heldout"})

    def mutate(self, **kw):
        h, rows = self.rows()
        rows = [dict(r) for r in rows]
        for k, v in kw.items():
            rows[0][k] = v
        return regmod.validate_rows(h, rows, CFG["roof_classes"])

    def test_rejections(self):
        self.assertTrue(any("not a synthetic id" in p for p in self.mutate(record_id="12345")))
        self.assertTrue(any("not a synthetic id" in p for p in self.mutate(property_id="a1b2c3")))
        self.assertTrue(any("synthetic must be" in p for p in self.mutate(synthetic="no")))
        self.assertTrue(any("roof_class" in p for p in self.mutate(roof_class="barn")))
        self.assertTrue(any("split must" in p for p in self.mutate(split="validation")))
        self.assertTrue(any("empty measurer" in p for p in self.mutate(measurer="")))
        self.assertTrue(any("real-world" in p for p in self.mutate(measurer="Hover export")))
        self.assertTrue(any("real-world" in p for p in self.mutate(capture_conditions="12 Main Street")))
        self.assertTrue(any("real-world" in p for p in self.mutate(measurer="jobnimbus")))
        self.assertTrue(any("characters outside" in p for p in self.mutate(measurer="someone@example.com")))
        self.assertTrue(any("characters outside" in p for p in self.mutate(capture_device="iPhone, 12")))
        self.assertTrue(any("consent_flag" in p for p in self.mutate(consent_flag="yes")))
        self.assertTrue(any("date" in p for p in self.mutate(date="12/02/2026")))
        self.assertTrue(any("photo_count" in p for p in self.mutate(photo_count="-1")))

    def test_duplicate_and_property_on_both_sides(self):
        h, rows = self.rows()
        dup = [dict(r) for r in rows] + [dict(rows[0])]
        self.assertTrue(any("duplicate record_id" in p for p in regmod.validate_rows(h, dup, CFG["roof_classes"])))
        both = [dict(r) for r in rows]
        both[0]["split"] = "train" if both[0]["split"] == "heldout" else "heldout"
        # row 0's property also appears on a later row only if it has two records; build that case explicitly
        extra = dict(both[0], record_id="SYN-0099", split="heldout" if both[0]["split"] == "train" else "train")
        probs = regmod.validate_rows(h, both + [extra], CFG["roof_classes"])
        self.assertTrue(any("both splits" in p for p in probs), probs)

    def test_wrong_columns(self):
        h, rows = self.rows()
        self.assertTrue(regmod.validate_rows(h[:-1], rows, CFG["roof_classes"]))
        self.assertTrue(regmod.validate_rows(h + ("extra",), rows, CFG["roof_classes"]))

    def test_validator_cli(self):
        import validate_registry
        buf = io.StringIO()
        with redirect_stdout(buf):
            self.assertEqual(validate_registry.main([os.path.join(EVAL, "registry.csv")]), 0)
        self.assertIn("no property on both sides", buf.getvalue())
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "bad.csv")
            h, rows = self.rows()
            rows = [dict(r) for r in rows]
            rows[0]["synthetic"] = "no"
            with open(p, "w", newline="") as fh:
                w = csv.DictWriter(fh, fieldnames=list(h)); w.writeheader(); w.writerows(rows)
            buf = io.StringIO()
            with redirect_stdout(buf):
                self.assertEqual(validate_registry.main([p]), 1)
            self.assertIn("INVALID", buf.getvalue())


class Config(unittest.TestCase):
    def test_every_shipped_threshold_is_proposed_or_tbd(self):
        st = {k: t["status"] for k, t in CFG["thresholds"].items()}
        self.assertEqual(set(st.values()), {"PROPOSED", "TBD"})
        self.assertEqual(sorted(k for k, v in st.items() if v == "TBD"), ["area_bias_abs_pct_max", "processing_p50_ms_max", "processing_p90_ms_max"])
        for k, t in CFG["thresholds"].items():
            self.assertEqual(t["value"] is None, t["status"] == "TBD", k)

    def test_values_match_06(self):
        v = {k: t["value"] for k, t in CFG["thresholds"].items()}
        self.assertEqual((v["area_median_abs_pct_max"], v["area_median_abs_pct_stretch"], v["area_p90_abs_pct_max"]), (3.0, 1.0, 5.0))
        self.assertEqual((v["edge_tolerance_abs_ft"], v["edge_tolerance_rel"], v["edge_pass_rate_min"]), (1.0, 0.05, 0.90))
        self.assertEqual((v["pitch_tolerance_x12"], v["pitch_pass_rate_min"]), (0.5, 0.90))
        self.assertEqual((v["incomplete_or_rejected_rate_max"], v["heldout_properties_min"], v["heldout_properties_recommended"]), (0.20, 30, 50))

    def test_loader_rules(self):
        def load(th_patch):
            c = copy.deepcopy(CFG)
            c["thresholds"].update(th_patch)
            with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fh:
                json.dump(c, fh)
            try:
                return cfgmod.load_config(fh.name)
            finally:
                os.unlink(fh.name)
        with self.assertRaises(ValueError):
            load({"area_bias_abs_pct_max": {"value": 1.0, "status": "TBD", "source": "x"}})       # TBD with a value
        with self.assertRaises(ValueError):
            load({"area_p90_abs_pct_max": {"value": None, "status": "PROPOSED", "source": "x"}})  # value missing
        with self.assertRaises(ValueError):
            load({"area_p90_abs_pct_max": {"value": 5, "status": "MAYBE", "source": "x"}})
        with self.assertRaises(ValueError):
            load({"area_p90_abs_pct_max": {"value": 5, "status": "PROPOSED"}})                      # no source


class BlackBox(unittest.TestCase):
    """eval/ must stay a black box: no engine, geometry or server code, no internal fields, stdlib only."""

    FORBIDDEN_MODULES = {"gablemanual", "roofgeom", "geometry", "gable_manual", "gable-manual", "server", "src", "capture", "capture_schema",
                         "photoqc", "photo_qc", "scripts", "gable_worker", "qc_worker", "pg", "psycopg2", "numpy", "scipy", "requests"}
    NETWORK_OR_PROC = {"socket", "ssl", "http", "urllib", "ftplib", "smtplib", "subprocess", "multiprocessing", "ctypes", "asyncio"}
    INTERNAL_FIELDS = {"partial", "vertices", "provenance", "measurements", "issues", "traceSet", "graphVersions", "edits", "graph", "engine", "sketch", "svg",
                       "references", "plan_area_sqft", "lf", "lf_total"}
    FORBIDDEN_TEXT = re.compile(r"gablemanual|roofgeom|gable-manual|geometry/|server/|\bsrc/capture|JOBNIMBUS_API_KEY|DATABASE_URL|GEMINI|os\.environ|getenv", re.I)
    NAMES = re.compile(r"\b(Todd|Kennedy|Michael|Tester|Designer|Coder|Scranton|Tech|Mini|QC)\b")

    def py_files(self):
        out = []
        for root, _, files in os.walk(EVAL):
            if "__pycache__" in root:
                continue
            out += [os.path.join(root, f) for f in files if f.endswith(".py")]
        return sorted(out)

    def all_files(self):
        out = []
        for root, _, files in os.walk(EVAL):
            if "__pycache__" in root:
                continue
            out += [os.path.join(root, f) for f in files]
        return sorted(out)

    def local_modules(self):
        return {os.path.splitext(f)[0] for f in os.listdir(EVAL) if f.endswith(".py")}

    def test_imports(self):
        files = self.py_files()
        self.assertGreaterEqual(len(files), 6)
        std = set(sys.stdlib_module_names)
        local = self.local_modules()
        for path in files:
            tree = ast.parse(read(path), path)
            for node in ast.walk(tree):
                mods = []
                if isinstance(node, ast.Import):
                    mods = [a.name for a in node.names]
                elif isinstance(node, ast.ImportFrom):
                    self.assertEqual(node.level, 0, f"{path}: relative import")
                    mods = [node.module or ""]
                for m in mods:
                    top = m.split(".")[0]
                    rel = os.path.relpath(path, EVAL)
                    self.assertNotIn(top, self.FORBIDDEN_MODULES, f"{rel}: forbidden import {m}")
                    self.assertNotIn(top, self.NETWORK_OR_PROC, f"{rel}: network/process import {m}")
                    self.assertTrue(top in std or top in local, f"{rel}: {m} is neither standard library nor an eval/ module")

    def test_no_path_hopping_or_forbidden_text(self):
        me = os.path.abspath(__file__)
        for path in self.py_files():
            if os.path.abspath(path) == me:
                continue
            text = read(path)
            self.assertIsNone(self.FORBIDDEN_TEXT.search(text), f"{os.path.relpath(path, EVAL)}: forbidden text {self.FORBIDDEN_TEXT.search(text)}")
            for m in re.findall(r"sys\.path\.(?:insert|append)\(([^)]*\))", text):
                self.assertNotIn("..", m)
                self.assertNotRegex(m, r"REPO|root", f"{path}: sys.path points outside eval/")

    def test_no_internal_field_names_in_code(self):
        me = os.path.abspath(__file__)
        for path in self.py_files():
            if os.path.abspath(path) == me:
                continue
            tree = ast.parse(read(path), path)
            docstrings = {id(n.value) for n in ast.walk(tree) if isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant)}
            for n in ast.walk(tree):
                if isinstance(n, ast.Constant) and isinstance(n.value, str) and id(n) not in docstrings:
                    self.assertNotIn(n.value, self.INTERNAL_FIELDS, f"{os.path.relpath(path, EVAL)}: internal field {n.value!r} used in code")
                if isinstance(n, ast.Attribute):
                    self.assertNotIn(n.attr, {"partial", "vertices", "provenance"}, path)

    def test_no_staff_names_and_files_are_plain_text_or_json_or_csv(self):
        me = os.path.abspath(__file__)
        for path in self.all_files():
            if os.path.abspath(path) == me:
                continue
            rel = os.path.relpath(path, EVAL)
            self.assertTrue(rel.endswith((".py", ".md", ".json", ".csv")), f"unexpected file type {rel}")
            text = read(path)
            self.assertIsNone(self.NAMES.search(text), f"{rel}: staff name {self.NAMES.search(text)}")

    def test_fixtures_are_synthetic(self):
        for rec in jload("truth.json") + jload("pred.json"):
            self.assertRegex(rec["record_id"], r"^SYN-\d{4}$")
        for name in ("registry.csv",):
            with open(os.path.join(FIX, name), newline="") as fh:
                for r in csv.DictReader(fh):
                    self.assertEqual(r["synthetic"], "yes")


if __name__ == "__main__":
    unittest.main()
