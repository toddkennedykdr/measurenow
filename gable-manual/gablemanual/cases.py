"""Ten synthetic gables with closed-form answers, plus the inspector inputs that describe them (MN-06 acceptance).

Each case is a building (wall-line length and depth), a pitch and overhangs. The roof outline (drip edge) is the
walls plus overhangs; traces and length references are of that outline, as an inspector would tape the drip edge.
Expected answers come from roofgeom.synthetic.gable (closed form), never from the engine.

Traces are synthetic numbers (a plan in arbitrary units, or pixel positions on square-on photos); no image is read.
"""
from __future__ import annotations

import math
from typing import Any, Dict, List

from roofgeom import synthetic

# id, wall length ft, wall depth ft, pitch x/12, eave overhang ft, rake overhang ft, input, extra
CASES = [
    ("g01", 40.0, 28.0, 6.0, 1.0, 0.5, "plan", {"rot": 0.0, "k": 10.0}),
    ("g02", 52.5, 30.0, 4.0, 1.5, 1.0, "plan", {"rot": 23.0, "k": 7.25}),
    ("g03", 24.0, 20.0, 12.0, 0.0, 0.0, "plan", {"rot": 90.0, "k": 25.0}),
    ("g04", 66.0, 34.0, 3.0, 2.0, 1.0, "plan", {"rot": -41.5, "k": 4.0}),
    ("g05", 31.25, 26.5, 8.5, 1.0, 1.0, "plan", {"rot": 180.0, "k": 12.5, "rake_ref": True}),
    ("g06", 40.0, 28.0, 6.0, 1.0, 0.5, "photo", {"k": 30.0, "roll": 0.0}),
    ("g07", 48.0, 32.0, 9.0, 1.5, 1.0, "photo", {"k": 22.0, "roll": 2.0, "both_ends": True}),
    ("g08", 36.0, 24.0, 5.0, 0.0, 0.0, "photo", {"k": 40.0, "roll": -1.5, "eave_photo": True}),
    ("g09", 60.0, 36.0, 10.0, 2.0, 1.5, "photo", {"k": 18.0, "roll": 0.5, "shot": 7}),
    ("g10", 28.0, 22.0, 7.0, 0.75, 0.75, "photo", {"k": 35.0, "roll": 0.0, "both_ends": True, "eave_photo": True}),
]


def _rot(p, deg, origin=(0.0, 0.0)):
    a = math.radians(deg)
    x, y = p[0] - origin[0], p[1] - origin[1]
    return [origin[0] + math.cos(a) * x - math.sin(a) * y, origin[1] + math.sin(a) * x + math.cos(a) * y]


def _r2(v: float) -> float:
    return round(v * 100) / 100  # the MN-04 references route keeps 0.01 inch


def make_case(cid, Lw, Ww, pitch, eave_oh, rake_oh, kind, extra) -> Dict[str, Any]:
    L = Lw + 2 * rake_oh   # drip-edge eave length
    W = Ww + 2 * eave_oh   # drip-edge depth, eave to eave
    s = math.sqrt(1 + (pitch / 12) ** 2)
    r = W / 2
    h = r * pitch / 12
    rake_len = r * s
    _, exp = synthetic.gable(L, W, pitch)
    refs: List[Dict[str, Any]] = [
        {"role": "primary_scale", "shotNo": 1, "edgeTag": "front_eave", "method": "tape", "value": _r2(L * 12)},
        {"role": "pitch_inclinometer", "shotNo": 3, "method": "inclinometer", "value": pitch},
    ]
    if kind == "photo" or extra.get("rake_ref"):
        refs.append({"role": "secondary_scale", "shotNo": 3, "edgeTag": "right_rake", "method": "laser", "value": _r2(rake_len * 12)})
    case: Dict[str, Any] = {
        "id": cid, "input": kind,
        "building": {"wall_length_ft": Lw, "wall_depth_ft": Ww, "eave_overhang_ft": eave_oh, "rake_overhang_ft": rake_oh},
        "pitch": pitch, "references": refs,
        "expected": {"eave_length_ft": L, "depth_ft": W, "total_area": exp.total_area, "squares": exp.squares,
                     "lf": exp.lf, "facet_areas": exp.facet_areas, "facet_pitches": exp.facet_pitches,
                     "rake_length_ft": rake_len, "ridge_height_ft": h},
    }
    if kind == "plan":
        k, rot = extra["k"], extra["rot"]
        o = (137.0, 911.0)
        P = lambda x, y: [round(v, 6) for v in _rot([o[0] + x * k, o[1] + y * k], rot, o)]
        mid = lambda a, b: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
        polys = [
            {"edgeClass": "eave", "side": "front", "points": [P(0, 0), P(L / 3, 0), P(L, 0)]},
            {"edgeClass": "eave", "side": "back", "points": [P(L, W), P(0, W)]},
            {"edgeClass": "ridge", "points": [P(0, r), P(L, r)]},
            {"edgeClass": "rake", "points": [P(0, 0), P(0, r)]},
            {"edgeClass": "rake", "points": [P(L, 0), P(L, r)]},
        ]
        case["plan"] = {"units": "plan_units", "polylines": polys}
    else:
        k, roll = extra["k"], extra["roll"]
        traces = []
        shots = [3, 7] if extra.get("both_ends") else [extra.get("shot", 3)]
        for shot in shots:
            x0, y0 = 180.0, 1400.0
            c = (x0 + W * k / 2, y0)
            P = lambda x, y: [round(v, 4) for v in _rot([x, y], roll, c)]
            lo1, lo2, pk = P(x0, y0), P(x0 + W * k, y0), P(x0 + W * k / 2, y0 - h * k)
            mid = [(lo1[0] + pk[0]) / 2, (lo1[1] + pk[1]) / 2]
            traces.append({"shotNo": shot, "edgeClass": "rake", "points": [lo1, mid, pk]})
            traces.append({"shotNo": shot, "edgeClass": "rake", "points": [pk, lo2]})
        if extra.get("eave_photo"):
            traces.append({"shotNo": 1, "edgeClass": "eave", "points": [[100.0, 1500.0], [100.0 + L * k, 1500.0]]})
            traces.append({"shotNo": 1, "edgeClass": "ridge", "points": [[100.0, 1500.0 - h * k * 0.4], [100.0 + L * k, 1500.0 - h * k * 0.4]]})
        case["traces"] = traces
    return case


def all_cases() -> List[Dict[str, Any]]:
    return [make_case(*c) for c in CASES]
