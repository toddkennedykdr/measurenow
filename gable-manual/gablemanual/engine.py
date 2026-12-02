"""MN-06 part 1: build an MN-02 roof graph for a simple gable from inspector traces plus verified references.

Model (deliberately narrow; anything else is PROVISIONAL, never guessed):
  * one rectangular, symmetric gable: two eaves of equal length at equal height, one level ridge centred between
    them, four rakes, one verified pitch on both facets;
  * traces and length references are of the DRIP EDGE (the roof outline), so overhangs are already inside them;
  * wall lines (foundation walls, garage door, "other") are not roof edges and are never used for roof numbers.

Canonical vertex ids are those of roofgeom.synthetic.gable, so edge keys stay stable across versions:
  S0, S1  front eave (street side), S0 at the left end as seen from the street, S1 at the right end
  R0, R1  ridge ends (R0 above the left gable end)
  N0, N1  back eave
Coordinates are feet: x along the eave (left to right as seen from the street), y from the front eave toward the back,
z up from eave height.

Inputs that would be needed but are absent are listed in `missing`; inputs that are present but do not fit the model
(or disagree with each other) are listed in `blocking`. Either makes the report PROVISIONAL and no geometry is built.
No dimension is ever defaulted.
"""
from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

from roofgeom import GeometryError, RoofGraph, measure

ENGINE_VERSION = "gable-manual-0.1"

# --- tolerances (documented in gable-manual/README.md) -------------------------------------------------------------
STRAIGHT_TOL = 0.01          # a polyline's points may stray from its end-to-end line by 1% of its length
PARALLEL_DEG = 1.0           # plan: front and back eave lines within 1 degree
EAVE_EQUAL_TOL = 0.01        # plan: eave traces within 1% of each other; eave references within 1%
ALIGN_TOL = 0.01             # plan: back eave ends line up with front eave ends within 1% of the eave length
RIDGE_CENTER_TOL = 0.01      # ridge within 1% of the depth from the centre line
RIDGE_LEN_TOL = 0.02         # ridge trace within 2% of the eave trace length
RAKE_CORNER_TOL = 0.02       # plan rake ends within 2% of the depth from the eave corners (warning only)
RAKE_ASYM_TOL = 0.02         # photo: the two rakes of one gable end within 2% of each other
PEAK_MEET_TOL = 0.02         # photo: the two rakes meet within 2% of the base width
PHOTO_PITCH_WARN = 0.5       # photo-implied pitch vs verified pitch (x/12): warning above this
PHOTO_PITCH_BLOCK = 1.0      # ... blocking above this
TWO_ENDS_TOL = 0.01          # photo: depth from shot 3 and shot 7 agree within 1%
RAKE_CHECK_WARN = 0.01       # plan: depth vs 2 x rake reference / slope factor
RAKE_CHECK_BLOCK = 0.02
REF_LEN_GATE = 0.001         # after edits: an edge that differs from its reference by more than 0.1% is flagged
REF_PITCH_GATE = 0.01        # ... a facet pitch that differs from the pitch reference by more than 0.01/12

MAX_POLYLINES = 64
MAX_POINTS = 200
MAX_COORD = 1e7
MAX_FT = 1000.0

EDGES: List[Tuple[str, str, str]] = [
    ("S0", "S1", "eave"), ("N0", "N1", "eave"), ("R0", "R1", "ridge"),
    ("R0", "S0", "rake"), ("R1", "S1", "rake"), ("N0", "R0", "rake"), ("N1", "R1", "rake"),
]
EDGE_CLASS = {f"{a}|{b}" if a < b else f"{b}|{a}": c for a, b, c in EDGES}
FACETS = {"south": ["S0", "S1", "R1", "R0"], "north": ["R0", "R1", "N1", "N0"]}
VERTEX_IDS = ["S0", "S1", "R0", "R1", "N0", "N1"]
GABLE_SHOTS = (3, 7)   # square-on right side and left side
EAVE_SHOTS = (1, 5)    # square-on front and back
LENGTH_ROLES = ("primary_scale", "secondary_scale")


class InputError(ValueError):
    """Malformed request (shape, types, sizes). Different from 'missing' or 'blocking', which are valid outcomes."""


