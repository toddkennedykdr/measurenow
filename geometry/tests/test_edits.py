"""Vertex-edit recalculation."""
import math
import unittest

from roofgeom import GeometryError, RoofGraph, measure
from roofgeom import synthetic as syn


def rel(a, b):
    return abs(a - b) / b


class VertexEdits(unittest.TestCase):
    def test_raising_gable_ridge_matches_new_analytic_pitch(self):
        g, _ = syn.gable(40, 24, 6)
        before = measure(g)
        # lift both ridge vertices to rise = 10/12 * 12 run => z = 10
        g.edit_vertices({"R0": (0, 12, 10), "R1": (40, 12, 10)})
        after = measure(g)
        s = math.sqrt(1 + (10 / 12.0) ** 2)
        self.assertNotEqual(before.graph_version, after.graph_version)
        for f in after.facets.values():
            self.assertAlmostEqual(f.pitch, 10.0, delta=1e-9)
        self.assertLessEqual(rel(after.total_area, 40 * 24 * s), 1e-9)
        self.assertLessEqual(rel(after.lf["rake"], 4 * 12 * s), 1e-9)
        self.assertAlmostEqual(after.lf["eave"], 80.0, places=9)  # unchanged
        self.assertAlmostEqual(after.lf["ridge"], 40.0, places=9)
        self.assertGreater(after.squares, before.squares)

    def test_all_dependents_recalculate_on_single_vertex_move(self):
        g, _ = syn.hip(40, 24, 6)
        # slide the whole ridge sideways in x: ridge length and both hips on that end change
        m0 = measure(g)
        g.move_vertex("R1", (30, 12, 6))
        m1 = measure(g)
        self.assertAlmostEqual(m1.lf["ridge"], 30 - 12, places=9)
        self.assertNotAlmostEqual(m1.lf["hip"], m0.lf["hip"], places=3)
        # facets touching R1 changed, left facet (A, D, R0) did not
        self.assertAlmostEqual(m1.facets["left"].area, m0.facets["left"].area, places=9)
        self.assertNotAlmostEqual(m1.facets["right"].area, m0.facets["right"].area, places=3)

    def test_edit_back_restores_original_exactly(self):
        g, exp = syn.l_gable(50, 28, 10, 14, 16, 7, 33.0, (10, 20, 0))
        m0 = measure(g)
        old = g.vertices["P"]
        g.move_vertex("P", (old[0] + 1.5, old[1], old[2]))
        g.move_vertex("P", old)
        m1 = measure(g)
        self.assertEqual(m0.total_area, m1.total_area)
        self.assertEqual(m0.lf, m1.lf)

    def test_non_planar_edit_is_flagged_and_strict_raises(self):
        g, _ = syn.gable(40, 24, 6)
        g.move_vertex("S0", (0, 0, 3))  # lifts one eave corner off its facet plane
        with self.assertRaises(GeometryError):
            measure(g)
        m = measure(g, strict=False)
        self.assertIn("non_planar", [i.code for i in m.issues])
        self.assertGreater(m.total_area, 0)

    def test_edit_is_atomic_and_logged(self):
        g, _ = syn.gable(40, 24, 6)
        before = g.vertices
        with self.assertRaises(GeometryError):
            g.edit_vertices({"R0": (0, 12, 9), "NOPE": (0, 0, 0)})
        self.assertEqual(g.vertices, before)
        self.assertEqual(g.edit_log, [])
        with self.assertRaises(GeometryError):
            g.move_vertex("R0", (float("nan"), 0, 0))
        g.move_vertex("R0", (0, 12, 7), source="inspector")
        self.assertEqual(len(g.edit_log), 1)
        e = g.edit_log[0]
        self.assertEqual((e.vertex, e.source, e.old, e.new), ("R0", "inspector", (0.0, 12.0, 6.0), (0.0, 12.0, 7.0)))

    def test_many_pitch_edits_exact_to_hundredth(self):
        for target in [3, 4, 4.25, 5.5, 6, 7.75, 9, 11, 12, 13.5]:
            with self.subTest(pitch=target):
                g, _ = syn.gable(36, 24, 2)
                z = target  # run is 12 => rise = target
                g.edit_vertices({"R0": (0, 12, z), "R1": (36, 12, z)})
                m = measure(g)
                for f in m.facets.values():
                    self.assertAlmostEqual(f.pitch, target, delta=0.01)

    def test_graph_json_roundtrip_preserves_measurements(self):
        g, _ = syn.l_gable(50, 28, 10, 14, 16, 7, 20.0, (5, 5, 0))
        g2 = RoofGraph.from_dict(g.to_dict())
        self.assertEqual(measure(g).to_dict()["lf"], measure(g2).to_dict()["lf"])
        self.assertEqual(measure(g).total_area, measure(g2).total_area)


if __name__ == "__main__":
    unittest.main()
