"""MN-06 part 1 engine tests. Run from the repo root:  python3 -m unittest discover -s gable-manual/tests -t gable-manual"""
import copy
import math
import os
import sys
import unittest
import xml.etree.ElementTree as ET

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.join(HERE, ".."), os.path.join(HERE, "..", "..", "geometry")]

from gablemanual import InputError, build, edit, report  # noqa: E402
from gablemanual.cases import all_cases  # noqa: E402

AREA_TOL = 0.001   # MN-02 gates: area and edge error <= 0.1%
PITCH_TOL = 0.01   # pitch within 0.01/12
TAG_EDGE = {"front_eave": "S0|S1", "right_rake": "R1|S1"}


def live_refs(case, drop=()):
    out = []
    for r in case["references"]:
        if r["role"] in drop:
            continue
        pitch = r["role"] == "pitch_inclinometer"
        out.append({"edge_key": "R1|S1" if pitch else TAG_EDGE[r["edgeTag"]], "role": r["role"],
                    "unit": "x12" if pitch else "in", "value": r["value"]})
    return out


def request(case, refs=None):
    req = {"input": case["input"], "references": live_refs(case) if refs is None else refs}
    if case["input"] == "plan":
        req["plan"] = copy.deepcopy(case["plan"])
    else:
        req["traces"] = [{k: v for k, v in t.items() if k != "shotNo"} | {"photoId": f"p{t['shotNo']}"} for t in case["traces"]]
        req["shots"] = {f"p{n}": n for n in range(1, 9)}
    return req


def full(case, refs=None):
    b = build(request(case, refs))
    rep = report({"build": b, "graph": b["graph"], "graphVersion": 1 if b["graph"] else None,
                  "references": live_refs(case) if refs is None else refs})
    return b, rep


def rel(a, b):
    return abs(a - b) / abs(b)


CASES = all_cases()


class AcceptanceGables(unittest.TestCase):
    def test_ten_cases_cover_plan_and_photo_and_vary_inputs(self):
        self.assertEqual(len(CASES), 10)
        self.assertEqual(sorted({c["input"] for c in CASES}), ["photo", "plan"])
        self.assertGreaterEqual(len({c["pitch"] for c in CASES}), 7)
        self.assertGreaterEqual(len({c["building"]["eave_overhang_ft"] for c in CASES}), 4)
        self.assertGreaterEqual(len({c["building"]["wall_length_ft"] for c in CASES}), 8)

    def test_each_gable_matches_the_analytic_answer_within_mn02_gates(self):
        for c in CASES:
            with self.subTest(case=c["id"]):
                b, rep = full(c)
                e = c["expected"]
                self.assertEqual(b["status"], "complete", b)
                self.assertEqual(rep["status"], "complete", (rep["blocking"], rep["warnings"]))
                self.assertFalse(rep["verified"])
                self.assertLessEqual(rel(rep["total_area_sqft"], e["total_area"]), AREA_TOL)
                self.assertLessEqual(rel(rep["squares"], e["squares"]), AREA_TOL)
                for cls in ("eave", "rake", "ridge"):
                    self.assertLessEqual(rel(rep["lf"][cls], e["lf"][cls]), AREA_TOL, cls)
                for cls in ("hip", "valley", "flashing"):
                    self.assertEqual(rep["lf"][cls], 0.0)
                facets = {f["id"]: f for f in rep["facets"]}
                for fid in ("south", "north"):
                    self.assertLessEqual(rel(facets[fid]["area_sqft"], e["facet_areas"][fid]), AREA_TOL)
                    self.assertLessEqual(abs(facets[fid]["pitch_x12"] - e["facet_pitches"][fid]), PITCH_TOL)
                edges = {x["key"]: x for x in rep["edges"]}
                self.assertEqual(len(edges), 7)
                self.assertLessEqual(rel(edges["S0|S1"]["length_ft"], e["eave_length_ft"]), AREA_TOL)
                for k in ("R0|S0", "R1|S1", "N0|R0", "N1|R1"):
                    self.assertLessEqual(rel(edges[k]["length_ft"], e["rake_length_ft"]), AREA_TOL)

    def test_overhang_is_inside_the_drip_edge_numbers(self):
        c = next(x for x in CASES if x["building"]["eave_overhang_ft"] == 2.0)
        _, rep = full(c)
        wall_only = c["building"]["wall_depth_ft"]
        self.assertGreater(rep["edges"][0]["length_ft"], 0)
        self.assertAlmostEqual(rep["vertices"]["N0"]["xyz"][1], wall_only + 4.0, places=6)

    def test_rotation_and_plan_scale_do_not_change_results(self):
        c = CASES[0]
        base = full(c)[1]["total_area_sqft"]
        c2 = copy.deepcopy(c)
        for pl in c2["plan"]["polylines"]:
            pl["points"] = [[p[1] * 3.7 + 11, -p[0] * 3.7 - 5] for p in pl["points"]]
        self.assertLessEqual(rel(full(c2)[1]["total_area_sqft"], base), 1e-9)

    def test_results_are_deterministic(self):
        for c in CASES[:3] + CASES[5:7]:
            self.assertEqual(full(c)[1], full(c)[1])