# --- small geometry helpers ------------------------------------------------------------------------------------------

def _pt(p: Any) -> Tuple[float, float]:
    if not isinstance(p, (list, tuple)) or len(p) != 2:
        raise InputError("point_invalid")
    x, y = p
    for v in (x, y):
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or abs(v) > MAX_COORD:
            raise InputError("point_invalid")
    return float(x), float(y)


def _d(a, b) -> float:
    return math.hypot(b[0] - a[0], b[1] - a[1])


def _line_dist(p, a, b) -> float:
    """Distance from p to the infinite line through a and b."""
    L = _d(a, b)
    return abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / L


def _seg_dist(p, a, b) -> float:
    """Distance from p to the finite segment a–b."""
    L2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2
    if L2 == 0:
        return _d(p, a)
    t = max(0.0, min(1.0, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / L2))
    return _d(p, (a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])))


def _poly_dist(p, pts) -> float:
    """Shortest distance from p to a polyline."""
    return min(_seg_dist(p, pts[i], pts[i + 1]) for i in range(len(pts) - 1))


class Seg:
    def __init__(self, points: Sequence[Tuple[float, float]]):
        self.points = list(points)
        self.a, self.b = self.points[0], self.points[-1]
        self.length = _d(self.a, self.b)
        self.mid = ((self.a[0] + self.b[0]) / 2, (self.a[1] + self.b[1]) / 2)

    def straightness(self) -> float:
        if self.length == 0:
            return math.inf
        return max((_line_dist(p, self.a, self.b) for p in self.points[1:-1]), default=0.0) / self.length

    def unit(self):
        return ((self.b[0] - self.a[0]) / self.length, (self.b[1] - self.a[1]) / self.length)


def slope_factor(pitch: float) -> float:
    t = pitch / 12.0
    return math.sqrt(1 + t * t)


# --- input parsing ---------------------------------------------------------------------------------------------------

def _polylines(raw: Any) -> List[Dict[str, Any]]:
    if not isinstance(raw, list) or len(raw) > MAX_POLYLINES:
        raise InputError("traces_invalid")
    out = []
    for t in raw:
        if not isinstance(t, dict):
            raise InputError("traces_invalid")
        cls = t.get("edgeClass")
        if cls not in ("eave", "rake", "ridge"):
            raise InputError("trace_edge_class_invalid")
        pts = t.get("points")
        if not isinstance(pts, list) or not 2 <= len(pts) <= MAX_POINTS:
            raise InputError("trace_points_invalid")
        seg = Seg([_pt(p) for p in pts])
        if seg.length <= 0:
            raise InputError("trace_zero_length")
        out.append({**t, "seg": seg})
    return out


def _refs(raw: Any) -> Dict[str, Any]:
    """Live, attached reference measurements (MN-03 rows), keyed for the model."""
    if not isinstance(raw, list) or len(raw) > 16:
        raise InputError("references_invalid")
    eave: List[Dict[str, Any]] = []
    rake: List[Dict[str, Any]] = []
    pitch = None
    for r in raw:
        if not isinstance(r, dict):
            raise InputError("references_invalid")
        key, role, unit, value = r.get("edge_key"), r.get("role"), r.get("unit"), r.get("value")
        if key not in EDGE_CLASS or isinstance(value, bool) or not isinstance(value, (int, float)) or not (0 < value < 1e5):
            raise InputError("references_invalid")
        item = {"edge_key": key, "role": role, "value": float(value), "unit": unit, "id": r.get("id")}
        if role == "pitch_inclinometer" and unit == "x12":
            if pitch is not None:
                raise InputError("references_invalid")
            pitch = item
        elif role in LENGTH_ROLES and unit == "in":
            (eave if EDGE_CLASS[key] == "eave" else rake if EDGE_CLASS[key] == "rake" else []).append(item)
    eave.sort(key=lambda x: LENGTH_ROLES.index(x["role"]))
    rake.sort(key=lambda x: LENGTH_ROLES.index(x["role"]))
    return {"eave": eave, "rake": rake, "pitch": pitch}


# --- build -----------------------------------------------------------------------------------------------------------

