"""Synthetic roofs with closed-form (analytic) answers, for tests and demos.

Every builder returns (RoofGraph, Expected). `Expected` is computed from the
construction parameters with formulas, never from the library's own code.

Plan coordinates: x is the eave direction of the main ridge, y is depth, z up.
t = pitch / 12 (rise per 1 of run); s = sqrt(1 + t^2) is the slope factor
(sloped length = run * s). All roofs may be rotated about z (degrees) and
translated, which must not change any measurement.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Dict, Tuple

from .graph import RoofGraph


@dataclass
class Expected:
    kind: str
    pitch: float                    # x/12
    total_area: float
    squares: float
    lf: Dict[str, float]            # by class (all six keys)
    facet_areas: Dict[str, float]
    facet_pitches: Dict[str, float]
    description: str = ""


def _zero_lf() -> Dict[str, float]:
    return {"eave": 0.0, "rake": 0.0, "ridge": 0.0, "hip": 0.0, "valley": 0.0, "flashing": 0.0}


class _Placer:
    def __init__(self, rotation_deg: float, offset: Tuple[float, float, float]):
        a = math.radians(rotation_deg)
        self.c, self.s, self.off = math.cos(a), math.sin(a), offset

    def __call__(self, x: float, y: float, z: float):
        return (self.c * x - self.s * y + self.off[0],
                self.s * x + self.c * y + self.off[1],
                z + self.off[2])


def _graph(verts, edges, facets, place) -> RoofGraph:
    g = RoofGraph()
    for k, (x, y, z) in verts.items():
        g.add_vertex(k, place(x, y, z))
    for a, b, c in edges:
        g.add_edge(a, b, c)
    for fid, vs in facets.items():
        g.add_facet(fid, vs)
    return g


def gable(length: float, span: float, pitch: float, rotation_deg: float = 0.0,
          offset=(0.0, 0.0, 0.0)):
    """Simple gable. `length` = eave/ridge length, `span` = building depth."""
    t = pitch / 12.0
    s = math.sqrt(1 + t * t)
    r = span / 2.0
    h = r * t
    verts = {"S0": (0, 0, 0), "S1": (length, 0, 0), "R0": (0, r, h), "R1": (length, r, h),
             "N0": (0, span, 0), "N1": (length, span, 0)}
    edges = [("S0", "S1", "eave"), ("N0", "N1", "eave"), ("R0", "R1", "ridge"),
             ("S0", "R0", "rake"), ("S1", "R1", "rake"), ("N0", "R0", "rake"), ("N1", "R1", "rake")]
    facets = {"south": ["S0", "S1", "R1", "R0"], "north": ["R0", "R1", "N1", "N0"]}
    lf = _zero_lf()
    lf.update(eave=2 * length, ridge=length, rake=4 * r * s)
    fa = length * r * s
    area = 2 * fa
    exp = Expected("gable", pitch, area, area / 100, lf, {"south": fa, "north": fa},
                   {"south": pitch, "north": pitch})
    return _graph(verts, edges, facets, _Placer(rotation_deg, offset)), exp


def hip(length: float, span: float, pitch: float, rotation_deg: float = 0.0,
        offset=(0.0, 0.0, 0.0)):
    """Rectangular hip roof, same pitch on all four facets. Requires length > span."""
    if not length > span:
        raise ValueError("hip builder needs length > span")
    t = pitch / 12.0
    s = math.sqrt(1 + t * t)
    r = span / 2.0
    h = r * t
    verts = {"A": (0, 0, 0), "B": (length, 0, 0), "C": (length, span, 0), "D": (0, span, 0),
             "R0": (r, r, h), "R1": (length - r, r, h)}
    edges = [("A", "B", "eave"), ("B", "C", "eave"), ("C", "D", "eave"), ("D", "A", "eave"),
             ("R0", "R1", "ridge"), ("A", "R0", "hip"), ("D", "R0", "hip"),
             ("B", "R1", "hip"), ("C", "R1", "hip")]
    facets = {"front": ["A", "B", "R1", "R0"], "back": ["D", "C", "R1", "R0"],
              "left": ["A", "D", "R0"], "right": ["B", "C", "R1"]}
    lf = _zero_lf()
    lf.update(eave=2 * length + 2 * span, ridge=length - span,
              hip=4 * r * math.sqrt(2 + t * t))
    trap = (length + (length - span)) / 2 * r * s
    tri = span * r / 2 * s
    fa = {"front": trap, "back": trap, "left": tri, "right": tri}
    area = length * span * s
    exp = Expected("hip", pitch, area, area / 100, lf, fa, {k: pitch for k in fa})
    return _graph(verts, edges, facets, _Placer(rotation_deg, offset)), exp


def l_gable(length: float, span: float, wing_x: float, wing_width: float,
            wing_depth: float, pitch: float, rotation_deg: float = 0.0,
            offset=(0.0, 0.0, 0.0)):
    """Main gable (ridge along x) with a same-pitch gable wing on the +y side.

    Main footprint [0,length] x [0,span]; wing footprint
    [wing_x, wing_x+wing_width] x [span, span+wing_depth]. Both valleys run from
    the wing ridge start (on the main north slope) to the inside eave corners.
    Needs 0 < wing_x, wing_x + wing_width < length, 0 < wing_width < span.
    The main north facet is a non-convex 7-gon.
    """
    if not (0 < wing_x and wing_x + wing_width < length and 0 < wing_width < span
            and wing_depth > 0):
        raise ValueError("invalid L-gable dimensions")
    t = pitch / 12.0
    s = math.sqrt(1 + t * t)
    r = span / 2.0
    h1 = r * t
    w, d = wing_width, wing_depth
    h2 = (w / 2.0) * t
    xc = wing_x + w / 2.0
    x1 = wing_x + w
    verts = {
        "S0": (0, 0, 0), "S1": (length, 0, 0), "R0": (0, r, h1), "R1": (length, r, h1),
        "N0": (0, span, 0), "V1": (wing_x, span, 0), "V2": (x1, span, 0), "N1": (length, span, 0),
        "P": (xc, span - w / 2.0, h2), "Q": (xc, span + d, h2),
        "E1": (wing_x, span + d, 0), "E2": (x1, span + d, 0),
    }
    edges = [("S0", "S1", "eave"), ("R0", "R1", "ridge"),
             ("S0", "R0", "rake"), ("S1", "R1", "rake"), ("N0", "R0", "rake"), ("N1", "R1", "rake"),
             ("N0", "V1", "eave"), ("V2", "N1", "eave"),
             ("V1", "P", "valley"), ("V2", "P", "valley"), ("P", "Q", "ridge"),
             ("V1", "E1", "eave"), ("V2", "E2", "eave"),
             ("E1", "Q", "rake"), ("E2", "Q", "rake")]
    facets = {
        "main_south": ["S0", "S1", "R1", "R0"],
        "main_north": ["R0", "R1", "N1", "V2", "P", "V1", "N0"],
        "wing_west": ["V1", "E1", "Q", "P"],
        "wing_east": ["V2", "E2", "Q", "P"],
    }
    lf = _zero_lf()
    lf.update(
        eave=length + wing_x + (length - x1) + 2 * d,
        rake=4 * r * s + 2 * (w / 2.0) * s,
        ridge=length + (d + w / 2.0),
        valley=2 * (w / 2.0) * math.sqrt(2 + t * t),
    )
    wing_slope = (2 * d + w / 2.0) / 2.0 * (w / 2.0) * s
    fa = {
        "main_south": length * r * s,
        "main_north": (length * r - w * w / 4.0) * s,
        "wing_west": wing_slope,
        "wing_east": wing_slope,
    }
    area = (length * span + d * w) * s
    exp = Expected("l_gable", pitch, area, area / 100, lf, fa, {k: pitch for k in fa})
    return _graph(verts, edges, facets, _Placer(rotation_deg, offset)), exp


def shed(length: float, run: float, pitch: float, rotation_deg: float = 0.0,
         offset=(0.0, 0.0, 0.0)):
    """Single-slope roof; the high side meets a wall, so that edge is flashing."""
    t = pitch / 12.0
    s = math.sqrt(1 + t * t)
    verts = {"A": (0, 0, 0), "B": (length, 0, 0), "C": (length, run, run * t), "D": (0, run, run * t)}
    edges = [("A", "B", "eave"), ("C", "D", "flashing"), ("B", "C", "rake"), ("D", "A", "rake")]
    facets = {"slope": ["A", "B", "C", "D"]}
    lf = _zero_lf()
    lf.update(eave=length, flashing=length, rake=2 * run * s)
    area = length * run * s
    exp = Expected("shed", pitch, area, area / 100, lf, {"slope": area}, {"slope": pitch})
    return _graph(verts, edges, facets, _Placer(rotation_deg, offset)), exp