class MissingInputsStayProvisional(unittest.TestCase):
    def assertProvisional(self, rep, code):
        self.assertEqual(rep["status"], "provisional")
        self.assertIn(code, rep["missing"])
        self.assertIsNone(rep["measurements"])
        self.assertIsNone(rep["squares"])
        self.assertEqual(rep["facets"], [])
        self.assertIn("PROVISIONAL", rep["svg"])

    def test_no_pitch_lists_it_and_gives_no_sloped_numbers(self):
        c = CASES[0]
        b, rep = full(c, live_refs(c, drop=("pitch_inclinometer",)))
        self.assertProvisional(rep, "pitch_reference")
        self.assertIsNone(b["graph"])
        p = rep["partial"]
        self.assertNotIn("total_area", p)
        self.assertNotIn("lf_rake", p)
        self.assertAlmostEqual(p["lf_eave"], 2 * c["expected"]["eave_length_ft"], places=2)
        self.assertLessEqual(rel(p["plan_area_sqft"], c["expected"]["eave_length_ft"] * c["expected"]["depth_ft"]), AREA_TOL)

    def test_no_eave_length_lists_it_and_gives_no_dimensions(self):
        c = CASES[1]
        b, rep = full(c, live_refs(c, drop=("primary_scale",)))
        self.assertProvisional(rep, "eave_length_reference")
        self.assertEqual(rep["partial"], {})

    def test_photo_without_rake_length_lists_it(self):
        c = CASES[5]
        b, rep = full(c, live_refs(c, drop=("secondary_scale",)))
        self.assertProvisional(rep, "rake_length_reference")
        self.assertNotIn("depth_ft", rep["partial"])

    def test_photo_without_gable_rakes_lists_it(self):
        c = copy.deepcopy(CASES[7])
        c["traces"] = [t for t in c["traces"] if t["edgeClass"] != "rake"]
        b, rep = full(c)
        self.assertProvisional(rep, "gable_photo_rake_traces")

    def test_plan_without_back_eave_or_ridge_lists_them(self):
        c = copy.deepcopy(CASES[0])
        c["plan"]["polylines"] = [p for p in c["plan"]["polylines"] if p.get("side") != "back" and p["edgeClass"] != "ridge"]
        b, rep = full(c)
        self.assertProvisional(rep, "back_eave_trace")
        self.assertIn("ridge_trace", rep["missing"])

    def test_nothing_at_all(self):
        b = build({"input": "plan", "plan": {"polylines": []}, "references": []})
        self.assertEqual(sorted(b["missing"]), sorted(["eave_length_reference", "pitch_reference", "front_eave_trace", "back_eave_trace", "ridge_trace"]))
        self.assertEqual(b["partial"], {})