class Outcome:
    def __init__(self) -> None:
        self.missing: List[str] = []
        self.blocking: List[Dict[str, Any]] = []
        self.warnings: List[Dict[str, Any]] = []
        self.derived: Dict[str, Any] = {}

    def block(self, code: str, **detail: Any) -> None:
        self.blocking.append({"code": code, **detail})

    def warn(self, code: str, **detail: Any) -> None:
        self.warnings.append({"code": code, **detail})


def _straight(o: Outcome, items: List[Dict[str, Any]], where: str) -> None:
    for i, t in enumerate(items):
        dev = t["seg"].straightness()
        if dev > STRAIGHT_TOL:
            o.block("trace_not_straight", trace=f"{where}{i}", edgeClass=t["edgeClass"], deviation=round(dev, 4))


def _eave_length(o: Outcome, refs: Dict[str, Any]) -> Optional[float]:
    if not refs["eave"]:
        o.missing.append("eave_length_reference")
        return None
    first = refs["eave"][0]
    L = first["value"] / 12.0
    for other in refs["eave"][1:]:
        rel = abs(other["value"] / 12.0 - L) / L
        if rel > EAVE_EQUAL_TOL:
            o.block("eave_references_disagree", relative=round(rel, 4))
    o.derived["eave_length_ft"] = L
    o.derived["eave_length_source"] = {"reference": first["edge_key"], "role": first["role"]}
    return L


def _pitch(o: Outcome, refs: Dict[str, Any]) -> Optional[float]:
    if not refs["pitch"]:
        o.missing.append("pitch_reference")
        return None
    o.derived["pitch_x12"] = refs["pitch"]["value"]
    return refs["pitch"]["value"]


