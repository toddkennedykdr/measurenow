""">= 50 synthetic roofs checked against closed-form answers."""
import unittest

from roofgeom import EDGE_CLASSES, measure
from roofgeom.cases import all_cases

AREA_EDGE_TOL = 1e-3     # 0.1 %
PITCH_TOL = 0.01         # x/12


def rel(a, b):
    return abs(a - b) / b if b else abs(a - b)


class SyntheticRoofs(unittest.TestCase):
    def test_catalogue_size_and_mix(self):
        cases = all_cases()
        self.assertGreaterEqual(len(cases), 50)
        kinds = {}
        for _, build in cases:
            kind = build()[1].kind
            kinds[kind] = kinds.get(kind, 0) + 1
        for k in ("gable", "hip", "l_gable"):
            self.assertGreaterEqual(kinds[k], 10, k)
        self.assertEqual(len({n for n, _ in cases}), len(cases), "case names must be unique")

    def test_every_roof_matches_analytic_answers(self):
        for name, build in all_cases():
            with self.subTest(roof=name):
                g, exp = build()
                m = measure(g)
                self.assertEqual(m.errors, [])
                self.assertLessEqual(rel(m.total_area, exp.total_area), AREA_EDGE_TOL)
                self.assertLessEqual(rel(m.squares, exp.squares), AREA_EDGE_TOL)
                self.assertLessEqual(rel(m.total_area / 100, m.squares), 1e-12)
                for fid, a in exp.facet_areas.items():
                    self.assertLessEqual(rel(m.facets[fid].area, a), AREA_EDGE_TOL, fid)
                    self.assertAlmostEqual(m.facets[fid].pitch, exp.facet_pitches[fid], delta=PITCH_TOL, msg=fid)
                self.assertEqual(set(m.facets), set(exp.facet_areas))
                for c in EDGE_CLASSES:
                    want = exp.lf[c]
                    if want == 0:
                        self.assertEqual(m.lf[c], 0.0, c)
                    else:
                        self.assertLessEqual(rel(m.lf[c], want), AREA_EDGE_TOL, c)

    def test_plan_area_matches_footprint_formula(self):
        for name, build in all_cases():
            with self.subTest(roof=name):
                g, exp = build()
                m = measure(g)
                s = (1 + (exp.pitch / 12.0) ** 2) ** 0.5
                self.assertLessEqual(rel(m.total_area / s, m.total_plan_area), 1e-9)

    def test_shared_edges_counted_once(self):
        # Gable: the ridge borders two facets but its length appears once in LF.
        from roofgeom import synthetic as syn
        g, exp = syn.gable(40, 24, 6)
        m = measure(g)
        self.assertAlmostEqual(m.lf["ridge"], 40.0, places=9)
        self.assertEqual(len(m.edge_lengths), 7)
        self.assertAlmostEqual(m.lf_total, sum(m.edge_lengths.values()), places=9)
        # Hip: 4 hips + 1 ridge + 4 eaves = 9 unique edges
        g, exp = syn.hip(40, 24, 6)
        self.assertEqual(len(measure(g).edge_lengths), 9)

    def test_all_six_edge_classes_exercised(self):
        used = set()
        for _, build in all_cases():
            g, _ = build()
            used |= {e.cls for e in g.edges}
        self.assertEqual(used, set(EDGE_CLASSES))


if __name__ == "__main__":
    unittest.main()