class InputsThatDoNotFitAreBlocking(unittest.TestCase):
    def codes(self, rep):
        return [x["code"] for x in rep["blocking"]]

    def test_off_centre_ridge(self):
        c = copy.deepcopy(CASES[0])
        ridge = next(p for p in c["plan"]["polylines"] if p["edgeClass"] == "ridge")
        ridge["points"] = [[x, y + 15] for x, y in ridge["points"]]  # 1.5 ft at k=10 on a 30 ft depth: 5%
        b, rep = full(c)
        self.assertEqual(rep["status"], "provisional")
        self.assertIn("ridge_not_centered", self.codes(rep))
        self.assertIsNone(b["graph"])

    def test_non_parallel_or_unequal_eaves(self):
        c = copy.deepcopy(CASES[0])
        back = next(p for p in c["plan"]["polylines"] if p.get("side") == "back")
        back["points"][0][1] += 20
        self.assertIn("eaves_not_parallel", self.codes(full(c)[1]))
        c = copy.deepcopy(CASES[0])
        back = next(p for p in c["plan"]["polylines"] if p.get("side") == "back")
        back["points"][1][0] -= 20
        self.assertIn("eaves_not_equal", self.codes(full(c)[1]))

    def test_crooked_trace(self):
        c = copy.deepcopy(CASES[0])
        front = next(p for p in c["plan"]["polylines"] if p.get("side") == "front")
        front["points"][1][1] += 12
        self.assertIn("trace_not_straight", self.codes(full(c)[1]))

    def test_uneven_gable_in_photo(self):
        c = copy.deepcopy(CASES[5])
        c["traces"][1]["points"][1][0] += 60
        rep = full(c)[1]
        self.assertIn("rakes_not_symmetric", self.codes(rep))
        self.assertEqual(rep["status"], "provisional")

    def test_photo_pitch_far_from_verified_pitch_blocks(self):
        c = CASES[5]
        refs = [dict(r, value=9.0) if r["role"] == "pitch_inclinometer" else r for r in live_refs(c)]
        rep = full(c, refs)[1]
        self.assertIn("photo_pitch_disagrees", self.codes(rep))

    def test_plan_rake_reference_disagreeing_blocks(self):
        c = CASES[4]
        refs = [dict(r, value=r["value"] * 1.05) if r["role"] == "secondary_scale" else r for r in live_refs(c)]
        self.assertIn("rake_reference_disagrees", self.codes(full(c, refs)[1]))

    def test_two_gable_ends_disagreeing_blocks(self):
        c = copy.deepcopy(CASES[6])
        for t in c["traces"]:
            if t["shotNo"] == 7:  # a uniform zoom of one photo changes nothing: scale comes from the rake reference
                t["points"] = [[x * 1.05, y * 1.05] for x, y in t["points"]]
        self.assertEqual(full(c)[1]["status"], "complete")
        for t in c["traces"]:
            if t["shotNo"] == 7:  # a wider base on one end only: the two ends now disagree on the depth
                t["points"] = [[x * 1.05, y] for x, y in t["points"]]
        rep = full(c)[1]
        self.assertEqual(rep["status"], "provisional")
        self.assertIn("gable_ends_disagree", self.codes(rep))


    def test_an_optional_plan_rake_that_stops_short_of_the_ridge_is_refused(self):
        c = copy.deepcopy(CASES[0])
        # shorten the first rake: one end stays on the front-left corner, the other stops halfway to the ridge
        rake = next(p for p in c["plan"]["polylines"] if p["edgeClass"] == "rake")
        a, b = rake["points"][0], rake["points"][-1]
        rake["points"] = [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]]
        with self.assertRaises(InputError) as ctx:
            build(request(c))
        self.assertIn("does_not_reach_ridge", str(ctx.exception))
        self.assertIn("plan_rake", str(ctx.exception))

    def test_a_plan_with_no_rakes_still_builds(self):
        c = copy.deepcopy(CASES[0])
        c["plan"]["polylines"] = [p for p in c["plan"]["polylines"] if p["edgeClass"] != "rake"]
        b, rep = full(c)
        self.assertEqual(rep["status"], "complete")
        self.assertLessEqual(rel(rep["total_area_sqft"], c["expected"]["total_area"]), AREA_TOL)

    def test_a_plan_rake_traced_along_the_whole_gable_end_is_accepted(self):
        # front corner to back corner: the ridge end sits on that segment, so the rake does reach the ridge
        c = copy.deepcopy(CASES[0])
        rakes = [p for p in c["plan"]["polylines"] if p["edgeClass"] == "rake"]
        rakes[0]["points"] = [rakes[0]["points"][0], [rakes[0]["points"][0][0], rakes[0]["points"][0][1] + (rakes[0]["points"][-1][1] - rakes[0]["points"][0][1]) * 2]]
        # easier: use the known front and back left corners from the front and back eave traces
        front = next(p for p in c["plan"]["polylines"] if p.get("side") == "front")
        back = next(p for p in c["plan"]["polylines"] if p.get("side") == "back")
        # left ends: the points with the smaller x in unrotated g01, but the plan may be rotated.
        # pair the first front point with the nearest back point
        fa = front["points"][0]
        ba = min(back["points"], key=lambda q: (q[0] - fa[0]) ** 2 + (q[1] - fa[1]) ** 2)
        rakes[0]["points"] = [fa, ba]
        b, rep = full(c)
        self.assertEqual(rep["status"], "complete", (rep.get("blocking"), str(rep)[:200]))