def _plan(o: Outcome, plan: Any, L: Optional[float], pitch: Optional[float], refs: Dict[str, Any]) -> Optional[float]:
    if not isinstance(plan, dict):
        raise InputError("plan_invalid")
    lines = _polylines(plan.get("polylines"))
    fronts = [t for t in lines if t["edgeClass"] == "eave" and t.get("side") == "front"]
    backs = [t for t in lines if t["edgeClass"] == "eave" and t.get("side") == "back"]
    ridges = [t for t in lines if t["edgeClass"] == "ridge"]
    rakes = [t for t in lines if t["edgeClass"] == "rake"]
    if any(t["edgeClass"] == "eave" and t.get("side") not in ("front", "back") for t in lines):
        raise InputError("plan_eave_side_required")
    if len(fronts) > 1 or len(backs) > 1 or len(ridges) > 1 or len(rakes) > 4:
        o.block("plan_not_a_simple_gable", fronts=len(fronts), backs=len(backs), ridges=len(ridges), rakes=len(rakes))
        return None
    if not fronts:
        o.missing.append("front_eave_trace")
    if not backs:
        o.missing.append("back_eave_trace")
    if not ridges:
        o.missing.append("ridge_trace")
    _straight(o, lines, "plan.")
    if not fronts or not backs or o.blocking:
        return None
    F, B = fronts[0]["seg"], backs[0]["seg"]
    uf, ub = F.unit(), B.unit()
    ang = math.degrees(math.acos(min(1.0, abs(uf[0] * ub[0] + uf[1] * ub[1]))))
    if ang > PARALLEL_DEG:
        o.block("eaves_not_parallel", degrees=round(ang, 3))
    rel = abs(F.length - B.length) / F.length
    if rel > EAVE_EQUAL_TOL:
        o.block("eaves_not_equal", relative=round(rel, 4))
    depth_px = (_line_dist(B.a, F.a, F.b) + _line_dist(B.b, F.a, F.b)) / 2
    if depth_px <= 0:
        o.block("eaves_overlap")
        return None
    # back eave ends must sit opposite the front eave ends (a rectangle, not a parallelogram)
    proj = sorted(((p[0] - F.a[0]) * uf[0] + (p[1] - F.a[1]) * uf[1]) for p in (B.a, B.b))
    off = max(abs(proj[0]), abs(proj[1] - F.length)) / F.length
    if off > ALIGN_TOL:
        o.block("eaves_not_aligned", relative=round(off, 4))
    if ridges:
        R = ridges[0]["seg"]
        rc = (_line_dist(R.a, F.a, F.b) + _line_dist(R.b, F.a, F.b)) / 2
        offc = abs(rc - depth_px / 2) / depth_px
        if offc > RIDGE_CENTER_TOL:
            o.block("ridge_not_centered", relative=round(offc, 4), note="an off-centre ridge needs a pitch for each side")
        ur = R.unit()
        if math.degrees(math.acos(min(1.0, abs(ur[0] * uf[0] + ur[1] * uf[1])))) > PARALLEL_DEG:
            o.block("ridge_not_parallel")
        if abs(R.length - F.length) / F.length > RIDGE_LEN_TOL:
            o.block("ridge_length_differs_from_eave", relative=round(abs(R.length - F.length) / F.length, 4))
    corners = [F.a, F.b, B.a, B.b]
    # Expected ridge ends: midpoints of each gable (front corner to the opposite back corner), plus the ridge trace ends.
    uf = F.unit()
    mid_f, mid_b = F.mid, B.mid
    perp = (-uf[1], uf[0])
    if (mid_b[0] - mid_f[0]) * perp[0] + (mid_b[1] - mid_f[1]) * perp[1] < 0:
        perp = (-perp[0], -perp[1])
    ridge_ends = []
    for c in (F.a, F.b):
        target = (c[0] + perp[0] * depth_px, c[1] + perp[1] * depth_px)
        back = min((B.a, B.b), key=lambda q: _d(q, target))
        ridge_ends.append(((c[0] + back[0]) / 2, (c[1] + back[1]) / 2))
    if ridges:
        ridge_ends.extend([ridges[0]["seg"].a, ridges[0]["seg"].b])
    tol = RAKE_CORNER_TOL * depth_px
    for i, t in enumerate(rakes):
        pts = t["seg"].points
        on_corner = min(_d(p, c) for p in (t["seg"].a, t["seg"].b) for c in corners) <= tol
        reaches_ridge = min(_poly_dist(r, pts) for r in ridge_ends) <= tol
        if not on_corner:
            # both ends off a corner: already not silent (warning). Rakes are optional, so this is not a hard refusal.
            o.warn("rake_trace_off_corner", trace=f"plan.rake{i}")
        elif not reaches_ridge:
            # one end on a corner but the trace never reaches the ridge: refuse, do not ignore and do not guess.
            raise InputError(f"plan_rake{i}_does_not_reach_ridge")
    if L is None:
        o.derived["plan_ratio_depth_to_eave"] = depth_px / F.length
        return None
    # which eave trace carries the length reference? front unless the reference is on the back eave
    ref_key = o.derived["eave_length_source"]["reference"]
    scale = L / (B.length if ref_key == "N0|N1" else F.length)
    W = depth_px * scale
    o.derived["plan_scale_ft_per_unit"] = scale
    if pitch is not None and refs["rake"]:
        rk = refs["rake"][0]["value"] / 12.0
        Wr = 2 * rk / slope_factor(pitch)
        rel = abs(Wr - W) / W
        if rel > RAKE_CHECK_BLOCK:
            o.block("rake_reference_disagrees", relative=round(rel, 4), depth_from_plan_ft=round(W, 3), depth_from_rake_ft=round(Wr, 3))
        elif rel > RAKE_CHECK_WARN:
            o.warn("rake_reference_differs", relative=round(rel, 4))
        o.derived["rake_check"] = {"depth_from_rake_ft": Wr, "relative": rel}
    return W


