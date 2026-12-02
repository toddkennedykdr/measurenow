import math
import unittest

from roofgeom import GeometryError, RoofGraph, facet_pitch, measure, validate
from roofgeom import synthetic as syn
from roofgeom.triangulate import triangulate, triangle_area


class Triangulation(unittest.TestCase):
    def test_nonconvex_polygon_area_3d(self):
        # L-shaped flat polygon in the plane z = 0.5*x, area of footprint = 3*1 + 1*1 = 4 (plan)
        pts = [(0, 0, 0), (3, 0, 1.5), (3, 1, 1.5), (1, 1, .5), (1, 2, .5), (0, 2, 0)]
        tris = triangulate(pts)
        self.assertEqual(len(tris), 4)
        area = sum(triangle_area(pts[i], pts[j], pts[k]) for i, j, k in tris)
        self.assertAlmostEqual(area, 4 * math.sqrt(1.25), places=9)

    def test_collinear_midpoint_vertex_ok(self):
        pts = [(0, 0, 0), (5, 0, 0), (10, 0, 0), (10, 4, 0), (0, 4, 0)]
        area = sum(triangle_area(pts[i], pts[j], pts[k]) for i, j, k in triangulate(pts))
        self.assertAlmostEqual(area, 40.0, places=9)

    def test_self_intersecting_rejected(self):
        bow = [(0, 0, 0), (2, 2, 0), (2, 0, 0), (0, 2, 0)]
        with self.assertRaises(GeometryError):
            triangulate(bow)

    def test_pitch_helper(self):
        self.assertAlmostEqual(facet_pitch((0, -6, 12)), 6.0, places=12)
        self.assertEqual(facet_pitch((1, 0, 0)), None)
        self.assertAlmostEqual(facet_pitch((0, 0, -3)), 0.0)


class Validation(unittest.TestCase):
    def test_unknown_class_duplicate_edge_unknown_vertex(self):
        g = RoofGraph()
        g.add_vertex("a", (0, 0, 0))
        g.add_vertex("b", (1, 0, 0))
        with self.assertRaises(GeometryError):
            g.add_edge("a", "b", "gutter")
        g.add_edge("a", "b", "eave")
        with self.assertRaises(GeometryError):
            g.add_edge("b", "a", "ridge")  # same pair, reversed
        with self.assertRaises(GeometryError):
            g.add_edge("a", "zz", "eave")
        with self.assertRaises(GeometryError):
            g.add_vertex("a", (1, 1, 1))
        with self.assertRaises(GeometryError):
            g.add_facet("f", ["a", "b"])

    def test_unclassified_and_orphan_edges_flagged(self):
        g, _ = syn.gable(40, 24, 6)
        h = RoofGraph.from_dict({**g.to_dict(), "edges": g.to_dict()["edges"][1:]})
        self.assertIn("unclassified_edge", [i.code for i in validate(h)])
        with self.assertRaises(GeometryError):
            measure(h)
        g.add_vertex("X", (0, 0, 20))
        g.add_edge("X", "S0", "flashing")
        self.assertIn("orphan_edge", [i.code for i in validate(g)])

    def test_class_mismatch_is_warning_only(self):
        g, _ = syn.gable(40, 24, 6)
        d = g.to_dict()
        for e in d["edges"]:
            if e["class"] == "ridge":
                e["class"] = "eave"  # ridge borders 2 facets, eave expects 1
        m = measure(RoofGraph.from_dict(d))
        self.assertEqual([i.code for i in m.issues], ["edge_class_mismatch"])
        self.assertEqual(m.issues[0].level, "warning")

    def test_vertical_and_degenerate_facets(self):
        g = RoofGraph()
        for k, v in {"a": (0, 0, 0), "b": (4, 0, 0), "c": (4, 0, 3), "d": (0, 0, 3)}.items():
            g.add_vertex(k, v)
        for a, b in [("a", "b"), ("b", "c"), ("c", "d"), ("d", "a")]:
            g.add_edge(a, b, "flashing")
        g.add_facet("wall", ["a", "b", "c", "d"])
        m = measure(g, strict=False)
        self.assertIn("vertical_facet", [i.code for i in m.issues])
        self.assertIsNone(m.facets["wall"].pitch)
        with self.assertRaises(GeometryError):
            measure(g)

    def test_validate_checks_planarity_and_honours_planar_tol(self):
        # Tester INFO-1: validate() used to ignore planar_tol and skip the planarity check.
        g, _ = syn.gable(40, 24, 6)
        self.assertEqual(validate(g), [])
        g.move_vertex("S0", (0, 0, 3))  # lifts one eave corner off the south facet plane
        issues = validate(g)
        self.assertEqual([i.code for i in issues if i.level == "error"], ["non_planar"])
        self.assertIn("south", issues[0].message)
        # a loose tolerance accepts the same deviation; a tight one still rejects a small one
        self.assertEqual(validate(g, planar_tol=5.0), [])
        h, _ = syn.gable(40, 24, 6)
        h.move_vertex("S0", (0, 0, 0.05))
        self.assertEqual([i.code for i in validate(h, planar_tol=0.01)], ["non_planar"])
        self.assertEqual(validate(h, planar_tol=0.1), [])
        # measure() reports it exactly once and agrees with validate()
        m = measure(h, strict=False, planar_tol=0.01)
        self.assertEqual([i.code for i in m.issues], ["non_planar"])
        with self.assertRaises(GeometryError):
            measure(h, planar_tol=0.01)
        self.assertGreater(measure(h, planar_tol=0.1).total_area, 0)

    def test_validate_flags_vertical_facet(self):
        g = RoofGraph()
        for k, v in {"a": (0, 0, 0), "b": (4, 0, 0), "c": (4, 0, 3), "d": (0, 0, 3)}.items():
            g.add_vertex(k, v)
        for a, b in [("a", "b"), ("b", "c"), ("c", "d"), ("d", "a")]:
            g.add_edge(a, b, "flashing")
        g.add_facet("wall", ["a", "b", "c", "d"])
        self.assertEqual([i.code for i in validate(g)], ["vertical_facet"])

    def test_empty_graph(self):
        with self.assertRaises(GeometryError):
            measure(RoofGraph())

    def test_measure_is_deterministic(self):
        g, _ = syn.l_gable(60, 30, 20, 16, 20, 8, 123.0, (7, 8, 9))
        self.assertEqual(measure(g).to_dict(), measure(g).to_dict())

    def test_builders_reject_invalid_dims(self):
        with self.assertRaises(ValueError):
            syn.hip(20, 24, 6)
        with self.assertRaises(ValueError):
            syn.l_gable(40, 20, 5, 25, 10, 6)


if __name__ == "__main__":
    unittest.main()