class BadRequests(unittest.TestCase):
    def test_rejected(self):
        c = CASES[5]
        for mutate in (
            lambda r: r.update(input="sfm"),
            lambda r: r["traces"][0].update(points=[[0, 0], [float("nan"), 1]]),
            lambda r: r["traces"][0].update(points=[[0, 0]] * 201),
            lambda r: r["traces"][0].update(edgeClass="hip"),
            lambda r: r["traces"][0].update(photoId="nope"),
            lambda r: r["shots"].update(p3=2),           # a corner shot is not square-on
            lambda r: r["traces"][0].update(points=[[5, 5], [5, 5]]),
            lambda r: r.update(references=[{"edge_key": "X|Y", "role": "primary_scale", "unit": "in", "value": 1}]),
        ):
            req = request(c)
            mutate(req)
            with self.assertRaises(InputError):
                build(req)


class EditsRecalculate(unittest.TestCase):
    def setUp(self):
        self.c = CASES[0]
        self.b, self.rep = full(self.c)
        self.L, self.W = self.c["expected"]["eave_length_ft"], self.c["expected"]["depth_ft"]

    def after(self, moves, prov=None):
        e = edit({"graph": self.b["graph"], "moves": moves})
        return e, report({"build": self.b, "graph": e["graph"], "graphVersion": 2, "references": live_refs(self.c),
                          "provenance": prov or {k: {"source": "inspector_manual", "graphVersion": 2} for k in moves}})

    def test_raising_the_ridge_recalculates_pitch_area_and_rakes(self):
        z = self.rep["vertices"]["R0"]["xyz"][2]
        new_pitch = 8.0
        nz = (self.W / 2) * new_pitch / 12
        e, rep = self.after({"R0": [0, self.W / 2, nz], "R1": [self.L, self.W / 2, nz]})
        self.assertNotAlmostEqual(z, nz)
        s = math.sqrt(1 + (new_pitch / 12) ** 2)
        for f in rep["facets"]:
            self.assertLessEqual(abs(f["pitch_x12"] - new_pitch), PITCH_TOL)
            self.assertLessEqual(rel(f["area_sqft"], self.L * self.W / 2 * s), AREA_TOL)
        self.assertLessEqual(rel(rep["lf"]["rake"], 4 * self.W / 2 * s), AREA_TOL)
        self.assertLessEqual(rel(rep["lf"]["eave"], 2 * self.L), AREA_TOL)
        self.assertLessEqual(rel(rep["squares"], self.L * self.W * s / 100), AREA_TOL)
        # the verified pitch now disagrees with the drawing: flagged, PROVISIONAL, numbers still shown
        self.assertEqual(rep["status"], "provisional")
        self.assertIn("facet_pitch_differs_from_reference", [w["code"] for w in rep["warnings"]])
        self.assertTrue(rep["manuallyAdjusted"])
        self.assertEqual(rep["vertices"]["R0"]["provenance"]["source"], "inspector_manual")
        self.assertEqual(rep["vertices"]["S0"]["provenance"]["source"], "derived_from_traces_and_references")
        self.assertEqual([x["vertex"] for x in e["edits"]], ["R0", "R1"])
        self.assertEqual(e["edits"][0]["before"], self.rep["vertices"]["R0"]["xyz"])

    def test_lengthening_the_building_flags_the_eave_reference(self):
        d = 2.0
        moves = {k: [self.rep["vertices"][k]["xyz"][0] + d] + self.rep["vertices"][k]["xyz"][1:] for k in ("S1", "R1", "N1")}
        _, rep = self.after(moves)
        self.assertLessEqual(rel(rep["lf"]["eave"], 2 * (self.L + d)), AREA_TOL)
        self.assertLessEqual(rel(rep["lf"]["ridge"], self.L + d), AREA_TOL)
        self.assertIn("edge_differs_from_reference", [w["code"] for w in rep["warnings"]])
        self.assertEqual(rep["status"], "provisional")

    def test_a_move_that_breaks_a_facet_keeps_numbers_but_reports_errors(self):
        v = self.rep["vertices"]["S1"]["xyz"]
        _, rep = self.after({"S1": [v[0], v[1], v[2] + 3]})
        self.assertEqual(rep["status"], "provisional")
        self.assertIn("geometry_errors", [b["code"] for b in rep["blocking"]])
        self.assertIsNotNone(rep["total_area_sqft"])

    def test_moving_back_to_the_original_restores_complete(self):
        v = self.rep["vertices"]["S1"]["xyz"]
        e = edit({"graph": self.b["graph"], "moves": {"S1": [v[0] + 1, v[1], v[2]]}})
        e2 = edit({"graph": e["graph"], "moves": {"S1": v}})
        rep = report({"build": self.b, "graph": e2["graph"], "graphVersion": 3, "references": live_refs(self.c)})
        self.assertEqual(rep["status"], "complete")
        self.assertLessEqual(rel(rep["total_area_sqft"], self.c["expected"]["total_area"]), AREA_TOL)

    def test_a_no_op_key_is_not_an_edit(self):
        v = self.rep["vertices"]
        nz = v["R0"]["xyz"][:]
        nz[2] += 1
        e, rep = self.after({"R0": nz, "S0": v["S0"]["xyz"], "S1": v["S1"]["xyz"]})
        self.assertEqual([x["vertex"] for x in e["edits"]], ["R0"])
        self.assertEqual(e["edits"][0]["before"], v["R0"]["xyz"])
        self.assertNotEqual(rep["vertices"]["R0"]["xyz"], v["R0"]["xyz"])
        self.assertEqual(rep["vertices"]["S0"]["xyz"], v["S0"]["xyz"])

    def test_moves_that_do_not_change_any_vertex_are_refused(self):
        v = self.rep["vertices"]
        with self.assertRaises(InputError) as ctx:
            edit({"graph": self.b["graph"], "moves": {"S0": v["S0"]["xyz"], "S1": v["S1"]["xyz"]}})
        self.assertEqual(str(ctx.exception), "moves_unchanged")

    def test_bad_edits_are_refused(self):
        for moves in ({}, {"Z9": [0, 0, 0]}, {"S0": [0, 0]}, {"S0": [0, 0, float("inf")]}, {"S0": [0, 0, 5000]}, {"S0": [True, 0, 0]}):
            with self.assertRaises(InputError):
                edit({"graph": self.b["graph"], "moves": moves})
        with self.assertRaises(InputError):
            edit({"graph": {"vertices": {}, "edges": [], "facets": []}, "moves": {"S0": [0, 0, 0]}})