def _photo(o: Outcome, traces: Any, shots: Dict[str, int], pitch: Optional[float], refs: Dict[str, Any]) -> Optional[float]:
    lines = _polylines(traces)
    by_shot: Dict[int, List[Dict[str, Any]]] = {}
    for t in lines:
        pid = t.get("photoId")
        if not isinstance(pid, str) or pid not in shots:
            raise InputError("trace_photo_unknown")
        shot = shots[pid]
        if shot not in GABLE_SHOTS + EAVE_SHOTS:
            raise InputError("trace_photo_not_square_on")
        if shot in EAVE_SHOTS and t["edgeClass"] == "rake":
            raise InputError("trace_rake_on_eave_photo")
        if shot in GABLE_SHOTS and t["edgeClass"] != "rake":
            raise InputError("trace_eave_on_gable_photo")
        by_shot.setdefault(shot, []).append(t)
    _straight(o, lines, "photo.")
    ends: Dict[int, Dict[str, float]] = {}
    for shot in GABLE_SHOTS:
        rk = by_shot.get(shot, [])
        if not rk:
            continue
        if len(rk) != 2:
            o.block("gable_photo_needs_two_rakes", shot=shot, found=len(rk))
            continue
        s1, s2 = rk[0]["seg"], rk[1]["seg"]
        # image y grows downward: each rake's upper end is the peak, lower end the eave corner
        lo = [max((s.a, s.b), key=lambda p: p[1]) for s in (s1, s2)]
        hi = [min((s.a, s.b), key=lambda p: p[1]) for s in (s1, s2)]
        base = _d(lo[0], lo[1])
        if base <= 0:
            o.block("gable_photo_rakes_degenerate", shot=shot)
            continue
        if _d(hi[0], hi[1]) / base > PEAK_MEET_TOL:
            o.block("rakes_do_not_meet", shot=shot, relative=round(_d(hi[0], hi[1]) / base, 4))
        asym = abs(s1.length - s2.length) / max(s1.length, s2.length)
        if asym > RAKE_ASYM_TOL:
            o.block("rakes_not_symmetric", shot=shot, relative=round(asym, 4), note="an uneven gable needs a pitch for each side")
        peak = ((hi[0][0] + hi[1][0]) / 2, (hi[0][1] + hi[1][1]) / 2)
        rise = _line_dist(peak, lo[0], lo[1])
        ends[shot] = {"base_px": base, "rake_px": (s1.length + s2.length) / 2, "rise_px": rise,
                      "photo_pitch_x12": 12 * rise / (base / 2)}
    for shot in EAVE_SHOTS:
        eav = [t for t in by_shot.get(shot, []) if t["edgeClass"] == "eave"]
        rid = [t for t in by_shot.get(shot, []) if t["edgeClass"] == "ridge"]
        if len(eav) > 1 or len(rid) > 1:
            o.block("eave_photo_too_many_traces", shot=shot)
        elif eav and rid and abs(rid[0]["seg"].length - eav[0]["seg"].length) / eav[0]["seg"].length > RIDGE_LEN_TOL:
            o.warn("ridge_shorter_or_longer_than_eave_in_photo", shot=shot)
    if not ends:
        o.missing.append("gable_photo_rake_traces")
        return None
    if not refs["rake"]:
        o.missing.append("rake_length_reference")
    if pitch is not None:
        for shot, e in ends.items():
            dp = abs(e["photo_pitch_x12"] - pitch)
            if dp > PHOTO_PITCH_BLOCK:
                o.block("photo_pitch_disagrees", shot=shot, photo_pitch_x12=round(e["photo_pitch_x12"], 2), verified_x12=pitch)
            elif dp > PHOTO_PITCH_WARN:
                o.warn("photo_pitch_differs", shot=shot, photo_pitch_x12=round(e["photo_pitch_x12"], 2), verified_x12=pitch)
    o.derived["gable_photos"] = {str(k): v for k, v in ends.items()}
    if not refs["rake"]:
        return None
    rake_ft = refs["rake"][0]["value"] / 12.0
    widths = {shot: e["base_px"] * rake_ft / e["rake_px"] for shot, e in ends.items()}
    if len(widths) == 2:
        a, b = widths[3], widths[7]
        if abs(a - b) / max(a, b) > TWO_ENDS_TOL:
            o.block("gable_ends_disagree", depth_shot3_ft=round(a, 3), depth_shot7_ft=round(b, 3))
    o.derived["depth_by_photo_ft"] = {str(k): v for k, v in widths.items()}
    return math.fsum(widths.values()) / len(widths)


def gable_graph(L: float, W: float, pitch: float) -> RoofGraph:
    r = W / 2.0
    h = r * pitch / 12.0
    g = RoofGraph()
    pos = {"S0": (0, 0, 0), "S1": (L, 0, 0), "R0": (0, r, h), "R1": (L, r, h), "N0": (0, W, 0), "N1": (L, W, 0)}
    for k in VERTEX_IDS:
        g.add_vertex(k, pos[k])
    for a, b, c in EDGES:
        g.add_edge(a, b, c)
    for fid, vs in FACETS.items():
        g.add_facet(fid, vs)
    return g


