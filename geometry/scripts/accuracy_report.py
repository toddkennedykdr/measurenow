"""Print max observed errors over the synthetic acceptance catalogue.

Run from the repo root:  python3 geometry/scripts/accuracy_report.py
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from roofgeom import measure  # noqa: E402
from roofgeom.cases import all_cases  # noqa: E402


def rel(a: float, b: float) -> float:
    return abs(a - b) / b if b else abs(a - b)


def main() -> int:
    cases = all_cases()
    worst = {"total_area": 0.0, "facet_area": 0.0, "edge_lf": 0.0, "squares": 0.0, "pitch_abs_x12": 0.0}
    counts = {}
    for name, build in cases:
        g, exp = build()
        counts[exp.kind] = counts.get(exp.kind, 0) + 1
        m = measure(g)
        worst["total_area"] = max(worst["total_area"], rel(m.total_area, exp.total_area))
        worst["squares"] = max(worst["squares"], rel(m.squares, exp.squares))
        for k, v in exp.facet_areas.items():
            worst["facet_area"] = max(worst["facet_area"], rel(m.facets[k].area, v))
            worst["pitch_abs_x12"] = max(worst["pitch_abs_x12"], abs(m.facets[k].pitch - exp.facet_pitches[k]))
        for c, v in exp.lf.items():
            worst["edge_lf"] = max(worst["edge_lf"], rel(m.lf[c], v) if v else abs(m.lf[c]))
    print(f"roofs: {len(cases)}  {counts}")
    for k, v in worst.items():
        print(f"max {k}: {v:.3e}" + ("  (abs, x/12)" if k.startswith("pitch") else "  (relative)"))
    ok = all(v <= 1e-3 for k, v in worst.items() if not k.startswith("pitch")) and worst["pitch_abs_x12"] <= 0.01
    print("limits: area/edge <= 0.1% (1e-3), pitch <= 0.01/12:", "PASS" if ok else "FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