class Sketch(unittest.TestCase):
    def test_svg_is_well_formed_self_contained_and_dimensioned(self):
        _, rep = full(CASES[3])
        root = ET.fromstring(rep["svg"])
        self.assertTrue(root.tag.endswith("svg"))
        svg = rep["svg"].lower()
        for bad in ("<script", "href", "onload", "javascript:", "<image", "<foreignobject"):
            self.assertNotIn(bad, svg)
        edges = {el.get("data-edge") for el in root.iter() if el.tag.endswith("line")}
        self.assertEqual(len(edges), 7)
        text = " ".join(el.text or "" for el in root.iter() if el.tag.endswith("text"))
        self.assertIn("sq ft", text)
        self.assertIn("squares", text)
        self.assertIn("/12", text)
        sk = rep["sketch"]
        self.assertEqual(len(sk["lines"]), 7)
        self.assertEqual({f["id"] for f in sk["facets"]}, {"south", "north"})

    def test_provisional_svg_lists_what_is_missing_and_no_numbers(self):
        c = CASES[0]
        _, rep = full(c, live_refs(c, drop=("pitch_inclinometer",)))
        root = ET.fromstring(rep["svg"])
        text = " ".join(el.text or "" for el in root.iter() if el.tag.endswith("text"))
        self.assertIn("PROVISIONAL", text)
        self.assertIn("pitch_reference", text)
        self.assertNotIn("sq ft", text)


if __name__ == "__main__":
    unittest.main()