def build(req: Dict[str, Any]) -> Dict[str, Any]:
    """{input: 'plan'|'photo', plan|traces, shots: {photoId: shotNo}, references: [...]} -> build outcome (+ graph)."""
    kind = req.get("input")
    if kind not in ("plan", "photo"):
        raise InputError("input_kind_invalid")
    refs = _refs(req.get("references", []))
    o = Outcome()
    L = _eave_length(o, refs)
    pitch = _pitch(o, refs)
    if kind == "plan":
        W = _plan(o, req.get("plan"), L, pitch, refs)
    else:
        shots = req.get("shots") or {}
        if not isinstance(shots, dict):
            raise InputError("shots_invalid")
        W = _photo(o, req.get("traces"), {k: int(v) for k, v in shots.items()}, pitch, refs)
    for k, v in (("eave_length_ft", L), ("depth_ft", W)):
        if v is not None and not (0 < v <= MAX_FT):
            o.block("dimension_out_of_range", value=k)
    out: Dict[str, Any] = {"engine": ENGINE_VERSION, "input": kind, "missing": o.missing, "blocking": o.blocking,
                           "warnings": o.warnings, "derived": o.derived, "graph": None}
    if o.missing or o.blocking or L is None or W is None or pitch is None:
        # partial numbers only where they are fully determined by inputs that are present
        partial: Dict[str, float] = {}
        if L is not None and not o.blocking:
            partial.update(eave_length_ft=L, lf_eave=2 * L, lf_ridge=L)
            if W is not None:
                partial.update(depth_ft=W, plan_area_sqft=L * W)
        out["partial"] = partial
        out["status"] = "provisional"
        return out
    g = gable_graph(L, W, pitch)
    measure(g, strict=True)  # the canonical gable must always measure cleanly
    out["graph"] = g.to_dict()
    out["status"] = "complete"
    return out


# --- edit ------------------------------------------------------------------------------------------------------------

def _graph_from(d: Any) -> RoofGraph:
    if not isinstance(d, dict):
        raise InputError("graph_invalid")
    try:
        g = RoofGraph.from_dict(d)
    except (GeometryError, KeyError, TypeError, ValueError) as exc:
        raise InputError("graph_invalid") from exc
    if sorted(g.vertices.keys()) != sorted(VERTEX_IDS):
        raise InputError("graph_not_a_gable")
    return g


def edit(req: Dict[str, Any]) -> Dict[str, Any]:
    """{graph, moves: {vertexId: [x,y,z]}} -> {graph, edits: [{vertex, before, after}]}. All-or-nothing."""
    g = _graph_from(req.get("graph"))
    moves = req.get("moves")
    if not isinstance(moves, dict) or not 1 <= len(moves) <= len(VERTEX_IDS):
        raise InputError("moves_invalid")
    clean: Dict[str, Tuple[float, float, float]] = {}
    for vid, xyz in moves.items():
        if vid not in VERTEX_IDS:
            raise InputError("unknown_vertex")
        if not isinstance(xyz, list) or len(xyz) != 3:
            raise InputError("moves_invalid")
        for v in xyz:
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or abs(v) > MAX_FT:
                raise InputError("moves_invalid")
        clean[vid] = (float(xyz[0]), float(xyz[1]), float(xyz[2]))
    before = {k: list(g.vertex(k)) for k in clean}
    # A key whose coordinates did not change is not an edit: it must not appear in the log or write a roof_edits row.
    changed = {k: xyz for k, xyz in clean.items() if list(xyz) != before[k]}
    if not changed:
        raise InputError("moves_unchanged")
    g.edit_vertices(changed, source="inspector_manual")
    edits = [{"vertex": k, "before": before[k], "after": list(changed[k])} for k in sorted(changed)]
    return {"engine": ENGINE_VERSION, "graph": g.to_dict(), "edits": edits}


# --- report ----------------------------------------------------------------------------------------------------------

def _ft_in(ft: float) -> str:
    total = round(ft * 12)
    f, i = divmod(total, 12)
    return f"{f}' {i}\""


def report(req: Dict[str, Any]) -> Dict[str, Any]:
    """Recalculate everything from the stored graph (or report what is missing). Pure; called on every read.

    req: {build: <latest build outcome>, graph: dict|None, graphVersion, references: [...], provenance: {vertex: {...}}}
    """
    from .sketch import sketch_json, sketch_svg
    b = req.get("build") or {}
    if not isinstance(b, dict):
        raise InputError("build_invalid")
    refs = _refs(req.get("references", []))
    missing = list(b.get("missing") or [])
    blocking = list(b.get("blocking") or [])
    warnings = list(b.get("warnings") or [])
    prov = req.get("provenance") or {}
    out: Dict[str, Any] = {"engine": ENGINE_VERSION, "units": {"length": "ft", "area": "sq ft", "pitch": "rise per 12"},
                           "input": b.get("input"), "graphVersion": req.get("graphVersion"),
                           # "verified" is decided later (MN-10), never by this engine
                           "verified": False}
    gd = req.get("graph")
    if gd is None:
        out.update(status="provisional", missing=missing, blocking=blocking, warnings=warnings,
                   partial=b.get("partial") or {}, measurements=None, facets=[], lf=None, squares=None, edges=[])
        sk = sketch_json(None, None, out)
        out["sketch"] = sk
        out["svg"] = sketch_svg(sk)
        return out
    g = _graph_from(gd)
    m = measure(g, strict=False)
    issues = [i.to_dict() for i in m.issues]
    errors = [i for i in issues if i["level"] == "error"]
    edges = []
    by_key = {r["edge_key"]: r for r in refs["eave"] + refs["rake"]}
    for e in g.edges:
        key = f"{e.key[0]}|{e.key[1]}"
        ln = m.edge_lengths[key]
        row: Dict[str, Any] = {"key": key, "class": e.cls, "length_ft": ln, "label": _ft_in(ln)}
        r = by_key.get(key)
        if r:
            ref_ft = r["value"] / 12.0
            rel = (ln - ref_ft) / ref_ft
            row["reference"] = {"role": r["role"], "value_in": r["value"], "relative_difference": rel}
            if abs(rel) > REF_LEN_GATE:
                warnings.append({"code": "edge_differs_from_reference", "edge": key, "relative": round(rel, 5)})
                blocking.append({"code": "geometry_disagrees_with_reference", "edge": key})
        edges.append(row)
    facets = []
    for fid in sorted(m.facets):
        f = m.facets[fid]
        facets.append({"id": fid, "area_sqft": f.area, "plan_area_sqft": f.plan_area, "pitch_x12": f.pitch,
                       "pitch_degrees": f.pitch_degrees, "planarity_deviation_ft": f.planarity_deviation})
        if refs["pitch"] and f.pitch is not None and abs(f.pitch - refs["pitch"]["value"]) > REF_PITCH_GATE:
            warnings.append({"code": "facet_pitch_differs_from_reference", "facet": fid, "pitch_x12": round(f.pitch, 3)})
            blocking.append({"code": "geometry_disagrees_with_reference", "facet": fid})
    if errors:
        blocking.append({"code": "geometry_errors", "issues": errors})
    vertices = {}
    for k in VERTEX_IDS:
        p = prov.get(k) if isinstance(prov, dict) else None
        vertices[k] = {"xyz": list(g.vertex(k)),
                       "provenance": p if isinstance(p, dict) else {"source": "derived_from_traces_and_references"}}
    status = "provisional" if (missing or blocking) else "complete"
    out.update(status=status, missing=missing, blocking=blocking, warnings=warnings,
               measurements=m.to_dict(), facets=facets, lf=dict(m.lf), lf_total=m.lf_total, squares=m.squares,
               total_area_sqft=m.total_area, total_plan_area_sqft=m.total_plan_area, edges=edges, vertices=vertices,
               manuallyAdjusted=any(v["provenance"].get("source") == "inspector_manual" for v in vertices.values()),
               issues=issues)
    sk = sketch_json(g, m, out)
    out["sketch"] = sk
    out["svg"] = sketch_svg(sk)
    return out
